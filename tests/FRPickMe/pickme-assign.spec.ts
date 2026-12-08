import { Request } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-live-fixtures";
import { getBaseUrl } from "./fixtures/pickme-test-data";
import { TIMEOUTS } from "../../constants";

/**
 * Pick Me, the operator answers a LIVE request (plan section 2.5 PM-ASG and
 * LIFE-001/002, phase P6): a rider asks through the rider API, the Pick Me
 * Operator assigns or rejects it from the bell on /dashboard, and the rider
 * API and the driver API read the result.
 *
 * - Staging only, @crud: every test creates one real request on route 2499's
 *   on-demand stop with the team's test phone (the API texts it), and the
 *   rider fixture cancels it afterwards (failing the test if it stays open).
 * - The rider API allows one active request per phone, so the file runs
 *   serially (`mode: "serial"`); run with PW_WORKERS=1.
 * - Assigning needs a driver with a shuttle (the list marks the others "NO
 *   SHUTTLE"): the driver picks one through the driver API first and the
 *   driver fixture gives it back.
 * - When the route takes no requests right now (after the day's last trip) the
 *   tests skip with the API's reason; they never pass without running.
 */

test.use({ pickmeRole: "operator" });
test.describe.configure({ mode: "serial" });

/** The page's own calls to the driver server's pickme-action (assign / decline). */
function isPickmeAction(request: Request): boolean {
  return request.method() === "POST" && /\/driver\/api\/v1\/pickme-action\b/.test(request.url());
}

