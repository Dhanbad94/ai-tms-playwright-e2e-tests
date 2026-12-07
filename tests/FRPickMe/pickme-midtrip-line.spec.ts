import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-live-fixtures";
import { getBaseUrl, PICKME_ORG, PICKME_RIDER_HOSTS, PICKME_TEMP_SCHEDULE_ROUTE } from "./fixtures/pickme-test-data";
import { TIMEOUTS } from "../../constants";
import { noPhonePlaceholder, PickmeRiderApi } from "../../pages/FRPickMe";
import { isPickmeRequestOver } from "../../pages/FRPickMe/pickme-rider-seed";
import { PICKUP_STATUS, PickmeDriverApi, servedStops, StartedRun } from "../../pages/FRPickMe/pickme-driver-api";

/**
 * Pick Me map: a rider who joins a trip already running gets a line that
 * reaches their stop (plan PM-MAP-014, known bug 17-Nov #1).
 *
 * As built (staging-ecs, 2026-12-07):
 * - tms-driver pickMeOnRun adds the stop to the open run and rebuilds the
 *   run's road (runStopsChanged 'stop_added' → route_status pending → ready
 *   with Google's road, or fallback). fr_operations.route_polyline is
 *   "lat,lng*lat,lng"; each run stop has run_position (cumulative point
 *   count, so line[run_position - 1] is that stop).
 * - The dashboard (js-v1/pickme-map.js) reads it through
 *   web/dashboard/pickmeShuttle and, for the selected shuttle, draws
 *   drawRunDetours: previous stop → Pick Me stop → next stop, dashed purple,
 *   cut from the run's road by run_position (runStretch); a straight line
 *   only while the road isn't ready.
 *
 * Checked: the road is rebuilt with the stop on it (route_version goes up,
 * status ready), the road passes the stop, the stop's run_position lands on
 * it, and the line the page draws for the selected shuttle reaches it. Both
 * ways a rider joins: the operator assigns, the driver accepts.
 *
 * - Route 2500 (no schedule) and its on-demand stop 18617 "Udyog Marg
 *   Bridge", between 18616 "Sector 15A" and 18618 "Noida Sector-15" (like
 *   pickme-midtrip.spec.ts). No-phone requests (nobody is texted).
 * - REALLY starts a trip with driver 1 (driver API). Cleanup marks the rider
 *   no-show, ends the trip, cancels whatever is left, and proves no request
 *   of ours is open. Staging only, @crud, serial; never with another driver spec.
 */

const ROUTE = PICKME_TEMP_SCHEDULE_ROUTE;
const STOP = { id: 18617, name: "Udyog Marg Bridge" } as const;
const STOP_BEFORE = 18616;
const STOP_AFTER = 18618;
const NOTE = "QA-PM mid-trip line (no phone), cancelled by the test";
/** The road through the Pick Me stop is a real road: allow for the stop pin being off the carriageway. */
const NEAR_METRES = 60;
const PURPLE = "#7E73F6";

type LatLng = [number, number];
type ShuttleData = {
  operation: { id: string; route_status?: string; route_version?: string | number; route_polyline?: string | null } | null;
  stops: { stop_id: string | number; rs_type?: string | number; run_position?: string | number | null; skipped?: string | number }[];
};

function metres([lat1, lng1]: LatLng, [lat2, lng2]: LatLng): number {
  const rad = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * rad) / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lng2 - lng1) * rad) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(a));
}

/** Shortest distance from p to a path, in a flat frame around p (fine at these distances). */
function distanceToPath(path: LatLng[], p: LatLng): number {
  if (path.length === 1) return metres(path[0], p);
  const k = Math.cos((p[0] * Math.PI) / 180);
  let best = Infinity;
  for (let i = 0; i < path.length - 1; i++) {
    const ax = (path[i][1] - p[1]) * k, ay = path[i][0] - p[0];
    const dx = (path[i + 1][1] - p[1]) * k - ax, dy = path[i + 1][0] - p[0] - ay;
    const len = dx * dx + dy * dy;
    const t = len > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
    const x = ax + t * dx, y = ay + t * dy;
    best = Math.min(best, Math.sqrt(x * x + y * y) * 111320);
  }
  return best;
}

