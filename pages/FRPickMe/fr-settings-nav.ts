import { Page, Locator, expect } from "@playwright/test";
import { TIMEOUTS } from "../../constants";

/**
 * Open /setting and switch to one of its sidebar tabs, for the Pick Me org.
 *
 * Not SettingsBasePage: its ensureAuthenticated() re-logs in with the ASAP
 * org's Manager, which would silently move a Pick Me session to the wrong org.
 * This throws on /login instead.
 */
export async function openSettingsTab(page: Page, baseUrl: string, tab: Locator, pane: Locator): Promise<void> {
  // /setting is slow to reach DOMContentLoaded on staging; the tab list is the readiness signal.
  await page.goto(`${baseUrl}/setting`, { waitUntil: "commit", timeout: TIMEOUTS.NAVIGATION });
  await expect(tab.or(page.locator("#login_email")).first()).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
  if (/\/login\b/.test(page.url())) {
    throw new Error("Not signed in: /setting redirected to /login");
  }
  await expect(pane).toBeAttached({ timeout: TIMEOUTS.NAVIGATION });
  // The page binds its handlers at the end of the body.
  await page.waitForLoadState("domcontentloaded", { timeout: TIMEOUTS.NAVIGATION });
  // Same reason as SettingsBasePage.clickTab: a scrollbar overlay intercepts
  // pointer clicks on the sidebar, so fire the tab's own click handler.
  await tab.evaluate((el) => (el as HTMLElement).click(), undefined, { timeout: TIMEOUTS.NAVIGATION });
  await expect(pane).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
}

/**
 * Switch to another sidebar tab of a /setting page that is already open,
 * without reloading it (Settings takes 30-45 s to load on staging).
 */
export async function switchSettingsTab(tab: Locator, pane: Locator): Promise<void> {
  await tab.evaluate((el) => (el as HTMLElement).click(), undefined, { timeout: TIMEOUTS.NAVIGATION });
  await expect(pane).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
}

/** Route ids that have a live Route Schedule, from the Settings page's own data (metaData.schedules). */
export async function readScheduledRouteIds(page: Page): Promise<number[]> {
  const ids = await page.evaluate(() => {
    const meta = (window as unknown as { metaData?: { schedules?: { route_id: string | number }[] } }).metaData;
    return meta && Array.isArray(meta.schedules) ? meta.schedules.map((s) => Number(s.route_id)) : null;
  });
  if (!ids) throw new Error("Settings page has no metaData.schedules");
  return [...new Set(ids)];
}
