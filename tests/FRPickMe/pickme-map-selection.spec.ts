import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-live-fixtures";
import { envName, getBaseUrl, PICKME_ORG, PICKME_RIDER_HOSTS, PICKME_TEMP_SCHEDULE_ROUTE } from "./fixtures/pickme-test-data";
import { TIMEOUTS } from "../../constants";
import { noPhonePlaceholder, PickmeRiderApi, type PickmeCreateRoute } from "../../pages/FRPickMe";
import { FrPickmeMap } from "../../pages/FRPickMe/fr-pickme-map.page";

/**
 * Choosing a driver for a Pick Me request on the map (plan PM-MAP-004,
 * MAP-005, MAP-007). Staging only, writes: requests with NO phone on the
 * unscheduled route 2500, each cancelled by its rider afterwards. Nothing is
 * assigned by the operator: every pickme-action call is aborted.
 *
 * - PM-MAP-004 (no driver API): the request card shows the first three
 *   drivers; "View all drivers (N)" (above three) opens the rest under them in
 *   the same card and turns into "Show fewer" (TMSLive 27fe4c630e, 2026-12-08;
 *   before, the card turned into a separate "All drivers" panel). Picking a
 *   driver marks its row and names them on ASSIGN; Show fewer keeps the pick
 *   (it takes the third place); ✕ and Esc close the card.
 * - PM-MAP-005 (driver API: driver 1 holds a shuttle, no trip): choosing
 *   that driver draws the blue selection ring on its shuttle and a preview
 *   label with the shuttle's name; choosing a driver without a shuttle takes
 *   the ring away. With no trip there is no preview line (pickme-map.js
 *   showPreview: "Not on a trip: no line").
 * - PM-MAP-007 keyboard (driver API): once driver 1 accepts, the shuttle's
 *   card in the left list shows the Pick Me line; Enter and Space on it open
 *   the request on the map. (The mouse click is covered by
 *   pickme-trip-ignition.spec.ts.)
 *
 * The ring is a google.maps.Marker read through FrPickmeMap.recordMarkers.
 */

const baseUrl = getBaseUrl();
const ROUTE = PICKME_TEMP_SCHEDULE_ROUTE.routeId;
const NOTE = "QA-PM map selection test (no phone), cancelled by the test";
const PICKME_ACTION = /\/driver\/api\/v1\/pickme-action\b/;
const RING_BLUE_NOT = "#7E73F6"; // the purple of the Pick Me lines; the selection ring is the dashboard's blue

/** Open our request's card from its stop pin (through the stop list when other requests share the stop). */
async function openOurRequest(page: Page, map: FrPickmeMap, stopName: string, riderName: string): Promise<void> {
  await expect(async () => {
    await map.clickPin(stopName);
    await expect(map.card).toBeVisible({ timeout: 5_000 });
  }, "the pin opens the map card").toPass({ timeout: 60_000 });
  if ((await map.card.getAttribute("data-kind")) === "stop") await map.stopListRow(riderName).click();
  await expect(map.card).toHaveAttribute("data-kind", "request", { timeout: TIMEOUTS.ACTION });
  await expect(map.card).toContainText(riderName);
  // The drivers load after the card opens ("Finding drivers…").
  await expect(map.card.locator(".pm-see-all")).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
}

