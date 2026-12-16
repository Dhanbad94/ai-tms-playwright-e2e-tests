import { test, expect, type AppWrites } from "./fixtures/asap-fixtures";
import { getBaseUrl } from "./fixtures/asap-test-data";
import {
  DRV,
  emptyDay,
  everyoneAssigned,
  fullDay,
  holdListRefresh,
  orgTime,
  orgWeekday,
  readBoardData,
  showBoardData,
  twoStops,
  windowStart,
  type BoardData,
} from "./fixtures/asap-board-data";
import { AsapBoardPage, LIST_READ_POSTS, type AsapDashboardPage, type AsapListViewPage } from "../../pages/ASAPOperationMode";
import type { Page } from "@playwright/test";

/**
 * Phase 14: the List view's Timeline and By stop boards (ondemand-listview-board.js).
 *
 * Most tests show a made-up day (fixtures/asap-board-data.ts) in their own
 * page: the boards are drawn in the browser from #olBoardData, and the shared
 * org rarely has assigned or in-progress rides. The day has open requests, a
 * driver on a trip, one waiting to start, one with no shuttle, one done, one
 * very late, a canceled ride and a driver with no rides. The List's page
 * re-reads are held in every test (from before the List opens), so a made-up
 * day stays and the real data does not change under a test. ASAP-BOARD-009
 * and 010 use the org's real data.
 *
 * Read-only: the boards send nothing (checked after every test). Clicks that
 * would open the driver panel for a made-up request are not made.
 *
 * Not in this phase: the date chooser (ASAP has none since 2026-12-15, ASAP-LIST-007)
 * and Export on every tab (ASAP-LIST-001 / 010, Phase 9).
 */
const baseUrl = getBaseUrl();
const env = (process.env.ENV || "staging").toLowerCase();
const LIST_BACKGROUND = /\/update-mapfilter$|\/web\/Ajax\/dispatchLogsContent$/;
const nowS = () => Math.floor(Date.now() / 1000);

function unexpectedWrites(appWrites: AppWrites): string[] {
  return appWrites.list().filter((w) => !LIST_READ_POSTS.test(w) && !LIST_BACKGROUND.test(w));
}

async function openList(page: Page, dash: AsapDashboardPage, list: AsapListViewPage): Promise<void> {
  await dash.goto(baseUrl);
  test.skip(
    env !== "staging" && !(await dash.hasAsapUi()),
    `The new ASAP dashboard UI (OD_ASAP_NEW_UI) is not deployed on ${env} yet`
  );
  await dash.expectLoaded();
  // Before the List opens: opening it re-reads the page, and a late answer would replace a made-up day
  await holdListRefresh(page);
  await dash.switchToListView();
  if (!/None/.test(await list.groupButton.innerText())) await list.groupBy("none");
}

/** Open a board on a made-up day; returns the day and the time it was built for. */
async function showDay(
  page: Page,
  list: AsapListViewPage,
  board: "time" | "stops",
  build: (D: BoardData, now: number) => BoardData
): Promise<{ D: BoardData; day: BoardData; now: number }> {
  const D = await readBoardData(page);
  const now = nowS();
  const day = build(D, now);
  await list.selectBoard(board);
  await showBoardData(page, day);
  return { D, day, now };
}

