import { test, expect } from "./fixtures/pickme-live-fixtures";
import { getBaseUrl } from "./fixtures/pickme-test-data";
import { TIMEOUTS } from "../../constants";

/**
 * Pick Me, the operator creates a request for a rider (plan section PM-CRT,
 * phase P4; E2E-003 operator side): Create Pick Me Request on /dashboard.
 *
 * - The form tests never save: pickmeCreateRequest is blocked
 *   (`blockedWrites`) and each test proves nothing was attempted.
 * - The create tests (@crud, staging only) submit for REAL with the team's
 *   test phone (+91, set explicitly so the text can never reach a stranger),
 *   which texts that phone. The rider cannot cancel an operator's request,
 *   so `operatorRequests` closes each one through the driver API afterwards
 *   and fails the test if one stays open.
 * - Serial (one active request per phone); run with PW_WORKERS=1.
 * - Skips when the route takes no requests right now (API reason).
 */

test.use({ pickmeRole: "operator" });
// A dashboard load (~30-45 s on staging) plus the create options (the button
// shows up to ~20 s later) and, for the live tests, real creates: more than
// the default 90 s.
test.describe.configure({ mode: "serial", timeout: 240_000 });

const NAME = "QA PM Created";
const NOTE = "Playwright automation - closed automatically";

test.describe("Pick Me — Create Pick Me Request form (nothing saved) @fr-pickme @operator", () => {
  test.beforeEach(async ({ frDashboardPage }) => {
    await frDashboardPage.goto(getBaseUrl());
  });

  test("PM-CRT-001: the form lists the org's Fixed Route routes and, for a route, only its on-demand stops @regression", async ({
    createPanel: form,
    pickmeApi,
    pickmeLive,
    blockedWrites,
  }) => {
    const options = await pickmeApi.createOptions();
    expect(options.status, "pickmeCreateOptions answers").toBe(true);
    const routes = options.data?.routes ?? [];
    await form.open();

    await test.step("routes = the server's Fixed Route routes", async () => {
      expect((await form.optionValues(form.routeSelect)).sort()).toEqual(routes.map((r) => String(r.route_id)).sort());
      await expect(form.stopPicker).toBeDisabled();
    });

    await test.step("stops = that route's on-demand stops only", async () => {
      await form.chooseRoute(pickmeLive.route.id);
      const expected = (routes.find((r) => r.route_id === pickmeLive.route.id)?.stops ?? []).map((s) => String(s.stop_id));
      expect(expected, "the org's on-demand stop is offered").toContain(String(pickmeLive.onDemandStop.id));
      expect((await form.optionValues(form.stopSelect)).sort()).toEqual(expected.sort());
    });

    await form.closeButton.click();
    await expect(form.panel).toBeHidden();
    blockedWrites.expectNone();
  });

  test("PM-CRT-005: field rules show the form's messages after a submit attempt; Clear empties the form; nothing is sent @regression @negative", async ({
    createPanel: form,
    pickmeLive,
    pickmeRouteOpen,
    blockedWrites,
  }) => {
    void pickmeRouteOpen; // an open route, so the stop line shows field errors, not "closed"
    await form.open();

    await test.step("empty form: both sections ask for input", async () => {
      await form.dispatchButton.click();
      await expect(form.stopError).toHaveText("Please select a route and an on-demand stop");
      await expect(form.riderError).toHaveText("Please enter rider information");
    });

    await test.step("route without a stop", async () => {
      await form.chooseRoute(pickmeLive.route.id);
      await expect(form.stopError).toHaveText("Please select an on-demand stop");
    });

    await test.step("digits are dropped as typed (since 2026-12-08), so a name of digits leaves the field empty", async () => {
      await form.chooseStop(pickmeLive.onDemandStop.id);
      await expect(form.stopError).toHaveText("");
      await form.nameInput.pressSequentially("1234");
      await expect(form.nameInput).toHaveValue("");
      await expect(form.riderError).toHaveText("Please enter rider information");
    });

    await test.step("a name with one letter", async () => {
      await form.nameInput.fill("A");
      await expect(form.riderError).toHaveText("Please enter a valid name");
    });

    await test.step("a name and no phone, then a too-short phone", async () => {
      await form.nameInput.fill(NAME);
      await expect(form.riderError).toHaveText("Please enter a valid phone number");
      await form.phoneInput.fill("123");
      await expect(form.riderError).toHaveText("Please enter a valid phone number");
    });

    await test.step("riders: 1 to the form's maximum", async () => {
      const labels = await form.ridersSelect.locator("option").allInnerTexts();
      expect(labels[0]).toBe("1 Rider");
      expect(labels.slice(1).every((l, i) => l === `${i + 2} Riders`), labels.join(", ")).toBe(true);
    });

    await test.step("Clear empties every field and error", async () => {
      await form.noteInput.fill(NOTE);
      await form.clearButton.click();
      await expect(form.nameInput).toHaveValue("");
      await expect(form.phoneInput).toHaveValue("");
      await expect(form.noteInput).toHaveValue("");
      await expect(form.ridersSelect).toHaveValue("1");
      await expect(form.routeSelect).toHaveValue("");
      await expect(form.stopError).toHaveText("");
      await expect(form.riderError).toHaveText("");
    });

    blockedWrites.expectNone();
  });
});

