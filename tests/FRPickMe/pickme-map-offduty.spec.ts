import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-live-fixtures";
import { envName, getBaseUrl, PICKME_ORG, PICKME_PERSISTENT_SCHEDULE, PICKME_RIDER_HOSTS, PICKME_TEMP_SCHEDULE_ROUTE } from "./fixtures/pickme-test-data";
import { noPhonePlaceholder, PickmeRiderApi, type PickmeCreateRoute } from "../../pages/FRPickMe";
import { FrPickmeMap } from "../../pages/FRPickMe/fr-pickme-map.page";

/**
 * Pick Me, choosing a driver by clicking their shuttle on the map (plan
 * PM-MAP-011). While "View all drivers" is open, a click on a driver's shuttle
 * picks that driver (pickme-map.js bindShuttleClicks → choose). A driver who
 * isn't ready gets a "Driver warning" with the reason.
 *
 * As built (tms-driver pickme_operator.js pickMeEligibleDrivers), only ONE kind
 * of driver is refused: one out on a trip of ANOTHER route. Off duty, signed
 * out and without a shuttle are all assignable by design, with a note.
 * - Driver 1 starts a trip on route 2500 (no requests on it). For a request on
 *   route 2499 it is "Unavailable": its shuttle click warns with the reason, and
 *   ASSIGN is refused ("Cannot assign", the same reason). The request stays
 *   pending with nobody on it.
 * - Driver 2 holds a free shuttle and goes off duty (the driver app's switch,
 *   POST /active-status). Its shuttle click warns "This driver is off duty." and
 *   picks it. ASSIGN isn't pressed: off duty is assignable by design.
 *
 * - Route 2499, its first on-demand stop: one no-phone request (nobody is
 *   texted), cancelled by its rider and read back.
 * - Pick Me Android Driver (TRIP-003's stale run on route 2499) is the list's
 *   preselected first driver. ASSIGN is pressed only once driver 1's row is the
 *   chosen one, so nothing is ever assigned to it.
 * - Cleanup: driver 2 is switched back on duty, driver 1's trip is ended, and
 *   both shuttles are given back ("restored" annotation).
 * - Staging only, @crud, one worker; uses the two automation drivers and route 2500.
 */

const baseUrl = getBaseUrl();
const ROUTE = PICKME_PERSISTENT_SCHEDULE.routeId;
const OTHER = PICKME_TEMP_SCHEDULE_ROUTE;
const NAME = "QA PM Offduty";
const NOTE = "QA-PM shuttle click test (no phone), cancelled by the test";

/** Click a shuttle's map marker (the dashboard's markerArray), the way a mouse click on the map would. */
async function clickShuttle(page: Page, shuttleName: string): Promise<void> {
  const result = await page.evaluate((name) => {
    const card = Array.from(document.querySelectorAll('[id^="trackerids"]')).find((el) => (el.querySelector(".shuttlefocus")?.textContent ?? "").trim() === name);
    if (!card) return "not in the left list";
    const w = window as unknown as { markerArray?: Record<string, unknown>; google: { maps: { event: { trigger(target: unknown, name: string): void } } } };
    const marker = w.markerArray?.[card.id.replace("trackerids", "")];
    if (!marker) return "not on the map";
    w.google.maps.event.trigger(marker, "click");
    return "";
  }, shuttleName);
  if (result) throw new Error(`Shuttle "${shuttleName}" ${result}`);
}

test.use({ pickmeRequired: true, pickmeRole: "operator" });
test.describe.configure({ mode: "serial", retries: 0, timeout: 7 * 60 * 1000 });

