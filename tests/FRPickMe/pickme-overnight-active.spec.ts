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
import { isPickmeRequestOver } from "../../pages/FRPickMe/pickme-rider-seed";

/**
 * Pick Me, an unanswered request on a route with overnight trips stays Active
 * past midnight (plan PM-LIFE-007, bug B3). Pickme_Lifecycle keeps a pending
 * request Active until the latest of: the end of its service day, one hour
 * after it was sent (PENDING_GRACE), and 15 min after the service day's last
 * trip, overnight trips included (last_depart_secs + PENDING_TRIP_GRACE). B3
 * was the bell dropping it at 24:00 while drivers could still take it.
 *
 * The one-hour grace hides B3 for the first hour, so the check must come after
 * midnight AND more than an hour after the request: the request goes in between
 * 23:00 and 23:35 org time (Asia/Kolkata), and the test reads it every minute
 * until max(00:15, request + 65 min).
 *
 * - A TEMPORARY schedule on the reserved route 2500 (never the persistent one):
 *   every day 10:00 PM → 02:00 AM every 30 min, so the service day's last trip
 *   is 02:00 (26:00) and the request should stay Active until 02:15.
 * - A no-phone request (nobody is texted) at on-demand stop 18617 that nobody
 *   answers. Each minute the operator's list (pickmeRequests) must still have
 *   it Active. At the check, the bell's card says pending, the rider reads
 *   pending, and the automation driver is still offered it (read only, no
 *   accept). The org uses roll mode, so the request isn't tied to one trip.
 * - Cleanup: the rider cancels and reads it back; the schedule is emptied and
 *   deleted; the route is proven unscheduled with no trip ("restored").
 *
 * Runs only between 23:00 and 23:35 org time (skips otherwise) and takes about
 * 70–85 min. PICKME_LIFE007_REHEARSE=1 runs the same steps at any time with a
 * 2-minute wait (no midnight): a plumbing check, not the B3 check.
 * Staging only, @crud, one worker; keep route 2500 free for the whole run.
 */

const baseUrl = getBaseUrl();
const TEMP = PICKME_TEMP_SCHEDULE_ROUTE.routeId;
const STOP = { id: 18617, name: "Udyog Marg Bridge" } as const;
const NOTE = "QA-PM overnight Active test (no phone), cancelled by the test";
const RIDER = "QA PM Overnight Active";
const REHEARSE = process.env.PICKME_LIFE007_REHEARSE === "1";
const WINDOW = { from: 23 * 60, to: 23 * 60 + 35 };
const OVERNIGHT: CardRow[] = [{ days: "everyday", times: [{ from: "10:00 PM", to: "02:00 AM", interval: 30 }] }];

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

/** The request's row in the operator's list (today, else history), as the bell reads it. */
async function operatorRow(pickmeApi: PickmeApi, uid: string): Promise<Record<string, unknown> | undefined> {
  const { data } = await pickmeApi.requests();
  return [...(data.today ?? []), ...(data.history ?? [])].find((r) => String(r.uid) === uid);
}

