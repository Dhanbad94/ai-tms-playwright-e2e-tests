import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-live-fixtures";
import { getBaseUrl, PICKME_ORG, PICKME_RIDER_HOSTS, PICKME_TEMP_SCHEDULE_ROUTE } from "./fixtures/pickme-test-data";
import { noPhonePlaceholder, PickmeRiderApi } from "../../pages/FRPickMe";
import { FrPickmeMap } from "../../pages/FRPickMe/fr-pickme-map.page";
import { PICKUP_STATUS, servedStops, StartedRun } from "../../pages/FRPickMe/pickme-driver-api";
import { isPickmeRequestOver } from "../../pages/FRPickMe/pickme-rider-seed";

/**
 * Pick Me, a shuttle that is NOT reporting (ignition off, no live frames) but
 * whose driver has a trip open (plan PM-TRIP-006). The dashboard's focusMap
 * refuses a shuttle that isn't running ("This shuttle is not running."). Pick Me
 * keys on the open run, not the engine: the shuttle's Pick Me card must say
 * "On trip", with no "not running" box (pickme-map.js selectShuttle /
 * renderShuttle).
 *
 * The automation drivers' shuttles send no GPS, so their left-list state is
 * never "Running"; the test checks that first and skips if a shuttle happens to
 * be reporting.
 *
 * Two ways the operator reaches the shuttle:
 * - "View shuttle" on the request's map card (Pick Me's own path);
 * - the shuttle's card in the left list (the dashboard's focusMap path).
 *
 * - Route 2500 (no schedule), on-demand stop 18617; a no-phone request (nobody is
 *   texted) that the automation driver accepts and serves on a REAL trip (driver
 *   API): picked up, trip ended. afterEach marks / requeues / cancels whatever is
 *   left and reads every request back.
 * - Staging only, @crud, one worker. The automation drivers are shared: never run
 *   two driver specs at the same time.
 */

const ROUTE = PICKME_TEMP_SCHEDULE_ROUTE;
const STOP = { id: 18617, name: "Udyog Marg Bridge" } as const;
const NOTE = "QA-PM ignition-off test (no phone), cancelled by the test";
const RIDER = "QA PM Ignition Off";
const NOT_RUNNING = "This shuttle is not running.";
/** Card updates arrive by socket, then a reload of pickmeRequests (1-20 s on staging). */
const LIVE_UPDATE = 45_000;

test.use({ pickmeRole: "operator" });
test.describe.configure({ mode: "serial", retries: 0, timeout: 6 * 60 * 1000 });

