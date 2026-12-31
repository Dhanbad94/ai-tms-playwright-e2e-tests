import { test as base, expect, Request } from "@playwright/test";
import { FrDashboardPage, FrOperationSettingsPage, FrRouteSchedulePage, PickmeApi } from "../../../pages/FRPickMe";
import { ensurePickmeAuth } from "./pickme-auth";
import { envName, getBaseUrl, hasPickmeCredentials, PickmeRole } from "./pickme-test-data";

/**
 * Fixtures for Pick Me (Fixed Route mode) specs.
 *
 *   import { test, expect } from "./fixtures/pickme-fixtures";
 *
 * - `pickmeRole` (option, default "manager"): who the page is signed in as.
 *   "manager" / "operator" use the Pick Me org's own storage state
 *   (playwright/.auth/<env>-pickme-<role>.json, see pickme-auth.ts); "none"
 *   starts signed out. `test.use({ pickmeRole: "operator" })`.
 * - `pickmeRequired` (option, default true): the test needs the dashboard's
 *   Pick Me UI. Settings, roles and endpoint tests that make sense with Pick Me
 *   off set it to false.
 * - `frSettingsPage`, `frDashboardPage`, `pickmeApi`: page objects / API client.
 * - `frRouteSchedulePage`: Route Schedule with every save blocked (`blockedWrites`).
 * - `frScheduleEditor`: Route Schedule that CAN save and delete (staging-only
 *   @crud spec); `scheduleWrites` records those writes and still blocks
 *   reorder, trip edits and Create Pick Me Request.
 * - `appWrites`: records the page's non-GET/HEAD requests and uncaught page
 *   errors, so a read-only (@prod) test can PROVE it changed nothing:
 *   `appWrites.reset()` before the actions, `appWrites.expectNone()` after.
 * - `frPickmeOrg` (worker): reads ONCE per worker, as the Pick Me Manager,
 *   whether the org runs Fixed Route (Settings > Operation Settings) and whether
 *   the dashboard has Pick Me on (metaData.pickme_create).
 * - `requireFrPickme` (auto): skips every test when the Pick Me credentials
 *   aren't set for this environment or the org isn't Fixed Route, and skips a
 *   `pickmeRequired` test when Pick Me is off or the org is a legacy org. If the
 *   mode could not be read at all (page error, timeout, missing flags) on two
 *   attempts, the test FAILS instead: a broken page must not turn the folder
 *   into silent skips.
 *   Same design as the ASAP guard (tests/ASAPOperationMode/fixtures).
 */

/**
 * Requests the app sends by itself, whatever the user does. They are not
 * writes caused by a test:
 * - socket.io, Google Maps, New Relic (NRJS / nr-data / /browser/): transport and telemetry
 * - mapUseLogs: map usage logging; getUserMata, checkUpdates: reads over POST
 * - routeReset: dashboard housekeeping any visitor's page sends
 * - jsErrorLog: the app's own JS error reporting (errors still surface as page errors)
 * - fr-schedule/grouped, /timetable, /flags: Trip Times reads over POST
 *   (Fr_Schedule controller, no write). Settings sends them on every load once
 *   the org has a Route Schedule (seen 2026-12-05).
 *
 * Requests sent from inside an iframe are not counted either: Settings embeds
 * the Rider App preview (fr-rider-setting.php #contentFrame), which signs in as
 * a guest and reads the org over POST (/api/auth/guest,
 * /rider/api/v3/organization-details, stop-schedules, other-route-details...)
 * whenever it loads. Tests here never act inside an iframe, so that is the
 * embedded app's own load traffic; writes from the page itself are still caught.
 */
const BACKGROUND_REQUESTS =
  /socket\.io|google|gstatic|NRJS|nr-data|newrelic|\/browser\/|mapUseLogs|getUserMata|checkUpdates|routeReset|jsErrorLog|\/fr-schedule\/(grouped|timetable|flags)\b/;

/** True for a request sent by an iframe (not the page's main frame). */
function fromChildFrame(request: Request): boolean {
  try {
    return request.frame().parentFrame() !== null;
  } catch {
    return false; // service-worker requests have no frame
  }
}

/**
 * Page errors of the test browser, not of the app: headless Chromium has no
 * GPU, so the map's WebGL layer throws "Could not find a 3d context" on
 * /dashboard (seen on every load, 2026-12-04).
 */
const BROWSER_ENV_ERRORS = /Could not find a 3d context/;

/**
 * Known app errors that fire on page load by themselves (not caused by a test),
 * ignored so they don't fail every read-only test. Report, don't hide, them:
 * - "hideLoading is not defined": Settings > Rider App preview iframe
 *   (fr-rider-setting.php, `<iframe id="contentFrame" onload="hideLoading()">`)
 *   calls a function the Settings page never defines (staging, 2026-12-04).
 */
const KNOWN_APP_ERRORS = /hideLoading is not defined/;

