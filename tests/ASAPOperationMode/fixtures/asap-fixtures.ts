import { test as base, expect } from "@playwright/test";
import { AsapCreateFormPage, AsapDashboardPage, AsapDispatchLogPage, AsapListViewPage, AsapSettingsPage, OperationModePage } from "../../../pages/ASAPOperationMode";
import { ASAP_RIDER_PREFIX, getBaseUrl } from "./asap-test-data";

/**
 * Fixtures for On-Demand ASAP operation mode specs.
 *
 *   import { test, expect } from "./fixtures/asap-fixtures";
 *
 * - `operationModePage`: page object for Settings > Operation Settings.
 * - `asapDashboardPage`: page object for the ASAP Dispatch page (/dashboard).
 * - `createFormPage`: page object for the Create New Request form. Using it
 *   always installs `blockedDispatch` first, so a form test can never create a
 *   real request, even if a submit gets through the client checks.
 * - `blockedDispatch`: aborts every request the form's submit can send
 *   (see SUBMIT_ENDPOINTS) and counts the attempts; `expectNone()` proves
 *   nothing was sent.
 * - `liveCreateFormPage` (Phase 3, staging @crud only): the same form page
 *   object WITHOUT the submit block. Submitting creates a real request.
 * - `createdRequests` (Phase 3): call `add(name)` for every request a test
 *   creates. Afterwards it rejects whichever of them is still in New Requests,
 *   plus stale QA-ASAP requests older than STALE_REQUEST_MS left by crashed
 *   runs (never a running test's fresh ones).
 * - `appWrites`: records the page's non-GET requests and uncaught page errors,
 *   so a read-only (@prod) test can PROVE it changed nothing:
 *   `appWrites.reset()` before the actions, `appWrites.expectNone()` after.
 * - `asapMode` (worker): checks ONCE per worker, with the shared manager
 *   session, that the test org runs in ASAP operation mode.
 * - `requireAsapMode` (auto): skips every test when the org is NOT in ASAP mode,
 *   so an ASAP-only test can never pass against the wrong mode. If the mode
 *   could not be read at all (page error, timeout), the test FAILS instead:
 *   a broken Settings page must not turn the whole folder into silent skips.
 */
/**
 * Requests the app sends by itself, whatever the user does. They are not
 * writes caused by a test:
 * - socket.io, Google Maps, New Relic (NRJS / nr-data / /browser/): transport and telemetry
 * - mapUseLogs: map usage logging; getUserMata, checkUpdates: reads over POST
 * - routeReset: dashboard housekeeping on load and on a timer (expires stale
 *   dispatches older than EXPIREDIN hours); any visitor's page sends it
 * - jsErrorLog: the app's own JS error reporting (errors still surface as page errors)
 * - autoAssignWaiting: auto-assign-waiting.js polls it on every Dispatch load (since 2026-12-15)
 * - asapRecommendation: the driver suggestion chips read it over POST (null while auto-assign is off)
 */
const BACKGROUND_REQUESTS =
  /socket\.io|google|gstatic|NRJS|nr-data|newrelic|\/browser\/|mapUseLogs|getUserMata|checkUpdates|routeReset|jsErrorLog|autoAssignWaiting|asapRecommendation/;

export type AppWrites = {
  /** Forget everything recorded so far (call right before the actions under test). */
  reset(): void;
  /** Non-GET requests and page errors recorded since the last reset. */
  list(): string[];
  /** Fails the test if the page sent a write or threw since the last reset. */
  expectNone(): void;
};

export type BlockedDispatch = {
  /** Submit requests attempted (and aborted) so far. */
  attempts(): number;
  /** Fails the test if the form tried to submit. */
  expectNone(): void;
};

/**
 * Endpoints the Create New Request submit can POST to; each creates a real
 * request. pbx-old.js ('submit', '#dispatch-form') picks one by mode:
 * ondemandDispatch (driver with a shuttle, route calculated),
 * pendingDispatch (driver without a shuttle), pendingDispatchDriver (Add to
 * queue). doDispatch is the form's HTML action (legacy continuous mode),
 * blocked too in case the JS handler is bypassed.
 */
export const SUBMIT_ENDPOINTS = /\/web\/Ajax\/(doDispatch|ondemandDispatch|pendingDispatch|pendingDispatchDriver)(\?|$)/;

export type CreatedRequests = {
  /** Track a request this test created (by its unique rider name) for cleanup. */
  add(riderName: string): void;
};

/** QA-ASAP requests older than this are leftovers of crashed runs and are swept. */
const STALE_REQUEST_MS = 30 * 60 * 1000;

type AsapTestFixtures = {
  liveCreateFormPage: AsapCreateFormPage;
  createdRequests: CreatedRequests;
  appWrites: AppWrites;
  blockedDispatch: BlockedDispatch;
  createFormPage: AsapCreateFormPage;
  operationModePage: OperationModePage;
  asapDashboardPage: AsapDashboardPage;
  asapListPage: AsapListViewPage;
  asapLogPage: AsapDispatchLogPage;
  asapSettingsPage: AsapSettingsPage;
  requireAsapMode: void;
};

