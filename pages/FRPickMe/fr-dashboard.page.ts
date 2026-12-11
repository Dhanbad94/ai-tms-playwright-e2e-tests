import { Page, Locator, expect } from "@playwright/test";
import { TIMEOUTS } from "../../constants";

export type PickmeDashboardConfig = {
  /** The server turned the Pick Me UI on for this org (bell, list, map, create). */
  pickmeOn: boolean;
  /** The org is in PICKME_LEGACY_ORG_KEYS (Dismiss-only cards). */
  legacy: boolean;
};

/**
 * Live tracking page (/dashboard) of a Fixed Route org, the operator's Pick Me
 * surface.
 *
 * TMSLive: views/dashboard/continuous-dashboard.php, controllers/Dashboard.php
 * (index). The page renders the bell (#notificationBtn) and loads
 * pickup-notification.js, pickme-map.js and pickme-create.js only when
 * `pickme_on` = settings pickup_request == 1 OR pickme_enabled === '1'. The
 * same flag reaches the page as `metaData.pickme_create`, and
 * `metaData.pickme_legacy` marks a legacy org.
 *
 * Never wait for `networkidle` here: Google Maps keeps requesting.
 */
export class FrDashboardPage {
  readonly page: Page;
  readonly bellButton: Locator;
  readonly badgeCount: Locator;
  readonly requestsPopup: Locator;
  readonly activeTab: Locator;
  readonly historyTab: Locator;
  readonly createPickmeButton: Locator;
  readonly manageLink: Locator;
  readonly stopsLink: Locator;
  readonly routesLink: Locator;
  readonly pickmeScripts: Locator;
  readonly createPanel: Locator;
  /** Hidden <select>s of the Create form (value / options); pick with pickFromList() and the pickers. */
  readonly createRouteSelect: Locator;
  readonly createStopSelect: Locator;
  readonly createRoutePicker: Locator;
  readonly createStopPicker: Locator;
  readonly createStopError: Locator;
  readonly createAvailabilityNote: Locator;
  readonly createCloseButton: Locator;
  readonly banner: Locator;
  readonly bannerButton: Locator;
  readonly newRequestToast: Locator;
  readonly confirmBox: Locator;
  readonly assignPanel: Locator;
  readonly activeTabCount: Locator;
  readonly historyTabCount: Locator;

  constructor(page: Page) {
    this.page = page;
    // The bell's only accessible name is its icon's alt ("alert"); the id is stable.
    this.bellButton = page.locator("#notificationBtn");
    this.badgeCount = page.locator("#badgeCount");
    this.requestsPopup = page.locator("#notificationPopup");
    this.activeTab = this.requestsPopup.locator("#activeTab");
    this.historyTab = this.requestsPopup.locator("#historyTab");
    this.createPickmeButton = page.getByRole("button", { name: "Pick Me request" });
    this.manageLink = page.getByRole("link", { name: "Manage", exact: true });
    this.stopsLink = page.getByRole("link", { name: "Stops", exact: true });
    this.routesLink = page.getByRole("link", { name: "Routes", exact: true });
    // Create Pick Me Request panel (pickme-create.js). Submitting POSTs
    // web/dashboard/pickmeCreateRequest, which creates a request and texts the rider.
    this.createPanel = page.getByRole("dialog", { name: "Create Pick Me Request" });
    this.createRouteSelect = this.createPanel.locator("select.pmc-route");
    this.createStopSelect = this.createPanel.locator("select.pmc-stop");
    this.createRoutePicker = this.createPanel.getByRole("button", { name: "Route", exact: true });
    this.createStopPicker = this.createPanel.getByRole("button", { name: "On-demand stop", exact: true });
    this.createStopError = this.createPanel.locator(".pmc-err-stop");
    this.createAvailabilityNote = this.createPanel.locator(".pmc-avail");
    this.createCloseButton = this.createPanel.getByRole("button", { name: "Close" });
    this.pickmeScripts = page.locator('script[src*="pickup-notification.js"], script[src*="pickme-map.js"], script[src*="pickme-create.js"]');
    // pickme-map.js: "You've a New Pick Me Request · View Requests" over the map (needs the Google map).
    this.banner = page.locator(".pm-banner");
    this.bannerButton = this.banner.locator(".pm-banner-btn");
    // pickup-notification.js: the "New Ride Request" toast a socket frame raises.
    this.newRequestToast = page.locator("#toastNotification");
    // pickup-notification.js pickmeConfirm: the page's own yes / no dialog (Reject).
    this.confirmBox = page.locator(".pm-confirm-box");
    this.assignPanel = this.requestsPopup.locator(".assign-driver-panel");
    this.activeTabCount = this.activeTab.locator(".popup-tab-count");
    this.historyTabCount = this.historyTab.locator(".popup-tab-count");
  }

  /** Open the bell's request list (it reloads the requests from the server). */
  async openRequests(): Promise<void> {
    await this.bellButton.click();
    await expect(this.requestsPopup).toHaveClass(/\bshow\b/);
  }

  /** A request's card in the Active list (pickup-notification.js buildPickmeCardFr), by uid. */
  activeCard(uid: string): Locator {
    return this.requestsPopup.locator(`#activeTabContent .notification-item[data-uid="${uid}"]`);
  }

