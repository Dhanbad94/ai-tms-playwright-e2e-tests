import type { APIRequestContext, TestInfo } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-live-fixtures";
import { envName, getBaseUrl, PICKME_ORG, PICKME_RIDER_HOSTS, PICKME_TEMP_SCHEDULE_ROUTE } from "./fixtures/pickme-test-data";
import { TIMEOUTS } from "../../constants";
import { PickmeApi, type PickmeCreateRoute } from "../../pages/FRPickMe";
import { FrPickmeRequestsPopup } from "../../pages/FRPickMe/fr-pickme-requests.page";
import { operatorCreateCheck, PickmeRawRider, type OperatorCreateFields } from "../../pages/FRPickMe/pickme-validation-api";
import { FAKE_WAIT_DISPLAY_TIME, fakeWaitUid, mockWaitingRequests, type FakeWait } from "../../pages/FRPickMe/pickme-waiting-mock";

/**
 * Pick Me input rules and contracts (plan PM-API-004 / 006, PM-RID-004 / 008 /
 * 011, PM-CRT-008 / 010, PM-BELL-009; additions PM-API-010, PM-RID-014 / 015,
 * PM-CRT-012), on both doors a request comes in by:
 *
 * - the rider API (TMSRiderAPI global/validation.js pickMeRequest, Joi;
 *   controllers/rider/fr_rider_action.js createPickMeRequest), called raw
 *   (PickmeRawRider) with NO country code and a letters-only phone, so nothing
 *   it creates can text anyone. Requests that pass are cancelled as the rider.
 * - the operator's web/dashboard/pickmeCreateRequest (TMSLive Dashboard.php),
 *   always with an EMPTY country code: it collects every field error before
 *   calling the rider API, so these calls are always refused and send nothing.
 *
 * Plus the operator's form limits (never submitted), the session-expired path
 * (cookies cleared before the submit, so it never reaches a create), and the
 * waiting-time labels on a mocked list (nothing saved).
 *
 * Staging only except PM-BELL-009 (read-only, mocked). Uses the unscheduled
 * route (PICKME_TEMP_SCHEDULE_ROUTE): don't run it at the same time as
 * pickme-route-schedule-crud.spec.ts. Known bugs are `test.fail` with the date found.
 */

const baseUrl = getBaseUrl();
const ROUTE = PICKME_TEMP_SCHEDULE_ROUTE.routeId;
const NOTE = "QA-PM validation test (no phone), cancelled by the test";

