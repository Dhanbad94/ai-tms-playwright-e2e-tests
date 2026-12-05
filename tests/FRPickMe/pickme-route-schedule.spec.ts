import { test, expect } from "./fixtures/pickme-fixtures";
import { TIMEOUTS } from "../../constants";
import { getBaseUrl, PICKME_PERSISTENT_SCHEDULE, PICKME_TEMP_SCHEDULE_ROUTE } from "./fixtures/pickme-test-data";
import {
  expectedAvailability,
  expectedCardCells,
  formClock,
  FrOperationSettingsPage,
  FrRouteSchedulePage,
  hasDepartures,
  orgNow,
  PickmeApi,
  type PickmeCreateRoute,
} from "../../pages/FRPickMe";

/**
 * Route Schedule (Settings > Route Schedule) and how a schedule drives Pick Me
 * availability. Plan: docs/pickme-test-plan.md section 2.14 (PM-SCH-*).
 *
 * Nothing here saves. Form tests run with `blockedWrites` (save, pre-flight,
 * delete, reorder and trip edits are aborted and counted) and `appWrites`
 * (no POST from the page at all), and never click Save or a delete
 * confirmation; PM-SCH-033 lets only the fr-schedule/validate pre-flight
 * through (a pure check in TMSLive) and proves the save itself is never sent.
 * Availability tests only read, and derive what to expect from the live
 * schedules and the org-timezone time read at run time (the persistent
 * schedule's recorded values are never the expectation). Writes live in
 * pickme-route-schedule-crud.spec.ts (@crud, staging, serial).
 */
const baseUrl = getBaseUrl();

test.describe("Route Schedule: list @fr-pickme @manager", () => {
  test.use({ pickmeRequired: false });

  test("PM-SCH-001: the list shows one card per live schedule, or the empty state when there are none @smoke @prod", async ({
    frRouteSchedulePage,
    appWrites,
    blockedWrites,
  }) => {
    await frRouteSchedulePage.goto(baseUrl);
    appWrites.reset();
    const scheduled = await frRouteSchedulePage.readScheduledRouteIds();
    if (scheduled.length === 0) {
      await expect(frRouteSchedulePage.emptyState).toBeVisible();
      await expect(frRouteSchedulePage.pane).toContainText("Start by creating your first Route Schedule");
      await expect(frRouteSchedulePage.createScheduleButton).toBeVisible();
      await expect(frRouteSchedulePage.scheduleCards).toHaveCount(0);
    } else {
      await expect(frRouteSchedulePage.emptyState).toBeHidden();
      await expect(frRouteSchedulePage.addScheduleButton).toBeVisible();
      await expect(frRouteSchedulePage.scheduleCards).toHaveCount(scheduled.length);
    }
    appWrites.expectNone();
    blockedWrites.expectNone();
  });

  test("PM-SCH-002: each card shows its route, day groups, windows and frequency the way they were saved @regression @prod", async ({
    frRouteSchedulePage,
    appWrites,
    blockedWrites,
  }, testInfo) => {
    await frRouteSchedulePage.goto(baseUrl);
    appWrites.reset();
    const schedules = await frRouteSchedulePage.readSchedules();
    test.skip(schedules.length === 0, "The org has no Route Schedule");
    const routeNames = await frRouteSchedulePage.page.evaluate(() => {
      const routes = (window as unknown as { metaData: { routes: Record<string, { name: string }> } }).metaData.routes;
      return Object.fromEntries(Object.entries(routes).map(([id, r]) => [id, r.name]));
    });
    for (const schedule of schedules) {
      await test.step(`schedule ${schedule.id} (route ${schedule.routeId})`, async () => {
        const card = frRouteSchedulePage.scheduleCard(schedule.id);
        await expect(card).toBeVisible();
        await expect(card.locator(".route__name__info h5")).toHaveText(routeNames[String(schedule.routeId)]);
        expect(await frRouteSchedulePage.readCardCells(schedule.id)).toEqual(expectedCardCells(schedule.rows));
      });
    }
    // The persistent test schedule (README): note, don't fail on, a drift from what was recorded.
    const persistent = schedules.find((s) => s.routeId === PICKME_PERSISTENT_SCHEDULE.routeId);
    const recorded = JSON.stringify(PICKME_PERSISTENT_SCHEDULE.rows);
    const live = persistent ? JSON.stringify(persistent.rows.map((r) => ({ days: r.days, times: r.times }))) : "none";
    testInfo.annotations.push({
      type: "persistent schedule",
      description: live === recorded ? `schedule ${persistent!.id} matches the record` : `DRIFT from the record in pickme-test-data.ts: live ${live}`,
    });
    appWrites.expectNone();
    blockedWrites.expectNone();
  });
});

