import { test, expect, type AppWrites } from "./fixtures/asap-fixtures";
import { getBaseUrl } from "./fixtures/asap-test-data";
import { createQueuedRequest } from "./fixtures/asap-requests";
import { AsapAutoAssignPage, type AsapDashboardPage } from "../../pages/ASAPOperationMode";
import type { Locator, Page } from "@playwright/test";

/**
 * Phase 12: automatic driver assignment on the ASAP Dispatch page.
 *
 * - Assign Driver: recommendation chips per driver (Best match / #rank,
 *   Pickup in ~N min, Delays N riders, why a driver is out) and the panel note.
 * - Waiting badges on Map cards and List rows, and the operator alert, for
 *   requests auto-assign will retry.
 *
 * Auto-assign stays OFF in the test org (decided 2026-12-15: turning it on would
 * auto-assign the rider suite's requests), so the answers are mocked: POST
 * asapRecommendation and autoAssignWaiting are answered in the browser with
 * the shapes tms-driver sends (global/autoRecommend.js, autoAssignRetry.js),
 * and socket events are played into the page's own listener. ASAP-AUTO-020
 * checks the real answer (auto-assign off: nothing shown).
 *
 * Each test makes its own request (Add to queue, no phone) and the fixture
 * rejects it afterwards, so the spec is staging-only (@crud). Nothing else is
 * written: no test dispatches.
 */
const baseUrl = getBaseUrl();
const env = (process.env.ENV || "staging").toLowerCase();
const nowS = () => Math.floor(Date.now() / 1000);

type Mocks = { rec: unknown; recFails: boolean; waiting: Record<string, unknown>; recCalls: number[]; callsFor(id: number): number };

/** Answer the two auto-assign reads in the browser; change `rec` / `waiting` any time. */
async function mockAutoAssign(page: Page): Promise<Mocks> {
  const m: Mocks = { rec: null, recFails: false, waiting: {}, recCalls: [], callsFor: (id) => m.recCalls.filter((x) => x === id).length };
  await page.route(/\/web\/Ajax\/asapRecommendation(\?|$)/, async (route) => {
    m.recCalls.push(Number(new URLSearchParams(route.request().postData() ?? "").get("dispatch")));
    if (m.recFails) return route.fulfill({ status: 500, body: "" });
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({ status: true, message: "Success", data: { recommendation: m.rec } }) });
  });
  await page.route(/\/web\/Ajax\/autoAssignWaiting(\?|$)/, (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify({ status: true, data: { waiting: m.waiting, now: nowS() } }) })
  );
  return m;
}

async function openDashboard(dash: AsapDashboardPage): Promise<void> {
  await dash.goto(baseUrl);
  await dash.expectLoaded();
  await dash.selectTab("new");
}

/** The org's drivers (id, name), read before the panel asks for a recommendation. */
async function orgDrivers(page: Page): Promise<{ id: number; name: string }[]> {
  const drivers = await new AsapAutoAssignPage(page).orgDrivers();
  expect(drivers.every((d) => d.name), "every driver has a name").toBe(true);
  return drivers;
}

/** No write but the test's own request (created before the reset). */
function writes(appWrites: AppWrites): string[] {
  return appWrites.list().filter((w) => !/\/update-mapfilter$|dispatchLogsContent$/.test(w));
}

const RETRY_REASON = "Recommended drivers are offline, so this request was not assigned automatically";