test.describe("ASAP List boards: Timeline and By stop (read-only) @asap-mode @manager", () => {
  test.beforeEach(async ({ asapDashboardPage: dash, asapListPage: list, page }) => {
    test.slow();
    await openList(page, dash, list);
    await new AsapBoardPage(page).clearSaved();
  });

  test.afterEach(async ({ page }) => {
    // The board, stop mode and stop filter are kept in this browser; leave it as the other specs expect
    await new AsapBoardPage(page).clearSaved().catch(() => undefined);
  });

  // ---------------------------------------------------------------- positive

  test("ASAP-BOARD-001: Timeline summary: rides not assigned (overdue, Assign the earliest), not started, rides, drivers working, the last 24 hours @regression @manager @prod", async ({ page, asapListPage: list, appWrites }) => {
    const b = new AsapBoardPage(page);
    appWrites.reset();
    const { day, now } = await showDay(page, list, "time", fullDay);
    const ann = day.rides.find((r) => r.name === "QA Board Ann")!;
    const cards = await b.cardTexts();
    expect(cards[0]).toBe(`2 rides not assigned · 2 overdue Assign QA Board Ann · ${orgTime(ann.t, day.off)}`);
    expect(cards).toContain("1 not started");
    expect(cards, "the canceled ride is not counted").toContain("7 rides");
    expect(cards, "drivers with a ride, of all drivers").toContain("5 / 6 drivers working");
    expect(cards.some((c) => /^\d+ peak riders at \d{1,2} (AM|PM)$/.test(c))).toBe(true);
    await expect(b.bar.locator(".olb-legend .olb-lg")).toHaveText(["Completed", "In progress", "Assigned", "Not assigned"]);
    const base = windowStart(now, day);
    await expect(b.dayLabel).toHaveText(`Last 24 hours · since ${orgWeekday(base, day.off)} ${orgTime(base, day.off)}`);
    await expect(b.dayLabel).toHaveAttribute("title", "Open requests stay active for 24 hours");
    await expect(b.nowLine).toHaveCount(1);
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-BOARD-002: Timeline lanes: open requests on 'Not assigned', one lane per driver with work, each with its shuttle and state @regression @manager @prod", async ({ page, asapListPage: list, appWrites }) => {
    const b = new AsapBoardPage(page);
    appWrites.reset();
    const { day } = await showDay(page, list, "time", fullDay);
    const { aName, bName } = twoStops(day);
    // Ann and Ben overlap in time: one block of 2, with Ann's lateness
    await expect(b.unassigned.locator(".olb-ln")).toHaveText(/Not assigned\s*2 rides/);
    await expect(b.unassigned.locator(".olb-blk")).toHaveCount(1);
    await expect(b.unassigned.locator(".olb-blk")).toHaveText(/2 rides\s*Running late · 1[01] min/);
    await expect(b.unassigned.locator(".olb-blk")).toHaveClass(/olb-k-open/);
    await expect(b.unassigned.locator(".olb-blk")).toHaveClass(/olb-overdue/);
    const lanes = await b.driverLanes();
    // First the driver whose work started first (Delta, 2 h ago), then by name
    expect(lanes.map((l) => l.name)).toEqual(["QA Board Delta", "QA Board Alpha", "QA Board Bravo", "QA Board Charlie", "QA Board Foxtrot"]);
    const by = Object.fromEntries(lanes.map((l) => [l.name, l]));
    expect(by["QA Board Alpha"]).toMatchObject({ shuttle: "QA Shuttle 1 · 4 seats", state: "On trip", rides: "1 ride", blocks: 1 });
    expect(by["QA Board Bravo"].state).toMatch(/^Next \d{1,2}:\d{2}$/);
    expect(by["QA Board Charlie"]).toMatchObject({ shuttle: "No shuttle", state: "Needs shuttle" });
    expect(by["QA Board Delta"]).toMatchObject({ state: "Done" });
    expect(by["QA Board Foxtrot"]).toMatchObject({ state: "Trip not started" });
    // Cards: seats used of the shuttle's seats, the route, the state's colour
    const alpha = b.driverLane("QA Board Alpha").locator(".olb-blk");
    await expect(alpha).toHaveText(new RegExp(`4/4\\s*${aName} → ${bName}`));
    await expect(alpha).toHaveClass(/olb-k-live/);
    await expect(b.driverLane("QA Board Delta").locator(".olb-blk")).toHaveClass(/olb-k-done/);
    await expect(b.driverLane("QA Board Bravo").locator(".olb-blk")).toHaveClass(/olb-k-confirmed/);
    // Late and not picked up: how late instead of the route
    await expect(b.driverLane("QA Board Foxtrot").locator(".olb-blk")).toHaveText(/Very late · 4[56] min/);
    await expect(b.driverLane("QA Board Foxtrot").locator(".olb-blk")).toHaveClass(/olb-late/);
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-BOARD-003: 'Needs attention' lists very late riders not picked up, with their driver @regression @manager @prod", async ({ page, asapListPage: list, appWrites }) => {
    const b = new AsapBoardPage(page);
    appWrites.reset();
    await showDay(page, list, "time", fullDay);
    await expect(b.attention.locator(".olb-ln")).toHaveText(/Needs attention\s*1 very late ride/);
    // Ann is only running late (10 min): not listed
    await expect(b.attention.locator("button.od-late-badge")).toHaveCount(1);
    await expect(b.attention.locator("button.od-late-badge")).toHaveText(/^QA Board Fay · Very late · 4[56] min · QA Board Foxtrot$/);
    await expect(b.attention.locator("button.od-late-badge")).toHaveClass(/od-late-very/);
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-BOARD-004: A card opens its rides; Driver's run lists the stops in order; ×, Escape and a second click close it @regression @manager @prod", async ({ page, asapListPage: list, appWrites }) => {
    const b = new AsapBoardPage(page);
    appWrites.reset();
    const { day } = await showDay(page, list, "time", fullDay);
    const { aName, bName } = twoStops(day);
    const t = (name: string) => orgTime(day.rides.find((r) => r.name === name)!.t, day.off);
    // Not assigned: no driver, every rider with Assign and Show in list
    await test.step("open block", async () => b.unassigned.locator(".olb-blk").click());
    const open = await b.popText();
    expect(open).toMatch(/end estimated No driver yet/);
    expect(open).toContain(`${t("QA Board Ann")} QA Board Ann · 2 · ${aName} → ${bName} Assign now Assign Show in list`);
    expect(open).toContain(`${t("QA Board Ben")} QA Board Ben · 1 · ${bName} → ${aName} Assign now Assign Show in list`);
    await b.unassigned.locator(".olb-blk").click();
    await expect(b.pop, "a second click closes it").toBeHidden();
    // A driver's card: driver, shuttle, seats used, then their run
    await test.step("driver block", async () => b.driverLane("QA Board Alpha").locator(".olb-blk").click());
    const ride = await b.popText();
    expect(ride).toContain("QA Board Alpha · QA Shuttle 1");
    expect(ride).toContain("4 of 4 seats used · full");
    await test.step("driver's run", async () => b.pop.getByRole("button", { name: "Driver's run" }).click());
    const run = await b.popText();
    expect(run).toMatch(new RegExp(`^QA Board Alpha QA Shuttle 1 · 4 seats · 1 rides? · 2 stops · up to 4 on board`));
    expect(run).toMatch(new RegExp(`${aName} QA Board Cara 4 gets on UPCOMING STOPS .*${bName}Next QA Board Cara 4 gets off`, "i"));
    await b.popClose.click();
    await expect(b.pop).toBeHidden();
    // The lane's name opens the same run; Escape closes it
    await test.step("lane name", async () => b.driverLane("QA Board Bravo").locator(".olb-lname").click());
    expect(await b.popText()).toMatch(/^QA Board Bravo QA Shuttle 2 · 10 seats/);
    await page.keyboard.press("Escape");
    await expect(b.pop).toBeHidden();
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-BOARD-005: Drivers with no rides are folded under one line and can be shown and hidden @regression @manager @prod", async ({ page, asapListPage: list, appWrites }) => {
    const b = new AsapBoardPage(page);
    appWrites.reset();
    await showDay(page, list, "time", fullDay);
    await expect(b.fold).toHaveText(/^▸ 1 driver with no rides\s*QA Board Echo$/);
    await expect(b.fold).toHaveAttribute("aria-expanded", "false");
    await expect(b.driverLane("QA Board Echo")).toHaveCount(0);
    await b.fold.click();
    await expect(b.fold).toHaveText("▾ Hide 1 driver with no rides");
    await expect(b.fold).toHaveAttribute("aria-expanded", "true");
    await expect(b.driverLane("QA Board Echo")).toHaveClass(/olb-idle/);
    await expect(b.driverLane("QA Board Echo").locator(".olb-blk")).toHaveCount(0);
    await b.fold.click();
    await expect(b.driverLane("QA Board Echo")).toHaveCount(0);
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-BOARD-006: By stop: who has no shuttle yet, and the stops that need action, longest wait first @regression @manager @prod", async ({ page, asapListPage: list, appWrites }) => {
    const b = new AsapBoardPage(page);
    appWrites.reset();
    const { day } = await showDay(page, list, "stops", fullDay);
    const { aName, bName } = twoStops(day);
    const ann = day.rides.find((r) => r.name === "QA Board Ann")!;
    const cards = await b.cardTexts();
    expect(cards[0]).toMatch(new RegExp(`^3 people have no shuttle yet at 2 stops · longest wait 1[01] min Start with QA Board Ann · ${orgTime(ann.t, day.off)}$`));
    await expect(b.stopFilter("need")).toHaveClass(/active/);
    await expect(b.stopFilter("need")).toHaveAttribute("aria-pressed", "true");
    await expect(b.modeButton("grid")).toHaveText("Show as timeline");
    await expect(b.wrap.locator(".olb-shead [role=columnheader]")).toHaveText([
      "Stop",
      "Riders waiting here · click a rider to assign a driver",
      "Riders with a driver · picked up here",
      "Riders to drop off here · no shuttle yet",
    ]);
    const rows = await b.stopRowData();
    expect(rows.map((r) => r.stop), "only stops with someone waiting, the longest wait first").toEqual([aName, bName]);
    expect(rows[0]).toMatchObject({ summary: "2 people waiting", waiting: ["QA Board Ann"], dropOff: ["QA Board Ben"] });
    expect(rows[0].withDriver.sort()).toEqual(["QA Board Cara", "QA Board Eve", "QA Board Fay"]);
    expect(rows[1]).toMatchObject({ summary: "1 person waiting", waiting: ["QA Board Ben"], dropOff: ["QA Board Ann"] });
    expect(rows[1].withDriver.sort()).toEqual(["QA Board Dan", "QA Board Gus"]);
    await expect(b.stopRow(aName)).toHaveClass(/olb-srow-bad/);
    // A waiting chip: riders, how long, where to; a driver's chip: on board / due now / done
    await expect(b.stopRow(aName).locator(".olb-sc2 .olb-wc")).toHaveText(new RegExp(`QA Board Ann\\s*2\\s*waiting 1[01] min\\s*to ${bName}`));
    await expect(b.stopRow(aName).locator(".olb-sc3 .olb-wc", { hasText: "QA Board Cara" })).toHaveText(/on board\s*QA Board Alpha · to /);
    await expect(b.stopRow(bName).locator(".olb-sc3 .olb-wc", { hasText: "QA Board Gus" })).toHaveClass(/olb-wc-done/);
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-BOARD-007: By stop: All stops, 'Show as timeline' with its filters, and both choices kept in the browser @regression @manager @prod", async ({ page, asapDashboardPage: dash, asapListPage: list, appWrites }) => {
    const b = new AsapBoardPage(page);
    appWrites.reset();
    const { day } = await showDay(page, list, "stops", fullDay);
    await b.stopFilter("all").click();
    await expect(b.stopFilter("all")).toHaveClass(/active/);
    await expect(b.stopRows, "every listed stop, with nothing booked too").toHaveCount(day.listed.filter((id) => day.stops[id]).length);
    // The grid: what has no shuttle, the day's size, what leaves full
    await b.modeButton("grid").click();
    await expect(b.modeButton("cards")).toHaveText("Show as stop cards");
    const cards = await b.cardTexts();
    expect(cards[0]).toMatch(/^3 people with no shuttle yet · 3 late Assign QA Board Ann · /);
    expect(cards, "every rider not canceled").toContain("13 riders in the last 24 h");
    expect(cards).toContain("1 leaves full");
    await expect(b.bar.locator(".olb-key .olb-lg")).toHaveText(["Seats free", "Nearly full", "Full", "No shuttle yet", "Late", "Gone"]);
    await expect(b.gridRows).toHaveCount(2);
    await expect(b.gridRows.first().locator(".olb-bl")).toContainText("2 no shuttle");
    const all = await b.visitKinds();
    expect(all).toEqual(expect.arrayContaining(["late", "past", "ok"]));
    await b.gridFilter("nv").click();
    const nv = await b.visitKinds();
    expect(nv.length).toBeGreaterThan(0);
    expect(nv.every((k) => k === "nv" || k === "late"), `Needs a shuttle shows ${nv}`).toBe(true);
    await b.gridFilter("full").click();
    const full = await b.visitKinds();
    expect(full.length, "Alpha leaves with 4 of 4").toBeGreaterThan(0);
    expect(full.every((k) => ["full", "high", "past"].includes(k)), `Full / nearly full shows ${full}`).toBe(true);
    expect(await page.evaluate(() => [localStorage.getItem("olbStopMode"), localStorage.getItem("olbStopFilter")])).toEqual(["grid", "all"]);
    // Kept after a reload (real data from here on)
    await page.reload();
    await dash.expectLoaded();
    await expect(list.boardButton("stops")).toHaveClass(/\bactive\b/);
    await expect(b.modeButton("cards")).toBeVisible();
    await b.modeButton("cards").click();
    await expect(b.stopFilter("all")).toHaveClass(/active/);
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-BOARD-008: The List search dims everything else on both boards @regression @manager @prod", async ({ page, asapListPage: list, appWrites }) => {
    const b = new AsapBoardPage(page);
    appWrites.reset();
    const { day } = await showDay(page, list, "time", fullDay);
    await list.searchFor("QA Board Cara");
    await expect(b.driverLane("QA Board Alpha").locator(".olb-blk")).not.toHaveClass(/olb-dim/);
    await expect(b.wrap.locator(".olb-blk:not(.olb-dim)")).toHaveCount(1);
    await expect(b.unassigned.locator(".olb-blk")).toHaveClass(/olb-dim/);
    // Switching board starts with an empty search (by design, ondemand-listview.js)
    await list.selectBoard("stops");
    await expect(list.search).toHaveValue("");
    await showBoardData(page, day);
    await expect(b.wrap.locator(".olb-wc.olb-dim")).toHaveCount(0);
    await list.searchFor("QA Board Cara");
    // Cara's stops stay (she is on both rows); only her chips are bright
    await expect(b.wrap.locator(".olb-wc:not(.olb-dim)")).toHaveText([/QA Board Cara/]);
    await list.searchFor("");
    await expect(b.wrap.locator(".olb-wc.olb-dim")).toHaveCount(0);
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-BOARD-009: Real data: 'Not assigned' and By stop count the same requests as the New Requests tab @regression @manager @prod", async ({ page, asapListPage: list, appWrites }) => {
    const b = new AsapBoardPage(page);
    appWrites.reset();
    const D = await readBoardData(page);
    const open = D.rides.filter((r) => r.tab === "new");
    const people = open.reduce((a, r) => a + (r.n || 0), 0);
    await list.selectTab("new");
    await expect(list.rows("new")).toHaveCount(open.length);
    await list.selectBoard("time");
    await expect(b.unassigned.locator(".olb-ln")).toHaveText(new RegExp(`Not assigned\\s*${open.length} rides?`));
    await list.selectBoard("stops");
    const first = await b.cardTexts();
    if (open.length) expect(first[0]).toMatch(new RegExp(`^${people} (person has|people have) no shuttle yet at \\d+ stops? · `));
    else expect(first[0]).toMatch(/^(Every request has a driver|No open requests)/);
    const waiting = (await b.stopRowData()).flatMap((r) => r.waiting);
    expect(waiting.length, "one chip per open request").toBe(open.length);
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-BOARD-010: Real data: the boards hold the same requests as the List's tabs @regression @manager @prod", async ({ page, asapListPage: list, appWrites }) => {
    appWrites.reset();
    const D = await readBoardData(page);
    for (const tab of ["new", "progress", "completed"] as const) {
      await test.step(tab, async () => {
        await list.selectTab(tab);
        await expect(list.rows(tab), `${tab}: board data and table agree`).toHaveCount(D.rides.filter((r) => r.tab === tab).length);
      });
    }
    // Drivers on the Timeline are the org's drivers
    await list.selectBoard("time");
    const b = new AsapBoardPage(page);
    const lanes = await b.driverLanes();
    const folded = Number((await b.fold.count()) ? /(\d+) drivers? with no rides/.exec(await b.fold.innerText())?.[1] : 0);
    expect(lanes.length + folded).toBe(D.drivers.length);
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  // ---------------------------------------------------------------- negative

  test("ASAP-BOARD-020: Nobody waiting: no 'not assigned' card, an empty lane, 'Every request has a driver' and 'Everyone has a shuttle' @regression @negative @manager @prod", async ({ page, asapListPage: list, appWrites }) => {
    const b = new AsapBoardPage(page);
    appWrites.reset();
    const { day } = await showDay(page, list, "time", everyoneAssigned);
    const cards = await b.cardTexts();
    expect(cards.some((c) => /not assigned/.test(c))).toBe(false);
    expect(cards).toContain("5 rides");
    await expect(b.unassigned.locator(".olb-ln")).toHaveText(/Not assigned\s*0 rides/);
    await expect(b.unassigned.locator(".olb-blk")).toHaveCount(0);
    await list.selectBoard("stops");
    await showBoardData(page, day);
    // On the way: Cara 4 + Dan 1 + Eve 1 + Fay 2 (Gus is done)
    expect((await b.cardTexts())[0]).toBe("Every request has a driver 8 people on the way · nothing to assign");
    await expect(b.stopNote).toHaveText("No stop needs you right now · all stops are shown");
    await expect(b.stopRows).toHaveCount(day.listed.filter((id) => day.stops[id]).length);
    await b.modeButton("grid").click();
    await b.gridFilter("nv").click();
    await expect(b.stopNote).toHaveText("Everyone has a shuttle.");
    await expect(b.visitCards).toHaveCount(0);
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-BOARD-021: No rides at all: zero counts, every driver folded, 'No open requests' and 'No rides on this day.' @regression @negative @manager @prod", async ({ page, asapListPage: list, appWrites }) => {
    const b = new AsapBoardPage(page);
    appWrites.reset();
    const { day } = await showDay(page, list, "time", (D) => emptyDay(D));
    const cards = await b.cardTexts();
    expect(cards).toEqual(["0 rides", `0 / ${Object.keys(DRV).length} drivers working`]);
    await expect(b.unassigned.locator(".olb-ln")).toHaveText(/Not assigned\s*0 rides/);
    expect(await b.driverLanes()).toEqual([]);
    await expect(b.fold).toHaveText(/^▸ 6 drivers with no rides\s*QA Board Alpha, QA Board Bravo, QA Board Charlie …$/);
    await expect(b.attention).toHaveCount(0);
    await list.selectBoard("stops");
    await showBoardData(page, day);
    expect((await b.cardTexts())[0]).toBe("No open requests Nothing to assign right now");
    await b.modeButton("grid").click();
    await expect(b.stopNote).toHaveText("No rides on this day.");
    expect((await b.cardTexts()).some((c) => c === "0 riders in the last 24 h")).toBe(true);
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-BOARD-022: A canceled ride is on no board, and a search for it finds nothing @regression @negative @manager @prod", async ({ page, asapListPage: list, appWrites }) => {
    const b = new AsapBoardPage(page);
    appWrites.reset();
    const { day } = await showDay(page, list, "time", fullDay);
    for (const blk of await b.wrap.locator(".olb-blk").all()) expect(await blk.getAttribute("title")).not.toContain("QA Board Hal");
    await list.selectBoard("stops");
    await showBoardData(page, day);
    await b.stopFilter("all").click();
    await expect(b.wrap.locator(".olb-wc", { hasText: "QA Board Hal" })).toHaveCount(0);
    await list.searchFor("QA Board Hal");
    await expect(b.stopNote).toHaveText("No stop matches the search.");
    await expect(b.stopRows).toHaveCount(0);
    await list.searchFor("");
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  // ---------------------------------------------------------------- edge

  test("ASAP-BOARD-040: The 24 h window: a ride done 23 h ago is shown, one done 25 h ago is not, an open request older than 24 h stays @regression @edge @manager @prod", async ({ page, asapListPage: list, appWrites }) => {
    const b = new AsapBoardPage(page);
    appWrites.reset();
    const build = (D: BoardData, now: number): BoardData => {
      const day = emptyDay(D);
      const { a, b: s2 } = twoStops(D);
      const h = (x: number) => now - x * 3600;
      const base = { ada: false, vin: "", trip: 0, eta: 0, room: "", fl: "", note: "", ph: "", pu: a, dr: s2, n: 1 };
      day.rides = [
        { ...base, id: 9100021, tab: "completed", name: "QA Board Recent", t: h(23.5), picked: h(23.4), ended: h(23), drv: DRV.delta.id, key: "completed", st: "Completed", cls: "ol-st-done", q: "qa board recent" },
        { ...base, id: 9100022, tab: "completed", name: "QA Board Old", t: h(26), picked: h(25.8), ended: h(25.5), drv: DRV.bravo.id, key: "completed", st: "Completed", cls: "ol-st-done", q: "qa board old" },
        { ...base, id: 9100023, tab: "new", name: "QA Board Stale", t: h(25), picked: 0, ended: 0, drv: 0, key: "long_wait", st: "Rider may have left", cls: "ol-st-danger", q: "qa board stale" },
      ];
      return day;
    };
    await showDay(page, list, "time", build);
    const lanes = await b.driverLanes();
    expect(lanes.map((l) => l.name), "only the ride inside the window has a lane").toEqual(["QA Board Delta"]);
    expect(lanes[0].state).toBe("Done");
    await expect(b.unassigned.locator(".olb-ln"), "an open request stays until it is handled").toHaveText(/Not assigned\s*1 ride/);
    await expect(b.unassigned.locator(".olb-blk")).toHaveText(/Rider may have left · 2[45] h late/);
    await expect(b.attention.locator("button.od-late-badge")).toHaveText(/^QA Board Stale · Rider may have left · 2[45] h late · Not assigned$/);
    expect(await b.cardTexts()).toContain("2 rides");
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-BOARD-041: The clock runs the whole last 24 hours; the midnight label names the day @regression @edge @manager @prod", async ({ page, asapListPage: list, appWrites }) => {
    const b = new AsapBoardPage(page);
    appWrites.reset();
    const { day, now } = await showDay(page, list, "time", fullDay);
    const base = windowStart(now, day);
    const labels = await b.hours.allInnerTexts();
    // The window starts on the hour 24 h ago
    expect(labels[0]).toBe(orgTime(base, day.off).replace(":00", ""));
    // The org's midnight inside the window: "<weekday> 12 AM", once
    const midnight = labels.filter((l) => /12 AM$/.test(l));
    const tonight = Math.ceil((base + day.off) / 86400) * 86400 - day.off;
    const midnightNearNow = Math.abs(now - tonight) < 40 * 60;
    if (!midnightNearNow) expect(midnight).toEqual([`${orgWeekday(tonight, day.off)} 12 AM`]);
    // 24 h back plus up to 6 h ahead: at least 24 hour labels (two may sit under "now")
    expect(labels.length).toBeGreaterThanOrEqual(22);
    await expect(b.nowLine.locator("b")).toHaveText(new RegExp(`^${orgTime(now, day.off).replace(/:\d\d/, ":\\d\\d")}$`));
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-BOARD-042: Many riders at one stop: the row folds them behind '+N more' and opens on click @regression @edge @manager @prod", async ({ page, asapListPage: list, appWrites }) => {
    const b = new AsapBoardPage(page);
    appWrites.reset();
    const build = (D: BoardData, now: number): BoardData => {
      const day = emptyDay(D);
      const { a, b: s2 } = twoStops(D);
      day.rides = Array.from({ length: 14 }, (_, i) => ({
        id: 9100100 + i, tab: "new" as const, name: `QA Board Rider ${String(i + 1).padStart(2, "0")}`, n: 1, ada: false, t: now - (20 - i) * 60, pu: a, dr: s2,
        drv: 0, vin: "", trip: 0, eta: 0, picked: 0, ended: 0, room: "", fl: "", note: "", ph: "", key: "assign_now", st: "Assign now", cls: "ol-st-info", q: `qa board rider ${i + 1}`,
      }));
      return day;
    };
    const { day } = await showDay(page, list, "stops", build);
    const { aName } = twoStops(day);
    const row = b.stopRow(aName);
    const more = row.locator(".olb-wmore");
    await expect(row.locator(".olb-sc2 .olb-wc")).toHaveCount(14);
    await expect(row.locator(".olb-sc1 small")).toHaveText("14 people waiting");
    await expect(more).toBeVisible();
    await expect(more).toHaveText(/^\+\d+ more$/);
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await more.click();
    await expect(row).toHaveClass(/olb-srow-open/);
    await expect(row.locator(".olb-wmore")).toHaveText("Show less");
    await row.locator(".olb-wmore").click();
    await expect(row).not.toHaveClass(/olb-srow-open/);
    // The oldest request first
    await expect(row.locator(".olb-sc2 .olb-wc").first()).toContainText("QA Board Rider 01");
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test.fail("ASAP-BOARD-043: A driver's run with one ride says '1 ride' @regression @edge @manager @prod", async ({ page, asapListPage: list, appWrites }) => {
    // Known bug (2026-12-16): runHtml writes Object.keys(ids).length + ' rides' with no singular (roadmap 6228d6f4).
    const b = new AsapBoardPage(page);
    appWrites.reset();
    await showDay(page, list, "time", fullDay);
    await b.driverLane("QA Board Alpha").locator(".olb-lname").click();
    const run = await b.popText();
    await page.keyboard.press("Escape");
    expect(unexpectedWrites(appWrites)).toEqual([]);
    expect(run).toContain("· 1 ride ·");
  });
});