// Mode V (plan 2.14): the form is filled but never saved, and the save /
// delete endpoints are aborted in the browser. Not tagged @prod: one wrong
// click away from a real schedule is not "read-only".
test.describe("Route Schedule: form validation, never saved @fr-pickme @manager", () => {
  test.use({ pickmeRequired: false });

  // Settings takes 30-40 s to load on staging; SCH-011 then types 8 values.
  test.describe.configure({ timeout: 180_000 });

  /**
   * The Pick Me routes split by whether they have a live schedule. The card's
   * route picker offers only routes without one (one schedule per route).
   */
  async function routesBySchedule(rs: FrRouteSchedulePage, pickmeApi: PickmeApi) {
    const routes = (await pickmeApi.createOptions()).data?.routes ?? [];
    const scheduledIds = (await rs.readSchedules()).map((s) => s.routeId);
    return {
      free: routes.filter((r) => !scheduledIds.includes(r.route_id)),
      scheduled: routes.filter((r) => scheduledIds.includes(r.route_id)),
    };
  }

  test.beforeEach(async ({ frRouteSchedulePage, appWrites }) => {
    await frRouteSchedulePage.goto(baseUrl);
    appWrites.reset();
    await frRouteSchedulePage.openNewSchedule();
  });

  test.afterEach(async ({ appWrites, blockedWrites }) => {
    appWrites.expectNone();
    blockedWrites.expectNone();
  });

  test("PM-SCH-010: the card asks for a route first; the rest appears once one is picked; Discard closes it @regression", async ({
    frRouteSchedulePage,
    pickmeApi,
  }) => {
    const card = frRouteSchedulePage.card;
    await test.step("step 1: only the route picker, Save disabled", async () => {
      await expect(card).not.toHaveClass(/\bhas-route\b/);
      await expect(frRouteSchedulePage.routeLabel).toHaveText("Select Route");
      await expect(frRouteSchedulePage.fromInput).toBeHidden();
      await expect(frRouteSchedulePage.saveButton).toBeHidden();
    });

    const { free: routes, scheduled } = await routesBySchedule(frRouteSchedulePage, pickmeApi);
    test.skip(routes.length === 0, "Every Pick Me route has a schedule: the card has no route to offer");
    await test.step("the route list offers the routes without a schedule, and only those (one schedule per route)", async () => {
      const option = (id: number) => frRouteSchedulePage.routeOptions.and(frRouteSchedulePage.page.locator(`[data-value="${id}"]`));
      for (const route of routes) {
        await expect(option(route.route_id)).toContainText(route.route_name);
      }
      for (const route of scheduled) {
        await expect(option(route.route_id), `${route.route_name} already has a schedule`).toHaveCount(0);
      }
    });

    await test.step("step 2: picking a route shows Days / From / To, Save still disabled", async () => {
      await frRouteSchedulePage.pickRoute(routes[0].route_id);
      await expect(card).toHaveClass(/\bhas-route\b/);
      await expect(frRouteSchedulePage.routeLabel).toContainText(routes[0].route_name);
      await expect(frRouteSchedulePage.fromInput).toBeVisible();
      await expect(frRouteSchedulePage.toInput).toHaveClass(/\bdisabled\b/);
      await expect(frRouteSchedulePage.saveButton).toBeDisabled();
    });

    await test.step("Discard closes the card and resets it", async () => {
      await frRouteSchedulePage.discardButton.click();
      await expect(card).toBeHidden();
      await expect(frRouteSchedulePage.routeLabel).toHaveText("Select Route");
    });
  });

  test("PM-SCH-011: a From time that isn't a clock time is refused @regression @negative", async ({ frRouteSchedulePage, pickmeApi }) => {
    const { free: routes } = await routesBySchedule(frRouteSchedulePage, pickmeApi);
    test.skip(routes.length === 0, "Every Pick Me route has a schedule: the card has no route to offer");
    await frRouteSchedulePage.pickRoute(routes[0].route_id);
    await frRouteSchedulePage.pickEveryday();
    for (const bad of ["13:75 PM", "abc", "noon"]) {
      await test.step(`From "${bad}"`, async () => {
        await frRouteSchedulePage.typeTime(frRouteSchedulePage.fromInput, bad);
        await expect(frRouteSchedulePage.fromInput).toHaveValue(bad);
        await expect(frRouteSchedulePage.fieldErrors).toHaveText(["Use a time like 09:00 AM"]);
        await expect(frRouteSchedulePage.saveButton).toBeDisabled();
      });
    }
    // The timepicker rewrites loose input it can read as a time before the
    // page validates it (observed 2026-12-04). "25:00" wrapping to 01:00 AM is
    // a finding (plan SCH-018 notes), asserted as observed.
    for (const [typed, shown] of [["9 o'clock", "09:00 AM"], ["<b>9</b>", "09:00 AM"], ["9:5", "09:05 AM"], ["25:00", "01:00 AM"]]) {
      await test.step(`From "${typed}" becomes ${shown}`, async () => {
        await frRouteSchedulePage.typeTime(frRouteSchedulePage.fromInput, typed);
        await expect(frRouteSchedulePage.fromInput).toHaveValue(shown);
        await expect(frRouteSchedulePage.fieldErrors).toHaveCount(0);
      });
    }
    await test.step("a real time clears the error", async () => {
      await frRouteSchedulePage.typeTime(frRouteSchedulePage.fromInput, "09:00 AM");
      await expect(frRouteSchedulePage.fieldErrors).toHaveCount(0);
      await expect(frRouteSchedulePage.toInput).not.toHaveClass(/\bdisabled\b/);
    });
  });

  test("PM-SCH-012: To equal to From, or not a clock time, is refused @regression @negative", async ({ frRouteSchedulePage, pickmeApi }) => {
    const { free: routes } = await routesBySchedule(frRouteSchedulePage, pickmeApi);
    test.skip(routes.length === 0, "Every Pick Me route has a schedule: the card has no route to offer");
    await frRouteSchedulePage.pickRoute(routes[0].route_id);
    await frRouteSchedulePage.pickEveryday();
    await frRouteSchedulePage.typeTime(frRouteSchedulePage.fromInput, "09:00 AM");

    await test.step("To = From", async () => {
      await frRouteSchedulePage.typeTime(frRouteSchedulePage.toInput, "09:00 AM");
      await expect(frRouteSchedulePage.fieldErrors).toHaveText(["End time can't match start time"]);
      await expect(frRouteSchedulePage.saveButton).toBeDisabled();
    });
    await test.step("To not a clock time", async () => {
      await frRouteSchedulePage.typeTime(frRouteSchedulePage.toInput, "99:99 XM");
      await expect(frRouteSchedulePage.fieldErrors).toHaveText(["Use a time like 09:00 AM"]);
      await expect(frRouteSchedulePage.saveButton).toBeDisabled();
    });
    await test.step("a later To clears the error; Save waits for a frequency", async () => {
      await frRouteSchedulePage.typeTime(frRouteSchedulePage.toInput, "11:00 AM");
      await expect(frRouteSchedulePage.fieldErrors).toHaveCount(0);
      await expect(frRouteSchedulePage.saveButton).toBeDisabled();
    });
  });

  test("PM-SCH-013: frequency must be 1-180 minutes; a complete valid row enables Save (not clicked) @regression @negative", async ({
    frRouteSchedulePage,
    pickmeApi,
  }) => {
    const { free: routes } = await routesBySchedule(frRouteSchedulePage, pickmeApi);
    test.skip(routes.length === 0, "Every Pick Me route has a schedule: the card has no route to offer");
    await frRouteSchedulePage.pickRoute(routes[0].route_id);
    await frRouteSchedulePage.pickEveryday();
    await frRouteSchedulePage.typeTime(frRouteSchedulePage.fromInput, "09:00 AM");
    await frRouteSchedulePage.typeTime(frRouteSchedulePage.toInput, "11:00 AM");

    await expect(frRouteSchedulePage.frequencyInput).toHaveAttribute("maxlength", "3");
    for (const [value, enabled] of [
      ["15", true],
      ["0", false],
      ["181", false],
      ["180", true],
      ["1", true],
    ] as const) {
      await test.step(`every ${value} min → Save ${enabled ? "enabled" : "disabled"}`, async () => {
        await frRouteSchedulePage.setFrequency(value);
        if (enabled) {
          await expect(frRouteSchedulePage.saveButton).toBeEnabled();
        } else {
          await expect(frRouteSchedulePage.saveButton).toBeDisabled();
        }
      });
    }
  });
});

