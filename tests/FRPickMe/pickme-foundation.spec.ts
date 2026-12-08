import { test, expect } from "./fixtures/pickme-fixtures";
import { envName, getBaseUrl, hasPickmeCredentials, PICKME_SETTING_VALUES } from "./fixtures/pickme-test-data";
import { ensurePickmeAuth } from "./fixtures/pickme-auth";
import { PickmeApi } from "../../pages/FRPickMe";
import { TIMEOUTS } from "../../constants";

/**
 * Pick Me P0: foundation smoke tests, read-only (@prod-safe).
 * Plan: docs/pickme-test-plan.md (P0). IDs follow its section 2; numbers past
 * the plan's last ID in an area (PM-SET-010+, PM-API-008+) are P0 additions.
 *
 * Every test here sends no write: page tests prove it with `appWrites`, and
 * the endpoint tests only use GET.
 */
const baseUrl = getBaseUrl();

/** Lifecycle states the classifier can give a request (Pickme_Lifecycle.php). */
const PICKME_STATES = ["pending", "waiting", "on_trip", "completed", "not_served", "no_response", "declined", "cancelled", "expired"];

test.describe("Pick Me: FR Operation Settings @fr-pickme @manager", () => {
  test.use({ pickmeRequired: false });

  test.beforeEach(async ({ frSettingsPage }) => {
    await frSettingsPage.goto(baseUrl);
  });

  test("PM-SET-001: Manager sees Pick Me Requests and Request availability with valid values; Driver Assignment is gone @smoke @prod", async ({
    frSettingsPage,
    pickmeApi,
    appWrites,
  }) => {
    appWrites.reset();
    await test.step("the Pick Me section and its request options are shown", async () => {
      await expect(frSettingsPage.pickmePanel).toBeVisible();
      await expect(frSettingsPage.pickmePanel).toContainText("Let riders request a pickup at an on-demand stop");
      await expect(frSettingsPage.anyTimeRadio).toBeAttached();
      await expect(frSettingsPage.perScheduleRadio).toBeAttached();
    });

    // Removed by design in TMSLive f758d385 (2026-12-07): drivers accept in the Driver App, operators assign,
    // no setting. Asserted on staging only until the change reaches the other environments.
    if (envName() === "staging") {
      await test.step("the Driver Assignment section is gone (removed by design, 2026-12-07)", async () => {
        await expect(frSettingsPage.assignmentPanel).toHaveCount(0);
        await expect(frSettingsPage.frPane.locator('input[name="frPickmeAssignment"]')).toHaveCount(0);
      });
    }

    const state = await frSettingsPage.readState();
    await test.step("exactly one availability is selected, from the allowed set", async () => {
      expect(PICKME_SETTING_VALUES.availability).toContain(state.availability);
      await expect(frSettingsPage.frPane.locator('input[name="frPickmeAvailability"]:checked')).toHaveCount(1);
    });

    await test.step("the switch label and the request options follow the switch", async () => {
      await expect(frSettingsPage.pickmeSwitchText).toHaveText(state.pickmeEnabled ? "Enabled" : "Disabled");
      if (state.pickmeEnabled) {
        await expect(frSettingsPage.pickmeBody).toBeVisible();
      } else {
        await expect(frSettingsPage.pickmeBody).toBeHidden();
      }
    });

    await test.step("the no-schedule warning names exactly the Pick Me routes without a Route Schedule", async () => {
      // Pick Me routes = FR routes with an on-demand stop (the same set the create form offers);
      // scheduled = the Settings page's own live schedules. Both read now, nothing hardcoded.
      const options = await pickmeApi.createOptions();
      const scheduled = await frSettingsPage.readScheduledRouteIds();
      const unscheduled = (options.data?.routes ?? []).filter((route) => !scheduled.includes(route.route_id));
      if (unscheduled.length === 0) {
        await expect(frSettingsPage.noScheduleTag).toHaveCount(0);
        await expect(frSettingsPage.noScheduleWarning).toHaveCount(0);
        return;
      }
      const phrase = unscheduled.length === 1 ? "1 route has no schedule" : `${unscheduled.length} routes have no schedule`;
      await expect(frSettingsPage.noScheduleTag).toHaveText(phrase);
      await expect(frSettingsPage.noScheduleWarning).toContainText(`${phrase}.`);
      for (const route of unscheduled) {
        await expect(frSettingsPage.noScheduleWarning).toContainText(route.route_name);
      }
      // Shown only with "As per Route Schedule"; with "Any time" it is in the page but hidden.
      if (state.availability === "schedule") {
        await expect(frSettingsPage.noScheduleWarning).toBeVisible();
      } else {
        await expect(frSettingsPage.noScheduleWarning).toBeHidden();
      }
    });

    await expect(frSettingsPage.saveState).toHaveText("All changes saved");
    appWrites.expectNone();
  });

  test("PM-SET-004: Manager can't change Mode of Operation; Fixed Route stays selected @regression @negative @prod", async ({
    frSettingsPage,
    appWrites,
  }) => {
    await test.step("Fixed Route is the current mode; On-Demand is locked with a support link", async () => {
      await expect(frSettingsPage.fixedRouteRadio).toBeChecked();
      await expect(frSettingsPage.fixedRouteCard).toContainText("Current");
      await expect(frSettingsPage.onDemandRadio).toBeDisabled();
      await expect(frSettingsPage.onDemandRadio).not.toBeChecked();
      await expect(frSettingsPage.modeBadge).toHaveText("Admin controlled");
      await expect(frSettingsPage.contactSupportLink).toHaveAttribute("href", /^mailto:/);
    });

    await test.step("clicking On-Demand changes nothing and saves nothing", async () => {
      appWrites.reset();
      // force: Playwright won't click a disabled control's label; a user can,
      // and the browser must ignore it. That is what this step checks.
      await frSettingsPage.onDemandCard.locator(".help-block").click({ force: true });
      await expect(frSettingsPage.fixedRouteRadio).toBeChecked();
      await expect(frSettingsPage.onDemandRadio).not.toBeChecked();
      await expect(frSettingsPage.saveState).toHaveText("All changes saved");
      appWrites.expectNone();
    });
  });

  test("PM-SET-010: 'Pick Me stops' summary matches its count, wording and stop chips @regression @prod", async ({ frSettingsPage, appWrites }) => {
    appWrites.reset();
    const summary = await frSettingsPage.readStopsSummary();
    expect(summary, "pill reads 'N stop(s) · M route(s)'").not.toBeNull();
    const { stops, routes, text } = summary!;

    await test.step("singular / plural wording", async () => {
      expect(text).toContain(stops === 1 ? "1 stop ·" : `${stops} stops ·`);
      expect(text).toMatch(routes === 1 ? /· 1 route$/ : new RegExp(`· ${routes} routes$`));
    });

    await test.step("help text and chips agree with the count", async () => {
      if (stops === 0) {
        expect(routes).toBe(0);
        await expect(frSettingsPage.pickmeStopsHelp).toHaveText(/No on-demand stops yet/);
        await expect(frSettingsPage.pickmeStopChips).toHaveCount(0);
      } else {
        expect(routes).toBeGreaterThan(0);
        await expect(frSettingsPage.pickmeStopsHelp).toHaveText(/Every on-demand stop on a route/);
        // Up to 5 names, then "+N more" (6 chips at most); chips are unique names, so never more than the stop count.
        const chips = await frSettingsPage.pickmeStopChips.count();
        expect(chips).toBeGreaterThan(0);
        expect(chips).toBeLessThanOrEqual(Math.min(6, stops));
      }
    });

    await test.step("'Manage on routes' leads to the Routes page", async () => {
      await expect(frSettingsPage.manageOnRoutesLink).toHaveAttribute("href", /\/route$/);
    });
    appWrites.expectNone();
  });

  test("PM-SET-011: Settings show the same values after visiting another page @regression @prod", async ({
    frSettingsPage,
    frDashboardPage,
    appWrites,
  }) => {
    // Three heavy loads (Settings, dashboard, Settings); staging needs ~30-45s each.
    test.setTimeout(240_000);
    appWrites.reset();
    const before = await frSettingsPage.readState();
    // Another page first: a same-URL reload can restore form state from the browser (CONVENTIONS.md).
    await frDashboardPage.goto(baseUrl);
    await frSettingsPage.goto(baseUrl);
    expect(await frSettingsPage.readState()).toEqual(before);
    appWrites.expectNone();
  });
});

