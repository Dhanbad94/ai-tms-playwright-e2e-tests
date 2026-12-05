import * as fs from "fs";
import { test, expect } from "./fixtures/asap-fixtures";
import { getBaseUrl } from "./fixtures/asap-test-data";
import {
  EXPORT_HEADERS,
  EXPORT_MAX_DAYS,
  LIST_READ_POSTS,
  type AsapDashboardPage,
  type AsapListViewPage,
  type ExportColumn,
  type ListRow,
} from "../../pages/ASAPOperationMode";
import type { AppWrites } from "./fixtures/asap-fixtures";

/**
 * Phase 4: the List view of the ASAP Dispatch page, read-only.
 * Columns and rows, filters, sort, group, date ranges, boards and Export.
 *
 * The org's requests are shared and change live, so every check compares what
 * the list shows with the rows' own data attributes (see AsapListViewPage),
 * never with fixed numbers. Exported files are checked in the test and never
 * attached to the report (they hold rider data).
 *
 * Writes: none. Choosing a tab POSTs /update-mapfilter (a saved view
 * preference, as in Phase 1), and date ranges read with POST
 * exportDispatchRange / odBoardTrips; the guard allows exactly those.
 */
const baseUrl = getBaseUrl();
const env = (process.env.ENV || "staging").toLowerCase();

/** Rows a test needs before it can say anything about filters or sort. */
const MIN_ROWS = 3;

async function openList(dash: AsapDashboardPage, list: AsapListViewPage): Promise<void> {
  await dash.goto(baseUrl);
  test.skip(
    env !== "staging" && !(await dash.hasAsapUi()),
    `The new ASAP dashboard UI (OD_ASAP_NEW_UI) is not deployed on ${env} yet`
  );
  await dash.expectLoaded();
  await dash.switchToListView();
  // Group and board are remembered per browser; start every test from the plain list
  if (!(await list.boardButton("list").evaluate((el) => el.classList.contains("active")))) await list.selectBoard("list");
  if (!/None/.test(await list.groupButton.innerText())) await list.groupBy("none");
}

/**
 * Completed tab with at least `min` rows: today's if it has enough, else the
 * last 7 days (loaded from the server). Skips when neither has enough.
 */
async function completedRows(list: AsapListViewPage, min = MIN_ROWS): Promise<"today" | "week"> {
  await list.selectTab("completed");
  if ((await list.rows("completed").count()) >= min) return "today";
  await list.selectDate("week");
  const count = await list.rows("completed").count();
  test.skip(count < min, `Only ${count} completed requests today and in the last 7 days; need ${min}`);
  return "week";
}

/** Writes other than the allowed view preference and list reads. */
function unexpectedWrites(appWrites: AppWrites): string[] {
  return appWrites.list().filter((w) => !/\/update-mapfilter$/.test(w) && !LIST_READ_POSTS.test(w));
}

