import type { APIRequestContext, TestInfo } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-fixtures";
import { TIMEOUTS } from "../../constants";
import { envName, getBaseUrl, PICKME_ORG, PICKME_PERSISTENT_SCHEDULE, PICKME_RIDER_HOSTS, PICKME_TEMP_SCHEDULE_ROUTE } from "./fixtures/pickme-test-data";
import {
  expectedAvailability,
  FrRouteSchedulePage,
  noPhonePlaceholder,
  OPENS_AT_PREFIX,
  orgNow,
  PickmeApi,
  PickmeRiderApi,
  RIDER_CLOSED_STATUSES,
  type PickmeCreateRoute,
} from "../../pages/FRPickMe";

/**
 * Pick Me requests end to end on the operator dashboard (plan 2.2 RID, 2.3
 * BELL, 2.5 ASG, 2.9 LIFE, 2.13 E2E). Staging only, @crud, serial, 1 worker.
 *
 * How a request is made: through the rider API, as Rider-Web makes it
 * (PickmeRiderApi), with NO phone number: no country code and a letters-only
 * placeholder for the required rider_phone. Checked in the source
 * (TMSRiderAPI / tms-driver staging-ecs, 2026-12-05): the rider's "request
 * submitted" text needs a country code; the assign / decline / expiry texts
 * need a saved phone starting with "+"; so no rider is ever texted. The
 * operator's own Create Pick Me Request form is not used: it always sends a
 * country code, so it texts the rider (CRT-002 / 003 / 009 stay blocked).
 *
 * Who else hears about it: the create emits fr_pickme_request (dashboards, and
 * a push "Pick up at <stop>" to on-duty drivers when the org has
 * operator_bypass on); an operator assign pushes to the assigned driver. The
 * user approved notifying the org's drivers (2026-12-05). Drivers are only
 * picked from the org's existing list and never changed.
 *
 * Route: the unscheduled temporary-schedule route (PICKME_TEMP_SCHEDULE_ROUTE),
 * open at any time while it has no schedule; don't run this at the same time
 * as pickme-route-schedule-crud.spec.ts.
 *
 * Cleanup (afterEach, also on failure): every request the test created is
 * cancelled as the rider if still open (the rider API allows that for pending
 * and accepted-not-on-a-run requests and only sends socket frames), read back
 * as closed, and the operator's list is checked to hold none of them as active
 * ("restored" annotation). Settings a test changes are put back and checked.
 */

const baseUrl = getBaseUrl();
const ROUTE = PICKME_TEMP_SCHEDULE_ROUTE.routeId;
const NOTE = "QA-PM automated test request (no phone), cancelled by the test";

let riders: PickmeRiderApi[] = [];
let riderContexts: APIRequestContext[] = [];
let restoreAvailability: "any" | "schedule" | undefined;

async function newRider(playwright: { request: { newContext(): Promise<APIRequestContext> } }, testInfo: TestInfo): Promise<PickmeRiderApi> {
  const context = await playwright.request.newContext();
  riderContexts.push(context);
  const rider = await PickmeRiderApi.guest(
    context,
    PICKME_RIDER_HOSTS,
    PICKME_ORG.trackingId,
    `pw-pickme-${testInfo.testId.slice(0, 8)}-${riders.length}-${Date.now().toString(36)}`,
  );
  riders.push(rider);
  return rider;
}

function body(stopId: number, name: string, riders = 1) {
  return { route_id: ROUTE, stop_id: stopId, requested_capacity: riders, rider_name: name, rider_phone: noPhonePlaceholder(), note: NOTE };
}

/** Today's (Active) rows the operator sees for these uids. */
async function activeRows(pickmeApi: PickmeApi, uids: string[]) {
  const list = await pickmeApi.requests();
  return (list.data.today as Record<string, unknown>[]).filter((row) => uids.includes(String(row.uid)) && row.bucket === "active");
}

async function rowOf(pickmeApi: PickmeApi, uid: string): Promise<Record<string, unknown> | undefined> {
  const list = await pickmeApi.requests();
  return [...list.data.today, ...list.data.history].find((row) => String((row as Record<string, unknown>).uid) === uid) as
    | Record<string, unknown>
    | undefined;
}