export type AppWrites = {
  /** Forget everything recorded so far (call right before the actions under test). */
  reset(): void;
  /** Non-GET requests and page errors recorded since the last reset. */
  list(): string[];
  /** Fails the test if the page sent a write or threw since the last reset. */
  expectNone(): void;
};

/**
 * Endpoints that save something from the pages these specs open: Route
 * Schedule save / pre-flight / delete / reorder / trip edits, and the operator's
 * Create Pick Me Request. `blockedWrites` aborts them so a form test can never
 * save, even by mistake, and counts every attempt. The Trip Times reads
 * (fr-schedule/grouped, /timetable, /flags) pass: the page loads them itself.
 */
const BLOCKED_WRITE_ENDPOINTS =
  /\/web\/Ajax\/(updateRouteSchedule|routeScheduleStatus|sortSchedules)\b|\/fr-schedule\/(?!(grouped|timetable|flags)\b)[A-Za-z]+|\/web\/dashboard\/pickmeCreateRequest\b/;

export type BlockedWrites = {
  /**
   * Let one blocked endpoint through for this test (e.g. the pure validate
   * pre-flight). Decided inside the fixture's own route handler, so it doesn't
   * depend on which of several matching page.route handlers Playwright runs first.
   */
  allow(pattern: RegExp): void;
  /** Paths of the blocked attempts so far. */
  attempts(): string[];
  /** Fails the test if anything tried to save. */
  expectNone(): void;
};

/**
 * For the staging-only @crud schedule spec (`frScheduleEditor`): what stays
 * blocked while the page is allowed to save and delete schedules. Reorder
 * (sortSchedules), every Trip Times trip edit under fr-schedule/ (only the
 * reads grouped / timetable / flags and the validate pre-flight pass), and the
 * operator's Create Pick Me Request, which texts a rider.
 */
const EDITOR_BLOCKED_ENDPOINTS =
  /\/web\/Ajax\/sortSchedules\b|\/fr-schedule\/(?!(validate|grouped|timetable|flags)\b)[A-Za-z]+|\/web\/dashboard\/pickmeCreateRequest\b/;

/** Writes the @crud schedule spec makes on purpose, recorded so a Cancel path can prove nothing was sent. */
const EDITOR_WRITES = /\/web\/Ajax\/(updateRouteSchedule|routeScheduleStatus|updateGlobalSettings)\b|\/fr-schedule\/validate\b/;

export type ScheduleWrites = {
  /** "POST /web/Ajax/updateRouteSchedule"... sent since the last reset. */
  sent(): string[];
  reset(): void;
  /** Blocked attempts (reorder, trip edits, create request). */
  blocked(): string[];
  /** Fails the test if anything blocked was attempted. */
  expectNoneBlocked(): void;
};

export type FrPickmeOrg = {
  credentials: boolean;
  isFixedRoute: boolean;
  pickmeOn: boolean;
  legacy: boolean;
  error?: string;
};

type PickmeTestFixtures = {
  pickmeRole: PickmeRole | "none";
  pickmeRequired: boolean;
  appWrites: AppWrites;
  blockedWrites: BlockedWrites;
  frRouteSchedulePage: FrRouteSchedulePage;
  scheduleWrites: ScheduleWrites;
  frScheduleEditor: FrRouteSchedulePage;
  frSettingsPage: FrOperationSettingsPage;
  frDashboardPage: FrDashboardPage;
  pickmeApi: PickmeApi;
  requireFrPickme: void;
};

type PickmeWorkerFixtures = {
  frPickmeOrg: FrPickmeOrg;
};

/** How many times the FR / Pick Me guard tries to read the org's mode before failing the tests. */
const GUARD_ATTEMPTS = 2;

