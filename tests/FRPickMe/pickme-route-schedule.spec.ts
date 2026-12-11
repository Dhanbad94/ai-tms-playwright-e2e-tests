import { test, expect } from "./fixtures/pickme-fixtures";
import { TIMEOUTS } from "../../constants";
import { pickFromList } from "../../pages/FRPickMe/fr-pickme-create.page";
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

  test("PM-SCH-014: a row with times but no day can't be saved; picking a day enables Save (not clicked) @regression @negative", async ({
    frRouteSchedulePage: rs,
    pickmeApi,
  }, testInfo) => {
    const { free: routes } = await routesBySchedule(rs, pickmeApi);
    test.skip(routes.length === 0, "Every Pick Me route has a schedule: the card has no route to offer");
    await rs.pickRoute(routes[0].route_id);
    await rs.typeTime(rs.fromInput, "09:00 AM");
    await rs.typeTime(rs.toInput, "11:00 AM");
    await rs.setFrequency("30");
    await test.step("no day: Save stays disabled", async () => {
      await expect(rs.saveButton).toBeDisabled();
      // As built (2026-12-05): "Pick at least one day" is only shown for an out-of-range day value
      // (settingmap.js validateScheduleRule); an empty Days field just holds Save back.
      const shown = await rs.fieldErrors.allTextContents();
      testInfo.annotations.push({ type: "no-day errors", description: JSON.stringify(shown) });
      for (const text of shown) expect(["Pick at least one day"]).toContain(text.trim());
    });
    await test.step("one day ticked: the row is complete, Save enabled", async () => {
      await rs.pickRowDays(1, [1]);
      await expect(rs.fieldErrors).toHaveCount(0);
      await expect(rs.saveButton).toBeEnabled();
    });
  });

  test("PM-SCH-015: Specific Date in the past or not a real date, and a Date Range without an end, are refused @regression @negative", async ({
    frRouteSchedulePage: rs,
    pickmeApi,
  }) => {
    const { free: routes } = await routesBySchedule(rs, pickmeApi);
    test.skip(routes.length === 0, "Every Pick Me route has a schedule: the card has no route to offer");
    await rs.pickRoute(routes[0].route_id);
    const dateField = rs.card.locator("#days_row_1 .schedule_date");
    const dateError = rs.fieldErrors;
    // The field is readonly and only the calendar writes it; these two checks are the page's safety net
    // for a hand-edited value (settingmap.js). Set it the way a script or an old saved value would.
    // The page re-checks the card on every field, but typing in From/To re-checks with errors hidden
    // (settingmap.js keyup handler); leaving the frequency field re-checks with errors shown
    // (route-schedule.js rsFreqRevalidate). So: set the date, then re-enter the frequency and leave it.
    const handEdit = async (value: string) => {
      await dateField.evaluate((el, v) => {
        const $ = (window as unknown as { jQuery: (e: Element) => { val(v: string): { trigger(n: string): void } } }).jQuery;
        $(el).val(v).trigger("change");
      }, value);
      await rs.setFrequency("30");
    };
    const tomorrow = new Date(Date.now() + 36 * 3600 * 1000);
    const iso = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;
    await rs.pickRowDays(1, { specificDate: iso });
    await rs.typeTime(rs.fromInput, "09:00 AM");
    await rs.typeTime(rs.toInput, "11:00 AM");
    await rs.setFrequency("30");
    await test.step("a future date from the calendar is accepted", async () => {
      await expect(rs.fieldErrors).toHaveCount(0);
      await expect(rs.saveButton).toBeEnabled();
    });
    await test.step('past date → "Date cannot be in the past"', async () => {
      await handEdit("01/02/2020");
      await expect(dateError).toHaveText("Date cannot be in the past");
      await expect(rs.saveButton).toBeDisabled();
    });
    await test.step('02/30 → "Not a real date"', async () => {
      await handEdit(`02/30/${tomorrow.getFullYear() + 1}`);
      await expect(dateError).toHaveText("Not a real date");
      await expect(rs.saveButton).toBeDisabled();
    });
    await test.step('Date Range with only a start → "Select an end date"', async () => {
      const box = rs.card.locator("#days_row_1");
      await box.locator(".custom-select__trigger").first().click({ timeout: TIMEOUTS.NAVIGATION });
      await box.locator('label[for="date_range1"]').dispatchEvent("click");
      await rs.page.keyboard.press("Escape");
      await dateField.click();
      const calendar = rs.page.locator("#ui-datepicker-div");
      await expect(calendar).toBeVisible();
      await calendar.locator('td[data-handler="selectDay"] a').last().click();
      await rs.page.keyboard.press("Escape");
      await rs.setFrequency("30");
      await expect(dateError).toHaveText("Select an end date");
      await expect(rs.saveButton).toBeDisabled();
    });
  });

  test("PM-SCH-016: two windows on the same days that share a departure clash; moving one by a minute clears it @regression @negative", async ({
    frRouteSchedulePage: rs,
    pickmeApi,
  }) => {
    const { free: routes } = await routesBySchedule(rs, pickmeApi);
    test.skip(routes.length === 0, "Every Pick Me route has a schedule: the card has no route to offer");
    await rs.pickRoute(routes[0].route_id);
    await rs.pickEveryday();
    await rs.fillSlot(1, 1, { from: "09:00 AM", to: "11:00 AM", interval: 15 });
    await expect(rs.fieldErrors).toHaveCount(0);
    const second = rs.card.locator("#time_row_1_2");
    await test.step('09:00-11:00 every 15 and 10:00-12:00 every 30 → "10:00 AM clashes with another departure."', async () => {
      await rs.addSlot(1, { from: "10:00 AM", to: "12:00 PM", interval: 30 });
      await expect(rs.fieldErrors.first()).toHaveText("10:00 AM clashes with another departure.");
      await expect(rs.saveButton).toBeDisabled();
    });
    await test.step("10:01 AM instead: no shared departure, the error clears", async () => {
      await rs.typeTime(second.locator(".routeSchedule_from"), "10:01 AM");
      // The page clears a slot's frequency when its From changes (observed 2026-12-05).
      await second.locator(".rs-freq__input").fill("30");
      await second.locator(".rs-freq__input").press("Tab");
      await expect(rs.fieldErrors).toHaveCount(0);
      await expect(rs.saveButton).toBeEnabled();
    });
  });

  test("PM-SCH-017: No Service next to a real time in a row, or a real-time row on a day another row marks No Service, is refused @regression @negative", async ({
    frRouteSchedulePage: rs,
    pickmeApi,
  }) => {
    const { free: routes } = await routesBySchedule(rs, pickmeApi);
    test.skip(routes.length === 0, "Every Pick Me route has a schedule: the card has no route to offer");
    await rs.pickRoute(routes[0].route_id);
    await rs.pickEveryday();
    await rs.fillSlot(1, 1, { from: "09:00 AM", to: "11:00 AM", interval: 30 });
    await test.step('a real time, then No Service in the same row → "Remove the other time first"', async () => {
      const add = rs.card.locator("#time_row_1_1 .add__timeBtn");
      await add.click();
      await expect(rs.card.locator("#time_row_1_2")).toBeVisible();
      await rs.fillSlot(1, 2, { noService: true });
      await expect(rs.fieldErrors).toContainText(["Remove the other time first"]);
      await expect(rs.saveButton).toBeDisabled();
    });
    await test.step("removing the extra No Service slot clears it; a row with only No Service is valid", async () => {
      // Only added slots have a trash icon; the first slot is changed instead.
      await rs.card.locator("#time_row_1_2 .delete__btn").click();
      await expect(rs.card.locator("#days_row_1 .time-rows-box")).toHaveCount(1);
      await expect(rs.fieldErrors).toHaveCount(0);
      await rs.fillSlot(1, 1, { noService: true });
      await expect(rs.fieldErrors).toHaveCount(0);
    });
    await test.step('a second weekly row with real times on a No Service day (Monday) → "No Service already set for these days"', async () => {
      // As built (settingmap.js): the check is a real-time row against an all-No-Service row of the same
      // kind (weekly / date-bound) sharing a day. Two No Service rows for the same days are not refused.
      await rs.addRowButton.click();
      await expect(rs.card.locator("#days_row_2")).toBeVisible();
      await rs.pickRowDays(2, [1]);
      await rs.fillSlot(2, 1, { from: "09:00 AM", to: "11:00 AM", interval: 30 });
      await expect(rs.fieldErrors).toContainText(["No Service already set for these days"]);
      await expect(rs.saveButton).toBeDisabled();
    });
  });

  test("PM-SCH-018: an overnight window (10:00 PM → 02:00 AM) is accepted as running past midnight, not refused (as built; confirm intent) @regression @edge", async ({
    frRouteSchedulePage: rs,
    pickmeApi,
  }) => {
    const { free: routes } = await routesBySchedule(rs, pickmeApi);
    test.skip(routes.length === 0, "Every Pick Me route has a schedule: the card has no route to offer");
    await rs.pickRoute(routes[0].route_id);
    await rs.pickEveryday();
    await rs.typeTime(rs.fromInput, "10:00 PM");
    await rs.typeTime(rs.toInput, "02:00 AM");
    await rs.setFrequency("60");
    await expect(rs.fieldErrors).toHaveCount(0);
    await expect(rs.saveButton).toBeEnabled();
  });
});