  /** A request's card in the History list, by its numeric id (history cards carry no uid). */
  historyCard(id: string | number): Locator {
    return this.requestsPopup.locator(`#historyTabContent .notification-item[data-notification-id="${id}"]`);
  }

  async showHistory(): Promise<void> {
    await this.historyTab.locator("a").click();
    await expect(this.historyTab).toHaveClass(/\bactive\b/);
  }

  async showActive(): Promise<void> {
    await this.activeTab.locator("a").click();
    await expect(this.activeTab).toHaveClass(/\bactive\b/);
  }

  /** Open the card's "..." menu and click Dismiss Request: the page asks "Reject this request?" (nothing sent yet). */
  async openReject(uid: string): Promise<void> {
    const card = this.activeCard(uid);
    // The "..." button toggles its menu, and the menu can still be open after the confirm box closed
    // (and the list may re-render meanwhile): open it only when it is shut, retrying until Reject shows.
    await expect(async () => {
      const open = await card.locator(".notification-menu").evaluate((el) => el.classList.contains("open"));
      if (!open) await card.locator(".notification-menu-btn").click({ timeout: 2_000 });
      await expect(card.locator(".dismiss-btn")).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: TIMEOUTS.NAVIGATION });
    await card.locator(".dismiss-btn").click();
    await expect(this.confirmBox).toBeVisible();
    await expect(this.confirmBox.locator(".pm-confirm-title")).toHaveText("Reject this request?");
  }

  /** Open the card's Assign panel and wait until the driver list (driver API pickme-drivers) replaced the skeleton. */
  async openAssign(uid: string): Promise<Locator> {
    await this.activeCard(uid).locator(".assign-btn").click();
    await expect(this.assignPanel).toBeVisible();
    await expect(this.assignPanel.locator(".pm-skel")).toHaveCount(0, { timeout: TIMEOUTS.NAVIGATION });
    return this.assignPanel.locator(".driver-row");
  }

  /**
   * Open the dashboard and wait until its inline config (metaData) exists.
   * Throws when the session is gone (landed on /login).
   */
  async goto(baseUrl: string): Promise<void> {
    // Staging: ~15s to first byte, ~28s to DOMContentLoaded (2026-12-04).
    await this.page.goto(`${baseUrl}/dashboard`, { waitUntil: "commit", timeout: TIMEOUTS.NAVIGATION });
    await this.page.waitForLoadState("domcontentloaded", { timeout: TIMEOUTS.NAVIGATION });
    if (/\/login\b/.test(this.page.url())) {
      throw new Error("Not signed in: /dashboard redirected to /login");
    }
    await expect(this.page).toHaveURL(/\/dashboard/);
    await this.page.waitForFunction(() => typeof (window as unknown as { metaData?: unknown }).metaData === "object", null, {
      timeout: TIMEOUTS.NAVIGATION,
    });
  }

  /**
   * The Pick Me flags the server rendered into the page. Throws when they are
   * missing or not booleans (not a Fixed Route dashboard, or the page changed),
   * so a guard built on it fails loudly instead of skipping.
   */
  async readPickmeConfig(): Promise<PickmeDashboardConfig> {
    const raw = await this.page.evaluate(() => {
      const meta = (window as unknown as { metaData?: Record<string, unknown> }).metaData;
      return meta ? { pickmeOn: meta["pickme_create"], legacy: meta["pickme_legacy"] } : null;
    });
    if (!raw || typeof raw.pickmeOn !== "boolean" || typeof raw.legacy !== "boolean") {
      throw new Error(`Dashboard has no Pick Me flags (metaData.pickme_create / pickme_legacy): ${JSON.stringify(raw)}`);
    }
    return { pickmeOn: raw.pickmeOn, legacy: raw.legacy };
  }

  /** Open the Create Pick Me Request panel from its header button (never submits). */
  async openCreatePanel(): Promise<void> {
    // pickme-create.js adds the button only after pickmeCreateOptions answers
    // (10-15 s on staging).
    await this.createPickmeButton.click({ timeout: TIMEOUTS.NAVIGATION });
    await expect(this.createPanel).toBeVisible();
  }

  /**
   * VINs of the shuttles the dashboard puts on a route (markerArray[].data.route).
   * Pass them to `holdShuttle(prefer)` so a driver holds a shuttle already on the
   * request's route: another route's shuttle makes ASSIGN ask "Change <shuttle>'s route?".
   */
  async shuttleVinsOnRoute(routeId: number | string): Promise<string[]> {
    await expect
      .poll(() => this.page.evaluate(() => Object.keys((window as unknown as { markerArray?: object }).markerArray ?? {}).length), { timeout: TIMEOUTS.NAVIGATION })
      .toBeGreaterThan(0);
    return this.page.evaluate((route) => {
      const markers = (window as unknown as { markerArray?: Record<string, { data?: { route?: unknown; vin?: unknown } }> }).markerArray ?? {};
      return Object.values(markers)
        .filter((m) => String(m.data?.route ?? "") === route && m.data?.vin)
        .map((m) => String(m.data?.vin));
    }, String(routeId));
  }
}
