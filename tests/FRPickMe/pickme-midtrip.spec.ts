import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-live-fixtures";
import { getBaseUrl, PICKME_ORG, PICKME_RIDER_HOSTS, PICKME_TEMP_SCHEDULE_ROUTE } from "./fixtures/pickme-test-data";
import { noPhonePlaceholder, PickmeRiderApi } from "../../pages/FRPickMe";
import { isPickmeRequestOver } from "../../pages/FRPickMe/pickme-rider-seed";
import { PICKUP_STATUS, PickmeDriverApi, servedStops, StartedRun } from "../../pages/FRPickMe/pickme-driver-api";

/**
 * Pick Me, the operator assigns a driver who is ALREADY OUT on the route
 * (plan PM-ASG-009 / ASG-010). tms-driver runAssign books the request on the
 * driver's running trip and pickMeOnRun puts its stop into the open run
 * (addRunStop), unless the run has already reached a stop after it.
 *
 * - Route 2500 "Lt. Vijyant Thapar Marg" (no schedule, takes requests at any
 *   time) and its on-demand stop 18617 "Udyog Marg Bridge", which sits between
 *   18616 "Sector 15A" and 18618 "Noida Sector-15" on the run.
 * - Requests come from the rider API with NO phone (nobody is texted).
 * - Each test REALLY starts a trip with an automation driver (driver API) and
 *   answers its rider itself (picked up), so cleanup never relies on end-trip
 *   with an unanswered rider (card 23a67060: a rider can be left accepted on
 *   a closed run). afterEach still marks / requeues / cancels whatever is left.
 * - Staging only, @crud, serial, one worker. The automation drivers are shared
 *   with the other Pick Me specs: a second driver-API login ends this one's
 *   trip, so never run two driver specs at once.
 */

const ROUTE = PICKME_TEMP_SCHEDULE_ROUTE;
const STOP = { id: 18617, name: "Udyog Marg Bridge" } as const;
const STOP_BEFORE = 18616;
const STOP_AFTER = 18618;
const NOTE = "QA-PM mid-trip assign (no phone), cancelled by the test";
/** Card updates arrive by socket, then a reload of pickmeRequests (1-20 s on staging). */
const LIVE_UPDATE = 45_000;

test.use({ pickmeRole: "operator" });
test.describe.configure({ mode: "serial", retries: 0, timeout: 6 * 60 * 1000 });

