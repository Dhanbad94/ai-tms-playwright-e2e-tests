import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-live-fixtures";
import { getBaseUrl, PICKME_ORG, PICKME_RIDER_HOSTS } from "./fixtures/pickme-test-data";
import { TIMEOUTS } from "../../constants";
import { noPhonePlaceholder, PickmeRiderApi } from "../../pages/FRPickMe";
import { FrShuttleDriverMenu } from "../../pages/FRPickMe/fr-shuttle-driver.page";

/**
 * Create a Pick Me request FROM A SHUTTLE CARD (plan PM-CRT-003 "Create &
 * Assign from a shuttle → that driver", PM-ASG-002 "from a shuttle card").
 *
 * As built (TMSLive js-v1/pickme-create.js, staging-ecs 2026-12-07):
 * - A shuttle card whose route has on-demand stops gets "Create Pick Me
 *   request" in its ⋯ menu (.pmc-from-shuttle, data-route = the card's route).
 * - The panel opens on that route, says "For <shuttle> · <route>. After
 *   Create & Assign its driver is chosen first.", and its button reads
 *   "Create & Assign". Clear keeps the route in this mode.
 * - After the create, the map's assign card opens on the new request and the
 *   driver row whose shuttle is that shuttle is chosen; the operator then
 *   clicks ASSIGN.
 *
 * No SMS: pickmeCreateRequest always sends a country code (it would text the
 * rider), so the page's create POST is intercepted and never reaches the
 * server. The test checks what the page sent, makes a NO-PHONE request
 * through the rider API instead, and answers the page with that uid. The rest
 * of the flow (assign card, driver choice, ASSIGN, driver server) is real.
 * The server side of the operator create is covered by PM-CRT-002.
 *
 * - The ⋯ menu is ~890 px tall with a driver and doesn't scroll (card
 *   dc1ed545): the flow runs at 1920×1080; a test.fail checks 1366×768.
 * - Staging only, @crud, serial. Logs in the automation drivers through the
 *   driver API; driver 1 holds a shuttle (released by the fixture). Cleanup:
 *   the assigned request goes back to the queue and is cancelled as the rider.
 */

test.use({ pickmeRole: "operator" });
test.describe.configure({ mode: "serial", retries: 0, timeout: 300_000 });

const NAME = "QA PM Shuttle Create";
const NOTE = "QA-PM shuttle-card test (no phone), cancelled by the test";
const CREATE = /\/web\/dashboard\/pickmeCreateRequest\b/;

/** The shuttle card for a shuttle name, and its id (#trackerids<id>). */
async function shuttleCard(page: Page, shuttleName: string): Promise<{ id: number; card: Locator }> {
  const card = page.locator('[id^="trackerids"]').filter({ has: page.locator(".shuttlefocus", { hasText: new RegExp(`^\\s*${shuttleName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`) }) }).first();
  await expect(card, `a shuttle card for "${shuttleName}"`).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
  const id = Number((await card.getAttribute("id"))!.replace("trackerids", ""));
  return { id, card };
}

test.describe("Pick Me: the shuttle menu's Create Pick Me request on a laptop screen @fr-pickme @operator @crud", () => {
  test.use({ viewport: { width: 1366, height: 768 } });

  test("PM-CRT-003 / MAP-015: at 1366×768, with a driver on the shuttle, \"Create Pick Me request\" can be reached in the shuttle's ⋯ menu @regression @edge", async ({
    page,
    frDashboardPage,
    pickmeDrivers,
  }) => {
    test.fail(true, "Known bug dc1ed545 (2026-12-07, staging): the fixed ⋯ menu is ~890 px tall with a driver and doesn't scroll, so its last items are below a 768 px screen. When this passes, delete this test.fail line.");
    const shuttle = await pickmeDrivers[0].holdShuttle();
    await frDashboardPage.goto(getBaseUrl());
    const { id } = await shuttleCard(page, shuttle);
    const item = (await new FrShuttleDriverMenu(page).openMenu(id)).locator(".pmc-from-shuttle");
    await expect(item).toBeAttached({ timeout: 30_000 });
    await item.scrollIntoViewIfNeeded({ timeout: 5_000 }).catch(() => undefined);
    const box = await item.evaluate((e) => {
      const r = e.getBoundingClientRect();
      return { top: Math.round(r.top), bottom: Math.round(r.bottom), screen: innerHeight };
    });
    console.log(`PM-CRT-003 1366x768 menu item at ${box.top}-${box.bottom} px, screen ${box.screen} px`);
    await expect(item, `item at ${box.top}-${box.bottom} px, screen ${box.screen} px`).toBeInViewport({ ratio: 1 });
  });
});

