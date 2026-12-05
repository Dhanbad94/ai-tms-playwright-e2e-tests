import { Page, Locator, expect } from "@playwright/test";
import { TIMEOUTS } from "../../constants";
import { openSettingsTab, readScheduledRouteIds, switchSettingsTab } from "./fr-settings-nav";
import { LiveSchedule, NO_SERVICE, parseLiveSchedules, ScheduleTime } from "./fr-schedule-time";

/** One Days row of the edit card: weekdays (1 = Mon ... 7 = Sun), every day, or one Specific Date (YYYY-MM-DD). */
export type CardRow = {
  days: number[] | "everyday" | { specificDate: string };
  /** Time slots; `{ noService: true }` picks "No Service" on From. */
  times: (ScheduleTime | { noService: true })[];
};

/** Answer of web/Ajax/updateRouteSchedule. */
export type ScheduleSaveResult = {
  status: boolean;
  message: string;
  data?: { schedules?: { id: string; route_id: string; schedule: string; model?: string }[]; fr_regen_failed?: boolean; route_id?: string };
};

/** An fr_trips row as fr-schedule/grouped returns it (only the fields tests read). */
export type GroupedTrip = { id: string; uid: string; kind: string; weekday: string; service_date: string; depart_time: string; state: string };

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
 * Form tests (fixture `frRouteSchedulePage`) block those endpoints
 * (`blockedWrites`) and never click Save or a delete confirmation. Only the
 * staging-only @crud spec saves and deletes, through `frScheduleEditor`, and
 * only temporary schedules on the reserved route (PICKME_TEMP_SCHEDULE_ROUTE).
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
  readonly clearAllButton: Locator;
  readonly addRowButton: Locator;
  readonly deleteModal: Locator;
  readonly deleteConfirmButton: Locator;
  readonly deleteCancelButton: Locator;
  readonly toast: Locator;
  readonly scheduleListTab: Locator;
  readonly tripTimesTab: Locator;
  readonly tripTimesRouteName: Locator;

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
    this.clearAllButton = this.card.locator(".clear_allBtn");
    this.addRowButton = this.card.locator(".add__rowBtn");

    this.deleteModal = page.locator("#delete__routeModal");
    this.deleteConfirmButton = this.deleteModal.getByRole("button", { name: "DELETE" });
    this.deleteCancelButton = this.deleteModal.getByRole("button", { name: "CANCEL" });
    // footerorg.js showSuccessToast / showErrorToast write into .toaster .tmsg.
    this.toast = page.locator(".toaster .tmsg");
    this.scheduleListTab = this.pane.locator('.rs-tab[data-rs-tab="rs-route-schedule"]');
    this.tripTimesTab = this.pane.locator('.rs-tab[data-rs-tab="rs-trip-times"]');
    this.tripTimesRouteName = this.pane.locator("#rsTt .rs-tt__route-txt");
  }

  async goto(baseUrl: string): Promise<void> {
    await openSettingsTab(this.page, baseUrl, this.routeScheduleTab, this.pane);
  }

  /** Switch to Route Schedule on a /setting page that is already open (no reload). */
  async show(): Promise<void> {
    await switchSettingsTab(this.routeScheduleTab, this.pane);
  }

  /** Route ids with a live Route Schedule (the page's metaData.schedules). */
  async readScheduledRouteIds(): Promise<number[]> {
    return readScheduledRouteIds(this.page);
  }

  /** The live schedules the page holds (metaData.schedules; the page refreshes it after a save / delete). */
  async readSchedules(): Promise<LiveSchedule[]> {
    const raw = await this.page.evaluate(() => {
      const meta = (window as unknown as { metaData?: { schedules?: unknown } }).metaData;
      return meta && Array.isArray(meta.schedules) ? meta.schedules : null;
    });
    if (!raw) throw new Error("Settings page has no metaData.schedules");
    return parseLiveSchedules(raw as { id: string; route_id: string; schedule: string; model?: string }[]);
  }

  /** A saved schedule's card in the list. */
  scheduleCard(scheduleId: number | string): Locator {
    return this.pane.locator(`.schedule-lists #schedule${scheduleId}`);
  }

  /** The five cells (Days, Date, From, To, Every) a card prints for each time slot. */
  async readCardCells(scheduleId: number | string): Promise<string[][]> {
    return this.scheduleCard(scheduleId)
      .locator(".routeinfoDetails")
      .evaluateAll((rows) => rows.map((row) => Array.from(row.querySelectorAll(":scope > p")).map((p) => (p.textContent || "").trim())));
  }

  /**
   * Trips the server generated for a route: fr-schedule/grouped, the read the
   * Trip Times tab makes (a POST that only reads; trips of deleted schedules
   * are left out).
   */
  async readGeneratedTrips(baseUrl: string, routeId: number): Promise<GroupedTrip[]> {
    const csrf = await this.page.evaluate(() => (window as unknown as { csrfToken?: string }).csrfToken ?? "");
    const response = await this.page.request.post(`${baseUrl}/fr-schedule/grouped`, {
      form: { route_id: String(routeId), csrf_token: csrf },
      headers: { "X-Requested-With": "XMLHttpRequest" },
      timeout: TIMEOUTS.NAVIGATION,
    });
    const body = await response.json();
    if (!body?.status) throw new Error(`fr-schedule/grouped refused route ${routeId}: ${JSON.stringify(body).slice(0, 200)}`);
    const flatten = (value: unknown): GroupedTrip[] => {
      if (Array.isArray(value)) return value.flatMap((v) => (v && typeof v === "object" && "uid" in v ? [v as GroupedTrip] : flatten(v)));
      if (value && typeof value === "object") return Object.values(value).flatMap(flatten);
      return [];
    };
    const meta = body.meta as Record<string, unknown>;
    const byId = new Map<string, GroupedTrip>();
    [...flatten(meta.weekly), ...flatten(meta.specific_dates), ...flatten(meta.date_ranges)].forEach((t) => byId.set(t.id, t));
    return [...byId.values()];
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

  // ---- Writing: the staging-only @crud spec only, through `frScheduleEditor` ----

  private timeRow(row: number, slot: number): Locator {
    return this.card.locator(`#time_row_${row}_${slot}`);
  }

  /** Tick a row's days (1 = Mon ... 7 = Sun) or Everyday, or pick one Specific Date (YYYY-MM-DD). */
  async pickRowDays(row: number, days: CardRow["days"]): Promise<void> {
    const box = this.card.locator(`#days_row_${row}`);
    await box.locator(".custom-select__trigger").first().click({ timeout: TIMEOUTS.NAVIGATION });
    // dispatchEvent: see pickEveryday (the open menu sits under the sticky tab bar).
    if (days === "everyday") {
      await box.locator(`label[for="everyday${row}"]`).dispatchEvent("click");
      await expect(box.locator(`#everyday${row}`)).toBeChecked();
      await this.page.keyboard.press("Escape");
      return;
    }
    if (Array.isArray(days)) {
      const ids = ["", "monday", "tuesday", "wednesday", "thursday", "friday", "sat", "sunday"];
      for (const day of days) {
        await box.locator(`label[for="${ids[day]}${row}"]`).dispatchEvent("click");
        await expect(box.locator(`#${ids[day]}${row}`)).toBeChecked();
      }
      await this.page.keyboard.press("Escape");
      return;
    }
    // Specific Date: the radio in the Days menu, then the jQuery UI calendar
    // (route-schedule.js rsSetDateMode; days before the browser's today are disabled).
    await box.locator(`label[for="date_specific${row}"]`).dispatchEvent("click");
    await this.page.keyboard.press("Escape");
    const [year, month, day] = days.specificDate.split("-").map(Number);
    await box.locator(".schedule_date").click();
    const calendar = this.page.locator("#ui-datepicker-div");
    await expect(calendar).toBeVisible();
    const cell = calendar
      .locator(`td[data-handler="selectDay"][data-month="${month - 1}"][data-year="${year}"] a`)
      .getByText(String(day), { exact: true });
    for (let i = 0; i < 3 && !(await cell.isVisible()); i++) {
      await calendar.locator(".ui-datepicker-next").click();
    }
    await cell.click();
    await expect(box.locator(".schedule_date")).toHaveValue(`${String(month).padStart(2, "0")}/${String(day).padStart(2, "0")}/${year}`);
  }

  /** Fill one time slot: From / To / every N minutes, or "No Service" from the From picker. */
  async fillSlot(row: number, slot: number, time: CardRow["times"][number]): Promise<void> {
    const box = this.timeRow(row, slot);
    const from = box.locator(".routeSchedule_from");
    if ("noService" in time) {
      await from.focus();
      await from.click();
      await this.page.locator(".ui-timepicker-wrapper.rs-timepicker:visible li.rs-none-option", { hasText: NO_SERVICE }).click();
      await expect(from).toHaveValue(NO_SERVICE);
      return;
    }
    await this.typeTime(from, time.from);
    await this.typeTime(box.locator(".routeSchedule_to"), time.to);
    const frequency = box.locator(".rs-freq__input");
    await frequency.fill(String(time.interval));
    await frequency.press("Tab");
  }

  /** Fill a card whose route is picked with rows, adding rows and time slots as needed. */
  async fillRows(rows: CardRow[]): Promise<void> {
    for (const [i, row] of rows.entries()) {
      const r = i + 1;
      if (r > 1) {
        await this.addRowButton.click();
        await expect(this.card.locator(`#days_row_${r}`)).toBeVisible();
      }
      await this.pickRowDays(r, row.days);
      for (const [j, time] of row.times.entries()) {
        const slot = j + 1;
        if (slot > 1) {
          await this.timeRow(r, slot - 1).locator(".add__timeBtn").click();
          await expect(this.timeRow(r, slot)).toBeVisible();
        }
        await this.fillSlot(r, slot, time);
      }
    }
    await expect(this.fieldErrors).toHaveCount(0);
  }

  /** Add a time slot after the row's last one and fill it. */
  async addSlot(row: number, time: CardRow["times"][number]): Promise<void> {
    const count = await this.card.locator(`#days_row_${row} .time-rows-box`).count();
    await this.timeRow(row, count).locator(".add__timeBtn").click();
    await expect(this.timeRow(row, count + 1)).toBeVisible();
    await this.fillSlot(row, count + 1, time);
  }

  /** Remove every time slot of a row but the first (their trash icons, last first). */
  async removeExtraSlots(row: number): Promise<void> {
    const slots = this.card.locator(`#days_row_${row} .time-rows-box`);
    for (let n = await slots.count(); n > 1; n--) {
      await slots.nth(n - 1).locator(".delete__btn").click();
      await expect(slots).toHaveCount(n - 1);
    }
  }

  /**
   * Click Save and wait for the save's answer. The page runs the
   * fr-schedule/validate pre-flight first and sends no save when it refuses;
   * this then times out, so check the field errors before calling it.
   */
  async save(): Promise<ScheduleSaveResult> {
    await expect(this.saveButton).toBeEnabled();
    const saved = this.page.waitForResponse((r) => /\/web\/Ajax\/updateRouteSchedule\b/.test(r.url()), { timeout: TIMEOUTS.NAVIGATION * 2 });
    await this.saveButton.click();
    return JSON.parse(await (await saved).text()) as ScheduleSaveResult;
  }

  /**
   * Open a card's "..." menu. route-schedule.js moves the open menu to <body>
   * (position: fixed, `.rs-action-menu`, owner card kept in its data) so the
   * list's scroll box can't clip it; it goes back when the menu closes.
   */
  private async openCardMenu(scheduleId: number | string): Promise<Locator> {
    await this.scheduleCard(scheduleId).locator(".route__actionBtn").click({ timeout: TIMEOUTS.NAVIGATION });
    const menu = this.page.locator("body > .dropdown-menu.rs-action-menu");
    await expect(menu).toBeVisible();
    return menu;
  }

  /** Open a saved schedule in the edit card (card menu > Edit Route Schedule). */
  async openEdit(scheduleId: number | string): Promise<void> {
    await (await this.openCardMenu(scheduleId)).locator(".edit-schedule").click();
    await expect(this.card).toBeVisible();
    await expect(this.card.locator(".rowScheduleIdValue")).toHaveValue(String(scheduleId));
  }

  /** Card menu > Delete: opens the "Delete Schedule" confirmation (nothing is deleted yet). */
  async openDelete(scheduleId: number | string): Promise<void> {
    await (await this.openCardMenu(scheduleId)).locator(".delete__cardItem").click();
    await expect(this.deleteModal).toBeVisible();
    await expect(this.deleteModal).toContainText("Are you sure you want to delete this schedule?");
  }

  /** Confirm the open delete dialog and wait for web/Ajax/routeScheduleStatus. */
  async confirmDelete(): Promise<{ status: boolean; message: string }> {
    const deleted = this.page.waitForResponse((r) => /\/web\/Ajax\/routeScheduleStatus\b/.test(r.url()), { timeout: TIMEOUTS.NAVIGATION });
    await this.deleteConfirmButton.click();
    const body = JSON.parse(await (await deleted).text());
    await expect(this.deleteModal).toBeHidden();
    return body;
  }

  /**
   * Start recording the page's toasts. The page has one shared toaster
   * (footerorg.js), and an earlier toast's own timer clears whatever text is
   * shown when it fires, so a toast can vanish before it is read. This wraps
   * the page's global showErrorToast / showSuccessToast so every message is
   * kept (the toast still shows as usual). Call again after a reload.
   */
  async recordToasts(): Promise<void> {
    await this.page.evaluate(() => {
      const w = window as unknown as Record<string, unknown> & { __pmToasts?: string[] };
      w.__pmToasts = [];
      for (const name of ["showErrorToast", "showSuccessToast"]) {
        const original = w[name] as ((...args: unknown[]) => unknown) | undefined;
        if (typeof original !== "function" || (original as { __pmWrapped?: boolean }).__pmWrapped) continue;
        const wrapped = (...args: unknown[]) => {
          w.__pmToasts!.push(String(args[0]));
          return original(...args);
        };
        (wrapped as { __pmWrapped?: boolean }).__pmWrapped = true;
        w[name] = wrapped;
      }
    });
  }

  /** Toast messages shown since recordToasts(). */
  async recordedToasts(): Promise<string[]> {
    return this.page.evaluate(() => [...((window as unknown as { __pmToasts?: string[] }).__pmToasts ?? [])]);
  }

  /** Back from Trip Times (where the page lands after a save) to the schedule list. */
  async showScheduleList(): Promise<void> {
    await this.scheduleListTab.click();
    await expect(this.scheduleListTab).toHaveAttribute("aria-selected", "true");
  }
}
