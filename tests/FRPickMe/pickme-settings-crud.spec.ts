import { test, expect } from "./fixtures/pickme-fixtures";
import { envName, getBaseUrl, PICKME_ORG, PICKME_RIDER_HOSTS, PICKME_TEMP_SCHEDULE_ROUTE } from "./fixtures/pickme-test-data";
import { FrOperationState, noPhonePlaceholder, PickmeRiderApi } from "../../pages/FRPickMe";

/**
 * FR Operation Settings that CHANGE data (plan 2.1 SET-002 / 003 / 005, and the
 * effect of "Pick Me Requests" off: SCH-048, RID-006, E2E-005, BELL-005).
 *
 * - Staging only, @crud (never @prod), serial, one worker.
 * - Each control saves on change (POST web/Ajax/updateGlobalSettings); no
 *   texts, mail or push on that path (Ajax::updateGlobalSettings only writes
 *   org_data). The effect checks read availability only; the one rider create
 *   they try must be refused, and anything it did create is cancelled.
 * - beforeEach records the three values; afterEach puts every one back and
 *   proves it after a fresh load ("restored" annotation).
 * - While a test runs, Pick Me on this org can be off or "As per Route
 *   Schedule" for up to a minute: don't run the rider-app Pick Me suite at the
 *   same time.
 */

const baseUrl = getBaseUrl();
const OFF_MESSAGE = "Pick Me requests are not available right now";

let baseline: FrOperationState | undefined;

