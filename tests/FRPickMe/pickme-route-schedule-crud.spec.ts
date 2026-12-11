import type { TestInfo } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-fixtures";
import { TIMEOUTS } from "../../constants";
import { pickFromList } from "../../pages/FRPickMe/fr-pickme-create.page";
import {
  envName,
  getBaseUrl,
  PICKME_ORG,
  PICKME_PERSISTENT_SCHEDULE,
  PICKME_RIDER_HOSTS,
  PICKME_STALE_AFTER_MS,
  PICKME_TEMP_SCHEDULE_ROUTE,
} from "./fixtures/pickme-test-data";
import {
  CardRow,
  clockToMinutes,
  expectedAvailability,
  expectedCardCells,
  formClock,
  FrDashboardPage,
  FrOperationSettingsPage,
  FrRouteSchedulePage,
  GroupedTrip,
  isoToUsDate,
  L16_MESSAGE,
  LiveSchedule,
  nextIsoDate,
  noPhonePlaceholder,
  OPENS_AT_PREFIX,
  orgNow,
  OrgNow,
  parseLiveSchedules,
  PickmeApi,
  PickmeRiderApi,
  riderClock,
  ScheduleSaveResult,
  ulidTime,
  weeklyDepartures,
} from "../../pages/FRPickMe";

/**
 * Route Schedule cases that CHANGE data (plan section 2.14, mode M), approved
 * by the user for staging on 2026-12-05.
 *
 * - Staging only, tagged @crud (never @prod), one test at a time
 *   (`mode: "serial"`). Run alone with PW_WORKERS=1 so no read-only spec
 *   reads availability while a temporary schedule exists.
 * - Temporary schedules go ONLY on the reserved route
 *   (PICKME_TEMP_SCHEDULE_ROUTE, kept unscheduled). The persistent schedule
 *   (PICKME_PERSISTENT_SCHEDULE) is never opened for editing or deleting; every
 *   test proves it is byte-for-byte the same afterwards.
 * - The app has no name field for a schedule (the "schedule_name" input is
 *   hidden and staging has no such column), so a temporary schedule is known by
 *   its route. A leftover from a crashed run is swept when its newest generated
 *   trip (fr_trips.uid is a ULID: creation time) is older than 30 min; a
 *   younger one means another run is using the route, and the test skips.
 * - Cleanup (afterEach, runs on failure too) restores exactly the state before
 *   the test, then PROVES it after a fresh load: no schedule and no generated
 *   trip on the reserved route, the persistent schedule unchanged, the
 *   availability setting as before, and the reserved route open again.
 * - Deleting a schedule leaves its fr_trips rows behind (TMSLive
 *   routeScheduleStatus only soft-deletes; Fr_Daywise_Model notes "a deleted
 *   schedule's trips are not deleted with it"). TMSLive's readers skip them,
 *   but the rider API (which decides availability, not in this repo) is not
 *   confirmed to. So cleanup first edits the schedule to "No Service" (the save
 *   regenerates trips and deletes every one it no longer wants), checks no trip
 *   is left, and only then deletes it.
 * - Never creates a Pick Me request through the operator form
 *   (pickmeCreateRequest stays blocked: it always sends a country code, so it
 *   texts the rider). Only PM-SCH-045 creates one, through the rider API with
 *   no phone number (PickmeRiderApi), and cancels it in the same test. Never
 *   reorders schedules or edits a trip; no save path sends SMS / email / push
 *   (checked in the TMSLive source before saving).
 */
const baseUrl = getBaseUrl();
const TEMP = PICKME_TEMP_SCHEDULE_ROUTE.routeId;

type Baseline = {
  availability: "any" | "schedule";
  pickmeEnabled: boolean;
  persistent: { id: number; routeId: number; raw: string } | null;
};

let baseline: Baseline | undefined;

async function readOrgNow(pickmeApi: PickmeApi): Promise<OrgNow> {
  const requests = await pickmeApi.requests();
  if (!requests.timezone || !requests.server_time) throw new Error("pickmeRequests has no timezone / server_time");
  return orgNow(requests.server_time, requests.timezone);
}

async function tempSchedule(rs: FrRouteSchedulePage): Promise<LiveSchedule | undefined> {
  return (await rs.readSchedules()).find((s) => s.routeId === TEMP);
}

