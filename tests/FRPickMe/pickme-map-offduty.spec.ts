import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-live-fixtures";
import { envName, getBaseUrl, PICKME_ORG, PICKME_PERSISTENT_SCHEDULE, PICKME_RIDER_HOSTS, PICKME_TEMP_SCHEDULE_ROUTE } from "./fixtures/pickme-test-data";
import { noPhonePlaceholder, PickmeRiderApi, type PickmeCreateRoute } from "../../pages/FRPickMe";
import { FrPickmeMap } from "../../pages/FRPickMe/fr-pickme-map.page";

/**
 * Pick Me, choosing a driver who isn't ready from the map card (plan
 * PM-MAP-011). Since TMSLive 27fe4c630e (2026-12-08):
 * - "View all drivers" opens the rest of the list inside the request card; the
 *   separate "All drivers" panel, and with it picking a driver by clicking
 *   their shuttle on the map (bindShuttleClicks, only while that panel was
 *   open), is no longer reachable. A row of the card picks the driver.
 * - Picking a driver who isn't ready shows no toast: the row's pill says why
 *   ("Unavailable", the reason in its title), and ASSIGN asks in
 *   the page's own dialog (e.g. "Assign an off-duty driver?").
 *
 * As built (tms-driver pickme_operator.js pickMeEligibleDrivers), only ONE kind
 * of driver is refused: one out on a trip of ANOTHER route. Off duty, signed
 * out and without a shuttle are all assignable by design, with a note.
 * - Driver 1 starts a trip on route 2500 (no requests on it). For a request on
 *   route 2499 it is "Unavailable", its route line says "On a trip · <route>",
 *   and ASSIGN is refused ("Cannot assign", with the reason). The request stays
 *   pending with nobody on it.
 * - Driver 2 holds a free shuttle and goes off duty (the driver app's switch,
 *   POST /active-status). Its row shows no "Unavailable" / "Off duty" pill
 *   (an assignable driver's pill shows their shuttle state since 2026-12-11); ASSIGN asks "Assign an
 *   off-duty driver?" and Choose another sends nothing (off duty is assignable
 *   by design, after that dialog). Every pickme-action call is aborted anyway.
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
const NOTE = "QA-PM map driver choice test (no phone), cancelled by the test";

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

  test("PM-MAP-011: the card's rows say why a driver isn't ready; a driver on another route's trip is refused on ASSIGN, an off-duty driver needs the page's warning dialog @regression @edge", async ({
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
    const card = page.locator(".pm-card");
    const chosenRow = card.locator(".pm-cand-on");
    const assign = card.locator(".pm-assign");
    const dialog = page.getByRole("alertdialog");
    let offDutySet = false;
    // Nothing may be assigned here: abort every assign / decline the page sends.
    const actions: string[] = [];
    await page.route(/\/driver\/api\/v1\/pickme-action\b/, (r) => {
      actions.push(r.request().postData() ?? "");
      return r.abort();
    });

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
      // "View all drivers" renders only once the candidates load, and the rest of the list loads after the
      // click ("Loading drivers…"): wait for the rows, then open the full list when there are more than three.
      await expect(card.locator(".pm-cand").first()).toBeVisible({ timeout: 60_000 });
      const seeAll = card.locator(".pm-see-all");
      if (await seeAll.count()) {
        await expect(seeAll).toHaveText(/^View all drivers/);
        await seeAll.click();
        await expect(seeAll).toHaveText(/^Show fewer/, { timeout: 60_000 });
      }
      const busyRow = card.locator(".pm-cand").filter({ hasText: busy.account.name });
      const offRow = card.locator(".pm-cand").filter({ hasText: offDuty.account.name });
      await expect(busyRow.locator(".pm-pill-off"), "driver 1 is listed as unavailable").toHaveText("Unavailable");
      await expect(busyRow.locator(".pm-pill-off"), "with why, in its title").toHaveAttribute("title", new RegExp(`running trip on ${OTHER.routeName}`));
      await expect(busyRow.locator(".pm-cand-route")).toHaveText(`On a trip · ${OTHER.routeName}`);
      // Since 2026-12-11 an assignable driver's pill shows their shuttle state, and off duty is
      // assignable: the row carries no "Off duty" / "Unavailable" pill. The dialog below still warns.
      await expect(offRow, "driver 2's row is listed").toBeVisible();
      const offPills = (await offRow.locator(".pm-pill").allInnerTexts()).map((t) => t.trim());
      expect(offPills, "driver 2's pill (if any) is a shuttle state, not Off duty / Unavailable").not.toContain("Off duty");
      expect(offPills).not.toContain("Unavailable");

      await test.step(`pick driver 2 (${offShuttle}, off duty): no toast; ASSIGN asks "Assign an off-duty driver?"; Choose another sends nothing`, async () => {
        await offRow.click();
        await expect(chosenRow, "driver 2's row is the chosen one").toContainText(offDuty.account.name);
        await expect(toastTitle.filter({ hasText: "Driver warning" }), "no warning toast on picking").toHaveCount(0);
        await expect(assign).toHaveText(`ASSIGN ${offDuty.account.name.split(/\s+/)[0].toUpperCase()}`);
        await assign.click();
        await expect(dialog.locator(".pm-confirm-title")).toHaveText("Assign an off-duty driver?");
        await expect(dialog.locator(".pm-confirm-text")).toHaveText("This driver is off duty, so they may not see the request.");
        await dialog.getByRole("button", { name: "Choose another" }).click();
        await expect(dialog).toHaveCount(0);
        expect(actions, "nothing sent").toEqual([]);
      });

      await test.step(`pick driver 1 (${run.shuttleName}, on a trip elsewhere): a ring on its shuttle, and ASSIGN is refused ("Cannot assign"; the row says why)`, async () => {
        await busyRow.click();
        await expect(chosenRow, "driver 1's row is the chosen one").toContainText(busy.account.name);
        expect(await map.rings(), "a selection ring is drawn").not.toEqual([]);
        await assign.click();
        // Since 2026-12-08 the refusal is the heading only, in the page's red toaster (it clears after ~3 s).
        await expect(page.locator(".toaster.notification_error .tmsg")).toHaveText("Cannot assign");
        await expect(dialog, "refused before any dialog").toHaveCount(0);
        expect(actions, "nothing sent").toEqual([]);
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
