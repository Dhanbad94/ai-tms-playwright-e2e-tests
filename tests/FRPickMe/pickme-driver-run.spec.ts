import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-live-fixtures";
import { PICKME_ORG, PICKME_RIDER_HOSTS, PICKME_TEMP_SCHEDULE_ROUTE } from "./fixtures/pickme-test-data";
import { noPhonePlaceholder, PickmeRiderApi } from "../../pages/FRPickMe";
import { PICKUP_STATUS, type StartedRun } from "../../pages/FRPickMe/pickme-driver-api";

/**
 * The driver's run as the driver server builds it, at the driver API layer
 * (what the driver app draws and reads):
 *
 * PM-DRV-003: Start Trip puts an accepted Pick Me stop at its place in the
 * run's stop list (POST /new-start-trip stop_list).
 *
 * stop_list lists every stop of the route in route order. A stop the run
 * serves has seq >= 0 (0, 1, 2 … in driving order); an on-demand stop with no
 * accepted request has seq -1 and is not driven ("This stop is not on your
 * running trip"). An accepted on-demand stop is added (is_added) with the seq
 * of its place in the route, between the route stops around it, and its
 * planned arrive_at falls between theirs.
 *
 * PM-DRV-009: the driver app (and this client) send no timezone. A run
 * started with no service date gets the driver server's "today"
 * (operation.service_date, read back through /resume-trip); it must be the
 * org's date (Asia/Kolkata), not America/Chicago's (known risk, plan finding
 * 8). The two dates differ only from 00:00 to about 11:30 IST, so the test
 * runs only then and skips otherwise (dispatch it by hand in that window).
 *
 * - Staging only, @crud, serial, one worker. Route 2500 (unscheduled: a run of
 *   its own), driver 1 through the driver API. Requests come from the rider API
 *   with NO phone, so no rider is texted.
 * - Cleanup: accepted requests go back to the queue (or are marked no-show if
 *   the run refuses that), every request is cancelled as the rider and read
 *   back closed, the run is ended and the shuttle given back.
 * - Logs the automation drivers in through the driver API, which signs the
 *   driver app out on any phone using those accounts (automation-only).
 */

const ROUTE = PICKME_TEMP_SCHEDULE_ROUTE.routeId;
const NOTE = "QA-PM stop order test (no phone), cancelled by the test";

/** A stop of stop_list as the driver server sends it (the fields this spec reads). */
type ListStop = { stop_id: number; name: string; seq: number; is_on_demand: boolean; is_added: boolean; arrive_at: string; depart_at: string; occurrence?: number; accepted?: { request_id: string }[] };

/** YYYY-MM-DD in `timeZone` now. */
const dateIn = (timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());

const listStops = (run: StartedRun) => run.stops as unknown as ListStop[];
const served = (stops: ListStop[]) => stops.filter((s) => Number(s.seq) >= 0);
/** Planned time at a stop: its arrival, or its departure for the first stop (no arrival). */
const planned = (s: ListStop) => Date.parse(s.arrive_at || s.depart_at);

/** Every served stop: seq 0..n-1 in the route's order, planned arrivals in that order. */
function expectDrivingOrder(stops: ListStop[]): void {
  const run = served(stops);
  expect(run.map((s) => Number(s.seq)), "served stops are numbered 0..n-1 in route order").toEqual(run.map((_, i) => i));
  const arrivals = run.slice(1).map((s) => Date.parse(s.arrive_at));
  expect(arrivals.every((t) => !Number.isNaN(t)), `every stop after the first has a planned arrival: ${run.map((s) => s.arrive_at).join(", ")}`).toBe(true);
  for (let i = 1; i < arrivals.length; i++) expect(arrivals[i], `${run[i + 1].name} is planned after ${run[i].name}`).toBeGreaterThan(arrivals[i - 1]);
}

/** The route stops served right before and after `stopId` in stop_list order. */
function neighbours(stops: ListStop[], stopId: number): { before?: ListStop; after?: ListStop } {
  const i = stops.findIndex((s) => s.stop_id === stopId);
  const before = [...stops.slice(0, i)].reverse().find((s) => Number(s.seq) >= 0);
  const after = stops.slice(i + 1).find((s) => Number(s.seq) >= 0);
  return { before, after };
}

