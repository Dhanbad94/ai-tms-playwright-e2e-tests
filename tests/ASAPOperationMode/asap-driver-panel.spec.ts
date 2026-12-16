import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures/asap-fixtures";
import type { AppWrites } from "./fixtures/asap-fixtures";
import { ASAP_MODE_DATA, getBaseUrl } from "./fixtures/asap-test-data";
import type { AsapDashboardPage } from "../../pages/ASAPOperationMode";

/**
 * Phase 11: the Assign Driver panel's drivers overview and driver routes
 * (od-asap-ui.js, 2026-12-07..15).
 *
 * - With no request open (Map, In-progress or Completed tab), the panel is a
 *   "Drivers" overview: pick a driver to see their current route.
 * - Picking a driver for a request shows "Working out the route…" until the
 *   route is known (Dispatch stays off), then the route in the driver's card;
 *   after 15s it says "The route is taking too long" with Retry.
 *
 * The route comes from POST driverApi/v2/distance-matrix and
 * pythonProxy/api/optimized (reads) and Google Directions. The slow case holds
 * distance-matrix with page.route and lets it go for Retry.
 *
 * Writes: none. Choosing a Map tab saves it for the user (POST
 * /update-mapfilter, as in Phase 1), so the overview tests are staging-only and
 * put New Requests back.
 *
 * Known bug, not automated (timing-dependent, 6 of 7 runs): Retry, then the
 * first slow answer arriving closes the panel and un-picks the driver
 * (roadmap ecea55b8). PANEL-040 covers Retry while the first request hangs.
 *
 * Not covered yet: an In-Progress card opening its driver's route, and the
 * route list's pick-up / drop-off chips, seats and late notes. They need a
 * dispatch with a driver (Phase 3b); the test org has none.
 */
const baseUrl = getBaseUrl();
const env = (process.env.ENV || "staging").toLowerCase();
const ROUTE_READS = /driverApi\/v2\/distance-matrix|pythonProxy\/api\/optimized/;
const TAB_SAVE = /\/update-mapfilter$/;
const OVERVIEW_TEXT = "Pick a driver to see their current route. To assign a driver, open a request in New Requests.";
const NO_SHUTTLE_NOTE = "This driver has no shuttle, so there is no route to show.";
const ROUTE_SLOW_MS = 15_000;

async function openDashboard(dash: AsapDashboardPage): Promise<void> {
  await dash.goto(baseUrl);
  test.skip(
    env !== "staging" && !(await dash.hasAsapUi()),
    `The new ASAP dashboard UI (OD_ASAP_NEW_UI) is not deployed on ${env} yet`
  );
  await dash.expectLoaded();
  await dash.selectTab("new");
}

/** Writes other than the route reads (and, where allowed, the saved tab). */
function writesBesides(appWrites: AppWrites, allowTabSave = false): string[] {
  return appWrites.list().filter((w) => !ROUTE_READS.test(w) && !(allowTabSave && TAB_SAVE.test(w)));
}

/** A driver of the org with a shuttle, else skip. */
async function driverWithShuttle(dash: AsapDashboardPage): Promise<string> {
  const { withShuttle } = await dash.driversByShuttle();
  test.skip(withShuttle.length === 0, "No driver in the org has a shuttle");
  return withShuttle[0];
}

/**
 * Hold the route's distance-matrix requests, like a connection that hangs.
 * stopHolding(): later requests go through, the held ones stay stuck.
 * release(): the held ones go on to the server too.
 */
async function holdRoute(page: Page): Promise<{ stopHolding: () => void; release: () => void; held: () => number }> {
  let holding = true;
  let count = 0;
  const waiting: Array<() => void> = [];
  await page.route("**/driverApi/v2/distance-matrix**", async (route) => {
    if (holding) {
      count++;
      await new Promise<void>((r) => waiting.push(r));
    }
    await route.continue().catch(() => {});
  });
  return {
    stopHolding: () => {
      holding = false;
    },
    release: () => {
      holding = false;
      waiting.splice(0).forEach((r) => r());
    },
    held: () => count,
  };
}