// Plan SCH-004. The Routes page's per-route menu links to Route Schedule. The
// Route Schedule view can land on a route the user came from (it reads
// $contextRouteId: "add-schedule" preselects the route, "trip-times" opens its
// grid), but no controller sets $contextRouteId and the link carries no route
// (TMSLive staging-ecs, 2026-12-05: views/routes/route.php links to
// setting?#routeSchedule; contextRouteId appears only in
// settings_routeschedule.php). So the link opens the plain list. Asserted as
// built; the preselect the plan expected is a finding to confirm.
test.describe("Route Schedule: entry from the Routes page @fr-pickme @manager", () => {
  test.use({ pickmeRequired: false });
  test.describe.configure({ timeout: 180_000 });

  test("PM-SCH-004: each route's menu links to Route Schedule (\"View\" with a schedule, \"Set\" without); the link opens the plain list, no route preselected (as built) @regression @prod", async ({
    page,
    frRouteSchedulePage: rs,
    pickmeApi,
    appWrites,
  }, testInfo) => {
    await page.goto(`${baseUrl}/route`, { waitUntil: "domcontentloaded", timeout: TIMEOUTS.NAVIGATION });
    test.skip(/\/login\b/.test(page.url()), "Not signed in");
    await expect(page.locator(".routeitems").first()).toBeAttached({ timeout: TIMEOUTS.NAVIGATION });
    const menuLinks = await page.evaluate(() =>
      Array.from(document.querySelectorAll("[id^=route__popover]")).map((el) => ({
        routeId: Number(el.id.replace("route__popover", "")),
        links: Array.from(el.querySelectorAll("a"))
          .map((a) => ({ text: (a.querySelector(".txt")?.textContent || "").trim(), href: a.getAttribute("href") || "", target: a.getAttribute("target") }))
          .filter((l) => /Route Schedule$/.test(l.text)),
      })),
    );
    const routes = (await pickmeApi.createOptions()).data?.routes ?? [];
    test.skip(routes.length === 0, "No Pick Me route");

    await rs.goto(baseUrl);
    const scheduled = (await rs.readSchedules()).map((s) => s.routeId);
    let href = "";
    await test.step("the menu item says View with a schedule and Set without, and opens Route Schedule in a new tab", async () => {
      for (const route of routes) {
        const menu = menuLinks.find((m) => m.routeId === route.route_id);
        expect(menu, `${route.route_name} has a menu on the Routes page`).toBeDefined();
        expect(menu!.links, route.route_name).toHaveLength(1);
        const [link] = menu!.links;
        expect(link.text, route.route_name).toBe(scheduled.includes(route.route_id) ? "View Route Schedule" : "Set Route Schedule");
        expect(link.href).toMatch(/\/setting\?#routeSchedule$/);
        expect(link.target).toBe("_blank");
        href = link.href;
      }
    });

    await test.step("following the link: the Route Schedule list, no card open, no route context", async () => {
      appWrites.reset();
      await page.goto(href, { waitUntil: "domcontentloaded", timeout: TIMEOUTS.NAVIGATION });
      await expect(rs.pane).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
      await expect(rs.pane).not.toHaveAttribute("data-context-action", /.+/);
      await expect(rs.pane).not.toHaveAttribute("data-context-route", /.+/);
      await expect(rs.card).toBeHidden();
      appWrites.expectNone();
      testInfo.annotations.push({
        type: "finding",
        description: "The Routes page link carries no route and nothing sets contextRouteId, so Route Schedule never preselects the route (confirm intent).",
      });
    });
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
    // Let only the pre-flight through, inside blockedWrites' own handler: a second page.route
    // relied on handler order and was aborted in one run (2026-12-05).
    blockedWrites.allow(/\/fr-schedule\/validate\b/);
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

    // Fails at once, naming the reason, if the pre-flight is aborted instead of answered.
    const isValidate = (r: { url(): string }) => /\/fr-schedule\/validate\b/.test(r.url());
    const validated = Promise.race([
      page.waitForResponse(isValidate, { timeout: TIMEOUTS.NAVIGATION }),
      page.waitForEvent("requestfailed", { predicate: isValidate, timeout: TIMEOUTS.NAVIGATION }).then((request) => {
        throw new Error(`fr-schedule/validate failed instead of being answered: ${request.failure()?.errorText}`);
      }),
    ]);
    await frRouteSchedulePage.saveButton.click();
    const answer = await (await validated).json();
    const refusal = /^Row 1, time 1: every 30 minutes is longer than this window \(20 min\), so only one departure would ever happen\./;
    await test.step("the server refuses the row", async () => {
      expect(answer.status).toBe(false);
      expect(answer.meta.errors).toHaveLength(1);
      expect(answer.meta.errors[0]).toMatch(refusal);
    });
    await test.step("the page shows it once on the row (without the Row/time label) and highlights From / To", async () => {
      const shown = "Every 30 minutes is longer than this window (20 min), so only one departure would ever happen. Shorten the interval, widen the window, or clear the interval for a single departure.";
      // Once per row since staging's 2026-12-11 update (it was shown under both From and To before).
      await expect(frRouteSchedulePage.fieldErrors).toHaveText([shown]);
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
    await expect(frDashboardPage.createStopPicker).toBeDisabled();

    for (const route of routes) {
      await test.step(`${route.route_name}`, async () => {
        const checked = frDashboardPage.page.waitForResponse((r) => r.url().includes("/web/dashboard/pickmeAvailability"), {
          timeout: TIMEOUTS.NAVIGATION,
        });
        await pickFromList(frDashboardPage.createRoutePicker, frDashboardPage.createRouteSelect, String(route.route_id));
        const uiAnswer = await (await checked).json();
        // The stop list is the route's on-demand stops, nothing else.
        await expect(frDashboardPage.createStopPicker).toBeEnabled();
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
