import type { TestInfo } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-live-fixtures";
import { envName, getBaseUrl, PICKME_ORG, PICKME_RIDER_HOSTS, PICKME_STALE_AFTER_MS, PICKME_TEMP_SCHEDULE_ROUTE } from "./fixtures/pickme-test-data";
import {
  CardRow,
  formClock,
  FrRouteSchedulePage,
  LiveSchedule,
  noPhonePlaceholder,
  orgNow,
  OrgNow,
  parseLiveSchedules,
  PickmeApi,
  PickmeRiderApi,
  ScheduleSaveResult,
  ulidTime,
} from "../../pages/FRPickMe";
import { FrScheduleTripApi, type ScheduleAnswer } from "../../pages/FRPickMe/fr-schedule-trip-api";
import type { PickmeDriverApi } from "../../pages/FRPickMe/pickme-driver-api";

/**
 * Pick Me guards for a trip a rider is booked on (plan PM-GRD-004 / 005 / 007,
 * SCH-047), and a driver accept after an operator reject (E2E-006).
 *
 * The guards (TMSLive staging-ecs, 2026-12-07):
 * - cancel a trip: Fr_Schedule::setState → refuseIfPickmeWaiting
 * - skip the Pick Me stop on that trip: Fr_Schedule::overrideStop (skipped 1)
 *   → refuseIfPickmeWaiting with the stop
 * - re-save a schedule that no longer produces that trip:
 *   Fr_Daywise_Model::generateForSchedule keeps tripsWithBookedPickup
 * All three find the rider by fr_pickme_requests.trip_id. A pending request in
 * the default "roll" trip mode has no stored trip_id (the driver server works
 * the trip out when it lists it), so they are expected to let the change
 * through: roadmap card bd48d23c. Those tests are `test.fail` and log what
 * the server answered and the request's stored trip_id. A driver's accept
 * stores trip_id, so with an ACCEPTED rider all three guards hold (verified
 * on staging 2026-12-07; those tests are plain).
 *
 * - Staging only, @crud, serial, one worker. Each test makes a TEMPORARY
 *   schedule on the reserved route (PICKME_TEMP_SCHEDULE_ROUTE), never the
 *   persistent one, like pickme-route-schedule-crud.spec.ts; don't run the two
 *   at the same time.
 * - Requests come from the rider API with NO phone (no SMS). Cleanup: an
 *   accepted request goes back to the queue, every request is cancelled as
 *   the rider, a cancelled or skipped trip is put back, then the schedule is
 *   emptied ("No Service") and deleted, and the route is proven unscheduled
 *   with no trip ("restored" annotation).
 * - Logs in the automation drivers through the driver API (a second login
 *   ends another session's trip): don't run while another session uses them.
 */

const baseUrl = getBaseUrl();
const TEMP = PICKME_TEMP_SCHEDULE_ROUTE.routeId;
const NOTE = "QA-PM booked-trip guard test (no phone), cancelled by the test";

type Booking = { uid: string; ownerKey: string; tripId: number; stopId: number; stopName: string };

async function readOrgNow(pickmeApi: PickmeApi): Promise<OrgNow> {
  const requests = await pickmeApi.requests();
  if (!requests.timezone || !requests.server_time) throw new Error("pickmeRequests has no timezone / server_time");
  return orgNow(requests.server_time, requests.timezone);
}

async function tempSchedule(rs: FrRouteSchedulePage): Promise<LiveSchedule | undefined> {
  return (await rs.readSchedules()).find((s) => s.routeId === TEMP);
}

/** Today's trips (weekly rows for this weekday) on the temporary route, by id. */
async function tripIds(rs: FrRouteSchedulePage): Promise<number[]> {
  return (await rs.readGeneratedTrips(baseUrl, TEMP)).map((t) => Number(t.id));
}