test.describe("Pick Me: the driver's run (stop order, service date) through the driver API (writes, staging only) @fr-pickme @operator @crud", () => {
  test.use({ pickmeRequired: false });
  test.describe.configure({ mode: "serial", retries: 0, timeout: 6 * 60 * 1000 });

  const riders: { rider: PickmeRiderApi; context: APIRequestContext }[] = [];
  const accepted: string[] = [];
  let odStops: { stop_id: number; name: string }[] = [];

  test.beforeEach(async ({ pickmeLive, pickmeApi, pickmeDrivers }) => {
    void pickmeLive; // staging-only gate
    accepted.length = 0;
    const open = await pickmeApi.availability(ROUTE);
    test.skip(!open.data?.open, `Route ${ROUTE} doesn't take requests now: ${JSON.stringify(open.data)}`);
    odStops = ((await pickmeApi.createOptions()).data?.routes ?? []).find((r) => r.route_id === ROUTE)?.stops ?? [];
    test.skip(odStops.length < 2, `Route ${ROUTE} needs two on-demand stops (has ${odStops.length})`);
    const [driver] = pickmeDrivers;
    await driver.finishOpenTrip(ROUTE); // no run of driver 1 is left open on the route
    await driver.holdShuttle();
  });

  test.afterEach(async ({ pickmeDrivers }, testInfo) => {
    const [driver] = pickmeDrivers;
    const errors: string[] = [];
    const lines: string[] = [];
    for (const uid of accepted) {
      const back = await driver.moveToQueue(uid, "Automation cleanup");
      if (back.code !== 200) {
        const noShow = await driver.markPickup(uid, PICKUP_STATUS.NO_SHOW);
        if (noShow.code !== 200) errors.push(`${uid}: back to queue "${back.message}", no-show "${noShow.message}"`);
      }
    }
    for (const { rider } of riders) {
      try {
        lines.push(...(await rider.cancelEverythingCreated()));
      } catch (error) {
        // A request just given back can take a moment to read as pending: once more after a pause
        await new Promise((resolve) => setTimeout(resolve, 15_000));
        try {
          lines.push(...(await rider.cancelEverythingCreated()));
        } catch (again) {
          errors.push((again as Error).message);
        }
      }
    }
    try {
      await driver.finishOpenTrip(ROUTE);
    } catch (error) {
      errors.push(`ending the run: ${(error as Error).message.split("\n")[0]}`);
    }
    for (const { context } of riders) await context.dispose();
    riders.length = 0;
    testInfo.annotations.push({ type: "restored", description: lines.join("; ") || "nothing created" });
    if (errors.length) throw new Error(`Cleanup failed: ${errors.join("; ")}`);
  });

  async function newRider(playwright: { request: { newContext(): Promise<APIRequestContext> } }, tag: string): Promise<PickmeRiderApi> {
    const context = await playwright.request.newContext();
    const rider = await PickmeRiderApi.guest(context, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-pmorder-${tag}-${Date.now().toString(36)}`);
    riders.push({ rider, context });
    return rider;
  }

  async function requestAndAccept(rider: PickmeRiderApi, stopId: number, name: string, driver: { findRequest(r: number, u: string): Promise<{ status: string } | undefined>; accept(u: string): Promise<{ code: number; message: string }> }): Promise<string> {
    const answer = await rider.create({ route_id: ROUTE, stop_id: stopId, requested_capacity: 1, rider_name: name, rider_phone: noPhonePlaceholder(), note: NOTE });
    expect(answer.code, answer.message).toBe(200);
    const uid = String(answer.response.uid);
    await expect.poll(async () => (await driver.findRequest(ROUTE, uid))?.status, { message: "offered to the driver", timeout: 60_000 }).toBe("pending");
    const accept = await driver.accept(uid);
    expect(accept.code, accept.message).toBe(200);
    accepted.push(uid);
    return uid;
  }

  test("PM-DRV-003: an accepted Pick Me stop joins the run at its route place, between its neighbours, planned in between @regression", async ({ pickmeDrivers, playwright }) => {
    const [driver] = pickmeDrivers;
    const stop = odStops[0];
    const uid = await requestAndAccept(await newRider(playwright, "one"), stop.stop_id, "QA PM Stop Order", driver);
    const run = await driver.startTrip(ROUTE, null, null);
    const stops = listStops(run);

    await test.step("the Pick Me stop is added and carries the request", async () => {
      const added = stops.find((s) => s.stop_id === stop.stop_id);
      expect(added, `${stop.name} is in stop_list`).toBeDefined();
      expect(Number(added!.seq), "it is served").toBeGreaterThanOrEqual(0);
      expect(added!.is_on_demand && added!.is_added, "an added on-demand stop").toBe(true);
      expect((added!.accepted ?? []).map((a) => a.request_id)).toContain(uid);
    });
    await test.step("it sits right after the served stop before it and right before the one after it", async () => {
      const added = stops.find((s) => s.stop_id === stop.stop_id)!;
      const { before, after } = neighbours(stops, stop.stop_id);
      expect(before, "a served stop comes before it on the route").toBeDefined();
      expect(Number(added.seq)).toBe(Number(before!.seq) + 1);
      if (after) {
        expect(Number(after.seq)).toBe(Number(added.seq) + 1);
        expect(planned(added), "planned after the stop before it").toBeGreaterThan(planned(before!));
        expect(planned(added), "planned before the stop after it").toBeLessThan(planned(after));
      }
    });
    await test.step("the whole run is numbered and planned in route order", async () => {
      expectDrivingOrder(stops);
    });
    await test.step("the driver server's own copy of the run (resume-trip) has the same driving order", async () => {
      const resumed = await driver.resumeRun();
      expect(resumed.stops.map((s) => s.stop_id)).toEqual(served(stops).map((s) => s.stop_id));
    });
  });

  test("PM-DRV-003: an on-demand stop with no accepted request is not on the run, and the driver can't arrive there @regression @negative", async ({ pickmeDrivers, playwright }) => {
    const [driver] = pickmeDrivers;
    const [requested, other] = odStops;
    await requestAndAccept(await newRider(playwright, "neg"), requested.stop_id, "QA PM Stop Order Neg", driver);
    const run = await driver.startTrip(ROUTE, null, null);
    const stops = listStops(run);
    const idle = stops.find((s) => s.stop_id === other.stop_id);
    expect(idle, `${other.name} is still listed (the route's stop)`).toBeDefined();
    expect(Number(idle!.seq), "but not served").toBe(-1);
    expect(served(stops).map((s) => s.stop_id)).not.toContain(other.stop_id);
    const refused = await driver.stopProgress(run.operationId, other.stop_id, 0, "arrived");
    expect(refused.code, `arrived at ${other.name}: ${refused.message}`).not.toBe(200);
    expect(refused.message).toMatch(/not on your running trip/i);
    expectDrivingOrder(stops);
  });

  test("PM-DRV-003: two Pick Me stops accepted on one run each take their own route place, in route order @regression @edge", async ({ pickmeDrivers, playwright }) => {
    const [driver] = pickmeDrivers;
    const [first, second] = odStops;
    await requestAndAccept(await newRider(playwright, "a"), first.stop_id, "QA PM Stop Order A", driver);
    await requestAndAccept(await newRider(playwright, "b"), second.stop_id, "QA PM Stop Order B", driver);
    const run = await driver.startTrip(ROUTE, null, null);
    const stops = listStops(run);
    const order = served(stops).map((s) => s.stop_id);
    for (const stop of [first, second]) {
      const added = stops.find((s) => s.stop_id === stop.stop_id)!;
      expect(Number(added.seq), `${stop.name} is served`).toBeGreaterThanOrEqual(0);
      expect(added.is_added).toBe(true);
      const { before } = neighbours(stops, stop.stop_id);
      expect(Number(added.seq), `${stop.name} follows ${before?.name}`).toBe(Number(before!.seq) + 1);
    }
    const listOrder = stops.map((s) => s.stop_id).filter((id) => id === first.stop_id || id === second.stop_id);
    expect(order.filter((id) => id === first.stop_id || id === second.stop_id), "driven in route order").toEqual(listOrder);
    expectDrivingOrder(stops);
  });

  test("PM-DRV-009: with no timezone sent, the driver server dates a new run and offers today's requests by the org's day, not America/Chicago's @regression @edge", async ({ pickmeDrivers, playwright }) => {
    const orgToday = dateIn(PICKME_ORG.timezone);
    const chicagoToday = dateIn("America/Chicago");
    test.skip(orgToday === chicagoToday, `The org's date and Chicago's are both ${orgToday} now: this tells them apart only from 00:00 to ~11:30 IST`);
    const [driver] = pickmeDrivers;
    const stop = odStops[0];
    const rider = await newRider(playwright, "tz");
    const created = await rider.create({ route_id: ROUTE, stop_id: stop.stop_id, requested_capacity: 1, rider_name: "QA PM Driver Day", rider_phone: noPhonePlaceholder(), note: NOTE });
    expect(created.code, created.message).toBe(200);
    const uid = String(created.response.uid);

    await test.step(`the request is for the org's day (${orgToday}) and the driver is offered it`, async () => {
      expect(String(created.response.service_date)).toBe(orgToday);
      await expect.poll(async () => (await driver.findRequest(ROUTE, uid))?.status, { message: "offered to the driver", timeout: 60_000 }).toBe("pending");
      expect((await driver.findRequest(ROUTE, uid))?.service_date).toBe(orgToday);
    });
    await test.step(`a run started with no service date is dated ${orgToday}, not Chicago's ${chicagoToday}`, async () => {
      await driver.startTrip(ROUTE, null, null);
      expect(await driver.runServiceDate(), "operation.service_date from /resume-trip").toBe(orgToday);
    });
  });
});