test.describe("Pick Me — the operator assigns a driver who is already on a trip @fr-pickme @operator @crud @e2e", () => {
  let rider: PickmeRiderApi;
  let riderContext: APIRequestContext;

  test.beforeEach(async ({ playwright, frDashboardPage, pickmeLive, pickmeApi }, testInfo) => {
    void pickmeLive; // staging-only gate
    const open = await pickmeApi.availability(ROUTE.routeId);
    test.skip(!open.data?.open, `Route ${ROUTE.routeId} takes no requests now: ${JSON.stringify(open.data)}`);
    riderContext = await playwright.request.newContext();
    rider = await PickmeRiderApi.guest(riderContext, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-midtrip-${testInfo.testId.slice(0, 8)}-${Date.now().toString(36)}`);
    await frDashboardPage.goto(getBaseUrl());
  });

  test.afterEach(async ({ pickmeDrivers }) => {
    const [driver] = pickmeDrivers;
    // A rider still on the run is answered first (no show), so end-trip has nobody to strand;
    // one accepted but not on the run goes back to the queue, so the rider can cancel it.
    for (const { uid } of rider?.created ?? []) {
      if (!(await driver.findRequest(ROUTE.routeId, uid))?.accepted_by_me) continue;
      const marked = await driver.markPickup(uid, PICKUP_STATUS.NO_SHOW);
      if (marked.code !== 200) await driver.moveToQueue(uid);
    }
    await driver.finishOpenTrip(ROUTE.routeId);
    try {
      // A rider the driver marked (picked up / no show) is over even though the request stays "accepted".
      const leftOpen: string[] = [];
      for (const { uid, ownerKey } of rider?.created ?? []) {
        if (!isPickmeRequestOver((await rider.read(uid, ownerKey)).response)) await rider.cancel(uid, ownerKey);
        const after = (await rider.read(uid, ownerKey)).response;
        if (!isPickmeRequestOver(after)) leftOpen.push(`${uid} (${String(after.status)})`);
      }
      expect(leftOpen, "Pick Me requests left open after cleanup").toEqual([]);
    } finally {
      await riderContext?.dispose();
    }
  });

  async function newRequest(name: string): Promise<string> {
    const answer = await rider.create({ route_id: ROUTE.routeId, stop_id: STOP.id, requested_capacity: 1, rider_name: name, rider_phone: noPhonePlaceholder(), note: NOTE });
    expect(answer.code, answer.message).toBe(200);
    return String(answer.response.uid);
  }

  /** The driver starts a trip of their own on the route; returns the run with only the stops it serves. */
  async function startRun(driver: PickmeDriverApi): Promise<StartedRun> {
    const run = await driver.startTrip(ROUTE.routeId, null, null);
    const served = servedStops(run.stops);
    expect(served.map((s) => s.stop_id), "the run starts without the on-demand stop").not.toContain(STOP.id);
    expect(served.map((s) => s.stop_id)).toEqual(expect.arrayContaining([STOP_BEFORE, STOP_AFTER]));
    return { ...run, stops: served };
  }

  /** Leave every stop up to and including `stopId` (arrive + depart), then arrive at the next one. */
  async function driveThrough(driver: PickmeDriverApi, run: StartedRun, stopId: number): Promise<void> {
    const at = run.stops.findIndex((s) => s.stop_id === stopId);
    expect(at, `stop ${stopId} is on the run`).toBeGreaterThan(-1);
    const after = run.stops[at + 1];
    // driveTo arrives at `after` too; that is where the shuttle stands.
    await driver.driveTo({ ...run, stops: run.stops.slice(0, at + 2) }, after.stop_id);
  }

  test("PM-ASG-009: the operator assigns a driver who is mid-trip on the route → the request joins the running trip (Heading to pickup at once, the stop is added to the run); the driver serves it → Trip completed @regression", async ({
    pickmeDrivers,
    requestsPopup: popup,
  }) => {
    const [driver] = pickmeDrivers;
    const run = await test.step("the driver starts a trip on the route and drives up to Sector 15A (the stop before the rider's)", async () => {
      const started = await startRun(driver);
      await driver.driveTo(started, STOP_BEFORE);
      return started;
    });
    const uid = await newRequest("QA PM Midtrip Join");
    const card = await popup.openAndFind(uid);
    const notificationId = String(await card.getAttribute("data-notification-id"));

    await test.step("the Assign list shows the driver on a trip of this route, assignable", async () => {
      await popup.openAssign(uid);
      const row = popup.driverRow(driver.account.name);
      await expect(row).toHaveAttribute("data-assignable", "1");
      await expect(row.locator(".driver-route")).toHaveText(`On a trip · ${ROUTE.routeName}`);
      await expect(row).not.toContainText("already passed this stop");
      await popup.assignCancelButton.click();
    });

    await test.step("assigned: the card goes straight to Heading to pickup (no Waiting for trip start)", async () => {
      const answer = await popup.assignTo(uid, driver.account.name);
      expect(answer.code, answer.message).toBe(200);
      await expect(card.locator(".pmn-pill")).toHaveText(/^Heading to pickup/, { timeout: LIVE_UPDATE });
      await expect(card.locator(".pmn-driver")).toHaveText(driver.account.name);
      expect((await driver.findRequest(ROUTE.routeId, uid))?.accepted_by_me, "the driver has it").toBe(true);
    });

    const now = await test.step("the rider's stop is now on the running run, in route order", async () => {
      const resumed = await driver.resumeRun();
      expect(resumed.operationId, "the same run, not a new one").toBe(run.operationId);
      const ids = resumed.stops.map((s) => s.stop_id);
      expect(ids.indexOf(STOP.id), "added after Sector 15A").toBe(ids.indexOf(STOP_BEFORE) + 1);
      expect(ids.indexOf(STOP_AFTER), "and before Noida Sector-15").toBe(ids.indexOf(STOP.id) + 1);
      return resumed;
    });

    await test.step("the driver reaches the stop and picks the rider up: Picked up · time", async () => {
      // run-stop-progress keeps the first value of a repeat, so the run is replayed from its start
      await driver.driveTo(now, STOP.id);
      const marked = await driver.markPickup(uid, PICKUP_STATUS.PICKED_UP);
      expect(marked.code, marked.message).toBe(200);
      await expect(card.locator(".pmn-pill")).toHaveText(/^Picked up · \d{1,2}:\d{2}\s?[AP]M$/i, { timeout: LIVE_UPDATE });
    });

    await test.step("the trip ends: History shows Trip completed with the driver", async () => {
      const ended = await driver.endTrip(ROUTE.routeId);
      expect(ended.code, ended.message).toBe(200);
      await expect(card).toHaveCount(0, { timeout: LIVE_UPDATE });
      await popup.historyTab.click();
      const history = popup.historyRow(notificationId);
      await expect(history).toBeVisible({ timeout: LIVE_UPDATE });
      await expect(history.locator(".pmn-pill")).toHaveText("Trip completed");
      await expect(history.locator(".pmn-driver")).toHaveText(driver.account.name);
    });
  });

  test("PM-ASG-010: assigning a driver whose running trip has already driven past the on-demand stop must not answer \"Driver assigned\" while the stop stays off their trip @regression @negative", async ({
    pickmeDrivers,
    requestsPopup: popup,
  }) => {
    test.info().annotations.push({ type: "issue", description: "Roadmap card d7c35b87: the assign succeeds and the stop is not added to the trip" });
    test.fail(true, "Card d7c35b87: runAssign ignores addRunStop's \"The shuttle has already passed this stop.\" and answers Driver assigned");
    const [driver] = pickmeDrivers;
    const run = await startRun(driver);
    await test.step("the driver drives past the on-demand stop (arrives at Noida Sector-15)", async () => {
      await driveThrough(driver, run, STOP_BEFORE);
    });
    const uid = await newRequest("QA PM Midtrip Passed");
    await popup.openAndFind(uid);

    await test.step("the Assign list shows the driver on a trip of this route, still assignable", async () => {
      await popup.openAssign(uid);
      const row = popup.driverRow(driver.account.name);
      await expect(row.locator(".driver-route")).toHaveText(`On a trip · ${ROUTE.routeName}`);
      // pickme-drivers flags passed_stop only for a stop the run has LEFT, so a driver who drove past an
      // on-demand stop their run never served is not flagged (card d7c35b87). Recorded, not asserted.
      const flagged = (await row.innerText()).includes("already passed this stop");
      test.info().annotations.push({ type: "passed_stop note shown", description: String(flagged) });
      await popup.assignCancelButton.click();
    });

    await test.step("assigning them is refused, or the stop is on their trip (never assigned with the stop missing)", async () => {
      const answer = await popup.assignTo(uid, driver.account.name);
      const onRun = (await driver.resumeRun()).stops.some((s) => s.stop_id === STOP.id);
      expect(answer.code !== 200 || onRun, `assign answered ${answer.code} "${answer.message}", stop on the run: ${onRun}`).toBe(true);
    });
  });
});