test.describe("Pick Me requests: rider API (no phone) → operator dashboard (writes, staging only) @fr-pickme @manager @crud", () => {
  test.use({ pickmeRequired: true });
  test.describe.configure({ mode: "serial", retries: 0, timeout: 8 * 60 * 1000 });
  test.skip(envName() !== "staging", "Creates Pick Me requests: staging only");

  let route: PickmeCreateRoute | undefined;

  test.beforeEach(async ({ pickmeApi }) => {
    riders = [];
    riderContexts = [];
    restoreAvailability = undefined;
    route = ((await pickmeApi.createOptions()).data?.routes ?? []).find((r) => r.route_id === ROUTE);
    test.skip(!route || route.stops.length === 0, "The temporary-schedule route has no on-demand stop");
    const open = await pickmeApi.availability(ROUTE);
    test.skip(!open.data?.open, `The route doesn't take requests now: ${JSON.stringify(open.data)} (a temporary schedule left on it?)`);
  });

  test.afterEach(async ({ pickmeApi, frSettingsPage }, testInfo) => {
    const errors: string[] = [];
    const lines: string[] = [];
    for (const rider of riders) {
      try {
        lines.push(...(await rider.cancelEverythingCreated()));
      } catch (error) {
        errors.push((error as Error).message);
      }
    }
    if (restoreAvailability) {
      try {
        await frSettingsPage.goto(baseUrl);
        await frSettingsPage.setAvailability(restoreAvailability);
      } catch (error) {
        errors.push(`restoring Request availability: ${(error as Error).message.split("\n")[0]}`);
      }
    }
    const uids = riders.flatMap((r) => r.created.map((c) => c.uid));
    await test.step("proof: every request this test created is closed and none is active for the operator", async () => {
      for (const line of lines) expect.soft(RIDER_CLOSED_STATUSES.some((s) => line.endsWith(`: ${s}`)), line).toBe(true);
      if (uids.length) expect.soft(await activeRows(pickmeApi, uids), "operator Active list").toEqual([]);
      if (restoreAvailability) {
        await frSettingsPage.goto(baseUrl);
        expect.soft((await frSettingsPage.readState()).availability, "Request availability restored").toBe(restoreAvailability);
      }
      testInfo.annotations.push({ type: "restored", description: lines.join("; ") || "nothing created" });
    });
    for (const context of riderContexts) await context.dispose();
    if (errors.length) throw new Error(`Cleanup failed: ${errors.join("; ")}`);
  });

  test("PM-RID-001 / 003 / 009: a rider's request on an on-demand stop is saved pending; asking again returns the same request; a regular stop, 0 or 16 riders and a second live request are refused @regression", async ({
    playwright,
    pickmeApi,
    frSettingsPage,
  }, testInfo) => {
    const stop = route!.stops[0];
    const rider = await newRider(playwright, testInfo);
    let uid = "";

    await test.step("negative: 0 and 16 riders are invalid; nothing is saved", async () => {
      for (const count of [0, 16]) {
        const answer = await rider.create(body(stop.stop_id, "QA PM invalid", count));
        expect(answer.code, `${count} riders`).toBe(400);
        expect(answer.response.uid).toBeUndefined();
      }
    });

    await test.step("negative: a stop that is not an on-demand stop of the route is refused", async () => {
      // Any stop id that is not one of this route's on-demand stops.
      const notOnDemand = Math.max(...route!.stops.map((s) => s.stop_id)) + 100000;
      const answer = await rider.create(body(notOnDemand, "QA PM wrong stop"));
      expect(answer.message).toBe("This stop is not available for pick up requests");
      expect(answer.response.uid).toBeUndefined();
    });

    await test.step("positive: 4 riders on an on-demand stop → saved, pending, for today", async () => {
      const answer = await rider.create(body(stop.stop_id, "QA PM Rider", 4));
      expect(answer.code, answer.message).toBe(200);
      expect(answer.response).toMatchObject({ existing: false, status: "pending", requested_capacity: 4 });
      uid = String(answer.response.uid);
      const row = await rowOf(pickmeApi, uid);
      expect(row, "the operator's list has it").toBeDefined();
      expect(row).toMatchObject({ status: "pending", bucket: "active", rider_name: "QA PM Rider" });
      expect(String(row!.route_id)).toBe(String(ROUTE));
      expect(Number(row!.rider_count ?? row!.requested_capacity)).toBe(4);
    });

    await test.step("RID-003: the same rider, route and stop again → the same request, no new row", async () => {
      const again = await rider.create(body(stop.stop_id, "QA PM Rider", 4));
      expect(again.code).toBe(200);
      expect(again.response).toMatchObject({ existing: true, uid });
      expect(rider.created).toHaveLength(1);
    });

    await test.step("the same rider at another stop while the first is live → refused, pointing at their own request", async () => {
      test.skip(route!.stops.length < 2, "The route has one on-demand stop");
      const other = await rider.create(body(route!.stops[1].stop_id, "QA PM Rider"));
      expect(other.message).toBe("You already have an active Pick Me request.");
      expect(other.response).toMatchObject({ reason: "live_request", own_request: true, uid });
    });

    await test.step('RID-009: an unscheduled route takes requests with "As per Route Schedule" too', async () => {
      await frSettingsPage.goto(baseUrl);
      const state = await frSettingsPage.readState();
      if (state.availability !== "schedule") {
        restoreAvailability = state.availability as "any";
        await frSettingsPage.setAvailability("schedule");
      }
      const second = await newRider(playwright, testInfo);
      const answer = await second.create(body(stop.stop_id, "QA PM Schedule Setting"));
      expect(answer.code, answer.message).toBe(200);
      expect(answer.response.status).toBe("pending");
    });
  });

  test("PM-BELL-001 / 002 / 003 / 004 / 010 / MAP-015: a new request shows up live (toast, badge, banner, card) at 1280×720; counts match the server; a reload shows it once; View Requests opens the list @regression", async ({
    playwright,
    page,
    pickmeApi,
    frDashboardPage,
  }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await frDashboardPage.goto(baseUrl);
    await expect(frDashboardPage.bellButton).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
    const pendingBefore = (await pickmeApi.requests()).data.today.filter((r) => (r as Record<string, unknown>).status === "pending").length;
    // The toast is shared and slides away after a few seconds: record every one the page shows.
    await page.evaluate(() => {
      const w = window as unknown as { __pmToasts: string[] };
      w.__pmToasts = [];
      const toast = document.getElementById("toastNotification");
      if (!toast) return;
      new MutationObserver(() => {
        if (toast.classList.contains("show")) {
          w.__pmToasts.push(`${toast.querySelector(".toast-title")?.textContent} | ${toast.querySelector(".toast-message")?.textContent}`);
        }
      }).observe(toast, { attributes: true, attributeFilter: ["class"] });
    });
    const rider = await newRider(playwright, testInfo);
    // BELL-010: letters with accents, an apostrophe, a hyphen and a dot (Rider-Web's allowed name characters).
    const name = "QA PM José O'Brien-Ñúñez Jr.";
    const answer = await rider.create(body(route!.stops[0].stop_id, name, 2));
    expect(answer.code, answer.message).toBe(200);
    const uid = String(answer.response.uid);

    await test.step("BELL-001: live, without a reload: the toast, the badge +1 and the card", async () => {
      await expect
        .poll(() => page.evaluate(() => (window as unknown as { __pmToasts: string[] }).__pmToasts), { timeout: TIMEOUTS.NAVIGATION })
        .toContain(`New Ride Request | 2 Riders at ${route!.stops[0].name}`);
      await expect(frDashboardPage.badgeCount).toHaveText(String(pendingBefore + 1), { timeout: TIMEOUTS.NAVIGATION });
      await frDashboardPage.openRequests();
      const card = frDashboardPage.activeCard(uid);
      await expect(card).toHaveCount(1, { timeout: TIMEOUTS.NAVIGATION });
      await expect(card).toHaveAttribute("data-status", "pending");
      await expect(card.locator(".notification-count")).toHaveText(`2 riders · ${name}`);
      await expect(card.locator(".notification-location")).toHaveText(route!.stops[0].name);
      await expect(card.locator(".pmn-meta")).toHaveText(/^(Just now|Waiting 1 min)$/);
      await expect(card.locator(".assign-btn")).toBeVisible();
    });

    await test.step("BELL-002: badge = pending, Active = the server's active rows", async () => {
      const list = await pickmeApi.requests();
      const today = list.data.today as Record<string, unknown>[];
      await expect(frDashboardPage.badgeCount).toHaveText(String(today.filter((r) => r.status === "pending").length));
      await expect(frDashboardPage.activeTabCount).toHaveText(String(today.filter((r) => r.bucket === "active").length));
      expect(list.data.history.length).toBeLessThanOrEqual(100);
    });

    await test.step("MAP-015: at 1280×720 the request list fits the window and the badge is not covered", async () => {
      const box = await frDashboardPage.requestsPopup.boundingBox();
      expect(box, "popup box").not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(1280);
      const badge = await frDashboardPage.badgeCount.boundingBox();
      expect(badge, "badge box").not.toBeNull();
      const onTop = await page.evaluate(
        ([x, y]) => {
          const el = document.elementFromPoint(x, y);
          return !!el && !!el.closest("#notificationBtn, #badgeCount");
        },
        [badge!.x + badge!.width / 2, badge!.y + badge!.height / 2],
      );
      expect(onTop, "the badge is the topmost element at its centre").toBe(true);
    });

    await test.step("BELL-003: after a reload the list is rebuilt from the database, the card once", async () => {
      await frDashboardPage.goto(baseUrl);
      await expect(frDashboardPage.bellButton).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
      await frDashboardPage.openRequests();
      await expect(frDashboardPage.activeCard(uid)).toHaveCount(1, { timeout: TIMEOUTS.NAVIGATION });
      await expect(frDashboardPage.requestsPopup.locator(`[data-uid="${uid}"]`)).toHaveCount(1);
    });

    await test.step("BELL-004: the banner offers View Requests, which opens the list and hides the banner", async () => {
      await frDashboardPage.goto(baseUrl);
      const shown = await frDashboardPage.banner
        .waitFor({ state: "visible", timeout: TIMEOUTS.NAVIGATION })
        .then(() => true)
        .catch(() => false);
      testInfo.annotations.push({ type: "banner", description: shown ? "shown" : "not shown (it needs the Google map; headless may not draw it)" });
      test.skip(!shown, "The map banner was not drawn in this browser");
      await expect(frDashboardPage.banner).toContainText(/You've (a New Pick Me Request|New Pick Me Requests)/);
      await frDashboardPage.bannerButton.click();
      await expect(frDashboardPage.banner).toBeHidden();
      await expect(frDashboardPage.requestsPopup).toHaveClass(/\bshow\b/);
      await expect(frDashboardPage.activeCard(uid)).toHaveCount(1);
    });
  });

  test("PM-ASG-003 / LIFE-001 / E2E-006: Reject asks first (Keep request sends nothing); Reject request declines it: card to History \"Declined\", the rider sees rejected @regression", async ({
    playwright,
    page,
    pickmeApi,
    frDashboardPage,
  }, testInfo) => {
    const rider = await newRider(playwright, testInfo);
    const answer = await rider.create(body(route!.stops[0].stop_id, "QA PM Reject"));
    expect(answer.code, answer.message).toBe(200);
    const uid = String(answer.response.uid);
    const ownerKey = String(answer.response.owner_key);
    await frDashboardPage.goto(baseUrl);
    await frDashboardPage.openRequests();
    await expect(frDashboardPage.activeCard(uid)).toHaveCount(1, { timeout: TIMEOUTS.NAVIGATION });
    const actions: string[] = [];
    page.on("request", (r) => {
      if (/pickme-action/.test(r.url())) actions.push(r.postData() || "");
    });

    await test.step("Keep request: the dialog closes and nothing is sent", async () => {
      await frDashboardPage.openReject(uid);
      await frDashboardPage.confirmBox.locator(".pm-confirm-no").click();
      await expect(frDashboardPage.confirmBox).toBeHidden();
      await expect(frDashboardPage.activeCard(uid)).toHaveAttribute("data-status", "pending");
      expect(actions).toEqual([]);
    });

    await test.step("Reject request: declined; the card leaves Active and History says Declined", async () => {
      await frDashboardPage.openReject(uid);
      const done = page.waitForResponse((r) => /pickme-action/.test(r.url()), { timeout: TIMEOUTS.NAVIGATION });
      await frDashboardPage.confirmBox.locator(".pm-confirm-yes").click();
      const result = await (await done).json();
      expect(result.code, JSON.stringify(result)).toBe(200);
      expect(actions).toHaveLength(1);
      expect(new URLSearchParams(actions[0]).get("action")).toBe("decline");
      // The card leaves the Active list (observed: removed at once on staging).
      await expect(frDashboardPage.activeCard(uid)).toHaveCount(0, { timeout: TIMEOUTS.NAVIGATION });
      const row = await rowOf(pickmeApi, uid);
      expect(row).toMatchObject({ status: "rejected", label: "Declined" });
      await frDashboardPage.showHistory();
      await expect(frDashboardPage.historyCard(String(row!.id))).toContainText("Declined");
    });

    await test.step("the rider's status reads rejected", async () => {
      const status = await rider.read(uid, ownerKey);
      expect(status.response.status).toBe("rejected");
    });
  });

  test("PM-ASG-001 / 007 / 008 / LIFE-002 / RID-013: Assign lists the org's drivers; a not-ready driver needs the page's warning dialog (Choose another sends nothing); assigned → Accepted with the driver; a stale second tab can't assign again; the rider's cancel removes it @regression", async ({
    playwright,
    page,
    context,
    pickmeApi,
    frDashboardPage,
  }, testInfo) => {
    const rider = await newRider(playwright, testInfo);
    const answer = await rider.create(body(route!.stops[0].stop_id, "QA PM Assign"));
    expect(answer.code, answer.message).toBe(200);
    const uid = String(answer.response.uid);
    const ownerKey = String(answer.response.owner_key);

    // A second operator tab, opened while the request is still pending (ASG-008).
    const stalePage = await context.newPage();
    const { FrDashboardPage } = await import("../../pages/FRPickMe");
    const stale = new FrDashboardPage(stalePage);
    await stale.goto(baseUrl);
    await stale.openRequests();
    await expect(stale.activeCard(uid)).toHaveAttribute("data-status", "pending", { timeout: TIMEOUTS.NAVIGATION });

    await frDashboardPage.goto(baseUrl);
    await frDashboardPage.openRequests();
    await expect(frDashboardPage.activeCard(uid)).toHaveCount(1, { timeout: TIMEOUTS.NAVIGATION });
    const assigns: string[] = [];
    page.on("request", (r) => {
      if (/pickme-action/.test(r.url())) assigns.push(r.postData() || "");
    });

    const rows = await frDashboardPage.openAssign(uid);
    const count = await rows.count();
    test.skip(count === 0, "The org has no driver to assign");
    const chosen = rows.first();
    const driverName = ((await chosen.locator(".driver-name").textContent()) || "").trim();
    const assignable = (await chosen.getAttribute("data-assignable")) === "1";
    testInfo.annotations.push({ type: "driver", description: `${driverName} (${assignable ? "assignable" : (await chosen.getAttribute("data-assign-error")) || "not ready"})` });
    // The radio is visually hidden (custom dot); the row is its <label>, so click the name.
    await chosen.locator(".driver-name").click();
    await expect(chosen.locator(".driver-radio-input")).toBeChecked();
    const confirmButton = frDashboardPage.assignPanel.locator(".btn-confirm-assign");
    await expect(confirmButton).toHaveText(`ASSIGN ${driverName.split(/\s+/)[0].toUpperCase()}`);

    if (!assignable) {
      await test.step("ASG-007: a not-ready driver: ASSIGN asks in the page's own dialog (\"Assign …?\"); Choose another sends nothing", async () => {
        await confirmButton.click();
        await expect(frDashboardPage.confirmBox).toBeVisible();
        await expect(frDashboardPage.confirmBox.locator(".pm-confirm-title")).toHaveText(/^Assign .+\?$/);
        await expect(frDashboardPage.confirmBox.locator(".pm-confirm-yes")).toHaveText("Assign anyway");
        await frDashboardPage.confirmBox.locator(".pm-confirm-no").click();
        await expect(frDashboardPage.confirmBox).toBeHidden();
        await expect(frDashboardPage.assignPanel).toBeVisible();
        expect(assigns).toEqual([]);
      });
    }

    await test.step("ASG-001 / LIFE-002: assigned → the card reads Accepted with the driver and loses its Assign button; the server row is accepted, not on a run", async () => {
      const done = page.waitForResponse((r) => /pickme-action/.test(r.url()), { timeout: TIMEOUTS.NAVIGATION });
      await confirmButton.click();
      if (!assignable) await frDashboardPage.confirmBox.locator(".pm-confirm-yes").click();
      const result = await (await done).json();
      expect(result.code, JSON.stringify(result)).toBe(200);
      expect(new URLSearchParams(assigns[0]).get("action")).toBe("assign");
      const card = frDashboardPage.activeCard(uid);
      await expect(card).toHaveAttribute("data-status", "accepted", { timeout: TIMEOUTS.NAVIGATION });
      await expect(card.locator(".pmn-driver")).toHaveText(driverName);
      await expect(card.locator(".assign-btn")).toHaveCount(0);
      const row = await rowOf(pickmeApi, uid);
      expect(row).toMatchObject({ status: "accepted", bucket: "active", driver_name: driverName });
      expect(row!.operation_id ?? null, "not on a run yet").toBeNull();
    });

    await test.step("E2E-001: the rider's own status reads accepted", async () => {
      const status = await rider.read(uid, ownerKey);
      expect(status.response.status).toBe("accepted");
    });

    await test.step("ASG-005: an accepted card offers neither Assign nor Reject", async () => {
      const card = frDashboardPage.activeCard(uid);
      await expect(card.locator(".assign-btn")).toHaveCount(0);
      await expect(card.locator(".dismiss-btn")).toHaveCount(0);
    });

    await test.step("ASG-008: the stale tab's Assign re-reads the request and doesn't assign it again", async () => {
      const staleActions: string[] = [];
      stalePage.on("request", (r) => {
        if (/pickme-action/.test(r.url())) staleActions.push(r.postData() || "");
      });
      const card = stale.activeCard(uid);
      if ((await card.getAttribute("data-status")) === "pending" && (await card.locator(".assign-btn").isVisible())) {
        const staleRows = await stale.openAssign(uid);
        await staleRows.first().locator(".driver-name").click();
        await stale.assignPanel.locator(".btn-confirm-assign").click();
        // A not-ready driver: the page's warning dialog comes first; going ahead must still not assign again.
        const warning = stale.confirmBox.locator(".pm-confirm-yes");
        if (await warning.isVisible({ timeout: 3_000 }).catch(() => false)) await warning.click();
      }
      await expect(card).toHaveAttribute("data-status", "accepted", { timeout: TIMEOUTS.NAVIGATION });
      expect(staleActions.filter((a) => new URLSearchParams(a).get("action") === "assign"), "no second assign").toEqual([]);
      const row = await rowOf(pickmeApi, uid);
      expect(row?.driver_name, "still the first driver").toBe(driverName);
      await stalePage.close();
    });

    await test.step("RID-013: the rider cancels the accepted request → cancelled; the card leaves Active", async () => {
      const cancelled = await rider.cancel(uid, ownerKey);
      expect(cancelled.code, cancelled.message).toBe(200);
      expect(cancelled.response.status).toBe("cancelled");
      await expect(frDashboardPage.activeCard(uid)).toHaveCount(0, { timeout: TIMEOUTS.NAVIGATION });
      const row = await rowOf(pickmeApi, uid);
      expect(row).toMatchObject({ status: "cancelled", label: "Cancelled" });
    });
  });

  test("PM-RID-005 / 007: on the persistent route, when it is closed right now (after the day's last trip, or before the first with \"As per Route Schedule\"), a rider's request is refused with the same message and nothing is saved (time-dependent) @regression @negative", async ({
    playwright,
    pickmeApi,
    frSettingsPage,
  }, testInfo) => {
    const persistent = ((await pickmeApi.createOptions()).data?.routes ?? []).find((r) => r.route_id === PICKME_PERSISTENT_SCHEDULE.routeId);
    test.skip(!persistent || persistent.stops.length === 0, "The persistent schedule's route has no on-demand stop");
    await frSettingsPage.goto(baseUrl);
    const setting = (await frSettingsPage.readState()).availability;
    const live = (await new FrRouteSchedulePage(frSettingsPage.page).readSchedules()).find((s) => s.routeId === persistent!.route_id);
    test.skip(!live, "The persistent schedule is missing");
    const list = await pickmeApi.requests();
    const now = orgNow(list.server_time!, list.timezone!);
    // RID-007 needs "As per Route Schedule": switch to it only when it would close the route now.
    let mode: string = setting;
    const ifSchedule = expectedAvailability(live!.rows, "schedule", now);
    if (setting === "any" && ifSchedule.certain && !ifSchedule.open && ifSchedule.message.startsWith(OPENS_AT_PREFIX)) {
      restoreAvailability = "any";
      await frSettingsPage.setAvailability("schedule");
      mode = "schedule";
    }
    const expected = expectedAvailability(live!.rows, mode, orgNow(list.server_time! + 60, list.timezone!));
    testInfo.annotations.push({ type: "expected", description: `${now.isoDate} ${now.minutes} min, "${mode}": ${expected.why}` });
    if (!expected.certain || expected.open) {
      test.skip(true, `The route is open (or too close to a departure) now: ${expected.why}`);
      return;
    }
    const rider = await newRider(playwright, testInfo);
    const answer = await rider.create({ ...body(persistent!.stops[0].stop_id, "QA PM Closed"), route_id: persistent!.route_id });
    expect(answer.message).toBe(expected.message);
    expect(answer.response.uid, "nothing saved").toBeUndefined();
  });
});
