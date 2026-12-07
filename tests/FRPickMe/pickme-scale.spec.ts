import type { APIRequestContext, Request } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-live-fixtures";
import { envName, getBaseUrl, PICKME_ORG, PICKME_RIDER_HOSTS, PICKME_TEMP_SCHEDULE_ROUTE } from "./fixtures/pickme-test-data";
import { TIMEOUTS } from "../../constants";
import { noPhonePlaceholder, PickmeRiderApi, type PickmeApi, type PickmeCreateRoute } from "../../pages/FRPickMe";

/**
 * Pick Me under load and at capacity (plan PM-API-007, PM-BELL-008, PM-ASG-011).
 *
 * - PM-API-007 (read-only, @prod): the dashboard's Pick Me calls run in
 *   parallel (TMSLive releases the session lock: Dashboard.php
 *   pickmeReleaseSession) and answer well within 30 s.
 * - PM-BELL-008 (staging, @crud): ten requests at once: ten live cards, the
 *   counts match the server, newest first (Dashboard.php sorts on
 *   requested_ts), and the list scrolls to the last one.
 * - PM-ASG-011 (staging, @crud, driver API): a request with more riders than
 *   the driver's shuttle seats. As built (tms-driver pickme_operator.js): the
 *   panel shows the shuttle's seats and does not warn or block. The assign
 *   itself is never sent (it would move the shuttle to this route).
 *
 * Requests come from the rider API with NO phone (no country code,
 * letters-only placeholder) on the unscheduled route, so no rider is texted;
 * each is cancelled as the rider afterwards and checked gone from the
 * operator's Active list. Don't run at the same time as
 * pickme-route-schedule-crud.spec.ts (same route).
 */

const baseUrl = getBaseUrl();
const ROUTE = PICKME_TEMP_SCHEDULE_ROUTE.routeId;
const NOTE = "QA-PM scale test (no phone), cancelled by the test";
const PICKME_CALLS = /\/web\/dashboard\/(pickmeRequests|pickmeCreateOptions)\b/;
const PICKME_ACTION = /\/driver\/api\/v1\/pickme-action\b/;

// ------------------------------------------------------------------------------------------- read-only

test.describe("Pick Me at scale: dashboard load (read-only) @fr-pickme @manager", () => {
  test.use({ pickmeRequired: true });

  test("PM-API-007: the dashboard's Pick Me calls run side by side and answer within 30 s of the page being ready @regression @edge @prod", async ({
    page,
    frDashboardPage,
    appWrites,
  }) => {
    const calls = new Map<Request, { path: string; start: number; end?: number }>();
    page.on("request", (request) => {
      if (PICKME_CALLS.test(request.url())) calls.set(request, { path: new URL(request.url()).pathname, start: Date.now() });
    });
    const finished = (request: Request) => {
      const call = calls.get(request);
      if (call && !call.end) call.end = Date.now();
    };
    page.on("requestfinished", finished);
    page.on("requestfailed", finished);

    await frDashboardPage.goto(baseUrl);
    appWrites.reset();
    const ready = await page.evaluate(() => performance.timeOrigin + performance.timing.domContentLoadedEventEnd - performance.timing.navigationStart);
    await expect
      .poll(() => [...calls.values()].filter((c) => c.end).map((c) => c.path.split("/").pop()).sort(), { timeout: 60_000, message: "both Pick Me calls answered" })
      .toEqual(expect.arrayContaining(["pickmeCreateOptions", "pickmeRequests"]));

    const first = (name: string) => [...calls.values()].filter((c) => c.path.endsWith(name)).sort((a, b) => a.start - b.start)[0];
    const list = first("pickmeRequests");
    const options = first("pickmeCreateOptions");
    await test.step("side by side: each starts before the other has answered (no session lock in between)", async () => {
      expect(options.start, "pickmeCreateOptions starts before pickmeRequests answers").toBeLessThan(list.end!);
      expect(list.start, "pickmeRequests starts before pickmeCreateOptions answers").toBeLessThan(options.end!);
    });
    await test.step("both answer within 30 s of DOMContentLoaded", async () => {
      for (const call of [list, options]) expect(call.end! - ready, `${call.path} answered ${call.end! - ready} ms after the page was ready`).toBeLessThan(30_000);
    });
    appWrites.expectNone();
  });
});

