import { Page } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-fixtures";
import { getBaseUrl } from "./fixtures/pickme-test-data";
import { TIMEOUTS } from "../../constants";
import { FrPickmeRequestsPopup } from "../../pages/FRPickMe/fr-pickme-requests.page";
import {
  PickmeRequestsMock,
  blockDriverApi,
  blockGoogleMaps,
  blockRouting,
  FAKE_REQUEST_UID,
  FAKE_RIDER_NAME,
} from "../../pages/FRPickMe/pickme-failure-mocks";

/**
 * Pick Me when something it depends on fails (plan PM-BELL-006, PM-ASG-006,
 * PM-MAP-010): the bell's request list, the driver server's driver list, the
 * Google Maps SDK, and the routing provider (Google or GraphHopper, per org:
 * MAP_SERVICE_CONFIG.service; AUTOFR is on GraphHopper).
 *
 * Read-only (@prod-safe): every failure is simulated in the browser
 * (pages/FRPickMe/pickme-failure-mocks.ts). A FAKE pending request is shown
 * where a card is needed; it never exists on the server, and pickme-action
 * (assign / decline) is always aborted. `appWrites` proves the page sent
 * nothing else.
 */

test.use({ pickmeRole: "operator" });

// The bell refreshes pickmeRequests on its own (socket, focus, timers): one can
// still be in a mock's route.fetch when the test ends.
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

/** Page errors thrown from the Pick Me scripts (the dashboard's own scripts are out of scope here). */
function recordPickmeErrors(page: Page): () => string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    if (/pickme|pickup-notification/i.test(`${error.stack ?? ""} ${error.message}`)) errors.push(error.message.split("\n")[0]!);
  });
  return () => errors;
}

/** Writes other than the driver server reads this spec answers itself. */
function realWrites(list: string[]): string[] {
  return list.filter((entry) => !/\/driver\/api\/v1\/pickme-drivers|\/maps\/(directions|distance-matrix)/.test(entry));
}

async function openBell(page: Page, popup: FrPickmeRequestsPopup): Promise<void> {
  await page.locator("#notificationBtn").click({ timeout: TIMEOUTS.NAVIGATION });
  await expect(popup.popup).toHaveClass(/\bshow\b/);
}

