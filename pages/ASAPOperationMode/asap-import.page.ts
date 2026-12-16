import { expect, type Locator, type Page } from "@playwright/test";
import { TIMEOUTS } from "../../constants";

/**
 * Import requests dialog of the ASAP List view (IMPORT button, #olImport).
 *
 * App code (for when a selector breaks):
 *   application/modules/web/views/dashboard/ondemand-listview.php  (#olImportModal)
 *   public/web/assets/js-v1/ondemand-listview-import.js            (all of the dialog)
 *   application/modules/web/controllers/Ajax.php  odImportRead (reads .xlsx/.xls), odImportMemory (saves layouts)
 *
 * Facts the tests rely on (read from the app's JS, 2026-12-16):
 * - Three steps ([data-oli-step] src / map / review), all drawn into #oliBody
 *   and #oliFoot. Step 1 takes a file (#oliFile) or pasted rows (#oliPaste,
 *   Next = #oliReadPaste, disabled while the paste is blank). CSV, TSV and
 *   text are parsed in the browser; .xlsx/.xls go to POST odImportRead (a read).
 * - Step 2 maps fields to columns: select[data-oli-map=<field>] ("" = Not in
 *   file). The summary says "<name> · N rows · M columns", plus "no header
 *   row" and "Columns remembered from your last import of this layout".
 *   Over 500 rows shows "Only the first 500 rows are imported. ...".
 * - Step 3 is a table: tr[data-i] per row, a [data-oli-on] tick, cells
 *   .oli-c-<field> with an input or select [data-f=<field>]; a cell that needs
 *   the dispatcher has .oli-miss and says why in .oli-hint. #oliSum counts
 *   "x ready · y need you"; #oliGo says "Create N requests", or "Fill or untick
 *   the rows that need you" (disabled).
 * - Create sends POST pendingDispatchDriver per row (Add to queue), then POST
 *   odImportMemory (the layout and picked stops). Read-only tests abort both.
 * - Every <select> is a bootstrap-select (the native one is hidden), so values
 *   are set with selectOption({ force: true }); the app listens to "change".
 * - Cancel (step 1 only), ×, the backdrop and Escape close the dialog and drop everything.
 */
export type ImportField = "name" | "count" | "phone" | "label" | "pickup" | "dropoff" | "route" | "note" | "room" | "flight";

/** What Import reads and sends that changes data (aborted in read-only tests). */
export const IMPORT_WRITES = /\/web\/Ajax\/(pendingDispatchDriver|pendingDispatchDriverFuture|odImportMemory)(\?|$)/;
/** Reads Import sends with a POST: the Excel reader. */
export const IMPORT_READ_POSTS = /\/web\/Ajax\/odImportRead(\?|$)/;
export const IMPORT_MAX_ROWS = 500;
export const IMPORT_ERRORS = {
  oneColumn: "Only one column was found. Paste the rows with their columns (copy them straight from the sheet), or save the file as CSV or Excel.",
  headerOnly: "The file has a header row but no requests under it.",
  tooBig: "The file is larger than 5 MB.",
  notExcel: "This is not an Excel file. Save it again as .xlsx or .csv and try once more.",
  noRows: (name: string) => `No rows were found in ${name}.`,
  notReadable: (name: string) => `${name}: only Excel, CSV and text files can be read for now. Open it, copy the rows and paste them here.`,
  more: "Only the first 500 rows are imported. Split the file to import the rest.",
  remembered: "Columns remembered from your last import of this layout",
  blocked: "Fill or untick the rows that need you",
} as const;

export class AsapImportPage {
  readonly page: Page;
  readonly openButton: Locator;
  readonly modal: Locator;
  readonly box: Locator;
  readonly title: Locator;
  readonly closeX: Locator;
  readonly backdrop: Locator;
  readonly body: Locator;
  readonly foot: Locator;
  readonly fileInput: Locator;
  readonly paste: Locator;
  readonly next: Locator;
  readonly sample: Locator;
  readonly error: Locator;
  readonly cancel: Locator;
  readonly back: Locator;
  readonly toReview: Locator;
  readonly mapSummary: Locator;
  readonly moreWarning: Locator;
  readonly reviewSummary: Locator;
  readonly rows: Locator;
  readonly allRows: Locator;
  readonly go: Locator;

