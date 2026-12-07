import { test, expect } from "./fixtures/pickme-live-fixtures";
import { getBaseUrl } from "./fixtures/pickme-test-data";
import { TIMEOUTS } from "../../constants";
import { FrPickmeMap } from "../../pages/FRPickMe/fr-pickme-map.page";

/**
 * Pick Me, what the operator sees LIVE when a rider asks or cancels (plan
 * PM-BELL / PM-MAP, phase P5; RID-013 operator side): the dashboard is open
 * and idle, a rider creates a request through the rider API, and the page
 * must alert without a reload (driver server socket new_fr_pickme_request).
 *
 * - Staging only, @crud, serial (one active request per phone); run with
 *   PW_WORKERS=1. The rider fixture cancels whatever is left and fails the
 *   test if a request stays open.
 * - Skips when the route takes no requests right now (API reason).
 */

test.use({ pickmeRole: "operator" });
test.describe.configure({ mode: "serial", timeout: 240_000 });

/** Socket delivery plus the page's own re-read of pickmeRequests (1-20 s on staging). */
const LIVE = 45_000;

test.describe("Pick Me — live alerts on the operator dashboard @fr-pickme @operator @crud @e2e", () => {
  test.beforeEach(async ({ frDashboardPage }) => {
    await frDashboardPage.goto(getBaseUrl());
  });

  test("PM-BELL-001 / BELL-004 / RID-013: a new request alerts live (toast, banner, badge +1, stop chip); View Requests opens it and hides the banner; the rider cancels → the card leaves; the next request brings the banner back @regression", async ({
    page,
    seedRequest,
    pickmeRider,
    pickmeLive,
    pickmeApi,
    requestsPopup: popup,
  }) => {
    const map = new FrPickmeMap(page);
    const toasts = await popup.recordToasts();
    const badgeBefore = await popup.badgeCount();

    const uid = await test.step("a rider asks: toast, banner with the pending count, badge +1, the stop's chip", async () => {
      const created = await seedRequest("QA PM Live");
      await expect.poll(toasts, { timeout: LIVE }).toContain(`New Ride Request | 1 Rider at ${pickmeLive.onDemandStop.name}`);
      const pending = ((await pickmeApi.requests()).data.today as { status?: string }[]).filter((r) => r.status === "pending").length;
      await expect(map.banner).toBeVisible();
      await expect(map.bannerText).toHaveText(pending === 1 ? "You've a New Pick Me Request" : "You've New Pick Me Requests");
      await expect(map.bannerCount).toHaveText(String(pending));
      await expect.poll(() => popup.badgeCount(), { timeout: LIVE }).toBe(badgeBefore + 1);
      const chip = map.stopChip(pickmeLive.onDemandStop.name);
      await expect(chip).toBeVisible({ timeout: LIVE });
      await expect(chip).toContainText(/needs? a driver/);
      return created;
    });

    await test.step("View Requests: the bell list opens on the card; the banner hides", async () => {
      await map.viewRequestsButton.click();
      await expect(popup.popup).toHaveClass(/\bshow\b/);
      await expect(popup.card(uid)).toBeVisible({ timeout: LIVE });
      await expect(map.banner).toBeHidden();
    });

    await test.step("the rider cancels: the card leaves the list live, the badge goes back", async () => {
      const cancelled = await pickmeRider.cancel(uid, "Plans changed");
      expect(cancelled.code, cancelled.message).toBe(200);
      await expect(popup.card(uid)).toHaveCount(0, { timeout: LIVE });
      await expect.poll(() => popup.badgeCount(), { timeout: LIVE }).toBe(badgeBefore);
    });

    await test.step("the next request brings the banner back", async () => {
      // The map has taken the cancel in (its chip for the stop is gone) before the next request arrives.
      await expect(map.stopChip(pickmeLive.onDemandStop.name)).toHaveCount(0, { timeout: LIVE });
      const next = await seedRequest("QA PM Again");
      await expect(map.banner).toBeVisible({ timeout: LIVE });
      await expect(popup.card(next)).toHaveCount(1, { timeout: LIVE });
    });
  });

  test("PM-MAP-002 / MAP-008: the stop chip opens the map card: stop, route, waiting count, the rider, the drivers, REJECT and ASSIGN @regression", async ({
    page,
    seedRequest,
    pickmeLive,
    requestsPopup: popup,
  }) => {
    const map = new FrPickmeMap(page);
    await seedRequest("QA PM Chip");
    const chip = map.stopChip(pickmeLive.onDemandStop.name);
    await expect(chip).toBeVisible({ timeout: LIVE });
    await chip.click();
    await expect(map.card).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
    await expect(map.card).toContainText(pickmeLive.onDemandStop.name);
    await expect(map.card).toContainText(pickmeLive.route.name);
    await expect(map.card).toContainText(/request needs? a driver/);
    await expect(map.card).toContainText("QA PM Chip");
    await expect(map.card.getByRole("button", { name: "REJECT" })).toBeVisible();
    await expect(map.card.locator(".pm-assign")).toBeVisible();
    void popup;
  });

  test("PM-RID-013: the rider cancels while the operator has the Assign panel open → \"Request cancelled\" toast, the panel closes, the card leaves @regression @negative", async ({
    seedRequest,
    pickmeRider,
    requestsPopup: popup,
  }) => {
    const toasts = await popup.recordToasts();
    const uid = await seedRequest("QA PM Cancel");
    await popup.openAndFind(uid);
    await popup.openAssign(uid);

    const cancelled = await pickmeRider.cancel(uid, "Plans changed");
    expect(cancelled.code, cancelled.message).toBe(200);
    await expect.poll(toasts, { timeout: LIVE }).toContain("Request cancelled | The rider cancelled that request.");
    await expect(popup.assignPanel).toHaveCount(0);
    await expect(popup.card(uid)).toHaveCount(0, { timeout: LIVE });
  });

  test("PM-BELL-003: a reload shows the same request once (no duplicate cards), with the same badge @regression", async ({
    page,
    seedRequest,
    frDashboardPage,
    requestsPopup: popup,
  }) => {
    const uid = await seedRequest("QA PM Reload");
    await popup.openAndFind(uid);
    const badge = await popup.badgeCount();
    await frDashboardPage.goto(getBaseUrl());
    await popup.openAndFind(uid);
    await expect(popup.card(uid)).toHaveCount(1);
    expect(await popup.badgeCount()).toBe(badge);
    void page;
  });
});