test.describe("Pick Me: Create & Assign from a shuttle card (writes, staging only) @fr-pickme @operator @crud", () => {
  // The ⋯ menu only fits a tall screen when the shuttle has a driver (card dc1ed545)
  test.use({ viewport: { width: 1920, height: 1080 } });
  let riderContext: APIRequestContext | undefined;
  let rider: PickmeRiderApi | undefined;
  let assigned: { uid: string; routeId: number }[] = [];

  test.afterEach(async ({ page, pickmeDrivers }, testInfo) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    const errors: string[] = [];
    for (const { uid, routeId } of assigned) {
      try {
        if ((await pickmeDrivers[0].findRequest(routeId, uid))?.accepted_by_me) await pickmeDrivers[0].moveToQueue(uid, "Automation cleanup");
      } catch (error) {
        errors.push(`back to queue ${uid}: ${(error as Error).message.split("\n")[0]}`);
      }
    }
    let lines: string[] = [];
    if (rider) {
      try {
        lines = await rider.cancelEverythingCreated();
      } catch (error) {
        errors.push((error as Error).message);
      }
    }
    if (riderContext) await riderContext.dispose();
    testInfo.annotations.push({ type: "restored", description: lines.join("; ") || "nothing created" });
    riderContext = undefined;
    rider = undefined;
    assigned = [];
    if (errors.length) throw new Error(`Cleanup failed: ${errors.join("; ")}`);
  });

  test("PM-CRT-003 / ASG-002: the shuttle card's \"Create Pick Me request\" opens the form for that shuttle and its route; Clear keeps the route; the plain form is unchanged afterwards (nothing sent) @regression @edge", async ({
    page,
    frDashboardPage,
    createPanel: form,
    pickmeApi,
    pickmeDrivers,
  }) => {
    let creates = 0;
    await page.route(CREATE, (r) => {
      creates++;
      return r.abort();
    });
    const [driver] = pickmeDrivers;
    const shuttle = await driver.holdShuttle();
    await frDashboardPage.goto(getBaseUrl());
    const { id } = await shuttleCard(page, shuttle);
    const menu = new FrShuttleDriverMenu(page);
    const item = (await menu.openMenu(id)).locator(".pmc-from-shuttle");
    await expect(item, "the menu offers Create Pick Me request").toBeVisible({ timeout: 30_000 });
    await expect(item).toContainText("Create Pick Me request");
    const routeId = Number(await item.getAttribute("data-route"));
    const route = ((await pickmeApi.createOptions()).data?.routes ?? []).find((r) => r.route_id === routeId);
    expect(route, `the card's route ${routeId} is a Pick Me route`).toBeTruthy();
    await item.click();

    await test.step("the form is for that shuttle and its route", async () => {
      await expect(form.panel).toBeVisible();
      await expect(form.panel.locator(".pmc-for")).toHaveText(`For ${shuttle} · ${route!.route_name}. After Create & Assign its driver is chosen first.`);
      await expect(form.dispatchButton).toHaveText("Create & Assign");
      await expect(form.routeSelect).toHaveValue(String(routeId));
      expect((await form.optionValues(form.stopSelect)).sort(), "only that route's on-demand stops").toEqual(route!.stops.map((s) => String(s.stop_id)).sort());
    });
    await test.step("Clear empties the rider fields but keeps the route (shuttle mode)", async () => {
      await form.nameInput.fill(NAME);
      await form.clearButton.click();
      await expect(form.nameInput).toHaveValue("");
      await expect(form.routeSelect).toHaveValue(String(routeId));
    });
    await test.step("submitting empty shows the rider message and sends nothing", async () => {
      await form.stopSelect.selectOption(String(route!.stops[0].stop_id));
      await form.dispatchButton.click();
      await expect(form.riderError).toHaveText("Please enter rider information");
    });
    await test.step("closed and reopened from the plain button: Create Dispatch, no shuttle line, no route", async () => {
      await form.closeButton.click();
      await expect(form.panel).toBeHidden();
      await form.open();
      await expect(form.dispatchButton).toHaveText("Create Dispatch");
      await expect(form.panel.locator(".pmc-for")).toBeHidden();
      await expect(form.routeSelect).toHaveValue("");
      await form.closeButton.click();
    });
    expect(creates, "no create was sent").toBe(0);
  });

  test("PM-CRT-003 / ASG-002: Create & Assign from a shuttle card: the assign card opens with that shuttle's driver chosen, and ASSIGN gives the request to that driver @regression", async ({
    page,
    playwright,
    frDashboardPage,
    createPanel: form,
    requestsPopup: popup,
    pickmeApi,
    pickmeDrivers,
    pickmeLive,
  }) => {
    const [driver] = pickmeDrivers;
    const shuttle = await driver.holdShuttle();
    await expect.poll(() => driver.heldShuttle(), { timeout: 60_000, message: "the driver server shows the shuttle as held" }).toBeGreaterThan(0);
    await frDashboardPage.goto(getBaseUrl());
    const { id } = await shuttleCard(page, shuttle);
    const item = (await new FrShuttleDriverMenu(page).openMenu(id)).locator(".pmc-from-shuttle");
    await expect(item).toBeVisible({ timeout: 30_000 });
    const routeId = Number(await item.getAttribute("data-route"));
    const route = ((await pickmeApi.createOptions()).data?.routes ?? []).find((r) => r.route_id === routeId);
    test.skip(!route || route.stops.length === 0, `The card's route ${routeId} has no on-demand stop`);
    const open = await pickmeApi.availability(routeId);
    test.skip(!open.data?.open, `Route ${routeId} doesn't take requests now: ${JSON.stringify(open.data)}`);
    const stop = route!.stops[0];

    riderContext = await playwright.request.newContext();
    rider = await PickmeRiderApi.guest(riderContext, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-pmshuttle-${Date.now().toString(36)}`);
    let sent: URLSearchParams | undefined;
    let uid = "";
    let createNote = "";
    // Never let the page's create through (it would text the phone typed in the form)
    await page.route(CREATE, async (r) => {
      sent = new URLSearchParams(r.request().postData() ?? "");
      try {
        const answer = await rider!.create({ route_id: routeId, stop_id: stop.stop_id, requested_capacity: 1, rider_name: NAME, rider_phone: noPhonePlaceholder(), note: NOTE });
        uid = String(answer.response.uid ?? "");
        createNote = `rider API ${answer.code} "${answer.message}"`;
        await r.fulfill({ json: answer.code === 200 ? { status: true, message: "", data: { uid } } : { status: false, message: answer.message } });
      } catch (error) {
        createNote = `rider API threw: ${(error as Error).message.split("\n")[0]}`;
        await r.abort();
      }
    });

    await item.click();
    await expect(form.dispatchButton).toHaveText("Create & Assign");
    await form.stopSelect.selectOption(String(stop.stop_id));
    await form.nameInput.fill(NAME);
    // The form needs a valid phone; the create is intercepted above, so nothing is sent
    await form.setPhoneCountry("in");
    await form.phoneInput.fill(pickmeLive.riderPhone.number);
    await expect(form.riderError).toHaveText("");
    await form.dispatchButton.click();

    await test.step("the page sent the card's route, the stop and the rider (intercepted)", async () => {
      await expect.poll(() => sent?.get("route_id"), { timeout: TIMEOUTS.NAVIGATION }).toBe(String(routeId));
      // The handler is still creating the stand-in request through the rider API
      await expect.poll(() => createNote, { timeout: TIMEOUTS.NAVIGATION, message: "the stand-in request answered" }).not.toBe("");
      expect(sent!.get("stop_id")).toBe(String(stop.stop_id));
      expect(sent!.get("rider_name")).toBe(NAME);
      expect(uid, `the no-phone request was created (${createNote})`).not.toBe("");
      await expect(form.panel).toBeHidden();
    });
    await test.step("the assign card opens on the new request with that shuttle's driver chosen", async () => {
      await expect(form.mapCard).toBeVisible({ timeout: 30_000 });
      await expect(form.mapCard).toContainText(NAME);
      const candidate = form.mapCandidate(driver.account.name);
      await expect(candidate.locator(".pm-cand-shuttle")).toHaveText(shuttle, { timeout: 30_000 });
      await expect(candidate.locator("input")).toBeChecked({ timeout: 15_000 });
      await expect(form.mapCard.locator(".pm-assign")).toHaveText(`ASSIGN ${driver.account.name.split(" ")[0]!.toUpperCase()}`);
    });
    await test.step("ASSIGN: the driver server gives it to that driver", async () => {
      const action = page.waitForResponse((r) => r.request().method() === "POST" && /\/driver\/api\/v1\/pickme-action\b/.test(r.url()), { timeout: TIMEOUTS.NAVIGATION });
      await form.mapCard.locator(".pm-assign").click();
      const answer = (await (await action).json()) as { code?: number; message?: string };
      expect(answer.code, answer.message).toBe(200);
      assigned.push({ uid, routeId });
    });
    await test.step("the bell card shows it accepted by that driver; the driver has it", async () => {
      const card = await popup.openAndFind(uid);
      await expect(card).toHaveAttribute("data-status", "accepted");
      await expect(card.locator(".pmn-driver")).toHaveText(driver.account.name);
      expect((await driver.findRequest(routeId, uid))?.accepted_by_me).toBe(true);
    });
  });
});
