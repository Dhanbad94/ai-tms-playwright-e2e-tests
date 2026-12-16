import { test, expect } from "./fixtures/asap-fixtures";
import { getBaseUrl } from "./fixtures/asap-test-data";
import { createQueuedRequest } from "./fixtures/asap-requests";
import { TIMEOUTS } from "../../constants";
import type { AsapDashboardPage } from "../../pages/ASAPOperationMode";

/**
 * Phase 10: late and stale ASAP requests (od-late.js, added 2026-12-15).
 *
 * The rule: up to 5 min late = on time, over 5 min = "Running late" (amber),
 * 30 min = "Very late" (red), 2 h = "Rider may have left" (red). A New
 * Request card shows a badge only once it is stale (2 h); the List row says
 * "Rider may have left · Waiting <time>"; Assign Driver on a stale request
 * shows a banner to call the rider first, with "Still waiting · choose driver"
 * (saves a note) and "Rider has gone · reject" (opens Reject with a reason).
 *
 * Data: the org's New Requests hold requests many hours old (the rider suite's
 * leftovers), so stale cases are real. Younger ages are set on a card in this
 * page only (`ageCardInPage`, its data-requested): page.clock can't be used,
 * the Dispatch page hangs after a fastForward (2026-12-16). The List view
 * re-renders from the server every 30s, so List rows are checked on real data.
 *
 * Read-only except the @crud tests, which use their own request (Add to queue,
 * no phone, rejected afterwards) and save a note on it.
 */
const baseUrl = getBaseUrl();
const env = (process.env.ENV || "staging").toLowerCase();
const STALE_MIN = 120;
const STILL_WAITING = "Still waiting · choose driver";
const REJECT_REASON = "Rider had left (request was over 2 hours old).";
const BANNER_TEXT = "The rider may have left or found another ride. Call them before sending a driver.";
/** Never sent by a read-only test here: a reject is aborted before it leaves the browser. */
const REJECT_ENDPOINT = "**/web/iframe/cancelRequest**";

/** The decided wording of a duration (od-late-requests-proposal): "45 min", "1 h 15 min", "2 h", "19 h". */
function dur(min: number): string {
  const m = Math.max(0, Math.round(min));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  return h >= 10 || !r ? `${h} h` : `${h} h ${r} min`;
}

/** Durations a label may show for an age read a moment before or after the page did (rounding to a minute). */
function durNear(min: number): string[] {
  return [...new Set([dur(Math.floor(min)), dur(Math.ceil(min)), dur(Math.round(min))])];
}

/** "2:38 AM" today, else "Tue 2:38 AM", in the org's time zone (the cards' clock). */
function orgClock(ts: number, tz: string | undefined): string {
  const o: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit", hour12: true, timeZone: tz };
  const day = (d: Date) => d.toLocaleDateString("en-US", { timeZone: tz });
  const d = new Date(ts * 1000);
  const t = d.toLocaleTimeString("en-US", o);
  return day(d) === day(new Date()) ? t : `${d.toLocaleDateString("en-US", { weekday: "short", timeZone: tz })} ${t}`;
}

async function openDashboard(dash: AsapDashboardPage): Promise<void> {
  await dash.goto(baseUrl);
  test.skip(
    env !== "staging" && !(await dash.hasAsapUi()),
    `The new ASAP dashboard UI (OD_ASAP_NEW_UI) is not deployed on ${env} yet`
  );
  await dash.expectLoaded();
  await dash.selectTab("new");
}

/**
 * A visible stale card; skips when the queue has none. The org's requests have
 * rider phones, which the banner shows: tests compare them in the page only
 * (staleTextMatches) and never print one.
 */
async function staleCard(dash: AsapDashboardPage) {
  const ids = await dash.idsOfCardsOlderThan(STALE_MIN + 1);
  test.skip(ids.length === 0, "No ASAP request older than 2 h in New Requests");
  return dash.requestCardById(ids[0]);
}

