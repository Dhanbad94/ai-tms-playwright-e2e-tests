import { test, expect, type AppWrites } from "./fixtures/asap-fixtures";
import { getBaseUrl, uniqueRiderName } from "./fixtures/asap-test-data";
import { csv, textFile, xlsx } from "./fixtures/asap-import-files";
import { TIMEOUTS } from "../../constants";
import {
  AsapImportPage,
  IMPORT_ERRORS,
  IMPORT_MAX_ROWS,
  IMPORT_READ_POSTS,
  IMPORT_WRITES,
  LIST_READ_POSTS,
  type AsapDashboardPage,
} from "../../pages/ASAPOperationMode";
import type { Page } from "@playwright/test";
import { readFileSync } from "fs";

/**
 * Phase 13: Import requests (List view, IMPORT button; ondemand-listview-import.js).
 *
 * A file or pasted rows -> Match columns -> Check and fill -> Create N
 * requests, each sent as Add to queue (POST pendingDispatchDriver), then the
 * column layout is remembered for the org (POST odImportMemory).
 *
 * Read-only tests abort both writes in the browser and prove nothing was sent;
 * the Excel reader (POST odImportRead) is a read and is allowed. Files are
 * built in memory (fixtures/asap-import-files.ts): no phone numbers, except
 * the app's own sample file, whose made-up phones are never printed.
 *
 * Stops come from the org at run time (two "both directions" stops with plain
 * names), so a renamed stop does not break the suite. Stops for the stop-mode
 * edge cases are added to this page's copy of the stop list only.
 *
 * The @crud test (staging) imports two requests with no phone, named
 * QA-ASAP-..., which the createdRequests fixture rejects afterwards. Its header
 * row has a "QA Ref" column, so the layout it saves (one entry in the org's
 * import memory, the same every run) is used by no real file.
 */
const baseUrl = getBaseUrl();
const env = (process.env.ENV || "staging").toLowerCase();
/** Requests the List view sends by itself: the map-filter preference and the dispatch-log refresh (reads over POST). */
const LIST_BACKGROUND = /\/update-mapfilter$|\/web\/Ajax\/dispatchLogsContent$/;

type Stops = { a: string; b: string };

async function openImport(page: Page, dash: AsapDashboardPage): Promise<{ imp: AsapImportPage; stops: Stops }> {
  await dash.goto(baseUrl);
  test.skip(
    env !== "staging" && !(await dash.hasAsapUi()),
    `The new ASAP dashboard UI (OD_ASAP_NEW_UI) is not deployed on ${env} yet`
  );
  await dash.expectLoaded();
  await dash.switchToListView();
  const imp = new AsapImportPage(page);
  const plain = (await imp.stops()).filter((s) => s.mode === 1 && /^[A-Za-z][A-Za-z0-9 ]{2,40}$/.test(s.name));
  const names = [...new Set(plain.map((s) => s.name))].filter((n) => plain.filter((s) => s.name === n).length === 1);
  test.skip(names.length < 2, "The org needs two active stops (both directions) with plain, unique names");
  return { imp, stops: { a: names[0], b: names[1] } };
}

/** Abort Import's writes in the browser; the guard below still sees the attempt. */
async function blockImportWrites(page: Page): Promise<void> {
  await page.route(IMPORT_WRITES, (route) => route.abort());
}

/** Requests the test caused that are not reads (the Excel reader and the List view's own refreshes are reads). */
function unexpectedWrites(appWrites: AppWrites): string[] {
  return appWrites.list().filter((w) => !IMPORT_READ_POSTS.test(w) && !LIST_READ_POSTS.test(w) && !LIST_BACKGROUND.test(w));
}

const HEAD = ["Guest Name", "Pax", "From", "To"];