function letters(count: number): string {
  return Array.from({ length: count }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
}

// ---------------------------------------------------------------------------------------------- rider API

test.describe("Pick Me validation: rider API (no phone, staging) @fr-pickme @manager @crud", () => {
  test.use({ pickmeRequired: false });
  test.describe.configure({ mode: "serial", retries: 0, timeout: 5 * 60 * 1000 });
  test.skip(envName() !== "staging", "Calls the rider API and creates Pick Me requests: staging only");

  let riders: PickmeRawRider[] = [];
  let contexts: APIRequestContext[] = [];
  let route: PickmeCreateRoute | undefined;
  let otherRoute: PickmeCreateRoute | undefined;

  async function newRider(playwright: { request: { newContext(): Promise<APIRequestContext> } }, testInfo: TestInfo): Promise<PickmeRawRider> {
    const context = await playwright.request.newContext();
    contexts.push(context);
    const rider = await PickmeRawRider.guest(context, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-pmval-${testInfo.testId.slice(0, 8)}-${riders.length}-${Date.now().toString(36)}`);
    riders.push(rider);
    return rider;
  }

  function body(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return { route_id: ROUTE, stop_id: route!.stops[0].stop_id, requested_capacity: 1, rider_name: "QA PM Validation", rider_phone: `no-phone-${letters(8)}`, note: NOTE, ...overrides };
  }

  async function requireOpen(pickmeApi: PickmeApi): Promise<void> {
    const open = await pickmeApi.availability(ROUTE);
    test.skip(!open.data?.open, `The route doesn't take requests now: ${JSON.stringify(open.data)} (a temporary schedule left on it?)`);
  }

  async function operatorRow(pickmeApi: PickmeApi, uid: string): Promise<Record<string, unknown> | undefined> {
    const list = await pickmeApi.requests();
    return [...list.data.today, ...list.data.history].find((row) => String((row as Record<string, unknown>).uid) === uid) as Record<string, unknown> | undefined;
  }

  test.beforeEach(async ({ pickmeApi }) => {
    riders = [];
    contexts = [];
    const routes = (await pickmeApi.createOptions()).data?.routes ?? [];
    route = routes.find((r) => r.route_id === ROUTE);
    otherRoute = routes.find((r) => r.route_id !== ROUTE && r.stops.length > 0);
    test.skip(!route || route.stops.length === 0, "The unscheduled route has no on-demand stop");
  });

  test.afterEach(async ({ pickmeApi }, testInfo) => {
    const errors: string[] = [];
    const lines: string[] = [];
    for (const rider of riders) {
      try {
        lines.push(...(await rider.cancelEverythingCreated()));
      } catch (error) {
        errors.push((error as Error).message);
      }
    }
    const uids = riders.flatMap((r) => r.created.map((c) => c.uid));
    if (uids.length) {
      const today = (await pickmeApi.requests()).data.today as Record<string, unknown>[];
      expect.soft(today.filter((row) => uids.includes(String(row.uid)) && row.bucket === "active"), "none of this test's requests is still active").toEqual([]);
    }
    testInfo.annotations.push({ type: "restored", description: lines.join("; ") || "nothing created" });
    for (const context of contexts) await context.dispose();
    if (errors.length) throw new Error(`Cleanup failed: ${errors.join("; ")}`);
  });

  test("PM-API-004 / RID-008: every field rule refuses with the field's own message and saves nothing @regression @negative", async ({ playwright }, testInfo) => {
    const rider = await newRider(playwright, testInfo);
    const cases: [string, Record<string, unknown>, string][] = [
      ["route missing", { route_id: undefined }, '"route_id" is required'],
      ["route 0", { route_id: 0 }, '"route_id" must be a positive number'],
      ["route text", { route_id: "abc" }, '"route_id" must be a number'],
      ["route 1.5", { route_id: 1.5 }, '"route_id" must be an integer'],
      ["stop missing", { stop_id: undefined }, '"stop_id" is required'],
      ["stop -1", { stop_id: -1 }, '"stop_id" must be a positive number'],
      ["riders missing", { requested_capacity: undefined }, '"requested_capacity" is required'],
      ["riders text", { requested_capacity: "x" }, '"requested_capacity" must be a number'],
      ["riders 1.5", { requested_capacity: 1.5 }, '"requested_capacity" must be an integer'],
      ["name missing", { rider_name: undefined }, '"rider_name" is required'],
      ["name empty", { rider_name: "" }, '"rider_name" is not allowed to be empty'],
      ["name 101", { rider_name: "Q".repeat(101) }, '"rider_name" length must be less than or equal to 100 characters long'],
      ["phone missing", { rider_phone: undefined }, '"rider_phone" is required'],
      ["phone 5", { rider_phone: letters(5) }, '"rider_phone" length must be at least 6 characters long'],
      ["phone 21", { rider_phone: letters(21) }, '"rider_phone" length must be less than or equal to 20 characters long'],
      ["note 256", { note: "n".repeat(256) }, '"note" length must be less than or equal to 255 characters long'],
    ];
    for (const [label, overrides, message] of cases) {
      await test.step(label, async () => {
        const answer = await rider.create(body(overrides));
        expect(answer.httpStatus, label).toBe(400);
        expect(answer).toMatchObject({ code: 400, message: "Invalid Request", response: { errors: message } });
        expect(answer.response.uid, `${label}: nothing saved`).toBeUndefined();
      });
    }
    expect(rider.created).toEqual([]);
  });

  test("PM-API-004 / RID-008: the limits themselves are accepted: 15 riders, a 100-character name, a 20-character phone, a 255-character note; and 1 / 1 / 6 / empty @regression @edge", async ({
    playwright,
    pickmeApi,
  }, testInfo) => {
    await requireOpen(pickmeApi);
    const max = { requested_capacity: 15, rider_name: `QA PM Max ${"Q".repeat(90)}`, rider_phone: `no-phone-${letters(11)}`, note: "n".repeat(255) };
    const min = { requested_capacity: 1, rider_name: "Q", rider_phone: letters(6), note: "" };
    for (const [label, values] of [["upper limits", max], ["lower limits", min]] as const) {
      await test.step(label, async () => {
        expect(String(values.rider_name).length).toBe(label === "upper limits" ? 100 : 1);
        const rider = await newRider(playwright, testInfo);
        const answer = await rider.create(body(values));
        expect(answer.code, answer.message).toBe(200);
        expect(answer.response).toMatchObject({ existing: false, status: "pending", requested_capacity: values.requested_capacity });
        const saved = await rider.read(String(answer.response.uid), rider.created[0].ownerKey);
        expect(saved.response).toMatchObject({ rider_name: values.rider_name, requested_capacity: values.requested_capacity });
        expect(saved.response.note ?? "", "note kept whole").toBe(values.note);
      });
    }
  });

  test("PM-RID-004: a regular stop of the route, or another route's on-demand stop, is refused: 'This stop is not available for pick up requests' @regression @negative", async ({
    playwright,
  }, testInfo) => {
    const rider = await newRider(playwright, testInfo);
    const onDemand = route!.stops.map((s) => s.stop_id);
    const regular = (await rider.stopIds(ROUTE)).find((id) => !onDemand.includes(id));
    const cases: [string, number | undefined][] = [
      ["a regular (not on-demand) stop of this route", regular],
      ["an on-demand stop of the other route", otherRoute?.stops[0]?.stop_id],
    ];
    for (const [label, stopId] of cases) {
      await test.step(label, async () => {
        test.skip(!stopId, `No stop for: ${label}`);
        const answer = await rider.create(body({ stop_id: stopId }));
        expect(answer).toMatchObject({ code: 204, message: "This stop is not available for pick up requests" });
        expect(answer.response.uid).toBeUndefined();
      });
    }
    expect(rider.created).toEqual([]);
  });

  test("PM-API-010: a rider can't pose as an operator, and a request without a valid rider token is refused @regression @negative @security", async ({ playwright }, testInfo) => {
    const rider = await newRider(playwright, testInfo);
    await test.step("a made-up x-pickme-operator header → 401, never taken as the rider's own request", async () => {
      const answer = await rider.create(body(), { headers: { "x-pickme-operator": "forged.operator.token" } });
      expect(answer.httpStatus).toBe(401);
      expect(answer).toMatchObject({ code: 401, message: "Operator session expired, please reopen the form", response: { reason: "malformed" } });
    });
    await test.step("no rider token → 'Access not allowed'", async () => {
      expect(await rider.create(body(), { auth: "none" })).toMatchObject({ code: 401, message: "Access not allowed" });
    });
    await test.step("an invalid rider token → 'Session Expired or Invalid'", async () => {
      expect(await rider.create(body(), { auth: "invalid" })).toMatchObject({ code: 401, message: "Session Expired or Invalid" });
    });
    expect(rider.created, "nothing was saved").toEqual([]);
  });

  test("PM-RID-011: HTML and accents in the name and note are stored as sent and shown as text on the operator's card, live and after a reload @regression @edge @security", async ({
    playwright,
    pickmeApi,
    page,
    frDashboardPage,
  }, testInfo) => {
    await requireOpen(pickmeApi);
    const name = 'QA PM <b data-qa="pm-markup">Bold</b> Ünïcødé';
    const note = 'note <i data-qa="pm-markup">it</i> & "quotes" é';
    await frDashboardPage.goto(baseUrl);
    const popup = new FrPickmeRequestsPopup(page);
    const rider = await newRider(playwright, testInfo);
    const answer = await rider.create(body({ rider_name: name, note }));
    expect(answer.code, answer.message).toBe(200);
    const uid = String(answer.response.uid);

    await test.step("stored exactly as sent (rider read, operator list)", async () => {
      expect((await rider.read(uid, rider.created[0].ownerKey)).response).toMatchObject({ rider_name: name, note });
      expect(await operatorRow(pickmeApi, uid)).toMatchObject({ rider_name: name, note });
    });
    await test.step("the live card (socket) shows the name as text; no element is made from it", async () => {
      await expect(popup.card(uid)).toBeAttached({ timeout: TIMEOUTS.NAVIGATION });
      await expect(popup.card(uid)).toContainText(name);
      await expect(page.locator('[data-qa="pm-markup"]')).toHaveCount(0);
    });
    await test.step("after a reload the list card shows it as text too", async () => {
      await frDashboardPage.goto(baseUrl);
      const card = await popup.openAndFind(uid);
      await expect(card).toContainText(name);
      await expect(page.locator('[data-qa="pm-markup"]')).toHaveCount(0);
    });
  });

  test("PM-RID-014: an emoji in the rider's name and note reaches the operator unchanged @regression @edge", async ({ playwright, pickmeApi }, testInfo) => {
    test.fail(
      true,
      "Known bug (2026-12-07): the rider API keeps the emoji, but TMSLive's pickmeRequests returns '?' in its place (name and note). " +
        "When this passes, delete this test.fail line."
    );
    await requireOpen(pickmeApi);
    const rider = await newRider(playwright, testInfo);
    const answer = await rider.create(body({ rider_name: "QA PM Emoji 🚐", note: "note 🚐" }));
    expect(answer.code, answer.message).toBe(200);
    const uid = String(answer.response.uid);
    expect((await rider.read(uid, rider.created[0].ownerKey)).response, "the rider API keeps it").toMatchObject({ rider_name: "QA PM Emoji 🚐" });
    expect(await operatorRow(pickmeApi, uid), "the operator's list").toMatchObject({ rider_name: "QA PM Emoji 🚐", note: "note 🚐" });
  });

  test("PM-RID-015: a name of only spaces is refused like an empty one @regression @negative", async ({ playwright, pickmeApi }, testInfo) => {
    test.fail(
      true,
      "Known bug (2026-12-07): TMSRiderAPI pickMeRequest (Joi rider_name min 1, no trim) saves a pending request named '   '. " +
        "When this passes, delete this test.fail line."
    );
    await requireOpen(pickmeApi);
    const rider = await newRider(playwright, testInfo);
    const answer = await rider.create(body({ rider_name: "   " }));
    expect(answer.response.uid, "nothing saved").toBeUndefined();
    expect(answer.code).toBe(400);
  });
});

// ---------------------------------------------------------------------------------------------- operator endpoint and form

test.describe("Pick Me validation: operator create (always refused, staging) @fr-pickme @operator", () => {
  test.use({ pickmeRole: "operator", pickmeRequired: true });
  test.describe.configure({ mode: "serial", timeout: 4 * 60 * 1000 });
  test.skip(envName() !== "staging", "Staging only");

  let fields: OperatorCreateFields;
  let route: PickmeCreateRoute;

  test.beforeEach(async ({ frDashboardPage, pickmeApi }) => {
    const routes = (await pickmeApi.createOptions()).data?.routes ?? [];
    const found = routes.find((r) => r.route_id === ROUTE);
    test.skip(!found || found.stops.length === 0, "The unscheduled route has no on-demand stop");
    route = found!;
    fields = { route_id: ROUTE, stop_id: route.stops[0].stop_id, riders: 1, rider_name: "QA PM Operator Check", rider_phone: "abcdef", note: "check" };
    await frDashboardPage.goto(baseUrl);
  });

  test("PM-CRT-012: the server checks each field on its own: riders 1 to the org's maximum, a name with letters, an on-demand stop of the route, a note up to 255 @regression @negative", async ({
    page,
    playwright,
    pickmeApi,
  }, testInfo) => {
    const phoneError = { rider_phone: "Please enter a valid phone number" };
    await test.step("baseline: only the (always empty) country code is wrong", async () => {
      const answer = await operatorCreateCheck(page, fields);
      expect(answer).toMatchObject({ status: false, code: "INVALID" });
      expect(answer.errors).toEqual(phoneError);
    });

    const context = await playwright.request.newContext();
    const rider = await PickmeRawRider.guest(context, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-pmval-op-${testInfo.testId.slice(0, 8)}-${Date.now().toString(36)}`);
    const regular = (await rider.stopIds(ROUTE)).find((id) => !route.stops.some((s) => s.stop_id === id));
    await context.dispose();
    const other = ((await pickmeApi.createOptions()).data?.routes ?? []).find((r) => r.route_id !== ROUTE && r.stops.length > 0)?.stops[0]?.stop_id;

    const stopError = { stop: "Please select a route and an on-demand stop" };
    const ridersError = { riders: "Select how many riders" };
    // Operation Settings "Maximum riders per request" (TMSLive 3fa34edf60, 2026-12-08): default 4, at most 15.
    const maxRiders = Number((await pickmeApi.createOptions()).data?.max_riders ?? 4);
    testInfo.annotations.push({ type: "max riders", description: String(maxRiders) });
    const tooManyError = { riders: `A request can have up to ${maxRiders} rider${maxRiders === 1 ? "" : "s"}. Make another request for the rest.` };
    const nameError = { rider_name: "Please enter the rider name" };
    const cases: [string, Partial<OperatorCreateFields> | undefined, Record<string, string>][] = [
      ["0 riders", { riders: 0 }, ridersError],
      [`${maxRiders + 1} riders (one above the org's maximum)`, { riders: maxRiders + 1 }, tooManyError],
      ["riders as text", { riders: "x" }, ridersError],
      ["a name with no letters (symbols and digits are removed)", { rider_name: "@@ 123 ##" }, nameError],
      ["a name that is only HTML tags", { rider_name: "<b></b><i></i>" }, nameError],
      ["a 256-character note", { note: "n".repeat(256) }, { note: "Notes can be up to 255 characters" }],
      ["route 0", { route_id: 0 }, stopError],
      ["a regular stop of the route", regular ? { stop_id: regular } : undefined, stopError],
      ["another route's on-demand stop", other ? { stop_id: other } : undefined, stopError],
    ];
    for (const [label, bad, error] of cases) {
      await test.step(label, async () => {
        test.skip(!bad, `No data for: ${label}`);
        const answer = await operatorCreateCheck(page, { ...fields, ...bad });
        expect(answer.code, label).toBe("INVALID");
        expect(answer.errors, label).toEqual({ ...error, ...phoneError });
      });
    }
  });

  test("PM-API-006: a create without the page's CSRF token is refused before any field check @regression @negative @security", async ({ page }) => {
    test.fail(
      true,
      "Known bug (2026-12-07, staging): web/dashboard/pickmeCreateRequest answers a POST with no csrf_token, or a wrong one, " +
        "exactly like a valid one (config.php has csrf_protection TRUE). When this passes, delete this test.fail line."
    );
    for (const csrf of ["none", "wrong"] as const) {
      await test.step(`csrf_token: ${csrf}`, async () => {
        const answer = await operatorCreateCheck(page, fields, csrf);
        expect(answer.code, "never reaches the field checks").not.toBe("INVALID");
        expect(answer.httpStatus).toBe(403);
      });
    }
  });

  test("PM-CRT-010: the form caps the name at 50 and the note at 255 characters and keeps digits only in the phone; nothing is sent @regression @edge", async ({
    createPanel: form,
    blockedWrites,
  }) => {
    await form.open();
    await form.chooseRoute(ROUTE);
    await form.nameInput.fill("Q".repeat(60));
    await expect(form.nameInput).toHaveValue("Q".repeat(50));
    await form.noteInput.fill("n".repeat(300));
    await expect(form.noteInput).toHaveValue("n".repeat(255));
    await form.phoneInput.fill("");
    await form.phoneInput.pressSequentially("ab-(1)2 c");
    expect((await form.phoneInput.inputValue()).replace(/\d/g, "#"), "only the digits stay").toBe("##");
    await form.clearButton.click();
    blockedWrites.expectNone();
  });

  test("PM-CRT-008: when the session has ended, Create Dispatch says so ('Your session has expired. Please sign in again.') @regression @negative", async ({
    page,
    context,
    createPanel: form,
    pickmeLive: live,
  }) => {
    test.fail(
      true,
      "Known bug (2026-12-07): signed out, pickmeCreateRequest redirects (303) to /login before the controller's SESSION_REQUIRED answer, " +
        "and pickme-create.js shows 'Could not reach the server. Please retry.'. When this passes, delete this test.fail line."
    );
    await form.open();
    await form.chooseRoute(live.route.id);
    await form.stopSelect.selectOption(String(live.onDemandStop.id));
    await form.nameInput.fill("QA PM Session Ended");
    await form.ridersSelect.selectOption("1");
    // The team's test phone (as PM-CRT-002), so even a create could only text the team
    await form.setPhoneCountry("in");
    await form.phoneInput.fill(live.riderPhone.number);
    expect(await form.phoneDialCode(), "the phone field is on +91 (team test phone)").toBe(live.riderPhone.countryCode.replace("+", ""));

    // End the session: no cookies in the browser, and none on the create call either
    let cookieSent = true;
    await page.route(/\/web\/dashboard\/pickmeCreateRequest\b/, async (r) => {
      const headers = { ...r.request().headers() };
      cookieSent = "cookie" in headers;
      delete headers.cookie;
      await r.continue({ headers });
    });
    await context.clearCookies();
    const answered = page.waitForResponse(/\/web\/dashboard\/pickmeCreateRequest\b/, { timeout: TIMEOUTS.NAVIGATION });
    await form.dispatchButton.click();
    const response = await answered;
    expect(cookieSent, "the create call carried no session").toBe(false);
    expect(response.status(), "never created: sent to login").not.toBe(200);
    await expect(form.submitError).toHaveText("Your session has expired. Please sign in again.");
  });
});

// ---------------------------------------------------------------------------------------------- waiting time (mocked)

test.describe("Pick Me validation: waiting-time labels (mocked list, read-only) @fr-pickme @operator", () => {
  test.use({ pickmeRole: "operator", pickmeRequired: true });

  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("PM-BELL-009: a pending card says how long it has waited (Just now, min, h, h min; the time after a day) and turns late at 10 min @regression @edge @prod", async ({
    page,
    frDashboardPage,
    appWrites,
  }) => {
    // Half a minute past each mark, so a render a few seconds later shows the same text
    const waits: (FakeWait & { text: string; late: boolean })[] = [
      { label: "now", ageSeconds: 20, text: "Just now", late: false },
      { label: "9m", ageSeconds: 9 * 60 + 30, text: "Waiting 9 min", late: false },
      { label: "10m", ageSeconds: 10 * 60 + 30, text: "Waiting 10 min", late: true },
      { label: "2h", ageSeconds: 120 * 60 + 30, text: "Waiting 2 h", late: true },
      { label: "2h5m", ageSeconds: 125 * 60 + 30, text: "Waiting 2 h 5 min", late: true },
      { label: "1d", ageSeconds: 24 * 3600 + 30, text: FAKE_WAIT_DISPLAY_TIME, late: true },
    ];
    const mock = await mockWaitingRequests(page, waits);
    await frDashboardPage.goto(baseUrl);
    appWrites.reset();
    await frDashboardPage.openRequests();
    test.skip(!mock.usable(), "No Pick Me request on the org to copy a card from");
    for (const [index, wait] of waits.entries()) {
      await test.step(`${wait.label}: "${wait.text}"`, async () => {
        const meta = frDashboardPage.activeCard(fakeWaitUid(index)).locator(".pmn-meta");
        await expect(meta).toHaveText(wait.text, { timeout: TIMEOUTS.NAVIGATION });
        if (wait.late) await expect(meta).toHaveClass(/\bpmn-late\b/);
        else await expect(meta).not.toHaveClass(/\bpmn-late\b/);
      });
    }
    appWrites.expectNone();
  });
});