function parseLine(text: string | null | undefined): LatLng[] {
  return (text ?? "")
    .split("*")
    .map((point) => point.split(",").map(Number) as LatLng)
    .filter(([lat, lng]) => Number.isFinite(lat) && Number.isFinite(lng));
}

/** Record every google.maps.Polyline the page makes (installed before the page's scripts). */
async function recordPolylines(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __pmLines: unknown[]; google?: { maps?: { Polyline?: { __pm?: boolean; prototype: unknown } & (new (o: unknown) => unknown) } } };
    w.__pmLines = [];
    const timer = setInterval(() => {
      const maps = w.google?.maps;
      if (!maps?.Polyline || maps.Polyline.__pm) return;
      const Original = maps.Polyline;
      const Recording = function (this: unknown, options: unknown) {
        const line = new Original(options);
        w.__pmLines.push(line);
        return line;
      } as unknown as typeof Original;
      Recording.prototype = Original.prototype;
      Recording.__pm = true;
      maps.Polyline = Recording;
      clearInterval(timer);
    }, 20);
  });
}

/** Polylines on the map now, with their path and whether they carry the purple dash. */
async function visibleLines(page: Page): Promise<{ path: LatLng[]; purple: boolean }[]> {
  return page.evaluate((purple) => {
    type Line = { getMap(): unknown; getPath(): { getArray(): { lat(): number; lng(): number }[] }; get(key: string): unknown };
    return ((window as unknown as { __pmLines: Line[] }).__pmLines ?? [])
      .filter((l) => l.getMap())
      .map((l) => ({
        path: l.getPath().getArray().map((p) => [p.lat(), p.lng()] as [number, number]),
        purple: JSON.stringify(l.get("icons") ?? "").includes(purple),
      }));
  }, PURPLE);
}

test.use({ pickmeRole: "operator" });
test.describe.configure({ mode: "serial", retries: 0, timeout: 8 * 60 * 1000 });