test.describe("Pick Me — a shuttle with its ignition off but on a trip @fr-pickme @operator @crud @e2e", () => {
  let rider: PickmeRiderApi;
  let riderContext: APIRequestContext;

  test.beforeEach(async ({ playwright, frDashboardPage, pickmeLive, pickmeApi }, testInfo) => {
    void pickmeLive; // staging-only gate
    const open = await pickmeApi.availability(ROUTE.routeId);
    test.skip(!open.data?.open, `Route ${ROUTE.routeId} takes no requests now: ${JSON.stringify(open.data)}`);
    riderContext = await playwright.request.newContext();
    rider = await PickmeRiderApi.guest(riderContext, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-ignition-${testInfo.testId.slice(0, 8)}-${Date.now().toString(36)}`);
    await frDashboardPage.goto(getBaseUrl());
  });

  test.afterEach(async ({ pickmeDrivers }) => {
    const [driver] = pickmeDrivers;
    for (const { uid } of rider?.created ?? []) {
      if (!(await driver.findRequest(ROUTE.routeId, uid))?.accepted_by_me) continue;
      const marked = await driver.markPickup(uid, PICKUP_STATUS.NO_SHOW);
      if (marked.code !== 200) await driver.moveToQueue(uid);
    }
    await driver.finishOpenTrip(ROUTE.routeId);
    try {
      const leftOpen: string[] = [];
      for (const { uid, ownerKey } of rider?.created ?? []) {
        if (!isPickmeRequestOver((await rider.read(uid, ownerKey)).response)) await rider.cancel(uid, ownerKey);
        const after = (await rider.read(uid, ownerKey)).response;
        if (!isPickmeRequestOver(after)) leftOpen.push(`${uid} (${String(after.status)})`);
      }
      expect(leftOpen, "Pick Me requests left open after cleanup").toEqual([]);
    } finally {
      await riderContext?.dispose();
    }
  });

  test('PM-TRIP-006: a shuttle that is not reporting (ignition off) but whose driver is on a trip shows the Pick Me card "On trip", with no "This shuttle is not running" box, from View shuttle and from the left list @regression', async ({
    page,
    pickmeDrivers,
  }) => {
    const [driver] = pickmeDrivers;
    const map = new FrPickmeMap(page);
    const infoBox = page.locator("#infoBox");
    const shuttleCard = map.card.and(page.locator('[data-kind="shuttle"]'));
    const line = page.locator(".pickme-card-slot").filter({ hasText: RIDER });

    const run: StartedRun = await test.step("the driver accepts a new request at Udyog Marg Bridge and starts the trip", async () => {
      await driver.holdShuttle();
      const created = await rider.create({ route_id: ROUTE.routeId, stop_id: STOP.id, requested_capacity: 1, rider_name: RIDER, rider_phone: noPhonePlaceholder(), note: NOTE });
      expect(created.code, created.message).toBe(200);
      const uid = String(created.response.uid);
      await expect.poll(async () => (await driver.findRequest(ROUTE.routeId, uid))?.status, { message: "offered to the driver", timeout: 60_000 }).toBe("pending");
      const accepted = await driver.accept(uid);
      expect(accepted.code, accepted.message).toBe(200);
      const row = await driver.findRequest(ROUTE.routeId, uid);
      const started = await driver.startTrip(ROUTE.routeId, row?.trip_id || null, row?.service_date ?? null);
      const stops = servedStops(started.stops);
      expect(stops.map((s) => s.stop_id), "the rider's stop is on the run").toContain(STOP.id);
      return { ...started, stops };
    });

    const shuttle = await test.step("the shuttle is not reporting: the left list doesn't say Running", async () => {
      await expect(line.locator(".pickme-main")).toHaveText(`Heading to pickup · ${RIDER}`, { timeout: LIVE_UPDATE });
      const vin = String(await line.first().getAttribute("data-vin"));
      const sid = await page.evaluate((v) => {
        const vins = (window as unknown as { shuttleVins?: Record<string, number | string> }).shuttleVins;
        return vins && vins[v] !== undefined ? String(vins[v]) : null;
      }, vin);
      expect(sid, `the dashboard knows shuttle ${vin}`).not.toBeNull();
      const text = ((await page.locator(`#trackerids${sid} .running-shuttle p`).first().textContent()) ?? "").trim();
      test.info().annotations.push({ type: "shuttle state", description: `${run.shuttleName}: "${text}"` });
      test.skip(/^running/i.test(text), `${run.shuttleName} is reporting right now ("${text}"): not the ignition-off case`);
      // The shuttle's name in its left-list card is the dashboard's focus control (onclick focusMap).
      return { sid: sid!, name: page.locator(`#trackerids${sid} .shuttlefocus`).first() };
    });

    await test.step('View shuttle on the request card: the Pick Me card says "On trip"; no "not running" box', async () => {
      await line.locator(".pickme-eta-wrap").first().click();
      await expect(map.card).toHaveAttribute("data-kind", "request");
      await map.card.getByRole("button", { name: "View shuttle" }).click();
      await expect(shuttleCard).toBeVisible({ timeout: 15_000 });
      await expect(shuttleCard.locator(".pm-hchip-run").first()).toHaveText("On trip");
      await expect(infoBox).toBeHidden();
    });

    await test.step('the shuttle in the left list: the Pick Me card says "On trip"; no "not running" box', async () => {
      await shuttleCard.locator(".pm-x").click();
      await expect(shuttleCard).toBeHidden();
      await shuttle.name.click();
      await expect(shuttleCard).toBeVisible({ timeout: 15_000 });
      await expect(shuttleCard.locator(".pm-hchip-run").first()).toHaveText("On trip");
      const boxShown = await infoBox.isVisible();
      const boxText = boxShown ? ((await infoBox.locator(".default-mess").textContent()) ?? "").trim() : "";
      test.info().annotations.push({ type: "left-list click", description: boxShown ? `info box: "${boxText}"` : "no info box" });
      await expect(infoBox, `no "${NOT_RUNNING}" box`).toBeHidden();
    });

    await test.step("the driver picks the rider up and ends the trip", async () => {
      await driver.driveTo(run, STOP.id);
      const uid = rider.created[0].uid;
      const marked = await driver.markPickup(uid, PICKUP_STATUS.PICKED_UP);
      expect(marked.code, marked.message).toBe(200);
      const ended = await driver.endTrip(ROUTE.routeId);
      expect(ended.code, ended.message).toBe(200);
    });
  });
});