async function createTemp(rs: FrRouteSchedulePage, rows: CardRow[]): Promise<LiveSchedule> {
  await rs.openNewSchedule();
  await rs.pickRoute(TEMP);
  await rs.fillRows(rows);
  const result: ScheduleSaveResult = await rs.save();
  expect(result.status, result.message).toBe(true);
  expect(result.data?.fr_regen_failed, "trips generated in the same save").toBe(false);
  const created = parseLiveSchedules(result.data?.schedules ?? []).find((s) => s.routeId === TEMP);
  if (!created) throw new Error("Save answered OK but the list has no schedule on the temporary route");
  await rs.showScheduleList();
  return created;
}

/** Edit the temporary schedule's first row to one window (the save regenerates its trips). */
async function resaveWith(rs: FrRouteSchedulePage, schedule: LiveSchedule, time: CardRow["times"][number]): Promise<ScheduleSaveResult> {
  if (schedule.routeId !== TEMP) throw new Error(`Refusing to edit schedule ${schedule.id}: not the temporary route`);
  await rs.openEdit(schedule.id);
  await rs.removeExtraSlots(1);
  await rs.fillSlot(1, 1, time);
  await expect(rs.fieldErrors).toHaveCount(0);
  const result = await rs.save();
  await rs.showScheduleList();
  return result;
}

/** Empty the temporary schedule ("No Service": the save deletes its trips), check none is left, delete it. */
async function drainAndDelete(rs: FrRouteSchedulePage, schedule: LiveSchedule): Promise<void> {
  if (schedule.routeId !== TEMP) throw new Error(`Refusing to delete schedule ${schedule.id}: route ${schedule.routeId} is not the temporary route`);
  if ((await rs.readGeneratedTrips(baseUrl, TEMP)).length > 0) {
    await rs.openEdit(schedule.id);
    const rows = await rs.card.locator(".routeSchedule__box").count();
    for (let r = 1; r <= rows; r++) {
      await rs.removeExtraSlots(r);
      await rs.fillSlot(r, 1, { noService: true });
    }
    await expect(rs.fieldErrors).toHaveCount(0);
    const result = await rs.save();
    expect(result.status, `emptying the trips: ${result.message}`).toBe(true);
    expect(await rs.readGeneratedTrips(baseUrl, TEMP), "no generated trip left before deleting").toEqual([]);
    await rs.showScheduleList();
  }
  await rs.openDelete(schedule.id);
  const deleted = await rs.confirmDelete();
  expect(deleted.status, deleted.message).toBe(true);
}

/** A leftover temporary schedule older than PICKME_STALE_AFTER_MS is removed; a younger one means another run: skip. */
async function sweepTempRoute(rs: FrRouteSchedulePage, testInfo: TestInfo): Promise<void> {
  const leftover = await tempSchedule(rs);
  if (!leftover) return;
  const trips = await rs.readGeneratedTrips(baseUrl, TEMP);
  const newest = Math.max(...trips.map((t) => ulidTime(t.uid) ?? 0), 0);
  test.skip(newest > 0 && Date.now() - newest < PICKME_STALE_AFTER_MS, `Route ${TEMP} already has schedule ${leftover.id} from a run in progress`);
  testInfo.annotations.push({ type: "stale sweep", description: `Removed leftover schedule ${leftover.id} on route ${TEMP}: ${leftover.raw}` });
  await drainAndDelete(rs, leftover);
}

