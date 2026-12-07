import { test, expect } from "./fixtures/pickme-live-fixtures";
import { getBaseUrl } from "./fixtures/pickme-test-data";
import { TIMEOUTS } from "../../constants";

/**
 * The operator creates a Pick Me request while the route is closed (plan
 * PM-CRT-006): between windows, before the first trip or after the last.
 *
 * - The form: once the route's availability says closed, the stop field shows
 *   the rider API's message at once, and Create Dispatch refuses to send
 *   (pickme-create.js submit → validate: e.stop), even with every other field
 *   valid.
 * - The server: Dashboard::pickmeCreateRequest has no hours check of its own;
 *   it hands the request to the rider API (POST /pick-me-request/), which
 *   refuses it. Nothing is created.
 * - Runs only while route 2499 is closed. AUTOFR takes requests "any time"
 *   (pickme_availability any), so the gaps between windows stay open: it is
 *   closed after the day's last trip (weekdays ~22:00 IST, Saturday 14:00)
 *   and on Sunday. Elsewhere it skips. If the server ever created a request,
 *   `operatorRequests` closes it.
 * - Staging only, @crud: the form is filled with the team test phone.
 */

test.use({ pickmeRole: "operator" });

const NAME = "QA PM Closed";
const NOTE = "Playwright automation - route closed, nothing should be created";
const CREATE = /\/web\/dashboard\/pickmeCreateRequest\b/;

test.describe("Pick Me — the operator cannot create a request while the route is closed @fr-pickme @operator @crud @e2e", () => {
  test("PM-CRT-006: route closed → the form shows the API's reason under the stop and Create Dispatch sends nothing; the server refuses the same request too @regression @negative", async ({
    page,
    frDashboardPage,
    createPanel: form,
    pickmeRider,
    pickmeLive,
    operatorRequests,
  }) => {
    const closed = await pickmeRider.availability(pickmeLive.route.id);
    test.skip(closed.open, `route ${pickmeLive.route.id} is open now; this runs only while it is closed`);
    test.info().annotations.push({ type: "closed", description: `${closed.reason}: "${closed.message}"` });

    const sent: string[] = [];
    page.on("request", (request) => {
      if (CREATE.test(request.url())) sent.push(request.url());
    });

    await test.step("fill every field for the closed route: the stop field already says why", async () => {
      await frDashboardPage.goto(getBaseUrl());
      await form.open();
      await form.chooseRoute(pickmeLive.route.id);
      await form.stopSelect.selectOption(String(pickmeLive.onDemandStop.id));
      await form.nameInput.fill(NAME);
      await form.ridersSelect.selectOption("1");
      await form.setPhoneCountry("in");
      await form.phoneInput.fill(pickmeLive.riderPhone.number);
      expect(await form.phoneDialCode(), "the phone field is on +91 (team test phone)").toBe(pickmeLive.riderPhone.countryCode.replace("+", ""));
      await form.noteInput.fill(NOTE);
      await expect(form.stopError).toHaveText(closed.message);
      await expect(form.riderError).toHaveText("");
    });

    await test.step("Create Dispatch: nothing is sent, the panel stays open with the reason", async () => {
      await form.dispatchButton.click();
      await expect(form.panel).toBeVisible();
      await expect(form.stopError).toHaveText(closed.message);
      expect(sent, "pickmeCreateRequest calls from the form").toEqual([]);
    });

    await test.step("the server refuses the same request (rider API), and creates nothing", async () => {
      const response = await page.request.post(`${getBaseUrl()}/web/dashboard/pickmeCreateRequest`, {
        form: {
          route_id: String(pickmeLive.route.id),
          stop_id: String(pickmeLive.onDemandStop.id),
          riders: "1",
          rider_name: NAME,
          country_code: pickmeLive.riderPhone.countryCode,
          rider_phone: pickmeLive.riderPhone.number,
          note: NOTE,
        },
        headers: { "X-Requested-With": "XMLHttpRequest" },
        timeout: TIMEOUTS.NAVIGATION,
      });
      const answer = (await response.json()) as { status?: boolean; code?: string; message?: string; reason?: string | null; data?: { uid?: string } };
      if (answer.status && answer.data?.uid) operatorRequests.push(answer.data.uid);
      expect(answer.status, `pickmeCreateRequest on a closed route: ${JSON.stringify(answer)}`).toBe(false);
      expect(answer.code).toBe("RIDER_API");
      expect(answer.message ?? "", "the refusal says why").toMatch(/\S/);
      test.info().annotations.push({ type: "server refusal", description: `${answer.reason ?? ""}: "${answer.message}"` });
    });
  });
});
