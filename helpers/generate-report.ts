#!/usr/bin/env npx tsx
/**
 * Custom Test Report Generator
 *
 * Reads Playwright's test-results.json and produces:
 *   1. dashboard-report.html  - styled HTML dashboard (Total / Passed / Failed /
 *      Skipped / Passed-on-retry (flaky) / Retried / Pass Rate / Duration + per-file table).
 *      As in the rider repo's dashboard: the count cards and the filter chips filter
 *      the table by status, and a search box filters it by test name.
 *   2. report-summary.json    - the computed metrics (single source of truth for CI/Slack)
 *   3. A console summary line
 *   4. (CI) a markdown summary appended to $GITHUB_STEP_SUMMARY when that env var is set
 *
 * Usage:
 *   npx tsx helpers/generate-report.ts
 *   # or:  npm run report:dashboard
 */

import * as fs from "fs";
import * as path from "path";

interface TestResult {
  status: string;
  duration: number;
  retry: number;
  error?: { message?: string };
}
interface TestCase {
  status: string;
  results: TestResult[];
}
interface Spec {
  title: string;
  tests: TestCase[];
}
interface Suite {
  title?: string;
  file?: string;
  suites?: Suite[];
  specs?: Spec[];
}
interface PlaywrightReport {
  stats: {
    expected: number;
    unexpected: number;
    skipped: number;
    flaky: number;
    duration: number;
    startTime: string;
  };
  suites: Suite[];
}

type RowStatus = "passed" | "failed" | "skipped" | "flaky";
interface TestRow {
  file: string;
  name: string;
  status: RowStatus;
  duration: number;
  retries: number;
  error?: string;
}

