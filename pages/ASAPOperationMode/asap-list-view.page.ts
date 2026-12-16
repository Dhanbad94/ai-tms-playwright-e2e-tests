import { expect, type Download, type Locator, type Page } from "@playwright/test";
import { TIMEOUTS } from "../../constants";

/**
 * List view of the ASAP Dispatch page (/dashboard, "List" in the view switch).
 *
 * App code (for when a selector breaks):
 *   application/modules/web/views/dashboard/ondemand-listview.php
 *   public/web/assets/js-v1/ondemand-listview.js         (filters, sort, group, dates, export dialog)
 *   public/web/assets/js-v1/ondemand-listview-export.js  (CSV / XLSX / PDF writers, all in the browser)
 *   public/web/assets/js-v1/ondemand-listview-board.js   (Timeline / By stop boards)
 *
 * Facts the tests rely on (read from the app's JS, 2026-12-05):
 * - Every request is a `tr.ol-row` carrying its data as attributes (data-tab,
 *   data-outcome, data-riders, data-ada, data-pick-stop, data-driver-name,
 *   data-ended-at, ...) plus `data-export`, the JSON record the Export dialog
 *   writes. Filtered-out rows get `.ol-hidden`. Tests check what the list shows
 *   against those attributes, so they hold for whatever data the shared org has.
 * - Filters, sort, search and Group are client-side. Group and the board are
 *   remembered in localStorage (odListGroup, odListBoard); filters are not.
 * - Today is the live list. Yesterday / Last 7 days / Custom load rows with
 *   POST web/Ajax/exportDispatchRange (a read) for every tab, plus
 *   POST web/Ajax/odBoardTrips (a read) for the boards.
 * - Export is only on the Completed tab. The file is built in the browser and
 *   downloaded (CSV with BOM + CRLF, XLSX, PDF); nothing is sent to the server
 *   unless the dialog's date range is changed (exportDispatchRange again).
 * - Checkboxes and radios (filters, export scope and columns) are visually
 *   hidden inputs moved off-screen; users click their <label>. setChecked()
 *   clicks the label and checks the input's state.
 * - The rider-count chips exist only in the New Requests filter panel.
 * - Export dates and the file name use the BROWSER clock (playwright.config:
 *   America/New_York); the list's "Today" is the org's day.
 */

export type ListTab = "new" | "progress" | "completed";
export type ListBoard = "list" | "time" | "stops";
export type ListGroup = "none" | "driver" | "stop";
export type ListDate = "today" | "yesterday" | "week" | "custom";
export type ExportFormat = "csv" | "xlsx" | "pdf";
/** "Selected rows only" was removed on 2026-12-15. */
export type ExportScope = "filtered" | "all";
export type ExportColumn = "time" | "rider" | "room" | "route" | "flight" | "driver" | "status" | "phone";

/** Requests the List view reads with a POST; none of them changes data. */
export const LIST_READ_POSTS = /\/web\/Ajax\/(exportDispatchRange|odBoardTrips)(\?|$)/;

/** Header cells the Export dialog writes for each column (EXPORT_COLS in the app). */
export const EXPORT_HEADERS: Record<ExportColumn, string[]> = {
  time: ["Requested"],
  rider: ["Rider", "Riders"],
  room: ["Room", "Bags", "Notes"],
  route: ["Pick-up", "Drop-off"],
  flight: ["Flight", "Flight time"],
  driver: ["Driver", "Shuttle"],
  status: ["Status", "Status details", "Pick-up time", "Drop-off time"],
  phone: ["Phone"],
};
export const EXPORT_ORDER: ExportColumn[] = ["time", "rider", "room", "route", "flight", "driver", "status", "phone"];
export const EXPORT_MAX_DAYS = 31;

/** Row attributes, as read by rowData(). */
export type ListRow = {
  id: string;
  outcome: string;
  outcomeGroup: string;
  riders: number;
  ada: boolean;
  crew: boolean;
  hasFlight: boolean;
  hasNotes: boolean;
  pickStop: string;
  pickName: string;
  dropStop: string;
  driverName: string;
  created: number;
  endedAt: number;
  record: Record<string, string>;
};

export class AsapListViewPage {
  readonly page: Page;
  readonly root: Locator;
  readonly search: Locator;
  readonly searchClear: Locator;
  readonly shareButton: Locator;
  readonly createButton: Locator;

  readonly filterButton: Locator;
  readonly filterBadge: Locator;
  readonly filterPanel: Locator;

  readonly sortButton: Locator;
  readonly sortPanel: Locator;
  readonly groupButton: Locator;
  readonly groupRows: Locator;

