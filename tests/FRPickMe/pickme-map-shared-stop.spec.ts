import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-live-fixtures";
import { envName, getBaseUrl, PICKME_ORG, PICKME_RIDER_HOSTS, PICKME_TEMP_SCHEDULE_ROUTE } from "./fixtures/pickme-test-data";
import { TIMEOUTS } from "../../constants";
import { noPhonePlaceholder, PickmeRiderApi, type PickmeApi, type PickmeCreateRoute } from "../../pages/FRPickMe";
import { FrPickmeMap } from "../../pages/FRPickMe/fr-pickme-map.page";
import { FrRouteEditPage, savedStopIds, withoutOnDemandStop } from "../../pages/FRPickMe/fr-route-edit.page";

/**
 * One stop on two routes (plan PM-MAP-012). Staging only, writes.
 *
 * No two routes in the test org share a stop, so each run makes one for a
 * few minutes: route 2500 (no schedule) gets route 2499's on-demand stop
 * "Sector 57/58 Chowk" (18607) as a second on-demand stop, the way an
 * operator adds it on Edit Route (the map's stop library > Click to Add this
 * Stop > On-Demand > ADD > Update Route). Route::saveRoute rebuilds only
 * route 2500's stop links, so the stop record and route 2499 stay as they
 * are. Adding at the end drops the custom segment on route 2500's last stop
 * (the page warns); the way back restores it too: before the change the
 * test captures the save the page would send with nothing changed (blocked),
 * and afterwards, once every request is cancelled by its rider, posts it
 * again and checks route 2500's stops through the Pick Me create options.
 * A run that died half-way is put right by the next one: the captured list
 * is cleaned of 18607 first.
 *
 * As built (pickme-map.js renderPins / renderStopList), a stop shared by
 * routes is ONE pin (one physical place) whose title and chip say "N routes",
 * and its stop card lists the requests under one heading per route. The
 * plan's original "two pins" wording predates that design.
 *
 * Requests use NO phone. Other people's requests can sit on 18607 (staging
 * is shared, and route 2499's stop is used by other specs), so every count
 * is checked against the server's open requests read at the same time.
 * Route 2500 is shared with the rider-app session: book it before a run.
 */

const baseUrl = getBaseUrl();
const ROUTE_B = PICKME_TEMP_SCHEDULE_ROUTE.routeId;
const ROUTE_A = 2499;
const SHARED = { stopId: 18607, name: "Sector 57/58 Chowk" } as const;
const NOTE = "QA-PM shared stop test (no phone), cancelled by the test";

type Row = Record<string, unknown>;

async function openAtShared(pickmeApi: PickmeApi): Promise<Row[]> {
  return ((await pickmeApi.requests()).data.today as Row[]).filter(
    (r) => (r.status === "pending" || r.status === "accepted") && String(r.stop_id) === String(SHARED.stopId),
  );
}

function needs(n: number): string {
  return `${n} ${n === 1 ? "request needs" : "requests need"} a driver`;
}

/** The shared stop's pin as pickme-map.js should draw it from these open rows (renderPins / stopSummary). */
function expectedTitle(rows: Row[]): string {
  const waiting = rows.filter((r) => r.status === "pending").length;
  const assigned = rows.length - waiting;
  const riders = rows.reduce((sum, r) => sum + (Number(r.rider_count) || 1), 0);
  const routes = new Set(rows.map((r) => String(r.route_id))).size;
  const parts = [waiting ? needs(waiting) : "", assigned ? `${assigned} assigned` : ""].filter(Boolean);
  return `${SHARED.name} · ${parts.join(" · ")} · ${riders} rider${riders === 1 ? "" : "s"}${routes > 1 ? ` · ${routes} routes` : ""}`;
}

async function routeStops(pickmeApi: PickmeApi, routeId: number): Promise<PickmeCreateRoute | undefined> {
  return ((await pickmeApi.createOptions()).data?.routes ?? []).find((r) => r.route_id === routeId);
}