/** Walk the full suite tree (any nesting depth) and collect one row per test, grouped by file. */
function collectTests(suite: Suite, parentFile = ""): TestRow[] {
  const rows: TestRow[] = [];
  const file = suite.file || parentFile;

  for (const spec of suite.specs || []) {
    for (const test of spec.tests || []) {
      const totalDuration = test.results?.reduce((s, r) => s + r.duration, 0) || 0;
      const retries = test.results ? test.results.length - 1 : 0;
      const lastResult = test.results?.[test.results.length - 1];

      let status: RowStatus = "passed";
      if (test.status === "skipped") status = "skipped";
      else if (test.status === "unexpected") status = "failed";
      else if (test.status === "flaky") status = "flaky";

      rows.push({
        file: (file || "unknown").replace(/.*\//, ""),
        name: spec.title,
        status,
        duration: totalDuration,
        retries,
        error: status === "failed" ? lastResult?.error?.message?.substring(0, 150) : undefined,
      });
    }
  }
  for (const child of suite.suites || []) {
    rows.push(...collectTests(child, file));
  }
  return rows;
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  const min = Math.floor(ms / 60000);
  const sec = Math.round((ms % 60000) / 1000);
  return `${min}m ${sec}s`;
}

interface Summary {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  flaky: number; // passed on retry
  retried: number; // tests that ran more than once
  passRate: number;
  durationMs: number;
  duration: string;
  environment: string;
  runDate: string;
}

function computeSummary(report: PlaywrightReport, rows: TestRow[]): Summary {
  const { stats } = report;
  const passed = stats.expected;
  const failed = stats.unexpected;
  const skipped = stats.skipped;
  const flaky = stats.flaky; // failed first, passed on retry
  const total = passed + failed + flaky + skipped;
  const executed = passed + failed + flaky; // excludes skipped
  // Ultimately-passing (incl. flaky which eventually passed) over executed tests.
  const passRate = executed > 0 ? Math.round(((passed + flaky) / executed) * 100) : 0;
  const retried = rows.filter((r) => r.retries > 0).length;

  return {
    total,
    passed,
    failed,
    skipped,
    flaky,
    retried,
    passRate,
    durationMs: stats.duration,
    duration: formatDuration(stats.duration),
    environment: process.env.ENV || "staging",
    runDate: new Date(stats.startTime).toLocaleString("en-US", {
      dateStyle: "medium",
      timeStyle: "short",
    }),
  };
}

function generateHTML(s: Summary, rows: TestRow[]): string {
  const byFile = new Map<string, TestRow[]>();
  for (const row of rows) {
    const key = row.file || "unknown";
    if (!byFile.has(key)) byFile.set(key, []);
    byFile.get(key)!.push(row);
  }

  const icon = (st: string) =>
    st === "passed" ? "✅" : st === "failed" ? "❌" : st === "skipped" ? "⏭️" : st === "flaky" ? "⚠️" : "❓";
  // Escape for an HTML text node / a double-quoted attribute.
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const escAttr = (t: string) => esc(t).replace(/"/g, "&quot;");
  // Ties a file's header row to its test / error rows, so a header hides when none of its tests show.
  const fileId = (f: string) => f.replace(/[^a-z0-9]+/gi, "-");

  let testRows = "";
  let fileIndex = 0;
  for (const [file, fileRows] of byFile) {
    const p = fileRows.filter((r) => r.status === "passed").length;
    const f = fileRows.filter((r) => r.status === "failed").length;
    const sk = fileRows.filter((r) => r.status === "skipped").length;
    const fl = fileRows.filter((r) => r.status === "flaky").length;
    const dur = fileRows.reduce((acc, r) => acc + r.duration, 0);
    const fid = `${fileId(file)}-${fileIndex++}`;
    testRows += `
      <tr class="file-header" data-file="${fid}"><td colspan="5"><strong>📄 ${esc(file)}</strong>
        <span class="file-stats">${p}P / ${f}F / ${sk}S / ${fl}⚠ — ${formatDuration(dur)}</span></td></tr>`;
    for (const row of fileRows) {
      // Lowercased haystack for the search box (test name + status).
      const search = escAttr(`${row.name} ${row.status}`.toLowerCase());
      const retried = row.retries > 0 ? "1" : "0";
      testRows += `
      <tr class="${row.status}" data-file="${fid}" data-row="test" data-status="${row.status}" data-retried="${retried}" data-search="${search}">
        <td>${icon(row.status)}</td>
        <td>${esc(row.name)}</td>
        <td><span class="status-cell ${row.status}">${row.status.toUpperCase()}</span></td>
        <td>${formatDuration(row.duration)}</td>
        <td>${row.retries > 0 ? `🔄 ${row.retries}` : "—"}</td>
      </tr>`;
      if (row.error) {
        testRows += `
      <tr class="error-row" data-file="${fid}" data-row="error" data-status="${row.status}" data-retried="${retried}" data-search="${search}"><td></td><td colspan="4" class="error-msg">${esc(row.error)}</td></tr>`;
      }
    }
  }

  const rateColor = s.passRate >= 90 ? "#0d9e0d" : s.passRate >= 70 ? "#f9a825" : "#d93025";
  // Brand shared with the Slack notifier (REPORT_TITLE); default matches the
  // "TMS Operator — Test Dashboard" sample.
  const brand = process.env.REPORT_TITLE || "TMS Operator";

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${brand} — Test Dashboard</title>
<style>
  *{margin:0;padding:0;box-sizing:border-box}
  body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f5f7fa;color:#333}
  .header{background:linear-gradient(135deg,#1a73e8,#0d47a1);color:#fff;padding:30px 40px}
  .header h1{font-size:24px;margin-bottom:5px}
  .header .subtitle{opacity:.85;font-size:14px}
  .summary{display:flex;gap:20px;padding:25px 40px;flex-wrap:wrap}
  .card{background:#fff;border-radius:12px;padding:20px 25px;min-width:140px;box-shadow:0 2px 8px rgba(0,0,0,.08);text-align:center}
  .card .number{font-size:36px;font-weight:700}
  .card .label{font-size:12px;text-transform:uppercase;color:#666;margin-top:4px}
  .card.total .number{color:#1a73e8}.card.passed .number{color:#0d9e0d}.card.failed .number{color:#d93025}
  .card.skipped .number{color:#f9a825}.card.flaky .number{color:#e65100}.card.retried .number{color:#ff6d00}
  .card.duration .number{color:#5f6368;font-size:24px}.card.rate .number{color:${rateColor}}
  .progress-bar{height:6px;background:#e0e0e0;border-radius:3px;margin:20px 40px;overflow:hidden}
  .progress-bar .fill{height:100%;background:${rateColor};border-radius:3px}
  .card.clickable{cursor:pointer;border:2px solid transparent;transition:border-color .15s,box-shadow .15s}
  .card.clickable:hover{box-shadow:0 4px 14px rgba(0,0,0,.14)}
  .card.clickable.active{border-color:#1a73e8;box-shadow:0 4px 14px rgba(26,115,232,.25)}
  .controls{display:flex;gap:12px;align-items:center;flex-wrap:wrap;padding:0 40px 4px}
  .controls input[type="search"]{flex:1 1 240px;min-width:200px;padding:10px 14px;font-size:14px;border:1px solid #d0d5dd;border-radius:8px;outline:none}
  .controls input[type="search"]:focus{border-color:#1a73e8;box-shadow:0 0 0 3px rgba(26,115,232,.15)}
  .chips{display:flex;gap:8px;flex-wrap:wrap}
  .chip{cursor:pointer;user-select:none;padding:8px 14px;font-size:13px;font-weight:600;border-radius:20px;border:1px solid #d0d5dd;background:#fff;color:#555;transition:all .15s}
  .chip:hover{border-color:#1a73e8;color:#1a73e8}
  .chip.active{background:#1a73e8;border-color:#1a73e8;color:#fff}
  .chip .cnt{opacity:.75;font-weight:500;margin-left:4px}
  .visible-count{padding:6px 40px 0;font-size:12px;color:#888}
  tr.no-match-row td{text-align:center;color:#999;padding:24px;font-style:italic}
  table{width:calc(100% - 80px);margin:10px 40px 40px;border-collapse:collapse;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,.08)}
  th{background:#f8f9fa;padding:12px 16px;text-align:left;font-size:12px;text-transform:uppercase;color:#666;border-bottom:2px solid #e0e0e0}
  td{padding:10px 16px;border-bottom:1px solid #f0f0f0;font-size:13px}
  tr.file-header{background:#f0f4ff}.file-stats{float:right;font-size:12px;color:#666;font-weight:400}
  .status-cell{font-weight:600;font-size:11px;border-radius:4px;padding:3px 8px;display:inline-block}
  .status-cell.passed{background:#e6f4ea;color:#137333}.status-cell.failed{background:#fce8e6;color:#c5221f}
  .status-cell.skipped{background:#fef7e0;color:#b06000}.status-cell.flaky{background:#fff3e0;color:#e65100}
  .error-row td{padding:4px 16px 10px}.error-msg{font-family:monospace;font-size:11px;color:#c5221f;background:#fce8e6;padding:6px 10px;border-radius:4px;word-break:break-all}
  .footer{text-align:center;padding:20px;color:#999;font-size:12px}
</style></head>
<body>
  <div class="header">
    <h1>🚐 ${brand} — Test Dashboard</h1>
    <div class="subtitle">Run: ${s.runDate} | Environment: ${s.environment} | Duration: ${s.duration}</div>
  </div>
  <div class="summary">
    <div class="card total clickable active" data-filter="all"><div class="number">${s.total}</div><div class="label">Total Tests</div></div>
    <div class="card passed clickable" data-filter="passed"><div class="number">${s.passed}</div><div class="label">Passed</div></div>
    <div class="card failed clickable" data-filter="failed"><div class="number">${s.failed}</div><div class="label">Failed</div></div>
    <div class="card skipped clickable" data-filter="skipped"><div class="number">${s.skipped}</div><div class="label">Skipped</div></div>
    <div class="card flaky clickable" data-filter="flaky"><div class="number">${s.flaky}</div><div class="label">Passed on Retry</div></div>
    <div class="card retried clickable" data-filter="retried"><div class="number">${s.retried}</div><div class="label">Retried</div></div>
    <div class="card rate"><div class="number">${s.passRate}%</div><div class="label">Pass Rate</div></div>
    <div class="card duration"><div class="number">${s.duration}</div><div class="label">Duration</div></div>
  </div>
  <div class="progress-bar"><div class="fill" style="width:${s.passRate}%"></div></div>
  <div class="controls">
    <input type="search" id="searchBox" placeholder="🔍 Search test name…" aria-label="Search test name">
    <div class="chips" id="filterChips">
      <span class="chip active" data-filter="all">All<span class="cnt">${s.total}</span></span>
      <span class="chip" data-filter="passed">✅ Passed<span class="cnt">${s.passed}</span></span>
      <span class="chip" data-filter="failed">❌ Failed<span class="cnt">${s.failed}</span></span>
      <span class="chip" data-filter="skipped">⏭️ Skipped<span class="cnt">${s.skipped}</span></span>
      <span class="chip" data-filter="flaky">⚠️ Flaky<span class="cnt">${s.flaky}</span></span>
      <span class="chip" data-filter="retried">🔄 Retried<span class="cnt">${s.retried}</span></span>
    </div>
  </div>
  <div class="visible-count" id="visibleCount"></div>
  <table>
    <thead><tr><th width="30"></th><th>Test Name</th><th width="90">Status</th><th width="80">Duration</th><th width="60">Retry</th></tr></thead>
    <tbody>${testRows}
      <tr class="no-match-row" id="noMatchRow" style="display:none"><td colspan="5">No tests match the current filter.</td></tr>
    </tbody>
  </table>
  <div class="footer">Generated by TMS E2E Test Framework</div>
  <script>
    (function () {
      var searchBox = document.getElementById("searchBox");
      var noMatchRow = document.getElementById("noMatchRow");
      var visibleCount = document.getElementById("visibleCount");
      var all = function (sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); };
      var testRows = all('tr[data-row="test"]');
      var errorRows = all('tr[data-row="error"]');
      var fileHeaders = all("tr.file-header");
      var toggles = all("#filterChips .chip, .card.clickable");
      var activeFilter = "all";
      var query = "";

      // "retried" keys off data-retried; "all" matches everything; the rest match data-status.
      function statusMatch(row) {
        if (activeFilter === "all") return true;
        if (activeFilter === "retried") return row.getAttribute("data-retried") === "1";
        return row.getAttribute("data-status") === activeFilter;
      }
      function searchMatch(row) {
        return !query || row.getAttribute("data-search").indexOf(query) !== -1;
      }
      function apply() {
        var visible = 0;
        var filesWithVisible = {};
        testRows.forEach(function (row) {
          var show = statusMatch(row) && searchMatch(row);
          row.style.display = show ? "" : "none";
          if (show) { visible++; filesWithVisible[row.getAttribute("data-file")] = true; }
        });
        errorRows.forEach(function (row) { row.style.display = statusMatch(row) && searchMatch(row) ? "" : "none"; });
        fileHeaders.forEach(function (h) { h.style.display = filesWithVisible[h.getAttribute("data-file")] ? "" : "none"; });
        noMatchRow.style.display = visible === 0 ? "" : "none";
        visibleCount.textContent = "Showing " + visible + " of " + testRows.length + " tests";
      }
      function setFilter(f) {
        activeFilter = f;
        toggles.forEach(function (t) { t.classList.toggle("active", t.getAttribute("data-filter") === f); });
        apply();
      }
      toggles.forEach(function (t) { t.addEventListener("click", function () { setFilter(t.getAttribute("data-filter")); }); });
      searchBox.addEventListener("input", function () { query = searchBox.value.trim().toLowerCase(); apply(); });
      apply();
    })();
  </script>
</body></html>`;
}

function markdownSummary(s: Summary): string {
  return `## 🚐 TMS E2E Test Report — ${s.environment}

| Metric | Value |
|---|---|
| Total | ${s.total} |
| ✅ Passed | ${s.passed} |
| ❌ Failed | ${s.failed} |
| ⏭️ Skipped | ${s.skipped} |
| ⚠️ Passed on retry | ${s.flaky} |
| 🔄 Retried | ${s.retried} |
| 📊 Pass rate | ${s.passRate}% |
| ⏱️ Duration | ${s.duration} |

_Run: ${s.runDate}_
`;
}

// ---- Main ----
const reportPath = path.resolve(__dirname, "..", "test-results.json");
if (!fs.existsSync(reportPath)) {
  console.error("❌ test-results.json not found. Run the tests first.");
  process.exit(1);
}

const report: PlaywrightReport = JSON.parse(fs.readFileSync(reportPath, "utf-8"));
const rows = report.suites.flatMap((s) => collectTests(s));
const summary = computeSummary(report, rows);

const root = path.resolve(__dirname, "..");
fs.writeFileSync(path.join(root, "dashboard-report.html"), generateHTML(summary, rows));
fs.writeFileSync(path.join(root, "report-summary.json"), JSON.stringify(summary, null, 2));

if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdownSummary(summary));
}

console.log(
  `✅ Report generated → dashboard-report.html, report-summary.json\n` +
    `   Total: ${summary.total} | Passed: ${summary.passed} | Failed: ${summary.failed} | ` +
    `Skipped: ${summary.skipped} | Passed on retry: ${summary.flaky} | Retried: ${summary.retried} | ` +
    `Pass rate: ${summary.passRate}% | Duration: ${summary.duration}`
);
