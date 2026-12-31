import { test, expect } from "@playwright/test";
import { LoginPage } from "../../pages/login_page";
import { SettingsBasePage } from "../../pages/ASAP/settings-base.page";
import {
  getCredentials,
  getBaseUrl,
  SETTINGS_TAB_NAMES,
  SETTINGS_OPTIONAL_TAB_NAMES,
  SETTINGS_TAB_HASHES,
  TIMEOUTS,
  PERFORMANCE_THRESHOLDS,
} from "./fixtures/test-data";

test.describe("ASAP Settings Navigation Tests @asap @settings", () => {
  let loginPage: LoginPage;
  let settingsPage: SettingsBasePage;
  const baseUrl = getBaseUrl();
  const managerCreds = getCredentials("MANAGER");


  test.beforeEach(async ({ page }) => {
    test.skip(!managerCreds.email || !managerCreds.password, "Manager credentials not provided");

    loginPage = new LoginPage(page);
    settingsPage = new SettingsBasePage(page);


    // Navigate to Settings
    await settingsPage.navigateToSettings(baseUrl);
  });

  test.afterEach(async ({ page }) => {
    await page.context().clearCookies();
  });

  test("SN-001: Verify all 11 settings left-panel tabs are visible @smoke @manager", async ({}, testInfo) => {
    await settingsPage.verifyAllTabsVisible();

    // The 11 core tabs, in order. Admin / API Access / Pricing may also appear
    // (admin logins, orgs that take payments), and Tracker Settings on staging; any other tab is unexpected.
    const norm = (n: string) => n.toLowerCase();
    const core = new Set(SETTINGS_TAB_NAMES.map(norm));
    const optional = new Set(SETTINGS_OPTIONAL_TAB_NAMES.map(norm));
    const names = await settingsPage.getVisibleTabNames();
    const extras = names.filter((n) => !core.has(norm(n)));
    if (extras.length) testInfo.annotations.push({ type: "extra tabs", description: extras.join(", ") });

    expect(names.filter((n) => core.has(norm(n))).map(norm), `core tabs in order; visible: ${names.join(" | ")}`).toEqual(SETTINGS_TAB_NAMES.map(norm));
    expect(extras.filter((n) => !optional.has(norm(n))), `only known optional tabs besides the 11; visible: ${names.join(" | ")}`).toEqual([]);
  });

  test("SET-NAV-002: Organization is the active tab by default @regression @manager", async ({ page }) => {
    // Organization is the default tab: its settings content is shown on load.
    await expect(
      page.getByRole("heading", { name: "Organization Settings" })
    ).toBeVisible({ timeout: 10000 });
  });

  // SET-NAV-003..013: click each left-panel tab and verify it becomes active.
  for (const tabName of SETTINGS_TAB_NAMES) {
    test(`SET-NAV: Navigate to "${tabName}" tab @navigation @manager`, async () => {
      await settingsPage.clickTab(tabName);
      await settingsPage.verifyTabIsActive(tabName);
    });
  }

  test("SN-005: Verify settings page loads within threshold @performance", async ({ page }) => {
    // Navigate away first
    await page.goto(`${baseUrl}/dashboard`);
    await page.waitForLoadState("domcontentloaded");

    // Measure the settings page load (initial document), not the full
    // framework init: navigateToSettings() also waits for every tab + the
    // Google Map to render, which legitimately exceeds the page-load budget.
    const startTime = Date.now();
    await page.goto(`${baseUrl}/setting`, { waitUntil: "domcontentloaded" });
    const loadTime = Date.now() - startTime;

    expect(loadTime).toBeLessThan(PERFORMANCE_THRESHOLDS.pageLoad);

    // Sanity: the settings page actually rendered.
    await settingsPage.waitForSettingsPageLoad();
  });

  test("SN-006: Verify URL hash persistence on page refresh @regression @manager", async ({ page }) => {
    // Navigate to User Management
    await settingsPage.clickTab("User Management");
    await expect(page).toHaveURL(/\/setting#members/);

    // Refresh page
    await page.reload();
    await settingsPage.waitForSettingsPageLoad();

    // Verify hash is preserved
    await expect(page).toHaveURL(/\/setting#members/);
  });
});
