import { test, expect } from "./fixtures/pickme-live-fixtures";
import { getBaseUrl } from "./fixtures/pickme-test-data";
import { PICKUP_STATUS } from "../../pages/FRPickMe/pickme-driver-api";

/**
 * Pick Me, the operator follows an assigned request through the REAL trip
 * (plan LIFE-003, E2E): the operator assigns it from the bell, the driver
 * starts the trip it was booked on, reaches the rider's stop, marks the rider
 * picked up or no-show, and ends the trip (driver API). The operator's card
 * follows each step (the driver server tells the page with driver_trip_update
 * / pickme_pickup_status) and the request ends in History.
 * PM-E2E-007 is new (no-show variant of E2E-004; add it to the plan).
 *
 * - Staging only, @crud, serial (one active request per phone); run with
 *   PW_WORKERS=1. Each test REALLY starts and ends a trip on route 2499 with
 *   an automation driver and one of the org's shuttles.
 * - The driver fixture ends any trip still open (unmarked riders become
 *   no-show) and gives the shuttle back; the rider fixture checks the request
 *   is over.
 * - Skips when the route takes no requests right now (API reason).
 */

test.use({ pickmeRole: "operator" });
test.describe.configure({ mode: "serial" });

/** Card updates arrive by socket, then a reload of pickmeRequests (1-20 s on staging). */
const LIVE_UPDATE = 45_000;

test.describe("Pick Me — the operator follows a request through the trip @fr-pickme @operator @crud @e2e", () => {
  test.beforeEach(async ({ frDashboardPage }) => {
    await frDashboardPage.goto(getBaseUrl());
  });

  test("PM-E2E-004 / LIFE-003 / TRIP-001 / TRIP-002: assigned → trip starts (Heading to pickup) → picked up (Picked up · time) → trip ends (History \"Trip completed\", with the driver) @regression", async ({
    seedRequest,
    pickmeRider,
    pickmeDrivers,
    pickmeLive,
    requestsPopup: popup,
    frDashboardPage,
  }) => {
    const [driver] = pickmeDrivers;
    // A shuttle on the request's route: another route's shuttle makes ASSIGN ask to change its route.
    await driver.holdShuttle(await frDashboardPage.shuttleVinsOnRoute(pickmeLive.route.id));
    const uid = await seedRequest("QA PM Trip");
    const card = await popup.openAndFind(uid);
    const notificationId = String(await card.getAttribute("data-notification-id"));

    await test.step("the operator assigns it: Waiting for trip start", async () => {
      const answer = await popup.assignTo(uid, driver.account.name);
      expect(answer.code, answer.message).toBe(200);
      await expect(card.locator(".pmn-pill")).toHaveText("Waiting for trip start");
    });

    const run = await test.step("the driver starts the trip the request was booked on: Heading to pickup", async () => {
      const row = await driver.findRequest(pickmeLive.route.id, uid);
      expect(row?.accepted_by_me, "the assigned driver has the request").toBe(true);
      const started = await driver.startTrip(pickmeLive.route.id, row?.trip_id ?? null, row?.service_date ?? null);
      expect(started.stops.map((s) => s.stop_id), "the rider's stop is on the run").toContain(pickmeLive.onDemandStop.id);
      await expect(card.locator(".pmn-pill")).toHaveText(/^Heading to pickup/, { timeout: LIVE_UPDATE });
      await expect(card.locator(".pmn-driver")).toHaveText(driver.account.name);
      expect((await pickmeRider.read(uid)).response.pickup_state).toBe("on_trip");
      return started;
    });

    await test.step("the driver reaches the stop and marks the rider picked up: Picked up · time", async () => {
      await driver.driveTo(run, pickmeLive.onDemandStop.id);
      const marked = await driver.markPickup(uid, PICKUP_STATUS.PICKED_UP);
      expect(marked.code, marked.message).toBe(200);
      await expect(card.locator(".pmn-pill")).toHaveText(/^Picked up · \d{1,2}:\d{2}\s?[AP]M$/i, { timeout: LIVE_UPDATE });
      expect((await pickmeRider.read(uid)).response.pickup_state).toBe("picked_up");
    });

    await test.step("the driver ends the trip: the request leaves Active and History shows it served by the driver", async () => {
      const ended = await driver.endTrip(pickmeLive.route.id);
      expect(ended.code, ended.message).toBe(200);
      await expect(card).toHaveCount(0, { timeout: LIVE_UPDATE });
      await popup.historyTab.click();
      const history = popup.historyRow(notificationId);
      await expect(history).toBeVisible({ timeout: LIVE_UPDATE });
      await expect(history.locator(".pmn-pill")).toHaveText("Trip completed");
      await expect(history.locator(".pmn-ic")).toHaveClass(/pmn-ic-done/);
      await expect(history.locator(".pmn-driver")).toHaveText(driver.account.name);
      expect((await pickmeRider.read(uid)).response).toMatchObject({ pickup_state: "picked_up", run_ended: true });
    });
  });

  test("PM-E2E-007: the driver marks the rider no-show → card No-show; after the trip ends History shows \"No-show\", the driver and why @regression", async ({
    seedRequest,
    pickmeRider,
    pickmeDrivers,
    pickmeLive,
    requestsPopup: popup,
    frDashboardPage,
  }) => {
    const [driver] = pickmeDrivers;
    // A shuttle on the request's route: another route's shuttle makes ASSIGN ask to change its route.
    await driver.holdShuttle(await frDashboardPage.shuttleVinsOnRoute(pickmeLive.route.id));
    const uid = await seedRequest("QA PM NoShow");
    const card = await popup.openAndFind(uid);
    const notificationId = String(await card.getAttribute("data-notification-id"));
    const answer = await popup.assignTo(uid, driver.account.name);
    expect(answer.code, answer.message).toBe(200);

    const row = await driver.findRequest(pickmeLive.route.id, uid);
    const run = await driver.startTrip(pickmeLive.route.id, row?.trip_id ?? null, row?.service_date ?? null);
    await driver.driveTo(run, pickmeLive.onDemandStop.id);

    await test.step("no-show: the card says No-show", async () => {
      const marked = await driver.markPickup(uid, PICKUP_STATUS.NO_SHOW);
      expect(marked.code, marked.message).toBe(200);
      await expect(card.locator(".pmn-pill")).toHaveText("No-show", { timeout: LIVE_UPDATE });
      await expect(card).toHaveClass(/pmn-card-miss/);
      expect((await pickmeRider.read(uid)).response.pickup_state).toBe("no_show");
    });

    await test.step("the trip ends: History shows it missed, with the driver", async () => {
      expect((await driver.endTrip(pickmeLive.route.id)).code).toBe(200);
      await expect(card).toHaveCount(0, { timeout: LIVE_UPDATE });
      await popup.historyTab.click();
      const history = popup.historyRow(notificationId);
      await expect(history).toBeVisible({ timeout: LIVE_UPDATE });
      await expect(history.locator(".pmn-pill")).toHaveText("No-show");
      await expect(history.locator(".pmn-ic")).toHaveClass(/pmn-ic-miss/);
      await expect(history.locator(".pmn-driver")).toHaveText(driver.account.name);
      await expect(history.locator(".pmn-reason")).toHaveText("The driver marked the rider as not at the stop");
    });
  });
});
