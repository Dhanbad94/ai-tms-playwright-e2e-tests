import { test as plainTest, type Locator, type Page } from "@playwright/test";
import { test, expect, PICKME_LIVE_STAGING } from "./fixtures/pickme-live-fixtures";
import { envName, envPrefix, getBaseUrl, PICKME_PERSISTENT_SCHEDULE } from "./fixtures/pickme-test-data";
import { FrPickmeMap } from "../../pages/FRPickMe/fr-pickme-map.page";
import { PickmeDriverApi, type PickmeDriverAccount } from "../../pages/FRPickMe/pickme-driver-api";

/**
 * Pick Me, a run left open for more than 24 hours (plan PM-TRIP-003; the
 * 16 Nov fix): the shuttle's Pick Me card must not say "On trip" for a stale
 * run, while the dashboard still lists the run.
 *
 * A stale run needs a real trip left open for a day, so the test runs in two
 * steps, a day apart:
 * 1. PICKME_TRIP003=start: driver 3 (a driver the other Pick Me specs never
 *    log in) picks a free shuttle and starts a trip on route 2499. Control
 *    check: the shuttle's left-list card shows the route and the driver's
 *    "ON TRIP" pill (and the Pick Me card, if it opens, says "On trip"). The trip is LEFT OPEN; the "started" annotation gives the
 *    shuttle and the start time for step 2.
 * 2. PICKME_TRIP003=check with PICKME_TRIP003_SHUTTLE=<name> and
 *    PICKME_TRIP003_STARTED=<ISO time> (skips until 24 h have passed): first,
 *    with no driver login (a driver-API login ends that driver's open trip),
 *    the left-list card must still show the run on route 2499 (else the run
 *    was closed some other way and the test fails: nothing to check), and
 *    neither its "ON TRIP" pill nor the Pick Me card (if it opens) may say
 *    "On trip". Then driver 3 logs in, ends the trip
 *    and releases the shuttle.
 * PICKME_TRIP003=end closes driver 3's trip and shuttle without checking (no
 * dashboard needed).
 *
 * Driver 3 comes from STAGING_PICKME_DRIVER3_PHONE / _PASSCODE (.env.local,
 * set by the user on 2026-12-07: "Pick Me Android Driver"; nobody uses that
 * driver for the 24 h).
 * Staging only, @crud, one worker, never part of the unattended runs.
 */

const ROUTE = PICKME_PERSISTENT_SCHEDULE;
const DAY_MS = 24 * 60 * 60 * 1000;
const MODE = process.env.PICKME_TRIP003 ?? "";

function driver3(): PickmeDriverAccount | null {
  const prefix = envPrefix();
  const phone = process.env[`${prefix}_PICKME_DRIVER3_PHONE`];
  if (!phone || !process.env[`${prefix}_PICKME_DRIVER3_PASSCODE`]) return null;
  return { label: "pickme-driver-3", name: "driver 3", driverId: 0, phone, isdCode: "+91", passcodeEnv: `${prefix}_PICKME_DRIVER3_PASSCODE` };
}

/** Open the dashboard, waiting longer than FrDashboardPage.goto (staging's signed-in page can take over a minute). */
async function openDashboard(page: Page): Promise<void> {
  await page.goto(`${getBaseUrl()}/dashboard`, { waitUntil: "domcontentloaded", timeout: 150_000 });
  expect(page.url(), "signed in").not.toMatch(/\/login\b/);
}

/** The shuttle's card in the dashboard's left list, by shuttle name. */
function leftCard(page: Page, shuttle: string): Locator {
  return page.locator('[id^="trackerids"]').filter({ has: page.locator(".shuttlefocus", { hasText: shuttle }) });
}

/**
 * Read how the dashboard shows the shuttle's run: the left-list card's text (it
 * has its own "ON TRIP" pill next to the driver) and, if clicking the shuttle's
 * name opens the Pick Me shuttle card, that card's run chip ("" if no card: a
 * reporting shuttle is focused on the map instead).
 */
