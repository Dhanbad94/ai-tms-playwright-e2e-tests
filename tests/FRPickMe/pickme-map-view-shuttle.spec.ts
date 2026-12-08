import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-live-fixtures";
import { envName, getBaseUrl, PICKME_ORG, PICKME_RIDER_HOSTS, PICKME_TEMP_SCHEDULE_ROUTE } from "./fixtures/pickme-test-data";
import { TIMEOUTS } from "../../constants";
import { noPhonePlaceholder, PickmeRiderApi, type PickmeCreateRoute } from "../../pages/FRPickMe";
import { FrPickmeMap } from "../../pages/FRPickMe/fr-pickme-map.page";

/**
 * "View shuttle" on an accepted Pick Me request (plan PM-MAP-006, the part
 * pickme-map-pins.spec.ts leaves out). Staging only, writes, driver API:
 * driver 1 picks a free shuttle (no trip) and accepts a request with NO
 * phone on the unscheduled route 2500; the rider cancels it afterwards and
 * the driver gives the shuttle back (fixture clean-up).
 *
 * pickme-map.js: an accepted request's card shows the driver and, when the
 * driver holds a shuttle that is on the map, that shuttle's name and a
 * "View shuttle" button (holderVin: before a run, the driver's own shuttle).
 * The button closes the card, brings the map to the shuttle (the dashboard's
 * focusMap for a reporting shuttle, a pan otherwise) and opens the shuttle's
 * card: its name, "Not on a trip", and the Pick Me request it holds with the
 * pickup stop. Once the driver gives the shuttle back, the request's card
 * shows neither the shuttle nor the button.
 *
 * The operator assigns nothing: every pickme-action from the page is aborted.
 */

const baseUrl = getBaseUrl();
const ROUTE = PICKME_TEMP_SCHEDULE_ROUTE.routeId;
const NOTE = "QA-PM view shuttle test (no phone), cancelled by the test";
const PICKME_ACTION = /\/driver\/api\/v1\/pickme-action\b/;

/** Metres between two points (equirectangular; fine at these distances). */
function metres(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const x = (b.lng - a.lng) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.sqrt(x * x + y * y) * 6_371_000;
}