test.describe("Pick Me — one stop on two routes: one pin, requests grouped by route (writes, staging only) @fr-pickme @manager @crud", () => {
  // Manager: the same session saves route 2500 (Edit Route) and watches the dashboard.
  test.use({ pickmeRequired: true, pickmeRole: "manager" });
  test.describe.configure({ mode: "serial", retries: 0, timeout: 10 * 60 * 1000 });
  test.skip(envName() !== "staging", "Changes a route and creates Pick Me requests: staging only");

  let riders: PickmeRiderApi[] = [];
  let contexts: APIRequestContext[] = [];
  /** Route 2500's save body without the shared stop: the way back. */
  let ownStops: string | null = null;

  async function ask(playwright: { request: { newContext(): Promise<APIRequestContext> } }, routeId: number, name: string): Promise<string> {
    const context = await playwright.request.newContext();
    contexts.push(context);
    const rider = await PickmeRiderApi.guest(context, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-pmshared-${riders.length}-${Date.now().toString(36)}`);
    riders.push(rider);
    const answer = await rider.create({ route_id: routeId, stop_id: SHARED.stopId, requested_capacity: 1, rider_name: name, rider_phone: noPhonePlaceholder(), note: NOTE });
    expect(answer.code, `${name} on route ${routeId}: ${answer.message}`).toBe(200);
    return String(answer.response.uid);
  }

  test.beforeEach(async ({ pickmeApi }) => {
    riders = [];
    contexts = [];
    ownStops = null;
    for (const routeId of [ROUTE_A, ROUTE_B]) {
      const open = await pickmeApi.availability(routeId);
      test.skip(!open.data?.open, `Route ${routeId} doesn't take requests now: ${JSON.stringify(open.data)}`);
    }
  });

  test.afterEach(async ({ page, pickmeApi }, testInfo) => {
    const errors: string[] = [];
    const lines: string[] = [];
    // Requests first: the route guard refuses to drop an on-demand stop while a request there is open.
    for (const rider of riders) {
      try {
        lines.push(...(await rider.cancelEverythingCreated()));
      } catch (error) {
        errors.push((error as Error).message);
      }
    }
    testInfo.annotations.push({ type: "restored", description: `${lines.length} request(s): ${lines.filter((l) => !l.endsWith(": cancelled")).join("; ") || "all cancelled"}` });
    if (ownStops) {
      const edit = new FrRouteEditPage(page, baseUrl);
      let answer: { code?: unknown; message?: unknown } = {};
      for (let attempt = 0; attempt < 4; attempt++) {
        answer = await edit.replaySave(ownStops);
        if (String(answer.code) === "200") break;
        await page.waitForTimeout(10_000);
      }
      if (String(answer.code) !== "200") errors.push(`route ${ROUTE_B} not saved back: ${JSON.stringify(answer)}`);
      else {
        const stops = (await routeStops(pickmeApi, ROUTE_B))?.stops.map((s) => s.stop_id) ?? [];
        if (stops.includes(SHARED.stopId)) errors.push(`route ${ROUTE_B} still lists stop ${SHARED.stopId} after the save back`);
        testInfo.annotations.push({ type: "route restored", description: `route ${ROUTE_B} on-demand stops: ${stops.join(", ")}` });
      }
    }
    for (const context of contexts) await context.dispose();
    if (errors.length) throw new Error(`Cleanup failed: ${errors.join("; ")}`);
  });

  test("PM-MAP-012: a stop on two routes is one pin saying \"2 routes\"; its card groups the requests by route; each request pages within its own route and links back to all at the stop; one route left → a plain single-route pin @regression @edge", async ({
    page,
    playwright,
    frDashboardPage,
    pickmeApi,
  }) => {
    const map = new FrPickmeMap(page);
    const edit = new FrRouteEditPage(page, baseUrl);
    const routeA = await routeStops(pickmeApi, ROUTE_A);
    const shared = routeA?.stops.find((s) => s.stop_id === SHARED.stopId);
    test.skip(!shared, `Route ${ROUTE_A} no longer offers stop ${SHARED.stopId} for Pick Me`);
    const routeAName = routeA!.route_name;

    await test.step(`route ${ROUTE_B} gets "${SHARED.name}" (route ${ROUTE_A}'s on-demand stop) as an on-demand stop too`, async () => {
      await edit.goto(ROUTE_B);
      const captured = await edit.captureSave();
      expect(savedStopIds(captured).length, "the page's save lists the route's stops").toBeGreaterThan(1);
      // A run that died before its clean-up left the stop on the route: take it off first.
      ownStops = savedStopIds(captured).includes(SHARED.stopId) ? withoutOnDemandStop(captured, SHARED.stopId) : captured;
      if (ownStops !== captured) {
        const cleaned = await edit.replaySave(ownStops);
        expect(String(cleaned.code), `left over from an earlier run, taken off: ${JSON.stringify(cleaned)}`).toBe("200");
      }
      await edit.goto(ROUTE_B);
      await edit.addLibraryStopAsOnDemand(SHARED.stopId, SHARED.name);
      const answer = await edit.save();
      expect(String(answer.code), `saveRoute: ${JSON.stringify(answer)}`).toBe("200");
      await expect
        .poll(async () => (await routeStops(pickmeApi, ROUTE_B))?.stops.map((s) => s.stop_id) ?? [], { timeout: 30_000, message: `route ${ROUTE_B} offers the shared stop` })
        .toContain(SHARED.stopId);
    });
    const routeBName = (await routeStops(pickmeApi, ROUTE_B))!.route_name;

    const onA = ["QA PM Shared A1", "QA PM Shared A2"];
    const onB = ["QA PM Shared B1", "QA PM Shared B2"];
    await test.step(`two riders ask at "${SHARED.name}" on ${routeAName}, two on ${routeBName}`, async () => {
      // A little over a second apart, so "oldest first" has one answer.
      for (const name of onA) {
        await ask(playwright, ROUTE_A, name);
        await page.waitForTimeout(1_200);
      }
      for (const name of onB) {
        await ask(playwright, ROUTE_B, name);
        await page.waitForTimeout(1_200);
      }
    });

    await new FrPickmeMap(page).recordMarkers();
    await frDashboardPage.goto(baseUrl);

    await test.step("one pin at the stop (not one per route): its count and title cover both routes and end \"· 2 routes\"; the chip says \"2 routes\"", async () => {
      await expect
        .poll(async () => {
          const rows = await openAtShared(pickmeApi);
          const pin = await map.pin(SHARED.name);
          return pin?.title === expectedTitle(rows) && pin?.count === (rows.length > 9 ? "9+" : String(rows.length));
        }, { timeout: 90_000, message: "the shared pin matches the server's open requests on both routes" })
        .toBe(true);
      const pins = (await map.pins()).filter((p) => p.title.startsWith(`${SHARED.name} · `));
      expect(pins, "one pin for the physical stop").toHaveLength(1);
      expect(pins[0].title).toMatch(/ · 2 routes$/);
      expect(pins[0].lat).toBeCloseTo(shared!.latitude, 4);
      expect(pins[0].lng).toBeCloseTo(shared!.longitude, 4);
      await expect(map.stopChip(SHARED.name)).toHaveCount(1);
      await expect(map.stopChip(SHARED.name)).toContainText("2 routes");
    });

    await test.step("the pin opens the stop card: no single route under the name, a \"2 routes\" chip, and each request under its own route's heading", async () => {
      await map.clickPin(SHARED.name);
      await expect(map.openCard.locator(".pm-card-title").first()).toHaveText(SHARED.name, { timeout: TIMEOUTS.ACTION });
      await expect(map.openCard.locator(".pm-head-sub"), "with two routes the header names none").toHaveCount(0);
      await expect(map.openCard.locator(".pm-hchip").filter({ hasText: /^2 routes$/ })).toHaveCount(1);
      const rows = await openAtShared(pickmeApi);
      await expect(map.openCard.locator(".pm-hchip-main")).toHaveText(needs(rows.filter((r) => r.status === "pending").length));
      await expect(map.openCard.locator(".pm-sl-route")).toHaveCount(2);
      expect((await map.openCard.locator(".pm-sl-route").allTextContents()).map((t) => t.trim()).sort()).toEqual([routeAName, routeBName].sort());
      // Which heading each rider sits under, in card order (text as written; the headings are styled in capitals).
      const under = await map.openCard.evaluate((card) => {
        const out: Record<string, string> = {};
        let heading = "";
        for (const el of Array.from(card.querySelectorAll(".pm-sl-route, button.pm-sl-row"))) {
          if (el.classList.contains("pm-sl-route")) heading = (el.textContent ?? "").trim();
          else out[(el.querySelector(".pm-sl-title")?.textContent ?? "").trim()] = heading;
        }
        return out;
      });
      for (const name of onA) expect(under[name], `${name} is listed under ${routeAName}`).toBe(routeAName);
      for (const name of onB) expect(under[name], `${name} is listed under ${routeBName}`).toBe(routeBName);
      const order = Object.keys(under);
      expect(order.indexOf(onA[0]), "oldest first within the route").toBeLessThan(order.indexOf(onA[1]));
      expect(order.indexOf(onB[0]), "oldest first within the route").toBeLessThan(order.indexOf(onB[1]));
    });

    await test.step(`a ${routeBName} request's card: that route in the header, "Request k of K" counting only that route's requests, and "All N requests at this stop" back to the list`, async () => {
      await map.stopListRow(onB[0]).click();
      const rows = await openAtShared(pickmeApi);
      const ofB = rows.filter((r) => String(r.route_id) === String(ROUTE_B));
      await expect(map.openCard.locator(".pm-head-sub")).toHaveText(routeBName, { timeout: TIMEOUTS.ACTION });
      await expect(map.pagerText).toHaveText(new RegExp(`^Request \\d+ of ${ofB.length} at this stop$`));
      await expect(map.openCard.locator(".pm-hchip-main")).toHaveText(needs(ofB.filter((r) => r.status === "pending").length));
      await map.pagerNext.click();
      await expect(map.openCard).toContainText(onB[1]);
      await expect(map.openCard, "paging stays on the route").not.toContainText(onA[0]);
      const back = map.openCard.locator(".pm-sl-back");
      await expect(back).toHaveText(new RegExp(`All ${rows.length} requests at this stop$`));
      await back.click();
      await expect(map.openCard.locator(".pm-sl-route")).toHaveCount(2, { timeout: TIMEOUTS.ACTION });
      await expect(map.stopListRow(onA[0])).toBeVisible();
    });

    await test.step(`a ${routeAName} request's card pages only through ${routeAName}'s requests`, async () => {
      await map.stopListRow(onA[0]).click();
      const ofA = (await openAtShared(pickmeApi)).filter((r) => String(r.route_id) === String(ROUTE_A));
      await expect(map.openCard.locator(".pm-head-sub")).toHaveText(routeAName, { timeout: TIMEOUTS.ACTION });
      await expect(map.pagerText).toHaveText(new RegExp(`^Request \\d+ of ${ofA.length} at this stop$`));
      await map.openCard.locator(".pm-x").first().click();
      await expect(map.openCard).toHaveCount(0);
    });

    await test.step(`${routeBName}'s riders cancel → the pin is a plain one-route pin again: no "routes" in its title or chip, and the card names ${routeAName} with no route headings`, async () => {
      for (const rider of riders.slice(onA.length)) await rider.cancelEverythingCreated();
      await expect
        .poll(async () => {
          const rows = await openAtShared(pickmeApi);
          const pin = await map.pin(SHARED.name);
          return rows.every((r) => String(r.route_id) === String(ROUTE_A)) && pin?.title === expectedTitle(rows);
        }, { timeout: 90_000, message: "the pin drops the second route" })
        .toBe(true);
      expect((await map.pin(SHARED.name))!.title).not.toContain("routes");
      await expect(map.stopChip(SHARED.name)).not.toContainText("routes");
      await map.clickPin(SHARED.name);
      await expect(map.openCard.locator(".pm-head-sub")).toHaveText(routeAName, { timeout: TIMEOUTS.ACTION });
      await expect(map.openCard.locator(".pm-sl-route")).toHaveCount(0);
      await expect(map.openCard.locator(".pm-hchip").filter({ hasText: /routes$/ })).toHaveCount(0);
      for (const name of onB) await expect(map.stopListRow(name)).toHaveCount(0);
    });
  });
});
