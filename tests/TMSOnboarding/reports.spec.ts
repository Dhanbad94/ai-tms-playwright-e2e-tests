import { test, expect } from "@playwright/test";
import { LoginPage } from "../../pages/login_page";
import { ReportsPage, REPORTS_TABS } from "../../pages/reports_page";
import { TIMEOUTS } from "../../constants";
import {
  getBaseUrl,
  getCredentials,
  ASAP_ORG_CONFIG,
} from "../ASAPSettings/fixtures/test-data";

/**
 * Reports (top-nav "Reports" -> /insights), Dec 2026.
 *
 * Reports replaced the Analytics menu for every role, and Operators see it
 * too. /insights embeds the analytics app (#insightsFrame) with its own tab
 * bar (Operations, Dispatches, Feedback, Alerts, Engagement, Raw data).
 *
 * All read-only (@prod): tests only navigate and read.
 *
 * KNOWN STAGING ISSUE (2026-12-02): analytics-staging answers "Organization
 * not available" for the test org (ODASAP); preprod shows the full tab bar.
 * Tests that need the analytics content skip themselves when that happens;
 * REP-005 is the one that tracks the issue (expected to fail on staging).
 */

const ENV = (process.env.ENV || "staging").toLowerCase();
const baseUrl = getBaseUrl();

/** Analytics host per environment (production not observed yet). */
const ANALYTICS_HOST: Record<string, string> = {
  staging: "analytics-staging.trackmyshuttle.com",
  preproduction: "analytics-preprod.trackmyshuttle.com",
};

const ORG_UNAVAILABLE_SKIP =
  "The analytics app shows 'Organization not available' for this org on this environment " +
  "(known on staging since 2026-12-02; tracked by REP-005)";

/** Skip the current test when the analytics frame can't show this org. */
async function requireAnalytics(reports: ReportsPage): Promise<void> {
  const state = await reports.waitForInsights();
  test.skip(state === "org-unavailable", ORG_UNAVAILABLE_SKIP);
}

// ==================== MANAGER (shared manager session) ====================