async function readShuttle(page: Page, shuttle: string): Promise<{ left: string; chip: string; onTripPill: boolean }> {
  const map = new FrPickmeMap(page);
  const card = leftCard(page, shuttle).first();
  await expect(card, `${shuttle} in the left list`).toBeVisible({ timeout: 60_000 });
  const left = ((await card.innerText()) ?? "").replace(/\s+/g, " ").trim();
  await card.locator(".shuttlefocus").first().click();
  const pm = map.card.and(page.locator('[data-kind="shuttle"]'));
  const opened = await pm
    .waitFor({ state: "visible", timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  const chip = opened ? ((await pm.locator(".pm-hchip-run").first().textContent().catch(() => "")) ?? "").trim() : "";
  if (opened) await pm.locator(".pm-x").first().click();
  return { left, chip, onTripPill: /\bon trip\b/i.test(left) };
}

test.use({ pickmeRole: "operator" });
test.describe.configure({ mode: "serial", retries: 0, timeout: 5 * 60 * 1000 });

test.describe("Pick Me — a run left open for more than 24 hours @fr-pickme @operator @crud", () => {
  test.beforeEach(async ({ pickmeLive }) => {
    void pickmeLive; // staging-only gate
    test.skip(!["start", "check"].includes(MODE), "Runs only with PICKME_TRIP003=start|check (it leaves a trip open for a day)");
    test.skip(!driver3(), "Driver 3 is not set (STAGING_PICKME_DRIVER3_PHONE / _PASSCODE)");
  });

  async function login(playwright: { request: { newContext(): Promise<import("@playwright/test").APIRequestContext> } }, driverApi: string) {
    const prefix = envPrefix();
    const request = await playwright.request.newContext();
    const api = { baseUrl: driverApi, basicAuth: { username: process.env[`${prefix}_DRIVER_API_BASIC_USER`] || "", password: process.env[`${prefix}_DRIVER_API_BASIC_PASS`] || "" } };
    return { request, driver: await PickmeDriverApi.login(request, api, driver3()!) };
  }

  test("PM-TRIP-003 step 1: driver 3 starts a trip on route 2499 and leaves it open; the dashboard shows it On trip now @manual-assist", async ({ page, playwright, pickmeLive }, testInfo) => {
    test.skip(MODE !== "start", "Step 1 runs only with PICKME_TRIP003=start");
    const { request, driver } = await login(playwright, pickmeLive.urls.driverApi);
    let started = false;
    try {
      const run = await test.step("driver 3 picks a free shuttle and starts a trip on route 2499", async () => {
        await driver.finishOpenTrip(ROUTE.routeId);
        const r = await driver.startTrip(ROUTE.routeId, null, null);
        started = true;
        return r;
      });
      const at = new Date().toISOString();
      testInfo.annotations.push({ type: "started", description: `PICKME_TRIP003_SHUTTLE="${run.shuttleName}" PICKME_TRIP003_STARTED=${at} (operation ${run.operationId}, trip ${run.tripId}); check after ${new Date(Date.parse(at) + DAY_MS).toISOString()}` });

      await test.step("control: the left list shows the run on route 2499 and the Pick Me card says On trip", async () => {
        await openDashboard(page);
        await expect
          .poll(async () => (await readShuttle(page, run.shuttleName)).onTripPill, { timeout: 90_000, message: "the left list says ON TRIP" })
          .toBe(true);
        const now = await readShuttle(page, run.shuttleName);
        testInfo.annotations.push({ type: "at start", description: `left list: ${now.left} | Pick Me card chip: "${now.chip || "no card"}"` });
        if (now.chip) expect(now.chip, "the Pick Me card agrees").toBe("On trip");
        expect(now.left, "the left list shows the run's route").toContain(ROUTE.routeName);
      });
    } catch (error) {
      // Never leave a half-made stale run behind: end the trip if the control check failed.
      if (started) {
        await driver.finishOpenTrip(ROUTE.routeId).catch(() => undefined);
        await driver.releaseShuttle().catch(() => undefined);
      }
      throw error;
    } finally {
      await request.dispose();
    }
  });

  test("PM-TRIP-003 step 2: after 24 h the run is still listed but the Pick Me card doesn't say On trip; then the trip is ended @manual-assist", async ({ page, playwright, pickmeLive }, testInfo) => {
    test.skip(MODE !== "check", "Step 2 runs only with PICKME_TRIP003=check");
    const shuttle = process.env.PICKME_TRIP003_SHUTTLE ?? "";
    const startedAt = Date.parse(process.env.PICKME_TRIP003_STARTED ?? "");
    expect(shuttle, "PICKME_TRIP003_SHUTTLE").not.toBe("");
    expect(Number.isNaN(startedAt), "PICKME_TRIP003_STARTED is an ISO time").toBe(false);
    const left = startedAt + DAY_MS - Date.now();
    test.skip(left > 0, `The run is not 24 h old yet: ${Math.ceil(left / 60000)} min to go`);

    try {
      await test.step("no driver login yet: the run is still listed on route 2499, and the Pick Me card does not say On trip", async () => {
        await openDashboard(page);
        const now = await readShuttle(page, shuttle);
        testInfo.annotations.push({ type: "after 24 h", description: `left list: ${now.left} | Pick Me card chip: "${now.chip || "no card"}"` });
        expect(now.left, "the run is still open (left list shows route 2499 with Stop); otherwise it was closed some other way").toContain(ROUTE.routeName);
        expect(now.onTripPill, "a run open > 24 h: the left list doesn't say ON TRIP").toBe(false);
        expect(now.chip, "a run open > 24 h: the Pick Me card doesn't say On trip").not.toBe("On trip");
      });
    } finally {
      await test.step("driver 3 ends the trip and releases the shuttle", async () => {
        const { request, driver } = await login(playwright, pickmeLive.urls.driverApi);
        try {
          await driver.finishOpenTrip(ROUTE.routeId);
          await driver.releaseShuttle();
          expect(await driver.heldShuttle(), "driver 3 holds no shuttle").toBe(0);
        } finally {
          await request.dispose();
        }
      });
    }
  });

});

/**
 * PICKME_TRIP003=end: closes driver 3's trip and shuttle. Plain Playwright test,
 * without the Pick Me fixtures, so it needs no dashboard page (their org-mode
 * guard opens one): the cleanup works even while the dashboard is slow.
 */
plainTest("PM-TRIP-003 end: driver 3's trip and shuttle are released (no check) @fr-pickme @crud @manual-assist", async ({ playwright }) => {
  plainTest.skip(MODE !== "end", "Runs only with PICKME_TRIP003=end");
  plainTest.skip(envName() !== "staging", "Staging only");
  plainTest.skip(!driver3(), "Driver 3 is not set (STAGING_PICKME_DRIVER3_PHONE / _PASSCODE)");
  const prefix = envPrefix();
  // No dashboard sign-in needed (the project's default storageState file may not exist).
  const request = await playwright.request.newContext({ storageState: { cookies: [], origins: [] } });
  try {
    const api = { baseUrl: PICKME_LIVE_STAGING.urls.driverApi, basicAuth: { username: process.env[`${prefix}_DRIVER_API_BASIC_USER`] || "", password: process.env[`${prefix}_DRIVER_API_BASIC_PASS`] || "" } };
    const driver = await PickmeDriverApi.login(request, api, driver3()!);
    await driver.finishOpenTrip(ROUTE.routeId);
    await driver.releaseShuttle();
    expect(await driver.heldShuttle(), "driver 3 holds no shuttle").toBe(0);
  } finally {
    await request.dispose();
  }
});