test.describe("Pick Me — the operator creates a real request @fr-pickme @operator @crud @e2e", () => {
  test.beforeEach(async ({ frDashboardPage }) => {
    await frDashboardPage.goto(getBaseUrl());
  });

  /** Fill the form for the team's test phone; asserts +91 before anything can be sent. */
  async function fillForTestPhone(form: import("../../pages/FRPickMe/fr-pickme-create.page").FrPickmeCreatePanel, live: import("./fixtures/pickme-live-fixtures").PickmeLiveSetup) {
    await form.chooseRoute(live.route.id);
    await form.chooseStop(live.onDemandStop.id);
    await form.nameInput.fill(NAME);
    await form.chooseRiders(2);
    await form.setPhoneCountry("in");
    await form.phoneInput.fill(live.riderPhone.number);
    expect(await form.phoneDialCode(), "the phone field is on +91 (team test phone)").toBe(live.riderPhone.countryCode.replace("+", ""));
    await form.noteInput.fill(NOTE);
    await expect(form.riderError).toHaveText("");
  }

  test("PM-CRT-002: Create Dispatch creates a pending request: toast, card \"Created by you\" with riders and stop, drivers are offered it @regression", async ({
    page,
    frDashboardPage,
    createPanel: form,
    requestsPopup: popup,
    pickmeLive,
    pickmeDrivers,
    pickmeRouteOpen,
    operatorRequests,
  }) => {
    void pickmeRouteOpen;
    await form.open();
    await fillForTestPhone(form, pickmeLive);
    const toasts = await popup.recordToasts();

    const uid = await test.step("submit: the server creates it with what the form says", async () => {
      const response = page.waitForResponse((r) => /\/web\/dashboard\/pickmeCreateRequest\b/.test(r.url()), { timeout: TIMEOUTS.NAVIGATION });
      await form.dispatchButton.click();
      const res = await response;
      const sent = new URLSearchParams(res.request().postData() ?? "");
      expect(Object.fromEntries(["route_id", "stop_id", "riders", "rider_name", "country_code", "rider_phone", "note"].map((k) => [k, sent.get(k)]))).toEqual({
        route_id: String(pickmeLive.route.id),
        stop_id: String(pickmeLive.onDemandStop.id),
        riders: "2",
        rider_name: NAME,
        country_code: pickmeLive.riderPhone.countryCode,
        rider_phone: pickmeLive.riderPhone.number,
        note: NOTE,
      });
      const body = (await res.json()) as { status?: boolean; message?: string; data?: { uid?: string } };
        expect(body.status, body.message).toBe(true);
      const created = String(body.data?.uid);
      operatorRequests.push(created);
      return created;
    });

    await test.step("the panel closes and the page's green toaster says \"Pick Me request created\"", async () => {
      await expect(form.panel).toBeHidden();
      // Read from the record: the socket's "New Ride Request" toast for the
      // same request can replace this one within a second.
      await expect
        .poll(toasts, { timeout: TIMEOUTS.NAVIGATION })
        .toContain("toaster:success | Pick Me request created");
    });

    await test.step("the bell shows it pending, created by this operator, 2 riders at the stop", async () => {
      // Create Dispatch opens the map's assign card on its own (up to ~10 s
      // later), right where the bell popup opens: read the bell on a fresh
      // load. PM-CRT-003 covers the map card.
      await frDashboardPage.goto(getBaseUrl());
      const card = await popup.openAndFind(uid);
      await expect(card).toHaveAttribute("data-status", "pending");
      await expect(card.locator(".pmn-by")).toHaveText("Created by you");
      await expect(card.locator(".notification-count")).toContainText(/2 riders/i);
      await expect(card.locator(".notification-count")).toContainText(NAME);
      await expect(card).toContainText(pickmeLive.onDemandStop.name);
    });

    await test.step("drivers are offered it as pending", async () => {
      const row = await pickmeDrivers[0].findRequest(pickmeLive.route.id, uid);
      expect(row?.status).toBe("pending");
    });
  });

  test("PM-CRT-003 / ASG-002: after Create Dispatch the map's assign card opens for the new request; assigning from it gives the request to that driver @regression", async ({
    page,
    createPanel: form,
    requestsPopup: popup,
    pickmeLive,
    pickmeDrivers,
    pickmeRouteOpen,
    operatorRequests,
    frDashboardPage,
  }) => {
    void pickmeRouteOpen;
    const [driver] = pickmeDrivers;
    // A shuttle on the request's route: another route's shuttle makes ASSIGN ask to change its route.
    await driver.holdShuttle(await frDashboardPage.shuttleVinsOnRoute(pickmeLive.route.id));
    await form.open();
    await fillForTestPhone(form, pickmeLive);
    const response = page.waitForResponse((r) => /\/web\/dashboard\/pickmeCreateRequest\b/.test(r.url()), { timeout: TIMEOUTS.NAVIGATION });
    await form.dispatchButton.click();
    const body = (await (await response).json()) as { status?: boolean; message?: string; data?: { uid?: string } };
    expect(body.status, body.message).toBe(true);
    const uid = String(body.data?.uid);
    operatorRequests.push(uid);

    await test.step("the map card opens on the new request with its drivers", async () => {
      await expect(form.mapCard).toBeVisible({ timeout: 30_000 });
      await expect(form.mapCard).toContainText(NAME);
      await expect(form.mapCandidate(driver.account.name)).toBeVisible({ timeout: 30_000 });
    });

    await test.step("choose the driver and ASSIGN from the map card", async () => {
      await form.mapCandidate(driver.account.name).click();
      const assignButton = form.mapCard.locator(".pm-assign");
      await expect(assignButton).toHaveText(`ASSIGN ${driver.account.name.split(" ")[0]!.toUpperCase()}`);
      const action = page.waitForResponse((r) => r.request().method() === "POST" && /\/driver\/api\/v1\/pickme-action\b/.test(r.url()), { timeout: TIMEOUTS.NAVIGATION });
      await assignButton.click();
      const answer = (await (await action).json()) as { code?: number; message?: string };
      expect(answer.code, answer.message).toBe(200);
    });

    await test.step("the bell card shows it accepted by the driver; the driver has it", async () => {
      const card = await popup.openAndFind(uid);
      await expect(card).toHaveAttribute("data-status", "accepted");
      await expect(card.locator(".pmn-driver")).toHaveText(driver.account.name);
      expect((await driver.findRequest(pickmeLive.route.id, uid))?.accepted_by_me).toBe(true);
    });
  });

  test("PM-CRT-011 / CRT-009: a double-click on Create Dispatch sends one request; the same phone again while it is open makes a second, separate request (operators are not limited) @regression @edge", async ({
    page,
    frDashboardPage,
    createPanel: form,
    requestsPopup: popup,
    pickmeLive,
    pickmeRouteOpen,
    operatorRequests,
  }) => {
    void pickmeRouteOpen;
    const posts: string[] = [];
    page.on("request", (r) => {
      if (/\/web\/dashboard\/pickmeCreateRequest\b/.test(r.url())) posts.push(r.url());
    });
    type Created = { status?: boolean; message?: string; data?: { uid?: string; status?: string } };

    const first = await test.step("double-click Create Dispatch: one request is sent and created", async () => {
      await form.open();
      await fillForTestPhone(form, pickmeLive);
      const response = page.waitForResponse((r) => /\/web\/dashboard\/pickmeCreateRequest\b/.test(r.url()), { timeout: TIMEOUTS.NAVIGATION });
      await form.dispatchButton.dblclick();
      const body = (await (await response).json()) as Created;
      expect(body.status, body.message).toBe(true);
      operatorRequests.push(String(body.data?.uid));
      await expect(form.panel).toBeHidden();
      expect(posts, "pickmeCreateRequest calls after a double-click").toHaveLength(1);
      return String(body.data?.uid);
    });

    const second = await test.step("the same phone and stop again: a second request is created (rider API: an operator is not limited)", async () => {
      // A fresh load: the map card the first create may open sits over the form.
      await frDashboardPage.goto(getBaseUrl());
      await form.open();
      await fillForTestPhone(form, pickmeLive);
      const response = page.waitForResponse((r) => /\/web\/dashboard\/pickmeCreateRequest\b/.test(r.url()), { timeout: TIMEOUTS.NAVIGATION });
      await form.dispatchButton.click();
      const body = (await (await response).json()) as Created;
      expect(body.status, body.message).toBe(true);
      operatorRequests.push(String(body.data?.uid));
      expect(body.data?.uid, "a new request, not the open one").not.toBe(first);
      expect(posts).toHaveLength(2);
      await expect(form.panel).toBeHidden();
      return String(body.data?.uid);
    });

    await test.step("the bell shows both, pending", async () => {
      // A fresh load: the map card the second create opens covers the bell popup.
      await frDashboardPage.goto(getBaseUrl());
      await expect(await popup.openAndFind(first)).toHaveAttribute("data-status", "pending");
      await expect(popup.card(second)).toHaveAttribute("data-status", "pending");
    });
  });
});