  /** The date chips (#olDates); hidden for ASAP orgs, whose lists are the last EXPIREDIN hours. */
  readonly dateChips: Locator;
  readonly dateLabel: Locator;
  readonly datePop: Locator;
  readonly board: Locator;

  readonly exportButton: Locator;
  readonly exportDialog: Locator;
  readonly exportSubtitle: Locator;
  readonly exportRange: Locator;
  readonly exportRangeChange: Locator;
  readonly exportRangeEditor: Locator;
  readonly exportFrom: Locator;
  readonly exportTo: Locator;
  readonly exportRangeApply: Locator;
  readonly exportRangeMessage: Locator;
  readonly exportFileName: Locator;
  readonly exportGo: Locator;
  readonly exportCancel: Locator;
  readonly exportClose: Locator;
  readonly toast: Locator;

  constructor(page: Page) {
    this.page = page;
    this.root = page.locator("#odListView");
    this.search = page.locator("#olSearch");
    this.searchClear = page.locator("#olSearchClear");
    this.shareButton = page.locator("#olShare");
    this.createButton = page.locator("#olCreate");

    this.filterButton = page.locator("#olFilterBtn");
    this.filterBadge = page.locator("#olFilterBadge");
    // One panel per tab; only the current tab's panel is shown
    this.filterPanel = page.locator("#olFilterWrap .ol-filter-panel").filter({ visible: true });

    this.sortButton = page.locator("#olSortBtn");
    this.sortPanel = page.locator("#olSortPanel");
    this.groupButton = page.locator("#olGroupBtn");
    this.groupRows = this.root.locator("tr.ol-group-row").filter({ visible: true });

    this.dateChips = page.locator("#olDates");
    this.dateLabel = page.locator("#olDateLabel");
    this.datePop = page.locator("#olDatePop");
    this.board = page.locator("#olBoard");

    this.exportButton = page.locator("#olExport");
    this.exportDialog = page.locator("#olExportModal");
    this.exportSubtitle = page.locator("#olxSub");
    this.exportRange = page.locator("#olxRange");
    this.exportRangeChange = page.locator("#olxChange");
    this.exportRangeEditor = page.locator("#olxDates");
    this.exportFrom = page.locator("#olxFrom");
    this.exportTo = page.locator("#olxTo");
    this.exportRangeApply = page.locator("#olxRangeApply");
    this.exportRangeMessage = page.locator("#olxRangeMsg");
    this.exportFileName = page.locator("#olxFile");
    this.exportGo = page.locator("#olxGo");
    this.exportCancel = this.exportDialog.locator("button[data-olx-close]").filter({ hasText: "Cancel" });
    this.exportClose = this.exportDialog.locator("button[data-olx-close]").filter({ hasText: "×" });
    this.toast = page.locator(".toaster .tmsg");
  }

  // ------------------------------------------------------------------ styled checkboxes

  /** Tick or untick a visually hidden checkbox / radio by clicking its label, as a user does. */
  async setChecked(input: Locator, on: boolean): Promise<void> {
    if ((await input.isChecked()) !== on) {
      await input.locator("xpath=ancestor::label[1]").click();
    }
    if (on) await expect(input).toBeChecked();
    else await expect(input).not.toBeChecked();
  }

  // ------------------------------------------------------------------ tabs, rows

  tab(tab: ListTab): Locator {
    return this.root.locator(`li.ol-tab[data-ol-tab="${tab}"]`);
  }

  /** Header cells of the current tab's table. */
  get columnHeaders(): Locator {
    return this.root.locator("table.ol-table").filter({ visible: true }).locator("thead th");
  }

  /** Rows shown for a tab (filtered-out rows are hidden). */
  rows(tab: ListTab): Locator {
    return this.root.locator(`tr.ol-row[data-tab="${tab}"]`).filter({ visible: true });
  }

  /** Every row of a tab, shown or filtered out. */
  allRows(tab: ListTab): Locator {
    return this.root.locator(`tr.ol-row[data-tab="${tab}"]`);
  }

  emptyState(tab: ListTab): Locator {
    return this.root.locator(`.ol-empty[data-ol-empty="${tab}"]`);
  }

  async selectTab(tab: ListTab): Promise<void> {
    await this.tab(tab).click();
    await expect(this.tab(tab)).toHaveClass(/\bactive\b/);
  }

