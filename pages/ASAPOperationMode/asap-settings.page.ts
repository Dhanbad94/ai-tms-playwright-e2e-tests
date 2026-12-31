import { expect, type Locator, type Page } from "@playwright/test";
import { SettingsBasePage } from "../ASAP";

/**
 * Settings (/setting) as an org in ASAP Pickup mode sees it (Phase 6).
 *
 * App code (TMSLive staging-ecs, 2026-12-07):
 *   application/modules/web/views/profile/setting.php            (menu: which tabs a mode shows; Operation Hours)
 *   application/modules/web/views/profile/platform-setting.php   (Operation Settings)
 *   application/modules/web/views/profile/driver_settings.php    (Driver App, tutorial video per mode)
 *   application/modules/web/views/profile/guest-setting.php      (Rider App, Ride Request Field Settings)
 *   public/web/assets/js-v1/settingmap.js                        (Operation Hours saves)
 *
 * Menu rules (setting.php): on-demand without future booking (= ASAP) shows
 * Operation Settings, Operation Hours, Service Area Schedule and Escalations;
 * Stop Schedule needs future booking; Route Schedule and Shuttle Automation are
 * Fixed Route only.
 *
 * WARNING: many controls here SAVE ON CLICK, with no Update step (e.g. the
 * Operation Hours "Run 24/7" radio: onclick="OperationHours(1,1)" POSTs
 * update-operation-hours). Use blockWrites() in every test.
 */

export const ASAP_SETTINGS_TABS = [
  "Organization",
  "User Management",
  "Operation Settings",
  "Operation Hours",
  "Service Area Schedule",
  "Rider App",
  "Driver App",
  "Live Display",
  "Alerts",
  "Escalations",
  "WhatsApp Notification",
] as const;

/**
 * Tabs other modes have and ASAP must not show. Route Schedule and Shuttle
 * Automation panes are not rendered; the Stop Schedule pane is always rendered
 * (settings_stop_schedule.php) and only its menu link is gated, so it must stay hidden.
 */
export const NON_ASAP_TABS = [
  { name: "Stop Schedule", pane: "#settings_stop_schedule", why: "future booking only" },
  { name: "Route Schedule", pane: "#routeSchedule", why: "Fixed Route only" },
  { name: "Shuttle Automation", pane: "#automationOne", why: "Fixed Route only" },
] as const;

export const WEEK_DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

/** Reads the app sends over POST while showing Settings (not saves). */
export const SETTINGS_READ_POSTS = /\/web\/Stop_Schedule\/updateDayWiseStopSchedule$/;

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Telemetry and transport the page sends by itself. */
const BACKGROUND = /socket\.io|google|gstatic|NRJS|nr-data|newrelic|\/browser\/|mapUseLogs|getUserMata|checkUpdates|routeReset|jsErrorLog/;

export type SettingsTab = (typeof ASAP_SETTINGS_TABS)[number];

export class AsapSettingsPage {
  readonly page: Page;
  readonly base: SettingsBasePage;
  readonly menuLinks: Locator;

  // Operation Settings
  readonly operationPane: Locator;
  readonly pickupGroup: Locator;
  readonly locationGroup: Locator;
  readonly sharingGroup: Locator;
  readonly driverAssignment: Locator;
  readonly autoAssignToggle: Locator;
  /** The old "Coming soon for ASAP" note; gone since auto-assign came to ASAP (2026-12-15). */
  readonly autoAssignNote: Locator;
  readonly autoAssignAsapText: Locator;
  readonly capacityInput: Locator;

  // Operation Hours
  readonly hoursPane: Locator;
  readonly hoursModes: Locator;
  readonly run247: Locator;
  readonly customHours: Locator;
  readonly customBox: Locator;
  readonly dayRows: Locator;

  // Service Area Schedule
  readonly serviceAreaPane: Locator;

  // Rider App
  readonly riderPane: Locator;
  readonly requestFields: Locator;

  // Driver App
  readonly driverPane: Locator;
  readonly tutorialButton: Locator;
  readonly tutorialPlayer: Locator;
  readonly tutorialVideo: Locator;