test.describe("ASAP late and stale requests (read-only) @asap-mode @manager", () => {
  test.beforeEach(async ({ asapDashboardPage }) => {
    test.slow();
    await openDashboard(asapDashboardPage);
  });

  test.afterEach(async ({ context }) => {
    await context.clearCookies();
  });

  // ------------------------------------------------------------------ positive

  test("ASAP-LATE-001: The page's lateness rule: 5 / 30 / 120 min limits, labels and durations @regression @manager @prod", async ({ page }) => {
    const r = await page.evaluate(() => {
      const L = (window as unknown as { OdLate?: any }).OdLate;
      if (!L) return null;
      const lv = (m: number) => { const x = L.level(m); return [x.key, x.cls, x.text]; };
      return {
        limits: L.LIMITS,
        levels: [0, 5, 5.5, 6, 29, 30, 119, 120, 1150].map(lv),
        durs: [0, 1, 59, 60, 61, 75, 119, 120, 599, 600, 1150].map(L.dur),
        of: [L.of(1000, 1000 + 45 * 60), L.of(1000, 1000 + 19 * 3600), L.of(0, 5000)].map((x: any) => [x.key, x.min, x.text]),
      };
    });
    expect(r, "od-late.js is loaded on the Dispatch page").not.toBeNull();
    expect(r!.limits).toEqual({ late: 5, very: 30, stale: 120 });
    expect(r!.levels).toEqual([
      ["ok", "", ""],
      ["ok", "", ""], // 5 min is still on time
      ["late", "od-late-warn", "Running late · 6 min"], // the label rounds; over 5 is late
      ["late", "od-late-warn", "Running late · 6 min"],
      ["late", "od-late-warn", "Running late · 29 min"],
      ["very", "od-late-very", "Very late · 30 min"],
      ["very", "od-late-very", "Very late · 1 h 59 min"],
      ["stale", "od-late-stale", "Rider may have left · 2 h late"],
      ["stale", "od-late-stale", "Rider may have left · 19 h late"],
    ]);
    expect(r!.durs).toEqual(["0 min", "1 min", "59 min", "1 h", "1 h 1 min", "1 h 15 min", "1 h 59 min", "2 h", "9 h 59 min", "10 h", "19 h"]);
    expect(r!.of).toEqual([
      ["very", 45, "Very late · 45 min"],
      ["stale", 1140, "Rider may have left · 19 h late"],
      ["ok", 0, ""], // no planned time: never late
    ]);
  });

  test("ASAP-LATE-002: Every New Request older than 2 h shows a red 'Rider may have left · waiting …' badge under its header @regression @manager @prod", async ({ asapDashboardPage: dash }) => {
    test.skip((await dash.visibleRequestCards.count()) === 0, "No ASAP requests in New Requests");
    // The badges are drawn on the first change to the lists or within 30s
    await expect(dash.visibleRequestCards.locator(".od-late-badge").first()).toBeAttached({ timeout: 40_000 }).catch(() => {});
    const cards = await dash.visibleRequestCards.evaluateAll((els) =>
      els.map((c) => ({
        id: c.id,
        age: (Date.now() / 1000 - Number(c.getAttribute("data-requested"))) / 60,
        badge: c.querySelector(".od-late-badge")?.textContent ?? null,
        cls: c.querySelector(".od-late-badge")?.className ?? null,
        underHeader: c.querySelector(".od-late-row")?.previousElementSibling?.classList.contains("card-header") ?? null,
      }))
    );
    const stale = cards.filter((c) => c.age >= STALE_MIN + 1);
    test.skip(stale.length === 0, "No ASAP request older than 2 h in New Requests");
    for (const c of cards) {
      if (c.age >= STALE_MIN + 1) {
        expect(durNear(c.age).map((d) => `Rider may have left · waiting ${d}`), `${c.id} (${Math.round(c.age)} min)`).toContain(c.badge);
        expect(c.cls, c.id).toBe("od-late-badge od-late-stale");
        expect(c.underHeader, `${c.id}: the badge has its own row under the header`).toBe(true);
      } else if (c.age < STALE_MIN - 1) {
        expect(c.badge, `${c.id} (${Math.round(c.age)} min): not stale, no badge`).toBeNull();
      }
    }
    // red, not the amber of "Running late": red clearly above green and blue
    const [r, g, b] = (await dash.lateBadge(dash.requestCardById(Number(stale[0].id.replace("selfServeCard", ""))))
      .evaluate((el) => getComputedStyle(el).color)).match(/\d+/g)!.map(Number);
    expect(r - Math.max(g, b), `stale badge colour rgb(${r}, ${g}, ${b}) is red`).toBeGreaterThan(60);
  });

  test("ASAP-LATE-003: List view: a request older than 2 h says 'Rider may have left · Waiting …', in red, and still counts as Long wait @regression @manager @prod", async ({ asapDashboardPage: dash, asapListPage: list }) => {
    await dash.switchToListView();
    await list.selectTab("new");
    const rows = await list.allRows("new").evaluateAll((trs) =>
      trs.map((r) => ({
        id: r.getAttribute("data-id"),
        future: r.getAttribute("data-future") === "1",
        age: (Date.now() / 1000 - Number(r.getAttribute("data-created"))) / 60,
        key: r.getAttribute("data-status"),
        status: r.querySelector("[data-ol-status]")?.textContent?.trim() ?? "",
        cls: r.querySelector("[data-ol-status]")?.className ?? "",
        sub: r.querySelector("[data-ol-substatus]")?.textContent?.trim() ?? "",
        assignCls: r.querySelector(".ol-assign")?.className ?? "",
      }))
    );
    const asap = rows.filter((r) => !r.future);
    const stale = asap.filter((r) => r.age >= STALE_MIN + 1);
    test.skip(stale.length === 0, "No ASAP request older than 2 h in the List view");
    for (const r of asap) {
      if (r.age >= STALE_MIN + 1) {
        expect(r.status, `row ${r.id}`).toBe("Rider may have left");
        expect(r.cls, `row ${r.id}`).toContain("ol-st-danger");
        expect(durNear(r.age).map((d) => `Waiting ${d}`), `row ${r.id} (${Math.round(r.age)} min)`).toContain(r.sub);
        expect(r.key, `row ${r.id}: the filter key stays long_wait`).toBe("long_wait");
        expect(r.assignCls, `row ${r.id}: Assign is red`).toContain("ol-assign-danger");
      } else if (r.age < STALE_MIN - 1) {
        expect(r.status, `row ${r.id} (${Math.round(r.age)} min)`).not.toBe("Rider may have left");
      }
    }
  });

  test("ASAP-LATE-004: Assign Driver on a stale request shows when it was requested and asks to call the rider first @regression @manager @prod", async ({ page, asapDashboardPage: dash, appWrites }) => {
    const card = await staleCard(dash);
    const at = await dash.requestedAtOf(card);
    const tz = (await page.locator("#orgTimeZone").inputValue().catch(() => "")) || undefined;
    appWrites.reset();
    await dash.openAssignPanel(card);

    await expect(dash.staleBanner).toBeVisible();
    const title = (await dash.staleTitle.textContent())!.trim();
    const age = (Date.now() / 1000 - at) / 60;
    expect(durNear(age).map((d) => `Requested ${d} ago · ${orgClock(at, tz)}`)).toContain(title);
    // "Call them": the rider's phone is on the banner when the request has one (compared in the page, never printed)
    const { matches, hasPhone } = await dash.staleTextMatches(card, BANNER_TEXT);
    expect(matches, `banner text${hasPhone ? " and the request's own phone" : ", no phone line"}`).toBe(true);
    await expect(dash.staleStillWaiting).toBeVisible();
    await expect(dash.staleRiderGone).toBeVisible();
    // The drivers are still offered under the banner
    await expect(dash.driverPanelRows.first()).toBeVisible();
    await expect(dash.driverPanelDispatch).toBeDisabled();

    await dash.driverPanelCancel.click();
    await dash.expectDriverPanelOpen(false);
    appWrites.expectNone();
  });

  test("ASAP-LATE-005: 'Rider has gone · reject' opens Reject for that request with the reason filled in @regression @manager @prod", async ({ page, asapDashboardPage: dash, appWrites }) => {
    await page.route(REJECT_ENDPOINT, (r) => r.abort());
    const card = await staleCard(dash);
    const id = await dash.requestIdOf(card);
    appWrites.reset();
    await dash.openAssignPanel(card);
    await dash.staleRiderGone.click();

    await expect(dash.rejectDialog).toBeVisible();
    await expect(dash.rejectReason).toHaveValue(REJECT_REASON);
    await expect(page.locator("#rejectDispatchId"), "the reject is for this request").toHaveValue(String(id));
    await expect(dash.rejectYes).toBeEnabled();
    appWrites.expectNone();
  });

  // ------------------------------------------------------------------ negative

  test("ASAP-LATE-020: A request under 2 h old gets no stale banner; at 2 h it does @regression @negative @manager @prod", async ({ asapDashboardPage: dash, appWrites }) => {
    test.skip((await dash.visibleRequestCards.count()) === 0, "No ASAP requests in New Requests");
    const card = dash.requestCardById(await dash.requestIdOf(dash.visibleRequestCards.first()));
    appWrites.reset();

    await test.step("119 min: no banner, no badge", async () => {
      await dash.ageCardInPage(card, 119);
      await expect(dash.lateBadge(card)).toHaveCount(0);
      await dash.openAssignPanel(card);
      await expect(dash.driverPanelRows.first()).toBeVisible();
      await expect(dash.staleBanner).toHaveCount(0);
      await dash.driverPanelCancel.click();
      await dash.expectDriverPanelOpen(false);
    });
    await test.step("120 min: the banner and the badge", async () => {
      await dash.ageCardInPage(card, 120);
      await expect(dash.lateBadge(card)).toHaveText("Rider may have left · waiting 2 h");
      await dash.openAssignPanel(card);
      await expect(dash.staleTitle).toHaveText(/^Requested 2 h ago · /);
      await dash.driverPanelCancel.click();
    });
    appWrites.expectNone();
  });

  test("ASAP-LATE-021: 'Rider has gone' then No: nothing is rejected, the request and the banner stay; Reject from the menu starts empty @regression @negative @manager @prod", async ({ page, asapDashboardPage: dash, appWrites }) => {
    await page.route(REJECT_ENDPOINT, (r) => r.abort());
    const card = await staleCard(dash);
    appWrites.reset();
    await dash.openAssignPanel(card);
    await dash.staleRiderGone.click();
    await expect(dash.rejectReason).toHaveValue(REJECT_REASON);

    await dash.rejectNo.click();
    await expect(dash.rejectDialog).toBeHidden();
    await expect(card).toBeVisible();
    await expect(dash.staleBanner, "the rider was not confirmed either way").toBeVisible();
    await dash.driverPanelCancel.click();
    await dash.expectDriverPanelOpen(false);

    await test.step("the pre-filled reason doesn't carry over to a Reject from the card menu", async () => {
      await dash.openRejectDialog(card);
      await expect(dash.rejectReason).toHaveValue("");
      await dash.rejectNo.click();
      await expect(dash.rejectDialog).toBeHidden();
    });
    appWrites.expectNone();
  });

  test("ASAP-LATE-022: Completed dispatches never get a lateness badge @regression @negative @manager @prod", async ({ asapDashboardPage: dash }) => {
    // The cards are in the page whichever tab is shown; no tab change (it would save the tab)
    const completed = dash.page.locator("#dispatch-logs-cards .dispatch_card.dispatch-completed");
    test.skip((await completed.count()) === 0, "No completed dispatches today");
    await expect(dash.visibleRequestCards.locator(".od-late-badge").first()).toBeAttached({ timeout: 40_000 }).catch(() => {});
    await expect(completed.locator(".od-late-badge")).toHaveCount(0);
  });

  // ------------------------------------------------------------------ edge

  test("ASAP-LATE-040: Badge limits on a card: 119 min none; 120 min '2 h'; 121 min '2 h 1 min'; 10 h 30 min '10 h' @regression @edge @manager @prod", async ({ asapDashboardPage: dash, appWrites }) => {
    test.skip((await dash.visibleRequestCards.count()) === 0, "No ASAP requests in New Requests");
    const card = dash.requestCardById(await dash.requestIdOf(dash.visibleRequestCards.first()));
    appWrites.reset();
    for (const [min, text] of [
      [119, null],
      [120, "Rider may have left · waiting 2 h"],
      [121, "Rider may have left · waiting 2 h 1 min"],
      [630, "Rider may have left · waiting 10 h"],
      [45, null], // late but not stale: unassigned cards show nothing ("Long wait" is in the List)
    ] as const) {
      await test.step(`${min} min`, async () => {
        await dash.ageCardInPage(card, min);
        if (text) await expect(dash.lateBadge(card)).toHaveText(text);
        else await expect(card.locator(".od-late-row")).toHaveCount(0);
      });
    }
    appWrites.expectNone();
  });
});