test.describe("Pick Me: dashboard surfaces @fr-pickme @manager", () => {
  test.use({ pickmeRequired: false });

  test("PM-RBAC-001: Manager has Stops, Routes and Manage; the dashboard carries the Pick Me flags @smoke @prod", async ({
    frDashboardPage,
    appWrites,
  }) => {
    appWrites.reset();
    await frDashboardPage.goto(baseUrl);
    await expect(frDashboardPage.manageLink).toBeVisible();
    await expect(frDashboardPage.stopsLink).toBeVisible();
    await expect(frDashboardPage.routesLink).toBeVisible();
    const config = await frDashboardPage.readPickmeConfig();
    expect(config.legacy, "the Pick Me test org must not be a legacy org").toBe(false);
    appWrites.expectNone();
  });

  test("PM-BELL-005: bell, Pick Me scripts and Create button are present exactly when Pick Me is on @regression @prod", async ({
    frDashboardPage,
    frPickmeOrg,
    appWrites,
  }) => {
    appWrites.reset();
    await frDashboardPage.goto(baseUrl);
    const { pickmeOn } = await frDashboardPage.readPickmeConfig();
    expect(pickmeOn, "same state as the worker's guard read").toBe(frPickmeOrg.pickmeOn);
    if (pickmeOn) {
      await expect(frDashboardPage.bellButton).toBeVisible();
      await expect(frDashboardPage.pickmeScripts).toHaveCount(3);
      // pickme-create.js adds it next to the bell once it has loaded the routes
      // (pickmeCreateOptions: 10-15 s on staging), hence the navigation timeout.
      await expect(frDashboardPage.createPickmeButton).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
    } else {
      // Negative case (plan BELL-005): no bell, no Pick Me modules, nothing to create from.
      await expect(frDashboardPage.bellButton).toHaveCount(0);
      await expect(frDashboardPage.pickmeScripts).toHaveCount(0);
      await expect(frDashboardPage.createPickmeButton).toHaveCount(0);
    }
    appWrites.expectNone();
  });
});