test.describe("Pick Me map: the line for a rider who joined a running trip (writes, staging only) @fr-pickme @operator @crud @e2e", () => {
  let rider: PickmeRiderApi | undefined;
  let riderContext: APIRequestContext | undefined;
  let stopAt: LatLng;

  test.beforeEach(async ({ page, playwright, pickmeLive, pickmeApi }, testInfo) => {
    void pickmeLive; // staging-only gate
    const open = await pickmeApi.availability(ROUTE.routeId);
    test.skip(!open.data?.open, `Route ${ROUTE.routeId} takes no requests now: ${JSON.stringify(open.data)}`);
    const stop = ((await pickmeApi.createOptions()).data?.routes ?? []).find((r) => r.route_id === ROUTE.routeId)?.stops.find((s) => s.stop_id === STOP.id);
    test.skip(!stop, `Stop ${STOP.id} is not an on-demand stop of route ${ROUTE.routeId}`);
    stopAt = [Number(stop!.latitude), Number(stop!.longitude)];
    riderContext = await playwright.request.newContext();
    rider = await PickmeRiderApi.guest(riderContext, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-mapline-${testInfo.testId.slice(0, 8)}-${Date.now().toString(36)}`);
    await recordPolylines(page);
  });

  test.afterEach(async ({ pickmeDrivers }, testInfo) => {
    const [driver] = pickmeDrivers;
    const errors: string[] = [];
    try {
      for (const { uid } of rider?.created ?? []) {
        if (!(await driver.findRequest(ROUTE.routeId, uid))?.accepted_by_me) continue;
        const marked = await driver.markPickup(uid, PICKUP_STATUS.NO_SHOW);
        if (marked.code !== 200) await driver.moveToQueue(uid);
      }
      await driver.finishOpenTrip(ROUTE.routeId);
    } catch (error) {
      errors.push(`ending the trip: ${(error as Error).message.split("\n")[0]}`);
    }
    const lines: string[] = [];
    try {
      // A rider the driver marked (no show) is over though the request stays "accepted"
      for (const { uid, ownerKey } of rider?.created ?? []) {
        if (!isPickmeRequestOver((await rider!.read(uid, ownerKey)).response)) await rider!.cancel(uid, ownerKey);
        const after = (await rider!.read(uid, ownerKey)).response;
        lines.push(`${uid}: ${String(after.status)}${after.pickup_status === 0 ? " (no show)" : ""}`);
        if (!isPickmeRequestOver(after)) errors.push(`${uid} left open (${String(after.status)})`);
      }
    } finally {
      await riderContext?.dispose();
      riderContext = undefined;
    }
    testInfo.annotations.push({ type: "restored", description: lines.join("; ") || "nothing created" });
    rider = undefined;
    if (errors.length) throw new Error(`Cleanup failed: ${errors.join("; ")}`);
  });

  /** Driver 1 starts a run of its own on the route and arrives at Sector 15A (the stop before the rider's). */
  async function startRunToStopBefore(driver: PickmeDriverApi): Promise<StartedRun> {
    const started = await driver.startTrip(ROUTE.routeId, null, null);
    const run = { ...started, stops: servedStops(started.stops) };
    expect(run.stops.map((s) => s.stop_id), "the run starts without the on-demand stop").not.toContain(STOP.id);
    expect(run.stops.map((s) => s.stop_id)).toEqual(expect.arrayContaining([STOP_BEFORE, STOP_AFTER]));
    await driver.driveTo(run, STOP_BEFORE);
    return run;
  }

  async function newRequest(name: string): Promise<string> {
    const answer = await rider!.create({ route_id: ROUTE.routeId, stop_id: STOP.id, requested_capacity: 1, rider_name: name, rider_phone: noPhonePlaceholder(), note: NOTE });
    expect(answer.code, answer.message).toBe(200);
    return String(answer.response.uid);
  }

  /** Open the dashboard and select the driver's shuttle; returns what pickmeShuttle answered the page. */
  async function selectShuttle(page: Page, shuttleName: string): Promise<{ data: ShuttleData; vin: string }> {
    const card = page.locator('[id^="trackerids"]').filter({ has: page.locator(".shuttlefocus", { hasText: shuttleName }) }).first();
    await expect(card, `the card of ${shuttleName}`).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
    const answer = page.waitForResponse((r) => /\/web\/dashboard\/pickmeShuttle\b/.test(r.url()), { timeout: TIMEOUTS.NAVIGATION });
    await card.locator(".shuttlefocus").first().click();
    const response = await answer;
    const vin = new URL(response.url()).searchParams.get("vin") ?? "";
    return { data: ((await response.json()) as { data: ShuttleData }).data, vin };
  }

  /** The run's road through the Pick Me stop, as the driver server saved it, once rebuilt. */
  async function rebuiltRoad(pickmeApi: import("../../pages/FRPickMe").PickmeApi, vin: string, before: number): Promise<ShuttleData> {
    let data: ShuttleData | undefined;
    await expect
      .poll(
        async () => {
          data = (await pickmeApi.shuttle(vin)).data as unknown as ShuttleData;
          const op = data.operation;
          const onRun = data.stops.some((s) => Number(s.stop_id) === STOP.id);
          return onRun && op && Number(op.route_version) > before && op.route_status !== "pending" ? op.route_status : "waiting";
        },
        { timeout: 120_000, intervals: [2_000, 5_000], message: "the run's road is rebuilt with the stop on it (route_version up, not pending)" },
      )
      .toBe("ready");
    return data!;
  }

  async function checkLine(page: Page, pickmeApi: import("../../pages/FRPickMe").PickmeApi, shuttleName: string, before: number, id: string): Promise<void> {
    const vin = await test.step("the dashboard reads the driver's run (pickmeShuttle)", async () => (await selectShuttle(page, shuttleName)).vin);
    expect(vin, "the page asked for the shuttle by VIN").not.toBe("");
    const data = await test.step("the road is rebuilt with the Pick Me stop on it", async () => rebuiltRoad(pickmeApi, vin, before));
    const road = parseLine(data.operation!.route_polyline);
    const stop = data.stops.find((s) => Number(s.stop_id) === STOP.id)!;
    const position = Number(stop.run_position);
    const roadMiss = Math.round(distanceToPath(road, stopAt));
    const positionMiss = position > 0 && position <= road.length ? Math.round(metres(road[position - 1], stopAt)) : -1;
    console.log(`${id}: road ${road.length} points, version ${String(data.operation!.route_version)}; passes the stop at ${roadMiss} m; run_position ${position} is ${positionMiss} m from it`);
    test.info().annotations.push({ type: "observed", description: `road passes ${roadMiss} m from the stop; run_position ${position} → ${positionMiss} m` });
    await test.step(`the saved road passes the stop (≤ ${NEAR_METRES} m) and the stop's run_position lands on it`, async () => {
      expect(roadMiss, "nearest point of the run's road to the stop (m)").toBeLessThanOrEqual(NEAR_METRES);
      expect(positionMiss, `line[run_position - 1] to the stop (m), run_position ${position} of ${road.length}`).toBeGreaterThanOrEqual(0);
      expect(positionMiss).toBeLessThanOrEqual(NEAR_METRES);
    });
    await test.step("the page draws the detour on the road and it reaches the stop", async () => {
      // Select again now that the road is ready, so the page paints the rebuilt road
      await page.reload();
      await selectShuttle(page, shuttleName);
      await expect
        .poll(async () => (await visibleLines(page)).filter((l) => l.purple && l.path.length > 2).length, { timeout: 30_000, message: "a dashed purple road line is drawn" })
        .toBeGreaterThan(0);
      const drawn = (await visibleLines(page)).filter((l) => l.purple && l.path.length > 2);
      const miss = Math.round(Math.min(...drawn.map((l) => distanceToPath(l.path, stopAt))));
      console.log(`${id}: drawn detour (${drawn.map((l) => l.path.length).join(", ")} points) passes the stop at ${miss} m`);
      expect(miss, "the drawn detour to the stop (m)").toBeLessThanOrEqual(NEAR_METRES);
    });
  }

  test("PM-MAP-014: the operator assigns a driver who is mid-trip: the run's road is rebuilt through the Pick Me stop and the dashboard's line reaches it @regression @edge", async ({
    page,
    frDashboardPage,
    pickmeApi,
    pickmeDrivers,
    requestsPopup: popup,
  }) => {
    const [driver] = pickmeDrivers;
    const run = await startRunToStopBefore(driver);
    await frDashboardPage.goto(getBaseUrl());
    const { vin, data } = await selectShuttle(page, run.shuttleName);
    const before = Number(data.operation?.route_version ?? 0);
    const uid = await newRequest("QA PM Map Line Assign");
    await test.step("the operator assigns it to the driver on the trip", async () => {
      await popup.openAndFind(uid);
      const answer = await popup.assignTo(uid, driver.account.name);
      expect(answer.code, answer.message).toBe(200);
      expect((await driver.resumeRun()).stops.map((s) => s.stop_id), "the stop is on the run").toContain(STOP.id);
    });
    expect(vin).not.toBe("");
    await checkLine(page, pickmeApi, run.shuttleName, before, "PM-MAP-014 assign");
  });

  test("PM-MAP-014: the driver accepts a request while mid-trip: the run's road is rebuilt through the Pick Me stop and the dashboard's line reaches it @regression @edge", async ({
    page,
    frDashboardPage,
    pickmeApi,
    pickmeDrivers,
  }) => {
    const [driver] = pickmeDrivers;
    const run = await startRunToStopBefore(driver);
    await frDashboardPage.goto(getBaseUrl());
    const { data } = await selectShuttle(page, run.shuttleName);
    const before = Number(data.operation?.route_version ?? 0);
    const uid = await newRequest("QA PM Map Line Accept");
    await test.step("the driver accepts it from the driver app (driver API)", async () => {
      await expect.poll(async () => (await driver.findRequest(ROUTE.routeId, uid))?.status, { timeout: 60_000, message: "offered to the driver" }).toBe("pending");
      const answer = await driver.accept(uid);
      expect(answer.code, answer.message).toBe(200);
      expect((await driver.resumeRun()).stops.map((s) => s.stop_id), "the stop is on the run").toContain(STOP.id);
    });
    await checkLine(page, pickmeApi, run.shuttleName, before, "PM-MAP-014 accept");
  });
});