test.describe("Pick Me: Operation Settings changes (writes, staging only) @fr-pickme @manager @crud", () => {
  test.use({ pickmeRequired: false });
  test.describe.configure({ mode: "serial", retries: 0, timeout: 6 * 60 * 1000 });
  test.skip(envName() !== "staging", "Changes Pick Me settings: staging only");

  test.beforeEach(async ({ frSettingsPage }, testInfo) => {
    baseline = undefined;
    await frSettingsPage.goto(baseUrl);
    const state = await frSettingsPage.readState();
    test.skip(!state.isFixedRoute, "The org is not in Fixed Route mode");
    baseline = state;
    testInfo.annotations.push({ type: "baseline", description: JSON.stringify(state) });
  });

  test.afterEach(async ({ frSettingsPage, pickmeApi }, testInfo) => {
    const before = baseline;
    baseline = undefined;
    if (!before) return;
    const errors: string[] = [];
    const restore = async (what: string, fn: () => Promise<void>) => {
      try {
        await fn();
      } catch (error) {
        errors.push(`${what}: ${(error as Error).message.split("\n")[0]}`);
      }
    };
    await restore("reload", () => frSettingsPage.goto(baseUrl));
    // Pick Me first: the availability radios are hidden while it is off.
    await restore("Pick Me Requests", () => frSettingsPage.setPickmeEnabled(before.pickmeEnabled));
    await restore("Request availability", () => frSettingsPage.setAvailability(before.availability as "any" | "schedule"));
    await restore("Driver Assignment", () => frSettingsPage.setAssignment(before.assignment as "driver" | "operator"));

    await test.step("proof: the values before the test are back (fresh load)", async () => {
      await frSettingsPage.goto(baseUrl);
      const now = await frSettingsPage.readState();
      expect.soft(now, "Operation Settings restored").toEqual(before);
      if (now.pickmeEnabled) {
        const answer = await pickmeApi.availability(PICKME_TEMP_SCHEDULE_ROUTE.routeId);
        expect.soft(answer.data?.message, "unscheduled route takes requests again").not.toBe(OFF_MESSAGE);
      }
      testInfo.annotations.push({ type: "restored", description: JSON.stringify(now) });
    });
    if (errors.length) throw new Error(`Restore failed: ${errors.join("; ")}`);
  });

  test("PM-SET-002 / 003: Request availability and Driver Assignment save, survive a reload and can be set back; \"As per Route Schedule\" shows the no-schedule warning @regression", async ({
    frSettingsPage,
    pickmeApi,
  }) => {
    const before = baseline!;
    test.skip(!before.pickmeEnabled, "Pick Me Requests is off: the availability radios are hidden");
    const otherAvailability = before.availability === "schedule" ? "any" : "schedule";
    const otherAssignment = before.assignment === "operator" ? "driver" : "operator";

    const options = await pickmeApi.createOptions();
    const scheduled = await frSettingsPage.readScheduledRouteIds();
    const unscheduled = (options.data?.routes ?? []).filter((r) => !scheduled.includes(r.route_id));

    const expectWarning = async (availability: string) => {
      if (unscheduled.length === 0) {
        await expect(frSettingsPage.noScheduleWarning).toHaveCount(0);
        return;
      }
      if (availability === "schedule") {
        await expect(frSettingsPage.noScheduleWarning).toBeVisible();
        for (const route of unscheduled) await expect(frSettingsPage.noScheduleWarning).toContainText(route.route_name);
        for (const id of scheduled) {
          const name = options.data?.routes.find((r) => r.route_id === id)?.route_name;
          if (name) await expect(frSettingsPage.noScheduleWarning).not.toContainText(name);
        }
      } else {
        await expect(frSettingsPage.noScheduleWarning).toBeHidden();
      }
    };

    await test.step(`Request availability → "${otherAvailability}": saved at once, warning follows (SET-003)`, async () => {
      await frSettingsPage.setAvailability(otherAvailability);
      await expectWarning(otherAvailability);
    });
    await test.step(`Driver Assignment → "${otherAssignment}": saved at once`, async () => {
      await frSettingsPage.setAssignment(otherAssignment);
    });
    await test.step("both survive a reload", async () => {
      await frSettingsPage.goto(baseUrl);
      const state = await frSettingsPage.readState();
      expect(state.availability).toBe(otherAvailability);
      expect(state.assignment).toBe(otherAssignment);
      await expectWarning(otherAvailability);
    });
    await test.step("set back to the values before, and they survive a reload too", async () => {
      await frSettingsPage.setAvailability(before.availability as "any" | "schedule");
      await frSettingsPage.setAssignment(before.assignment as "driver" | "operator");
      await expectWarning(before.availability);
      await frSettingsPage.goto(baseUrl);
      const state = await frSettingsPage.readState();
      expect(state.availability).toBe(before.availability);
      expect(state.assignment).toBe(before.assignment);
    });
  });

  test("PM-SET-005 / SCH-048 / RID-006 / E2E-005 / BELL-005: Pick Me off hides the request options, closes every route for riders and refuses a rider's request; on again reopens @regression @negative", async ({
    frSettingsPage,
    frDashboardPage,
    pickmeApi,
    playwright,
  }, testInfo) => {
    const before = baseline!;
    test.skip(!before.pickmeEnabled, "Pick Me Requests is already off");
    const routes = (await pickmeApi.createOptions()).data?.routes ?? [];
    test.skip(routes.length === 0, "No Pick Me route (FR route with an on-demand stop)");

    await test.step("switch off: the request options hide, Driver Assignment stays (as built)", async () => {
      await frSettingsPage.setPickmeEnabled(false);
      await expect(frSettingsPage.pickmeBody).toBeHidden();
      await expect(frSettingsPage.anyTimeRadio).toBeHidden();
      await expect(frSettingsPage.assignmentPanel).toBeVisible();
    });
    await test.step("it survives a reload", async () => {
      await frSettingsPage.goto(baseUrl);
      const state = await frSettingsPage.readState();
      expect(state.pickmeEnabled).toBe(false);
      await expect(frSettingsPage.pickmeSwitchText).toHaveText("Disabled");
      await expect(frSettingsPage.pickmeBody).toBeHidden();
    });

    await test.step("every Pick Me route is closed for riders with the off message, scheduled or not (SCH-048)", async () => {
      for (const route of routes) {
        const answer = await pickmeApi.availability(route.route_id);
        expect(answer.data, route.route_name).toMatchObject({ open: false, message: OFF_MESSAGE });
      }
    });

    await test.step("a rider's request is refused with the same message and nothing is saved (RID-006)", async () => {
      const request = await playwright.request.newContext();
      const rider = await PickmeRiderApi.guest(request, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-pickme-off-${Date.now().toString(36)}`);
      try {
        const route = routes.find((r) => r.route_id === PICKME_TEMP_SCHEDULE_ROUTE.routeId) ?? routes[0];
        const answer = await rider.create({
          route_id: route.route_id,
          stop_id: route.stops[0].stop_id,
          requested_capacity: 1,
          rider_name: "QA PM off check",
          rider_phone: noPhonePlaceholder(),
          note: "QA-PM automated check, Pick Me off",
        });
        expect(answer.message).toBe(OFF_MESSAGE);
        expect(answer.response.uid, "no request saved").toBeUndefined();
        expect(answer.response.reason).toBe("off");
      } finally {
        const leftovers = await rider.cancelEverythingCreated();
        if (leftovers.length) testInfo.annotations.push({ type: "cancelled", description: leftovers.join("; ") });
        await request.dispose();
      }
    });

    await test.step("dashboard: the Pick Me UI follows the server flag (BELL-005, org with Pick Me off)", async () => {
      await frDashboardPage.goto(baseUrl);
      const config = await frDashboardPage.readPickmeConfig();
      testInfo.annotations.push({ type: "dashboard", description: `pickme_create=${config.pickmeOn} with Pick Me off` });
      // pickme_on = pickup_request == 1 OR pickme_enabled === '1' (Dashboard::index): only the legacy flag can keep it on.
      if (!config.pickmeOn) {
        await expect(frDashboardPage.bellButton).toHaveCount(0);
        await expect(frDashboardPage.pickmeScripts).toHaveCount(0);
        await expect(frDashboardPage.createPickmeButton).toHaveCount(0);
      }
    });

    await test.step("switch on again: options and routes come back (E2E-005)", async () => {
      await frSettingsPage.goto(baseUrl);
      await frSettingsPage.setPickmeEnabled(true);
      await expect(frSettingsPage.pickmeBody).toBeVisible();
      for (const route of routes) {
        const answer = await pickmeApi.availability(route.route_id);
        expect(answer.data?.message, route.route_name).not.toBe(OFF_MESSAGE);
      }
    });
  });
});