// Plan SCH-033 (server backstop). fr-schedule/validate is a pure check in
// TMSLive (Fr_Schedule::validate → Fr_Schedule_Rules::validateRows: no
// database write), so it is let through; the save itself stays blocked and
// the test proves it was never even attempted. Staging-safe; not @prod
// because it POSTs.
test.describe("Route Schedule: server-side check, never saved @fr-pickme @manager", () => {
  test.use({ pickmeRequired: false });
  test.describe.configure({ timeout: 180_000 });

  test("PM-SCH-033: a row the page accepts but the server refuses (every 30 min in a 20-min window) is stopped by the validate pre-flight, with the boxes highlighted; no save is sent @regression @negative", async ({
    frRouteSchedulePage,
    appWrites,
    blockedWrites,
  }) => {
    const page = frRouteSchedulePage.page;
    await frRouteSchedulePage.goto(baseUrl);
    const scheduled = (await frRouteSchedulePage.readSchedules()).map((s) => s.routeId);
    const routeIds = await page.evaluate(() => Object.keys((window as unknown as { metaData: { routes: object } }).metaData.routes).map(Number));
    const free = [PICKME_TEMP_SCHEDULE_ROUTE.routeId, ...routeIds].find((id) => routeIds.includes(id) && !scheduled.includes(id));
    test.skip(free === undefined, "Every route has a schedule: the card has no route to pick");
    // Registered after blockedWrites' route, so it wins for this one URL; it only forwards.
    await page.route(/\/fr-schedule\/validate\b/, (route) => route.continue());
    appWrites.reset();

    await frRouteSchedulePage.openNewSchedule();
    await frRouteSchedulePage.pickRoute(free!);
    await frRouteSchedulePage.pickEveryday();
    await frRouteSchedulePage.typeTime(frRouteSchedulePage.fromInput, "09:00 AM");
    await frRouteSchedulePage.typeTime(frRouteSchedulePage.toInput, "09:20 AM");
    await frRouteSchedulePage.setFrequency("30");
    await test.step("the page's own checks pass: Save is enabled, no field error", async () => {
      await expect(frRouteSchedulePage.fieldErrors).toHaveCount(0);
      await expect(frRouteSchedulePage.saveButton).toBeEnabled();
    });

    const validated = page.waitForResponse(/\/fr-schedule\/validate\b/, { timeout: TIMEOUTS.NAVIGATION });
    await frRouteSchedulePage.saveButton.click();
    const answer = await (await validated).json();
    const refusal = /^Row 1, time 1: every 30 minutes is longer than this window \(20 min\), so only one departure would ever happen\./;
    await test.step("the server refuses the row", async () => {
      expect(answer.status).toBe(false);
      expect(answer.meta.errors).toHaveLength(1);
      expect(answer.meta.errors[0]).toMatch(refusal);
    });
    await test.step("the page shows it on the row (without the Row/time label) and highlights From / To", async () => {
      const shown = "Every 30 minutes is longer than this window (20 min), so only one departure would ever happen. Shorten the interval, widen the window, or clear the interval for a single departure.";
      await expect(frRouteSchedulePage.fieldErrors).toHaveText([shown, shown]);
      await expect(frRouteSchedulePage.card.locator("#time_row_1_1 .border-error")).toHaveCount(2);
      await expect(frRouteSchedulePage.card).toBeVisible();
    });
    // Only the pre-flight went out: no save attempt (blocked or not), no other write.
    expect(appWrites.list()).toEqual(["POST /fr-schedule/validate"]);
    blockedWrites.expectNone();
    await frRouteSchedulePage.discardButton.click();
  });
});

