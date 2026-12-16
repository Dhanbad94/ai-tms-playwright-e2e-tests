import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Timeline and By stop boards of the ASAP List view (the "Timeline" and
 * "By stop" buttons of the view switch; AsapListViewPage.selectBoard).
 *
 * App code (for when a selector breaks):
 *   public/web/assets/js-v1/ondemand-listview-board.js  (both boards, drawn in the browser)
 *   application/modules/web/views/dashboard/ondemand-listview.php  (#olBoardData, #olBoard, #olbBar, #olbWrap)
 *
 * Facts the tests rely on (read from the app's JS, 2026-12-16):
 * - Both boards are drawn from the JSON in #olBoardData. Above the board,
 *   #olbBar holds the summary cards, filters and the day ("Last 24 hours ·
 *   since <day> <time>" for ASAP: the boards show a rolling 24 h window).
 * - Timeline (#olbWrap .olb-tl): rows .olb-tr. "Not assigned" is .olb-un; a
 *   driver with rides is a row with a .olb-lname button (opens their run);
 *   drivers with no rides are folded behind .olb-fold. Cards are
 *   button.olb-blk; clicking one opens #olbPop. "Needs attention" (.olb-att)
 *   lists very late rides.
 * - By stop, default "stop cards" (.olb-sboard): a row .olb-srow per stop,
 *   chips button.olb-wc per request (click = Find a shuttle). Filters "Needs
 *   action" / "All stops" (data-olb-sf). "Show as timeline" (data-olb-smode)
 *   switches to the grid (.olb-bs): a row .olb-br per stop, visit cards
 *   .olb-vc-<kind>, filters All / Needs a shuttle / Full / nearly full
 *   (data-olb-filter). Mode and stop filter are kept in localStorage
 *   (olbStopMode, olbStopFilter).
 * - The List search dims cards and chips that don't match (.olb-dim).
 */
export const BOARD_STORAGE = ["odListBoard", "olbStopMode", "olbStopFilter"] as const;

export class AsapBoardPage {
  readonly page: Page;
  readonly board: Locator;
  readonly bar: Locator;
  readonly wrap: Locator;
  readonly pop: Locator;
  readonly popClose: Locator;
  readonly cards: Locator;
  readonly dayLabel: Locator;
  // Timeline
  readonly hours: Locator;
  readonly unassigned: Locator;
  readonly attention: Locator;
  readonly fold: Locator;
  readonly nowLine: Locator;
  // By stop
  readonly stopRows: Locator;
  readonly stopNote: Locator;
  readonly gridRows: Locator;
  readonly visitCards: Locator;

  constructor(page: Page) {
    this.page = page;
    this.board = page.locator("#olBoard");
    this.bar = page.locator("#olbBar");
    this.wrap = page.locator("#olbWrap");
    this.pop = page.locator("#olbPop");
    this.popClose = this.pop.locator("[data-olb-close]");
    this.cards = this.bar.locator(".olb-card");
    this.dayLabel = this.bar.locator(".olb-day");
    this.hours = this.wrap.locator(".olb-hours span");
    this.unassigned = this.wrap.locator(".olb-tr.olb-un");
    this.attention = this.wrap.locator(".olb-tr.olb-att");
    this.fold = this.wrap.locator(".olb-fold");
    this.nowLine = this.wrap.locator(".olb-now");
    this.stopRows = this.wrap.locator(".olb-srow:not(.olb-shead)");
    this.stopNote = this.wrap.locator(".olb-none");
    this.gridRows = this.wrap.locator(".olb-br:not(.olb-bhead)");
    this.visitCards = this.wrap.locator(".olb-vc");
  }

  /** The text of a summary card ("2 rides not assigned · 2 overdue Assign …"), whitespace collapsed. */
  async cardTexts(): Promise<string[]> {
    return (await this.cards.allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  }

  /** A driver's Timeline row, by the name on it. */
  driverLane(name: string): Locator {
    return this.wrap.locator(".olb-tr").filter({ has: this.page.locator(".olb-who-t", { hasText: name }) });
  }

  /** Timeline rows of drivers, top to bottom: name and the status on the right ("On trip", "Next 4:30"…). */
  async driverLanes(): Promise<{ name: string; shuttle: string; state: string; rides: string; blocks: number }[]> {
    return this.wrap.locator(".olb-tr:has(.olb-who)").evaluateAll((rows) =>
      rows.map((r) => ({
        name: (r.querySelector(".olb-who-t .olb-lname, .olb-who-t > b")?.textContent ?? "").trim(),
        shuttle: (r.querySelector(".olb-who-t small")?.textContent ?? "").trim(),
        state: (r.querySelector(".olb-who-s b")?.textContent ?? "").trim(),
        rides: (r.querySelector(".olb-who-s small")?.textContent ?? "").trim(),
        blocks: r.querySelectorAll(".olb-blk").length,
      }))
    );
  }

  async popText(): Promise<string> {
    await expect(this.pop).toBeVisible();
    return (await this.pop.innerText()).replace(/\s+/g, " ").replace(/^× /, "").trim();
  }

  /** By stop cards: a stop's row by its name. */
  stopRow(name: string): Locator {
    return this.stopRows.filter({ has: this.page.locator(".olb-sc1 > b", { hasText: name }) });
  }

  /** By stop cards, top to bottom: the stop and the riders in each column. */
  async stopRowData(): Promise<{ stop: string; summary: string; waiting: string[]; withDriver: string[]; dropOff: string[] }[]> {
    return this.stopRows.evaluateAll((rows) =>
      rows.map((r) => {
        const names = (sel: string) => Array.from(r.querySelectorAll(`${sel} .olb-wc .olb-wc1 b`)).map((b) => (b.textContent ?? "").trim());
        return {
          stop: (r.querySelector(".olb-sc1 > b")?.textContent ?? "").trim(),
          summary: (r.querySelector(".olb-sc1 > small")?.textContent ?? "").trim(),
          waiting: names(".olb-sc2"),
          withDriver: names(".olb-sc3"),
          dropOff: names(".olb-sc4"),
        };
      })
    );
  }

  stopFilter(f: "need" | "all"): Locator {
    return this.bar.locator(`[data-olb-sf="${f}"]`);
  }

  gridFilter(f: "all" | "nv" | "full"): Locator {
    return this.bar.locator(`[data-olb-filter="${f}"]`);
  }

  modeButton(mode: "grid" | "cards"): Locator {
    return this.bar.locator(`[data-olb-smode="${mode}"]`);
  }

  /** Visit cards of the grid, by kind (ok, high, full, nv, late, past). */
  async visitKinds(): Promise<string[]> {
    return this.visitCards.evaluateAll((els) => els.map((e) => (Array.from(e.classList).find((c) => /^olb-vc-/.test(c)) ?? "").slice(7)));
  }

  /** Clear the boards' saved choices, so every test (and the next spec) starts from the plain list. */
  async clearSaved(): Promise<void> {
    await this.page.evaluate((keys) => keys.forEach((k) => localStorage.removeItem(k)), [...BOARD_STORAGE]);
  }
}
