import { Page, Locator, expect } from "@playwright/test";
import { TIMEOUTS } from "../../constants";
import { openSettingsTab, readScheduledRouteIds, switchSettingsTab } from "./fr-settings-nav";

/** Accessible-name patterns of the radios on the FR Operation Settings pane. */
const OPTION = {
  fixedRoute: /^Fixed Route/,
  onDemand: /^On-Demand/,
  anyTime: /^Any time/,
  perSchedule: /^As per Route Schedule/,
  operatorOnly: /^Operator Assignment Only/,
  driverSelf: /^Driver Self-Assignment/,
} as const;

export type FrOperationState = {
  /** The FR pane is shown with "Fixed Route" selected (operation_mode = 1). */
  isFixedRoute: boolean;
  /** Pick Me Requests switch as the page shows it (a missing key shows Enabled). */
  pickmeEnabled: boolean;
  /** Request availability: "any" | "schedule" ("" when none is checked). */
  availability: string;
  /** Driver Assignment: "driver" | "operator" ("" when none is checked). */
  assignment: string;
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

  readonly assignmentPanel: Locator;
  readonly operatorOnlyRadio: Locator;
  readonly driverSelfRadio: Locator;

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
    this.pickmeStopsPill = this.pickmePanel.locator(".fr-ops-stop .fr-ops-pill");
    this.pickmeStopsHelp = this.pickmePanel.locator(".fr-ops-stop .help-block");
    this.pickmeStopChips = this.pickmePanel.locator(".fr-ops-stop-names li");
    this.manageOnRoutesLink = this.pickmePanel.getByRole("link", { name: /Manage on routes/ });
    this.anyTimeRadio = this.pickmePanel.getByRole("radio", { name: OPTION.anyTime });
    this.perScheduleRadio = this.pickmePanel.getByRole("radio", { name: OPTION.perSchedule });
    this.noScheduleTag = this.pickmePanel.locator(".fr-ops-tag-warn");
    this.noScheduleWarning = this.pickmePanel.locator("#frPickmeNoSchedule");

    this.assignmentPanel = this.panel("Driver Assignment");
    this.operatorOnlyRadio = this.assignmentPanel.getByRole("radio", { name: OPTION.operatorOnly });
    this.driverSelfRadio = this.assignmentPanel.getByRole("radio", { name: OPTION.driverSelf });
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

  /** WRITES: Driver Assignment (pickme_assignment). */
  async setAssignment(value: "driver" | "operator"): Promise<void> {
    const radio = value === "driver" ? this.driverSelfRadio : this.operatorOnlyRadio;
    if (await radio.isChecked()) return;
    await this.saveVia("pickme_assignment", () => radio.check({ force: true }));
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
      return { isFixedRoute: false, pickmeEnabled: false, availability: "", assignment: "" };
    }
    const checkedValue = (name: string) =>
      this.frPane.locator(`input[name="${name}"]:checked`).evaluateAll((els) => (els[0] as HTMLInputElement | undefined)?.value ?? "");
    return {
      isFixedRoute: await this.fixedRouteRadio.isChecked(),
      pickmeEnabled: await this.pickmeSwitch.isChecked(),
      availability: await checkedValue("frPickmeAvailability"),
      assignment: await checkedValue("frPickmeAssignment"),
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