test.describe("Pick Me: request list @fr-pickme @manager", () => {
  // Needs the Pick Me UI: skipped by the guard while Pick Me is off for the org.
  test("PM-BELL-012: the bell opens the request list with Active and History tabs @smoke @prod", async ({ frDashboardPage, appWrites }) => {
    await frDashboardPage.goto(baseUrl);
    appWrites.reset();
    await frDashboardPage.openRequests();
    await expect(frDashboardPage.activeTab).toContainText("Active");
    await expect(frDashboardPage.historyTab).toContainText("History");
    appWrites.expectNone();
  });
});

test.describe("Pick Me: Operator role @fr-pickme @operator", () => {
  test.use({ pickmeRole: "operator", pickmeRequired: false });

  test.beforeEach(() => {
    test.skip(!hasPickmeCredentials("operator"), "Pick Me Operator credentials are not set for this environment");
  });

  test("PM-RBAC-002: Operator gets the FR dashboard without Settings; /setting sends them back to the dashboard @regression @negative @prod", async ({
    page,
    frDashboardPage,
    appWrites,
  }) => {
    appWrites.reset();
    await test.step("the dashboard loads with the Pick Me flags and no Manage link", async () => {
      await frDashboardPage.goto(baseUrl);
      await frDashboardPage.readPickmeConfig();
      await expect(frDashboardPage.manageLink).toHaveCount(0);
    });
    await test.step("opening /setting directly lands on /dashboard", async () => {
      await page.goto(`${baseUrl}/setting`, { waitUntil: "commit" });
      await expect(page).toHaveURL(/\/dashboard/, { timeout: 45_000 });
      await expect(page.locator("#frOperationSettings")).toHaveCount(0);
    });
    appWrites.expectNone();
  });

  test("PM-API-008: Operator reads the same Pick Me requests and create options as the Manager @regression @prod", async ({ pickmeApi, browser }) => {
    const operator = await pickmeApi.requests();
    expect(operator.status).toBe(true);

    const managerContext = await browser.newContext({ storageState: await ensurePickmeAuth(browser, "manager"), ignoreHTTPSErrors: true });
    try {
      const manager = new PickmeApi(managerContext.request, baseUrl);
      const ids = (rows: Record<string, unknown>[]) => rows.map((row) => String(row["id"])).sort();
      const managerRequests = await manager.requests();
      expect(ids(operator.data.today)).toEqual(ids(managerRequests.data.today));
      const [opOptions, mgrOptions] = await Promise.all([pickmeApi.createOptions(), manager.createOptions()]);
      expect(opOptions.status).toBe(true);
      expect(opOptions.data?.routes.map((r) => r.route_id)).toEqual(mgrOptions.data?.routes.map((r) => r.route_id));
    } finally {
      await managerContext.close();
    }
  });
});