test.describe("Pick Me — the bell's list when pickmeRequests fails @fr-pickme @operator", () => {
  test("PM-BELL-006: first load fails (HTTP 500) → \"Could not load Pick Me requests.\" with Ref: REQUESTS_HTTP_500, no false \"empty\" list, History says so; Retry recovers @regression @negative @prod", async ({
    page,
    frDashboardPage,
    appWrites,
  }) => {
    const popup = new FrPickmeRequestsPopup(page);
    const mock = await PickmeRequestsMock.install(page, { kind: "http", status: 500 });
    const pickmeErrors = recordPickmeErrors(page);
    await frDashboardPage.goto(getBaseUrl());
    appWrites.reset();
    await openBell(page, popup);
    const error = popup.popup.locator(".pickme-load-error");

    await test.step("the list shows the failure, with the reference code, and does not claim it is empty", async () => {
      await expect(error).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
      await expect(error).toHaveAttribute("role", "alert");
      await expect(error).toHaveAttribute("data-error-code", "REQUESTS_HTTP_500");
      await expect(error).toContainText("Could not load Pick Me requests.");
      await expect(error.locator(".pickme-load-ref")).toHaveText("Ref: REQUESTS_HTTP_500");
      await expect(popup.popup.locator(".notification-active .no-notifications")).toHaveCount(0);
    });

    await test.step("History says it could not load", async () => {
      await popup.historyTab.click();
      await expect(popup.popup.locator(".no-notifications--error")).toHaveText("Could not load history");
      await popup.activeTab.click();
    });

    await test.step("Retry with the server back: the warning goes", async () => {
      mock.mode = { kind: "pass" };
      const reload = page.waitForResponse(/\/web\/dashboard\/pickmeRequests\b/, { timeout: TIMEOUTS.NAVIGATION });
      await error.getByRole("button", { name: "Retry" }).click();
      expect((await reload).status()).toBe(200);
      await expect(popup.popup.locator(".pickme-load-error")).toHaveCount(0);
    });

    expect(pickmeErrors()).toEqual([]);
    appWrites.expectNone();
  });

  for (const c of [
    { name: "a server refusal {status:false, code}", mode: { kind: "refuse", code: "REQUESTS_SCHEMA_MISMATCH", message: "x" } as const, code: "REQUESTS_SCHEMA_MISMATCH", text: "Could not load Pick Me requests." },
    { name: "an expired session", mode: { kind: "refuse", code: "SESSION_REQUIRED", message: "Your session has expired. Please sign in again." } as const, code: "SESSION_REQUIRED", text: "Your session has expired. Please sign in again." },
    { name: "a non-JSON answer (proxy error page)", mode: { kind: "garbage" } as const, code: "REQUESTS_BAD_RESPONSE", text: "Could not load Pick Me requests." },
  ]) {
    test(`PM-BELL-006: ${c.name} → "${c.text}" with Ref: ${c.code} @regression @negative @prod`, async ({ page, frDashboardPage, appWrites }) => {
      const popup = new FrPickmeRequestsPopup(page);
      await PickmeRequestsMock.install(page, c.mode);
      const pickmeErrors = recordPickmeErrors(page);
      await frDashboardPage.goto(getBaseUrl());
      appWrites.reset();
      await openBell(page, popup);
      const error = popup.popup.locator(".pickme-load-error");
      await expect(error).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
      await expect(error).toHaveAttribute("data-error-code", c.code);
      await expect(error).toContainText(c.text);
      await expect(error.locator(".pickme-load-ref")).toHaveText(`Ref: ${c.code}`);
      expect(pickmeErrors()).toEqual([]);
      appWrites.expectNone();
    });
  }

  test("PM-BELL-006: a REFRESH fails after a good load → \"Could not refresh … may be out of date\" and the last cards stay @regression @negative @prod", async ({
    page,
    frDashboardPage,
    appWrites,
  }) => {
    const popup = new FrPickmeRequestsPopup(page);
    const mock = await PickmeRequestsMock.install(page, { kind: "fakePending" });
    await frDashboardPage.goto(getBaseUrl());
    appWrites.reset();
    const card = await popup.openAndFind(FAKE_REQUEST_UID);
    await expect(card).toContainText(FAKE_RIDER_NAME);

    mock.mode = { kind: "http", status: 502 };
    await test.step("the bell reloads while the server fails", async () => {
      await page.locator("#notificationBtn").click(); // close
      await page.locator("#notificationBtn").click(); // open again: reloads
      await expect(popup.popup.locator(".pickme-load-error")).toContainText("Could not refresh Pick Me requests. The list below may be out of date.", { timeout: TIMEOUTS.NAVIGATION });
      await expect(popup.popup.locator(".pickme-load-ref")).toHaveText("Ref: REQUESTS_HTTP_502");
    });
    await expect(card, "the last good snapshot stays").toBeVisible();
    appWrites.expectNone();
  });
});

test.describe("Pick Me — the Assign panel when the driver list fails @fr-pickme @operator", () => {
  for (const refuse of [false, true]) {
    test(`PM-ASG-006: pickme-drivers ${refuse ? "answers code 500" : "fails (HTTP 500)"} → "Could not load drivers. Please try again."; ASSIGN stays disabled and nothing is sent @regression @negative @prod`, async ({
      page,
      frDashboardPage,
      appWrites,
    }) => {
      const popup = new FrPickmeRequestsPopup(page);
      await PickmeRequestsMock.install(page, { kind: "fakePending" });
      const driverApi = await blockDriverApi(page, { refuse });
      const pickmeErrors = recordPickmeErrors(page);
      await frDashboardPage.goto(getBaseUrl());
      appWrites.reset();
      await popup.openAndFind(FAKE_REQUEST_UID);
      const toasts = await popup.recordToasts();

      await test.step("Assign opens the panel; the driver list says it could not load", async () => {
        await popup.card(FAKE_REQUEST_UID).locator(".assign-btn").click();
        await expect(popup.assignPanel).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
        await expect(popup.assignPanel.locator(".driver-list-empty")).toHaveText("Could not load drivers. Please try again.", { timeout: TIMEOUTS.NAVIGATION });
        await expect(popup.driverRows).toHaveCount(0);
        expect(driverApi.driverLists()).toBeGreaterThan(0);
      });

      await test.step("with no driver to pick, ASSIGN stays disabled (since 2026-12-08; it used to toast \"Choose a driver first.\"); nothing sent", async () => {
        await expect(popup.assignConfirmButton).toBeDisabled();
        await expect(popup.assignConfirmButton).toHaveText("ASSIGN DRIVER");
        await popup.assignConfirmButton.click({ force: true });
        expect(await toasts(), "no toast for a disabled button").not.toContain("Assign Driver | Choose a driver first.");
        expect(driverApi.actions(), "pickme-action calls").toBe(0);
      });

      await popup.assignCancelButton.click();
      await expect(popup.assignPanel).toHaveCount(0);
      expect(pickmeErrors()).toEqual([]);
      expect(realWrites(appWrites.list())).toEqual([]);
    });
  }
});