// ------------------------------------------------------------------------------------------- writes

test.describe("Pick Me at scale: many requests and over-capacity (writes, staging only) @fr-pickme @manager @crud", () => {
  test.use({ pickmeRequired: true });
  test.describe.configure({ mode: "serial", retries: 0, timeout: 8 * 60 * 1000 });
  test.skip(envName() !== "staging", "Creates Pick Me requests: staging only");

  let riders: PickmeRiderApi[] = [];
  let contexts: APIRequestContext[] = [];
  let route: PickmeCreateRoute | undefined;

  async function newRider(playwright: { request: { newContext(): Promise<APIRequestContext> } }, tag: string): Promise<PickmeRiderApi> {
    const context = await playwright.request.newContext();
    contexts.push(context);
    const rider = await PickmeRiderApi.guest(context, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-pmscale-${tag}-${riders.length}-${Date.now().toString(36)}`);
    riders.push(rider);
    return rider;
  }

  async function serverActive(pickmeApi: PickmeApi): Promise<Record<string, unknown>[]> {
    return ((await pickmeApi.requests()).data.today as Record<string, unknown>[]).filter((row) => row.bucket === "active");
  }

  test.beforeEach(async ({ pickmeApi }) => {
    riders = [];
    contexts = [];
    route = ((await pickmeApi.createOptions()).data?.routes ?? []).find((r) => r.route_id === ROUTE);
    test.skip(!route || route.stops.length === 0, "The unscheduled route has no on-demand stop");
    const open = await pickmeApi.availability(ROUTE);
    test.skip(!open.data?.open, `The route doesn't take requests now: ${JSON.stringify(open.data)}`);
  });

  test.afterEach(async ({ page, pickmeApi }, testInfo) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    const errors: string[] = [];
    const lines: string[] = [];
    for (const rider of riders) {
      try {
        lines.push(...(await rider.cancelEverythingCreated()));
      } catch (error) {
        errors.push((error as Error).message);
      }
    }
    const uids = riders.flatMap((r) => r.created.map((c) => c.uid));
    if (uids.length) expect.soft((await serverActive(pickmeApi)).filter((row) => uids.includes(String(row.uid))), "none still active").toEqual([]);
    testInfo.annotations.push({ type: "restored", description: `${lines.length} request(s): ${lines.filter((l) => !l.endsWith(": cancelled")).join("; ") || "all cancelled"}` });
    for (const context of contexts) await context.dispose();
    if (errors.length) throw new Error(`Cleanup failed: ${errors.join("; ")}`);
  });

  test("PM-BELL-008: ten requests at once: ten live cards, counts match the server, newest first after a reload, and the list scrolls to the last @regression @edge", async ({
    page,
    playwright,
    frDashboardPage,
    pickmeApi,
    requestsPopup: popup,
  }) => {
    const COUNT = 10;
    await frDashboardPage.goto(baseUrl);
    const uids: string[] = [];
    await test.step(`${COUNT} riders ask, a little over a second apart (requested_ts has 1 s resolution)`, async () => {
      for (let i = 0; i < COUNT; i++) {
        const rider = await newRider(playwright, "many");
        const answer = await rider.create({
          route_id: ROUTE,
          stop_id: route!.stops[i % route!.stops.length].stop_id,
          requested_capacity: 1,
          rider_name: `QA PM Many ${String(i + 1).padStart(2, "0")}`,
          rider_phone: noPhonePlaceholder(),
          note: NOTE,
        });
        expect(answer.code, answer.message).toBe(200);
        uids.push(String(answer.response.uid));
        await page.waitForTimeout(1_200);
      }
    });

    const ours = (selector: string) =>
      page.locator(selector).evaluateAll((els, u) => els.map((e) => e.getAttribute("data-uid") || "").filter((id) => u.includes(id)), uids);

    await test.step("live: one card per request, no duplicates", async () => {
      await expect.poll(async () => (await ours(".notification-item[data-source='fr']")).length, { timeout: 60_000 }).toBe(COUNT);
      expect(new Set(await ours(".notification-item[data-source='fr']")).size).toBe(COUNT);
    });
    await test.step("the badge and the Active count match the server's active requests", async () => {
      const active = (await serverActive(pickmeApi)).length;
      expect(active).toBeGreaterThanOrEqual(COUNT);
      await expect(frDashboardPage.badgeCount).toHaveText(String(active), { timeout: TIMEOUTS.NAVIGATION });
      await expect(frDashboardPage.activeTabCount).toHaveText(String(active));
    });
    await test.step("after a reload: newest first", async () => {
      await frDashboardPage.goto(baseUrl);
      await popup.openAndFind(uids[COUNT - 1]);
      expect(await ours("#activeTabContent .notification-item"), "our cards, newest first").toEqual([...uids].reverse());
    });
    await test.step("the list scrolls, and the oldest of ours can be scrolled into view", async () => {
      const scroller = frDashboardPage.requestsPopup.locator(".notification-active");
      const size = await scroller.evaluate((e) => ({ scroll: e.scrollHeight, client: e.clientHeight, overflow: getComputedStyle(e).overflowY }));
      expect(size.overflow).toMatch(/auto|scroll/);
      expect(size.scroll, "more cards than fit").toBeGreaterThan(size.client);
      // The list re-renders on each poll: a card found a moment ago can be replaced
      // ("Element is not attached to the DOM"), so find it again on each try
      await expect(async () => {
        const oldest = popup.card(uids[0]);
        await oldest.scrollIntoViewIfNeeded({ timeout: 5_000 });
        await expect(oldest).toBeInViewport({ timeout: 2_000 });
      }, "the oldest of ours scrolls into view").toPass({ timeout: 30_000 });
    });
  });

  test("PM-ASG-011: a request with more riders than the shuttle's seats: the panel shows the seats and still offers Assign (as built: no warning) @regression @edge", async ({
    page,
    playwright,
    frDashboardPage,
    pickmeDrivers,
    requestsPopup: popup,
  }) => {
    let actions = 0;
    await page.route(PICKME_ACTION, (r) => {
      actions++;
      return r.abort();
    });
    const [driver] = pickmeDrivers;
    const shuttle = await driver.holdShuttle();
    // pick-shuttle answers before the driver list reflects it on staging
    await expect.poll(() => driver.heldShuttle(), { timeout: 60_000, message: "the driver server shows the shuttle as held" }).toBeGreaterThan(0);
    const rider = await newRider(playwright, "seats");
    const answer = await rider.create({ route_id: ROUTE, stop_id: route!.stops[0].stop_id, requested_capacity: 15, rider_name: "QA PM Fifteen", rider_phone: noPhonePlaceholder(), note: NOTE });
    expect(answer.code, answer.message).toBe(200);
    const uid = String(answer.response.uid);

    await frDashboardPage.goto(baseUrl);
    await popup.openAndFind(uid);
    await expect(popup.card(uid)).toContainText("15 riders");
    await popup.openAssign(uid);
    const row = popup.driverRow(driver.account.name);
    await expect(row.locator(".driver-shuttle-name")).toHaveText(shuttle);
    const seats = Number(((await row.locator(".driver-seats").textContent()) ?? "").replace(/\D/g, ""));
    test.skip(!(seats > 0 && seats < 15), `The shuttle has ${seats} seats: not fewer than the 15 riders`);
    await test.step(`"${seats} seats" is shown for 15 riders, with no capacity warning, and Assign stays available`, async () => {
      await expect(row.locator(".driver-seats")).toHaveText(`${seats} seats`);
      await expect(row).not.toHaveText(/seat.*(short|not enough|exceed)|capacity/i);
      await row.click();
      await expect(popup.assignConfirmButton).toBeEnabled();
    });
    await popup.assignCancelButton.click();
    expect(actions, "no assign was sent").toBe(0);
  });
});
