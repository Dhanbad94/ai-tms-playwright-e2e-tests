import type { APIRequestContext, Page, Request } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-live-fixtures";
import { envName, getBaseUrl, PICKME_ORG, PICKME_PERSISTENT_SCHEDULE, PICKME_RIDER_HOSTS, PICKME_TEMP_SCHEDULE_ROUTE } from "./fixtures/pickme-test-data";
import { noPhonePlaceholder, PickmeRiderApi, type PickmeCreateRoute } from "../../pages/FRPickMe";
import { FrPickmeMap } from "../../pages/FRPickMe/fr-pickme-map.page";

/**
 * Pick Me pins follow the route dropdown (plan PM-MAP-001, the part
 * pickme-map-pins.spec.ts leaves out). In the dashboard's route dropdown each
 * route that isn't focused has an eye toggle ("Show/Hide on this view only").
 * Hiding a route takes its Pick Me requests off the map: pickme-map.js
 * applyRouteFilter re-reads mapFilterArray.hiddenRoutes every 2 s and redraws
 * the stop pins without them. Showing the route brings them back.
 *
 * - Route 2499 (the scheduled route), its first on-demand stop: one no-phone
 *   request (nobody is texted), cancelled by its rider afterwards and read back.
 *   No driver is used.
 * - The focused route has no eye toggle (the page refuses to hide it), so the
 *   test focuses route 2500 first and then hides 2499.
 * - Nothing is saved: the toggle normally writes the org's map filter
 *   (org_data `c_filter`, shared by every user of the org) through
 *   `update-mapfilter`. The test answers that call itself, records what the
 *   page would have saved, and reloads at the end to show the org's filter
 *   (hidden routes, focused route) is unchanged ("restored" annotation).
 * - The Pick Me banner covers the dropdown button while it shows (card
 *   924d4a8f), so the test waits for it to hide itself (time annotated).
 * - Recorded, not asserted: pins of other routes while 2499 is hidden.
 * - Staging only, @crud, one worker.
 */

const baseUrl = getBaseUrl();
const ROUTE = PICKME_PERSISTENT_SCHEDULE.routeId;
const OTHER = PICKME_TEMP_SCHEDULE_ROUTE.routeId;
const NAME = "QA PM Route Filter";
const NOTE = "QA-PM route filter test (no phone), cancelled by the test";

type OrgFilter = { hiddenRoutes: string[]; focusRoute: unknown };

async function orgFilter(page: Page): Promise<OrgFilter> {
  return page.evaluate(() => {
    const f = (window as unknown as { mapFilterArray?: { hiddenRoutes?: unknown[]; focusRoute?: unknown } }).mapFilterArray;
    return { hiddenRoutes: (f?.hiddenRoutes ?? []).map(String), focusRoute: f?.focusRoute ?? null };
  });
}

test.use({ pickmeRequired: true, pickmeRole: "operator" });
test.describe.configure({ mode: "serial", retries: 0, timeout: 5 * 60 * 1000 });