function persistentOf(schedules: LiveSchedule[]): Baseline["persistent"] {
  const found = schedules.find((s) => s.routeId === PICKME_PERSISTENT_SCHEDULE.routeId);
  return found ? { id: found.id, routeId: found.routeId, raw: found.raw } : null;
}

/** Weekly departures per weekday from Trip Times' data, as minutes. */
function tripMinutesByWeekday(trips: GroupedTrip[]): Record<number, number[]> {
  const out: Record<number, number[]> = {};
  for (let day = 1; day <= 7; day++) {
    out[day] = trips
      .filter((t) => t.kind === "weekly" && Number(t.weekday) === day)
      .map((t) => clockToMinutes(t.depart_time) ?? -1)
      .sort((a, b) => a - b);
  }
  return out;
}

/** Create a temporary schedule on the reserved route through the card, the way a Manager would. */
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
  await expect(rs.scheduleCard(created.id)).toBeVisible();
  return created;
}

/**
 * Remove a temporary schedule: edit it to "No Service" so the save deletes its
 * generated trips, check none is left, then delete it via the confirmation.
 * Refuses to touch any other route.
 */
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
    expect(result.data?.fr_regen_failed, "trips regenerated (emptied)").toBe(false);
    const left = await rs.readGeneratedTrips(baseUrl, TEMP);
    expect(left, "no generated trip left before deleting (else they would outlive the schedule)").toEqual([]);
    await rs.showScheduleList();
  }
  await rs.openDelete(schedule.id);
  const deleted = await rs.confirmDelete();
  expect(deleted.status, deleted.message).toBe(true);
  await expect(rs.scheduleCard(schedule.id)).toHaveCount(0);
}

/**
 * Stale sweep: a schedule already on the reserved route is a leftover when its
 * newest generated trip is older than PICKME_STALE_AFTER_MS (or it has no trip
 * left); a younger one belongs to a run in progress and the test skips.
 */
async function sweepTempRoute(rs: FrRouteSchedulePage, testInfo: TestInfo): Promise<void> {
  const leftover = await tempSchedule(rs);
  if (!leftover) return;
  const trips = await rs.readGeneratedTrips(baseUrl, TEMP);
  const newest = Math.max(...trips.map((t) => ulidTime(t.uid) ?? 0), 0);
  const ageMin = newest ? Math.round((Date.now() - newest) / 60000) : null;
  test.skip(
    newest > 0 && Date.now() - newest < PICKME_STALE_AFTER_MS,
    `The temporary-schedule route already has schedule ${leftover.id} with trips created ${ageMin} min ago: another run is using it`,
  );
  testInfo.annotations.push({
    type: "stale sweep",
    description: `Removed leftover schedule ${leftover.id} on route ${TEMP} (newest trip ${ageMin ?? "none"} min old): ${leftover.raw}`,
  });
  await drainAndDelete(rs, leftover);
}