test.describe("Pick Me map: View shuttle on an accepted request (writes, staging only) @fr-pickme @operator @crud", () => {
  test.use({ pickmeRequired: true, pickmeRole: "operator" });
  test.describe.configure({ mode: "serial", retries: 0, timeout: 8 * 60 * 1000 });
  test.skip(envName() !== "staging", "Creates Pick Me requests and uses the driver API: staging only");

  let rider: PickmeRiderApi | undefined;
  let context: APIRequestContext | undefined;
  let route: PickmeCreateRoute | undefined;
  let actions: string[] = [];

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

  test("PM-MAP-006: an accepted request's card names the driver's shuttle and \"View shuttle\" brings the map to it and opens its card with the request; with the shuttle given back, neither shows @regression @e2e", async ({
    page,
    playwright,
    frDashboardPage,
    pickmeDrivers,
    pickmeLive,
  }) => {
    const map = new FrPickmeMap(page);
    const [driver] = pickmeDrivers;
    const driverName = pickmeLive.drivers[0].name;
    const stop = route!.stops[0];
    const name = "QA PM View Shuttle";

    const shuttle = await test.step("driver 1 picks a free shuttle (no trip)", async () => {
      const picked = await driver.holdShuttle();
      await expect.poll(() => driver.heldShuttle(), { timeout: 60_000, message: "the driver server shows the shuttle as held" }).toBeGreaterThan(0);
      return picked;
    });

    const uid = await test.step(`a rider asks at "${stop.name}" (no phone) and driver 1 accepts`, async () => {
      context = await playwright.request.newContext();
      rider = await PickmeRiderApi.guest(context, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-pmview-${Date.now().toString(36)}`);
      const answer = await rider.create({ route_id: ROUTE, stop_id: stop.stop_id, requested_capacity: 1, rider_name: name, rider_phone: noPhonePlaceholder(), note: NOTE });
      expect(answer.code, answer.message).toBe(200);
      const id = String(answer.response.uid);
      await expect.poll(async () => (await driver.findRequest(ROUTE, id))?.status, { timeout: 60_000, message: "offered to the driver" }).toBe("pending");
      const accepted = await driver.accept(id);
      expect(accepted.code, accepted.message).toBe(200);
      return id;
    });
    void uid;

    await frDashboardPage.goto(baseUrl);
    await expect.poll(() => map.shuttlePosition(shuttle), { timeout: 45_000, message: `${shuttle} is drawn on the map` }).not.toBeNull();

    /** Our accepted request's card, opened from its stop pin (through the stop list when the stop has others). */
    const openAccepted = async () => {
      await expect(async () => {
        await page.keyboard.press("Escape");
        await map.clickPin(stop.name);
        await expect(map.card).toBeVisible({ timeout: 5_000 });
        if ((await map.card.getAttribute("data-kind")) === "stop") await map.stopListRow(name).click();
        await expect(map.card.locator(".pm-closed .pm-pill")).toBeVisible({ timeout: 5_000 });
        await expect(map.card).toContainText(name, { timeout: 1_000 });
      }, "our accepted request's card opens from the pin").toPass({ timeout: 90_000 });
    };

    await test.step("the accepted card shows the driver, the shuttle's name and \"View shuttle\"", async () => {
      await openAccepted();
      await expect(map.card.locator(".pm-ic-driver")).toHaveText(driverName);
      await expect(map.card.locator(".pm-ic-bus")).toHaveText(shuttle);
      await expect(map.card.getByRole("button", { name: "View shuttle" })).toBeVisible();
      await expect(map.card.getByRole("button", { name: /^ASSIGN/ })).toHaveCount(0);
    });

    await test.step("View shuttle: the request card closes, the map comes to the shuttle, and the shuttle's card opens with our request and its pickup stop", async () => {
      // Move the map away first, so coming back to the shuttle is visible.
      await page.evaluate(() => {
        const m = (window as unknown as { map: { setCenter(p: { lat: number; lng: number }): void } }).map;
        m.setCenter({ lat: 28.7041, lng: 77.1025 });
      });
      await map.card.getByRole("button", { name: "View shuttle" }).click();
      await expect(map.card).toHaveAttribute("data-kind", "shuttle", { timeout: TIMEOUTS.NAVIGATION });
      await expect(map.card.locator(".pm-card-title")).toHaveText(shuttle);
      await expect(map.card.locator(".pm-head-sub")).toHaveText("Not on a trip");
      const held = map.card.locator(".pm-sl-row");
      await expect(held).toHaveCount(1);
      await expect(held.locator(".pickme-tag")).toHaveText("Pick Me");
      await expect(held.locator(".pm-sl-pickup")).toHaveText(`Pickup at ${stop.name}`);
      await expect(held.locator(".pm-sl-riders")).toHaveText("1 Rider");
      await expect
        .poll(
          async () => {
            const [centre, at] = [await map.mapCenter(), await map.shuttlePosition(shuttle)];
            return centre && at ? Math.round(metres(centre, at)) : -1;
          },
          { timeout: TIMEOUTS.NAVIGATION, message: "the map is centred on the shuttle (metres from it)" },
        )
        .toBeLessThan(150);
    });

    await test.step("the driver gives the shuttle back: the request's card no longer names a shuttle or offers View shuttle", async () => {
      await driver.releaseShuttle();
      await expect(async () => {
        await openAccepted();
        await expect(map.card.getByRole("button", { name: "View shuttle" })).toHaveCount(0, { timeout: 1_000 });
      }, "the card drops the shuttle once it is given back").toPass({ timeout: 120_000 });
      await expect(map.card.locator(".pm-ic-bus")).toHaveCount(0);
      await expect(map.card.locator(".pm-ic-driver")).toHaveText(driverName);
    });

    expect(actions, "the operator assigned nothing").toEqual([]);
  });
});