test.describe("ASAP driver panel: route for a request (read-only) @asap-mode @manager", () => {
  test.beforeEach(async ({ asapDashboardPage }) => {
    test.slow();
    await openDashboard(asapDashboardPage);
  });

  test.afterEach(async ({ context }) => {
    await context.clearCookies();
  });

  // ------------------------------------------------------------------ positive

  test("ASAP-PANEL-003: Picking a driver: 'Working out the route…' with Dispatch off, then their ETA and seats at pick-up; un-pick clears it @regression @manager @prod", async ({ asapDashboardPage: dash, appWrites }) => {
    test.skip((await dash.visibleRequestCards.count()) === 0, "No ASAP requests in the queue to assign");
    await dash.openAssignPanel(dash.selectedRequestCard);
    const driver = await driverWithShuttle(dash);
    const row = dash.driverPanelRow(driver);
    const route = await holdRoute(dash.page);
    appWrites.reset();

    await dash.clickDriver(driver);
    await test.step("while the route is worked out", async () => {
      await expect(row).toHaveAttribute("aria-checked", "true");
      await expect(dash.driverPanelNote).toHaveText("Working out the route…");
      await expect(dash.driverPanelDispatch).toBeDisabled();
      await expect(dash.driverPanelDispatch.locator("i:not(.hide)"), "spinner on Dispatch").toHaveCount(1);
    });
    route.release();
    await test.step("the route in the driver's card; Dispatch on", async () => {
      await expect(dash.driverPanelDispatch).toBeEnabled({ timeout: 30_000 });
      await expect(dash.driverPanelNote).toBeHidden();
      const block = dash.driverRoute(row);
      await expect(block).toBeVisible();
      await expect(block.getByText("ETA at pick-up", { exact: true })).toBeVisible();
      await expect(block.getByText("Seats at pick-up", { exact: true })).toBeVisible();
      // the shuttle's other work: its current route, or that it has none
      await expect(block.locator(".asap-itin-route, .asap-itin-empty")).toHaveCount(1);
    });
    await test.step("un-pick: no route, Dispatch off", async () => {
      await dash.clickDriver(driver);
      await expect(row).toHaveAttribute("aria-checked", "false");
      await expect(dash.driverRoute(row)).toHaveCount(0);
      await expect(dash.driverPanelDispatch).toBeDisabled();
    });
    await dash.driverPanelCancel.click();
    expect(writesBesides(appWrites)).toEqual([]);
  });

  // ------------------------------------------------------------------ negative

  test("ASAP-PANEL-022: A route that takes over 15 s says 'The route is taking too long' with Retry; Dispatch stays off @regression @negative @manager @prod", async ({ asapDashboardPage: dash, appWrites }) => {
    test.skip((await dash.visibleRequestCards.count()) === 0, "No ASAP requests in the queue to assign");
    await dash.openAssignPanel(dash.selectedRequestCard);
    const driver = await driverWithShuttle(dash);
    const route = await holdRoute(dash.page);
    appWrites.reset();

    await dash.clickDriver(driver);
    await expect(dash.driverPanelNote).toHaveText("Working out the route…");
    await expect(dash.driverPanelNote).toHaveText("The route is taking too long. Retry", { timeout: ROUTE_SLOW_MS + 10_000 });
    await expect(dash.routeRetry).toBeVisible();
    await expect(dash.driverPanelDispatch).toBeDisabled();
    await expect(dash.driverPanelDispatch.locator("i:not(.hide)"), "no spinner once it is slow").toHaveCount(0);
    expect(route.held(), "the route request was held").toBeGreaterThan(0);

    route.release();
    await dash.driverPanelCancel.click();
    expect(writesBesides(appWrites)).toEqual([]);
  });

  // ------------------------------------------------------------------ edge

  test("ASAP-PANEL-040: Retry works the route out again while the first request is still stuck: Dispatch comes on @regression @edge @manager @prod", async ({ asapDashboardPage: dash, appWrites }) => {
    test.skip((await dash.visibleRequestCards.count()) === 0, "No ASAP requests in the queue to assign");
    await dash.openAssignPanel(dash.selectedRequestCard);
    const driver = await driverWithShuttle(dash);
    const route = await holdRoute(dash.page);
    appWrites.reset();

    await dash.clickDriver(driver);
    await expect(dash.routeRetry).toBeVisible({ timeout: ROUTE_SLOW_MS + 10_000 });
    // The first request stays stuck; Retry's own request gets through
    route.stopHolding();
    await dash.routeRetry.click();
    await expect(dash.driverPanelDispatch).toBeEnabled({ timeout: 30_000 });
    await expect(dash.driverPanelNote).toBeHidden();
    await expect(dash.driverPanelRow(driver)).toHaveAttribute("aria-checked", "true");
    await expect(dash.driverRoute(dash.driverPanelRow(driver))).toBeVisible();

    await dash.driverPanelCancel.click();
    route.release();
    expect(writesBesides(appWrites)).toEqual([]);
  });

  test("ASAP-PANEL-041: Clicking inside a driver's route block doesn't un-pick the driver @regression @edge @manager @prod", async ({ asapDashboardPage: dash, appWrites }) => {
    test.skip((await dash.visibleRequestCards.count()) === 0, "No ASAP requests in the queue to assign");
    await dash.openAssignPanel(dash.selectedRequestCard);
    const driver = await driverWithShuttle(dash);
    const row = dash.driverPanelRow(driver);
    appWrites.reset();

    await dash.clickDriver(driver);
    await expect(dash.driverPanelDispatch).toBeEnabled({ timeout: 30_000 });
    await dash.driverRoute(row).getByText("ETA at pick-up", { exact: true }).click();
    await expect(row).toHaveAttribute("aria-checked", "true");
    await expect(dash.driverPanelDispatch).toBeEnabled();

    await dash.driverPanelCancel.click();
    expect(writesBesides(appWrites)).toEqual([]);
  });
});