  constructor(page: Page) {
    this.page = page;
    this.base = new SettingsBasePage(page);
    this.menuLinks = page.locator("#myTab a.menu-tab");

    // Two elements carry id="platformSetting"; the tab pane is the div.tab-pane one
    this.operationPane = page.locator("div.tab-pane#platformSetting");
    this.pickupGroup = this.operationPane.locator("input[name=pickupSetting]");
    this.locationGroup = this.operationPane.locator("input[name=locationSetting]");
    this.sharingGroup = this.operationPane.locator("input[name=sharingSetting]");
    // The Driver Assignment pair (values 0/1, enabled); a disabled capacity radio shares the name
    this.driverAssignment = this.operationPane.locator("input[name=driverSetting]:not([disabled])");
    this.autoAssignToggle = this.operationPane.locator("#autoAssignToggle");
    this.autoAssignNote = this.operationPane.getByText(/Coming soon for ASAP \(on-demand\) booking/);
    this.autoAssignAsapText = this.operationPane.getByText(/Match each new ASAP ride request to the best available driver/);
    this.capacityInput = this.operationPane.locator("#capacity_input");

    this.hoursPane = page.locator("#hours-of-operation");
    this.hoursModes = this.hoursPane.locator("input[name=operation-hour]");
    this.run247 = this.hoursPane.locator("#running");
    this.customHours = this.hoursPane.locator("#customHour");
    this.customBox = this.hoursPane.locator(".custom-operation-hour.radio-time-box");
    this.dayRows = this.hoursPane.locator(".time-box");

    this.serviceAreaPane = page.locator("#settings_service_area_schedule");

    this.riderPane = page.locator("#guests");
    this.requestFields = this.riderPane.locator("h4.rider-heading");

    this.driverPane = page.locator("#driver-setting");
    this.tutorialButton = this.driverPane.locator("#watchTutorialBtn");
    // watch-tutorial.js builds the player; the <video> has no size until it loads, so check the modal
    this.tutorialPlayer = page.locator("#tutorialPlayerModal.is-open");
    this.tutorialVideo = page.locator("#tutorialPlayerModal video");
  }

  /**
   * Abort every write the page tries (anything but GET/HEAD/OPTIONS, background traffic and
   * known reads) and record it. Call before goto().
   */
  async blockWrites(): Promise<() => string[]> {
    const attempts: string[] = [];
    await this.page.route("**/*", (route) => {
      const request = route.request();
      const url = request.url();
      if (READ_METHODS.has(request.method()) || BACKGROUND.test(url) || SETTINGS_READ_POSTS.test(new URL(url).pathname)) {
        return route.continue();
      }
      attempts.push(`${request.method()} ${new URL(url).pathname}`);
      return route.abort();
    });
    return () => [...attempts];
  }

  /**
   * setting.js picks the tab from the hash once, on document ready, so a
   * hash-only change on an open /setting page does nothing: leave the page first.
   */
  async goto(baseUrl: string, hash = ""): Promise<void> {
    if (hash && this.page.url().includes("/setting")) await this.page.goto("about:blank");
    await this.page.goto(`${baseUrl.replace(/\/$/, "")}/setting${hash}`, { waitUntil: "commit" });
    // /setting is heavy on staging (DOMContentLoaded can pass 45s). The tab handlers
    // (and the hash pick) attach on jQuery ready, so wait for that, with a longer budget.
    await this.page.waitForFunction(
      () => document.readyState !== "loading" && typeof (window as unknown as { jQuery?: unknown }).jQuery === "function",
      undefined,
      { timeout: 90_000 }
    );
    await expect(this.menuLinks.first()).toBeVisible({ timeout: 10_000 });
  }

  /**
   * True on the app version before auto-assign came to ASAP (staging got it
   * 2026-12-15; preprod still had the older one on 2026-12-31): Operation
   * Settings carries the "Coming soon for ASAP" note instead of the ASAP text.
   * Both are server-rendered, so call it any time after goto().
   */
  async isOlderBuild(): Promise<boolean> {
    return (await this.autoAssignNote.count()) > 0 && (await this.autoAssignAsapText.count()) === 0;
  }

  /** Visible menu tab names, in order. */
  async menuNames(): Promise<string[]> {
    return this.menuLinks.evaluateAll((els) =>
      els.filter((e) => (e as HTMLElement).offsetParent !== null).map((e) => (e.textContent ?? "").replace(/\s+/g, " ").trim())
    );
  }

  async open(tab: SettingsTab): Promise<void> {
    if (tab === "Live Display") {
      await this.page.locator("#myTab a.menu-tab[href='#live_display']").evaluate((el) => (el as HTMLElement).click());
    } else {
      await this.base.clickTab(tab as Parameters<SettingsBasePage["clickTab"]>[0]);
    }
  }

  /** Text of a radio's option (the span next to it), for the checked radio of a group. */
  async checkedOption(group: Locator): Promise<string> {
    return group.evaluateAll((els) => {
      const checked = els.find((e) => (e as HTMLInputElement).checked);
      const box = checked?.closest("label, .custom-control, .radio-box, li, div");
      return (box?.querySelector("span")?.textContent ?? "").replace(/\s+/g, " ").trim();
    });
  }

  /** Operation Hours day rows: [day, service label] in page order. */
  async days(): Promise<{ day: string; service: string; fromDisabled: boolean }[]> {
    return this.dayRows.evaluateAll((rows) =>
      rows.map((row) => ({
        day: (row.querySelector("p")?.textContent ?? "").trim(),
        service: (row.querySelector("#monday_service span")?.textContent ?? "").trim(),
        fromDisabled: (row.querySelector("#fromTime, .shuttle_time_from") as HTMLInputElement | null)?.disabled ?? true,
      }))
    );
  }
}