test.describe("Pick Me — choosing a driver from the map @fr-pickme @operator @crud", () => {
  test.skip(envName() !== "staging", "Creates Pick Me requests and starts a trip: staging only");

  let rider: PickmeRiderApi | undefined;
  let context: APIRequestContext | undefined;
  let route: PickmeCreateRoute | undefined;

  test.beforeEach(async ({ page, pickmeApi }) => {
    rider = undefined;
    context = undefined;
    route = ((await pickmeApi.createOptions()).data?.routes ?? []).find((r) => r.route_id === ROUTE);
    test.skip(!route?.stops.length, `Route ${ROUTE} has no on-demand stop`);
    const open = await pickmeApi.availability(ROUTE);
    test.skip(!open.data?.open, `Route ${ROUTE} takes no requests now: ${JSON.stringify(open.data)}`);
    await new FrPickmeMap(page).recordMarkers();
  });

  test("PM-MAP-011: a shuttle click while choosing warns with the reason; a driver on another route's trip is refused on ASSIGN, an off-duty driver is picked (assignable by design) @regression @edge", async ({
    page,
    playwright,
    frDashboardPage,
    pickmeApi,
    pickmeDrivers,
  }, testInfo) => {
    const [busy, offDuty] = pickmeDrivers;
    const map = new FrPickmeMap(page);
    const stop = route!.stops[0];
    const toastTitle = page.locator(".toast-title:visible");
    const toastMessage = page.locator(".toast-message:visible");
    const chosenRow = page.locator(".pm-card .pm-panel-row-on");
    let offDutySet = false;

    try {
      const run = await test.step(`driver 1 starts a trip on ${OTHER.routeName} (route ${OTHER.routeId})`, () => busy.startTrip(OTHER.routeId, null, null));
      const offShuttle = await test.step("driver 2 holds a free shuttle and goes off duty", async () => {
        const name = await offDuty.holdShuttle();
        await offDuty.setOnDuty(false);
        offDutySet = true;
        return name;
      });
      testInfo.annotations.push({ type: "drivers", description: `driver 1 on a trip of route ${OTHER.routeId} with ${run.shuttleName}; driver 2 off duty with ${offShuttle}` });

      await test.step(`a rider asks at "${stop.name}" (no phone)`, async () => {
        context = await playwright.request.newContext();
        rider = await PickmeRiderApi.guest(context, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-pmoff-${Date.now().toString(36)}`);
        const answer = await rider.create({ route_id: ROUTE, stop_id: stop.stop_id, requested_capacity: 1, rider_name: NAME, rider_phone: noPhonePlaceholder(), note: NOTE });
        expect(answer.code, answer.message).toBe(200);
      });

      await frDashboardPage.goto(baseUrl);
      await expect.poll(async () => (await map.pin(stop.name))?.title ?? "", { timeout: 60_000, message: "our request's pin is on the map" }).toContain("1 request");
      await expect(map.banner, "the banner hides itself").toBeHidden({ timeout: 60_000 });
      await map.clickPin(stop.name);
      await page.locator(".pm-card .pm-see-all").click();
      await expect(page.locator(".pm-card .pm-panel-title")).toContainText("All drivers");
      const busyRow = page.locator(".pm-card .pm-panel-row").filter({ hasText: busy.account.name });
      const offRow = page.locator(".pm-card .pm-panel-row").filter({ hasText: offDuty.account.name });
      await expect(busyRow, "driver 1 is listed as unavailable, with why").toContainText(/unavailable/i);
      await expect(busyRow).toContainText(`running trip on ${OTHER.routeName}`);
      await expect(offRow, "driver 2 is listed off duty").toContainText(/off duty/i);

      await test.step(`click driver 2's shuttle (${offShuttle}): "Driver warning · This driver is off duty.", and driver 2 is picked`, async () => {
        await clickShuttle(page, offShuttle);
        await expect(toastTitle.last()).toHaveText("Driver warning");
        await expect(toastMessage.last()).toHaveText("This driver is off duty.");
        await expect(chosenRow, "driver 2's row is the chosen one").toContainText(offDuty.account.name);
        await expect(chosenRow.locator(".pm-assign"), "ASSIGN is offered: off duty is assignable by design").toBeVisible();
      });

      await test.step(`click driver 1's shuttle (${run.shuttleName}): a warning with the reason, and ASSIGN is refused with it`, async () => {
        await clickShuttle(page, run.shuttleName);
        await expect(toastMessage.last()).toContainText(`${busy.account.name} is on a running trip on ${OTHER.routeName}`);
        await expect(chosenRow, "driver 1's row is the chosen one").toContainText(busy.account.name);
        expect(await map.rings(), "a selection ring is drawn").not.toEqual([]);
        await chosenRow.locator(".pm-assign").click();
        await expect(toastTitle.last()).toHaveText("Cannot assign");
        await expect(toastMessage.last()).toContainText(`on a running trip on ${OTHER.routeName}`);
      });

      await test.step("the request is still pending, with nobody on it", async () => {
        const uid = rider!.created[0]!.uid;
        const row = ((await pickmeApi.requests()).data.today as Record<string, unknown>[]).find((r) => String(r.uid) === uid);
        expect({ status: row?.status, bucket: row?.bucket }).toEqual({ status: "pending", bucket: "active" });
        expect(row?.driver_name ?? null, "no driver").toBeFalsy();
      });
    } finally {
      const errors: string[] = [];
      const step = async (what: string, fn: () => Promise<unknown>) => {
        try {
          await fn();
        } catch (error) {
          errors.push(`${what}: ${(error as Error).message}`);
        }
      };
      if (offDutySet) await step("driver 2 back on duty", () => offDuty.setOnDuty(true));
      await step("rider cancels", async () => rider?.cancelEverythingCreated());
      await step("driver 1's trip ends", () => busy.finishOpenTrip(OTHER.routeId));
      await step("driver 1 gives the shuttle back", () => busy.releaseShuttle());
      await step("driver 2 gives the shuttle back", () => offDuty.releaseShuttle());
      const uids = rider?.created.map((c) => c.uid) ?? [];
      if (uids.length) {
        const left = ((await pickmeApi.requests()).data.today as Record<string, unknown>[]).filter((r) => r.bucket === "active" && uids.includes(String(r.uid)));
        if (left.length) errors.push(`still active: ${JSON.stringify(left.map((r) => r.uid))}`);
      }
      const held = { driver1: await busy.heldShuttle(), driver2: await offDuty.heldShuttle() };
      if (held.driver1 || held.driver2) errors.push(`shuttles still held: ${JSON.stringify(held)}`);
      testInfo.annotations.push({ type: "restored", description: `driver 2 on duty again: ${offDutySet}; trip ended; shuttles held ${JSON.stringify(held)}; ${uids.length} request(s) cancelled` });
      await context?.dispose();
      if (errors.length) throw new Error(`Cleanup failed: ${errors.join("; ")}`);
    }
  });
});
