import { Page, Locator, expect } from "@playwright/test";
import { TIMEOUTS } from "../../constants";
import { openSettingsTab, readScheduledRouteIds, switchSettingsTab } from "./fr-settings-nav";

/** Accessible-name patterns of the radios on the FR Operation Settings pane. */
const OPTION = {
  fixedRoute: /^Fixed Route/,
  onDemand: /^On-Demand/,
  anyTime: /^Any time/,
  perSchedule: /^As per Route Schedule/,
} as const;

export type FrOperationState = {
  /**
   * The org is in Fixed Route mode (operation_mode = 1): the FR pane is shown.
   * Since TMSLive's 2026-12-11 staging Settings redesign there is no Mode of
   * Operation panel; while one exists, its Fixed Route radio must be checked.
   */
  isFixedRoute: boolean;
  /** Pick Me Requests switch as the page shows it (a missing key shows Enabled). */
  pickmeEnabled: boolean;
  /** Request availability: "any" | "schedule" ("" when none is checked). */
  availability: string;
};

/**
 * Settings > Operation Settings for a Fixed Route org.
 *
 * TMSLive: application/modules/web/views/profile/fr-operation-setting.php and
 * public/web/assets/js-v1/fr-operation-setting.js. The pane replaces the
 * On-Demand pickup-mode pane (platform-setting.php) when operation_mode is not
 * ONDEMAND. Every radio and the Pick Me switch SAVE ON CHANGE
 * (POST web/Ajax/updateGlobalSettings); read-only tests must never change them.
 *
 * The Mode of Operation panel (Fixed Route / On-Demand radios, "Admin
 * controlled") is gone from staging since the 2026-12-11 Settings redesign
 * (left menu grouped into Operation Setup / App Configuration / Notifications);
 * the FR pane itself still renders only for a Fixed Route org. The mode
 * locators stay so tests can prove the panel is gone (PM-SET-004).
 *
 * The Driver Assignment panel (pickme_assignment) was removed by design in
 * TMSLive f758d385 (2026-12-07): drivers accept in the Driver App and
 * operators assign, with no setting. `assignmentPanel` stays only so tests can
 * prove it is gone; the server still validates the key (Ajax.php).
 *
 * This page object does not extend SettingsBasePage on purpose: its
 * ensureAuthenticated() re-logs in with the ASAP org's Manager, which would
 * silently switch a Pick Me session to the wrong org.
 */
export class FrOperationSettingsPage {
  readonly page: Page;
  readonly operationSettingsTab: Locator;
  readonly operationPane: Locator;
  readonly frPane: Locator;
  readonly saveState: Locator;

  readonly modePanel: Locator;
  readonly modeBadge: Locator;
  readonly fixedRouteRadio: Locator;
  readonly onDemandRadio: Locator;
  readonly onDemandCard: Locator;
  readonly fixedRouteCard: Locator;
  readonly contactSupportLink: Locator;

  readonly pickmePanel: Locator;
  readonly pickmeSwitch: Locator;
  readonly pickmeSwitchText: Locator;
  readonly pickmeBody: Locator;
  readonly pickmeStopsPill: Locator;
  readonly pickmeStopsHelp: Locator;
  readonly pickmeStopChips: Locator;
  readonly manageOnRoutesLink: Locator;
  readonly anyTimeRadio: Locator;
  readonly perScheduleRadio: Locator;
  readonly noScheduleTag: Locator;
  readonly noScheduleWarning: Locator;

  /** Removed by design (2026-12-07); kept to assert it stays gone. */
  readonly assignmentPanel: Locator;

  constructor(page: Page) {
    this.page = page;
    this.operationSettingsTab = page.getByRole("tab", { name: /^\s*Operation Settings\s*$/i });
    // Two elements share id="platformSetting"; the tab pane is the role="tabpanel" one.
    this.operationPane = page.locator('[role="tabpanel"]#platformSetting');
    this.frPane = page.locator("#frOperationSettings");
    this.saveState = this.frPane.locator("#frSaveState");

    this.modePanel = this.panel("Mode of Operation");
    this.modeBadge = this.modePanel.locator(".fr-ops-badge");
    this.fixedRouteRadio = this.modePanel.getByRole("radio", { name: OPTION.fixedRoute });
    this.onDemandRadio = this.modePanel.getByRole("radio", { name: OPTION.onDemand });
    this.fixedRouteCard = this.modePanel.locator("label.fr-ops-card").filter({ has: page.getByRole("radio", { name: OPTION.fixedRoute }) });
    this.onDemandCard = this.modePanel.locator("label.fr-ops-card").filter({ has: page.getByRole("radio", { name: OPTION.onDemand }) });
    this.contactSupportLink = this.modePanel.getByRole("link", { name: "Contact TrackMyShuttle Support" });

    this.pickmePanel = this.panel("Pick Me Requests");
    // The switch's <input> is styled away behind its <label>; read it by id.
    this.pickmeSwitch = this.pickmePanel.locator("#frPickmeEnabled");
    this.pickmeSwitchText = this.pickmePanel.locator(".fr-ops-toggle-text");
    this.pickmeBody = this.pickmePanel.locator(".fr-ops-pickme-body");
    // Not the "Maximum riders per request" row (.fr-ops-stop.fr-ops-riders, TMSLive 3fa34edf60, 2026-12-08), which shares the classes.
    this.pickmeStopsPill = this.pickmePanel.locator(".fr-ops-stop:not(.fr-ops-riders) .fr-ops-pill");
    this.pickmeStopsHelp = this.pickmePanel.locator(".fr-ops-stop:not(.fr-ops-riders) .help-block");
    this.pickmeStopChips = this.pickmePanel.locator(".fr-ops-stop-names li");
    this.manageOnRoutesLink = this.pickmePanel.getByRole("link", { name: /Manage on routes/ });
    this.anyTimeRadio = this.pickmePanel.getByRole("radio", { name: OPTION.anyTime });
    this.perScheduleRadio = this.pickmePanel.getByRole("radio", { name: OPTION.perSchedule });
    this.noScheduleTag = this.pickmePanel.locator(".fr-ops-tag-warn");
    this.noScheduleWarning = this.pickmePanel.locator("#frPickmeNoSchedule");

    this.assignmentPanel = this.panel("Driver Assignment");
  }

