import { test, expect } from "./fixtures/pickme-fixtures";
import { TIMEOUTS } from "../../constants";
import { getBaseUrl } from "./fixtures/pickme-test-data";
import type { PickmeCreateRoute } from "../../pages/FRPickMe";

/**
 * Route Schedule (Settings > Route Schedule) and how a schedule drives Pick Me
 * availability. Plan: docs/pickme-test-plan.md section 2.14 (PM-SCH-*).
 *
 * Nothing here saves. Form tests run with `blockedWrites` (save, pre-flight,
 * delete, reorder and trip edits are aborted and counted) and `appWrites`
 * (no POST from the page at all), and never click Save or a delete
 * confirmation. Availability tests only read, and derive what to expect from
 * the schedules and the org-timezone time read at run time.
 */
const baseUrl = getBaseUrl();

/** "h:mm AM" in a "Pick Me opens at ..." message, as minutes after midnight. */
function minutesOfClock(text: string): number | null {
  const match = text.match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
  if (!match) return null;
  const hour = (Number(match[1]) % 12) + (match[3].toUpperCase() === "PM" ? 12 : 0);
  return hour * 60 + Number(match[2]);
}

/** Minutes after midnight of `epochSeconds` in `timeZone`. */
function minutesInZone(epochSeconds: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(
    new Date(epochSeconds * 1000),
  );
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return get("hour") * 60 + get("minute");
}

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
});

// Mode V (plan 2.14): the form is filled but never saved, and the save /
// delete endpoints are aborted in the browser. Not tagged @prod: one wrong
// click away from a real schedule is not "read-only".
test.describe("Route Schedule: form validation, never saved @fr-pickme @manager", () => {
  test.use({ pickmeRequired: false });

  // Settings takes 30-40 s to load on staging; SCH-011 then types 8 values.
  test.describe.configure({ timeout: 180_000 });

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

    const routes = (await pickmeApi.createOptions()).data?.routes ?? [];
    test.skip(routes.length === 0, "No Pick Me route in the org");
    await test.step("the route list offers the org's routes", async () => {
      for (const route of routes) {
        await expect(frRouteSchedulePage.routeOptions.and(frRouteSchedulePage.page.locator(`[data-value="${route.route_id}"]`))).toContainText(
          route.route_name,
        );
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
    const routes = (await pickmeApi.createOptions()).data?.routes ?? [];
    test.skip(routes.length === 0, "No Pick Me route in the org");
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
    const routes = (await pickmeApi.createOptions()).data?.routes ?? [];
    test.skip(routes.length === 0, "No Pick Me route in the org");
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
    const routes = (await pickmeApi.createOptions()).data?.routes ?? [];
    test.skip(routes.length === 0, "No Pick Me route in the org");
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

test.describe("Route Schedule → Pick Me availability @fr-pickme @manager", () => {
  test.use({ pickmeRequired: false });

  /**
   * One read of everything the availability rules depend on: the Pick Me
   * routes, which of them have a live schedule, the availability setting, and
   * each route's current answer from pickmeAvailability.
   */
  async function readAvailability(
    frSettingsPage: import("../../pages/FRPickMe").FrOperationSettingsPage,
    pickmeApi: import("../../pages/FRPickMe").PickmeApi,
  ) {
    await frSettingsPage.goto(baseUrl);
    const state = await frSettingsPage.readState();
    const scheduled = await frSettingsPage.readScheduledRouteIds();
    const routes: PickmeCreateRoute[] = (await pickmeApi.createOptions()).data?.routes ?? [];
    const requests = await pickmeApi.requests();
    const answers = [];
    for (const route of routes) {
      answers.push({ route, hasSchedule: scheduled.includes(route.route_id), answer: await pickmeApi.availability(route.route_id) });
    }
    return { state, answers, timezone: requests.timezone ?? "", serverTime: requests.server_time ?? Date.now() / 1000 };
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

  test("PM-SCH-021: a scheduled route's answer matches the rules for the setting and the org-timezone time @regression @prod", async ({
    frSettingsPage,
    pickmeApi,
  }) => {
    const { state, answers, timezone, serverTime } = await readAvailability(frSettingsPage, pickmeApi);
    const scheduled = answers.filter((a) => a.hasSchedule);
    test.skip(scheduled.length === 0, "No Pick Me route has a Route Schedule yet (nothing to check against)");
    const now = minutesInZone(serverTime, timezone);
    for (const { route, answer } of scheduled) {
      await test.step(`${route.route_name}`, async () => {
        expect(answer.status, JSON.stringify(answer)).toBe(true);
        const data = answer.data as { open: boolean; message: string; reason?: string | null };
        if (data.open) {
          expect(data.message).toBe("");
          return;
        }
        // Closed: one of the documented reasons, with its wording (RIDER-PICKME-SETTINGS.md).
        if (/opens at/i.test(data.message)) {
          // "Before the first trip" exists only with "As per Route Schedule", and the time is still ahead today.
          expect(state.availability).toBe("schedule");
          const opensAt = minutesOfClock(data.message);
          expect(opensAt, data.message).not.toBeNull();
          expect(opensAt!).toBeGreaterThan(now);
        } else {
          // After the day's last trip (L16) applies to both settings.
          expect(data.message).toMatch(/No more trips on this route today|not available right now/);
        }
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
