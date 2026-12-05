import { Page, Locator, expect } from "@playwright/test";
import { TIMEOUTS } from "../../constants";
import { openSettingsTab, readScheduledRouteIds } from "./fr-settings-nav";

/**
 * Settings > Route Schedule for a Fixed Route org.
 *
 * TMSLive: views/profile/settings_routeschedule.php, js-v1/route-schedule.js and
 * the route-schedule handlers in js-v1/settingmap.js (validateScheduleRule,
 * isNewSlotValid). Writes, all POST:
 * - web/Ajax/updateRouteSchedule: Save (after a fr-schedule/validate pre-flight)
 * - web/Ajax/routeScheduleStatus: delete (action 3, from #delete__routeModal)
 * - web/Ajax/sortSchedules: drag to reorder
 * - fr-schedule/*: trip edits, travel times (Trip Times tab)
 * Tests that use the form block those endpoints (fixture `blockedWrites`) and
 * never click Save or a delete confirmation.
 *
 * The edit card is two-step: only the route picker shows until a route is
 * picked (the card gets `.has-route`). Save stays disabled until every field
 * is answered and valid. Field errors are `.error.show` under the field.
 */
export class FrRouteSchedulePage {
  readonly page: Page;
  readonly routeScheduleTab: Locator;
  readonly pane: Locator;
  readonly emptyState: Locator;
  readonly createScheduleButton: Locator;
  readonly addScheduleButton: Locator;
  readonly scheduleCards: Locator;

  readonly card: Locator;
  readonly routeTrigger: Locator;
  readonly routeLabel: Locator;
  readonly routeOptions: Locator;
  readonly daysTrigger: Locator;
  readonly everydayOption: Locator;
  readonly fromInput: Locator;
  readonly toInput: Locator;
  readonly frequencyInput: Locator;
  readonly saveButton: Locator;
  readonly discardButton: Locator;
  readonly fieldErrors: Locator;

  constructor(page: Page) {
    this.page = page;
    this.routeScheduleTab = page.getByRole("tab", { name: /^\s*Route Schedule\s*$/ }).first();
    this.pane = page.locator('[role="tabpanel"]#routeSchedule');
    this.emptyState = this.pane.getByRole("heading", { name: "No Route Schedule Added" });
    this.createScheduleButton = this.pane.locator("#create-new-route");
    this.addScheduleButton = this.pane.locator(".add_route_btn");
    // One card per saved schedule (the blank edit card is not one of them).
    this.scheduleCards = this.pane.locator(".schedule-lists .routeSchedule__infoBox[alt]");

    this.card = this.pane.locator("#schedule-edit-mode");
    this.routeTrigger = this.card.locator(".routeSchedule_select .custom-select__trigger");
    this.routeLabel = this.card.locator(".schedule_route");
    this.routeOptions = this.card.locator(".routeSchedule_select .custom-options .option");
    this.daysTrigger = this.card.locator("#days_row_1 .custom-select__trigger").first();
    this.everydayOption = this.card.locator('label[for="everyday1"]');
    this.fromInput = this.card.locator("#time_row_1_1 .routeSchedule_from");
    this.toInput = this.card.locator("#time_row_1_1 .routeSchedule_to");
    this.frequencyInput = this.card.getByLabel("Shuttles depart every, in minutes").first();
    this.saveButton = this.card.getByRole("button", { name: "Save" });
    this.discardButton = this.card.locator(".discard__card");
    this.fieldErrors = this.card.locator(".error.show");
  }

  async goto(baseUrl: string): Promise<void> {
    await openSettingsTab(this.page, baseUrl, this.routeScheduleTab, this.pane);
  }

  /** Route ids with a live Route Schedule (the page's metaData.schedules). */
  async readScheduledRouteIds(): Promise<number[]> {
    return readScheduledRouteIds(this.page);
  }

  // Staging under load: the Settings page keeps laying out (and running its
  // own scripts) for a while after the pane shows, so the card's controls get
  // the navigation timeout instead of the 10 s action timeout.

  /** Open a blank schedule card from the empty state or the "+ Add Schedule" bar. */
  async openNewSchedule(): Promise<void> {
    if (await this.createScheduleButton.isVisible()) {
      await this.createScheduleButton.click({ timeout: TIMEOUTS.NAVIGATION });
    } else {
      await this.addScheduleButton.click({ timeout: TIMEOUTS.NAVIGATION });
    }
    await expect(this.card).toBeVisible();
  }

  /** Pick a route in the card's route dropdown, by route id. */
  async pickRoute(routeId: number | string): Promise<void> {
    await this.routeTrigger.click({ timeout: TIMEOUTS.NAVIGATION });
    await this.routeOptions.and(this.page.locator(`[data-value="${routeId}"]`)).click();
    await expect(this.routeLabel).toHaveAttribute("data-value", String(routeId));
  }

  async pickEveryday(): Promise<void> {
    await this.daysTrigger.click({ timeout: TIMEOUTS.NAVIGATION });
    // At 1280x720 the open Days menu sits under the sticky tab bar, which takes
    // the pointer; the label's own click event ticks the box the same way.
    await this.everydayOption.dispatchEvent("click");
    await expect(this.card.locator("#everyday1")).toBeChecked();
    await this.page.keyboard.press("Escape");
  }

  /** Type into a time field and leave it (the page validates on change). */
  async typeTime(field: Locator, value: string): Promise<void> {
    // focus, not click: the page listens to "click focusin" alike, and a click
    // can land on the sticky header at 1280x720.
    await field.focus();
    await field.fill(value);
    await field.press("Tab");
  }

  async setFrequency(minutes: string): Promise<void> {
    await this.frequencyInput.fill(minutes);
    await this.frequencyInput.press("Tab");
  }
}