/**
 * The overview needs the In-progress or Completed Map tab, which is saved for
 * the user: staging only, and New Requests is put back after each test.
 */
test.describe("ASAP driver panel: drivers overview (staging) @asap-mode @manager", () => {
  test.beforeEach(async ({ asapDashboardPage: dash }) => {
    test.skip(env !== "staging", "Changes the saved Map tab: staging only");
    test.slow();
    await openDashboard(dash);
    await dash.selectTab("progress");
  });

  test.afterEach(async ({ asapDashboardPage: dash, context }) => {
    await dash.setPanelOpen(false).catch(() => {});
    await dash.selectTab("new").catch(() => {});
    await context.clearCookies();
  });

  // ------------------------------------------------------------------ positive

  test("ASAP-PANEL-001: With no request open the panel is a 'Drivers' overview of every driver, nothing picked and no Dispatch @regression @manager", async ({ asapDashboardPage: dash, appWrites }) => {
    appWrites.reset();
    await dash.setPanelOpen(true);
    await expect(dash.page.locator("#rightPanel")).toHaveAttribute("data-mode", "none");
    await expect(dash.driverPanelTitle).toHaveText("Drivers");
    await expect(dash.driverPanelRequest).toHaveText(OVERVIEW_TEXT);
    await expect(dash.driverPanelFooter, "no Cancel / Dispatch in the overview").toBeHidden();
    await expect(dash.driverPanelSearch).toBeVisible();
    for (const driver of ASAP_MODE_DATA.drivers) await expect(dash.driverPanelRow(driver)).toBeVisible();
    await expect(dash.driverPanelRows.and(dash.page.locator("[aria-checked='true']"))).toHaveCount(0);
    await expect(dash.driverPanelNote).toBeHidden();
    expect(writesBesides(appWrites, true)).toEqual([]);
  });

  test("ASAP-PANEL-002: Overview: picking a driver with a shuttle shows their current route in their card; picking again hides it @regression @manager", async ({ asapDashboardPage: dash, appWrites }) => {
    await dash.setPanelOpen(true);
    const driver = await driverWithShuttle(dash);
    const row = dash.driverPanelRow(driver);
    appWrites.reset();

    await dash.clickDriver(driver);
    await expect(row).toHaveAttribute("aria-checked", "true");
    const block = dash.driverRoute(row);
    await expect(block).toBeVisible({ timeout: 30_000 });
    // No request: no ETA / seats at pick-up; the shuttle's route, or that it has none
    await expect(block.getByText("ETA at pick-up", { exact: true })).toHaveCount(0);
    await expect(block.locator(".asap-itin-route, .asap-itin-empty")).toHaveCount(1);
    if (await block.locator(".asap-itin-empty").count()) await expect(block.locator(".asap-itin-empty")).toHaveText("No dispatches on this shuttle right now.");
    await expect(dash.driverPanelNote).toBeHidden();

    await dash.clickDriver(driver);
    await expect(row).toHaveAttribute("aria-checked", "false");
    await expect(dash.driverRoute(row)).toHaveCount(0);
    expect(writesBesides(appWrites)).toEqual([]);
  });

  // ------------------------------------------------------------------ negative

  test("ASAP-PANEL-020: Overview: a driver with no shuttle says there is no route; a driver with one clears the note @regression @negative @manager", async ({ asapDashboardPage: dash, appWrites }) => {
    await dash.setPanelOpen(true);
    const { withShuttle, without } = await dash.driversByShuttle();
    test.skip(without.length === 0, "Every driver has a shuttle");
    appWrites.reset();

    await dash.clickDriver(without[0]);
    await expect(dash.driverPanelRow(without[0])).toHaveAttribute("aria-checked", "true");
    await expect(dash.driverPanelNote).toHaveText(NO_SHUTTLE_NOTE);
    await expect(dash.page.locator("#recommended-drivers-list .asap-itin")).toHaveCount(0);
    if (withShuttle.length) {
      await dash.clickDriver(withShuttle[0]);
      await expect(dash.driverPanelNote).toBeHidden();
      await expect(dash.driverRoute(dash.driverPanelRow(withShuttle[0]))).toBeVisible({ timeout: 30_000 });
    }
    expect(writesBesides(appWrites)).toEqual([]);
  });

  test("ASAP-PANEL-021: Overview search narrows the drivers; no match says 'No driver found' @regression @negative @manager", async ({ asapDashboardPage: dash }) => {
    await dash.setPanelOpen(true);
    const [, second] = ASAP_MODE_DATA.drivers;
    await dash.searchDrivers(second);
    await expect(dash.driverPanelRows).toHaveCount(1);
    await expect(dash.driverPanelRow(second)).toBeVisible();
    await dash.searchDrivers(`zz-no-such-driver-${Date.now()}`);
    await expect(dash.driverPanelRows).toHaveCount(0);
    await expect(dash.driverPanelEmpty).toBeVisible();
  });

  // ------------------------------------------------------------------ edge

  test("ASAP-PANEL-042: Closing the overview closes the route; it reopens with no driver picked and an empty search @regression @edge @manager", async ({ asapDashboardPage: dash }) => {
    await dash.setPanelOpen(true);
    const driver = await driverWithShuttle(dash);
    await dash.clickDriver(driver);
    await expect(dash.driverRoute(dash.driverPanelRow(driver))).toBeVisible({ timeout: 30_000 });
    await dash.searchDrivers(driver);

    await dash.setPanelOpen(false);
    await expect(dash.page.locator("#recomendationPopup"), "the map's route popup is closed too").toHaveClass(/shuttle-status-hide/);
    await dash.setPanelOpen(true);
    await expect(dash.driverPanelSearch).toHaveValue("");
    await expect(dash.driverPanelRows.and(dash.page.locator("[aria-checked='true']"))).toHaveCount(0);
    await expect(dash.page.locator("#recommended-drivers-list .asap-itin")).toHaveCount(0);
  });

  test("ASAP-PANEL-043: Completed shows the overview too; New Requests opens Assign Driver for the open request @regression @edge @manager", async ({ asapDashboardPage: dash }) => {
    await dash.selectTab("completed");
    await dash.setPanelOpen(true);
    await expect(dash.driverPanelTitle).toHaveText("Drivers");
    await dash.setPanelOpen(false);

    await dash.selectTab("new");
    test.skip((await dash.visibleRequestCards.count()) === 0, "No ASAP requests in the queue");
    const name = await dash.riderNameOf(dash.selectedRequestCard);
    await dash.setPanelOpen(true);
    await expect(dash.driverPanelTitle).toHaveText("Assign Driver");
    await expect(dash.page.locator("#asapPanelContext .asap-req-name")).toHaveText(name.replace(/\s+/g, " "), { useInnerText: true });
    await expect(dash.driverPanelFooter).toBeVisible();
  });
});
