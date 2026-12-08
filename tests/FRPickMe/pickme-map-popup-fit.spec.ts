import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-live-fixtures";
import { envName, getBaseUrl, PICKME_ORG, PICKME_PERSISTENT_SCHEDULE, PICKME_RIDER_HOSTS } from "./fixtures/pickme-test-data";
import { TIMEOUTS } from "../../constants";
import { noPhonePlaceholder, PickmeRiderApi, type PickmeCreateRoute } from "../../pages/FRPickMe";
import { FrPickmeMap } from "../../pages/FRPickMe/fr-pickme-map.page";

/**
 * Pick Me on a small screen (plan PM-MAP-015, the map part; UX #17): at
 * 1280×720 the map card opened from a stop pin fits the window in each of its
 * views (the stop's list, one request, "View all drivers"), its buttons are not
 * covered, and the left panel's ‹ toggle doesn't cover the banner's or the
 * bell's badge, with the panel open or collapsed. The request list part of
 * MAP-015 is in pickme-requests-crud.spec.ts.
 *
 * - Route 2499 (the scheduled route), its first on-demand stop: two no-phone
 *   requests (nobody is texted), so the pin opens the stop's list. Both are
 *   cancelled by their riders afterwards and read back. No driver is used.
 * - The pin is clicked through the marker's own click listener
 *   (FrPickmeMap.recordMarkers / clickPin).
 * - The banner hides itself some seconds after the page loads, so its badge is
 *   checked as soon as it shows; if it never shows the check is skipped with a
 *   note. Recorded, not asserted: whether the banner covers other map controls
 *   while it shows, and whether the card's driver names are cut off.
 * - Staging only, @crud, one worker.
 */

const baseUrl = getBaseUrl();
const ROUTE = PICKME_PERSISTENT_SCHEDULE.routeId;
const VIEW = { width: 1280, height: 720 } as const;
const NOTE = "QA-PM popup fit test (no phone), cancelled by the test";
const NAMES = ["QA PM Popup Fit A", "QA PM Popup Fit B"];

type Box = { x: number; y: number; width: number; height: number };

function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

async function boxOf(locator: Locator, what: string): Promise<Box> {
  const box = await locator.boundingBox();
  expect(box, `${what} is drawn`).not.toBeNull();
  return box!;
}

/** "" when the element at the centre of `locator` is `locator` itself (or inside it); else what is on top there. */
async function coveredBy(page: Page, locator: Locator): Promise<string> {
  const box = await boxOf(locator, "the element");
  const handle = await locator.elementHandle();
  return page.evaluate(
    ([el, x, y]) => {
      const hit = document.elementFromPoint(x as number, y as number);
      if (hit && ((el as Element) === hit || (el as Element).contains(hit))) return "";
      if (!hit) return "nothing";
      // A disabled button (ASSIGN before a driver is picked) ignores the pointer, so the point lands on its own container.
      if (hit.contains(el as Element) && getComputedStyle(el as Element).pointerEvents === "none") return "";
      return `${hit.tagName.toLowerCase()}${hit.id ? "#" + hit.id : ""}.${hit.className.toString().trim().replace(/\s+/g, ".")} "${(hit.textContent ?? "").trim().slice(0, 40)}"`;
    },
    [handle, box.x + box.width / 2, box.y + box.height / 2] as const,
  );
}

test.use({ pickmeRequired: true, pickmeRole: "operator" });
test.describe.configure({ mode: "serial", retries: 0, timeout: 5 * 60 * 1000 });