  /** One accordion panel of the FR pane, found by its heading. */
  private panel(heading: string): Locator {
    return this.frPane
      .locator(".panel")
      .filter({ has: this.page.getByRole("heading", { name: heading, exact: true }) });
  }

  /**
   * Open Settings on the Operation Settings tab. Throws when the session is
   * gone (landed on /login) instead of logging in as anyone.
   */
  async goto(baseUrl: string): Promise<void> {
    await openSettingsTab(this.page, baseUrl, this.operationSettingsTab, this.operationPane);
  }

  /** Switch to Operation Settings on a /setting page that is already open (no reload). */
  async show(): Promise<void> {
    await switchSettingsTab(this.operationSettingsTab, this.operationPane);
  }

  /** Route ids with a live Route Schedule (the page's metaData.schedules). */
  async readScheduledRouteIds(): Promise<number[]> {
    return readScheduledRouteIds(this.page);
  }

  /**
   * WRITES: change one control that saves on change
   * (fr-operation-setting.js → POST web/Ajax/updateGlobalSettings with `key`).
   * Only the staging-only @crud specs call the setters below, and they restore
   * the previous value afterwards. Resolves once the server accepted the change
   * and the header reads "All changes saved".
   */
  private async saveVia(key: string, change: () => Promise<void>): Promise<void> {
    const saved = this.page.waitForResponse(
      (r) => /\/web\/Ajax\/updateGlobalSettings\b/.test(r.url()) && new URLSearchParams(r.request().postData() || "").get("key") === key,
      { timeout: TIMEOUTS.NAVIGATION },
    );
    await change();
    const body = JSON.parse(await (await saved).text());
    if (!body?.status) throw new Error(`Setting "${key}" was not saved: ${JSON.stringify(body).slice(0, 200)}`);
    await expect(this.saveState).toHaveText("All changes saved");
  }

  /** WRITES: Request availability (pickme_availability). */
  async setAvailability(value: "any" | "schedule"): Promise<void> {
    const radio = value === "any" ? this.anyTimeRadio : this.perScheduleRadio;
    if (await radio.isChecked()) return;
    // The radio input is styled away behind its card label.
    await this.saveVia("pickme_availability", () => radio.check({ force: true }));
    await expect(radio).toBeChecked();
  }

  /** WRITES: the Pick Me Requests switch (pickme_enabled). */
  async setPickmeEnabled(on: boolean): Promise<void> {
    if ((await this.pickmeSwitch.isChecked()) === on) return;
    // The switch's input is styled away behind its label.
    await this.saveVia("pickme_enabled", () => (on ? this.pickmeSwitch.check({ force: true }) : this.pickmeSwitch.uncheck({ force: true })));
    await expect(this.pickmeSwitchText).toHaveText(on ? "Enabled" : "Disabled");
  }

  /** True when the Fixed Route pane is shown at all (false for the On-Demand pane). */
  async hasFixedRoutePane(): Promise<boolean> {
    return (await this.frPane.count()) > 0;
  }

  /** The values the pane shows. Call after goto(). */
  async readState(): Promise<FrOperationState> {
    if (!(await this.hasFixedRoutePane())) {
      return { isFixedRoute: false, pickmeEnabled: false, availability: "" };
    }
    const checkedValue = (name: string) =>
      this.frPane.locator(`input[name="${name}"]:checked`).evaluateAll((els) => (els[0] as HTMLInputElement | undefined)?.value ?? "");
    // No Mode of Operation panel (staging since 2026-12-11): the FR pane alone says Fixed Route.
    const modeRadios = await this.fixedRouteRadio.count();
    return {
      isFixedRoute: modeRadios === 0 ? true : await this.fixedRouteRadio.isChecked(),
      pickmeEnabled: await this.pickmeSwitch.isChecked(),
      availability: await checkedValue("frPickmeAvailability"),
    };
  }

  /**
   * The "Pick Me stops" pill, e.g. "3 stops · 2 routes", as numbers.
   * Returns null when the text doesn't have that shape.
   */
  async readStopsSummary(): Promise<{ text: string; stops: number; routes: number } | null> {
    const text = ((await this.pickmeStopsPill.textContent()) || "").replace(/\s+/g, " ").trim();
    const match = text.match(/^(\d+) stops? · (\d+) routes?$/);
    return match ? { text, stops: Number(match[1]), routes: Number(match[2]) } : null;
  }
}