type AsapWorkerFixtures = {
  asapMode: { isAsap: boolean; error?: string };
};

export const test = base.extend<AsapTestFixtures, AsapWorkerFixtures>({
  operationModePage: async ({ page }, use) => {
    await use(new OperationModePage(page));
  },

  asapDashboardPage: async ({ page }, use) => {
    await use(new AsapDashboardPage(page));
  },

  asapListPage: async ({ page }, use) => {
    await use(new AsapListViewPage(page));
  },

  asapLogPage: async ({ page }, use) => {
    await use(new AsapDispatchLogPage(page));
  },
  asapSettingsPage: async ({ page }, use) => {
    await use(new AsapSettingsPage(page));
  },

  blockedDispatch: async ({ page }, use) => {
    let attempts = 0;
    await page.route(SUBMIT_ENDPOINTS, (route) => {
      attempts++;
      return route.abort("blockedbyclient");
    });
    await use({
      attempts: () => attempts,
      expectNone: () => expect(attempts, "form submit requests (blocked)").toBe(0),
    });
  },

  createFormPage: async ({ page, blockedDispatch }, use) => {
    void blockedDispatch; // dependency only: the submit route is blocked before the page object exists
    await use(new AsapCreateFormPage(page));
  },

  liveCreateFormPage: async ({ page }, use) => {
    await use(new AsapCreateFormPage(page));
  },

  createdRequests: async ({ page }, use, testInfo) => {
    const names = new Set<string>();
    await use({ add: (name) => void names.add(name) });

    const dash = new AsapDashboardPage(page);
    if (!/\/dashboard/.test(page.url())) await dash.goto(getBaseUrl());
    if (!(await dash.hasAsapUi())) return;
    await dash.expectLoaded();
    await dash.selectTab("new");
    // No end anchor: ASAP-DISP-040 pads the name past the worker number.
    const prefix = new RegExp(`^${ASAP_RIDER_PREFIX}-(\\d{13})-\\d+`);
    const leftovers = new Set(names);
    for (const name of await dash.requestCardsNamed(prefix).getByRole("heading", { level: 4 }).allInnerTexts()) {
      const created = Number(prefix.exec(name.trim())?.[1]);
      if (Date.now() - created > STALE_REQUEST_MS) leftovers.add(name.trim());
    }
    for (const name of leftovers) {
      const card = dash.requestCardNamed(name);
      if ((await card.count()) === 0) continue;
      try {
        await dash.rejectRequest(card, "QA automation cleanup");
      } catch (error) {
        // Cleanup must not fail the test it serves: a request left behind is
        // swept by a later run once it is older than STALE_REQUEST_MS.
        testInfo.annotations.push({
          type: "warning",
          description: `Cleanup could not reject ${name}: ${(error as Error).message.split("\n")[0]}`,
        });
      }
    }
  },

  appWrites: async ({ page }, use) => {
    let events: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "GET" || BACKGROUND_REQUESTS.test(request.url())) return;
      events.push(`${request.method()} ${new URL(request.url()).pathname}`);
    });
    page.on("pageerror", (error) => events.push(`page error: ${error.message.split("\n")[0]}`));
    await use({
      reset: () => {
        events = [];
      },
      list: () => [...events],
      expectNone: () => expect(events, "writes or page errors during a read-only test").toEqual([]),
    });
  },

  asapMode: [
    async ({ browser }, use, workerInfo) => {
      const storageState = workerInfo.project.use.storageState;
      const context = await browser.newContext({
        storageState: typeof storageState === "string" ? storageState : undefined,
        ignoreHTTPSErrors: true,
      });
      const page = await context.newPage();
      const result: AsapWorkerFixtures["asapMode"] = { isAsap: false };
      // Two tries: staging's Settings page sometimes misses the 45s load budget
      // (2026-12-05). A real failure still fails twice and is reported.
      try {
        for (let attempt = 1; attempt <= 2; attempt++) {
          try {
            const modePage = new OperationModePage(page);
            await modePage.goto(getBaseUrl());
            result.isAsap = await modePage.isAsapMode();
            result.error = undefined;
            break;
          } catch (error) {
            result.error = (error as Error).message.split("\n")[0];
          }
        }
      } finally {
        await context.close();
      }
      await use(result);
    },
    { scope: "worker", timeout: 240_000 },
  ],

  requireAsapMode: [
    async ({ asapMode }, use, testInfo) => {
      if (asapMode.error) {
        throw new Error(`ASAP-mode guard could not read Settings > Operation Settings: ${asapMode.error}`);
      }
      testInfo.skip(!asapMode.isAsap, "The test org is not in ASAP Pickup mode (Settings > Operation Settings)");
      await use();
    },
    { auto: true },
  ],
});

export { expect };