export const test = base.extend<PickmeTestFixtures, PickmeWorkerFixtures>({
  pickmeRole: ["manager", { option: true }],
  pickmeRequired: [true, { option: true }],

  storageState: async ({ pickmeRole, browser }, use) => {
    if (pickmeRole === "none" || !hasPickmeCredentials(pickmeRole)) {
      await use({ cookies: [], origins: [] });
      return;
    }
    await use(await ensurePickmeAuth(browser, pickmeRole));
  },

  frSettingsPage: async ({ page }, use) => {
    await use(new FrOperationSettingsPage(page));
  },

  frDashboardPage: async ({ page }, use) => {
    await use(new FrDashboardPage(page));
  },

  blockedWrites: async ({ page }, use) => {
    const attempts: string[] = [];
    const allowed: RegExp[] = [];
    await page.route(BLOCKED_WRITE_ENDPOINTS, (route) => {
      const url = route.request().url();
      if (allowed.some((pattern) => pattern.test(url))) return route.continue();
      attempts.push(`${route.request().method()} ${new URL(url).pathname}`);
      return route.abort("blockedbyclient");
    });
    await use({
      allow: (pattern) => {
        allowed.push(pattern);
      },
      attempts: () => [...attempts],
      expectNone: () => expect(attempts, "save / create attempts (blocked)").toEqual([]),
    });
  },

  frRouteSchedulePage: async ({ page, blockedWrites }, use) => {
    void blockedWrites; // dependency only: the save endpoints are blocked before the page object exists
    await use(new FrRouteSchedulePage(page));
  },

  scheduleWrites: async ({ page }, use) => {
    let sent: string[] = [];
    const blocked: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && EDITOR_WRITES.test(request.url())) sent.push(`POST ${new URL(request.url()).pathname}`);
    });
    await page.route(EDITOR_BLOCKED_ENDPOINTS, (route) => {
      blocked.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
      return route.abort("blockedbyclient");
    });
    await use({
      sent: () => [...sent],
      reset: () => {
        sent = [];
      },
      blocked: () => [...blocked],
      expectNoneBlocked: () => expect(blocked, "reorder / trip edit / create request attempts (blocked)").toEqual([]),
    });
  },

  // Saves and deletes for real: only the staging-only @crud spec uses it, on
  // the reserved temporary-schedule route. Never together with frRouteSchedulePage.
  frScheduleEditor: async ({ page, scheduleWrites }, use) => {
    void scheduleWrites; // dependency only: reorder / trip edits / create request are blocked first
    await use(new FrRouteSchedulePage(page));
  },

  pickmeApi: async ({ page }, use) => {
    await use(new PickmeApi(page.request, getBaseUrl()));
  },

  appWrites: async ({ page }, use) => {
    let events: string[] = [];
    page.on("request", (request) => {
      const method = request.method();
      if (method === "GET" || method === "HEAD" || BACKGROUND_REQUESTS.test(request.url()) || fromChildFrame(request)) return;
      events.push(`${method} ${new URL(request.url()).pathname}`);
    });
    page.on("pageerror", (error) => {
      const message = error.message.split("\n")[0];
      if (!BROWSER_ENV_ERRORS.test(message) && !KNOWN_APP_ERRORS.test(message)) events.push(`page error: ${message}`);
    });
    await use({
      reset: () => {
        events = [];
      },
      list: () => [...events],
      expectNone: () => expect(events, "writes or page errors during a read-only test").toEqual([]),
    });
  },

  frPickmeOrg: [
    async ({ browser }, use) => {
      const result: FrPickmeOrg = { credentials: hasPickmeCredentials("manager"), isFixedRoute: false, pickmeOn: false, legacy: false };
      if (!result.credentials) {
        await use(result);
        return;
      }
      // Staging's /setting sometimes takes longer than one 45 s wait (seen 2026-12-07: the evening
      // expiry run failed twice before its test). A second attempt on a fresh context, so one slow
      // load doesn't fail the whole worker; an error on both attempts still fails the tests.
      const errors: string[] = [];
      for (let attempt = 1; attempt <= GUARD_ATTEMPTS; attempt++) {
        let context;
        try {
          context = await browser.newContext({ storageState: await ensurePickmeAuth(browser, "manager"), ignoreHTTPSErrors: true });
          const page = await context.newPage();
          const settings = new FrOperationSettingsPage(page);
          await settings.goto(getBaseUrl());
          result.isFixedRoute = (await settings.readState()).isFixedRoute;
          if (result.isFixedRoute) {
            const dashboard = new FrDashboardPage(page);
            await dashboard.goto(getBaseUrl());
            const config = await dashboard.readPickmeConfig();
            result.pickmeOn = config.pickmeOn;
            result.legacy = config.legacy;
          }
          break;
        } catch (error) {
          errors.push(`attempt ${attempt}: ${(error as Error).message.split("\n")[0]}`);
        } finally {
          await context?.close();
        }
      }
      if (errors.length === GUARD_ATTEMPTS) result.error = errors.join("; ");
      await use(result);
    },
    // Two attempts of up to ~4 min each (Settings, then the dashboard).
    { scope: "worker", timeout: GUARD_ATTEMPTS * 240_000 },
  ],

  requireFrPickme: [
    async ({ frPickmeOrg, pickmeRequired }, use, testInfo) => {
      testInfo.skip(!frPickmeOrg.credentials, `Pick Me Manager credentials are not set for ${envName()} (<PREFIX>_PICKME_MANAGER_EMAIL/PASSWORD)`);
      if (frPickmeOrg.error) {
        throw new Error(`FR / Pick Me guard could not read the org's mode: ${frPickmeOrg.error}`);
      }
      testInfo.skip(!frPickmeOrg.isFixedRoute, "The Pick Me org is not in Fixed Route mode (Settings > Operation Settings)");
      if (pickmeRequired) {
        testInfo.skip(!frPickmeOrg.pickmeOn, "Pick Me is off for this org: the dashboard has no Pick Me UI (metaData.pickme_create = false)");
        testInfo.skip(frPickmeOrg.legacy, "The org is a legacy Pick Me org (PICKME_LEGACY_ORG_KEYS): Dismiss-only cards");
      }
      await use();
    },
    { auto: true },
  ],
});

export { expect };