test.describe("ASAP Import requests (read-only) @asap-mode @manager", () => {
  test.beforeEach(async ({ page }) => {
    test.slow();
    await blockImportWrites(page);
  });

  // ---------------------------------------------------------------- positive

  test("ASAP-IMP-001: IMPORT opens the dialog on step 1; Next stays disabled until something is pasted; Cancel closes it @regression @manager @prod", async ({ page, asapDashboardPage: dash, appWrites }) => {
    const { imp } = await openImport(page, dash);
    appWrites.reset();
    await imp.open();
    await expect(imp.title).toHaveText("Import requests");
    await expect(imp.modal.locator("[data-oli-step]")).toHaveText(["1. Add file", "2. Match columns", "3. Check and fill"]);
    expect(await imp.currentStep()).toBe("src");
    await expect(imp.fileInput).toHaveAttribute("accept", /\.xlsx.*\.xls.*\.csv.*\.tsv.*\.txt/);
    await expect(imp.body).toContainText(`Up to ${IMPORT_MAX_ROWS} rows`);
    await expect(imp.body).toContainText("Nothing is created until you confirm");
    await expect(imp.sample).toHaveText("Download a sample file with your stops");
    await expect(imp.next).toBeDisabled();
    await imp.paste.fill("a,b");
    await expect(imp.next).toBeEnabled();
    await imp.paste.fill("   \n\t ");
    await expect(imp.next, "a blank paste is not rows").toBeDisabled();
    await imp.close("cancel");
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-IMP-002: Pasted rows with a header are matched by column name and every row is ready to create @regression @manager @prod", async ({ page, asapDashboardPage: dash, appWrites }) => {
    const { imp, stops } = await openImport(page, dash);
    appWrites.reset();
    await imp.open();
    await imp.pasteRows(csv([["Guest Name", "Pax", "Phone", "From", "To"], ["QA Import One", "2", "", stops.a, stops.b], ["QA Import Two", "1", "", stops.b, stops.a]]));
    await imp.expectMapStep();
    expect(await imp.currentStep()).toBe("map");
    await expect(imp.mapSummary).toHaveText(/^Pasted rows · 2 rows · 5 columns/);
    await expect(imp.moreWarning).toHaveCount(0);
    expect(await imp.mapping()).toMatchObject({ name: "Guest Name", count: "Pax", phone: "Phone", pickup: "From", dropoff: "To" });
    await imp.goToReview();
    await imp.waitForChecks();
    await expect(imp.rows).toHaveCount(2);
    expect(await imp.value(0, "name")).toBe("QA Import One");
    expect(await imp.value(0, "count")).toBe("2");
    expect(await imp.value(0, "pickup")).toBe(stops.a);
    expect(await imp.value(1, "dropoff")).toBe(stops.a);
    expect(await imp.issues()).toEqual([{}, {}]);
    await expect(imp.reviewSummary).toHaveText("Pasted rows · 2 rows · 2 ready");
    await expect(imp.go).toHaveText("Create 2 requests");
    await expect(imp.go).toBeEnabled();
    await expect(imp.body).toContainText("These requests are for now: each one goes to the queue as soon as it is created");
    await imp.close("x");
    expect(unexpectedWrites(appWrites), "nothing is created without Create").toEqual([]);
  });

  test("ASAP-IMP-003: CSV, TSV and text files are read in the browser (nothing is uploaded) @regression @manager @prod", async ({ page, asapDashboardPage: dash, appWrites }) => {
    const { imp, stops } = await openImport(page, dash);
    const rows = [HEAD, ["QA Import One", "2", stops.a, stops.b], ["QA Import Two", "3", stops.b, stops.a]];
    appWrites.reset();
    for (const file of [
      textFile("requests.csv", csv(rows)),
      textFile("requests.tsv", rows.map((r) => r.join("\t")).join("\n"), "text/tab-separated-values"),
      textFile("requests.txt", rows.map((r) => r.join("|")).join("\n"), "text/plain"),
    ]) {
      await imp.open();
      await imp.upload(file);
      await imp.expectMapStep();
      await expect(imp.mapSummary, file.name).toHaveText(new RegExp(`^${file.name.replace(".", "\\.")} · 2 rows · 4 columns`));
      expect(await imp.mapping(), file.name).toMatchObject({ name: "Guest Name", count: "Pax", pickup: "From", dropoff: "To" });
      await imp.goToReview();
      await imp.waitForChecks();
      expect(await imp.value(1, "count"), file.name).toBe("3");
      await expect(imp.go, file.name).toHaveText("Create 2 requests");
      await imp.close("x");
    }
    expect(appWrites.list().filter((w) => IMPORT_READ_POSTS.test(w)), "text files never go to the Excel reader").toEqual([]);
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-IMP-004: An .xlsx file is read by the server (odImportRead) and matched like a paste @regression @manager @prod", async ({ page, asapDashboardPage: dash, appWrites }) => {
    const { imp, stops } = await openImport(page, dash);
    const file = await xlsx(page, "requests.xlsx", [HEAD, ["QA Import One", "2", stops.a, stops.b], ["QA Import Two", "1", stops.b, stops.a], ["QA Import Three", "4", stops.a, stops.b]]);
    appWrites.reset();
    await imp.open();
    const read = page.waitForResponse(IMPORT_READ_POSTS, { timeout: TIMEOUTS.NAVIGATION });
    await imp.upload(file);
    expect((await read).ok()).toBe(true);
    await imp.expectMapStep();
    await expect(imp.mapSummary).toHaveText(/^requests\.xlsx · 3 rows · 4 columns/);
    await imp.goToReview();
    await imp.waitForChecks();
    expect(await imp.value(2, "name")).toBe("QA Import Three");
    expect(await imp.value(2, "count")).toBe("4");
    expect(await imp.issues()).toEqual([{}, {}, {}]);
    await expect(imp.go).toHaveText("Create 3 requests");
    await imp.close("x");
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-IMP-005: The sample file (made with the org's stops) imports back with every row ready @regression @manager @prod", async ({ page, asapDashboardPage: dash, appWrites }) => {
    const { imp } = await openImport(page, dash);
    appWrites.reset();
    await imp.open();
    const download = page.waitForEvent("download");
    await imp.sample.click();
    const file = await download;
    expect(file.suggestedFilename()).toBe("import-requests-sample.xlsx");
    const buffer = readFileSync(await file.path());
    await expect(imp.sample).toHaveText("Download a sample file with your stops");
    // Upload under its own name: the download's temp path has no extension, and the dialog reads by extension
    await imp.upload({ name: file.suggestedFilename(), mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer });
    await imp.expectMapStep();
    // The sample's header row is the dialog's own field names
    expect(await imp.mapping()).toMatchObject({ name: "Rider name", count: "Riders", phone: "Phone", pickup: "Pick-up", dropoff: "Drop-off" });
    await imp.goToReview();
    await imp.waitForChecks();
    const n = await imp.rows.count();
    expect(n, "the sample has rows when the org has two stops").toBeGreaterThan(0);
    // Made-up phones: compared in the page, never printed
    expect(await imp.issues()).toEqual(Array.from({ length: n }, () => ({})));
    await expect(imp.go).toHaveText(`Create ${n} request${n === 1 ? "" : "s"}`);
    await imp.close("x");
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-IMP-006: Rows without a header row are matched by what the values look like @regression @manager @prod", async ({ page, asapDashboardPage: dash, appWrites }) => {
    const { imp, stops } = await openImport(page, dash);
    appWrites.reset();
    await imp.open();
    await imp.pasteRows(csv([["QA Import One", "2", stops.a, stops.b], ["QA Import Two", "1", stops.b, stops.a], ["QA Import Three", "3", stops.a, stops.b]]));
    await imp.expectMapStep();
    await expect(imp.mapSummary).toHaveText(/^Pasted rows · 3 rows · 4 columns · no header row/);
    expect(await imp.mapping()).toMatchObject({ name: "Column 1", count: "Column 2", pickup: "Column 3", dropoff: "Column 4" });
    await imp.goToReview();
    await imp.waitForChecks();
    expect(await imp.value(0, "name"), "the first row is a request, not a header").toBe("QA Import One");
    await expect(imp.go).toHaveText("Create 3 requests");
    await imp.close("x");
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-IMP-007: A Route column ('A → B' or 'A to B') fills both pick-up and drop-off @regression @manager @prod", async ({ page, asapDashboardPage: dash, appWrites }) => {
    const { imp, stops } = await openImport(page, dash);
    appWrites.reset();
    await imp.open();
    await imp.pasteRows(csv([["Guest Name", "Pax", "Route"], ["QA Import One", "2", `${stops.a} → ${stops.b}`], ["QA Import Two", "1", `${stops.b} to ${stops.a}`]]));
    await imp.expectMapStep();
    expect(await imp.mapping()).toMatchObject({ name: "Guest Name", count: "Pax", route: "Route", pickup: "", dropoff: "" });
    await imp.goToReview();
    await imp.waitForChecks();
    expect([await imp.value(0, "pickup"), await imp.value(0, "dropoff")]).toEqual([stops.a, stops.b]);
    expect([await imp.value(1, "pickup"), await imp.value(1, "dropoff")]).toEqual([stops.b, stops.a]);
    await expect(imp.go).toHaveText("Create 2 requests");
    await imp.close("x");
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-IMP-009: Changing a column match changes the review; Back goes to Match columns, then to the file step @regression @manager @prod", async ({ page, asapDashboardPage: dash, appWrites }) => {
    const { imp, stops } = await openImport(page, dash);
    appWrites.reset();
    await imp.open();
    await imp.pasteRows(csv([["Guest Name", "Pax", "From", "To", "Comments"], ["QA Import One", "2", stops.a, stops.b, "QA Import Alias"]]));
    await imp.expectMapStep();
    await imp.setMapping("name", "Comments");
    expect((await imp.mapping()).name).toBe("Comments");
    await imp.goToReview();
    await imp.waitForChecks();
    expect(await imp.value(0, "name")).toBe("QA Import Alias");
    await imp.back.click();
    await imp.expectMapStep();
    expect((await imp.mapping()).name, "Back keeps the match").toBe("Comments");
    await imp.setMapping("name", null);
    await expect(imp.body.locator('label.oli-mapf.oli-none:has(select[data-oli-map="name"])'), "shown as not in the file").toHaveCount(1);
    await imp.goToReview();
    await imp.waitForChecks();
    expect((await imp.issues())[0].name).toBe("Not in the file");
    await expect(imp.go).toHaveText(IMPORT_ERRORS.blocked);
    await imp.back.click();
    await imp.expectMapStep();
    await imp.back.click();
    expect(await imp.currentStep()).toBe("src");
    await expect(imp.paste, "the file step starts again").toHaveValue("");
    await imp.close("cancel");
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-IMP-010: Unticked rows are left out of Create; untick all leaves nothing to create @regression @manager @prod", async ({ page, asapDashboardPage: dash, appWrites }) => {
    const { imp, stops } = await openImport(page, dash);
    appWrites.reset();
    await imp.open();
    await imp.pasteRows(csv([HEAD, ["QA Import One", "1", stops.a, stops.b], ["QA Import Two", "2", stops.a, stops.b], ["QA Import Three", "3", stops.a, stops.b]]));
    await imp.expectMapStep();
    await imp.goToReview();
    await imp.waitForChecks();
    await expect(imp.go).toHaveText("Create 3 requests");
    await imp.setTick(1, false);
    await expect(imp.row(1)).toHaveClass(/oli-off/);
    await expect(imp.go).toHaveText("Create 2 requests");
    await expect(imp.reviewSummary).toHaveText("Pasted rows · 3 rows · 2 ready");
    await expect(imp.allRows).not.toBeChecked();
    await imp.setAll(true);
    await expect(imp.go).toHaveText("Create 3 requests");
    await imp.setAll(false);
    // Its wording is ASAP-IMP-046 (a known bug); here only that nothing can be sent
    await expect(imp.go).toHaveText(/ 0 requests$/);
    await expect(imp.go).toBeDisabled();
    await expect(imp.reviewSummary).toHaveText("Pasted rows · 3 rows · 0 ready");
    await imp.close("x");
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  // ---------------------------------------------------------------- negative

  test("ASAP-IMP-020: One column, a header with no rows, or an empty file: an error on step 1, nothing else @regression @negative @manager @prod", async ({ page, asapDashboardPage: dash, appWrites }) => {
    const { imp } = await openImport(page, dash);
    appWrites.reset();
    await imp.open();
    await imp.pasteRows("Guest Name\nQA Import One\nQA Import Two");
    await expect(imp.error).toHaveText(IMPORT_ERRORS.oneColumn);
    expect(await imp.currentStep()).toBe("src");
    await imp.pasteRows(HEAD.join(","));
    await expect(imp.error).toHaveText(IMPORT_ERRORS.headerOnly);
    await imp.upload(textFile("empty.csv", ""));
    await expect(imp.error).toHaveText(IMPORT_ERRORS.noRows("empty.csv"));
    await imp.upload(textFile("blank-lines.csv", "\r\n\r\n  \r\n"));
    await expect(imp.error).toHaveText(/^(No rows were found in blank-lines\.csv\.|Only one column was found\.)/);
    expect(await imp.currentStep()).toBe("src");
    await imp.close("cancel");
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-IMP-021: A PDF or Word file, or a file over 5 MB, is refused in the browser @regression @negative @manager @prod", async ({ page, asapDashboardPage: dash, appWrites }) => {
    const { imp } = await openImport(page, dash);
    appWrites.reset();
    await imp.open();
    await imp.upload({ name: "bookings.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%QA\n") });
    await expect(imp.error).toHaveText(IMPORT_ERRORS.notReadable("bookings.pdf"));
    await imp.upload({ name: "bookings.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: Buffer.from("PK QA") });
    await expect(imp.error).toHaveText(IMPORT_ERRORS.notReadable("bookings.docx"));
    const big = Buffer.alloc(5 * 1024 * 1024 + 1, "a");
    await imp.upload({ name: "big.csv", mimeType: "text/csv", buffer: big });
    await expect(imp.error).toHaveText(IMPORT_ERRORS.tooBig);
    await imp.upload({ name: "big.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: big });
    await expect(imp.error, "checked before upload").toHaveText(IMPORT_ERRORS.tooBig);
    expect(await imp.currentStep()).toBe("src");
    await imp.close("cancel");
    expect(appWrites.list().filter((w) => IMPORT_READ_POSTS.test(w)), "no refused file goes to the server").toEqual([]);
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-IMP-022: A file named .xlsx that is not Excel is refused by the server with a clear message @regression @negative @manager @prod", async ({ page, asapDashboardPage: dash, appWrites }) => {
    const { imp, stops } = await openImport(page, dash);
    appWrites.reset();
    await imp.open();
    const read = page.waitForResponse(IMPORT_READ_POSTS, { timeout: TIMEOUTS.NAVIGATION });
    await imp.upload(textFile("renamed.xlsx", csv([HEAD, ["QA Import One", "1", stops.a, stops.b]]), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"));
    await read;
    await expect(imp.error).toHaveText(IMPORT_ERRORS.notExcel);
    expect(await imp.currentStep()).toBe("src");
    await imp.close("cancel");
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-IMP-023: Rows the app cannot create are marked with the reason and block Create @regression @negative @manager @prod", async ({ page, asapDashboardPage: dash, appWrites }) => {
    const { imp, stops } = await openImport(page, dash);
    appWrites.reset();
    await imp.open();
    await imp.pasteRows(csv([
      ["Guest Name", "Pax", "Phone", "From", "To", "Notes"],
      ["QA Import Ok", "2", "", stops.a, stops.b, ""],
      ["QA Import Count", "x", "", stops.a, stops.b, ""],
      ["QA Import Zero", "0", "", stops.a, stops.b, ""],
      ["QA Import Many", "100", "", stops.a, stops.b, ""],
      ["QA Import Phone", "1", "123", stops.a, stops.b, ""],
      ["Q".repeat(51), "1", "", stops.a, stops.b, ""],
      ["QA Import Note", "1", "", stops.a, stops.b, "n".repeat(151)],
      ["QA Import Same", "1", "", stops.a, stops.a, ""],
      ["", "1", "", stops.a, stops.b, ""],
      ["QA Import NoStop", "1", "", "", stops.b, ""],
    ]));
    await imp.expectMapStep();
    await imp.goToReview();
    await imp.waitForChecks();
    const issues = await imp.issues();
    expect(issues[0], "a good row has no mark").toEqual({});
    expect(issues[1]).toEqual({ count: "Could not read “x”" });
    expect(issues[2]).toEqual({ count: "Could not read “0”" });
    expect(issues[3], "a count is 1 or 2 digits").toEqual({ count: "Could not read “100”" });
    expect(issues[4]).toEqual({ phone: "Too short" });
    expect(issues[5]).toEqual({ name: "Too long: 50 characters at most" });
    expect(issues[7]).toEqual({ dropoff: "Same as pick-up" });
    expect(issues[8]).toEqual({ name: "Not in the file" });
    expect(issues[9]).toEqual({ pickup: "Not in the file" });
    // The note field is optional and only there when the org's Create form has it
    if (await imp.cell(6, "note").count()) expect(issues[6]).toEqual({ note: "Too long: 150 characters at most" });
    await expect(imp.reviewSummary).toHaveText(/ · 1 ready · (8|9) need you$/);
    await expect(imp.go).toHaveText(IMPORT_ERRORS.blocked);
    await expect(imp.go).toBeDisabled();
    await imp.close("x");
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-IMP-024: Cancel, ×, the backdrop and Escape all close without sending; the dialog reopens empty @regression @negative @manager @prod", async ({ page, asapDashboardPage: dash, appWrites }) => {
    const { imp, stops } = await openImport(page, dash);
    const rows = csv([HEAD, ["QA Import One", "2", stops.a, stops.b]]);
    appWrites.reset();
    // Cancel is on step 1 only (later steps have Back): close with a paste typed in
    await imp.open();
    await imp.paste.fill(rows);
    await imp.close("cancel");
    await imp.open();
    await expect(imp.paste, "after Cancel").toHaveValue("");
    await imp.close("x");
    // ×, the backdrop and Escape on the review step, with rows ready to create
    for (const how of ["x", "backdrop", "escape"] as const) {
      await imp.open();
      await imp.pasteRows(rows);
      await imp.expectMapStep();
      await imp.goToReview();
      await expect(imp.go).toHaveText("Create 1 request");
      await imp.close(how);
      await imp.open();
      expect(await imp.currentStep(), `after ${how}`).toBe("src");
      await expect(imp.paste, `after ${how}`).toHaveValue("");
      await expect(imp.error).toHaveText("");
      await imp.close("cancel");
    }
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  // ---------------------------------------------------------------- edge

  test("ASAP-IMP-040: 500 rows import whole; 501 rows warn and keep the first 500 (paste and Excel) @regression @edge @manager @prod", async ({ page, asapDashboardPage: dash, appWrites }) => {
    const { imp, stops } = await openImport(page, dash);
    const many = (n: number) => [HEAD, ...Array.from({ length: n }, (_, i) => [`QA Import ${i + 1}`, "1", stops.a, stops.b])];
    appWrites.reset();
    await imp.open();
    await imp.pasteRows(csv(many(500)));
    await imp.expectMapStep();
    await expect(imp.mapSummary).toHaveText(/^Pasted rows · 500 rows · 4 columns/);
    await expect(imp.moreWarning).toHaveCount(0);
    await imp.back.click();
    await imp.pasteRows(csv(many(501)));
    await imp.expectMapStep();
    await expect(imp.mapSummary).toHaveText(/^Pasted rows · 500 rows · 4 columns/);
    await expect(imp.moreWarning).toHaveText(IMPORT_ERRORS.more);
    await imp.back.click();
    await imp.upload(await xlsx(page, "many.xlsx", many(501)));
    await imp.expectMapStep();
    await expect(imp.mapSummary).toHaveText(/^many\.xlsx · 500 rows · 4 columns/);
    await expect(imp.moreWarning).toHaveText(IMPORT_ERRORS.more);
    await imp.back.click();
    await imp.upload(await xlsx(page, "exact.xlsx", many(500)));
    await imp.expectMapStep();
    await expect(imp.mapSummary).toHaveText(/^exact\.xlsx · 500 rows · 4 columns/);
    await expect(imp.moreWarning).toHaveCount(0);
    await imp.close("x");
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-IMP-041: Quoted cells, semicolons, a BOM and Windows line ends are read as Excel writes them @regression @edge @manager @prod", async ({ page, asapDashboardPage: dash, appWrites }) => {
    const { imp, stops } = await openImport(page, dash);
    appWrites.reset();
    await imp.open();
    // Comma and quote inside a cell, a line break inside quotes is not used (one row per line in a paste)
    await imp.upload(textFile("quoted.csv", "﻿" + csv([HEAD, ["Import, QA", "2", stops.a, stops.b], ['QA "Quoted" Import', "1", stops.b, stops.a]])));
    await imp.expectMapStep();
    expect((await imp.mapping()).name, "the BOM is not part of the first header").toBe("Guest Name");
    await imp.goToReview();
    expect(await imp.value(0, "name")).toBe("Import, QA");
    expect(await imp.value(1, "name")).toBe('QA "Quoted" Import');
    expect(await imp.value(1, "count"), "CRLF leaves no \\r on the last cell").toBe("1");
    await imp.waitForChecks();
    expect(await imp.issues()).toEqual([{}, {}]);
    await imp.back.click();
    await imp.back.click();
    await imp.upload(textFile("semicolons.csv", csv([HEAD, ["QA Import Semi", "3", stops.a, stops.b]], ";")));
    await imp.expectMapStep();
    await expect(imp.mapSummary).toHaveText(/^semicolons\.csv · 1 row · 4 columns/);
    await imp.goToReview();
    expect(await imp.value(0, "count")).toBe("3");
    await imp.close("x");
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-IMP-042: Pick-up-only, drop-off-only and two stops with one name are asked about, then a pick clears the mark @regression @edge @manager @prod", async ({ page, asapDashboardPage: dash, appWrites }) => {
    const { imp, stops } = await openImport(page, dash);
    // Stops added to this page's copy of the list only (the dialog reads it when it opens)
    await page.evaluate(() => {
      // An array on this org (keys are indexes; jQuery's $.each skips named keys), else an object
      const w = window as unknown as { dispatchStops: Record<string, { stops: unknown[] | Record<string, unknown> }>; orgKey: string };
      const list = w.dispatchStops[w.orgKey].stops;
      const add = (key: string, id: number, name: string, address: string, mode: number) => {
        const stop = { stop_id: id, name, address, mode, dynamic_entry: 0, stopStatus: 1 };
        if (Array.isArray(list)) list.push(stop);
        else list[key] = stop;
      };
      add("qa_imp_pick", 990001, "QA Import PickOnly", "1 QA Pick St", 2);
      add("qa_imp_drop", 990002, "QA Import DropOnly", "2 QA Drop St", 3);
      add("qa_imp_twin1", 990003, "QA Import Twin", "3 QA Twin St", 1);
      add("qa_imp_twin2", 990004, "QA Import Twin", "4 QA Twin St", 1);
    });
    appWrites.reset();
    await imp.open();
    await imp.pasteRows(csv([
      HEAD,
      ["QA Import One", "1", "QA Import DropOnly", stops.b],
      ["QA Import Two", "1", stops.a, "QA Import PickOnly"],
      ["QA Import Three", "1", "QA Import Twin", stops.b],
      ["QA Import Four", "1", "QA Import PickOnly", "QA Import DropOnly"],
    ]));
    await imp.expectMapStep();
    await imp.goToReview();
    await imp.waitForChecks();
    const issues = await imp.issues();
    expect(issues[0]).toEqual({ pickup: "“QA Import DropOnly” is a drop-off only stop" });
    expect(issues[1]).toEqual({ dropoff: "“QA Import PickOnly” is a pick-up only stop" });
    expect(issues[2]).toEqual({ pickup: "2 stops are named “QA Import Twin”: pick one" });
    expect(issues[3], "each side uses the stop it allows").toEqual({});
    // Lists offer only the stops for that side, and twins with their address
    const pickups = await imp.input(0, "pickup").locator("option").allTextContents();
    expect(pickups).not.toContain("QA Import DropOnly");
    expect(pickups).toEqual(expect.arrayContaining(["QA Import Twin · 3 QA Twin St", "QA Import Twin · 4 QA Twin St", "QA Import PickOnly"]));
    await imp.choose(2, "pickup", "QA Import Twin · 4 QA Twin St");
    await expect(imp.cell(2, "pickup")).not.toHaveClass(/oli-miss/);
    expect((await imp.issues())[2]).toEqual({});
    await expect(imp.reviewSummary).toHaveText(/ · 2 ready · 2 need you$/);
    await imp.close("x");
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-IMP-043: Fixing or unticking the rows that need you unblocks Create @regression @edge @manager @prod", async ({ page, asapDashboardPage: dash, appWrites }) => {
    const { imp, stops } = await openImport(page, dash);
    appWrites.reset();
    await imp.open();
    await imp.pasteRows(csv([
      ["Guest Name", "Pax", "Phone", "From", "To"],
      ["QA Import Ok", "1", "", stops.a, stops.b],
      ["QA Import Count", "x", "", stops.a, stops.b],
      ["", "2", "", stops.a, stops.b],
      ["QA Import Same", "1", "", stops.a, stops.a],
      ["QA Import Phone", "1", "123", stops.a, stops.b],
    ]));
    await imp.expectMapStep();
    await imp.goToReview();
    await imp.waitForChecks();
    await expect(imp.go).toHaveText(IMPORT_ERRORS.blocked);
    await imp.fill(1, "count", "2");
    await expect(imp.cell(1, "count")).not.toHaveClass(/oli-miss/);
    await imp.fill(2, "name", "QA Import Named");
    await expect(imp.cell(2, "name")).not.toHaveClass(/oli-miss/);
    await imp.choose(3, "dropoff", stops.b);
    await expect(imp.cell(3, "dropoff")).not.toHaveClass(/oli-miss/);
    await imp.fill(1, "count", "100");
    await expect(imp.cell(1, "count").locator(".oli-hint"), "the mark comes back for a bad value").toHaveText("Use 1 to 99");
    await imp.fill(1, "count", "99");
    await expect(imp.reviewSummary).toHaveText(/ · 4 ready · 1 need you$/);
    await expect(imp.go).toBeDisabled();
    await imp.setTick(4, false);
    expect((await imp.issues())[4], "an unticked row is not marked").toEqual({});
    await expect(imp.go).toHaveText("Create 4 requests");
    await expect(imp.go).toBeEnabled();
    await imp.fill(4, "phone", "");
    await imp.setTick(4, true);
    await expect(imp.go, "clearing the bad phone makes the row ready").toHaveText("Create 5 requests");
    await imp.close("x");
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test.fail("ASAP-IMP-045: The review table's tick boxes (each row and 'every row') can be seen and clicked @regression @edge @manager @prod", async ({ page, asapDashboardPage: dash, appWrites }) => {
    // Known bug (2026-12-16): layout.css moves every bare checkbox to left:-9999px (other widgets draw the box with a
    // <label>); the dialog's boxes have no label, so the first column is empty and no row can be unticked by hand (roadmap 0fba1082).
    const { imp, stops } = await openImport(page, dash);
    appWrites.reset();
    await imp.open();
    await imp.pasteRows(csv([HEAD, ["QA Import One", "1", stops.a, stops.b], ["QA Import Two", "2", stops.a, stops.b]]));
    await imp.expectMapStep();
    await imp.goToReview();
    const visible = async () => ({
      row: await imp.rowTick(0).evaluate((el) => { const r = el.getBoundingClientRect(); return r.right > 0 && getComputedStyle(el).opacity !== "0"; }),
      all: await imp.allRows.evaluate((el) => { const r = el.getBoundingClientRect(); return r.right > 0 && getComputedStyle(el).opacity !== "0"; }),
    });
    const seen = await visible();
    await imp.close("x");
    expect(unexpectedWrites(appWrites)).toEqual([]);
    expect(seen).toEqual({ row: true, all: true });
  });

  test.fail("ASAP-IMP-046: With every row unticked, Create does not say 'Try again' (nothing was tried) @regression @edge @manager @prod", async ({ page, asapDashboardPage: dash, appWrites }) => {
    // Known bug (2026-12-16): paintSummary counts failed rows among the ticked ones; with none ticked 0 === 0, so the
    // disabled button reads "Try again: 0 requests" (roadmap 3753ab07).
    const { imp, stops } = await openImport(page, dash);
    appWrites.reset();
    await imp.open();
    await imp.pasteRows(csv([HEAD, ["QA Import One", "1", stops.a, stops.b]]));
    await imp.expectMapStep();
    await imp.goToReview();
    await imp.setAll(false);
    const text = await imp.go.innerText();
    await imp.close("x");
    expect(unexpectedWrites(appWrites)).toEqual([]);
    expect(text).not.toMatch(/^Try again/);
  });

  test.fail("ASAP-IMP-044: An Excel sheet with blank rows above 500 requests loads all 500, or warns @regression @edge @manager @prod", async ({ page, asapDashboardPage: dash, appWrites }) => {
    // Known bug (2026-12-16): odImportRead stops at sheet row 502 (Od_import_read_filter) before blank rows are
    // dropped, so every blank row pushes one request out, silently: 10 blank rows -> 491 of 500, no warning (roadmap 81a90c14).
    const { imp, stops } = await openImport(page, dash);
    const rows: Array<string[] | null> = [HEAD, ...Array.from({ length: 10 }, () => null)];
    for (let i = 1; i <= IMPORT_MAX_ROWS; i++) rows.push([`QA Import ${i}`, "1", stops.a, stops.b]);
    appWrites.reset();
    await imp.open();
    await imp.upload(await xlsx(page, "gaps.xlsx", rows));
    await imp.expectMapStep();
    const summary = await imp.mapSummary.innerText();
    const warned = (await imp.moreWarning.count()) > 0;
    await imp.close("x");
    expect(unexpectedWrites(appWrites)).toEqual([]);
    expect(warned || /· 500 rows ·/.test(summary), `got "${summary.split(" · ").slice(0, 2).join(" · ")}" and ${warned ? "a" : "no"} warning`).toBe(true);
  });
});

test.describe("ASAP Import requests: create (staging) @asap-mode @manager @crud", () => {
  test("ASAP-IMP-050: Create imports the ticked rows into New Requests; the layout is remembered next time @regression @manager @crud", async (
    { page, asapDashboardPage: dash, createdRequests },
    testInfo
  ) => {
    test.skip(env !== "staging", "Creates requests: staging only");
    test.slow();
    const { imp, stops } = await openImport(page, dash);
    const base = uniqueRiderName(testInfo.workerIndex);
    const names = [`${base}-1`, `${base}-2`];
    names.forEach((n) => createdRequests.add(n));
    // No phone (no SMS); a third row is left unticked and must not be created
    const header = ["Guest Name", "Pax", "From", "To", "QA Ref"];
    const sent: string[] = [];
    page.on("request", (r) => {
      if (/\/web\/Ajax\/pendingDispatchDriver$/.test(new URL(r.url()).pathname)) sent.push(r.postData() ?? "");
    });
    await imp.open();
    await imp.pasteRows(csv([header, [names[0], "2", stops.a, stops.b, "qa"], [names[1], "1", stops.b, stops.a, "qa"], [`${base}-skip`, "1", stops.a, stops.b, "qa"]]));
    await imp.expectMapStep();
    // Not checked for "not remembered" here: the org keeps this layout from the first run (one entry, reused)
    await imp.goToReview();
    await imp.waitForChecks();
    await imp.setTick(2, false);
    await expect(imp.go).toHaveText("Create 2 requests");
    const memory = page.waitForRequest(/\/web\/Ajax\/odImportMemory$/);
    await imp.go.click();
    await expect(imp.go).toHaveText("Close", { timeout: TIMEOUTS.NAVIGATION });
    await expect(imp.row(0).locator(".oli-res")).toHaveText("Created");
    await expect(imp.row(1).locator(".oli-res")).toHaveText("Created");
    await expect(imp.row(2).locator(".oli-res")).toHaveText("");
    await expect(imp.reviewSummary).toContainText("2 created");
    await expect(imp.back, "Back is off once requests exist").toBeDisabled();
    expect(sent, "one request per ticked row").toHaveLength(2);
    for (const body of sent) {
      const form = new URLSearchParams(body);
      expect(form.get("assign_later")).toBe("on");
      expect(form.get("dispatch_guest_phone") ?? "", "no phone, no SMS").toBe("");
    }
    expect(new URLSearchParams((await memory).postData() ?? "").get("memory") ?? "").toContain("guest name|pax|from|to|qa ref");
    await imp.go.click();
    await imp.expectClosed();

    // In New Requests (Map view)
    await dash.switchToMapView();
    await dash.selectTab("new");
    for (const n of names) await expect(dash.requestCardNamed(n)).toHaveCount(1, { timeout: TIMEOUTS.NAVIGATION });
    await expect(dash.requestCardNamed(`${base}-skip`)).toHaveCount(0);

    // Next time, the same header row uses the saved layout
    await page.reload();
    await dash.expectLoaded();
    await dash.switchToListView();
    await page.route(IMPORT_WRITES, (route) => route.abort());
    await imp.open();
    await imp.pasteRows(csv([header, ["QA Import Again", "1", stops.a, stops.b, "qa"]]));
    await imp.expectMapStep();
    await expect(imp.mapSummary).toContainText(IMPORT_ERRORS.remembered);
    await imp.close("x");
    // Cleanup rejects the requests from the Map view
    await dash.switchToMapView();
  });
});