test.describe("ASAP auto-assign, mocked answers (staging) @asap-mode @manager @crud", () => {
  let mocks: Mocks;

  test.beforeEach(async ({ page, asapDashboardPage: dash }) => {
    test.skip(env !== "staging", "Creates a request: staging only");
    test.slow();
    mocks = await mockAutoAssign(page);
    await openDashboard(dash);
  });

  async function ownRequest(
    dash: AsapDashboardPage,
    form: Parameters<typeof createQueuedRequest>[1],
    created: Parameters<typeof createQueuedRequest>[2],
    workerIndex: number
  ): Promise<{ name: string; card: Locator; id: number }> {
    const { name, card } = await createQueuedRequest(dash, form, created, workerIndex);
    return { name, card, id: await dash.requestIdOf(card) };
  }

  /** Reload with the current mocks (autoAssignWaiting is read once, on load). */
  async function reload(page: Page, dash: AsapDashboardPage, name: string): Promise<Locator> {
    await page.reload();
    await dash.expectLoaded();
    await dash.selectTab("new");
    const card = dash.requestCardNamed(name);
    await expect(card).toHaveCount(1);
    return card;
  }

  // ---------------------------------------------------------------- positive

  test("ASAP-AUTO-001: Recommendation chips: Best match and #2 first, pickup time, riders delayed, why a driver is out @regression @manager @crud", async ({ page, asapDashboardPage: dash, liveCreateFormPage: form, createdRequests, appWrites }, testInfo) => {
    const auto = new AsapAutoAssignPage(page);
    const { card, id } = await ownRequest(dash, form, createdRequests, testInfo.workerIndex);
    const drivers = await orgDrivers(page);
    test.skip(drivers.length < 4, "Needs four drivers in the org");
    // The org's last drivers ranked, so the order visibly changes
    const [best, second, out] = [drivers[drivers.length - 1], drivers[drivers.length - 2], drivers[0]];
    mocks.rec = {
      status: "selected", best: best.id, at: nowS(), stale: false, autoAssign: null,
      drivers: {
        [best.id]: { rank: 1, best: true, pickupAt: nowS() + 7 * 60, ridersDelayed: 2 },
        [second.id]: { rank: 2, best: false, pickupAt: nowS() + 12 * 60, ridersDelayed: 1 },
        [out.id]: { excluded: true, reason: "Other drivers are closer or less busy for this request" },
      },
    };
    appWrites.reset();
    await dash.openAssignPanel(card);
    await expect.poll(() => mocks.callsFor(id), "asked once for this request").toBe(1);
    await expect(page.locator("#recommended-drivers-list .asap-rec-best")).toHaveCount(1);
    const cards = await auto.driverCards();
    expect(cards.slice(0, 2).map((c) => c.name), "ranked drivers first, best on top").toEqual([best.name, second.name]);
    expect(cards[0].chips).toEqual(expect.arrayContaining(["Best match", expect.stringMatching(/^Pickup in ~[67] min$/), "Delays 2 riders"]));
    expect(cards[1].chips).toEqual(expect.arrayContaining(["#2", expect.stringMatching(/^Pickup in ~1[12] min$/), "Delays 1 rider"]));
    expect(cards.find((c) => c.id === out.id)?.red).toEqual(["Other drivers are closer or less busy for this request"]);
    // Unranked drivers keep their order and get no recommendation chip
    const rest = cards.slice(2).filter((c) => c.id !== out.id);
    for (const c of rest) expect(c.chips.filter((t) => /Best match|^#\d|Pickup in|Delays/.test(t)), c.name).toEqual([]);
    await expect(auto.panelNote, "nothing to say when auto-assign has not tried").toHaveCount(0);
    expect(writes(appWrites)).toEqual([]);
  });

  test("ASAP-AUTO-002: A ranked driver who is off shift is listed with the reason in red @regression @manager @crud", async ({ page, asapDashboardPage: dash, liveCreateFormPage: form, createdRequests, appWrites }, testInfo) => {
    const auto = new AsapAutoAssignPage(page);
    const { card } = await ownRequest(dash, form, createdRequests, testInfo.workerIndex);
    const [d] = await orgDrivers(page);
    mocks.rec = {
      status: "selected", best: d.id, at: nowS(), stale: false, autoAssign: null, nobodyOnShift: true,
      drivers: { [d.id]: { rank: 1, best: true, pickupAt: nowS() + 5 * 60, ridersDelayed: 0, unavailable: "Not on shift at the pickup time" } },
    };
    appWrites.reset();
    await dash.openAssignPanel(card);
    await expect(page.locator("#recommended-drivers-list .asap-rec-best")).toHaveCount(1);
    const first = (await auto.driverCards())[0];
    expect(first.name).toBe(d.name);
    expect(first.chips).toEqual(expect.arrayContaining(["Best match", "Not on shift at the pickup time"]));
    expect(first.chips.some((c) => /^Delays/.test(c)), "no 'Delays 0 riders'").toBe(false);
    expect(first.red).toEqual(["Not on shift at the pickup time"]);
    expect(writes(appWrites)).toEqual([]);
  });

  test("ASAP-AUTO-003: The panel says why auto-assign did not assign, or that no driver fits; asked again only after 20 s @regression @manager @crud", async ({ page, asapDashboardPage: dash, liveCreateFormPage: form, createdRequests, appWrites }, testInfo) => {
    const auto = new AsapAutoAssignPage(page);
    const { card, id } = await ownRequest(dash, form, createdRequests, testInfo.workerIndex);
    mocks.rec = { status: "no_driver", best: null, at: nowS(), stale: false, autoAssign: { status: "not_assigned", reason: "No driver fits this request" }, drivers: {} };
    appWrites.reset();
    await dash.openAssignPanel(card);
    await expect(auto.panelNote).toHaveText("Automatic assignment couldn't assign this request: No driver fits this request");
    // Within 20 s the panel uses what it has
    mocks.rec = { status: "no_driver", best: null, at: nowS(), stale: false, autoAssign: null, drivers: {} };
    await dash.driverPanelCancel.click();
    await dash.openAssignPanel(card);
    await expect(auto.panelNote).toHaveText(/^Automatic assignment couldn't assign/);
    expect(mocks.callsFor(id), "cached for 20 s").toBe(1);
    // After 20 s it asks again: no autoAssign outcome, no driver -> "No driver fits"
    await page.waitForTimeout(21_000);
    await dash.driverPanelCancel.click();
    await dash.openAssignPanel(card);
    await expect(auto.panelNote).toHaveText("No driver fits this request right now.");
    await expect.poll(() => mocks.callsFor(id)).toBe(2);
    expect(writes(appWrites)).toEqual([]);
  });

  test("ASAP-AUTO-004: A request waiting for a retry window: 'Auto assign at <time>' on the card and the List row, with why @regression @manager @crud", async ({ page, asapDashboardPage: dash, liveCreateFormPage: form, createdRequests, appWrites }, testInfo) => {
    const auto = new AsapAutoAssignPage(page);
    const { name, id } = await ownRequest(dash, form, createdRequests, testInfo.workerIndex);
    const retryFrom = nowS() + 3600;
    mocks.waiting = { [id]: { retryFrom, alertAt: retryFrom + 600, attention: false, reason: RETRY_REASON } };
    const card = await reload(page, dash, name);
    appWrites.reset();
    const at = await auto.timeText(retryFrom);
    const title = `Will assign automatically from ${at}, when the drivers working at pickup time are online. Not assigned yet: ${RETRY_REASON}`;
    await expect(auto.cardBadge(card)).toHaveText(`Auto assign at ${at}`);
    await expect(auto.cardBadge(card)).toHaveAttribute("title", title);
    await expect(auto.cardBadge(card)).not.toHaveClass(/aaw-attention|aaw-warn/);
    await dash.switchToListView();
    await expect(auto.rowBadge(id)).toHaveText(`Auto assign at ${at}`);
    await expect(auto.rowBadge(id)).toHaveAttribute("title", title);
    await dash.switchToMapView();
    // The panel says it too
    await dash.openAssignPanel(card);
    await expect(auto.panelNote).toHaveText(`Will assign automatically from ${at}, when the drivers working at pickup time are online.`);
    await expect(auto.alerts, "no alert for a request still waiting").toHaveCount(0);
    expect(writes(appWrites)).toEqual([]);
  });

  test("ASAP-AUTO-005: A request that needs attention: red 'Needs a driver', the panel adds the recommendation's reason; no alert for one already late at load @regression @manager @crud", async ({ page, asapDashboardPage: dash, liveCreateFormPage: form, createdRequests, appWrites }, testInfo) => {
    const auto = new AsapAutoAssignPage(page);
    const { name, id } = await ownRequest(dash, form, createdRequests, testInfo.workerIndex);
    mocks.waiting = { [id]: { retryFrom: nowS() - 600, alertAt: nowS() - 60, attention: true, reason: RETRY_REASON } };
    mocks.rec = { status: "no_driver", best: null, at: nowS(), stale: false, autoAssign: { status: "attention", reason: "Driver is offline" }, drivers: {} };
    const card = await reload(page, dash, name);
    appWrites.reset();
    await expect(auto.cardBadge(card)).toHaveText("Needs a driver");
    await expect(auto.cardBadge(card)).toHaveClass(/aaw-attention/);
    await expect(auto.cardBadge(card)).toHaveAttribute("title", `Still no driver. Assign one now; automatic assignment keeps trying. Not assigned yet: ${RETRY_REASON}`);
    await dash.openAssignPanel(card);
    await expect(auto.panelNote).toHaveText("Still no driver. Assign one now; automatic assignment keeps trying. Not assigned yet: Driver is offline");
    await expect(auto.alerts, "already needing attention when the page loaded: no pop-up").toHaveCount(0);
    expect(writes(appWrites)).toEqual([]);
  });

  test("ASAP-AUTO-006: Live updates: the badge comes and goes with the socket; turning to attention alerts the operator once, × closes it @regression @manager @crud", async ({ page, asapDashboardPage: dash, liveCreateFormPage: form, createdRequests, appWrites }, testInfo) => {
    const auto = new AsapAutoAssignPage(page);
    const { name, card, id } = await ownRequest(dash, form, createdRequests, testInfo.workerIndex);
    appWrites.reset();
    await expect(auto.cardBadge(card)).toHaveCount(0);
    await auto.socketWaiting(id, { retryFrom: nowS() - 5, alertAt: nowS() + 600, attention: false, reason: null });
    await expect(auto.cardBadge(card)).toHaveText("Auto assign pending");
    await expect(auto.cardBadge(card)).toHaveAttribute("title", "Will assign automatically as soon as a suitable driver comes online.");
    await auto.socketWaiting(id, { retryFrom: nowS() - 5, alertAt: nowS(), attention: true, reason: null });
    await expect(auto.cardBadge(card)).toHaveText("Needs a driver");
    await expect(auto.alerts).toHaveCount(1);
    await expect(auto.alerts).toHaveText(`${name} still needs a driver No driver could be assigned automatically. Please assign one.×`);
    // Still in attention: no second alert
    await auto.socketWaiting(id, { retryFrom: nowS() - 5, alertAt: nowS(), attention: true, reason: null });
    await expect(auto.alerts).toHaveCount(1);
    await auto.alerts.getByRole("button", { name: "Close" }).click();
    await expect(auto.alerts).toHaveCount(0);
    // Left the list (assigned or closed): the badge goes
    await auto.socketWaiting(id, null);
    await expect(auto.cardBadge(card)).toHaveCount(0);
    expect(writes(appWrites)).toEqual([]);
  });

  test("ASAP-AUTO-007: Nobody on shift: amber 'No driver on shift' with the pickup and retry times; given up: 'Assign by hand' @regression @manager @crud", async ({ page, asapDashboardPage: dash, liveCreateFormPage: form, createdRequests, appWrites }, testInfo) => {
    const auto = new AsapAutoAssignPage(page);
    const { card, id } = await ownRequest(dash, form, createdRequests, testInfo.workerIndex);
    appWrites.reset();
    const pickupAt = nowS() + 1800, retryFrom = nowS() + 900;
    await auto.socketWaiting(id, { pickupAt, retryFrom, alertAt: nowS() + 1200, attention: false, nobodyOnShift: true, reason: null });
    await expect(auto.cardBadge(card)).toHaveText("No driver on shift");
    await expect(auto.cardBadge(card)).toHaveClass(/aaw-warn/);
    await expect(auto.cardBadge(card)).toHaveAttribute(
      "title",
      `No driver is on shift at ${await auto.timeText(pickupAt)}. Assign a driver or add a shift; automatic assignment keeps trying from ${await auto.timeText(retryFrom)}.`
    );
    await auto.socketWaiting(id, { pickupAt, retryFrom, alertAt: nowS() - 60, attention: true, stopped: true, reason: "Requested over 2 hours ago. The rider may have left, so it was left for the operator." });
    await expect(auto.cardBadge(card)).toHaveText("Assign by hand");
    await expect(auto.cardBadge(card)).toHaveAttribute(
      "title",
      "Automatic assignment has stopped: no driver was available by the pickup time. Please assign a driver yourself. Not assigned yet: Requested over 2 hours ago. The rider may have left, so it was left for the operator."
    );
    await dash.openAssignPanel(card);
    await expect(auto.panelNote).toHaveText(/^Automatic assignment has stopped: no driver was available by the pickup time\. Please assign a driver yourself\./);
    expect(writes(appWrites)).toEqual([]);
  });

  // ---------------------------------------------------------------- negative

  test("ASAP-AUTO-021: The recommendation can't be read: no chips, no note, the drivers are still listed and can be picked @regression @negative @manager @crud", async ({ page, asapDashboardPage: dash, liveCreateFormPage: form, createdRequests, appWrites }, testInfo) => {
    const auto = new AsapAutoAssignPage(page);
    const { card, id } = await ownRequest(dash, form, createdRequests, testInfo.workerIndex);
    mocks.recFails = true;
    appWrites.reset();
    await dash.openAssignPanel(card);
    await expect.poll(() => mocks.callsFor(id)).toBe(1);
    const cards = await auto.driverCards();
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.flatMap((c) => c.chips).filter((t) => /Best match|^#\d|Pickup in|Delays/.test(t))).toEqual([]);
    await expect(auto.panelNote).toHaveCount(0);
    // A driver without a shuttle: picking one with a shuttle asks for a route (POSTs)
    const [free] = (await dash.driversByShuttle()).without;
    test.skip(!free, "Needs a driver without a shuttle");
    await dash.clickDriver(free);
    await expect(dash.driverPanelRow(free)).toHaveAttribute("aria-checked", "true");
    // A failed read is not asked again at once
    await dash.driverPanelCancel.click();
    await dash.openAssignPanel(card);
    expect(mocks.callsFor(id)).toBe(1);
    expect(writes(appWrites).filter((w) => !/asapRecommendation/.test(w))).toEqual([]);
  });

  test("ASAP-AUTO-022: Waiting entries only mark their own request: none for another id, none after it leaves, none on other cards @regression @negative @manager @crud", async ({ page, asapDashboardPage: dash, liveCreateFormPage: form, createdRequests, appWrites }, testInfo) => {
    const auto = new AsapAutoAssignPage(page);
    const { name, id } = await ownRequest(dash, form, createdRequests, testInfo.workerIndex);
    // An id that is not on this page, and ours
    mocks.waiting = { 1: { retryFrom: nowS(), alertAt: nowS() + 600, attention: true, reason: "" }, [id]: { retryFrom: nowS(), alertAt: nowS() + 600, attention: false, reason: "" } };
    const card = await reload(page, dash, name);
    appWrites.reset();
    await expect(auto.cardBadge(card)).toHaveText("Auto assign pending");
    await expect(page.locator("#selfCardSection .aaw-badge"), "only our card has a badge").toHaveCount(1);
    await auto.socketWaiting(987654321, { retryFrom: nowS(), alertAt: nowS(), attention: true, reason: null });
    await expect(auto.alerts, "an alert names a request on this page, or the request number").toHaveCount(1);
    await expect(auto.alerts).toHaveText(/^Request #987654321 still needs a driver/);
    await expect(page.locator("#selfCardSection .aaw-badge")).toHaveCount(1);
    await auto.socketWaiting(id, null);
    await expect(page.locator("#selfCardSection .aaw-badge")).toHaveCount(0);
    expect(writes(appWrites)).toEqual([]);
  });

  // ---------------------------------------------------------------- edge

  test("ASAP-AUTO-040: 'Auto assign at <time>' turns into 'Auto assign pending' once the retry time passes @regression @edge @manager @crud", async ({ page, asapDashboardPage: dash, liveCreateFormPage: form, createdRequests, appWrites }, testInfo) => {
    const auto = new AsapAutoAssignPage(page);
    const { name, id } = await ownRequest(dash, form, createdRequests, testInfo.workerIndex);
    const retryFrom = nowS() + 25;
    mocks.waiting = { [id]: { retryFrom, alertAt: retryFrom + 600, attention: false, reason: "" } };
    const card = await reload(page, dash, name);
    appWrites.reset();
    await expect(auto.cardBadge(card)).toHaveText(`Auto assign at ${await auto.timeText(retryFrom)}`);
    // Redrawn every minute, or when the cards change
    await expect(auto.cardBadge(card)).toHaveText("Auto assign pending", { timeout: 90_000 });
    expect(writes(appWrites)).toEqual([]);
  });

  test("ASAP-AUTO-041: Chip edge values: pickup time already passed is '~0 min', no 'Delays 0', an excluded driver with a ranked twin, an unknown driver id is ignored @regression @edge @manager @crud", async ({ page, asapDashboardPage: dash, liveCreateFormPage: form, createdRequests, appWrites }, testInfo) => {
    const auto = new AsapAutoAssignPage(page);
    const { card } = await ownRequest(dash, form, createdRequests, testInfo.workerIndex);
    const [d1, d2] = await orgDrivers(page);
    mocks.rec = {
      status: "selected", best: d1.id, at: nowS(), stale: false, autoAssign: null,
      drivers: {
        [d1.id]: { rank: 1, best: true, pickupAt: nowS() - 120, ridersDelayed: 0 },
        [d2.id]: { rank: 2, best: false, ridersDelayed: 3 },
        987654321: { rank: 3, best: false, pickupAt: nowS() + 60, ridersDelayed: 0 },
      },
    };
    appWrites.reset();
    await dash.openAssignPanel(card);
    await expect(page.locator("#recommended-drivers-list .asap-rec-best")).toHaveCount(1);
    const cards = await auto.driverCards();
    expect(cards[0].name).toBe(d1.name);
    expect(cards[0].chips.filter((t) => /Best match|Pickup|Delays/.test(t))).toEqual(["Best match", "Pickup in ~0 min"]);
    expect(cards[1].name).toBe(d2.name);
    expect(cards[1].chips.filter((t) => /^#|Pickup|Delays/.test(t)), "no pickup time when none is known").toEqual(["#2", "Delays 3 riders"]);
    expect(cards.some((c) => c.id === 987654321), "a driver the page does not know is not added").toBe(false);
    await expect(page.locator("#recommended-drivers-list .asap-rec-rank", { hasText: "#3" })).toHaveCount(0);
    expect(writes(appWrites)).toEqual([]);
  });

  test("ASAP-AUTO-042: Badges come back when the cards and rows are drawn again (Map → List → Map) @regression @edge @manager @crud", async ({ page, asapDashboardPage: dash, liveCreateFormPage: form, createdRequests, appWrites }, testInfo) => {
    const auto = new AsapAutoAssignPage(page);
    const { card, id } = await ownRequest(dash, form, createdRequests, testInfo.workerIndex);
    appWrites.reset();
    await auto.socketWaiting(id, { retryFrom: nowS() - 5, alertAt: nowS() + 600, attention: true, reason: null });
    await expect(auto.cardBadge(card)).toHaveText("Needs a driver");
    await dash.switchToListView();
    await expect(auto.rowBadge(id)).toHaveText("Needs a driver");
    await expect(auto.rowBadge(id)).toHaveClass(/aaw-attention/);
    await dash.switchToMapView();
    await dash.selectTab("progress");
    await dash.selectTab("new");
    await expect(auto.cardBadge(dash.requestCardById(id))).toHaveText("Needs a driver");
    await expect(page.locator(`#selfServeCard${id} .aaw-badge`), "one badge, not one per redraw").toHaveCount(1);
    expect(writes(appWrites)).toEqual([]);
  });
});

test.describe("ASAP auto-assign, real answers (staging) @asap-mode @manager @crud", () => {
  test("ASAP-AUTO-020: Auto-assign is off in the test org: no chips, no panel note, no badges @regression @negative @manager @crud", async ({ page, asapDashboardPage: dash, liveCreateFormPage: form, createdRequests, appWrites }, testInfo) => {
    test.skip(env !== "staging", "Creates a request: staging only");
    test.slow();
    const auto = new AsapAutoAssignPage(page);
    await openDashboard(dash);
    const { card } = await createQueuedRequest(dash, form, createdRequests, testInfo.workerIndex);
    appWrites.reset();
    const rec = page.waitForResponse(/\/web\/Ajax\/asapRecommendation/);
    await dash.openAssignPanel(card);
    expect(await (await rec).json()).toMatchObject({ status: true, data: { recommendation: null } });
    await expect(page.locator("#recommended-drivers-list .asap-driver-row").first()).toBeVisible();
    await expect(page.locator("#recommended-drivers-list .asap-rec-best, #recommended-drivers-list .asap-rec-rank")).toHaveCount(0);
    await expect(auto.panelNote).toHaveCount(0);
    await expect(auto.cardBadge(card)).toHaveCount(0);
    expect(writes(appWrites)).toEqual([]);
  });
});
