import { test as base, expect } from "@playwright/test";
import { AsapCreateFormPage, AsapDashboardPage, OperationModePage } from "../../../pages/ASAPOperationMode";
import { getBaseUrl } from "./asap-test-data";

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
 */
const BACKGROUND_REQUESTS =
  /socket\.io|google|gstatic|NRJS|nr-data|newrelic|\/browser\/|mapUseLogs|getUserMata|checkUpdates|routeReset|jsErrorLog/;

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

type AsapTestFixtures = {
  appWrites: AppWrites;
  blockedDispatch: BlockedDispatch;
  createFormPage: AsapCreateFormPage;
  operationModePage: OperationModePage;
  asapDashboardPage: AsapDashboardPage;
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
      try {
        const modePage = new OperationModePage(page);
        await modePage.goto(getBaseUrl());
        result.isAsap = await modePage.isAsapMode();
      } catch (error) {
        result.error = (error as Error).message.split("\n")[0];
      } finally {
        await context.close();
      }
      await use(result);
    },
    { scope: "worker" },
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