test.describe("Pick Me — map services down (Google Maps SDK, routing: Google or GraphHopper) @fr-pickme @operator", () => {
  test("PM-MAP-010: Google Maps does not load → the Pick Me map stays silent (no errors), the bell still lists requests and opens Assign @regression @negative @prod", async ({
    page,
    frDashboardPage,
    appWrites,
  }) => {
    const popup = new FrPickmeRequestsPopup(page);
    await blockGoogleMaps(page);
    await PickmeRequestsMock.install(page, { kind: "fakePending" });
    const driverApi = await blockDriverApi(page);
    const pickmeErrors = recordPickmeErrors(page);
    await frDashboardPage.goto(getBaseUrl());
    appWrites.reset();

    expect(await page.evaluate(() => typeof (window as unknown as { google?: { maps?: unknown } }).google?.maps), "no Google Maps on the page").toBe("undefined");
    await test.step("the bell lists the request and Assign opens its panel", async () => {
      await popup.openAndFind(FAKE_REQUEST_UID);
      await popup.card(FAKE_REQUEST_UID).locator(".assign-btn").click();
      await expect(popup.assignPanel).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
    });
    await test.step("the map's Pick Me parts are not drawn", async () => {
      await expect(page.locator(".pm-banner:visible, .pm-chip-stop:visible")).toHaveCount(0);
    });
    expect(driverApi.actions()).toBe(0);
    expect(pickmeErrors(), "errors thrown by the Pick Me scripts").toEqual([]);
    expect(realWrites(appWrites.list())).toEqual([]);
  });

  test("PM-MAP-010: the routing provider is down (GraphHopper /maps/* or Google Directions/Distance Matrix) → Pick Me works: bell, stop chip, map card; the Pick Me UI makes no routing call @regression @negative @prod", async ({
    page,
    frDashboardPage,
    appWrites,
  }) => {
    const popup = new FrPickmeRequestsPopup(page);
    const routingCalls = await blockRouting(page);
    await PickmeRequestsMock.install(page, { kind: "fakePending" });
    const driverApi = await blockDriverApi(page);
    const pickmeErrors = recordPickmeErrors(page);
    await frDashboardPage.goto(getBaseUrl());
    const provider = await page.evaluate(() => (window as unknown as { MAP_SERVICE_CONFIG?: { service?: string } }).MAP_SERVICE_CONFIG?.service ?? "google");
    test.info().annotations.push({ type: "routing provider", description: provider });
    appWrites.reset();
    const before = routingCalls();

    await test.step(`(${provider}) the bell lists the request`, async () => {
      await popup.openAndFind(FAKE_REQUEST_UID);
    });
    await test.step("the stop chip appears on the map and opens the map card with the rider", async () => {
      await page.locator("#notificationBtn").click(); // close the bell: the card opens where the popup sits
      const chip = page.locator(".pm-chip-stop").first();
      await expect(chip).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
      await chip.click();
      await expect(page.locator(".pm-card")).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
      await expect(page.locator(".pm-card")).toContainText(FAKE_RIDER_NAME);
    });
    expect(routingCalls() - before, "routing calls from the Pick Me UI").toBe(0);
    expect(driverApi.actions()).toBe(0);
    expect(pickmeErrors(), "errors thrown by the Pick Me scripts").toEqual([]);
    expect(realWrites(appWrites.list())).toEqual([]);
  });
});
