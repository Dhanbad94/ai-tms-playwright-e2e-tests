import type { APIRequestContext, TestInfo } from "@playwright/test";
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
import { FrPickmeMap } from "../../pages/FRPickMe/fr-pickme-map.page";
import { FrScheduleTripApi } from "../../pages/FRPickMe/fr-schedule-trip-api";
import { PICKUP_STATUS, servedStops, StartedRun } from "../../pages/FRPickMe/pickme-driver-api";
import { isPickmeRequestOver } from "../../pages/FRPickMe/pickme-rider-seed";

/**
 * Pick Me, a skipped stop on the shuttle's trip (plan PM-TRIP-004). An operator
 * skips a stop on one trip (Settings → Route Schedule → Trip Times, POST
 * fr-schedule/trip/stop skipped 1); the driver starts that trip and the run
 * copies the skip. The selected shuttle's Pick Me card (pickme-map.js
 * renderShuttle) lists "SKIPPED THIS TRIP (n)" with each stop's planned time,
 * and the map pins a label on the stop (drawSkipMarks):
 * - "SKIPPED · <planned time>" once the shuttle is past it, or while no
 *   departure is recorded yet (never a guessed WILL SKIP);
 * - "WILL SKIP" while the shuttle's next stop comes before it.
 *
 * - A TEMPORARY schedule on the reserved route 2500 (never the persistent
 *   one), trips every 30 min around now. The LAST stop, 18618 "Noida
 *   Sector-15", is skipped on the trip the rider is booked on, so WILL SKIP
 *   can show while the shuttle is still before it.
 * - A no-phone request at on-demand stop 18617 (nobody is texted), accepted by
 *   the automation driver, so the request card offers "View shuttle", the
 *   operator's way to that shuttle's card without a Google Maps pin.
 * - The driver REALLY starts the trip, picks the rider up and ends it.
 * - Cleanup: rider answered / requeued / cancelled and read back, the skip
 *   undone, the schedule emptied and deleted, the route proven unscheduled
 *   with no trip ("restored" annotation). Helpers follow
 *   pickme-booked-guards.spec.ts.
 * - Staging only, @crud, one worker; don't run with the other specs that use
 *   route 2500's schedule or the automation drivers.
 */

const baseUrl = getBaseUrl();
const TEMP = PICKME_TEMP_SCHEDULE_ROUTE.routeId;
const PICKUP = { id: 18617, name: "Udyog Marg Bridge" } as const;
const SKIPPED = { id: 18618, name: "Noida Sector-15" } as const;
const NOTE = "QA-PM skipped-stop test (no phone), cancelled by the test";
const RIDER = "QA PM Trip Skip";
/** Card and chips follow the run via pickmeShuttle; the page reloads it on socket events (1-20 s on staging). */
const LIVE_UPDATE = 45_000;

async function readOrgNow(pickmeApi: PickmeApi): Promise<OrgNow> {
  const requests = await pickmeApi.requests();
  if (!requests.timezone || !requests.server_time) throw new Error("pickmeRequests has no timezone / server_time");
  return orgNow(requests.server_time, requests.timezone);
}