test.describe("Pick Me — the operator assigns or rejects a live request @fr-pickme @operator @crud @e2e", () => {
  test.beforeEach(async ({ frDashboardPage }) => {
    await frDashboardPage.goto(getBaseUrl());
  });

  test("PM-ASG-001 / LIFE-002: the operator assigns a pending request to a driver with a shuttle → toast, card \"Waiting for trip start\" with the driver, the rider and the driver see the assignment @regression", async ({
    page,
    seedRequest,
    pickmeRider,
    pickmeDrivers,
    pickmeLive,
    requestsPopup: popup,
  }) => {
    const [driver, otherDriver] = pickmeDrivers;
    await test.step("the driver picks a shuttle (driver API)", async () => {
      await driver.holdShuttle();
    });
    const riderName = "QA PM Assign";
    const uid = await seedRequest(riderName);

    const card = await test.step("the request reaches the bell as pending, with the rider and the stop", async () => {
      const found = await popup.openAndFind(uid);
      await expect(found).toHaveAttribute("data-status", "pending");
      // A request that arrives by socket while the page is open uses the older
      // card markup ("1 Rider • name • Just now"); one loaded from the server
      // reads "1 rider · name". Both name the count and the rider.
      await expect(found.locator(".notification-count")).toContainText(/1 rider/i);
      await expect(found.locator(".notification-count")).toContainText(riderName);
      await expect(found).toContainText(pickmeLive.onDemandStop.name);
      return found;
    });
    const badgeBefore = await popup.badgeCount();

    await test.step("Assign lists the driver as assignable; picking them names the button", async () => {
      await popup.openAssign(uid);
      const row = popup.driverRow(driver.account.name);
      await expect(row).toHaveAttribute("data-assignable", "1");
      await row.click();
      await expect(row.getByRole("radio")).toBeChecked();
      await expect(popup.assignConfirmButton).toHaveText(`ASSIGN ${driver.account.name.split(" ")[0]!.toUpperCase()}`);
    });

    await test.step("ASSIGN: the driver server takes it, the toast confirms, the card moves to Assigned", async () => {
      const action = page.waitForResponse((response) => isPickmeAction(response.request()), { timeout: TIMEOUTS.NAVIGATION });
      await popup.assignConfirmButton.click();
      const body = (await (await action).json()) as { code?: number; message?: string };
      expect(body.code, body.message).toBe(200);
      await popup.expectToast("Driver Assigned", "The request has been assigned.");
      await expect(popup.assignPanel).toHaveCount(0);
      await expect(card).toHaveAttribute("data-status", "accepted");
      await expect(card.locator(".pmn-pill")).toHaveText("Waiting for trip start");
      await expect(card.locator(".pmn-driver")).toHaveText(driver.account.name);
      await expect.poll(() => popup.badgeCount(), { message: "bell badge counts one pending request less" }).toBe(Math.max(0, badgeBefore - 1));
    });

    await test.step("the rider reads the request accepted", async () => {
      const read = await pickmeRider.read(uid);
      expect(read.response.status).toBe("accepted");
    });

    await test.step("the driver finds it accepted by them; the other driver is no longer offered it as pending", async () => {
      const mine = await driver.findRequest(pickmeLive.route.id, uid);
      expect(mine, "the assigned driver's pick-me-list has the request").toBeDefined();
      expect(mine?.accepted_by_me).toBe(true);
      const theirs = await otherDriver.findRequest(pickmeLive.route.id, uid);
      expect(theirs?.status ?? "not listed", "the other driver's view").not.toBe("pending");
    });
  });

  test("PM-ASG-003 / LIFE-001: Dismiss Request asks first (Keep request sends nothing); Reject request → toast, History \"Declined\", the rider reads it rejected, drivers stop seeing it @regression", async ({
    page,
    seedRequest,
    pickmeRider,
    pickmeDrivers,
    pickmeLive,
    requestsPopup: popup,
  }) => {
    const [driver] = pickmeDrivers;
    const uid = await seedRequest("QA PM Reject");
    const card = await popup.openAndFind(uid);
    const notificationId = String(await card.getAttribute("data-notification-id"));
    const actions: string[] = [];
    page.on("request", (request) => {
      if (isPickmeAction(request)) actions.push(request.url());
    });

    await test.step("Dismiss Request opens the reject confirmation", async () => {
      await popup.openReject(uid);
      await expect(popup.confirmDialog.getByRole("heading")).toHaveText("Reject this request?");
      await expect(popup.confirmDialog).toContainText("No driver will be able to accept it. This cannot be undone.");
    });

    await test.step("Keep request: nothing is sent and the request stays pending", async () => {
      await popup.confirmDialog.getByRole("button", { name: "Keep request" }).click();
      await expect(popup.confirmDialog).toHaveCount(0);
      await expect(card).toHaveAttribute("data-status", "pending");
      expect(actions, "pickme-action calls after Keep request").toEqual([]);
      expect((await pickmeRider.read(uid)).response.status).toBe("pending");
    });

    await test.step("Reject request: the driver server declines it and the toast confirms", async () => {
      await popup.openReject(uid);
      const action = page.waitForResponse((response) => isPickmeAction(response.request()), { timeout: TIMEOUTS.NAVIGATION });
      await popup.confirmDialog.getByRole("button", { name: "Reject request" }).click();
      const body = (await (await action).json()) as { code?: number; message?: string };
      expect(body.code, body.message).toBe(200);
      await popup.expectToast("Request rejected", "Drivers can no longer accept it.");
    });

    await test.step("the request leaves Active and History shows it Declined", async () => {
      await expect(card.locator(".assign-btn")).toHaveCount(0);
      await popup.historyTab.click();
      await expect(popup.historyRow(notificationId)).toContainText("Declined");
    });

    await test.step("the rider reads it rejected; the driver is no longer offered it", async () => {
      expect((await pickmeRider.read(uid)).response.status).toBe("rejected");
      const row = await driver.findRequest(pickmeLive.route.id, uid);
      expect(row?.status ?? "not listed").not.toBe("pending");
    });
  });

  test("PM-ASG-007: a driver without a shuttle shows NO SHUTTLE; ASSIGN asks \"Assign without a shuttle?\" in the page's dialog, and Choose another assigns nothing @regression @negative", async ({
    page,
    seedRequest,
    pickmeRider,
    pickmeDrivers,
    requestsPopup: popup,
  }) => {
    const [, noShuttleDriver] = pickmeDrivers;
    expect(await noShuttleDriver.heldShuttle(), `${noShuttleDriver.account.label} holds no shuttle`).toBe(0);
    const uid = await seedRequest("QA PM Warn");
    await popup.openAndFind(uid);
    const actions: string[] = [];
    page.on("request", (request) => {
      if (isPickmeAction(request)) actions.push(request.url());
    });

    await popup.openAssign(uid);
    const row = popup.driverRow(noShuttleDriver.account.name);

    await test.step("the row is marked NO SHUTTLE and not assignable", async () => {
      await expect(row).toHaveAttribute("data-assignable", "0");
      await expect(row.locator(".driver-status")).toHaveText(/no shuttle/i);
    });

    await test.step("ASSIGN is disabled until a driver is picked; picking them names them on it (no toast since 2026-12-08)", async () => {
      await expect(popup.assignConfirmButton).toBeDisabled();
      await row.locator(".driver-name").click();
      await expect(row.locator(".driver-radio-input")).toBeChecked();
      await expect(popup.assignConfirmButton).toBeEnabled();
      await expect(popup.assignConfirmButton).toHaveText(`ASSIGN ${noShuttleDriver.account.name.split(/\s+/)[0].toUpperCase()}`);
    });

    await test.step("ASSIGN asks in the page's own dialog; Choose another sends nothing", async () => {
      await popup.assignConfirmButton.click();
      await expect(popup.confirmDialog).toBeVisible();
      await expect(popup.confirmTitle).toHaveText("Assign without a shuttle?");
      await expect(popup.confirmText).toHaveText("This driver has no shuttle assigned, so they can't pick riders up yet.");
      await expect(popup.assignAnywayButton).toBeVisible();
      await popup.chooseAnotherButton.click();
      await expect(popup.confirmDialog).toHaveCount(0);
      await expect(popup.assignPanel).toBeVisible();
      expect(actions, "pickme-action calls after dismissing the warning").toEqual([]);
      expect((await pickmeRider.read(uid)).response.status).toBe("pending");
    });

    await popup.assignCancelButton.click();
    await expect(popup.assignPanel).toHaveCount(0);
  });

  test("PM-ASG-004: a driver accepts while the operator has the Assign panel open → the operator cannot assign it again; the card shows the driver who took it @regression @negative", async ({
    page,
    seedRequest,
    pickmeRider,
    pickmeDrivers,
    requestsPopup: popup,
  }) => {
    const [driver, otherDriver] = pickmeDrivers;
    await otherDriver.holdShuttle();
    const uid = await seedRequest("QA PM Race");
    const card = await popup.openAndFind(uid);
    const actions: string[] = [];
    page.on("request", (request) => {
      if (isPickmeAction(request)) actions.push(request.url());
    });

    await popup.openAssign(uid);
    await popup.driverRow(otherDriver.account.name).click();

    await test.step("the driver accepts first (driver API)", async () => {
      const accepted = await driver.accept(uid);
      expect(accepted.code, accepted.message).toBe(200);
    });

    await test.step("the operator's ASSIGN re-reads the request and stops: no assign is sent, the panel closes", async () => {
      // The page may already have re-rendered from the driver's socket event
      // (panel gone); otherwise ASSIGN re-reads the database and closes it.
      if (await popup.assignConfirmButton.isVisible()) await popup.assignConfirmButton.click();
      await expect(popup.assignPanel).toHaveCount(0, { timeout: 30_000 });
      expect(actions, "pickme-action calls from the operator").toEqual([]);
    });

    await test.step("the card shows the request taken by the driver who accepted", async () => {
      await expect(card).toHaveAttribute("data-status", "accepted", { timeout: 30_000 });
      await expect(card.locator(".pmn-driver")).toHaveText(driver.account.name);
      expect((await pickmeRider.read(uid)).response.status).toBe("accepted");
    });
  });
});
