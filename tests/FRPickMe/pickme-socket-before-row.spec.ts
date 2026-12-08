import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-live-fixtures";
import { envName, getBaseUrl, PICKME_ORG, PICKME_PERSISTENT_SCHEDULE, PICKME_RIDER_HOSTS } from "./fixtures/pickme-test-data";
import { TIMEOUTS } from "../../constants";
import { noPhonePlaceholder, PickmeRiderApi, type PickmeCreateRoute } from "../../pages/FRPickMe";

/**
 * Pick Me, a live card that arrives before its database row (plan PM-BELL-007).
 *
 * How the dashboard handles a new request (TMSLive pickup-notification.js):
 * the driver server relays the rider API's `new_fr_pickme_request` frame;
 * the page's socket2 handler puts a card on the Active list at once
 * (addPickmeCard, which skips an id that already has a card), and it also
 * re-reads web/dashboard/pickmeRequests. That read redraws every Pick Me card
 * from the database rows (renderPickmeToday).
 *
 * The "frame before the row" case is set up in the test's own browser only:
 * while the test holds it, the page's pickmeRequests answers leave out our
 * request (matched by its unique rider name), as if the row were not readable
 * yet. Nothing on the server is changed or faked, and the frame is the real one.
 *
 * - Recorded, not asserted: whether the socket card survives a read that
 *   leaves its row out ("card while the row is missing" annotation). By the
 *   code it is dropped until the next read; in real use the row is saved
 *   before the frame goes out, so this is a note, not a bug.
 * - Asserted: the real frame put a card on the list; once the row is readable
 *   and after a reload there is exactly one card; replaying the same frame
 *   (as a socket reconnect does) adds no second card, toast or badge.
 * - Route 2499, its first on-demand stop, one no-phone request (nobody is
 *   texted), cancelled by its rider and read back. No driver is used.
 * - Staging only, @crud, one worker.
 */

const baseUrl = getBaseUrl();
const ROUTE = PICKME_PERSISTENT_SCHEDULE.routeId;
const NAME = "QA PM Socket First";
const NOTE = "QA-PM socket-before-row test (no phone), cancelled by the test";
const LIVE = 45_000;

type Frame = { response?: { data?: { pickme?: { id?: unknown; uid?: string } } } };

test.use({ pickmeRequired: true, pickmeRole: "operator" });
test.describe.configure({ mode: "serial", retries: 0, timeout: 5 * 60 * 1000 });