  /** Attributes of each row the locator matches, in DOM (display) order. */
  async rowData(rows: Locator): Promise<ListRow[]> {
    return rows.evaluateAll((els) =>
      els.map((el) => {
        const a = (k: string) => el.getAttribute(k) ?? "";
        let record: Record<string, string> = {};
        try {
          record = JSON.parse(a("data-export") || "{}");
        } catch {
          record = {};
        }
        return {
          id: a("data-id"),
          outcome: a("data-outcome"),
          outcomeGroup: a("data-outcome-group"),
          riders: Number(a("data-riders")) || 0,
          ada: a("data-ada") === "1",
          crew: a("data-crew") === "1",
          hasFlight: a("data-has-flight") === "1",
          hasNotes: a("data-has-notes") === "1",
          pickStop: a("data-pick-stop"),
          pickName: a("data-pick-name"),
          dropStop: a("data-drop-stop"),
          driverName: a("data-driver-name"),
          created: Number(a("data-created")) || 0,
          endedAt: Number(a("data-ended-at")) || 0,
          record,
        };
      })
    );
  }

  // ------------------------------------------------------------------ boards

  boardButton(board: ListBoard): Locator {
    return this.root.locator(`button.ol-vs-btn[data-ol-board="${board}"]`);
  }

  async selectBoard(board: ListBoard): Promise<void> {
    await this.boardButton(board).click();
    await expect(this.boardButton(board)).toHaveClass(/\bactive\b/);
  }

  // ------------------------------------------------------------------ search

  async searchFor(text: string): Promise<void> {
    await this.search.fill("");
    await this.search.pressSequentially(text);
  }

  // ------------------------------------------------------------------ filters

  async openFilters(): Promise<void> {
    if (!(await this.filterPanel.isVisible())) await this.filterButton.click();
    await expect(this.filterPanel).toBeVisible();
  }

  filterCheckbox(kind: "status" | "need", value: string): Locator {
    return this.filterPanel.locator(`input[data-olf="${kind}"][value="${value}"]`);
  }

  /** Rider-count chip (New Requests panel only). */
  ridersChip(range: "any" | "1-2" | "3-4" | "5+"): Locator {
    return this.filterPanel.locator(`button[data-olf-riders="${range}"]`);
  }

  async setFilter(kind: "status" | "need", value: string, on = true): Promise<void> {
    await this.setChecked(this.filterCheckbox(kind, value), on);
  }

  /** Values of the status checkboxes in the open panel. */
  async filterStatuses(): Promise<string[]> {
    return this.filterPanel.locator('input[data-olf="status"]').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  }

  /** The bootstrap-select of a picker in the open filter panel (pick, drop, driver, shuttle). */
  filterSelect(kind: "pick" | "drop" | "driver" | "shuttle"): Locator {
    return this.filterPanel.locator(`select[data-olf-sel="${kind}"]`);
  }

  /** Options of a filter picker as { value, text }, without the "All ..." option. */
  async filterOptions(kind: "pick" | "drop" | "driver" | "shuttle"): Promise<{ value: string; text: string }[]> {
    return this.filterSelect(kind).evaluate((sel) =>
      Array.from((sel as HTMLSelectElement).options)
        .filter((o) => o.value !== "")
        .map((o) => ({ value: o.value, text: (o.textContent ?? "").trim() }))
    );
  }

  /** Choose a picker option by value through bootstrap-select (the native select is hidden). */
  async chooseFilterOption(kind: "pick" | "drop" | "driver" | "shuttle", value: string): Promise<void> {
    await this.filterSelect(kind).evaluate((sel, v) => {
      const $ = (window as unknown as { jQuery: (el: Element) => { selectpicker: (a: string, b?: string) => void; trigger: (e: string) => void } }).jQuery;
      $(sel).selectpicker("val", v);
      $(sel).trigger("change");
    }, value);
  }

  filterAction(action: "apply" | "cancel" | "reset"): Locator {
    return this.filterPanel.locator(`[data-olf-act="${action}"]`).first();
  }

  async applyFilters(): Promise<void> {
    await this.filterAction("apply").click();
    await expect(this.filterPanel).toBeHidden();
  }

  // ------------------------------------------------------------------ sort, group

  async sortBy(tab: ListTab, key: string): Promise<void> {
    await this.sortButton.click();
    const option = this.sortPanel.locator(`.olsort-group[data-sort-tab="${tab}"] label.olsort-opt[data-sort="${key}"]`);
    await option.click();
    await expect(this.sortPanel).toBeHidden();
  }

  /** Sort options shown for the current tab, as data-sort keys in display order. */
  async sortOptions(tab: ListTab): Promise<string[]> {
    return this.sortPanel
      .locator(`.olsort-group[data-sort-tab="${tab}"] label.olsort-opt`)
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-sort") ?? ""));
  }

  groupOption(group: ListGroup): Locator {
    return this.page.locator(`label.olsort-opt[data-group="${group}"]`);
  }

  async groupBy(group: ListGroup): Promise<void> {
    await this.groupButton.click();
    await this.groupOption(group).click();
    await expect(this.groupButton).toContainText(group === "none" ? "None" : group === "driver" ? "Driver" : "Pick-up stop");
  }