test.describe("Pick Me — an unanswered request on an overnight route stays Active past midnight @fr-pickme @manager @crud @e2e", () => {
  test.use({ pickmeRequired: false });
  test.describe.configure({ mode: "serial", retries: 0, timeout: 110 * 60 * 1000 });
  test.skip(envName() !== "staging", "Writes a Route Schedule and a Pick Me request: staging only");

  let rider: PickmeRiderApi | undefined;
  let riderContext: APIRequestContext | undefined;
  let started = false;

  test.beforeEach(async ({ frScheduleEditor: rs, pickmeApi, pickmeLive, playwright }, testInfo) => {
    void pickmeLive; // staging-only gate
    started = false;
    rider = undefined;
    const now = await readOrgNow(pickmeApi);
    if (!REHEARSE) {
      test.skip(now.minutes < WINDOW.from || now.minutes > WINDOW.to, `Runs only ${formClock(WINDOW.from)}–${formClock(WINDOW.to)} org time; now ${formClock(now.minutes)} ${now.timeZone}`);
    }
    await rs.goto(baseUrl);
    await sweepTempRoute(rs, testInfo);
    expect(await tempSchedule(rs), "the reserved route starts unscheduled").toBeUndefined();
    started = true;
    riderContext = await playwright.request.newContext();
    rider = await PickmeRiderApi.guest(riderContext, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-overnight-${Date.now().toString(36)}`);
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
      for (const { uid } of rider?.created ?? []) {
        expect.soft((await operatorRow(pickmeApi, uid))?.bucket, `request ${uid} no longer Active`).not.toBe("active");
      }
      testInfo.annotations.push({ type: "restored", description: `route ${TEMP} unscheduled with 0 trips; requests: ${closed.join("; ") || "none"}` });
    });
    scheduleWrites.expectNoneBlocked();
    if (errors.length) throw new Error(`Cleanup failed: ${errors.join("; ")}`);
  });

  test("PM-LIFE-007: a request sent at about 23:10 on a route with trips until 02:00, never answered, is still Active (pending) after midnight and more than an hour later: in the operator's list every minute, on the bell, for the rider and in the driver's offers (B3) @regression @edge", async ({
    frScheduleEditor: rs,
    frDashboardPage,
    pickmeApi,
    pickmeDrivers,
    requestsPopup: popup,
  }, testInfo) => {
    const [driver] = pickmeDrivers;
    if (REHEARSE) testInfo.annotations.push({ type: "rehearsal", description: "PICKME_LIFE007_REHEARSE=1: 2-minute wait, no midnight; not the B3 check" });

    await test.step("a temporary schedule on route 2500: every day 10:00 PM → 02:00 AM every 30 min", async () => {
      await createTemp(rs, OVERNIGHT);
    });

    const sent = await test.step("a no-phone rider asks for Udyog Marg Bridge; nobody answers: pending, Active", async () => {
      const at = await readOrgNow(pickmeApi);
      const created = await rider!.create({ route_id: TEMP, stop_id: STOP.id, requested_capacity: 1, rider_name: RIDER, rider_phone: noPhonePlaceholder(), note: NOTE });
      expect(created.code, created.message).toBe(200);
      const uid = String(created.response.uid);
      await expect.poll(async () => (await operatorRow(pickmeApi, uid))?.bucket, { message: "in the operator's Active list", timeout: 60_000 }).toBe("active");
      const midnight = at.epochSeconds + (1440 - at.minutes) * 60;
      const checkAt = REHEARSE ? at.epochSeconds + 2 * 60 : Math.max(midnight + 15 * 60, at.epochSeconds + 65 * 60);
      testInfo.annotations.push({ type: "sent", description: `${at.isoDate} ${formClock(at.minutes)} org time; check at ${new Date(checkAt * 1000).toISOString()}` });
      return { uid, checkAt, serviceDate: at.isoDate };
    });

    const samples: string[] = [];
    await test.step("every minute until the check: the operator's list keeps it Active (pending), midnight included", async () => {
      const left: string[] = [];
      await expect
        .poll(
          async () => {
            const now = await readOrgNow(pickmeApi);
            const row = await operatorRow(pickmeApi, sent.uid);
            const seen = `${now.isoDate} ${formClock(now.minutes)}: ${String(row?.bucket)} / ${String(row?.state)}`;
            if (samples.length === 0 || !samples[samples.length - 1].endsWith(seen.split(": ")[1])) samples.push(seen);
            if (row?.bucket !== "active" || row?.state !== "pending") left.push(seen);
            return left.length > 0 || now.epochSeconds >= sent.checkAt;
          },
          { message: "polling the operator's list until the check time", timeout: 100 * 60 * 1000, intervals: [60_000] },
        )
        .toBe(true);
      testInfo.annotations.push({ type: "operator list", description: samples.join(" → ") });
      expect(left, "never left Active before the check").toEqual([]);
    });

    await test.step("at the check: the bell's card is pending, the rider reads pending, the driver is still offered it", async () => {
      const now = await readOrgNow(pickmeApi);
      if (!REHEARSE) expect(now.isoDate, "the check is after midnight (the next calendar day)").not.toBe(sent.serviceDate);
      await frDashboardPage.goto(baseUrl);
      const card = await popup.openAndFind(sent.uid);
      await expect(card).toHaveAttribute("data-status", "pending");
      const { ownerKey } = rider!.created.find((c) => c.uid === sent.uid)!;
      expect((await rider!.read(sent.uid, ownerKey)).response.status, "the rider still waits").toBe("pending");
      expect((await driver.findRequest(TEMP, sent.uid))?.status, "a driver can still take it").toBe("pending");
      testInfo.annotations.push({ type: "checked", description: `${now.isoDate} ${formClock(now.minutes)} org time` });
    });
  });
});
