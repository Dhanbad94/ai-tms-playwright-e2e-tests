import { devices } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-live-fixtures";
import { getBaseUrl } from "./fixtures/pickme-test-data";
import { TIMEOUTS } from "../../constants";

/**
 * Pick Me, the rider's text message link (plan PM-E2E-003): the operator creates
 * a request for the TEAM TEST PHONE from the dashboard's Create Pick Me Request
 * form, the rider API texts that phone a link, and the link's page shows the
 * request.
 *
 * The text arrives on a real phone, so a person passes the link in. Two steps,
 * run one after the other:
 * 1. PICKME_E2E003=create: the operator creates the request (one real text to
 *    the team phone) and leaves it open; the "created" annotation gives its uid.
 * 2. PICKME_SMS_LINK=<link from the text> and PICKME_E2E003_UID=<uid from step 1>:
 *    the link opens in a fresh phone-sized browser (Pixel 7, no stored rider)
 *    and must show THAT request (the page loads it by uid). The rider then
 *    cancels it from the link with a reason, and the operator's History shows
 *    "Cancelled · The rider cancelled". Nothing is left open.
 * The link page itself (reload, other routes, cancel sheet) is covered in the
 * rider repo (pick-me-link-cancel-end.spec.ts); this checks the cross-app path.
 *
 * PICKME_E2E003_PHONE picks which of the two approved phones gets the text:
 * "team" (default, the fixtures' team test phone) or "second" (+91 9205313831,
 * approved by the user on 2026-12-07 for this test). Never any other number.
 * PICKME_E2E003=close with PICKME_E2E003_UID=<uid> closes a request step 1 left
 * open (operatorRequests teardown: rejected through the driver API, then checked).
 * Staging only, @crud, one worker.
 */

const NAME = "QA PM Sms Link";
/** The only phones this test may text (see the comment above). */
const PHONES = { team: null, second: { countryCode: "+91", number: "9205313831" } } as const;
const NOTE = "QA-PM SMS link test, closed by the test";

test.use({ pickmeRole: "operator" });
// retries 0: a retry after the submit would text the team phone twice.
test.describe.configure({ mode: "serial", retries: 0, timeout: 240_000 });