  // ------------------------------------------------------------------ dates

  dateChip(date: ListDate): Locator {
    return this.root.locator(`button.ol-date-chip[data-ol-date="${date}"]`);
  }

  /** Pick a preset day range; waits for the range to load (exportDispatchRange). */
  async selectDate(date: Exclude<ListDate, "custom">): Promise<void> {
    if (date === "today") {
      await this.dateChip("today").click();
    } else {
      const loaded = this.page.waitForResponse((r) => r.url().includes("/web/Ajax/exportDispatchRange"), {
        timeout: 2 * TIMEOUTS.NAVIGATION,
      });
      await this.dateChip(date).click();
      await loaded;
    }
    await expect(this.dateChip(date)).toHaveAttribute("aria-pressed", "true");
  }

  /** Wait for the date range request; staging can take far longer than an action timeout. */
  waitForRangeLoad(): Promise<import("@playwright/test").Response> {
    return this.page.waitForResponse((r) => r.url().includes("/web/Ajax/exportDispatchRange"), { timeout: 2 * TIMEOUTS.NAVIGATION });
  }

  datePickerDay(iso: string): Locator {
    return this.datePop.locator(`button.ol-dp-day[data-ol-dpday="${iso}"]`);
  }

  datePickerButton(action: "apply" | "cancel" | "prev" | "next"): Locator {
    return this.datePop.locator(`[data-ol-dp="${action}"]`);
  }

  datePickerMode(mode: "single" | "range"): Locator {
    return this.datePop.locator(`button[data-ol-dpmode="${mode}"]`);
  }

  // ------------------------------------------------------------------ export

  async openExport(): Promise<void> {
    await this.exportButton.click();
    await expect(this.exportDialog).toBeVisible();
  }

  exportFormat(format: ExportFormat): Locator {
    return this.exportDialog.locator(`button[data-olx-format="${format}"]`);
  }

  exportScope(scope: ExportScope): Locator {
    return this.exportDialog.locator(`input[name="olxScope"][value="${scope}"]`);
  }

  exportScopeCount(scope: "filtered" | "all"): Locator {
    return this.page.locator(scope === "filtered" ? "#olxCountFiltered" : "#olxCountAll");
  }

  exportColumn(column: ExportColumn): Locator {
    return this.exportDialog.locator(`input[data-olx-col="${column}"]`);
  }

  async setExportColumn(column: ExportColumn, on: boolean): Promise<void> {
    await this.setChecked(this.exportColumn(column), on);
  }

  async chooseExportScope(scope: ExportScope): Promise<void> {
    await this.setChecked(this.exportScope(scope), true);
  }

  exportPreset(preset: "today" | "yesterday" | "week" | "month"): Locator {
    return this.exportDialog.locator(`button[data-olx-preset="${preset}"]`);
  }

  /** Columns the dialog will write: checked and enabled, in the app's order. */
  async exportColumnsChosen(): Promise<ExportColumn[]> {
    const chosen: ExportColumn[] = [];
    for (const column of EXPORT_ORDER) {
      const box = this.exportColumn(column);
      if ((await box.isChecked()) && (await box.isEnabled())) chosen.push(column);
    }
    return chosen;
  }

  /** "Export N trips" -> N. */
  async exportGoCount(): Promise<number> {
    return Number((await this.exportGo.innerText()).match(/(\d+)/)?.[1] ?? NaN);
  }

  /** Click Export and return the download. */
  async downloadExport(): Promise<Download> {
    const download = this.page.waitForEvent("download", { timeout: TIMEOUTS.NAVIGATION });
    await this.exportGo.click();
    return download;
  }

  async closeExport(): Promise<void> {
    await this.exportCancel.click();
    await expect(this.exportDialog).toBeHidden();
  }

  /** Browser-clock date as YYYY-MM-DD, offset by `days`. */
  async browserIsoDate(days = 0): Promise<string> {
    return this.page.evaluate((d) => {
      const t = new Date();
      t.setDate(t.getDate() + d);
      const p = (n: number) => String(n).padStart(2, "0");
      return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`;
    }, days);
  }

  /** The org's day as YYYY-MM-DD (the list's "Today", the date picker's today). */
  async orgToday(): Promise<string> {
    return (await this.root.getAttribute("data-today")) ?? "";
  }

  /** Minutes until the browser's midnight (date-based checks skip the last minutes of a day). */
  async browserMinutesToMidnight(): Promise<number> {
    return this.page.evaluate(() => {
      const n = new Date();
      return 24 * 60 - (n.getHours() * 60 + n.getMinutes());
    });
  }
}