test.describe("Route Schedule → Pick Me availability @fr-pickme @manager", () => {
  test.use({ pickmeRequired: false });

  /**
   * One read of everything the availability rules depend on: the Pick Me
   * routes, their live schedules, the availability setting, "now" in the org
   * timezone, and each route's answer from pickmeAvailability.
   *
   * Stable read: each route's generated trips (fr-schedule/grouped, a read)
   * are taken before and after the answers. If they changed, or don't match
   * the page's schedules (trips on a route the page shows unscheduled, or the
   * other way round), a schedule changed mid-read, e.g. the @crud spec running
   * at the same time, and the test skips instead of judging a moving target.
   */
  async function readAvailability(frSettingsPage: FrOperationSettingsPage, pickmeApi: PickmeApi) {
    // Settings (30-40 s on staging) plus two rounds of trip reads and one availability call per route.
    test.slow();
    await frSettingsPage.goto(baseUrl);
    const state = await frSettingsPage.readState();
    const schedulePage = new FrRouteSchedulePage(frSettingsPage.page);
    const schedules = await schedulePage.readSchedules();
    const routes: PickmeCreateRoute[] = (await pickmeApi.createOptions()).data?.routes ?? [];
    // Reads only, so all routes at once: one by one, twice, overran the test timeout on slow staging.
    const tripIds = async () => {
      const ids = await Promise.all(
        routes.map(async (route) => (await schedulePage.readGeneratedTrips(baseUrl, route.route_id)).map((t) => t.id).sort().join(",")),
      );
      return Object.fromEntries(routes.map((route, i) => [route.route_id, ids[i]])) as Record<number, string>;
    };
    const tripsBefore = await tripIds();
    const requests = await pickmeApi.requests();
    const answers = [];
    for (const route of routes) {
      const schedule = schedules.find((s) => s.routeId === route.route_id) ?? null;
      answers.push({ route, schedule, hasSchedule: schedule !== null, answer: await pickmeApi.availability(route.route_id) });
    }
    const tripsAfter = await tripIds();
    const moved = routes.filter((r) => {
      const pageSaysScheduled = schedules.some((s) => s.routeId === r.route_id && hasDepartures(s.rows));
      return tripsBefore[r.route_id] !== tripsAfter[r.route_id] || pageSaysScheduled !== (tripsBefore[r.route_id] !== "");
    });
    test.skip(moved.length > 0, `A Route Schedule changed while reading (${moved.map((r) => r.route_name).join(", ")}): a @crud run is probably in progress`);
    if (!requests.timezone || !requests.server_time) throw new Error("pickmeRequests has no timezone / server_time");
    return { state, answers, now: orgNow(requests.server_time, requests.timezone) };
  }

  test("PM-SCH-020: a Pick Me route without a Route Schedule takes requests now, whatever the availability setting @smoke @prod", async ({
    frSettingsPage,
    pickmeApi,
  }) => {
    const { state, answers } = await readAvailability(frSettingsPage, pickmeApi);
    const unscheduled = answers.filter((a) => !a.hasSchedule);
    test.skip(unscheduled.length === 0, "Every Pick Me route has a Route Schedule");
    test.skip(!state.pickmeEnabled, "Pick Me Requests is Disabled in Operation Settings");
    for (const { route, answer } of unscheduled) {
      await test.step(`${route.route_name}: open`, async () => {
        // Product decision (26 Nov): a route without a schedule accepts requests at any time.
        expect(answer.status, JSON.stringify(answer)).toBe(true);
        expect(answer.data).toMatchObject({ open: true, message: "" });
      });
    }
  });

  test("PM-SCH-021: a scheduled route's answer matches the rules for its live schedule, the setting and the org-timezone time @regression @prod", async ({
    frSettingsPage,
    pickmeApi,
  }, testInfo) => {
    const { state, answers, now } = await readAvailability(frSettingsPage, pickmeApi);
    const scheduled = answers.filter((a) => a.hasSchedule);
    test.skip(scheduled.length === 0, "No Pick Me route has a Route Schedule yet (nothing to check against)");
    test.skip(!state.pickmeEnabled, "Pick Me Requests is Disabled in Operation Settings");
    for (const { route, schedule, answer } of scheduled) {
      await test.step(`${route.route_name}`, async () => {
        expect(answer.status, JSON.stringify(answer)).toBe(true);
        const expected = expectedAvailability(schedule!.rows, state.availability, now);
        testInfo.annotations.push({
          type: "availability",
          description: `${route.route_name}, ${now.isoDate} ${formClock(now.minutes)} ${now.timeZone}, "${state.availability}": ${expected.why} → ${JSON.stringify(answer.data)}`,
        });
        if (expected.certain) {
          // The rider API's rules (RIDER-PICKME-SETTINGS.md) applied to the live schedule: open, L16, or "opens at".
          expect(answer.data).toMatchObject({ open: expected.open, message: expected.message });
          return;
        }
        // A few minutes from a departure (or near midnight): either answer can be right, but only a documented one.
        const data = answer.data as { open: boolean; message: string };
        if (data.open) expect(data.message).toBe("");
        else expect(data.message).toMatch(/^(No more trips on this route today|Pick Me opens at \d{1,2}:\d{2} (AM|PM))$/);
      });
    }
  });

  test("PM-SCH-022: the Create Pick Me Request form shows each route's availability like the API and offers on-demand stops only (never submitted) @regression @prod", async ({
    frDashboardPage,
    frPickmeOrg,
    pickmeApi,
    appWrites,
    blockedWrites,
  }) => {
    test.skip(!frPickmeOrg.pickmeOn, "Pick Me UI is off on the dashboard");
    const routes = (await pickmeApi.createOptions()).data?.routes ?? [];
    test.skip(routes.length === 0, "No Pick Me route in the org");
    await frDashboardPage.goto(baseUrl);
    appWrites.reset();
    await frDashboardPage.openCreatePanel();
    await expect(frDashboardPage.createStopSelect).toBeDisabled();

    for (const route of routes) {
      await test.step(`${route.route_name}`, async () => {
        const checked = frDashboardPage.page.waitForResponse((r) => r.url().includes("/web/dashboard/pickmeAvailability"), {
          timeout: TIMEOUTS.NAVIGATION,
        });
        await frDashboardPage.createRouteSelect.selectOption(String(route.route_id));
        const uiAnswer = await (await checked).json();
        // The stop list is the route's on-demand stops, nothing else.
        await expect(frDashboardPage.createStopSelect).toBeEnabled();
        const offered = await frDashboardPage.createStopSelect.locator("option:not([value=''])").allTextContents();
        expect(offered.map((s) => s.trim()).sort()).toEqual(route.stops.map((s) => s.name.trim()).sort());
        // A closed route says why under the stop field before any submit; an open one says nothing.
        const message = uiAnswer?.data?.open === false ? uiAnswer.data.message || "Pick Me is closed for this route right now." : "";
        await expect(frDashboardPage.createStopError).toHaveText(message);
        // And the page's answer agrees with a direct read.
        const direct = await pickmeApi.availability(route.route_id);
        expect(direct.data?.open).toBe(uiAnswer?.data?.open);
      });
    }
    await frDashboardPage.createCloseButton.click();
    await expect(frDashboardPage.createPanel).toBeHidden();
    appWrites.expectNone();
    blockedWrites.expectNone();
  });
});
