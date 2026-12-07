import type { APIRequestContext, TestInfo } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-live-fixtures";
import { envName, getBaseUrl, PICKME_ORG, PICKME_RIDER_HOSTS, PICKME_STALE_AFTER_MS, PICKME_TEMP_SCHEDULE_ROUTE } from "./fixtures/pickme-test-data";
import {
  CardRow,
  expectedAvailability,
  FrRouteSchedulePage,
  L16_MESSAGE,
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
import { isPickmeRequestOver } from "../../pages/FRPickMe/pickme-rider-seed";

/**
 * Pick Me, a rider's request on a route whose Route Schedule has no trip today
 * (plan PM-RID-010). PM-SCH-043 checks pick-me-availability for this case;
 * these tests send the rider's create itself.
 *
 * - No trip today (the schedule runs on the other weekdays only) → the create is
 *   refused with "No more trips on this route today" (L16) and nothing is saved.
 * - A schedule with no trip on any day (every row "No Service") counts as a
 *   route without trips: never refused (expectedAvailability "no trips on the
 *   route"), so the create is accepted as a pending request. The test then
 *   cancels it and reads it back.
 *
 * - A TEMPORARY schedule on the reserved route 2500 (never the persistent one).
 *   Helpers follow pickme-booked-guards.spec.ts. Cleanup empties and deletes it
 *   and shows the route has no schedule and no trips ("restored" annotation).
 * - Requests come from the rider API with NO phone (nobody is texted) at
 *   on-demand stop 18617. No driver is used.
 * - Staging only, @crud, one worker. Don't run it at the same time as other specs
 *   that use route 2500 (its schedule changes when Pick Me is open there).
 */

const baseUrl = getBaseUrl();
const TEMP = PICKME_TEMP_SCHEDULE_ROUTE.routeId;
const STOP = { id: 18617, name: "Udyog Marg Bridge" } as const;
const NOTE = "QA-PM no-trip-today test (no phone), cancelled by the test";

async function readOrgNow(pickmeApi: PickmeApi): Promise<OrgNow> {
  const requests = await pickmeApi.requests();
  if (!requests.timezone || !requests.server_time) throw new Error("pickmeRequests has no timezone / server_time");
  return orgNow(requests.server_time, requests.timezone);
}

async function tempSchedule(rs: FrRouteSchedulePage): Promise<LiveSchedule | undefined> {
  return (await rs.readSchedules()).find((s) => s.routeId === TEMP);
}

async function createTemp(rs: FrRouteSchedulePage, rows: CardRow[], withTrips = true): Promise<LiveSchedule> {
  await rs.openNewSchedule();
  await rs.pickRoute(TEMP);
  await rs.fillRows(rows);
  const result: ScheduleSaveResult = await rs.save();
  expect(result.status, result.message).toBe(true);
  if (withTrips) expect(result.data?.fr_regen_failed, "trips generated in the same save").toBe(false);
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

test.describe("Pick Me — a rider's request on a route with no trip today @fr-pickme @manager @crud @e2e", () => {
  test.use({ pickmeRequired: false });
  test.describe.configure({ mode: "serial", retries: 0, timeout: 6 * 60 * 1000 });
  test.skip(envName() !== "staging", "Writes a Route Schedule and Pick Me requests: staging only");

  let rider: PickmeRiderApi | undefined;
  let riderContext: APIRequestContext | undefined;
  let started = false;

  test.beforeEach(async ({ frScheduleEditor: rs, pickmeApi, pickmeLive, playwright }, testInfo) => {
    void pickmeLive; // staging-only gate
    started = false;
    rider = undefined;
    const now = await readOrgNow(pickmeApi);
    test.skip(now.minutes < 10 || now.minutes > 1440 - 10, "Too close to the org's midnight: today's weekday could change mid-test");
    await rs.goto(baseUrl);
    await sweepTempRoute(rs, testInfo);
    expect(await tempSchedule(rs), "the reserved route starts unscheduled").toBeUndefined();
    started = true;
    riderContext = await playwright.request.newContext();
    rider = await PickmeRiderApi.guest(riderContext, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-notrip-${testInfo.testId.slice(0, 8)}-${Date.now().toString(36)}`);
  });

  test.afterEach(async ({ frScheduleEditor: rs, pickmeApi, scheduleWrites }, testInfo) => {
    if (!started) return;
    const errors: string[] = [];
    const closed: string[] = [];
    for (const { uid, ownerKey } of rider?.created ?? []) {
      try {
        if (!isPickmeRequestOver((await rider!.read(uid, ownerKey)).response)) await rider!.cancel(uid, ownerKey);
        const after = (await rider!.read(uid, ownerKey)).response;
        if (!isPickmeRequestOver(after)) throw new Error(`still ${String(after.status)}`);
        closed.push(`${uid}: ${String(after.status)}`);
      } catch (error) {
        errors.push(`closing ${uid}: ${(error as Error).message.split("\n")[0]}`);
      }
    }
    await riderContext?.dispose();
    try {
      await rs.goto(baseUrl);
      const temp = await tempSchedule(rs);
      if (temp) await drainAndDelete(rs, temp);
    } catch (error) {
      errors.push(`removing the temporary schedule: ${(error as Error).message.split("\n")[0]}`);
    }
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

  test('PM-RID-010a: the route\'s schedule runs on the other weekdays only (no trip today) → the rider\'s request is refused, "No more trips on this route today", and nothing is saved @regression @negative', async ({
    frScheduleEditor: rs,
    pickmeApi,
  }) => {
    const now = await readOrgNow(pickmeApi);
    const otherDays = [1, 2, 3, 4, 5, 6, 7].filter((d) => d !== now.weekday);
    const rows: CardRow[] = [{ days: otherDays, times: [{ from: "10:00 AM", to: "11:00 AM", interval: 60 }] }];

    await test.step("a temporary schedule on route 2500, every weekday except today", async () => {
      const created = await createTemp(rs, rows);
      const trips = await rs.readGeneratedTrips(baseUrl, TEMP);
      expect(trips.length, "the schedule has trips").toBeGreaterThan(0);
      expect(trips.filter((t) => t.service_date === now.isoDate), "none of them today").toEqual([]);
      expect(expectedAvailability(created.rows, "any", await readOrgNow(pickmeApi))).toMatchObject({ certain: true, open: false, message: L16_MESSAGE });
    });

    await test.step("the rider asks for Udyog Marg Bridge: refused with L16, no request saved", async () => {
      const later = await readOrgNow(pickmeApi);
      test.skip(later.weekday !== now.weekday, "The org day changed while the schedule was saved");
      const before = ((await pickmeApi.requests()).data.today as Record<string, unknown>[]).length;
      const answer = await rider!.create({ route_id: TEMP, stop_id: STOP.id, requested_capacity: 1, rider_name: "QA PM No Trip Today", rider_phone: noPhonePlaceholder(), note: NOTE });
      expect(answer.message).toBe(L16_MESSAGE);
      expect(answer.response?.uid, "nothing saved").toBeUndefined();
      const after = (await pickmeApi.requests()).data.today as Record<string, unknown>[];
      expect(after.filter((r) => String(r.note ?? "") === NOTE), "no request with this test's note today").toEqual([]);
      test.info().annotations.push({ type: "operator list", description: `${before} → ${after.length} rows today` });
    });
  });

  test("PM-RID-010b: the route's schedule has no trip on any day (every row No Service) → it counts as a route without trips: the rider's request is accepted (pending), then cancelled @regression", async ({
    frScheduleEditor: rs,
    pickmeApi,
  }) => {
    await test.step("a temporary schedule on route 2500, every day No Service: it exists, with 0 trips", async () => {
      const created = await createTemp(rs, [{ days: "everyday", times: [{ noService: true }] }], false);
      expect(await tempSchedule(rs), "the schedule is listed").toBeDefined();
      expect(await rs.readGeneratedTrips(baseUrl, TEMP), "no trip generated").toEqual([]);
      expect(expectedAvailability(created.rows, "any", await readOrgNow(pickmeApi))).toMatchObject({ certain: true, open: true });
      const open = await pickmeApi.availability(TEMP);
      expect(open.data, JSON.stringify(open)).toMatchObject({ open: true });
    });

    await test.step("the rider asks for Udyog Marg Bridge: accepted, pending", async () => {
      const answer = await rider!.create({ route_id: TEMP, stop_id: STOP.id, requested_capacity: 1, rider_name: "QA PM No Service Route", rider_phone: noPhonePlaceholder(), note: NOTE });
      expect(answer.code, answer.message).toBe(200);
      const uid = String(answer.response.uid);
      const { ownerKey } = rider!.created.find((c) => c.uid === uid)!;
      expect((await rider!.read(uid, ownerKey)).response.status).toBe("pending");
    });
  });
});