/** The app's CSV cell (ondemand-listview-export.js csvCell). */
function csvCell(value: unknown): string {
  let s = (value === null || value === undefined ? "" : String(value)).replace(/\s*[\r\n]+\s*/g, " ").trim();
  if (/^[=+\-@]/.test(s) && !/^\+?[\d\s()\-]+$/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

/** Values the Export dialog writes for a record and a column (EXPORT_COLS in the app). */
function recordCells(record: Record<string, string>, column: ExportColumn): unknown[] {
  const r = record;
  switch (column) {
    case "time": return [r.requested];
    case "rider": return [r.rider, r.riders];
    case "room": return [r.room, r.bags, r.notes];
    case "route": return [r.pickup, r.dropoff];
    case "flight": return [r.flight, r.flight_time];
    case "driver": return [r.driver, r.shuttle];
    case "status": return [r.status, r.detail, r.picked, r.dropped];
    case "phone": return [r.phone];
  }
}

/** The CSV the app should write for these records and columns, byte for byte (BOM, CRLF). */
function expectedCsv(records: Record<string, string>[], columns: ExportColumn[]): string {
  const head = columns.flatMap((c) => EXPORT_HEADERS[c]).map(csvCell).join(",");
  const lines = records.map((rec) => columns.flatMap((c) => recordCells(rec, c)).map(csvCell).join(","));
  return "﻿" + [head, ...lines].join("\r\n") + "\r\n";
}

/** "04-Dec-2026" for a YYYY-MM-DD date (the app's dashDate). */
function dashDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${d}-${months[Number(m) - 1]}-${y}`;
}

/** "Dec 4" for a YYYY-MM-DD date (the app's shortDate, no year). */
function shortDate(iso: string): string {
  const [, m, d] = iso.split("-").map(Number);
  return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1]} ${d}`;
}

function addDays(iso: string, days: number): string {
  const t = new Date(`${iso}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + days);
  return t.toISOString().slice(0, 10);
}

/** Every element of a list is in the order a comparator wants. */
function expectOrdered(rows: ListRow[], cmp: (a: ListRow, b: ListRow) => number, label: string): void {
  for (let i = 1; i < rows.length; i++) {
    expect(cmp(rows[i - 1], rows[i]), `${label}: row ${i} (${rows[i - 1].id}) must not come after row ${i + 1} (${rows[i].id})`).toBeLessThanOrEqual(0);
  }
}

const OUTCOME_ORDER = ["done_driver", "done_operator", "done", "canceled_driver", "canceled_operator", "canceled_rider",
  "rejected_operator", "rejected_driver", "rejected_rider", "no_show"];
const byName = (a: string, b: string) => (!a !== !b ? (a ? -1 : 1) : a.localeCompare(b));
const ended = (r: ListRow) => r.endedAt || r.created;

/** Completed sort keys and the order the app promises for each (ondemand-listview.js). */
const COMPLETED_SORTS: Record<string, (a: ListRow, b: ListRow) => number> = {
  recent: (a, b) => ended(b) - ended(a) || b.created - a.created,
  oldest: (a, b) => ended(a) - ended(b) || a.created - b.created,
  driver: (a, b) => byName(a.driverName, b.driverName) || ended(b) - ended(a),
  outcome: (a, b) => {
    const oa = OUTCOME_ORDER.indexOf(a.outcome), ob = OUTCOME_ORDER.indexOf(b.outcome);
    return (oa < 0 ? 99 : oa) - (ob < 0 ? 99 : ob) || ended(b) - ended(a);
  },
};

function ridersBand(n: number): "1-2" | "3-4" | "5+" {
  return n <= 2 ? "1-2" : n <= 4 ? "3-4" : "5+";
}

test.describe("ASAP List view: columns, filters, sort, group, dates, export @asap-mode @manager", () => {
  test.beforeEach(async ({ asapDashboardPage, asapListPage }) => {
    // Every test loads the Dispatch page (staging: up to ~45s) and often a date range
    test.slow();
    await openList(asapDashboardPage, asapListPage);
  });

  test.afterEach(async ({ context, page }) => {
    // Group and board live in localStorage; leave the browser as the next test expects
    await page.evaluate(() => {
      localStorage.removeItem("odListGroup");
      localStorage.removeItem("odListBoard");
    }).catch(() => {});
    await context.clearCookies();
  });

  // ------------------------------------------------------------------ positive

  test("ASAP-LIST-001: Each tab shows its columns, toolbar and default sort; Export only on Completed @smoke @manager @prod", async ({ asapListPage: list }) => {
    const expected: Record<"new" | "progress" | "completed", { sort: RegExp; first: string }> = {
      new: { sort: /Longest waiting/, first: "wait" },
      progress: { sort: /Soonest pickup ETA/, first: "pickup_eta" },
      completed: { sort: /Most recent/, first: "recent" },
    };
    for (const tab of ["new", "progress", "completed"] as const) {
      await test.step(tab, async () => {
        await list.selectTab(tab);
        await expect(list.columnHeaders.first()).toBeVisible();
        const headers = (await list.columnHeaders.allInnerTexts()).map((h) => h.trim()).filter(Boolean);
        expect(headers[0]).toBe("Requested");
        expect(headers).toEqual(expect.arrayContaining(["Rider Details", "Pick-up & Drop-off", "Driver", "Status", "Action"]));
        await expect(list.search).toBeVisible();
        await expect(list.filterButton).toBeVisible();
        await expect(list.groupButton).toBeVisible();
        await expect(list.sortButton).toContainText(expected[tab].sort);
        expect((await list.sortOptions(tab))[0]).toBe(expected[tab].first);
        for (const date of ["today", "yesterday", "week", "custom"] as const) await expect(list.dateChip(date)).toBeVisible();
        if (tab === "completed") await expect(list.exportButton).toBeVisible();
        else await expect(list.exportButton).toBeHidden();
      });
    }
  });

  test("ASAP-LIST-002: Completed rows show their own rider, stops and status; the tab count matches the rows @regression @manager @prod", async ({ asapListPage: list }) => {
    const range = await completedRows(list, 1);
    const rows = list.rows("completed");
    const data = await list.rowData(rows);
    if (range === "today") {
      // The badge counts today's completed requests
      const badge = Number((await list.tab("completed").innerText()).match(/\d+/)?.[0] ?? 0);
      expect(badge).toBe(await list.allRows("completed").count());
    }
    const sample = data.slice(0, 10);
    for (const [i, row] of sample.entries()) {
      const text = await rows.nth(i).innerText();
      for (const field of ["rider", "pickup", "dropoff", "status"] as const) {
        const value = (row.record[field] ?? "").trim();
        if (value) expect(text, `row ${row.id} ${field}`).toContain(value);
      }
    }
  });

  test("ASAP-LIST-003: Completed status filter shows only that outcome; the badge counts it; Reset all restores @regression @manager @prod", async ({ asapListPage: list, appWrites }) => {
    await completedRows(list);
    const all = await list.rowData(list.allRows("completed"));
    const counts = new Map<string, number>();
    for (const r of all) counts.set(r.outcome, (counts.get(r.outcome) ?? 0) + 1);
    const [outcome] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    appWrites.reset();

    await list.openFilters();
    await list.setFilter("status", outcome);
    await list.applyFilters();
    await expect(list.filterBadge).toHaveText("1");
    await expect.poll(() => list.rows("completed").count()).toBe(counts.get(outcome));
    for (const r of await list.rowData(list.rows("completed"))) expect(r.outcome).toBe(outcome);

    await list.openFilters();
    await list.filterAction("reset").click();
    await list.applyFilters();
    await expect(list.filterBadge).toBeHidden();
    await expect.poll(() => list.rows("completed").count()).toBe(all.length);
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-LIST-004: Pick-up stop (and drop-off where offered) and rider needs filters narrow together (all must match) @regression @manager @prod", async ({ asapListPage: list }) => {
    await completedRows(list);
    const all = await list.rowData(list.allRows("completed"));
    const target = all[0];

    await list.openFilters();
    const picks = await list.filterOptions("pick");
    // The Completed panel has a pick-up picker; a drop-off picker only on some tabs
    const drops = (await list.filterSelect("drop").count()) ? await list.filterOptions("drop") : [];
    test.skip(!picks.some((o) => o.value === target.pickStop), "The first row's pick-up stop is not in the filter");
    await list.chooseFilterOption("pick", target.pickStop);
    const useDrop = drops.some((o) => o.value === target.dropStop);
    if (useDrop) await list.chooseFilterOption("drop", target.dropStop);
    const needs: ("notes" | "ada")[] = [];
    if (target.hasNotes) needs.push("notes");
    if (target.ada) needs.push("ada");
    for (const need of needs) await list.setFilter("need", need);
    await list.applyFilters();

    const expected = all.filter((r) =>
      r.pickStop === target.pickStop &&
      (!useDrop || r.dropStop === target.dropStop) &&
      (!needs.includes("notes") || r.hasNotes) &&
      (!needs.includes("ada") || r.ada)
    );
    await expect(list.filterBadge).toHaveText(String(1 + (useDrop ? 1 : 0) + needs.length));
    await expect.poll(() => list.rows("completed").count()).toBe(expected.length);
    expect((await list.rowData(list.rows("completed"))).map((r) => r.id).sort()).toEqual(expected.map((r) => r.id).sort());
  });

  test("ASAP-LIST-015: New Requests rider-count chips keep only that band; Any brings every request back @regression @manager @prod", async ({ asapListPage: list }) => {
    await list.selectTab("new");
    const all = await list.rowData(list.allRows("new"));
    test.skip(all.length === 0, "No new requests to filter");
    await list.openFilters();
    for (const band of ["any", "1-2", "3-4", "5+"] as const) await expect(list.ridersChip(band)).toBeVisible();
    await expect(list.ridersChip("any")).toHaveClass(/\bactive\b/);
    const band = ridersBand(all[0].riders);
    await list.ridersChip(band).click();
    await expect(list.ridersChip(band)).toHaveClass(/\bactive\b/);
    await list.applyFilters();
    await expect(list.filterBadge).toHaveText("1");
    const expected = all.filter((r) => ridersBand(r.riders) === band).map((r) => r.id).sort();
    await expect.poll(async () => (await list.rowData(list.rows("new"))).map((r) => r.id).sort()).toEqual(expected);

    await list.openFilters();
    await list.ridersChip("any").click();
    await list.applyFilters();
    await expect(list.filterBadge).toBeHidden();
    await expect.poll(() => list.rows("new").count()).toBe(all.length);
  });

  test("ASAP-LIST-005: Every Completed sort orders the rows as its label says @regression @manager @prod", async ({ asapListPage: list }) => {
    await completedRows(list);
    expect(await list.sortOptions("completed")).toEqual(Object.keys(COMPLETED_SORTS));
    for (const [key, cmp] of Object.entries(COMPLETED_SORTS)) {
      await test.step(key, async () => {
        await list.sortBy("completed", key);
        expectOrdered(await list.rowData(list.rows("completed")), cmp, key);
      });
    }
    await list.sortBy("completed", "recent");
    await expect(list.sortButton).toContainText("Most recent");
  });

  test("ASAP-LIST-006: Group by driver or pick-up stop adds a header per group and is kept after a reload @regression @manager @prod", async ({ page, asapDashboardPage: dash, asapListPage: list }) => {
    await completedRows(list);
    const shown = await list.rowData(list.rows("completed"));

    await test.step("Pick-up stop", async () => {
      await list.groupBy("stop");
      const groups = new Set(shown.map((r) => r.pickStop || r.pickName));
      await expect.poll(() => list.groupRows.count()).toBe(groups.size);
    });
    await test.step("Driver", async () => {
      await list.groupBy("driver");
      const groups = new Set(shown.map((r) => r.driverName));
      await expect.poll(() => list.groupRows.count()).toBe(groups.size);
      expect(await page.evaluate(() => localStorage.getItem("odListGroup"))).toBe("driver");
    });
    await test.step("Kept after a reload", async () => {
      await page.reload();
      await dash.expectLoaded();
      await expect(list.root).toBeVisible();
      await expect(list.groupButton).toContainText("Driver");
    });
    await test.step("None removes the headers", async () => {
      await list.groupBy("none");
      await expect(list.groupRows).toHaveCount(0);
    });
  });

  test("ASAP-LIST-007: Yesterday and Last 7 days load from the server; Today brings back the live list @regression @manager @prod", async ({ asapListPage: list, appWrites }) => {
    await list.selectTab("completed");
    const todayRows = await list.allRows("completed").count();
    appWrites.reset();

    const today = await list.orgToday();
    const label: Record<"yesterday" | "week", RegExp> = {
      yesterday: new RegExp(`^\\w{3}, ${shortDate(addDays(today, -1))}$`),
      week: new RegExp(`^${shortDate(addDays(today, -6))}.* – ${shortDate(today)}`),
    };
    for (const date of ["yesterday", "week"] as const) {
      await test.step(date, async () => {
        await list.selectDate(date);
        await expect(list.dateLabel).toBeVisible();
        await expect(list.dateLabel).not.toHaveClass(/ol-date-error/);
        await expect(list.dateLabel).toHaveText(label[date]);
        await expect(list.dateChip("today")).toHaveAttribute("aria-pressed", "false");
      });
    }
    await test.step("Today", async () => {
      await list.selectDate("today");
      await expect(list.dateLabel).toHaveText(new RegExp(`^\\w{3}, ${shortDate(today)}$`));
      await expect.poll(() => list.allRows("completed").count()).toBeGreaterThanOrEqual(todayRows);
    });
    expect(appWrites.list().filter((w) => LIST_READ_POSTS.test(w)).length, "date ranges read from the server").toBeGreaterThan(0);
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-LIST-008: Custom: a single past day is loaded and labelled @regression @manager @prod", async ({ asapListPage: list }) => {
    await list.selectTab("completed");
    const today = await list.orgToday();
    // Not yesterday: a single day of yesterday is shown as the Yesterday chip
    const day = addDays(today, -2);
    await list.dateChip("custom").click();
    await expect(list.datePop).toBeVisible();
    await list.datePickerMode("single").click();
    if (day.slice(0, 7) !== today.slice(0, 7)) await list.datePickerButton("prev").click();
    await list.datePickerDay(day).click();
    await expect(list.datePickerButton("apply")).toBeEnabled();
    const loaded = list.waitForRangeLoad();
    await list.datePickerButton("apply").click();
    await loaded;
    await expect(list.datePop).toBeHidden();
    await expect(list.dateChip("custom")).toHaveAttribute("aria-pressed", "true");
    const [, m, d] = day.split("-").map(Number);
    const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1];
    await expect(list.dateLabel).toHaveText(new RegExp(`^\\w{3}, ${month} ${d}$`));
  });

  test("ASAP-LIST-009: Timeline and By stop boards replace the table and are kept after a reload @regression @manager @prod", async ({ page, asapDashboardPage: dash, asapListPage: list }) => {
    for (const board of ["time", "stops"] as const) {
      await test.step(board, async () => {
        await list.selectBoard(board);
        await expect(list.board).toBeVisible();
        await expect(list.columnHeaders).toHaveCount(0);
      });
    }
    await page.reload();
    await dash.expectLoaded();
    await expect(list.boardButton("stops")).toHaveClass(/\bactive\b/);
    await expect(list.board).toBeVisible();
    await list.selectBoard("list");
    await expect(list.board).toBeHidden();
    await expect(list.columnHeaders.first()).toBeVisible();
  });

  test("ASAP-LIST-010: Export CSV writes the shown rows with the chosen columns, byte for byte @smoke @manager @prod", async ({ asapListPage: list, appWrites }, testInfo) => {
    test.skip((await list.browserMinutesToMidnight()) < 5, "Too close to midnight: the file name date could change");
    await list.selectTab("completed");
    const shown = list.rows("completed");
    test.skip((await shown.count()) === 0, "No completed requests today to export");
    const records = (await list.rowData(shown)).map((r) => r.record);
    appWrites.reset();

    await list.openExport();
    await test.step("Defaults", async () => {
      await expect(list.exportFormat("csv")).toHaveAttribute("aria-checked", "true");
      await expect(list.exportScope("filtered")).toBeChecked();
      await expect(list.exportScope("selected")).toBeDisabled();
      await expect(list.exportColumn("phone")).not.toBeChecked();
      await expect(list.exportSubtitle).toContainText("No filters applied");
      await expect(list.exportScopeCount("filtered")).toContainText(String(records.length));
      expect(await list.exportGoCount()).toBe(records.length);
      await expect(list.exportFileName).toHaveText(`Completed_${dashDate(await list.browserIsoDate())}.csv`);
    });
    const columns = await list.exportColumnsChosen();
    expect(columns).not.toContain("phone");

    const download = await list.downloadExport();
    expect(download.suggestedFilename()).toBe(`Completed_${dashDate(await list.browserIsoDate())}.csv`);
    const file = testInfo.outputPath("export.csv");
    await download.saveAs(file);
    const text = fs.readFileSync(file, "utf8");
    fs.unlinkSync(file); // rider data: never left in the report folder
    expect(text).toBe(expectedCsv(records, columns));

    await expect(list.exportDialog).toBeHidden();
    await expect(list.toast).toContainText("Export ready");
    await expect(list.toast).toContainText(`${records.length} trip`);
    expect(appWrites.list(), "exporting today's list sends nothing").toEqual([]);
  });

  test("ASAP-LIST-011: Export Excel and PDF download real .xlsx and .pdf files @regression @manager @prod", async ({ asapListPage: list }, testInfo) => {
    await list.selectTab("completed");
    test.skip((await list.rows("completed").count()) === 0, "No completed requests today to export");
    const magic = { xlsx: "PK\u0003\u0004", pdf: "%PDF-" } as const;
    for (const format of ["xlsx", "pdf"] as const) {
      await test.step(format, async () => {
        await list.openExport();
        await list.exportFormat(format).click();
        await expect(list.exportFormat(format)).toHaveAttribute("aria-checked", "true");
        await expect(list.exportFileName).toHaveText(new RegExp(`^Completed_.+\\.${format}$`));
        const download = await list.downloadExport();
        expect(download.suggestedFilename()).toMatch(new RegExp(`\\.${format}$`));
        const file = testInfo.outputPath(`export.${format}`);
        await download.saveAs(file);
        const bytes = fs.readFileSync(file);
        fs.unlinkSync(file);
        expect(bytes.length).toBeGreaterThan(200);
        expect(bytes.subarray(0, magic[format].length).toString("latin1")).toBe(magic[format]);
      });
    }
  });

  test("ASAP-LIST-012: Export columns: only the ticked ones are written; Rider phone adds Phone @regression @manager @prod", async ({ asapListPage: list }, testInfo) => {
    await list.selectTab("completed");
    const shown = list.rows("completed");
    test.skip((await shown.count()) === 0, "No completed requests today to export");
    const records = (await list.rowData(shown)).map((r) => r.record);

    await list.openExport();
    for (const column of await list.exportColumnsChosen()) {
      if (!["rider", "status"].includes(column)) await list.setExportColumn(column, false);
    }
    await list.setExportColumn("phone", true);
    expect(await list.exportColumnsChosen()).toEqual(["rider", "status", "phone"]);

    const download = await list.downloadExport();
    const file = testInfo.outputPath("columns.csv");
    await download.saveAs(file);
    const text = fs.readFileSync(file, "utf8");
    fs.unlinkSync(file);
    expect(text.split("\r\n")[0]).toBe("﻿" + [...EXPORT_HEADERS.rider, ...EXPORT_HEADERS.status, ...EXPORT_HEADERS.phone].map(csvCell).join(","));
    expect(text).toBe(expectedCsv(records, ["rider", "status", "phone"]));
  });

  test("ASAP-LIST-013: Export with a filter: Filtered results counts the shown rows, Everything counts all and writes all @regression @manager @prod", async ({ asapListPage: list }, testInfo) => {
    await list.selectTab("completed");
    const all = await list.rowData(list.allRows("completed"));
    test.skip(all.length < 2, "Need at least 2 completed requests today");
    // A search that keeps the first row only: its own id-like rider name
    const rider = all[0].record.rider;
    test.skip(!rider || all.filter((r) => r.record.rider === rider).length === all.length, "Every row has the same rider");
    await list.searchFor(rider);
    await expect.poll(() => list.rows("completed").count()).toBeLessThan(all.length);
    const shownCount = await list.rows("completed").count();

    await list.openExport();
    await expect(list.exportSubtitle).toContainText("1 filter applied");
    await expect(list.exportScopeCount("filtered")).toContainText(String(shownCount));
    await expect(list.exportScopeCount("all")).toContainText(String(all.length));
    expect(await list.exportGoCount()).toBe(shownCount);
    await list.chooseExportScope("all");
    expect(await list.exportGoCount()).toBe(all.length);

    const download = await list.downloadExport();
    const file = testInfo.outputPath("all.csv");
    await download.saveAs(file);
    const lines = fs.readFileSync(file, "utf8").split("\r\n").filter(Boolean);
    fs.unlinkSync(file);
    expect(lines.length - 1, "data lines in the file").toBe(all.length);
  });

  test("ASAP-LIST-014: Export date range Last 7 days loads the range; Filtered results is off; the file name spans the range @regression @manager @prod", async ({ asapListPage: list, appWrites }) => {
    test.skip((await list.browserMinutesToMidnight()) < 5, "Too close to midnight: the range could move mid-test");
    await list.selectTab("completed");
    appWrites.reset();
    await list.openExport();
    await list.exportRangeChange.click();
    await expect(list.exportRangeEditor).toBeVisible();
    await list.exportPreset("week").click();
    const today = await list.browserIsoDate();
    const from = await list.browserIsoDate(-6);
    await expect(list.exportFrom).toHaveValue(from);
    await expect(list.exportTo).toHaveValue(today);
    const loaded = list.waitForRangeLoad();
    await list.exportRangeApply.click();
    expect((await loaded).ok()).toBe(true);
    await expect(list.exportRangeApply).toHaveText("Apply");
    await expect(list.exportRangeMessage).toHaveText("");
    await expect(list.exportScope("filtered")).toBeDisabled();
    await expect(list.exportFileName).toHaveText(`Completed_${dashDate(from)}_to_${dashDate(today)}.csv`);
    await expect(list.exportScopeCount("filtered")).toHaveText("list only");
    const count = Number((await list.exportScopeCount("all").innerText()).match(/\d+/)?.[0] ?? NaN);
    if (count > 0) expect(await list.exportGoCount()).toBe(count);
    else await expect(list.exportGo).toBeDisabled();
    await list.closeExport();
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  // ------------------------------------------------------------------ negative

  test("ASAP-LIST-020: A filter nothing matches shows the empty state and leaves nothing to export @regression @negative @manager @prod", async ({ asapListPage: list }) => {
    await completedRows(list, 1);
    const all = await list.rowData(list.allRows("completed"));
    // An outcome no row has, else a rider need no row has
    await list.openFilters();
    const missing = (await list.filterStatuses()).find((s) => !all.some((r) => r.outcome === s || r.outcomeGroup === s));
    if (missing) {
      await list.setFilter("status", missing);
    } else {
      const need = (["flight", "ada", "crew", "notes"] as const).find((n) =>
        !all.some((r) => (n === "flight" ? r.hasFlight : n === "ada" ? r.ada : n === "crew" ? r.crew : r.hasNotes)));
      test.skip(!need, "Every filter value has at least one row");
      await list.setFilter("need", need!);
    }
    await list.applyFilters();
    await expect(list.rows("completed")).toHaveCount(0);
    await expect(list.emptyState("completed")).toBeVisible();
    if (await list.exportButton.isVisible()) {
      await list.openExport();
      await expect(list.exportGo).toBeDisabled();
      await list.closeExport();
    }
  });

  test("ASAP-LIST-021: Cancel discards filter choices; nothing is applied @regression @negative @manager @prod", async ({ asapListPage: list }) => {
    await completedRows(list, 1);
    const before = await list.rows("completed").count();
    const outcome = (await list.rowData(list.allRows("completed")))[0].outcome;
    await list.openFilters();
    await list.setFilter("status", outcome);
    await list.setFilter("need", "notes");
    await list.filterAction("cancel").click();
    await expect(list.filterPanel).toBeHidden();
    await expect(list.filterBadge).toBeHidden();
    expect(await list.rows("completed").count()).toBe(before);
    await list.openFilters();
    await expect(list.filterCheckbox("status", outcome)).not.toBeChecked();
    await expect(list.filterCheckbox("need", "notes")).not.toBeChecked();
  });

  test("ASAP-LIST-022: Export date range refuses missing dates, From after To and more than 31 days, without a request @regression @negative @manager @prod", async ({ asapListPage: list, appWrites }) => {
    await list.selectTab("completed");
    await list.openExport();
    await list.exportRangeChange.click();
    const today = await list.browserIsoDate();
    appWrites.reset();
    const cases: [string, string, string][] = [
      ["", today, "Choose both dates."],
      [today, addDays(today, -1), "The From date must be on or before the To date."],
      [addDays(today, -EXPORT_MAX_DAYS), today, `Choose a range of ${EXPORT_MAX_DAYS} days or less.`],
    ];
    for (const [from, to, message] of cases) {
      await test.step(message, async () => {
        await list.exportFrom.fill(from);
        await list.exportTo.fill(to);
        await list.exportRangeApply.click();
        await expect(list.exportRangeMessage).toHaveText(message);
      });
    }
    expect(appWrites.list(), "no range request for an invalid range").toEqual([]);
    await list.closeExport();
  });

  test("ASAP-LIST-023: Export with no column ticked cannot be started @regression @negative @manager @prod", async ({ asapListPage: list }) => {
    await list.selectTab("completed");
    test.skip((await list.rows("completed").count()) === 0, "No completed requests today to export");
    await list.openExport();
    await expect(list.exportGo).toBeEnabled();
    for (const column of await list.exportColumnsChosen()) await list.setExportColumn(column, false);
    expect(await list.exportColumnsChosen()).toEqual([]);
    await expect(list.exportGo).toBeDisabled();
    await list.setExportColumn("rider", true);
    await expect(list.exportGo).toBeEnabled();
    await list.closeExport();
  });

  test("ASAP-LIST-024: Custom date: Apply waits for a day, future days are off, Cancel keeps Today @regression @negative @manager @prod", async ({ asapListPage: list }) => {
    await list.selectTab("completed");
    const today = await list.orgToday();
    await list.dateChip("custom").click();
    await expect(list.datePop).toBeVisible();
    await list.datePickerMode("single").click();
    await expect(list.datePickerButton("apply")).toBeDisabled();
    const tomorrow = addDays(today, 1);
    if (tomorrow.slice(0, 7) === today.slice(0, 7)) await expect(list.datePickerDay(tomorrow)).toBeDisabled();
    await expect(list.datePickerButton("next")).toBeDisabled();
    await list.datePickerButton("cancel").click();
    await expect(list.datePop).toBeHidden();
    await expect(list.dateChip("today")).toHaveAttribute("aria-pressed", "true");
  });

  test("ASAP-LIST-025: A search with no match on Completed shows the empty state; Clear search brings the rows back @regression @negative @manager @prod", async ({ asapListPage: list }) => {
    await completedRows(list, 1);
    const before = await list.rows("completed").count();
    const query = `zz-no-such-rider-${Date.now()}`;
    await list.searchFor(query);
    await expect(list.rows("completed")).toHaveCount(0);
    await expect(list.emptyState("completed")).toBeVisible();
    await expect(list.emptyState("completed")).toContainText(query);
    await list.emptyState("completed").getByRole("button", { name: "Clear search" }).click();
    await expect(list.search).toHaveValue("");
    await expect.poll(() => list.rows("completed").count()).toBe(before);
  });

  // ------------------------------------------------------------------ edge

  test("ASAP-LIST-040: Changing tab clears every filter but keeps the search text and the date range @regression @edge @manager @prod", async ({ asapListPage: list }) => {
    await list.selectTab("new");
    const newRows = await list.allRows("new").count();
    await completedRows(list, 1);
    const all = await list.rowData(list.allRows("completed"));
    const outcome = all[0].outcome;
    await list.openFilters();
    await list.setFilter("status", outcome);
    await list.applyFilters();
    await expect(list.filterBadge).toHaveText("1");
    await expect.poll(() => list.rows("completed").count()).toBe(all.filter((r) => r.outcome === outcome).length);

    await test.step("New Requests has no filter", async () => {
      await list.selectTab("new");
      await expect(list.filterBadge).toBeHidden();
      await expect.poll(() => list.rows("new").count()).toBe(newRows);
    });
    await test.step("Back on Completed the filter is gone", async () => {
      await list.selectTab("completed");
      await expect(list.filterBadge).toBeHidden();
      await expect.poll(() => list.rows("completed").count()).toBe(all.length);
      await list.openFilters();
      await expect(list.filterCheckbox("status", outcome)).not.toBeChecked();
      await list.filterAction("cancel").click();
    });
    await test.step("Search text and the date range stay across tabs", async () => {
      await list.selectDate("yesterday");
      const query = `zz-keep-${Date.now()}`;
      await list.searchFor(query);
      await list.selectTab("new");
      await expect(list.search).toHaveValue(query);
      await expect(list.dateChip("yesterday")).toHaveAttribute("aria-pressed", "true");
      await list.selectTab("completed");
      await expect(list.search).toHaveValue(query);
      await expect(list.dateChip("yesterday")).toHaveAttribute("aria-pressed", "true");
    });
  });

  test("ASAP-LIST-041: Custom range: after the first day, days more than 31 apart are off @regression @edge @manager @prod", async ({ asapListPage: list }) => {
    await list.selectTab("completed");
    const today = await list.orgToday();
    await list.dateChip("custom").click();
    await list.datePickerMode("range").click();
    // Start on the 1st of last month so the next 31 days cross into this month
    const start = `${addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7)}-01`;
    await list.datePickerButton("prev").click();
    await list.datePickerDay(start).click();
    const lastAllowed = addDays(start, 30);
    const firstOff = addDays(start, 31);
    await list.datePickerButton("next").click();
    if (lastAllowed <= today) await expect(list.datePickerDay(lastAllowed)).toBeEnabled();
    if (firstOff <= today) await expect(list.datePickerDay(firstOff)).toBeDisabled();
    await list.datePickerButton("cancel").click();
    await expect(list.dateChip("today")).toHaveAttribute("aria-pressed", "true");
  });

  test("ASAP-LIST-042: Export date range of exactly 31 days is accepted @regression @edge @manager @prod", async ({ asapListPage: list }) => {
    test.skip((await list.browserMinutesToMidnight()) < 5, "Too close to midnight: the range could move mid-test");
    await list.selectTab("completed");
    await list.openExport();
    await list.exportRangeChange.click();
    const today = await list.browserIsoDate();
    await list.exportFrom.fill(addDays(today, -(EXPORT_MAX_DAYS - 1)));
    await list.exportTo.fill(today);
    const loaded = list.page.waitForResponse((r) => r.url().includes("/web/Ajax/exportDispatchRange"), { timeout: 120_000 });
    await list.exportRangeApply.click();
    expect((await loaded).ok()).toBe(true);
    await expect(list.exportRangeApply).toHaveText("Apply", { timeout: 60_000 });
    await expect(list.exportRangeMessage).toHaveText("");
    await expect(list.exportRange).toContainText(" – ");
    await list.closeExport();
  });

  test("ASAP-LIST-043: CSV keeps quotes, ampersands and accents of rider names exactly @regression @edge @manager @prod", async ({ asapListPage: list }, testInfo) => {
    await list.selectTab("completed");
    const all = await list.rowData(list.allRows("completed"));
    const special = all.filter((r) => /["&,']|[^\x00-\x7F]/.test(r.record.rider ?? ""));
    test.skip(special.length === 0, "No completed request today has a rider name with quotes, ampersands or accents");
    await list.searchFor(special[0].record.rider.slice(0, 20));
    await expect.poll(() => list.rows("completed").count()).toBeGreaterThan(0);
    const records = (await list.rowData(list.rows("completed"))).map((r) => r.record);

    await list.openExport();
    const columns = await list.exportColumnsChosen();
    const download = await list.downloadExport();
    const file = testInfo.outputPath("special.csv");
    await download.saveAs(file);
    const text = fs.readFileSync(file, "utf8");
    fs.unlinkSync(file);
    expect(text).toBe(expectedCsv(records, columns));
    expect(text).toContain(csvCell(special[0].record.rider));
  });
});
