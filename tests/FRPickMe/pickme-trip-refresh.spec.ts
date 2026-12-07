import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-live-fixtures";
import { getBaseUrl, PICKME_ORG, PICKME_RIDER_HOSTS, PICKME_TEMP_SCHEDULE_ROUTE } from "./fixtures/pickme-test-data";
import { noPhonePlaceholder, PickmeRiderApi } from "../../pages/FRPickMe";
import { FrPickmeMap } from "../../pages/FRPickMe/fr-pickme-map.page";
import { PICKUP_STATUS, servedStops } from "../../pages/FRPickMe/pickme-driver-api";
import { isPickmeRequestOver } from "../../pages/FRPickMe/pickme-rider-seed";

/**
 * Pick Me, the operator's view follows Start Trip quickly (plan PM-TRIP-005,
 * known F2 "30 s runFor cache"). pickme-map.js caches each shuttle's run
 * (pickmeShuttle) for 30 s; a popup opened before the trip started must not
 * keep the old answer. As built (TMSLive staging-ecs): the driver server's
 * driver_trip_update makes the page reload pickmeRequests, every reload
 * empties the cache (onRows), and an open accepted card whose progress changed
 * is drawn again with a fresh pickmeShuttle (showConnection).
 *
 * The test measures it end to end: with the request's map card open (opened
 * from the shuttle's Pick Me line in the left list, not a Google Maps pin),
 * the driver starts the trip and, within 30 s of Start Trip, both the shuttle
 * line and the open card must show the running trip.
 *
 * - Route 2500 (no schedule), on-demand stop 18617; a no-phone request (nobody
 *   is texted) that the automation driver accepts itself (driver API), so the
 *   operator's assign never moves the shuttle to another route.
 * - The driver REALLY starts a trip, picks the rider up and ends it. afterEach
 *   marks / requeues / cancels whatever is left and reads every request back.
 * - Staging only, @crud, one worker. The automation drivers are shared with
 *   the other Pick Me specs (and another worktree): never run two driver
 *   specs at the same time.
 */

const ROUTE = PICKME_TEMP_SCHEDULE_ROUTE;
const STOP = { id: 18617, name: "Udyog Marg Bridge" } as const;
const NOTE = "QA-PM trip refresh (no phone), cancelled by the test";
/** The plan's bound: the operator sees a started trip within 30 s. */
const REFRESH_BOUND_MS = 30_000;
const NOT_STARTED = /^Joins the route when (the driver starts a trip|the trip starts)\.$/;

test.use({ pickmeRole: "operator" });
test.describe.configure({ mode: "serial", retries: 0, timeout: 6 * 60 * 1000 });

test.describe("Pick Me — the operator's view follows Start Trip within 30 s @fr-pickme @operator @crud @e2e", () => {
  let rider: PickmeRiderApi;
  let riderContext: APIRequestContext;

  test.beforeEach(async ({ playwright, frDashboardPage, pickmeLive, pickmeApi }, testInfo) => {
    void pickmeLive; // staging-only gate
    const open = await pickmeApi.availability(ROUTE.routeId);
    test.skip(!open.data?.open, `Route ${ROUTE.routeId} takes no requests now: ${JSON.stringify(open.data)}`);
    riderContext = await playwright.request.newContext();
    rider = await PickmeRiderApi.guest(riderContext, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-triprefresh-${testInfo.testId.slice(0, 8)}-${Date.now().toString(36)}`);
    await frDashboardPage.goto(getBaseUrl());
  });

  test.afterEach(async ({ pickmeDrivers }) => {
    const [driver] = pickmeDrivers;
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

  test("PM-TRIP-005: with the accepted request's map card open, Start Trip shows on the shuttle's Pick Me line and in the open card within 30 s (no stale run from the 30 s cache) @regression", async ({
    page,
    pickmeDrivers,
  }) => {
    const [driver] = pickmeDrivers;
    const map = new FrPickmeMap(page);
    const riderName = "QA PM Trip Refresh";

    const uid = await test.step("the driver holds a shuttle and accepts a new request at Udyog Marg Bridge", async () => {
      await driver.holdShuttle();
      const created = await rider.create({ route_id: ROUTE.routeId, stop_id: STOP.id, requested_capacity: 1, rider_name: riderName, rider_phone: noPhonePlaceholder(), note: NOTE });
      expect(created.code, created.message).toBe(200);
      const id = String(created.response.uid);
      await expect.poll(async () => (await driver.findRequest(ROUTE.routeId, id))?.status, { message: "offered to the driver", timeout: 60_000 }).toBe("pending");
      const accepted = await driver.accept(id);
      expect(accepted.code, accepted.message).toBe(200);
      return id;
    });

    const line = page.locator(".pickme-card-slot .pickme-eta-wrap").filter({ hasText: riderName });
    const connect = map.card.locator(".pm-connect");

    await test.step("the shuttle's Pick Me line says Waiting for trip start; its map card says the pickup joins when the trip starts", async () => {
      await expect(line.locator(".pickme-main")).toHaveText(`Waiting for trip start · ${riderName}`, { timeout: 60_000 });
      await line.click();
      await expect(map.card).toHaveAttribute("data-kind", "request");
      await expect(map.card).toContainText(riderName);
      await expect(connect).toHaveText(NOT_STARTED);
    });

    const startedAt = await test.step("the driver starts the trip (driver API)", async () => {
      const row = await driver.findRequest(ROUTE.routeId, uid);
      expect(row?.accepted_by_me, "the driver has it").toBe(true);
      const t0 = Date.now();
      const run = await driver.startTrip(ROUTE.routeId, row?.trip_id || null, row?.service_date ?? null);
      expect(servedStops(run.stops).map((s) => s.stop_id), "the rider's stop is on the run").toContain(STOP.id);
      return { t0, run };
    });

    await test.step("within 30 s of Start Trip: the line says Heading to pickup and the open card shows the running trip", async () => {
      const left = () => Math.max(1_000, startedAt.t0 + REFRESH_BOUND_MS - Date.now());
      await expect(line.locator(".pickme-main")).toHaveText(`Heading to pickup · ${riderName}`, { timeout: left() });
      // On the run the card no longer waits for a trip: empty, or only a note about the road being calculated.
      await expect(connect).not.toHaveText(NOT_STARTED, { timeout: left() });
      await expect(connect).not.toContainText("Not on this trip's stop list yet", { timeout: left() });
      await expect(map.card).toHaveAttribute("data-kind", "request");
      test.info().annotations.push({ type: "operator saw the trip after", description: `${((Date.now() - startedAt.t0) / 1000).toFixed(1)} s` });
    });

    await test.step("the driver picks the rider up and ends the trip (nothing left open)", async () => {
      await driver.driveTo({ ...startedAt.run, stops: servedStops(startedAt.run.stops) }, STOP.id);
      const marked = await driver.markPickup(uid, PICKUP_STATUS.PICKED_UP);
      expect(marked.code, marked.message).toBe(200);
      const ended = await driver.endTrip(ROUTE.routeId);
      expect(ended.code, ended.message).toBe(200);
    });
  });
});
