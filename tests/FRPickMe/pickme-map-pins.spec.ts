import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-live-fixtures";
import { envName, getBaseUrl, PICKME_ORG, PICKME_RIDER_HOSTS, PICKME_TEMP_SCHEDULE_ROUTE } from "./fixtures/pickme-test-data";
import { TIMEOUTS } from "../../constants";
import { noPhonePlaceholder, PickmeRiderApi, type PickmeApi, type PickmeCreateRoute } from "../../pages/FRPickMe";
import { FrPickmeMap, PICKME_PIN_ORANGE, type PickmeStopPin } from "../../pages/FRPickMe/fr-pickme-map.page";

/**
 * Pick Me stop pins on the dashboard map (plan PM-MAP-001, MAP-003, MAP-006,
 * MAP-013). Staging only, writes: requests with NO phone on the unscheduled
 * route 2500, each cancelled by its rider afterwards.
 *
 * The pins are google.maps.Marker objects inside pickme-map.js. The page is
 * loaded with the Marker constructor wrapped (FrPickmeMap.recordMarkers), so
 * the test reads each pin's bubble (count, colours) and title, and clicks it
 * through the marker's own click listener.
 *
 * Other people's requests can sit on the same stops (staging is shared), so
 * a pin is checked against the server's open requests at that stop, read
 * at the same time, not against only the ones this test made.
 *
 * Not covered here: the route dropdown hiding a route's pins (MAP-001's last
 * part) and the purple pin's colour value (it is checked as "not orange").
 * The operator's assign goes to one of the two automation drivers (never
 * another driver in the list, who may be on a long-running trip), through
 * the "not ready" confirm when it has no shuttle, as in PM-ASG-001; no trip
 * is started.
 */

const baseUrl = getBaseUrl();
const ROUTE = PICKME_TEMP_SCHEDULE_ROUTE.routeId;
const NOTE = "QA-PM map pin test (no phone), cancelled by the test";

type Row = Record<string, unknown>;

/** The pin a stop should show, from the server's open requests there (pickme-map.js renderPins / stopSummary). */
function expectedPin(stopName: string, rows: Row[]): { title: string; count: string; waiting: number; assigned: number } {
  const waiting = rows.filter((r) => r.status === "pending").length;
  const assigned = rows.filter((r) => r.status === "accepted").length;
  const riders = rows.reduce((sum, r) => sum + (Number(r.rider_count) || 1), 0);
  const routes = new Set(rows.map((r) => String(r.route_id))).size;
  const parts = [
    waiting ? `${waiting} ${waiting === 1 ? "request needs" : "requests need"} a driver` : "",
    assigned ? `${assigned} assigned` : "",
  ].filter(Boolean);
  const total = waiting + assigned;
  return {
    title: `${stopName} · ${parts.join(" · ")} · ${riders} rider${riders === 1 ? "" : "s"}${routes > 1 ? ` · ${routes} routes` : ""}`,
    count: total > 9 ? "9+" : String(total),
    waiting,
    assigned,
  };
}

async function openAt(pickmeApi: PickmeApi, stopId: number): Promise<Row[]> {
  return ((await pickmeApi.requests()).data.today as Row[]).filter(
    (r) => (r.status === "pending" || r.status === "accepted") && String(r.stop_id) === String(stopId),
  );
}

/** The pin and what the server says it should be, read together (for expect.poll). */
async function pinVsServer(map: FrPickmeMap, pickmeApi: PickmeApi, stop: { stop_id: number; name: string }) {
  const expected = expectedPin(stop.name, await openAt(pickmeApi, stop.stop_id));
  const pin = await map.pin(stop.name);
  return { pin, expected };
}

function colours(pin: PickmeStopPin | undefined): string {
  if (!pin) return "no pin";
  const orange = pin.fills.includes(PICKME_PIN_ORANGE);
  const other = pin.fills.some((f) => f !== PICKME_PIN_ORANGE);
  return orange && other ? "split" : orange ? "orange" : other ? "purple" : "none";
}