test.describe("Pick Me — the rider's text message link @fr-pickme @operator @crud @e2e", () => {
  test("PM-E2E-003 step 1: the operator creates a request for the team test phone (one real text) and leaves it open for the link @manual-assist", async ({
    page,
    frDashboardPage,
    createPanel: form,
    pickmeLive,
    pickmeRouteOpen,
  }, testInfo) => {
    test.skip(process.env.PICKME_E2E003 !== "create", "Step 1 runs only with PICKME_E2E003=create (it texts the team phone)");
    void pickmeRouteOpen;
    await frDashboardPage.goto(getBaseUrl());
    await form.open();
    await form.chooseRoute(pickmeLive.route.id);
    await form.stopSelect.selectOption(String(pickmeLive.onDemandStop.id));
    await form.nameInput.fill(NAME);
    await form.ridersSelect.selectOption("1");
    const which = (process.env.PICKME_E2E003_PHONE ?? "team") as keyof typeof PHONES;
    if (!(which in PHONES)) throw new Error(`PICKME_E2E003_PHONE must be "team" or "second", not "${which}"`);
    const phone = PHONES[which] ?? pickmeLive.riderPhone;
    await form.setPhoneCountry("in");
    await form.phoneInput.fill(phone.number);
    expect(await form.phoneDialCode(), "the phone field is on +91").toBe(phone.countryCode.replace("+", ""));
    await form.noteInput.fill(NOTE);
    await expect(form.riderError).toHaveText("");
    const response = page.waitForResponse((r) => /\/web\/dashboard\/pickmeCreateRequest\b/.test(r.url()), { timeout: TIMEOUTS.NAVIGATION });
    await form.dispatchButton.click();
    const body = (await (await response).json()) as { status?: boolean; message?: string; data?: { uid?: string } };
    expect(body.status, body.message).toBe(true);
    testInfo.annotations.push({ type: "created", description: `uid ${String(body.data?.uid)} at ${pickmeLive.onDemandStop.name}, ${pickmeLive.route.name}; left open for step 2 (${which} phone)` });
  });

  test("PM-E2E-003 step 2: the text's link opens the operator's request for the rider; the rider cancels it there and the operator's History shows Cancelled @manual-assist", async ({ browser, pickmeApi }, testInfo) => {
    const link = process.env.PICKME_SMS_LINK ?? "";
    const uid = process.env.PICKME_E2E003_UID ?? "";
    test.skip(!link, "Runs only with PICKME_SMS_LINK (the link from the text) and PICKME_E2E003_UID");
    expect(link, "a staging Rider-Web link").toMatch(/^https:\/\/rider-staging\.trackmyshuttle\.com\/a\/[a-z0-9]+\?r=[A-Za-z0-9_-]+$/);
    expect(uid, "PICKME_E2E003_UID").toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    const operatorRow = async () => {
      const { data } = await pickmeApi.requests();
      return [...(data.today ?? []), ...(data.history ?? [])].find((r) => String(r.uid) === uid);
    };
    const created = await operatorRow();
    expect(created?.created_by, "the operator created it (step 1)").toBeTruthy();
    expect(created?.bucket, "still open").toBe("active");

    const context = await browser.newContext({ ...devices["Pixel 7"] });
    try {
      const page = await context.newPage();
      await test.step("the link opens THIS request: Finding Driver, its stop, name, riders and note", async () => {
        const loaded = page.waitForResponse((r) => r.url().includes(`/pick-me-request/${uid}`) && r.request().method() === "GET", { timeout: 60_000 });
        await page.goto(link);
        await loaded;
        await expect(page.getByRole("heading", { name: "Finding Driver", level: 3 })).toBeVisible({ timeout: 30_000 });
        await expect(page.getByText(String(created!.stop_name), { exact: true })).toBeVisible();
        await expect(page.getByText(`${NAME} (1 Rider)`, { exact: true })).toBeVisible();
        await expect(page.getByText(NOTE, { exact: true })).toBeVisible();
      });

      await test.step("the rider cancels from the link with a reason: Request Canceled Successfully!", async () => {
        const skip = page.getByRole("button", { name: "Skip" });
        if (await skip.isVisible()) await skip.click();
        await page.getByRole("button", { name: "Cancel Ride" }).first().click();
        await expect(page.getByRole("heading", { name: "Reason for Cancelation?" })).toBeVisible();
        await page.locator("label").filter({ hasText: "Change in travel plans" }).click();
        const cancel = page.waitForResponse((r) => r.url().endsWith(`/pick-me-request/${uid}/cancel`), { timeout: 30_000 });
        await page.getByRole("button", { name: "Cancel Ride" }).last().click();
        const answer = await cancel;
        expect(answer.status()).toBe(200);
        expect(answer.request().postDataJSON()).toEqual({ reason: "Change in travel plans" });
        await expect(page.getByRole("heading", { name: "Request Canceled Successfully!" })).toBeVisible();
      });
    } finally {
      await context.close();
    }

    await test.step("the operator's History: Cancelled, The rider cancelled", async () => {
      await expect.poll(async () => (await operatorRow())?.bucket, { timeout: 30_000 }).toBe("history");
      const row = await operatorRow();
      expect({ label: row?.label, reason: row?.reason }).toEqual({ label: "Cancelled", reason: "The rider cancelled" });
      // The reason the rider picked is not on the row (improvement suggested 2026-12-07); recorded, not asserted.
      testInfo.annotations.push({ type: "rider's reason on the operator row", description: JSON.stringify(row?.close_reason ?? null) });
    });
  });

  test("PM-E2E-003 close: a request step 1 left open is closed (rejected through the driver API) and checked @manual-assist", async ({ operatorRequests }) => {
    test.skip(process.env.PICKME_E2E003 !== "close", "Runs only with PICKME_E2E003=close and PICKME_E2E003_UID");
    const uid = process.env.PICKME_E2E003_UID ?? "";
    expect(uid, "PICKME_E2E003_UID").toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    // The fixture's teardown closes every uid listed here and fails if one stays open.
    operatorRequests.push(uid);
  });
});