test.describe("Pick Me: read endpoints @fr-pickme @manager", () => {
  test.use({ pickmeRequired: false });

  test("PM-API-001: pickmeRequests returns Active / History from the session's org @smoke @prod", async ({ pickmeApi }) => {
    const body = await pickmeApi.requests();
    await test.step("shape", async () => {
      expect(body.status).toBe(true);
      expect(typeof body.timezone).toBe("string");
      expect(() => new Intl.DateTimeFormat("en-US", { timeZone: body.timezone })).not.toThrow();
      expect(typeof body.server_time).toBe("number");
      expect(body.next_change_at === null || typeof body.next_change_at === "number").toBe(true);
      expect(Array.isArray(body.data.today)).toBe(true);
      expect(Array.isArray(body.data.history)).toBe(true);
      expect(body.data.history.length).toBeLessThanOrEqual(100);
    });
    await test.step("every row has a known lifecycle state", async () => {
      for (const row of [...body.data.today, ...body.data.history]) {
        expect(PICKME_STATES).toContain(row["state"]);
      }
    });
    await test.step("an org_key in the query string is ignored (the org comes from the session)", async () => {
      const withParam = await pickmeApi.requests("?org_key=qa-pm-not-an-org");
      expect(withParam.status).toBe(true);
      const ids = (rows: Record<string, unknown>[]) => rows.map((row) => String(row["id"])).sort();
      expect(ids(withParam.data.today)).toEqual(ids(body.data.today));
      expect(ids(withParam.data.history)).toEqual(ids(body.data.history));
    });
  });

  test("PM-API-003: pickmeShuttle returns an empty state for an unknown shuttle and refuses a missing vin @regression @negative @prod", async ({
    pickmeApi,
  }) => {
    const unknown = await pickmeApi.shuttle("QA-PM-NO-SUCH-VIN");
    expect(unknown.status).toBe(true);
    expect(unknown.data).toEqual({ operation: null, stops: [], pickme: [] });

    const missing = await pickmeApi.shuttle();
    expect(missing.status).toBe(false);
    expect(missing.message).toBe("Invalid request");
    expect(missing.data).toEqual({ operation: null, stops: [], pickme: [] });
  });

  test("PM-API-005: pickmeCreateOptions lists FR routes with on-demand stops only @regression @prod", async ({ pickmeApi }) => {
    const body = await pickmeApi.createOptions();
    expect(body.status).toBe(true);
    expect(Array.isArray(body.data?.routes)).toBe(true);
    for (const route of body.data!.routes) {
      expect(typeof route.route_id).toBe("number");
      expect(typeof route.route_name).toBe("string");
      // The query joins route_stops on rs_type = 2, so a route is only listed with at least one on-demand stop.
      expect(route.stops.length).toBeGreaterThan(0);
      for (const stop of route.stops) {
        expect(typeof stop.stop_id).toBe("number");
        expect(Number.isFinite(stop.latitude) && Number.isFinite(stop.longitude)).toBe(true);
      }
    }
  });

  test("PM-API-009: Pick Me endpoints refuse non-AJAX calls and invalid input @regression @negative @prod", async ({ pickmeApi }) => {
    await test.step("a plain (non-AJAX) GET gets no data", async () => {
      const response = await pickmeApi.raw("web/dashboard/pickmeRequests", { ajax: false });
      expect(await response.text()).toBe("No direct script access allowed");
    });
    await test.step("availability for route_id 0 is refused before any rider API call", async () => {
      const body = await pickmeApi.availability(0);
      expect(body).toMatchObject({ status: false, code: "INVALID", message: "Could not check this route." });
    });
  });
});

test.describe("Pick Me: signed out @fr-pickme", () => {
  test.use({ pickmeRole: "none", pickmeRequired: false });

  test("PM-RBAC-003: signed out, Settings and the dashboard go to login and every Pick Me endpoint redirects @regression @negative @prod", async ({
    page,
    pickmeApi,
  }) => {
    for (const path of ["/setting#platformSetting", "/dashboard"]) {
      await test.step(`${path} → /login`, async () => {
        await page.goto(`${baseUrl}${path}`, { waitUntil: "commit" });
        await expect(page).toHaveURL(/\/login/, { timeout: 45_000 });
      });
    }
    for (const endpoint of [
      "web/dashboard/pickmeRequests",
      "web/dashboard/pickmeCreateOptions",
      "web/dashboard/pickmeShuttle?vin=QA-PM-NO-SUCH-VIN",
      "web/dashboard/pickmeAvailability?route_id=1",
    ]) {
      await test.step(`${endpoint} → redirect to /login, no data`, async () => {
        const response = await pickmeApi.raw(endpoint, { followRedirects: false });
        expect(response.status()).toBeGreaterThanOrEqual(300);
        expect(response.status()).toBeLessThan(400);
        expect(response.headers()["location"]).toMatch(/\/login$/);
        expect(await response.text()).not.toContain('"data"');
      });
    }
  });
});