async function tempSchedule(rs: FrRouteSchedulePage): Promise<LiveSchedule | undefined> {
  return (await rs.readSchedules()).find((s) => s.routeId === TEMP);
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

test.describe("Pick Me — a skipped stop on the shuttle's trip @fr-pickme @manager @crud @e2e", () => {
  test.use({ pickmeRequired: false });
  test.describe.configure({ mode: "serial", retries: 0, timeout: 12 * 60 * 1000 });
  test.skip(envName() !== "staging", "Writes a Route Schedule, Pick Me requests and a driver trip: staging only");

  let rider: PickmeRiderApi | undefined;
  let riderContext: APIRequestContext | undefined;
  let skip: { tripId: number; stopId: number; occurrence: number } | undefined;
  let started = false;
  let now: OrgNow;

  test.beforeEach(async ({ frScheduleEditor: rs, pickmeApi, pickmeLive }, testInfo) => {
    void pickmeLive; // staging-only gate
    rider = undefined;
    riderContext = undefined;
    skip = undefined;
    started = false;
    now = await readOrgNow(pickmeApi);
    test.skip(now.minutes < 30 || now.minutes > 1440 - 150, `Org time ${formClock(now.minutes)} is too close to midnight for a same-day schedule`);
    await rs.goto(baseUrl);
    await sweepTempRoute(rs, testInfo);
    expect(await tempSchedule(rs), "the reserved route starts unscheduled").toBeUndefined();
    started = true;
  });

  test.afterEach(async ({ frScheduleEditor: rs, pickmeApi, pickmeDrivers, scheduleWrites }, testInfo) => {
    if (!started) return;
    const [driver] = pickmeDrivers;
    const errors: string[] = [];
    const attempt = async (what: string, fn: () => Promise<void>) => {
      try {
        await fn();
      } catch (error) {
        errors.push(`${what}: ${(error as Error).message.split("\n")[0]}`);
      }
    };
    // The rider first: answered on the run (no show), else back to the queue, so ending the trip strands nobody.
    for (const { uid } of rider?.created ?? []) {
      await attempt(`answer ${uid}`, async () => {
        if (!(await driver.findRequest(TEMP, uid))?.accepted_by_me) return;
        if ((await driver.markPickup(uid, PICKUP_STATUS.NO_SHOW)).code !== 200) await driver.moveToQueue(uid, "Automation cleanup");
      });
    }
    await attempt("ending the trip", () => driver.finishOpenTrip(TEMP));
    const closed: string[] = [];
    for (const { uid, ownerKey } of rider?.created ?? []) {
      await attempt(`closing ${uid}`, async () => {
        if (!isPickmeRequestOver((await rider!.read(uid, ownerKey)).response)) await rider!.cancel(uid, ownerKey);
        const after = (await rider!.read(uid, ownerKey)).response;
        if (!isPickmeRequestOver(after)) throw new Error(`still ${String(after.status)}`);
        closed.push(`${uid}: ${String(after.status)}${after.pickup_state ? ` / ${String(after.pickup_state)}` : ""}`);
      });
    }
    await riderContext?.dispose();
    const trips = new FrScheduleTripApi(rs.page, baseUrl.replace(/\/$/, ""));
    if (skip) await attempt(`un-skip ${skip.stopId} on trip ${skip.tripId}`, async () => void (await trips.setStopSkipped(skip!.tripId, skip!.stopId, skip!.occurrence, false)));
    await attempt("removing the temporary schedule", async () => {
      await rs.goto(baseUrl);
      const temp = await tempSchedule(rs);
      if (temp) await drainAndDelete(rs, temp);
    });

    await test.step("proof: route unscheduled, no trip, no request left open (fresh load)", async () => {
      await rs.goto(baseUrl);
      expect.soft(await tempSchedule(rs), "no schedule on the temporary route").toBeUndefined();
      expect.soft(await rs.readGeneratedTrips(baseUrl, TEMP), "no generated trip on the temporary route").toEqual([]);
      const uids = (rider?.created ?? []).map((c) => c.uid);
      const open = ((await pickmeApi.requests()).data.today as Record<string, unknown>[]).filter((row) => uids.includes(String(row.uid)) && row.bucket === "active");
      expect.soft(open, "none of our requests still active").toEqual([]);
      testInfo.annotations.push({ type: "restored", description: `route ${TEMP} unscheduled with 0 trips; requests: ${closed.join("; ") || "none"}` });
    });
    scheduleWrites.expectNoneBlocked();
    if (errors.length) throw new Error(`Cleanup failed: ${errors.join("; ")}`);
  });

  test("PM-TRIP-004: a stop skipped on the trip shows on the shuttle's card (SKIPPED THIS TRIP, with its planned time) and on the map: SKIPPED before any departure, WILL SKIP while the shuttle is before it, SKIPPED · time once past @regression", async ({
    frScheduleEditor: rs,
    frDashboardPage,
    pickmeDrivers,
    playwright,
    page,
  }) => {
    const [driver] = pickmeDrivers;
    const map = new FrPickmeMap(page);
    const trips = new FrScheduleTripApi(rs.page, baseUrl.replace(/\/$/, ""));

    await test.step("a temporary schedule on route 2500: trips every 30 min around now", async () => {
      await createTemp(rs, [{ days: "everyday", times: [{ from: formClock(now.minutes - 10), to: formClock(now.minutes + 80), interval: 30 }] }]);
    });

    const booking = await test.step("a no-phone rider asks for Udyog Marg Bridge; the driver (holding a shuttle) accepts it", async () => {
      riderContext = await playwright.request.newContext();
      rider = await PickmeRiderApi.guest(riderContext, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-tripskip-${Date.now().toString(36)}`);
      await driver.holdShuttle();
      const created = await rider.create({ route_id: TEMP, stop_id: PICKUP.id, requested_capacity: 1, rider_name: RIDER, rider_phone: noPhonePlaceholder(), note: NOTE });
      expect(created.code, created.message).toBe(200);
      const uid = String(created.response.uid);
      await expect.poll(async () => (await driver.findRequest(TEMP, uid))?.status, { message: "offered to the driver", timeout: 60_000 }).toBe("pending");
      const accepted = await driver.accept(uid);
      expect(accepted.code, accepted.message).toBe(200);
      let tripId = 0;
      await expect
        .poll(async () => (tripId = Number((await driver.findRequest(TEMP, uid))?.trip_id ?? 0)), { timeout: 60_000, message: "booked on a trip of the temporary schedule" })
        .toBeGreaterThan(0);
      const serviceDate = String((await driver.findRequest(TEMP, uid))?.service_date ?? "");
      return { uid, tripId, serviceDate };
    });

    const planned = await test.step(`the operator skips ${SKIPPED.name} on that trip (Trip Times)`, async () => {
      const answer = await trips.setStopSkipped(booking.tripId, SKIPPED.id, 0, true);
      expect(answer.status, answer.message).toBe(true);
      skip = { tripId: booking.tripId, stopId: SKIPPED.id, occurrence: 0 };
      return answer;
    });
    void planned;

    const run: StartedRun = await test.step("the driver starts that trip: the run carries the skip", async () => {
      const begun = await driver.startTrip(TEMP, booking.tripId, booking.serviceDate);
      expect(begun.tripId, "the run follows the booked trip").toBe(booking.tripId);
      const isSkipped = (s: object) => [true, 1, "1"].includes((s as { skipped?: unknown }).skipped as never);
      expect(begun.stops.filter(isSkipped).map((s) => s.stop_id), "the run marks the skipped stop").toEqual([SKIPPED.id]);
      const stops = servedStops(begun.stops);
      expect(stops.map((s) => s.stop_id), "the rider's stop is on the run").toContain(PICKUP.id);
      return { ...begun, stops };
    });

    const shuttleCard = map.card.and(page.locator('[data-kind="shuttle"]'));
    const skipChip = page.locator(".pm-chip.pm-chip-skip");
    const line = page.locator(".pickme-card-slot .pickme-eta-wrap").filter({ hasText: RIDER });

    /** The operator's way to the shuttle: its Pick Me line → the request's card → View shuttle. */
    const openShuttleCard = async () => {
      await expect(async () => {
        await line.first().click();
        await map.card.getByRole("button", { name: "View shuttle" }).click({ timeout: 5_000 });
        await expect(shuttleCard).toBeVisible({ timeout: 10_000 });
      }).toPass({ timeout: LIVE_UPDATE });
    };

    await test.step("before any departure: the card lists the skip with its planned time; the map says SKIPPED · time (never a guessed WILL SKIP)", async () => {
      await frDashboardPage.goto(baseUrl);
      await openShuttleCard();
      await expect(shuttleCard).toContainText("On trip");
      await expect(shuttleCard.locator(".pm-sec-red")).toHaveText("SKIPPED THIS TRIP (1)");
      await expect(shuttleCard.locator(".pm-skip-note")).toHaveText("Same route; the shuttle drives past without stopping. No pickups or drop-offs there.");
      const item = shuttleCard.locator(".pm-li").filter({ has: page.locator(".pm-dot-red") });
      await expect(item).toHaveText(new RegExp(`^${SKIPPED.name} · \\d{1,2}:\\d{2} [AP]M$`));
      const time = (await item.innerText()).split(" · ")[1];
      await expect(skipChip).toHaveText([`SKIPPED · ${time}`]);
      return time;
    });

    await test.step("the shuttle leaves the first stops (now before Sector 15A): the map says WILL SKIP; the card counts the stops", async () => {
      const before = run.stops.findIndex((s) => s.stop_id === 18616);
      expect(before, "Sector 15A is on the run").toBeGreaterThan(0);
      await driver.driveTo({ ...run, stops: run.stops.slice(0, before + 1) }, 18616);
      await expect(async () => {
        await openShuttleCard();
        await expect(skipChip).toHaveText(["WILL SKIP"], { timeout: 5_000 });
      }).toPass({ timeout: LIVE_UPDATE });
      await expect(shuttleCard).toContainText(/Stop \d+ of \d+/);
    });

    await test.step("the driver picks the rider up at Udyog Marg Bridge and leaves it (past every stop it drives): SKIPPED · time", async () => {
      await driver.driveTo(run, PICKUP.id);
      const marked = await driver.markPickup(booking.uid, PICKUP_STATUS.PICKED_UP);
      expect(marked.code, marked.message).toBe(200);
      // driveTo leaves every stop it is given before stopping at the target; with no target on the list it
      // leaves them all (Udyog Marg Bridge last: repeats of the earlier stops keep their first value) and throws.
      const upToPickup = run.stops.slice(0, run.stops.findIndex((s) => s.stop_id === PICKUP.id) + 1);
      await expect(driver.driveTo({ ...run, stops: upToPickup }, -1)).rejects.toThrow("is not on the run");
      const item = shuttleCard.locator(".pm-li").filter({ has: page.locator(".pm-dot-red") });
      await expect(async () => {
        await openShuttleCard();
        await expect(skipChip).toHaveText([/^SKIPPED · \d{1,2}:\d{2} [AP]M$/], { timeout: 5_000 });
      }).toPass({ timeout: LIVE_UPDATE });
      await expect(item).toHaveText(new RegExp(`^${SKIPPED.name} · `));
    });

    await test.step("the trip ends", async () => {
      const ended = await driver.endTrip(TEMP);
      expect(ended.code, ended.message).toBe(200);
    });
  });
});