/**
 * Still waiting saves a note on the request: staging only, on a request the
 * test creates (Add to queue, no phone) and rejects afterwards. The request is
 * made to look 3 h old in this page only, so the banner shows.
 */
test.describe("ASAP stale request: Still waiting (staging) @asap-mode @manager @crud", () => {
  test.beforeEach(async ({ asapDashboardPage: dash }) => {
    test.skip(env !== "staging", "Saves a note on a request: staging only");
    test.slow();
    await openDashboard(dash);
  });

  test.afterEach(async ({ context }) => {
    await context.clearCookies();
  });

  async function confirmStillWaiting(dash: AsapDashboardPage, card: ReturnType<AsapDashboardPage["requestCardById"]>) {
    await dash.ageCardInPage(card, 180);
    await dash.openAssignPanel(card);
    await expect(dash.staleTitle).toHaveText(/^Requested 3 h ago · /);
    const saved = dash.page.waitForResponse((r) => r.url().includes("/web/Ajax/dispatchOdLiteAddNotes"), { timeout: TIMEOUTS.NAVIGATION });
    await dash.staleStillWaiting.click();
    const res = await saved;
    return { body: new URLSearchParams(res.request().postData() ?? ""), json: await res.json() };
  }

  test("ASAP-LATE-006: 'Still waiting' saves 'Rider confirmed still waiting <time>' on the request and hides the banner @regression @manager @crud", async (
    { page, asapDashboardPage: dash, liveCreateFormPage: form, createdRequests },
    testInfo
  ) => {
    const { name, card } = await createQueuedRequest(dash, form, createdRequests, testInfo.workerIndex, { note: "Gate 4" });
    const id = await dash.requestIdOf(card);
    const tz = (await page.locator("#orgTimeZone").inputValue().catch(() => "")) || undefined;

    const { body, json } = await confirmStillWaiting(dash, card);
    expect(json).toMatchObject({ status: true });
    expect(body.get("dispatch_id")).toBe(String(id));
    const note = body.get("notes") ?? "";
    // The time is the moment of the click; allow the minute to turn
    const now = Date.now() / 1000;
    expect([orgClock(now, tz), orgClock(now - 60, tz)].map((t) => `Gate 4 · Rider confirmed still waiting ${t}`)).toContain(note);

    await test.step("the banner goes and the drivers stay", async () => {
      await expect(dash.staleBanner).toHaveCount(0);
      await expect(dash.driverPanelRows.first()).toBeVisible();
    });
    await test.step("the note is on the request after a reload", async () => {
      await dash.driverPanelCancel.click();
      await page.reload({ waitUntil: "commit" });
      await page.waitForLoadState("domcontentloaded");
      await dash.expectLoaded();
      await dash.selectTab("new");
      const after = dash.requestCardNamed(name);
      await dash.expandCard(after);
      await expect(dash.card(after).notes).toContainText(note);
    });
  });

  test("ASAP-LATE-041: A second 'Still waiting' replaces the first confirmation instead of adding another @regression @edge @manager @crud", async (
    { page, asapDashboardPage: dash, liveCreateFormPage: form, createdRequests },
    testInfo
  ) => {
    const { name, card } = await createQueuedRequest(dash, form, createdRequests, testInfo.workerIndex, { note: "Gate 4" });
    const first = await confirmStillWaiting(dash, card);
    expect(first.json).toMatchObject({ status: true });
    await dash.driverPanelCancel.click();

    // The confirmation lasts for this page only; after a reload the banner can ask again
    await page.reload({ waitUntil: "commit" });
    await page.waitForLoadState("domcontentloaded");
    await dash.expectLoaded();
    await dash.selectTab("new");
    const second = await confirmStillWaiting(dash, dash.requestCardNamed(name));
    expect(second.json).toMatchObject({ status: true });
    const note = second.body.get("notes") ?? "";
    expect(note).toMatch(/^Gate 4 · Rider confirmed still waiting [^·]+$/);
    expect(note.match(/Rider confirmed still waiting/g), "one confirmation in the note").toHaveLength(1);
  });
});
