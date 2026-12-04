import { test as base, expect } from "@playwright/test";
import { AsapDashboardPage, OperationModePage } from "../../../pages/ASAPOperationMode";
import { getBaseUrl } from "./asap-test-data";

/**
 * Fixtures for On-Demand ASAP operation mode specs.
 *
 *   import { test, expect } from "./fixtures/asap-fixtures";
 *
 * - `operationModePage`: page object for Settings > Operation Settings.
 * - `asapDashboardPage`: page object for the ASAP Dispatch page (/dashboard).
 * - `asapMode` (worker): checks ONCE per worker, with the shared manager
 *   session, that the test org runs in ASAP operation mode.
 * - `requireAsapMode` (auto): skips every test when the org is NOT in ASAP mode,
 *   so an ASAP-only test can never pass against the wrong mode. If the mode
 *   could not be read at all (page error, timeout), the test FAILS instead:
 *   a broken Settings page must not turn the whole folder into silent skips.
 */
type AsapTestFixtures = {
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