test.describe("Pick Me stop pins on the map (writes, staging only) @fr-pickme @operator @crud", () => {
  test.use({ pickmeRequired: true, pickmeRole: "operator" });
  test.describe.configure({ mode: "serial", retries: 0, timeout: 8 * 60 * 1000 });
  test.skip(envName() !== "staging", "Creates Pick Me requests: staging only");

  let riders: PickmeRiderApi[] = [];
  let contexts: APIRequestContext[] = [];
  let route: PickmeCreateRoute | undefined;

  async function ask(playwright: { request: { newContext(): Promise<APIRequestContext> } }, stopId: number, name: string, seats: number): Promise<string> {
    const context = await playwright.request.newContext();
    contexts.push(context);
    const rider = await PickmeRiderApi.guest(context, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-pmpins-${riders.length}-${Date.now().toString(36)}`);
    riders.push(rider);
    const answer = await rider.create({ route_id: ROUTE, stop_id: stopId, requested_capacity: seats, rider_name: name, rider_phone: noPhonePlaceholder(), note: NOTE });
    expect(answer.code, answer.message).toBe(200);
    return String(answer.response.uid);
  }

  test.beforeEach(async ({ page, pickmeApi }) => {
    riders = [];
    contexts = [];
    route = ((await pickmeApi.createOptions()).data?.routes ?? []).find((r) => r.route_id === ROUTE);
    test.skip(!route || route.stops.length < 2, "The unscheduled route needs two on-demand stops");
    const open = await pickmeApi.availability(ROUTE);
    test.skip(!open.data?.open, `The route doesn't take requests now: ${JSON.stringify(open.data)}`);
    await new FrPickmeMap(page).recordMarkers();
  });

  test.afterEach(async ({ pickmeApi }, testInfo) => {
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
    if (uids.length) {
      const left = ((await pickmeApi.requests()).data.today as Row[]).filter((r) => r.bucket === "active" && uids.includes(String(r.uid)));
      expect.soft(left, "none of ours still active").toEqual([]);
    }
    testInfo.annotations.push({ type: "restored", description: `${lines.length} request(s): ${lines.filter((l) => !l.endsWith(": cancelled")).join("; ") || "all cancelled"}` });
    for (const context of contexts) await context.dispose();
    if (errors.length) throw new Error(`Cleanup failed: ${errors.join("; ")}`);
  });

  test("PM-MAP-001 / MAP-003 / MAP-006: one pin per stop with the open-request count, orange → split once one is assigned; the stop card pages through its requests oldest first; an assigned request's card shows its driver @regression", async ({
    page,
    playwright,
    frDashboardPage,
    pickmeApi,
    pickmeLive,
    requestsPopup: popup,
  }) => {
    const map = new FrPickmeMap(page);
    const [stopA, stopB] = route!.stops;
    const names = ["QA PM Pin A1", "QA PM Pin A2", "QA PM Pin A3"];
    const uids: string[] = [];
    await test.step(`three riders ask at "${stopA.name}" (1, 2 and 3 seats), one at "${stopB.name}", a little over a second apart`, async () => {
      for (let i = 0; i < names.length; i++) {
        uids.push(await ask(playwright, stopA.stop_id, names[i], i + 1));
        await page.waitForTimeout(1_200);
      }
      await ask(playwright, stopB.stop_id, "QA PM Pin B1", 1);
    });

    await frDashboardPage.goto(baseUrl);

    await test.step("MAP-001: each stop has one pin; its bubble count, colour and title match the server's open requests there", async () => {
      for (const stop of [stopA, stopB]) {
        // Live updates (ours, or other people's) can land between the two reads: wait until they agree.
        await expect
          .poll(async () => {
            const { pin, expected } = await pinVsServer(map, pickmeApi, stop);
            return pin?.title === expected.title && pin?.count === expected.count;
          }, { timeout: 90_000, message: `the pin at ${stop.name} matches the server` })
          .toBe(true);
        const { pin, expected } = await pinVsServer(map, pickmeApi, stop);
        expect(pin, `a pin at ${stop.name}`).toBeDefined();
        expect(pin!.title).toBe(expected.title);
        expect(pin!.count).toBe(expected.count);
        expect(colours(pin), "all waiting → orange").toBe(expected.assigned ? "split" : "orange");
        expect((await map.pins()).filter((p) => p.title.startsWith(`${stop.name} · `)), "one pin per stop").toHaveLength(1);
        expect(pin!.lat).toBeCloseTo(Number(stop.latitude), 4);
        expect(pin!.lng).toBeCloseTo(Number(stop.longitude), 4);
      }
    });

    await test.step("clicking the pin opens the stop card: stop, route, the same count, and our three requests oldest first", async () => {
      await map.clickPin(stopA.name);
      await expect(map.openCard.locator(".pm-card-title")).toHaveText(stopA.name, { timeout: TIMEOUTS.ACTION });
      await expect(map.openCard.locator(".pm-head-sub")).toHaveText(route!.route_name);
      const expected = expectedPin(stopA.name, await openAt(pickmeApi, stopA.stop_id));
      await expect(map.openCard.locator(".pm-hchip-main")).toHaveText(`${expected.waiting} ${expected.waiting === 1 ? "request needs" : "requests need"} a driver`);
      const titles = await map.stopListRows.locator(".pm-sl-title").allInnerTexts();
      expect(titles.filter((t) => names.includes(t.trim())).map((t) => t.trim()), "ours, oldest first").toEqual(names);
      for (let i = 0; i < names.length; i++) await expect(map.stopListRow(names[i]).locator(".pm-sl-riders")).toHaveText(`${i + 1} Rider${i ? "s" : ""}`);
    });

    await test.step("MAP-003: opening the oldest of ours shows \"Request k of K at this stop\"; › and ‹ step through ours in order", async () => {
      const total = await map.stopListRows.count();
      const first = (await map.stopListRows.locator(".pm-sl-title").allInnerTexts()).map((t) => t.trim()).indexOf(names[0]) + 1;
      await map.stopListRow(names[0]).click();
      const reads = async () => ({ text: (await map.pagerText.innerText()).trim(), card: await map.openCard.innerText() });
      await expect(map.pagerText).toHaveText(`Request ${first} of ${total} at this stop`, { timeout: TIMEOUTS.ACTION });
      expect((await reads()).card).toContain(names[0]);
      if (first === 1) await expect(map.pagerPrev).toBeDisabled();
      for (let i = 1; i < names.length; i++) {
        await map.pagerNext.click();
        await expect(map.pagerText).toHaveText(`Request ${first + i} of ${total} at this stop`);
        await expect(map.openCard).toContainText(names[i]);
      }
      if (first + names.length - 1 === total) await expect(map.pagerNext).toBeDisabled();
      await map.pagerPrev.click();
      await expect(map.pagerText).toHaveText(`Request ${first + names.length - 2} of ${total} at this stop`);
      await expect(map.openCard).toContainText(names[names.length - 2]);
      await map.openCard.locator(".pm-x").first().click();
      await expect(map.openCard).toHaveCount(0);
    });

    let driverName = "";
    await test.step("the operator assigns the oldest of ours (a driver without a shuttle, through the page's \"not ready\" warning dialog)", async () => {
      await popup.openAndFind(uids[0]);
      await popup.openAssign(uids[0]);
      // Only our automation drivers: other drivers in the list can be on someone else's long-running trip.
      const ours = pickmeLive.drivers.map((d) => d.name);
      const row = popup.driverRows.filter({ has: page.locator(".driver-name", { hasText: new RegExp(`^\\s*(${ours.join("|")})\\s*$`) }) }).first();
      await expect(row, `one of our drivers (${ours.join(", ")}) is offered`).toBeVisible();
      driverName = ((await row.locator(".driver-name").textContent()) ?? "").trim();
      await row.locator(".driver-name").click();
      const action = page.waitForResponse((r) => r.request().method() === "POST" && /\/driver\/api\/v1\/pickme-action\b/.test(r.url()), { timeout: TIMEOUTS.NAVIGATION });
      await popup.assignConfirmButton.click();
      // Not ready (e.g. no shuttle): the page's own dialog asks first (since 2026-12-08; it replaced window.confirm).
      if (await popup.assignAnywayButton.isVisible({ timeout: 5_000 }).catch(() => false)) await popup.assignAnywayButton.click();
      const answer = await (await action).json();
      expect(answer.code, JSON.stringify(answer)).toBe(200);
      await expect(popup.card(uids[0])).toHaveAttribute("data-status", "accepted", { timeout: TIMEOUTS.NAVIGATION });
      await page.keyboard.press("Escape");
    });

    await test.step("MAP-001: the stop's pin turns split (orange and another colour), same count, its title now says 1 assigned", async () => {
      await expect
        .poll(async () => {
          const { pin, expected } = await pinVsServer(map, pickmeApi, stopA);
          return pin && pin.title === expected.title && pin.count === expected.count && colours(pin) === (expected.waiting ? "split" : "purple") && expected.assigned >= 1;
        }, { timeout: 90_000, message: "the pin shows the assigned request" })
        .toBe(true);
      expect((await map.pin(stopA.name))!.title).toContain("1 assigned");
    });

    await test.step("MAP-006: the assigned request's card (from the pin) shows its progress and driver, with no Assign", async () => {
      await map.clickPin(stopA.name);
      await expect(map.openCard.locator(".pm-card-title")).toHaveText(stopA.name, { timeout: TIMEOUTS.ACTION });
      const row = map.stopListRow(names[0]);
      await expect(row.locator(".pm-sl-status")).not.toHaveText("Waiting for a driver");
      await row.click();
      await expect(map.openCard.locator(".pm-closed .pm-pill")).toBeVisible({ timeout: TIMEOUTS.ACTION });
      await expect(map.openCard.locator(".pm-closed .pm-pill")).not.toHaveText(/waiting for a driver/i);
      await expect(map.openCard.locator(".pm-ic-driver")).toHaveText(driverName);
      await expect(map.openCard.getByRole("button", { name: /^ASSIGN/ })).toHaveCount(0);
    });
  });

  test("PM-MAP-013: ten or more open requests at one stop: the bubble shows \"9+\" while the title, stop card and pager give the real number @regression @edge", async ({
    page,
    playwright,
    frDashboardPage,
    pickmeApi,
  }) => {
    const map = new FrPickmeMap(page);
    const stop = route!.stops[1];
    const already = (await openAt(pickmeApi, stop.stop_id)).length;
    const add = Math.max(1, 10 - already);
    await test.step(`${add} riders ask at "${stop.name}" (${already} already open there), a little over a second apart`, async () => {
      for (let i = 0; i < add; i++) {
        await ask(playwright, stop.stop_id, `QA PM Many ${String(i + 1).padStart(2, "0")}`, 1);
        await page.waitForTimeout(1_200);
      }
    });

    await frDashboardPage.goto(baseUrl);
    await test.step("the bubble says \"9+\"; the title gives the real count", async () => {
      await expect
        .poll(async () => {
          const { pin, expected } = await pinVsServer(map, pickmeApi, stop);
          return pin?.title === expected.title && pin?.count === expected.count;
        }, { timeout: 90_000, message: "the pin matches the server" })
        .toBe(true);
      const { pin, expected } = await pinVsServer(map, pickmeApi, stop);
      expect(expected.waiting + expected.assigned).toBeGreaterThanOrEqual(10);
      expect(pin!.count).toBe("9+");
      expect(pin!.title).toContain(`${expected.waiting} requests need a driver`);
    });
    await test.step("the stop card and its pager give the real number", async () => {
      await map.clickPin(stop.name);
      const open = (await openAt(pickmeApi, stop.stop_id)).filter((r) => r.status === "pending").length;
      await expect(map.openCard.locator(".pm-hchip-main")).toHaveText(`${open} requests need a driver`, { timeout: TIMEOUTS.ACTION });
      await expect(map.stopListRows).toHaveCount(open);
      await map.stopListRows.first().click();
      await expect(map.pagerText).toHaveText(`Request 1 of ${open} at this stop`, { timeout: TIMEOUTS.ACTION });
    });
  });
});