test.describe("Pick Me: a trip a rider is booked on (writes, staging only) @fr-pickme @manager @crud", () => {
  test.use({ pickmeRequired: false });
  test.describe.configure({ mode: "serial", retries: 0, timeout: 12 * 60 * 1000 });
  test.skip(envName() !== "staging", "Writes Route Schedules and Pick Me requests: staging only");

  let riders: PickmeRiderApi[] = [];
  let disposers: (() => Promise<void>)[] = [];
  let accepted: { uid: string; driver: PickmeDriverApi }[] = [];
  let cancelledTrips: number[] = [];
  let skippedStops: { tripId: number; stopId: number; occurrence: number }[] = [];
  let started = false;
  let schedule: LiveSchedule | undefined;
  let now: OrgNow;

  test.beforeEach(async ({ frScheduleEditor: rs, pickmeApi }, testInfo) => {
    riders = [];
    disposers = [];
    accepted = [];
    cancelledTrips = [];
    skippedStops = [];
    started = false;
    schedule = undefined;
    now = await readOrgNow(pickmeApi);
    test.skip(now.minutes < 30 || now.minutes > 1440 - 150, `Org time ${formClock(now.minutes)} is too close to midnight for a same-day schedule`);
    await rs.goto(baseUrl);
    await sweepTempRoute(rs, testInfo);
    expect(await tempSchedule(rs), "the reserved route starts unscheduled").toBeUndefined();
    started = true;
  });

  test.afterEach(async ({ frScheduleEditor: rs, pickmeApi, scheduleWrites }, testInfo) => {
    if (!started) return;
    const errors: string[] = [];
    const attempt = async (what: string, fn: () => Promise<void>) => {
      try {
        await fn();
      } catch (error) {
        errors.push(`${what}: ${(error as Error).message.split("\n")[0]}`);
      }
    };
    const trips = new FrScheduleTripApi(rs.page, baseUrl.replace(/\/$/, ""));
    for (const { uid, driver } of accepted) await attempt(`back to queue ${uid}`, async () => void (await driver.moveToQueue(uid, "Automation cleanup")));
    const lines: string[] = [];
    for (const rider of riders) await attempt("cancelling requests", async () => void lines.push(...(await rider.cancelEverythingCreated())));
    for (const s of skippedStops) await attempt(`un-skip ${s.stopId} on ${s.tripId}`, async () => void (await trips.setStopSkipped(s.tripId, s.stopId, s.occurrence, false)));
    for (const id of cancelledTrips) await attempt(`restore trip ${id}`, async () => void (await trips.setTripState(id, "scheduled")));
    await attempt("removing the temporary schedule", async () => {
      await rs.goto(baseUrl);
      const temp = await tempSchedule(rs);
      if (temp) await drainAndDelete(rs, temp);
    });
    for (const dispose of disposers) await dispose();

    await test.step("proof: route unscheduled, no trip, no request left open (fresh load)", async () => {
      await rs.goto(baseUrl);
      expect.soft(await tempSchedule(rs), "no schedule on the temporary route").toBeUndefined();
      expect.soft(await rs.readGeneratedTrips(baseUrl, TEMP), "no generated trip on the temporary route").toEqual([]);
      const uids = riders.flatMap((r) => r.created.map((c) => c.uid));
      const open = ((await pickmeApi.requests()).data.today as Record<string, unknown>[]).filter((row) => uids.includes(String(row.uid)) && row.bucket === "active");
      expect.soft(open, "none of our requests still active").toEqual([]);
      testInfo.annotations.push({ type: "restored", description: `route ${TEMP} unscheduled with 0 trips; requests: ${lines.join("; ") || "none"}` });
    });
    scheduleWrites.expectNoneBlocked();
    if (errors.length) throw new Error(`Cleanup failed: ${errors.join("; ")}`);
  });

  /** Trips today at now-10, now+20, now+50, now+80 min (every day, 30 min apart). */
  async function scheduleAroundNow(rs: FrRouteSchedulePage): Promise<LiveSchedule> {
    schedule = await createTemp(rs, [{ days: "everyday", times: [{ from: formClock(now.minutes - 10), to: formClock(now.minutes + 80), interval: 30 }] }]);
    return schedule;
  }

  async function newRider(playwright: { request: { newContext(): Promise<import("@playwright/test").APIRequestContext> } }): Promise<PickmeRiderApi> {
    const context = await playwright.request.newContext();
    disposers.push(() => context.dispose());
    const rider = await PickmeRiderApi.guest(context, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-pmbooked-${riders.length}-${Date.now().toString(36)}`);
    riders.push(rider);
    return rider;
  }

  /** A no-phone request on the temporary route, and the trip the driver server books it on. */
  async function book(rider: PickmeRiderApi, pickmeApi: PickmeApi, driver: PickmeDriverApi, name: string): Promise<Booking> {
    const route = ((await pickmeApi.createOptions()).data?.routes ?? []).find((r) => r.route_id === TEMP);
    test.skip(!route || route.stops.length === 0, "The temporary route has no on-demand stop");
    const open = await pickmeApi.availability(TEMP);
    test.skip(!open.data?.open, `The route doesn't take requests now: ${JSON.stringify(open.data)}`);
    const stop = route!.stops[0];
    const answer = await rider.create({ route_id: TEMP, stop_id: stop.stop_id, requested_capacity: 1, rider_name: name, rider_phone: noPhonePlaceholder(), note: NOTE });
    expect(answer.code, answer.message).toBe(200);
    const uid = String(answer.response.uid);
    let tripId = 0;
    await expect
      .poll(async () => (tripId = Number((await driver.findRequest(TEMP, uid))?.trip_id ?? 0)), { timeout: 60_000, message: "the driver server books it on a trip" })
      .toBeGreaterThan(0);
    return { uid, ownerKey: String(answer.response.owner_key), tripId, stopId: stop.stop_id, stopName: stop.name };
  }

  /** What the dashboard has stored for the request (the guards read trip_id from this row). */
  async function storedTripId(pickmeApi: PickmeApi, uid: string): Promise<unknown> {
    return ((await pickmeApi.requests()).data.today as Record<string, unknown>[]).find((row) => String(row.uid) === uid)?.trip_id;
  }

  function observe(id: string, booking: Booking, stored: unknown, answer: ScheduleAnswer | string): void {
    const text = typeof answer === "string" ? answer : `status ${answer.status} "${answer.message}"`;
    // Shown in the CI log: an expected failure's reason isn't in the report
    console.log(`${id}: booked on trip ${booking.tripId} (stored trip_id ${JSON.stringify(stored)}); answered ${text}`);
    test.info().annotations.push({ type: "observed", description: `trip ${booking.tripId}, stored trip_id ${JSON.stringify(stored)}: ${text}` });
  }

  // ---------------------------------------------------------------- cancel a trip

  test("PM-GRD-004: a trip with a PENDING Pick Me rider can't be cancelled: refused with the reason and pickme_block; the trip stays scheduled @regression @negative", async ({
    frScheduleEditor: rs,
    pickmeApi,
    pickmeDrivers,
    playwright,
  }) => {
    test.fail(true, "Known bug bd48d23c (2026-12-07, staging): a pending request stores no trip_id, so the cancel goes through. When this passes, delete this test.fail line.");
    await scheduleAroundNow(rs);
    const booking = await book(await newRider(playwright), pickmeApi, pickmeDrivers[0], "QA PM Guard Cancel");
    const trips = new FrScheduleTripApi(rs.page, baseUrl.replace(/\/$/, ""));
    const answer = await trips.setTripState(booking.tripId, "cancelled", "Playwright guard check");
    if (answer.status) cancelledTrips.push(booking.tripId);
    observe("PM-GRD-004 pending", booking, await storedTripId(pickmeApi, booking.uid), answer);

    expect(answer.status, "the guard refuses the cancel").toBe(false);
    expect(answer.message).toContain("open Pick Me request");
    expect(answer.message).toContain("so you cannot cancel this trip");
    expect(answer.meta.pickme_block).toMatchObject({ action: "cancel this trip", total: 1, stops: [{ need_driver: 1, waiting_trip: 0, on_trip: 0 }] });
    expect((await rs.readGeneratedTrips(baseUrl, TEMP)).find((t) => Number(t.id) === booking.tripId)?.state, "still scheduled").toBe("scheduled");
  });

  test("PM-GRD-004: a trip with an ACCEPTED Pick Me rider (waiting for it) can't be cancelled either @regression @negative", async ({
    frScheduleEditor: rs,
    pickmeApi,
    pickmeDrivers,
    playwright,
  }) => {
    // Verified 2026-12-07: the driver's accept stores trip_id, so this guard works
    const [driver] = pickmeDrivers;
    await scheduleAroundNow(rs);
    const booking = await book(await newRider(playwright), pickmeApi, driver, "QA PM Guard Cancel Acc");
    const accept = await driver.accept(booking.uid);
    expect(accept.code, accept.message).toBe(200);
    accepted.push({ uid: booking.uid, driver });
    const trips = new FrScheduleTripApi(rs.page, baseUrl.replace(/\/$/, ""));
    const answer = await trips.setTripState(booking.tripId, "cancelled", "Playwright guard check");
    if (answer.status) cancelledTrips.push(booking.tripId);
    observe("PM-GRD-004 accepted", booking, await storedTripId(pickmeApi, booking.uid), answer);

    expect(answer.status, "the guard refuses the cancel").toBe(false);
    expect(answer.meta.pickme_block?.stops, "1 waiting for its trip").toMatchObject([{ need_driver: 0, waiting_trip: 1, on_trip: 0 }]);
  });

  test("PM-GRD-005: the guard is per trip: another trip of the same schedule can be cancelled; and once the rider cancels, so can the booked one @regression", async ({
    frScheduleEditor: rs,
    pickmeApi,
    pickmeDrivers,
    playwright,
  }) => {
    await scheduleAroundNow(rs);
    const rider = await newRider(playwright);
    const booking = await book(rider, pickmeApi, pickmeDrivers[0], "QA PM Guard Free");
    const trips = new FrScheduleTripApi(rs.page, baseUrl.replace(/\/$/, ""));
    const ids = await tripIds(rs);
    const other = ids.find((id) => id !== booking.tripId);
    expect(other, "the schedule has another trip").toBeTruthy();

    await test.step("another trip, nobody booked on it: cancel allowed, then put back", async () => {
      const answer = await trips.setTripState(other!, "cancelled", "Playwright guard check");
      if (answer.status) cancelledTrips.push(other!);
      expect(answer.status, answer.message).toBe(true);
      const back = await trips.setTripState(other!, "scheduled");
      expect(back.status, back.message).toBe(true);
      cancelledTrips = cancelledTrips.filter((id) => id !== other);
    });
    await test.step("the rider cancels; now the booked trip can be cancelled too, then put back", async () => {
      expect((await rider.cancel(booking.uid, booking.ownerKey)).code).toBe(200);
      const answer = await trips.setTripState(booking.tripId, "cancelled", "Playwright guard check");
      if (answer.status) cancelledTrips.push(booking.tripId);
      expect(answer.status, answer.message).toBe(true);
      expect((await rs.readGeneratedTrips(baseUrl, TEMP)).find((t) => Number(t.id) === booking.tripId)?.state).toBe("cancelled");
      const back = await trips.setTripState(booking.tripId, "scheduled");
      expect(back.status, back.message).toBe(true);
      cancelledTrips = cancelledTrips.filter((id) => id !== booking.tripId);
      expect((await rs.readGeneratedTrips(baseUrl, TEMP)).find((t) => Number(t.id) === booking.tripId)?.state).toBe("scheduled");
    });
  });

  // ---------------------------------------------------------------- skip the Pick Me stop

  test("PM-SCH-047: skipping the Pick Me stop on the trip a rider is booked on is refused @regression @negative", async ({
    frScheduleEditor: rs,
    pickmeApi,
    pickmeDrivers,
    playwright,
  }) => {
    test.fail(true, "Known bug bd48d23c (2026-12-07, staging): the skip-stop guard reads the same stored trip_id, which a pending request doesn't have. When this passes, delete this test.fail line.");
    await scheduleAroundNow(rs);
    const booking = await book(await newRider(playwright), pickmeApi, pickmeDrivers[0], "QA PM Guard Skip");
    const trips = new FrScheduleTripApi(rs.page, baseUrl.replace(/\/$/, ""));
    const answer = await trips.setStopSkipped(booking.tripId, booking.stopId, 0, true);
    if (answer.status) skippedStops.push({ tripId: booking.tripId, stopId: booking.stopId, occurrence: 0 });
    observe("PM-SCH-047 skip", booking, await storedTripId(pickmeApi, booking.uid), answer);

    expect(answer.message, "the stop is on the route (else the guard is never reached)").not.toBe("That stop is not on this route.");
    expect(answer.status, "the guard refuses the skip").toBe(false);
    expect(answer.meta.pickme_block).toMatchObject({ action: "skip this stop on that trip", total: 1 });
  });

  test("PM-SCH-047: skipping the Pick Me stop is refused when the rider is ACCEPTED (waiting for that trip) @regression @negative", async ({
    frScheduleEditor: rs,
    pickmeApi,
    pickmeDrivers,
    playwright,
  }) => {
    const [driver] = pickmeDrivers;
    await scheduleAroundNow(rs);
    const booking = await book(await newRider(playwright), pickmeApi, driver, "QA PM Guard Skip Acc");
    const accept = await driver.accept(booking.uid);
    expect(accept.code, accept.message).toBe(200);
    accepted.push({ uid: booking.uid, driver });
    const trips = new FrScheduleTripApi(rs.page, baseUrl.replace(/\/$/, ""));
    const answer = await trips.setStopSkipped(booking.tripId, booking.stopId, 0, true);
    if (answer.status) skippedStops.push({ tripId: booking.tripId, stopId: booking.stopId, occurrence: 0 });
    observe("PM-SCH-047 skip accepted", booking, await storedTripId(pickmeApi, booking.uid), answer);

    expect(answer.status, "the guard refuses the skip").toBe(false);
    expect(answer.message).toContain("so you cannot skip this stop on that trip");
    expect(answer.meta.pickme_block).toMatchObject({ action: "skip this stop on that trip", total: 1 });
  });

  // ---------------------------------------------------------------- re-save the schedule

  test("PM-GRD-007 (control): re-saving the schedule without the trip removes that trip when nobody is booked on it @regression @edge", async ({
    frScheduleEditor: rs,
  }) => {
    const created = await scheduleAroundNow(rs);
    const before = await rs.readGeneratedTrips(baseUrl, TEMP);
    const result = await resaveWith(rs, created, { from: formClock(now.minutes + 35), to: formClock(now.minutes + 95), interval: 30 });
    expect(result.status, result.message).toBe(true);
    const after = await tripIds(rs);
    const dropped = before.filter((t) => !after.includes(Number(t.id)));
    expect(dropped.length, "the edit removes the old trips").toBeGreaterThan(0);
  });

  test("PM-GRD-007: re-saving the schedule without the trip a Pick Me rider is booked on keeps that trip @regression @edge", async ({
    frScheduleEditor: rs,
    pickmeApi,
    pickmeDrivers,
    playwright,
  }) => {
    test.fail(true, "Expected bug (2026-12-07, from source): tripsWithBookedPickup finds riders by stored trip_id, which a pending request doesn't have (same root cause as bd48d23c). When this passes, delete this test.fail line.");
    const created = await scheduleAroundNow(rs);
    const booking = await book(await newRider(playwright), pickmeApi, pickmeDrivers[0], "QA PM Guard Resave");
    // The new window starts after the booked trip, so the save no longer produces it
    const result = await resaveWith(rs, created, { from: formClock(now.minutes + 35), to: formClock(now.minutes + 95), interval: 30 });
    expect(result.status, result.message).toBe(true);
    const kept = (await tripIds(rs)).includes(booking.tripId);
    observe("PM-GRD-007 re-save", booking, await storedTripId(pickmeApi, booking.uid), `trip ${booking.tripId} ${kept ? "kept" : "deleted"}`);
    expect(kept, "the booked trip survives the re-save").toBe(true);
  });

  test("PM-GRD-007: the same re-save keeps the trip when the rider is ACCEPTED (waiting for it) @regression @edge", async ({
    frScheduleEditor: rs,
    pickmeApi,
    pickmeDrivers,
    playwright,
  }) => {
    const [driver] = pickmeDrivers;
    const created = await scheduleAroundNow(rs);
    const booking = await book(await newRider(playwright), pickmeApi, driver, "QA PM Guard Resave Acc");
    const accept = await driver.accept(booking.uid);
    expect(accept.code, accept.message).toBe(200);
    accepted.push({ uid: booking.uid, driver });
    const result = await resaveWith(rs, created, { from: formClock(now.minutes + 35), to: formClock(now.minutes + 95), interval: 30 });
    expect(result.status, result.message).toBe(true);
    const kept = (await tripIds(rs)).includes(booking.tripId);
    observe("PM-GRD-007 re-save accepted", booking, await storedTripId(pickmeApi, booking.uid), `trip ${booking.tripId} ${kept ? "kept" : "deleted"}`);
    expect(kept, "the booked trip survives the re-save").toBe(true);
  });
});

// -------------------------------------------------------------------------- E2E-006

test.describe("Pick Me: a driver can't accept a request the operator rejected (writes, staging only) @fr-pickme @manager @crud", () => {
  test.use({ pickmeRequired: false });
  test.describe.configure({ mode: "serial", retries: 0, timeout: 6 * 60 * 1000 });
  test.skip(envName() !== "staging", "Creates Pick Me requests: staging only");

  test("PM-E2E-006: after the operator rejects a request, a driver's accept is refused and the rider still reads it rejected @regression @negative", async ({
    playwright,
    pickmeApi,
    pickmeDrivers,
    requestsPopup: popup,
    frDashboardPage,
  }) => {
    const route = ((await pickmeApi.createOptions()).data?.routes ?? []).find((r) => r.route_id === TEMP);
    test.skip(!route || route.stops.length === 0, "The unscheduled route has no on-demand stop");
    const open = await pickmeApi.availability(TEMP);
    test.skip(!open.data?.open, `The route doesn't take requests now: ${JSON.stringify(open.data)}`);
    const context = await playwright.request.newContext();
    const rider = await PickmeRiderApi.guest(context, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-pmreject-${Date.now().toString(36)}`);
    const [driver, other] = pickmeDrivers;
    let acceptedBy: PickmeDriverApi | undefined;
    try {
      const answer = await rider.create({ route_id: TEMP, stop_id: route!.stops[0].stop_id, requested_capacity: 1, rider_name: "QA PM Reject Accept", rider_phone: noPhonePlaceholder(), note: NOTE });
      expect(answer.code, answer.message).toBe(200);
      const uid = String(answer.response.uid);
      const ownerKey = String(answer.response.owner_key);
      await expect.poll(async () => (await driver.findRequest(TEMP, uid))?.status, { timeout: 60_000, message: "offered to the driver" }).toBe("pending");

      await test.step("the operator rejects it from the request list", async () => {
        await frDashboardPage.goto(baseUrl);
        await popup.openAndFind(uid);
        await popup.openReject(uid);
        await popup.confirmDialog.getByRole("button", { name: "Reject request" }).click();
        await popup.expectToast("Request rejected", "Drivers can no longer accept it.");
        await expect.poll(async () => (await rider.read(uid, ownerKey)).response.status, { timeout: 30_000 }).toBe("rejected");
      });

      for (const [name, d] of [["driver 1", driver], ["driver 2", other]] as const) {
        await test.step(`${name} tries to accept it: refused`, async () => {
          const result = await d.accept(uid);
          if (result.code === 200) acceptedBy = d;
          console.log(`PM-E2E-006 ${name} accept after reject: ${result.code} "${result.message}"`);
          expect(result.code, `accept answered ${result.code} "${result.message}"`).not.toBe(200);
          expect(await d.findRequest(TEMP, uid), "not offered any more").toBeUndefined();
        });
      }
      await test.step("the rider still reads it rejected", async () => {
        expect((await rider.read(uid, ownerKey)).response.status).toBe("rejected");
      });
    } finally {
      try {
        if (acceptedBy) for (const { uid } of rider.created) await acceptedBy.moveToQueue(uid, "Automation cleanup");
        await rider.cancelEverythingCreated();
      } finally {
        await context.dispose();
      }
    }
  });
});