  constructor(page: Page) {
    this.page = page;
    this.openButton = page.locator("#olImport");
    this.modal = page.locator("#olImportModal");
    this.box = this.modal.locator(".oli-box");
    this.title = page.locator("#oliTitle");
    this.closeX = this.modal.locator(".oli-x");
    this.backdrop = this.modal.locator(".oli-backdrop");
    this.body = page.locator("#oliBody");
    this.foot = page.locator("#oliFoot");
    this.fileInput = page.locator("#oliFile");
    this.paste = page.locator("#oliPaste");
    this.next = page.locator("#oliReadPaste");
    this.sample = page.locator("#oliSample");
    this.error = page.locator("#oliErr");
    this.cancel = this.foot.locator("[data-oli-close]");
    this.back = page.locator("#oliBack");
    this.toReview = page.locator("#oliToReview");
    this.mapSummary = this.body.locator("p.oli-sub").first();
    this.moreWarning = this.body.locator("p.oli-err:not(#oliErr)");
    this.reviewSummary = page.locator("#oliSum");
    this.rows = this.body.locator("tbody tr[data-i]");
    this.allRows = page.locator("#oliAll");
    this.go = page.locator("#oliGo");
  }

  step(name: "src" | "map" | "review"): Locator {
    return this.modal.locator(`[data-oli-step="${name}"]`);
  }

  /** The step the dialog is on: the last one marked "on". */
  async currentStep(): Promise<string> {
    const on = await this.modal.locator("[data-oli-step].on").evaluateAll((els) => els.map((e) => e.getAttribute("data-oli-step")));
    return on[on.length - 1] ?? "";
  }

  async open(): Promise<void> {
    await this.openButton.click();
    await expect(this.modal).toBeVisible();
    await expect(this.paste).toBeVisible();
  }

  async expectClosed(): Promise<void> {
    await expect(this.modal).toBeHidden();
    await expect(this.body).toBeEmpty();
  }

  /** Paste rows and press Next; the dialog moves to Match columns (or shows an error). */
  async pasteRows(text: string): Promise<void> {
    await this.paste.fill(text);
    await this.next.click();
  }

  async upload(file: { name: string; mimeType: string; buffer: Buffer } | string): Promise<void> {
    await this.fileInput.setInputFiles(file);
  }

  async expectMapStep(): Promise<void> {
    await expect(this.toReview).toBeVisible({ timeout: TIMEOUTS.ACTION });
  }

  mapSelect(field: ImportField): Locator {
    return this.body.locator(`select[data-oli-map="${field}"]`);
  }

  /** field -> the header of the column it is matched to ("" when Not in file), for the fields the org's dialog has. */
  async mapping(): Promise<Record<string, string>> {
    return this.body.locator("select[data-oli-map]").evaluateAll((els) =>
      Object.fromEntries(
        els.map((s) => {
          const sel = s as HTMLSelectElement;
          return [sel.getAttribute("data-oli-map") ?? "", sel.value === "" ? "" : (sel.selectedOptions[0]?.textContent ?? "").trim()];
        })
      )
    );
  }

  /** Match a field to a column by its header text, or to "Not in file" with null. */
  async setMapping(field: ImportField, header: string | null): Promise<void> {
    await this.mapSelect(field).selectOption(header === null ? "" : { label: header }, { force: true });
  }

  async goToReview(): Promise<void> {
    await this.toReview.click();
    await expect(this.go).toBeVisible();
  }

  row(i: number): Locator {
    return this.body.locator(`tbody tr[data-i="${i}"]`);
  }

  cell(i: number, field: ImportField): Locator {
    return this.row(i).locator(`.oli-c-${field}`);
  }

  input(i: number, field: ImportField): Locator {
    return this.row(i).locator(`[data-f="${field}"]`);
  }

  rowTick(i: number): Locator {
    return this.row(i).locator("[data-oli-on]");
  }