test.describe("Pick Me — a live card before its database row @fr-pickme @operator @crud", () => {
  test.skip(envName() !== "staging", "Creates Pick Me requests: staging only");

  let rider: PickmeRiderApi | undefined;
  let context: APIRequestContext | undefined;
  let route: PickmeCreateRoute | undefined;

  test.beforeEach(async ({ pickmeApi }) => {
    rider = undefined;
    context = undefined;
    route = ((await pickmeApi.createOptions()).data?.routes ?? []).find((r) => r.route_id === ROUTE);
    test.skip(!route?.stops.length, `Route ${ROUTE} has no on-demand stop`);
    const open = await pickmeApi.availability(ROUTE);
    test.skip(!open.data?.open, `Route ${ROUTE} takes no requests now: ${JSON.stringify(open.data)}`);
  });

  test.afterEach(async ({ pickmeApi }, testInfo) => {
    let error: string | undefined;
    try {
      await rider?.cancelEverythingCreated();
    } catch (e) {
      error = (e as Error).message;
    }
    const uids = rider?.created.map((c) => c.uid) ?? [];
    if (uids.length) {
      const left = ((await pickmeApi.requests()).data.today as Record<string, unknown>[]).filter((r) => r.bucket === "active" && uids.includes(String(r.uid)));
      expect.soft(left, "none of ours still active").toEqual([]);
    }
    testInfo.annotations.push({ type: "cancelled", description: `${uids.length} request(s) cancelled by their rider` });
    await context?.dispose();
    if (error) throw new Error(`Cleanup failed: ${error}`);
  });

  test("PM-BELL-007: a live card that arrives before its row is readable ends up as exactly one card once the row is read and after a reload; a replayed frame adds no second card @regression @edge", async ({
    page,
    playwright,
    frDashboardPage,
    pickmeApi,
    requestsPopup: popup,
  }, testInfo) => {
    const stop = route!.stops[0];
    let hideOurs = true;
    let strippedReads = 0;
    let frame: Frame | undefined;

    // The page's list read leaves our request out while hideOurs is set.
    await page.route("**/web/dashboard/pickmeRequests**", async (r) => {
      const response = await r.fetch();
      if (!hideOurs) return r.fulfill({ response });
      const body = (await response.json().catch(() => null)) as { data?: { today?: { rider_name?: string }[] } } | null;
      const today = body?.data?.today;
      if (!body || !Array.isArray(today)) return r.fulfill({ response });
      const kept = today.filter((row) => row.rider_name !== NAME);
      if (kept.length !== today.length) strippedReads++;
      body.data!.today = kept;
      return r.fulfill({ response, json: body });
    });

    await frDashboardPage.goto(baseUrl);
    const toasts = await popup.recordToasts();
    const badgeBefore = await popup.badgeCount();

    await test.step("the page has the live connection, and the test records our frame and whether our card ever appears", async () => {
      const ready = await page.evaluate((name) => {
        const w = window as unknown as { socket2?: { on(e: string, fn: (d: unknown) => void): void }; __pmFrames?: unknown[]; __pmSeen?: number };
        if (!w.socket2) return false;
        w.__pmFrames = [];
        w.__pmSeen = 0;
        w.socket2.on("new_fr_pickme_request", (d) => {
          const p = (d as Frame)?.response?.data?.pickme as { name?: string } | undefined;
          if (p?.name === name) w.__pmFrames!.push(d);
        });
        // A socket card carries data-uid; record any of ours that is ever added.
        new MutationObserver(() => {
          const cards = Array.from(document.querySelectorAll('.notification-item[data-source="fr"]')).filter((c) => (c.textContent ?? "").includes(name));
          if (cards.length) w.__pmSeen = Math.max(w.__pmSeen ?? 0, cards.length);
        }).observe(document.body, { childList: true, subtree: true });
        return true;
      }, NAME);
      expect(ready, "window.socket2 (the dashboard's driver-server socket)").toBe(true);
    });

    const uid = await test.step(`a rider asks at "${stop.name}" (no phone) while the page can't read its row`, async () => {
      context = await playwright.request.newContext();
      rider = await PickmeRiderApi.guest(context, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-pmsock-${Date.now().toString(36)}`);
      const answer = await rider.create({ route_id: ROUTE, stop_id: stop.stop_id, requested_capacity: 1, rider_name: NAME, rider_phone: noPhonePlaceholder(), note: NOTE });
      expect(answer.code, answer.message).toBe(200);
      return rider.created[0]!.uid;
    });

    await test.step("the real frame arrives and puts our card on the list (toast, card seen)", async () => {
      await expect.poll(() => page.evaluate(() => (window as unknown as { __pmFrames?: unknown[] }).__pmFrames?.length ?? 0), { timeout: LIVE, message: "our new_fr_pickme_request frame" }).toBeGreaterThan(0);
      await expect.poll(toasts, { timeout: LIVE }).toContain(`New Ride Request | 1 Rider at ${stop.name}`);
      expect(await page.evaluate(() => (window as unknown as { __pmSeen?: number }).__pmSeen ?? 0), "the socket card was added").toBe(1);
      await expect.poll(() => strippedReads, { timeout: LIVE, message: "the page re-read the list without our row" }).toBeGreaterThan(0);
      frame = await page.evaluate(() => (window as unknown as { __pmFrames?: Frame[] }).__pmFrames![0]);
      expect(frame?.response?.data?.pickme?.uid, "the frame carries our uid").toBe(uid);
      await page.waitForTimeout(1_000);
      const whileMissing = await popup.card(uid).count();
      testInfo.annotations.push({ type: "card while the row is missing", description: `${whileMissing} card(s) after ${strippedReads} read(s) without the row (the read redraws every Pick Me card from the rows)` });
    });

    await test.step("the row becomes readable: after a reload there is exactly one card", async () => {
      hideOurs = false;
      await frDashboardPage.goto(baseUrl);
      await popup.openAndFind(uid);
      await expect(popup.card(uid)).toHaveCount(1);
    });

    await test.step("the same frame again (a socket reconnect replays it): still one card, no new toast, the badge doesn't go up", async () => {
      const badge = await popup.badgeCount();
      const toastsBefore = (await toasts()).length;
      const replayed = await page.evaluate((f) => {
        const w = window as unknown as { socket2?: { listeners?(e: string): ((d: unknown) => void)[] } };
        const listeners = w.socket2?.listeners?.("new_fr_pickme_request") ?? [];
        listeners.forEach((fn) => fn(f));
        return { listeners: listeners.length };
      }, frame).catch(() => null);
      expect(replayed, "the replay reached the page's handler").not.toBeNull();
      expect(replayed!.listeners, "the page listens for new_fr_pickme_request").toBeGreaterThan(0);
      await page.waitForTimeout(3_000);
      await expect(popup.card(uid)).toHaveCount(1);
      expect((await toasts()).slice(toastsBefore).filter((t) => t.startsWith("New Ride Request")), "no new toast").toEqual([]);
      // The badge counts the org's pending requests, and other sessions add and close requests in the same
      // org (the replay's re-read can correct a stale badge downwards). A duplicate would put it one above
      // both its value before the replay and the server's pending count.
      const pending = ((await pickmeApi.requests()).data.today as { status?: string }[]).filter((r) => r.status === "pending").length;
      expect(await popup.badgeCount(), `badge (was ${badge}; server pending ${pending})`).toBeLessThanOrEqual(Math.max(badge, pending));
    });

    await page.unroute("**/web/dashboard/pickmeRequests**");
    testInfo.annotations.push({ type: "badge", description: `before ${badgeBefore}, after ${await popup.badgeCount()}` });
  });
});