test.describe("Pick Me — the map card on a 1280×720 screen @fr-pickme @operator @crud", () => {
  test.skip(envName() !== "staging", "Creates Pick Me requests: staging only");

  let riders: PickmeRiderApi[] = [];
  let contexts: APIRequestContext[] = [];
  let route: PickmeCreateRoute | undefined;

  test.beforeEach(async ({ page, pickmeApi }) => {
    riders = [];
    contexts = [];
    route = ((await pickmeApi.createOptions()).data?.routes ?? []).find((r) => r.route_id === ROUTE);
    test.skip(!route?.stops.length, `Route ${ROUTE} has no on-demand stop`);
    const open = await pickmeApi.availability(ROUTE);
    test.skip(!open.data?.open, `Route ${ROUTE} takes no requests now: ${JSON.stringify(open.data)}`);
    await new FrPickmeMap(page).recordMarkers();
    await page.setViewportSize(VIEW);
  });

  test.afterEach(async ({ pickmeApi }, testInfo) => {
    const errors: string[] = [];
    for (const rider of riders) {
      try {
        await rider.cancelEverythingCreated();
      } catch (error) {
        errors.push((error as Error).message);
      }
    }
    const uids = riders.flatMap((r) => r.created.map((c) => c.uid));
    if (uids.length) {
      const left = ((await pickmeApi.requests()).data.today as Record<string, unknown>[]).filter((r) => r.bucket === "active" && uids.includes(String(r.uid)));
      expect.soft(left, "none of ours still active").toEqual([]);
    }
    testInfo.annotations.push({ type: "restored", description: `${uids.length} request(s) cancelled by their riders` });
    for (const context of contexts) await context.dispose();
    if (errors.length) throw new Error(`Cleanup failed: ${errors.join("; ")}`);
  });

  test("PM-MAP-015: at 1280×720 the stop pin's card fits the window (stop list, request, all drivers) with its buttons uncovered, and the ‹ toggle doesn't cover the banner or bell badge @regression @edge", async ({
    page,
    playwright,
    frDashboardPage,
  }, testInfo) => {
    const map = new FrPickmeMap(page);
    const stop = route!.stops[0];
    const toggle = page.locator("img[src*='ic-route-collapse']").locator("xpath=..");
    const bannerBadge = map.bannerCount;
    const bellBadge = frDashboardPage.badgeCount;

    await test.step(`two riders ask at "${stop.name}" (no phone)`, async () => {
      for (const name of NAMES) {
        const context = await playwright.request.newContext();
        contexts.push(context);
        const rider = await PickmeRiderApi.guest(context, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-pmfit-${riders.length}-${Date.now().toString(36)}`);
        riders.push(rider);
        const answer = await rider.create({ route_id: ROUTE, stop_id: stop.stop_id, requested_capacity: 1, rider_name: name, rider_phone: noPhonePlaceholder(), note: NOTE });
        expect(answer.code, answer.message).toBe(200);
      }
    });

    await frDashboardPage.goto(baseUrl);

    await test.step("the ‹ toggle doesn't cover the banner's badge or the bell's badge (panel open)", async () => {
      const shown = await map.banner
        .waitFor({ state: "visible", timeout: TIMEOUTS.NAVIGATION })
        .then(() => true)
        .catch(() => false);
      const togBox = await boxOf(toggle, "the ‹ toggle");
      if (shown) {
        expect(overlaps(togBox, await boxOf(bannerBadge, "the banner badge")), "toggle vs banner badge").toBe(false);
        expect(await coveredBy(page, bannerBadge), "the banner badge is on top at its centre").toBe("");
        // Recorded: what the banner sits on while it shows (it hides itself after some seconds).
        const covered = await page.evaluate(() => {
          const banner = document.querySelector(".pm-banner")!.getBoundingClientRect();
          return Array.from(document.querySelectorAll("#watchTutorialBtn, #routebtn, .dispatch-filter-pm, .pmc-new"))
            .filter((el) => {
              const b = el.getBoundingClientRect();
              if (!b.width || b.x >= banner.right || banner.x >= b.right || b.y >= banner.bottom || banner.y >= b.bottom) return false;
              const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
              return !!hit?.closest(".pm-banner");
            })
            .map((el) => (el.textContent ?? "").trim().replace(/\s+/g, " "));
        });
        testInfo.annotations.push({ type: "banner covers", description: covered.length ? covered.join(", ") : "nothing" });
      } else {
        testInfo.annotations.push({ type: "banner", description: "not shown (it needs the Google map); banner badge not checked" });
      }
      expect(overlaps(togBox, await boxOf(bellBadge, "the bell badge")), "toggle vs bell badge").toBe(false);
      expect(await coveredBy(page, bellBadge), "the bell badge is on top at its centre").toBe("");
    });

    /** The open card is inside the window, its body is not cut, and these controls are on top. */
    const fits = async (view: string, controls: Locator[]) => {
      await expect(map.openCard).toBeVisible({ timeout: TIMEOUTS.ACTION });
      const card = await boxOf(map.openCard, `the ${view} card`);
      expect({ left: card.x >= 0, top: card.y >= 0, right: card.x + card.width <= VIEW.width, bottom: card.y + card.height <= VIEW.height }, `the ${view} card inside 1280×720: ${JSON.stringify(card)}`).toEqual({
        left: true,
        top: true,
        right: true,
        bottom: true,
      });
      for (const control of controls) {
        await expect(control).toBeVisible();
        const box = await boxOf(control, "a card control");
        expect(box.y + box.height, `${await control.innerText()} inside the window`).toBeLessThanOrEqual(VIEW.height);
        expect(await coveredBy(page, control), `${(await control.innerText()).trim() || "✕"} is not covered (${view})`).toBe("");
      }
      expect(await coveredBy(page, bellBadge), `the bell badge is not covered by the ${view} card`).toBe("");
    };

    await test.step("the pin opens the stop's list: it fits, ✕ and both rows are on top", async () => {
      await expect.poll(async () => !!(await map.pin(stop.name)), { timeout: 90_000, message: `a pin at ${stop.name}` }).toBe(true);
      await map.clickPin(stop.name);
      await expect(map.openCard.locator(".pm-card-title").first()).toHaveText(stop.name, { timeout: TIMEOUTS.ACTION });
      await fits("stop list", [map.openCard.locator(".pm-x").first(), map.stopListRow(NAMES[0]), map.stopListRow(NAMES[1])]);
    });

    await test.step("one request: it fits; REJECT, ASSIGN, ✕ and View all drivers are on top", async () => {
      await map.stopListRow(NAMES[0]).click();
      await expect(map.openCard).toHaveAttribute("data-kind", "request");
      await expect(map.openCard).toContainText(NAMES[0]);
      await fits("request", [
        map.openCard.locator(".pm-x").first(),
        map.openCard.getByRole("button", { name: "REJECT" }),
        map.openCard.getByRole("button", { name: "ASSIGN" }),
        map.openCard.locator(".pm-see-all"),
      ]);
      // Recorded: driver names the card cuts off (the full name is wider than its space).
      const cut = await map.openCard.locator(".pm-cand-driver").evaluateAll((els) =>
        els.filter((e) => e.scrollWidth > e.clientWidth).map((e) => `${(e.textContent ?? "").trim()} (${getComputedStyle(e).textOverflow}${(e as HTMLElement).title ? ", has a tooltip" : ", no tooltip"})`),
      );
      testInfo.annotations.push({ type: "driver names cut off", description: cut.length ? cut.join("; ") : "none" });
    });

    await test.step("View all drivers: the longer list fits; ✕, the last driver row, Show fewer and ASSIGN are on top", async () => {
      // Since TMSLive 27fe4c630e (2026-12-08) the rest of the drivers open under the first three, in the same
      // card (the card body scrolls; the link and the buttons stay at its bottom).
      await map.openCard.locator(".pm-see-all").click();
      await expect(map.openCard.locator(".pm-see-all")).toHaveText(/^Show fewer/, { timeout: TIMEOUTS.ACTION });
      const rows = map.openCard.locator(".pm-cand");
      await expect(rows.first()).toBeVisible();
      testInfo.annotations.push({ type: "all drivers", description: `${await rows.count()} rows` });
      await rows.last().scrollIntoViewIfNeeded();
      await fits("all drivers", [
        map.openCard.locator(".pm-x").first(),
        rows.last(),
        map.openCard.locator(".pm-see-all"),
        map.openCard.getByRole("button", { name: /^ASSIGN/ }),
      ]);
    });

    await test.step("panel collapsed with ‹: the toggle still doesn't cover the bell badge (or the banner's); the card still fits", async () => {
      await toggle.click();
      await expect.poll(async () => (await boxOf(toggle, "the toggle")).x, { message: "the panel collapsed" }).toBeLessThan(200);
      const togBox = await boxOf(toggle, "the toggle");
      expect(overlaps(togBox, await boxOf(bellBadge, "the bell badge")), "toggle vs bell badge").toBe(false);
      if (await map.banner.isVisible()) expect(overlaps(togBox, await boxOf(bannerBadge, "the banner badge")), "toggle vs banner badge").toBe(false);
      await fits("all drivers (panel collapsed)", [map.openCard.locator(".pm-x").first()]);
      await toggle.click();
      await expect.poll(async () => (await boxOf(toggle, "the toggle")).x, { message: "the panel open again" }).toBeGreaterThan(200);
    });
  });
});