  /**
   * Tick or untick a row. The boxes are off-screen (layout.css hides bare
   * checkboxes at left:-9999px; known bug, ASAP-IMP-045), so the box is clicked
   * in the page (a real click: the app listens to its "change").
   */
  async setTick(i: number, on: boolean): Promise<void> {
    await this.rowTick(i).evaluate((el, want) => { if ((el as HTMLInputElement).checked !== want) (el as HTMLInputElement).click(); }, on);
    if (on) await expect(this.rowTick(i)).toBeChecked();
    else await expect(this.rowTick(i)).not.toBeChecked();
  }

  /** The "every row" box in the table header (see setTick). */
  async setAll(on: boolean): Promise<void> {
    await this.allRows.evaluate((el, want) => { if ((el as HTMLInputElement).checked !== want) (el as HTMLInputElement).click(); }, on);
  }

  /** Per row, field -> the reason a red cell gives (only cells marked .oli-miss). */
  async issues(): Promise<Record<string, string>[]> {
    return this.rows.evaluateAll((trs) =>
      trs.map((tr) =>
        Object.fromEntries(
          Array.from(tr.querySelectorAll("td.oli-miss")).map((td) => [
            (Array.from(td.classList).find((c) => c.startsWith("oli-c-")) ?? "").slice(6),
            (td.querySelector(".oli-hint")?.textContent ?? "").trim(),
          ])
        )
      )
    );
  }

  /** Wait until no row is still looking something up (addresses, service area). */
  async waitForChecks(): Promise<void> {
    await expect
      .poll(async () => JSON.stringify(await this.issues()), { timeout: TIMEOUTS.ACTION * 2 })
      .not.toMatch(/Searching addresses|Checking the address/);
  }

  /** The value a row holds for a field: an input's value, or the selected option's text of a list. */
  async value(i: number, field: ImportField): Promise<string> {
    return this.input(i, field).evaluate((el) =>
      el instanceof HTMLSelectElement ? (el.value === "" ? "" : (el.selectedOptions[0]?.textContent ?? "").trim()) : (el as HTMLInputElement).value
    );
  }

  /** Type into a row's text or number box (the app checks the row on "input"). */
  async fill(i: number, field: ImportField, value: string): Promise<void> {
    await this.input(i, field).fill(value);
  }

  /** Pick an option of a row's list by its visible text. */
  async choose(i: number, field: ImportField, label: string | RegExp): Promise<void> {
    const select = this.input(i, field);
    const value = await select.evaluate(
      (el, l) => {
        const re = l.re ? new RegExp(l.re) : null;
        const opt = Array.from((el as HTMLSelectElement).options).find((o) => (re ? re.test(o.text) : o.text.trim() === l.text));
        return opt?.value ?? null;
      },
      typeof label === "string" ? { text: label, re: null } : { text: "", re: label.source }
    );
    expect(value, `option ${label} in row ${i} ${field}`).not.toBeNull();
    await select.selectOption(value as string, { force: true });
  }

  /** The org's active stops, as the dialog reads them (window.dispatchStops; mode 1 both, 2 pick-up only, 3 drop-off only). */
  async stops(): Promise<{ key: string; name: string; mode: number }[]> {
    return this.page.evaluate(() => {
      const w = window as unknown as { dispatchStops?: Record<string, { stops?: Record<string, Record<string, unknown>> }>; orgKey?: string };
      const org = (w.orgKey && w.dispatchStops?.[w.orgKey]?.stops) || {};
      return Object.entries(org)
        .filter(([, s]) => s && Number(s.dynamic_entry) === 0 && Number(s.stopStatus) === 1)
        .map(([key, s]) => ({ key, name: String(s.name ?? ""), mode: Number(s.mode) || 1 }));
    });
  }

  /** Close with Cancel / × / the backdrop / Escape. */
  async close(how: "cancel" | "x" | "backdrop" | "escape"): Promise<void> {
    // Cancel is on step 1 only; later steps have Back
    if (how === "cancel") await this.cancel.click();
    if (how === "x") await this.closeX.click();
    if (how === "backdrop") await this.backdrop.click({ position: { x: 5, y: 5 } });
    if (how === "escape") await this.page.keyboard.press("Escape");
    await this.expectClosed();
  }
}