test.describe("Route Schedule: temporary schedules, edits and availability (writes, staging only) @fr-pickme @manager @crud", () => {
  test.use({ pickmeRequired: false });
  // One at a time, never retried half-way: each test creates and removes its own schedule.
  test.describe.configure({ mode: "serial", retries: 0, timeout: 15 * 60 * 1000 });
  test.skip(envName() !== "staging", "Writes Route Schedules and Pick Me settings: staging only");

  test.beforeEach(async ({ frScheduleEditor: rs, frSettingsPage }, testInfo) => {
    baseline = undefined;
    await rs.goto(baseUrl);
    await sweepTempRoute(rs, testInfo);
    const schedules = await rs.readSchedules();
    expect(schedules.find((s) => s.routeId === TEMP), "the temporary-schedule route starts unscheduled").toBeUndefined();
    await frSettingsPage.show();
    const state = await frSettingsPage.readState();
    expect(["any", "schedule"], `availability setting "${state.availability}"`).toContain(state.availability);
    baseline = { availability: state.availability as Baseline["availability"], pickmeEnabled: state.pickmeEnabled, persistent: persistentOf(schedules) };
    testInfo.annotations.push({
      type: "baseline",
      description: `availability=${baseline.availability}, Pick Me ${baseline.pickmeEnabled ? "on" : "off"}, persistent schedule ${baseline.persistent?.id ?? "none"}`,
    });
    await rs.show();
  });

  // Restore exactly the state before the test, then prove it after a fresh load.
  test.afterEach(async ({ frScheduleEditor: rs, frSettingsPage, pickmeApi, scheduleWrites }, testInfo) => {
    const before = baseline;
    baseline = undefined;
    if (!before) return; // skipped before anything changed
    const errors: string[] = [];
    try {
      await rs.goto(baseUrl);
      const temp = await tempSchedule(rs);
      if (temp) await drainAndDelete(rs, temp);
    } catch (error) {
      errors.push(`removing the temporary schedule: ${(error as Error).message.split("\n")[0]}`);
    } finally {
      try {
        if (!(await frSettingsPage.operationPane.isVisible())) await frSettingsPage.show();
        const state = await frSettingsPage.readState();
        if (state.availability !== before.availability) await frSettingsPage.setAvailability(before.availability);
      } catch (error) {
        errors.push(`restoring Request availability "${before.availability}": ${(error as Error).message.split("\n")[0]}`);
      }
    }

    await test.step("proof: the state before the test is back (fresh load)", async () => {
      await rs.goto(baseUrl);
      const schedules = await rs.readSchedules();
      expect.soft(schedules.find((s) => s.routeId === TEMP), "no schedule on the temporary route").toBeUndefined();
      expect.soft(await rs.readGeneratedTrips(baseUrl, TEMP), "no generated trip on the temporary route").toEqual([]);
      expect.soft(persistentOf(schedules), "persistent schedule unchanged (id, route, saved JSON)").toEqual(before.persistent);
      await frSettingsPage.show();
      const state = await frSettingsPage.readState();
      expect.soft(state.availability, "Request availability restored").toBe(before.availability);
      expect.soft(state.pickmeEnabled, "Pick Me Requests unchanged").toBe(before.pickmeEnabled);
      if (state.pickmeEnabled) {
        const answer = await pickmeApi.availability(TEMP);
        expect.soft(answer.data, "temporary route open again (no schedule, no trips)").toMatchObject({ open: true, message: "" });
      }
      testInfo.annotations.push({
        type: "restored",
        description: `route ${TEMP} unscheduled with 0 trips; persistent schedule ${before.persistent?.id ?? "none"} unchanged; availability=${state.availability}`,
      });
    });
    scheduleWrites.expectNoneBlocked();
    if (errors.length) throw new Error(`Cleanup failed: ${errors.join("; ")}`);
  });

  /**
   * Create Pick Me Request (never submitted): pick the temporary route and
   * check the page's own pickmeAvailability answer and the text under the
   * stop field.
   */
  async function expectCreatePanel(dashboard: FrDashboardPage, expected: { open: boolean; message: string }): Promise<void> {
    await dashboard.goto(baseUrl);
    await dashboard.openCreatePanel();
    const checked = dashboard.page.waitForResponse((r) => r.url().includes("/web/dashboard/pickmeAvailability"), { timeout: TIMEOUTS.NAVIGATION });
    await pickFromList(dashboard.createRoutePicker, dashboard.createRouteSelect, String(TEMP));
    const api = ((await (await checked).json())?.data ?? {}) as { open?: boolean; message?: string };
    expect(api, "the panel's own availability call").toMatchObject(expected);
    await expect(dashboard.createStopPicker).toBeEnabled();
    await expect(dashboard.createStopError, "under the stop field").toHaveText(expected.message);
    await dashboard.createCloseButton.click();
    await expect(dashboard.createPanel).toBeHidden();
  }

  test("PM-SCH-030 / 019 / 032: Discard saves nothing; Save creates a schedule with its trips and opens Trip Times; + Add Schedule refuses when every route has one; delete Cancel keeps it, DELETE removes it @regression", async ({
    frScheduleEditor: rs,
    scheduleWrites,
    pickmeApi,
  }) => {
    const rows: CardRow[] = [{ days: "everyday", times: [{ from: "07:00 AM", to: "08:00 AM", interval: 30 }] }];

    await test.step("Cancel path: a filled card that is discarded saves nothing", async () => {
      scheduleWrites.reset();
      await rs.openNewSchedule();
      await rs.pickRoute(TEMP);
      await rs.fillRows(rows);
      await rs.discardButton.click();
      await expect(rs.card).toBeHidden();
      expect(scheduleWrites.sent(), "nothing sent").toEqual([]);
      expect(await tempSchedule(rs)).toBeUndefined();
    });

    const created = await test.step("SCH-030: Save creates the schedule (model 1), opens Trip Times and generates its trips", async () => {
      const schedule = await test.step("save", async () => {
        await rs.openNewSchedule();
        await rs.pickRoute(TEMP);
        await rs.fillRows(rows);
        const result = await rs.save();
        expect(result.status, result.message).toBe(true);
        expect(result.message).toContain("Route Details Saved Successfully");
        expect(result.data?.fr_regen_failed).toBe(false);
        const found = parseLiveSchedules(result.data?.schedules ?? []).find((s) => s.routeId === TEMP);
        expect(found, "the list carries the new schedule").toBeTruthy();
        return found!;
      });
      expect(schedule.model, "new schedules are FR-managed (model 1)").toBe(1);
      await expect(rs.tripTimesTab).toHaveAttribute("aria-selected", "true");
      await expect(rs.tripTimesRouteName).toContainText(PICKME_TEMP_SCHEDULE_ROUTE.routeName);
      const trips = await rs.readGeneratedTrips(baseUrl, TEMP);
      expect(tripMinutesByWeekday(trips), "07:00, 07:30, 08:00 every day").toEqual(weeklyDepartures(schedule.rows));
      await rs.showScheduleList();
      await expect(rs.scheduleCard(schedule.id)).toBeVisible();
      expect(await rs.readCardCells(schedule.id)).toEqual(expectedCardCells(schedule.rows));
      expect(await rs.readCardCells(schedule.id)).toEqual([["Everyday", "-", "07:00 AM", "08:00 AM", "30 mins"]]);
      return schedule;
    });

    await test.step("SCH-019: with every route scheduled, + Add Schedule asks for a new route first", async () => {
      const routeCount = await rs.page.evaluate(() => Object.keys((window as unknown as { metaData: { routes: object } }).metaData.routes).length);
      const scheduled = (await rs.readSchedules()).length;
      test.skip(scheduled !== routeCount, `Not every route has a schedule (${scheduled} of ${routeCount})`);
      await rs.recordToasts();
      await rs.addScheduleButton.click();
      await expect.poll(() => rs.recordedToasts(), { message: "error toast" }).toContain("Please create a new route first");
      await expect(rs.card).toBeHidden();
    });

    await test.step("SCH-032: delete — CANCEL keeps the schedule and sends nothing", async () => {
      // Empty its trips first (see drainAndDelete), so DELETE below leaves none behind.
      await rs.openEdit(created.id);
      await rs.fillSlot(1, 1, { noService: true });
      const drained = await rs.save();
      expect(drained.status, drained.message).toBe(true);
      expect(await rs.readGeneratedTrips(baseUrl, TEMP)).toEqual([]);
      await rs.showScheduleList();
      scheduleWrites.reset();
      await rs.openDelete(created.id);
      await rs.deleteCancelButton.click();
      await expect(rs.deleteModal).toBeHidden();
      await expect(rs.scheduleCard(created.id)).toBeVisible();
      expect(scheduleWrites.sent(), "Cancel sends nothing").toEqual([]);
      expect((await tempSchedule(rs))?.id).toBe(created.id);
    });

    await test.step("SCH-032: DELETE removes it from the list and the page data", async () => {
      await rs.openDelete(created.id);
      const deleted = await rs.confirmDelete();
      expect(deleted.status, deleted.message).toBe(true);
      expect(scheduleWrites.sent()).toEqual(["POST /web/Ajax/routeScheduleStatus"]);
      await expect(rs.scheduleCard(created.id)).toHaveCount(0);
      expect(await tempSchedule(rs)).toBeUndefined();
      expect(await rs.readGeneratedTrips(baseUrl, TEMP)).toEqual([]);
      // Unscheduled again: the route takes Pick Me requests at any time.
      const answer = await pickmeApi.availability(TEMP);
      expect(answer.data).toMatchObject({ open: true, message: "" });
    });
  });

  test("PM-SCH-031: editing a saved schedule (add a window) updates the card and its trips; Clear All on an edit puts the saved values back @regression", async ({
    frScheduleEditor: rs,
    scheduleWrites,
  }) => {
    const created = await createTemp(rs, [{ days: "everyday", times: [{ from: "09:00 AM", to: "10:00 AM", interval: 30 }] }]);

    const edited = await test.step("add a 02:00-03:00 PM window and save", async () => {
      await rs.openEdit(created.id);
      await expect(rs.card.locator("#time_row_1_1 .routeSchedule_from")).toHaveValue("09:00 AM");
      await rs.addSlot(1, { from: "02:00 PM", to: "03:00 PM", interval: 30 });
      const result = await rs.save();
      expect(result.status, result.message).toBe(true);
      const after = parseLiveSchedules(result.data?.schedules ?? []).find((s) => s.routeId === TEMP);
      expect(after?.id, "same schedule, edited in place").toBe(created.id);
      return after!;
    });

    await test.step("the card and the generated trips follow the edit", async () => {
      await rs.showScheduleList();
      expect(await rs.readCardCells(edited.id)).toEqual([
        ["Everyday", "-", "09:00 AM", "10:00 AM", "30 mins"],
        ["", "", "02:00 PM", "03:00 PM", "30 mins"],
      ]);
      const trips = await rs.readGeneratedTrips(baseUrl, TEMP);
      expect(tripMinutesByWeekday(trips)).toEqual(weeklyDepartures(edited.rows));
      expect(tripMinutesByWeekday(trips)[1]).toEqual([540, 570, 600, 840, 870, 900]);
    });

    await test.step("Clear All on an edit restores the saved values; Discard sends nothing", async () => {
      scheduleWrites.reset();
      await rs.openEdit(edited.id);
      const from = rs.card.locator("#time_row_1_1 .routeSchedule_from");
      await rs.typeTime(from, "11:00 AM");
      await expect(from).toHaveValue("11:00 AM");
      await rs.clearAllButton.click();
      await expect(from).toHaveValue("09:00 AM");
      await expect(rs.card.locator("#time_row_1_2 .routeSchedule_from")).toHaveValue("02:00 PM");
      await rs.discardButton.click();
      await expect(rs.scheduleCard(edited.id)).toBeVisible();
      expect(scheduleWrites.sent()).toEqual([]);
      expect((await tempSchedule(rs))?.raw, "saved schedule unchanged").toBe(edited.raw);
    });
  });

  test("PM-SCH-041: last trip of the day 20 min ago → closed, \"No more trips on this route today\", in the API and the Create Pick Me Request panel @regression", async ({
    frScheduleEditor: rs,
    frDashboardPage,
    frPickmeOrg,
    pickmeApi,
  }) => {
    const now = await readOrgNow(pickmeApi);
    test.skip(now.minutes < 60 || now.minutes > 1440 - 10, `Org time ${formClock(now.minutes)} is too close to midnight for a same-day window`);
    test.skip(!baseline?.pickmeEnabled, "Pick Me Requests is off");
    const created = await createTemp(rs, [
      { days: "everyday", times: [{ from: formClock(now.minutes - 50), to: formClock(now.minutes - 20), interval: 30 }] },
    ]);
    const later = await readOrgNow(pickmeApi);
    const expected = expectedAvailability(created.rows, baseline!.availability, later);
    expect(expected, "the rules agree: after today's last trip").toMatchObject({ certain: true, open: false, message: L16_MESSAGE });

    await test.step("pickmeAvailability", async () => {
      const answer = await pickmeApi.availability(TEMP);
      expect(answer.status, JSON.stringify(answer)).toBe(true);
      expect(answer.data).toMatchObject({ open: false, message: L16_MESSAGE });
    });
    await test.step("Create Pick Me Request shows the same under the stop field (never submitted)", async () => {
      test.skip(!frPickmeOrg.pickmeOn, "Pick Me UI is off on the dashboard");
      await expectCreatePanel(frDashboardPage, { open: false, message: L16_MESSAGE });
    });
  });

  test("PM-SCH-042: between two trips of the same day → open, no message (no gap rule) @regression", async ({ frScheduleEditor: rs, pickmeApi }) => {
    const now = await readOrgNow(pickmeApi);
    test.skip(now.minutes < 40 || now.minutes > 1440 - 40, `Org time ${formClock(now.minutes)} is too close to midnight for a same-day window`);
    test.skip(!baseline?.pickmeEnabled, "Pick Me Requests is off");
    const created = await createTemp(rs, [
      { days: "everyday", times: [{ from: formClock(now.minutes - 30), to: formClock(now.minutes + 30), interval: 60 }] },
    ]);
    const later = await readOrgNow(pickmeApi);
    expect(expectedAvailability(created.rows, baseline!.availability, later)).toMatchObject({ certain: true, open: true });
    const answer = await pickmeApi.availability(TEMP);
    expect(answer.status, JSON.stringify(answer)).toBe(true);
    expect(answer.data).toMatchObject({ open: true, message: "" });
  });

  test("PM-SCH-043: a schedule with no trip today (other weekdays only) → closed, \"No more trips on this route today\" @regression", async ({
    frScheduleEditor: rs,
    pickmeApi,
  }) => {
    test.skip(!baseline?.pickmeEnabled, "Pick Me Requests is off");
    const now = await readOrgNow(pickmeApi);
    const otherDays = [1, 2, 3, 4, 5, 6, 7].filter((d) => d !== now.weekday);
    const created = await createTemp(rs, [{ days: otherDays, times: [{ from: "10:00 AM", to: "11:00 AM", interval: 60 }] }]);
    const trips = await rs.readGeneratedTrips(baseUrl, TEMP);
    expect(tripMinutesByWeekday(trips)[now.weekday], "no trip on today's weekday").toEqual([]);
    const later = await readOrgNow(pickmeApi);
    test.skip(later.weekday !== now.weekday, "The org day changed while the schedule was saved");
    expect(expectedAvailability(created.rows, baseline!.availability, later)).toMatchObject({ certain: true, open: false, message: L16_MESSAGE });
    const answer = await pickmeApi.availability(TEMP);
    expect(answer.status, JSON.stringify(answer)).toBe(true);
    expect(answer.data).toMatchObject({ open: false, message: L16_MESSAGE });
  });

  test("PM-SCH-044: a Specific Date schedule for tomorrow only → closed today, \"No more trips on this route today\" @regression", async ({
    frScheduleEditor: rs,
    pickmeApi,
  }) => {
    test.skip(!baseline?.pickmeEnabled, "Pick Me Requests is off");
    const now = await readOrgNow(pickmeApi);
    test.skip(now.minutes > 1440 - 30, "Too close to the org's midnight: tomorrow would become today mid-test");
    const tomorrow = nextIsoDate(now.isoDate);
    const created = await createTemp(rs, [{ days: { specificDate: tomorrow }, times: [{ from: "10:00 AM", to: "11:00 AM", interval: 60 }] }]);
    await test.step("the card names the date; trips exist for that date only", async () => {
      expect(await rs.readCardCells(created.id)).toEqual(expectedCardCells(created.rows));
      expect(created.rows[0]).toMatchObject({ dateMode: "specific", date: isoToUsDate(tomorrow) });
      const trips = await rs.readGeneratedTrips(baseUrl, TEMP);
      expect(trips.map((t) => [t.kind, t.service_date, t.depart_time]).sort()).toEqual([
        ["date", tomorrow, "10:00:00"],
        ["date", tomorrow, "11:00:00"],
      ]);
    });
    const later = await readOrgNow(pickmeApi);
    expect(expectedAvailability(created.rows, baseline!.availability, later)).toMatchObject({ certain: true, open: false, message: L16_MESSAGE });
    const answer = await pickmeApi.availability(TEMP);
    expect(answer.status, JSON.stringify(answer)).toBe(true);
    expect(answer.data).toMatchObject({ open: false, message: L16_MESSAGE });
  });

  test("PM-SCH-040 / 046: before today's first trip, \"Any time\" is open; \"As per Route Schedule\" closes with \"Pick Me opens at <org time>\" (API and panel, browser in another timezone); switching back reopens @regression", async ({
    page,
    frScheduleEditor: rs,
    frSettingsPage,
    frDashboardPage,
    frPickmeOrg,
    pickmeApi,
  }) => {
    test.skip(!baseline?.pickmeEnabled, "Pick Me Requests is off");
    const now = await readOrgNow(pickmeApi);
    test.skip(now.minutes < 10 || now.minutes > 1440 - 70, `Org time ${formClock(now.minutes)} is too close to midnight for a same-day window`);
    const first = now.minutes + 20;
    const created = await createTemp(rs, [{ days: "everyday", times: [{ from: formClock(first), to: formClock(first + 30), interval: 30 }] }]);
    const opensAt = `${OPENS_AT_PREFIX}${riderClock(first)}`;

    await test.step('"Any time": open before the first trip', async () => {
      await frSettingsPage.show();
      await frSettingsPage.setAvailability("any");
      expect(expectedAvailability(created.rows, "any", await readOrgNow(pickmeApi))).toMatchObject({ certain: true, open: true });
      const answer = await pickmeApi.availability(TEMP);
      expect(answer.data).toMatchObject({ open: true, message: "" });
    });

    await test.step('"As per Route Schedule": closed, "Pick Me opens at" today\'s first trip in org time', async () => {
      await frSettingsPage.setAvailability("schedule");
      const later = await readOrgNow(pickmeApi);
      expect(expectedAvailability(created.rows, "schedule", later)).toMatchObject({ certain: true, open: false, message: opensAt });
      const answer = await pickmeApi.availability(TEMP);
      expect(answer.status, JSON.stringify(answer)).toBe(true);
      expect(answer.data).toMatchObject({ open: false, message: opensAt });
    });

    await test.step("SCH-046: the panel shows the same org-time message while the browser runs in another timezone", async () => {
      test.skip(!frPickmeOrg.pickmeOn, "Pick Me UI is off on the dashboard");
      const browserZone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
      expect(browserZone, "playwright.config timezoneId").not.toBe(now.timeZone);
      const browserFirst = riderClock(orgNow(now.epochSeconds + 20 * 60, browserZone).minutes);
      expect(opensAt, `org time, not the browser's (${browserZone} ${browserFirst})`).not.toContain(` ${browserFirst}`);
      await expectCreatePanel(frDashboardPage, { open: false, message: opensAt });
    });

    await test.step('back to "Any time": open again', async () => {
      await frSettingsPage.goto(baseUrl);
      await frSettingsPage.setAvailability("any");
      const answer = await pickmeApi.availability(TEMP);
      expect(answer.data).toMatchObject({ open: true, message: "" });
    });
  });

  test("PM-SCH-045: overnight window (10:00 PM → 02:00 AM): at 00:00-00:25 org time the route is open and a rider's request is saved on the previous service day (B1 / B2) @regression @edge", async ({
    frScheduleEditor: rs,
    pickmeApi,
    playwright,
  }, testInfo) => {
    const now = await readOrgNow(pickmeApi);
    // Only meaningful just after the org's midnight, while yesterday's overnight trips are still running.
    test.skip(now.minutes >= 25, `Runs only between 00:00 and 00:25 org time; now ${formClock(now.minutes)} ${now.timeZone}`);
    test.skip(!baseline?.pickmeEnabled, "Pick Me Requests is off");
    const stop = ((await pickmeApi.createOptions()).data?.routes ?? []).find((r) => r.route_id === TEMP)?.stops[0];
    test.skip(!stop, "The temporary route has no on-demand stop");
    await createTemp(rs, [{ days: "everyday", times: [{ from: "10:00 PM", to: "02:00 AM", interval: 30 }] }]);
    const later = await readOrgNow(pickmeApi);
    test.skip(later.isoDate !== now.isoDate || later.minutes >= 30, "Past 00:30 org time once the schedule was saved");
    const previousDay = new Date(`${now.isoDate}T12:00:00Z`);
    previousDay.setUTCDate(previousDay.getUTCDate() - 1);
    const expectedServiceDate = previousDay.toISOString().slice(0, 10);

    await test.step("the route is open (yesterday's overnight trips are still ahead)", async () => {
      const answer = await pickmeApi.availability(TEMP);
      expect(answer.data).toMatchObject({ open: true, message: "" });
    });

    // A real request, created the way Rider-Web does but with no phone number
    // (no country code, letters-only placeholder): nothing can text anyone. Cancelled in finally.
    const context = await playwright.request.newContext();
    const rider = await PickmeRiderApi.guest(context, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-pickme-sch045-${Date.now().toString(36)}`);
    try {
      await test.step(`the request is saved for service day ${expectedServiceDate}`, async () => {
        const answer = await rider.create({
          route_id: TEMP,
          stop_id: stop!.stop_id,
          requested_capacity: 1,
          rider_name: "QA PM overnight",
          rider_phone: noPhonePlaceholder(),
          note: "QA-PM automated check (SCH-045), cancelled at once",
        });
        expect(answer.code, answer.message).toBe(200);
        expect(answer.response.service_date).toBe(expectedServiceDate);
      });
    } finally {
      const closed = await rider.cancelEverythingCreated();
      testInfo.annotations.push({ type: "cancelled", description: closed.join("; ") || "nothing created" });
      await context.dispose();
    }
  });
});