test.describe("Pick Me — pins follow the route dropdown @fr-pickme @operator @crud", () => {
  test.skip(envName() !== "staging", "Creates Pick Me requests: staging only");

  let rider: PickmeRiderApi | undefined;
  let context: APIRequestContext | undefined;
  let route: PickmeCreateRoute | undefined;

  test.beforeEach(async ({ page, pickmeApi }) => {
    rider = undefined;
    context = undefined;
    const routes = (await pickmeApi.createOptions()).data?.routes ?? [];
    route = routes.find((r) => r.route_id === ROUTE);
    test.skip(!route?.stops.length, `Route ${ROUTE} has no on-demand stop`);
    test.skip(!routes.some((r) => r.route_id === OTHER), `Route ${OTHER} is needed to move the focus off ${ROUTE}`);
    const open = await pickmeApi.availability(ROUTE);
    test.skip(!open.data?.open, `Route ${ROUTE} takes no requests now: ${JSON.stringify(open.data)}`);
    await new FrPickmeMap(page).recordMarkers();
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

  test("PM-MAP-001: hiding a route in the route dropdown takes its Pick Me pins off the map, and showing it brings them back (nothing saved to the org) @regression", async ({
    page,
    playwright,
    frDashboardPage,
  }, testInfo) => {
    const map = new FrPickmeMap(page);
    const stop = route!.stops[0];
    const saves: { key: string; hiddenRoutes: string[] | null; focusRoute: unknown }[] = [];
    const posts: string[] = [];
    const jsErrors: string[] = [];
    const onRequest = (r: Request) => {
      if (r.method() !== "GET" && r.url().startsWith(baseUrl) && !r.url().includes("update-mapfilter")) posts.push(new URL(r.url()).pathname);
      // The page reports its own script errors here; keep the message (no credentials are in it).
      if (r.url().includes("jsErrorLog")) jsErrors.push((r.postData() ?? "").slice(0, 600));
    };

    await test.step(`a rider asks at "${stop.name}" (no phone)`, async () => {
      context = await playwright.request.newContext();
      rider = await PickmeRiderApi.guest(context, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-pmfilter-${Date.now().toString(36)}`);
      const answer = await rider.create({ route_id: ROUTE, stop_id: stop.stop_id, requested_capacity: 1, rider_name: NAME, rider_phone: noPhonePlaceholder(), note: NOTE });
      expect(answer.code, answer.message).toBe(200);
    });

    // The org's map filter is shared: answer the page's save here so nothing is written.
    await page.route("**/update-mapfilter", async (r) => {
      const form = new URLSearchParams(r.request().postData() ?? "");
      let value: { hiddenRoutes?: unknown[]; focusRoute?: unknown } | null = null;
      try {
        value = JSON.parse(form.get("data_value") ?? "null");
      } catch {
        value = null;
      }
      saves.push({ key: form.get("data_key") ?? "", hiddenRoutes: value?.hiddenRoutes ? value.hiddenRoutes.map(String) : null, focusRoute: value?.focusRoute ?? null });
      // text/html like the real endpoint (an echoed json_encode): the page JSON.parses the text itself.
      await r.fulfill({ status: 200, contentType: "text/html; charset=UTF-8", body: JSON.stringify({ status: true, message: "not saved (test)" }) });
    });

    await frDashboardPage.goto(baseUrl);
    const before = await orgFilter(page);
    testInfo.annotations.push({ type: "org filter", description: JSON.stringify(before) });
    expect(before.hiddenRoutes, `route ${ROUTE} is shown when the test starts`).not.toContain(String(ROUTE));
    await expect.poll(async () => (await map.pin(stop.name))?.title ?? "", { timeout: 60_000, message: "our request's pin is on the map" }).toContain("1 request");

    const dropdownButton = page.locator("#routebtn");
    const eye = page.locator(`.view-check:has(.routeindex_${ROUTE}) label`);
    const eyeInput = page.locator(`input.routeindex_${ROUTE}`);
    // The Pick Me banner sits over the dropdown button while it shows (card 924d4a8f); it hides itself.
    const waited = Date.now();
    await expect(map.banner, "the banner hides itself").toBeHidden({ timeout: 60_000 });
    testInfo.annotations.push({ type: "banner over the dropdown", description: `waited ${Math.round((Date.now() - waited) / 1000)} s for it to hide (card 924d4a8f)` });
    page.on("request", onRequest);

    try {
      await test.step(`focus route ${OTHER}: route ${ROUTE}'s pin stays (focus doesn't hide)`, async () => {
        await dropdownButton.click();
        await page.locator(`#routelist_${OTHER}`).click();
        await expect(eye, `route ${ROUTE} now has its eye toggle`).toBeAttached();
        await page.waitForTimeout(2_500); // one applyRouteFilter tick
        expect(await map.pin(stop.name), "the pin is still there").toBeDefined();
      });

      await test.step(`hide route ${ROUTE}: its pin leaves the map`, async () => {
        if (!(await eye.isVisible())) await dropdownButton.click();
        await expect(eye).toBeVisible();
        await expect(eyeInput).toBeChecked();
        await eye.click();
        await expect(eyeInput).not.toBeChecked();
        await expect.poll(() => saves.at(-1)?.hiddenRoutes ?? [], { message: "the page would save the route as hidden" }).toContain(String(ROUTE));
        await expect.poll(async () => (await map.pin(stop.name))?.title ?? "gone", { timeout: 10_000, message: "the pin leaves within a filter tick" }).toBe("gone");
        testInfo.annotations.push({ type: "pins while hidden", description: JSON.stringify((await map.pins()).map((p) => p.title)) });
      });

      await test.step(`show route ${ROUTE} again: its pin comes back`, async () => {
        if (!(await eye.isVisible())) await dropdownButton.click();
        await eye.click();
        await expect(eyeInput).toBeChecked();
        await expect.poll(() => saves.at(-1)?.hiddenRoutes ?? [String(ROUTE)], { message: "the page would save the route as shown" }).not.toContain(String(ROUTE));
        await expect.poll(async () => (await map.pin(stop.name))?.title ?? "", { timeout: 10_000, message: "the pin is back" }).toContain("1 request");
      });
    } finally {
      page.off("request", onRequest);
      testInfo.annotations.push({ type: "saves answered by the test", description: JSON.stringify(saves) });
      testInfo.annotations.push({ type: "other writes while toggling", description: JSON.stringify([...new Set(posts)]) });
      if (jsErrors.length) testInfo.annotations.push({ type: "page script errors while toggling", description: jsErrors.map((e) => decodeURIComponent(e.replace(/\+/g, " "))).join(" | ") });
      await page.unroute("**/update-mapfilter");
    }

    await test.step("the org's map filter is unchanged after a reload", async () => {
      await frDashboardPage.goto(baseUrl);
      const after = await orgFilter(page);
      testInfo.annotations.push({ type: "restored", description: JSON.stringify(after) });
      expect(after).toEqual(before);
    });
  });
});