test.describe("Pick Me map: choosing a driver (writes, staging only) @fr-pickme @operator @crud", () => {
  test.use({ pickmeRequired: true, pickmeRole: "operator" });
  test.describe.configure({ mode: "serial", retries: 0, timeout: 6 * 60 * 1000 });
  test.skip(envName() !== "staging", "Creates Pick Me requests: staging only");

  let rider: PickmeRiderApi | undefined;
  let context: APIRequestContext | undefined;
  let route: PickmeCreateRoute | undefined;
  let actions: string[] = [];

  async function ask(playwright: { request: { newContext(): Promise<APIRequestContext> } }, stopId: number, name: string): Promise<string> {
    context = await playwright.request.newContext();
    rider = await PickmeRiderApi.guest(context, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-pmsel-${Date.now().toString(36)}`);
    const answer = await rider.create({ route_id: ROUTE, stop_id: stopId, requested_capacity: 1, rider_name: name, rider_phone: noPhonePlaceholder(), note: NOTE });
    expect(answer.code, answer.message).toBe(200);
    return String(answer.response.uid);
  }

  test.beforeEach(async ({ page, pickmeApi }) => {
    rider = undefined;
    context = undefined;
    actions = [];
    route = ((await pickmeApi.createOptions()).data?.routes ?? []).find((r) => r.route_id === ROUTE);
    test.skip(!route || route.stops.length === 0, "The unscheduled route has no on-demand stop");
    const open = await pickmeApi.availability(ROUTE);
    test.skip(!open.data?.open, `The route doesn't take requests now: ${JSON.stringify(open.data)}`);
    await new FrPickmeMap(page).recordMarkers();
    await page.route(PICKME_ACTION, (r) => {
      actions.push(r.request().postData() ?? "");
      return r.abort();
    });
  });

  test.afterEach(async ({ page, pickmeApi }, testInfo) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    let lines: string[] = [];
    try {
      lines = rider ? await rider.cancelEverythingCreated() : [];
      const uids = rider?.created.map((c) => c.uid) ?? [];
      if (uids.length) {
        const left = ((await pickmeApi.requests()).data.today as Record<string, unknown>[]).filter((r) => r.bucket === "active" && uids.includes(String(r.uid)));
        expect.soft(left, "none of ours still active").toEqual([]);
      }
    } finally {
      testInfo.annotations.push({ type: "restored", description: lines.join("; ") || "nothing created" });
      await context?.dispose();
    }
  });

  test("PM-MAP-004: View all drivers opens the rest of the list in the card; a pick is kept through Show fewer; ✕ and Esc close it; nothing is assigned @regression", async ({
    page,
    playwright,
    frDashboardPage,
  }) => {
    const map = new FrPickmeMap(page);
    const stop = route!.stops[0];
    const name = "QA PM Panel";
    await ask(playwright, stop.stop_id, name);
    await frDashboardPage.goto(baseUrl);
    await openOurRequest(page, map, stop.name, name);

    // Since TMSLive 27fe4c630e (2026-12-08) "View all drivers (N)" opens the rest of the list under the first
    // three, in the same request card (shown only above three drivers); the separate "All drivers" panel is gone.
    const cands = map.card.locator(".pm-cand");
    const seeAll = map.card.locator(".pm-see-all");
    let chosen = "";
    let n = 0;
    await test.step("\"View all drivers (N)\" opens every driver in the card: still the request card, N rows, the link turns to Show fewer", async () => {
      await expect(cands.first()).toBeVisible({ timeout: TIMEOUTS.ACTION });
      test.skip((await seeAll.count()) === 0, `Only ${await cands.count()} drivers: "View all drivers" shows above three`);
      n = Number(((await seeAll.textContent()) ?? "").replace(/\D/g, ""));
      expect(n, "more than three drivers offered").toBeGreaterThan(3);
      await expect(cands).toHaveCount(3);
      await seeAll.click();
      await expect(map.card).toHaveAttribute("data-kind", "request");
      await expect(cands).toHaveCount(n, { timeout: TIMEOUTS.ACTION });
      await expect(map.card.locator(".pm-card-body")).toHaveClass(/pm-body-more/);
      await expect(seeAll).toHaveText(/^Show fewer/);
      await expect(map.card).toContainText(name);
    });

    await test.step("picking the last driver marks only that row and names them on ASSIGN", async () => {
      const row = cands.last();
      chosen = String(await row.getAttribute("data-driver"));
      await row.click();
      await expect(map.card.locator(`.pm-cand[data-driver="${chosen}"]`)).toHaveClass(/pm-cand-on/);
      await expect(map.card.locator(".pm-cand-on")).toHaveCount(1);
      await expect(map.card.locator(".pm-assign")).toHaveText(/^ASSIGN \S+/);
      await expect(map.card.locator(".pm-assign")).toBeEnabled();
      await expect(map.card.locator(".pm-dismiss")).toHaveText("REJECT");
    });

    await test.step("Show fewer keeps the pick: three rows, the chosen driver among them; View all again, still chosen", async () => {
      await seeAll.click();
      await expect(cands).toHaveCount(3);
      await expect(map.card.locator(`.pm-cand[data-driver="${chosen}"]`), "the chosen driver takes the third place").toHaveClass(/pm-cand-on/);
      await expect(map.card.locator(".pm-assign")).toHaveText(/^ASSIGN \S+/);
      await seeAll.click();
      await expect(cands).toHaveCount(n, { timeout: TIMEOUTS.ACTION });
      await expect(map.card.locator(`.pm-cand[data-driver="${chosen}"]`), "still chosen in the full list").toHaveClass(/pm-cand-on/);
    });

    await test.step("✕ closes the card", async () => {
      await map.card.locator(".pm-x").first().click();
      await expect(map.card).toBeHidden();
    });

    await test.step("Esc closes the card with the full list open", async () => {
      await openOurRequest(page, map, stop.name, name);
      await seeAll.click();
      await expect(cands).toHaveCount(n, { timeout: TIMEOUTS.ACTION });
      // Keyboard focus in the card, as after the operator's last click there. A Google info window the
      // dashboard opens for a live shuttle takes focus and keeps Esc to itself.
      await map.card.locator(".pm-card-title").first().click();
      await page.keyboard.press("Escape");
      await expect(map.card).toBeHidden();
    });
    expect(actions, "nothing was assigned").toEqual([]);
  });

  test("PM-MAP-005 / MAP-007: choosing a driver who holds a shuttle rings that shuttle with a preview label (no line without a trip); once the driver accepts, Enter and Space on the shuttle card's Pick Me line open the request @regression @e2e", async ({
    page,
    playwright,
    frDashboardPage,
    pickmeDrivers,
  }) => {
    const map = new FrPickmeMap(page);
    const [driver] = pickmeDrivers;
    const stop = route!.stops[0];
    const name = "QA PM Ring";
    const shuttle = await driver.holdShuttle();
    await expect.poll(() => driver.heldShuttle(), { timeout: 60_000, message: "the driver server shows the shuttle as held" }).toBeGreaterThan(0);
    const uid = await ask(playwright, stop.stop_id, name);

    await frDashboardPage.goto(baseUrl);
    // The shuttle list and its markers arrive a few seconds after the page is ready.
    let at: { lat: number; lng: number } | null = null;
    await expect
      .poll(async () => (at = await map.shuttlePosition(shuttle)) !== null, { timeout: 45_000, message: `${shuttle} drawn on the map` })
      .toBe(true)
      .catch(() => undefined);
    if (!at) {
      // Seen in CI (GitHub runners): the left list has the shuttles but none gets a map position. The ring
      // can't be checked then; the keyboard part (MAP-007) below doesn't need a position and still runs.
      const cards = await page.evaluate(() =>
        Array.from(document.querySelectorAll('[id^="trackerids"]')).map((el) => {
          const marker = (window as unknown as { markerArray?: Record<string, { getPosition?(): { toUrlValue(): string } | undefined }> }).markerArray?.[el.id.replace("trackerids", "")];
          return `"${(el.querySelector(".shuttlefocus")?.textContent ?? "").trim()}" ${marker?.getPosition?.()?.toUrlValue() ?? "no position"}`;
        }),
      );
      const note = `${shuttle} has no map position after 45 s. Shuttles: ${cards.join(" | ") || "none"}`;
      test.info().annotations.push({ type: "PM-MAP-005 not checked", description: note });
      console.log(`PM-MAP-005 not checked: ${note}`);
    } else {
      await openOurRequest(page, map, stop.name, name);
      if (await map.card.locator(".pm-see-all").count()) await map.card.locator(".pm-see-all").click();
      const mine = map.card.locator(".pm-cand").filter({ hasText: driver.account.name });
      await expect(mine).toHaveCount(1);

      await test.step(`MAP-005: choosing ${driver.account.name} rings ${shuttle} on the map and labels it; no Pick Me line (no trip)`, async () => {
        await mine.click();
        await expect.poll(async () => (await map.rings()).length, { timeout: TIMEOUTS.ACTION, message: "one ring" }).toBe(1);
        // The shuttles report live and move; the ring follows its shuttle, so compare the two read together.
        const apart = async () => {
          const [ring] = await map.rings();
          const now = await map.shuttlePosition(shuttle);
          if (!ring || !now) return Infinity;
          const dLat = (ring.lat - now.lat) * 111_320;
          const dLng = (ring.lng - now.lng) * 111_320 * Math.cos((now.lat * Math.PI) / 180);
          return Math.round(Math.hypot(dLat, dLng));
        };
        await expect.poll(apart, { timeout: TIMEOUTS.ACTION, message: `the ring sits on ${shuttle} (metres apart)` }).toBeLessThan(100);
        const [ring] = await map.rings();
        expect(ring.colour).not.toBe(RING_BLUE_NOT);
        expect(ring.dashed, "a solid ring for the chosen driver").toBe(false);
        await expect(page.locator(".pm-chip-preview").filter({ hasText: shuttle })).toHaveCount(1, { timeout: TIMEOUTS.ACTION });
      });

      await test.step("MAP-005: choosing a driver without a shuttle takes the ring away", async () => {
        const other = map.card.locator(".pm-cand").filter({ hasNotText: driver.account.name }).filter({ hasText: "No shuttle" }).first();
        if (await other.count()) {
          await other.click();
          await expect.poll(async () => (await map.rings()).length, { timeout: TIMEOUTS.ACTION }).toBe(0);
          await expect(page.locator(".pm-chip-preview").filter({ hasText: shuttle })).toHaveCount(0);
        } else {
          test.info().annotations.push({ type: "note", description: "No other driver without a shuttle to switch to" });
        }
        await page.keyboard.press("Escape");
        await expect(map.card).toBeHidden();
      });
    }

    await test.step("the driver accepts (driver API); the shuttle card's Pick Me line appears", async () => {
      await expect.poll(async () => (await driver.findRequest(ROUTE, uid))?.status, { timeout: 60_000, message: "offered to the driver" }).toBe("pending");
      const accepted = await driver.accept(uid);
      expect(accepted.code, accepted.message).toBe(200);
    });

    const line = page.locator(".pickme-card-slot .pickme-eta-wrap[data-request]").filter({ hasText: name });
    await test.step("MAP-007: Enter on the Pick Me line opens the request on the map", async () => {
      await expect(line).toBeVisible({ timeout: 45_000 });
      await expect(line).toHaveAttribute("role", "button");
      await expect(line).toHaveAttribute("tabindex", "0");
      await line.focus();
      await page.keyboard.press("Enter");
      await expect(map.card).toHaveAttribute("data-kind", "request", { timeout: TIMEOUTS.ACTION });
      await expect(map.card).toContainText(name);
      // Closed with ✕: focus is still on the shuttle card's line, and Esc goes to whatever has focus (MAP-004 checks Esc).
      await map.card.locator(".pm-x").first().click();
      await expect(map.card).toBeHidden();
    });
    await test.step("MAP-007: Space does the same", async () => {
      await line.focus();
      await page.keyboard.press(" ");
      await expect(map.card).toHaveAttribute("data-kind", "request", { timeout: TIMEOUTS.ACTION });
      await expect(map.card).toContainText(name);
    });
    expect(actions, "the operator assigned nothing").toEqual([]);
  });
});