test.describe("Reports (Insights) @reports @manager", () => {
  let reports: ReportsPage;

  test.beforeEach(async ({ page }) => {
    reports = new ReportsPage(page);
  });

  test.afterEach(async ({ context }) => {
    await context.clearCookies();
  });

  test("REP-001: Reports menu is shown and Analytics menu is gone @smoke @manager @prod", async ({ page }) => {
    await page.goto(`${baseUrl}/dashboard`, { waitUntil: "domcontentloaded" });
    await expect(reports.reportsMenuLink).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
    await expect(reports.reportsMenuLink).toHaveAttribute("href", /\/insights$/);
    await expect(reports.analyticsMenuLink).toHaveCount(0);
  });

  test("REP-002: Reports menu opens /insights and is marked active @smoke @manager @prod", async ({ page }) => {
    await page.goto(`${baseUrl}/dashboard`, { waitUntil: "domcontentloaded" });
    await reports.clickReportsMenu();
    await expect(page).toHaveURL(/\/insights$/);
    await reports.verifyReportsMenuActive();
  });

  test("REP-003: /insights embeds the analytics app for this environment @smoke @manager @prod", async () => {
    await reports.goto(baseUrl);
    await expect(reports.insightsIframe).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
    await expect(reports.insightsIframe).toHaveAttribute("title", "Insights");

    const embed = await reports.getEmbedInfo();
    expect(embed.host).toMatch(/^analytics[-.][a-z0-9.-]*trackmyshuttle\.com$/);
    if (ANALYTICS_HOST[ENV]) expect(embed.host).toBe(ANALYTICS_HOST[ENV]);
    expect(embed.pathOrgKey, "org key in the iframe path").toMatch(/^[0-9a-f]{32}$/);

    // The frame renders something: a tab, or the org-unavailable state
    await reports.waitForInsights();
  });

  test("REP-004: Embed token is scoped to the signed-in org and short-lived @regression @manager @prod", async () => {
    await reports.goto(baseUrl);
    await expect(reports.insightsIframe).toBeAttached({ timeout: TIMEOUTS.NAVIGATION });
    const { tokenLocation, claims, pathOrgKey } = await reports.getEmbedInfo();

    // In the #fragment, the token is never sent to a server or written to its logs
    expect(tokenLocation, "token carried in the URL fragment").toBe("fragment");
    expect(claims, "token payload decodes").not.toBeNull();
    expect(claims!.iss).toBe("tms-live");
    expect(claims!.aud).toBe("tms-analytics");
    expect(claims!.sub, "token is for the signed-in org").toBe(ASAP_ORG_CONFIG.trackingId);
    expect(claims!.org_key, "token org matches the iframe path").toBe(pathOrgKey);

    const now = Math.floor(Date.now() / 1000);
    const iat = Number(claims!.iat);
    const exp = Number(claims!.exp);
    expect(exp, "token not expired").toBeGreaterThan(now);
    expect(exp - iat, "token lifetime (s) at most 24h").toBeLessThanOrEqual(24 * 60 * 60);
  });

  test("REP-005: Reports shows analytics for the org, not 'Organization not available' @regression @manager @prod", async () => {
    test.fail(
      ENV === "staging",
      "Known staging issue (2026-12-02): analytics-staging doesn't recognise the ODASAP org. " +
        "When this test starts passing on staging, delete this test.fail line."
    );
    await reports.goto(baseUrl);
    expect(await reports.waitForInsights()).toBe("loaded");
  });

  test("REP-006: Operations is the default tab, with a period picker @regression @manager @prod", async () => {
    await reports.goto(baseUrl);
    await requireAnalytics(reports);
    await reports.verifyTabShown(REPORTS_TABS[0]);
    await expect(reports.periodPicker).toBeVisible();
  });

  test.describe("REP-TAB: analytics tabs", () => {
    test.beforeEach(async () => {
      await reports.goto(baseUrl);
      await requireAnalytics(reports);
    });

    test("REP-TAB-000: tab bar lists all six tabs @smoke @manager @prod", async () => {
      for (const tab of REPORTS_TABS) {
        await expect(reports.tabButton(tab), `${tab.name} tab`).toBeVisible();
      }
    });

    REPORTS_TABS.forEach((tab, i) => {
      test(`REP-TAB-00${i + 1}: ${tab.name} tab shows its heading and sections @regression @manager @prod`, async () => {
        // Start from another tab so the click is a real switch
        if (i === 0) await reports.clickTab(REPORTS_TABS[1]);
        await reports.clickTab(tab);
        await reports.verifyTabShown(tab);
      });
    });
  });
});

// ==================== OPERATOR (own login) ====================

test.describe("Reports (Insights) - Operator @reports @operator", () => {
  const operatorCreds = getCredentials("OPERATOR");
  let reports: ReportsPage;

  test.use({ storageState: { cookies: [], origins: [] } });

  test.beforeEach(async ({ page }) => {
    test.skip(!operatorCreds.email || !operatorCreds.password, "Operator credentials not provided");
    reports = new ReportsPage(page);
    await page.goto(`${baseUrl}/login`);
    await new LoginPage(page).login(operatorCreds.email, operatorCreds.password);
    await page.waitForURL("**/dashboard", { timeout: TIMEOUTS.NAVIGATION });
  });

  test.afterEach(async ({ context }) => {
    await context.clearCookies();
  });

  test("REP-007: Operator sees Reports and it opens analytics for their org @smoke @operator @prod", async ({ page }) => {
    await expect(reports.reportsMenuLink).toBeVisible({ timeout: TIMEOUTS.ACTION });
    await expect(reports.analyticsMenuLink).toHaveCount(0);

    await reports.clickReportsMenu();
    await expect(page).toHaveURL(/\/insights$/);
    await reports.verifyReportsMenuActive();
    await expect(reports.insightsIframe).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });

    const { claims } = await reports.getEmbedInfo();
    expect(claims?.sub, "token is for the operator's org").toBe(ASAP_ORG_CONFIG.trackingId);
    await reports.waitForInsights();
  });

  test("REP-008: Operator sees the same six analytics tabs @regression @operator @prod", async () => {
    await reports.clickReportsMenu();
    await requireAnalytics(reports);
    for (const tab of REPORTS_TABS) {
      await expect(reports.tabButton(tab), `${tab.name} tab`).toBeVisible();
    }
  });
});
