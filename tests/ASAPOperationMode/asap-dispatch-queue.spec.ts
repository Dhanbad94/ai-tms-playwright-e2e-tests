import { test, expect } from "./fixtures/asap-fixtures";
import { getBaseUrl, uniqueRiderName } from "./fixtures/asap-test-data";
import type { AsapCreateFormPage, AsapDashboardPage } from "../../pages/ASAPOperationMode";
import type { CreatedRequests } from "./fixtures/asap-fixtures";
import type { Locator } from "@playwright/test";
import { TIMEOUTS } from "../../constants";

/**
 * Phase 3 (part 1): request lifecycle WITHOUT a driver, on staging only (@crud).
 *
 * Each test creates its own request in Add to queue mode with NO phone, so no
 * SMS or WhatsApp goes to anyone (pendingDispatchDriver texts the rider only
 * when a phone is given; cancelRequest texts the reason only to a request with
 * a phone). Requests are named QA-ASAP-<timestamp>-<worker> and registered with
 * `createdRequests` before submit; whatever a test leaves in New Requests is
 * rejected afterwards.
 *
 * Driver steps (assign, dispatch, complete, cancel a dispatch) are not here:
 * assigning a driver can text the driver's phone, so they wait for the user's
 * go-ahead (README, Phase 3).
 */
const baseUrl = getBaseUrl();
const env = (process.env.ENV || "staging").toLowerCase();
/**
 * The two stops every request uses: the first two the form offers, read at run
 * time. The org is shared and its stops get renamed by other suites (seen
 * 2026-12-04: "Automated OD ASAP" briefly became "Automated OD ASAP QA").
 */
let STOP_A = "";
let STOP_B = "";

type QueuedRequest = {
  name?: string;
  riders?: number;
  ada?: boolean;
  note?: string;
  room?: string;
};

/** Create a request in Add to queue mode (no phone) and return its New Requests card. */
async function createQueuedRequest(
  dash: AsapDashboardPage,
  form: AsapCreateFormPage,
  created: CreatedRequests,
  workerIndex: number,
  options: QueuedRequest = {}
): Promise<{ name: string; card: Locator }> {
  const name = options.name ?? uniqueRiderName(workerIndex);
  await form.open(dash.createButton);
  [STOP_A, STOP_B] = (await form.stopNames("pickup")).slice(0, 2);
  expect(STOP_B, "the org offers at least two stops").toBeTruthy();
  await form.chooseMode("queue");
  await form.selectStop("pickup", STOP_A);
  await form.selectStop("dropoff", STOP_B);
  await form.typeName(name);
  if (options.riders && options.riders > 1) await form.selectRiderCount(options.riders);
  if (options.ada) {
    await form.reveal(form.adaLabel);
    await form.adaLabel.click();
  }
  if (options.note) {
    await form.reveal(form.noteInput);
    await form.noteInput.fill(options.note);
  }
  if (options.room) {
    await form.reveal(form.roomInput);
    await form.roomInput.fill(options.room);
  }
  expect((await form.values()).phone, "never create a request with a phone (SMS)").toBe("");
  await form.expectSubmitEnabled();

  created.add(name); // before submit: cleaned up even if the checks below fail
  // Staging has answered this in up to ~60s under load (2026-12-04)
  const response = dash.page.waitForResponse((r) => r.url().includes("/web/Ajax/pendingDispatchDriver"), {
    timeout: 2 * TIMEOUTS.NAVIGATION,
  });
  await form.clickSubmit();
  expect(await (await response).json(), "pendingDispatchDriver response").toMatchObject({
    status: true,
    message: "Request Submitted",
  });
  const card = dash.requestCardNamed(name);
  await expect(card).toHaveCount(1, { timeout: 30_000 });
  return { name, card };
}

test.describe("ASAP dispatch, queue only (staging) @asap-mode @manager @crud", () => {
  test.beforeEach(async ({ asapDashboardPage: dash }) => {
    test.skip(env !== "staging", "Creates real requests: staging only");
    // Dashboard load + create (+ reload) + cleanup reject: each step takes 10-45s on staging.
    test.slow();
    await dash.goto(baseUrl);
    await dash.expectLoaded();
    await dash.selectTab("new");
  });

  test.afterEach(async ({ context }) => {
    await context.clearCookies();
  });

  // ------------------------------------------------------------------ positive

  test("ASAP-DISP-001: Add to queue creates a request in New Requests @regression @manager @crud", async (
    { asapDashboardPage: dash, liveCreateFormPage: form, createdRequests },
    testInfo
  ) => {
    const { card } = await createQueuedRequest(dash, form, createdRequests, testInfo.workerIndex, { riders: 3 });

    await test.step("the form closes and resets (the 'Request Submitted' toast lasts 3s: the response message is asserted instead)", async () => {
      await expect(form.root).toBeHidden();
      expect((await form.values()).name).toBe("");
    });
    await test.step("the card shows rider, guests, wait time, pick-up and the ASAP tag", async () => {
      const parts = dash.card(card);
      await expect(parts.guestCount).toHaveText(/^\s*3 Guests\s*$/);
      await expect(parts.requestedAgo).toHaveText(/^\s*(\d+s ago|now|just now)\s*$/i);
      await expect(parts.pickupName).toHaveText(STOP_A);
      await expect(parts.asapTag).toBeVisible();
    });
    await test.step("the New Requests badge still matches the cards", async () => {
      await expect
        .poll(async () => (await dash.tabCount("new")) - (await dash.visibleRequestCards.count()))
        .toBe(0);
    });
  });

  test("ASAP-DISP-002: An opened card shows both stops with addresses, room, note, ADA and no phone @regression @manager @crud", async (
    { asapDashboardPage: dash, liveCreateFormPage: form, createdRequests },
    testInfo
  ) => {
    const { name, card } = await createQueuedRequest(dash, form, createdRequests, testInfo.workerIndex, {
      ada: true,
      note: "Gate 4, blue bag",
      room: "R101",
    });
    const parts = dash.card(card);
    await dash.expandCard(card);
    await expect(parts.pickupName).toHaveText(STOP_A);
    await expect(parts.dropoffName).toHaveText(STOP_B);
    await expect(parts.pickupAddress).not.toBeEmpty();
    await expect(parts.dropoff.locator("p")).not.toBeEmpty();
    await expect(parts.extras).toHaveText(["R101"]);
    await expect(parts.notes).toContainText("Gate 4, blue bag");
    await expect(parts.adaIcon).toBeVisible();

    await test.step("menu: Reject Request and no phone ('--')", async () => {
      await parts.menuButton.click();
      await expect(dash.cardMenu).toContainText("Reject Request");
      await expect(dash.cardMenu.locator(`#phoneBox${(await card.getAttribute("id"))!.replace("selfServeCard", "")}`)).toHaveText(/--/);
      await parts.menuButton.click();
    });
    expect(name).toMatch(/^QA-ASAP-/);
  });

  test("ASAP-DISP-003: A request without extras has no ADA icon, no room and offers + Add Notes @regression @manager @crud", async (
    { asapDashboardPage: dash, liveCreateFormPage: form, createdRequests },
    testInfo
  ) => {
    const { card } = await createQueuedRequest(dash, form, createdRequests, testInfo.workerIndex);
    const parts = dash.card(card);
    await expect(parts.guestCount).toHaveText(/^\s*1 Guest\s*$/);
    await dash.expandCard(card);
    await expect(parts.adaIcon).toHaveCount(0);
    await expect(parts.extras).toHaveCount(0);
    await expect(parts.addNotes).toBeVisible();
    await expect(parts.appendNotes).toBeHidden();
  });

  test("ASAP-DISP-004: The request is still there after a reload @regression @manager @crud", async (
    { page, asapDashboardPage: dash, liveCreateFormPage: form, createdRequests },
    testInfo
  ) => {
    const { name } = await createQueuedRequest(dash, form, createdRequests, testInfo.workerIndex, { riders: 2, room: "R7" });
    await page.reload({ waitUntil: "commit" });
    await page.waitForLoadState("domcontentloaded");
    await dash.expectLoaded();
    await dash.selectTab("new");
    const card = dash.requestCardNamed(name);
    await expect(card).toHaveCount(1, { timeout: 30_000 });
    await expect(dash.card(card).guestCount).toHaveText(/^\s*2 Guests\s*$/);
    await expect(dash.card(card).extras).toHaveText(["R7"]);
  });

  test("ASAP-DISP-005: Notes can be added to a request and are kept after a reload @regression @manager @crud", async (
    { page, asapDashboardPage: dash, liveCreateFormPage: form, createdRequests },
    testInfo
  ) => {
    const { name, card } = await createQueuedRequest(dash, form, createdRequests, testInfo.workerIndex);
    const parts = dash.card(card);
    await dash.expandCard(card);
    await parts.addNotes.click();
    await parts.notesInput.fill("Wheelchair, needs ramp");
    const saved = page.waitForResponse((r) => r.url().includes("/web/Ajax/dispatchOdLiteAddNotes"), { timeout: TIMEOUTS.NAVIGATION });
    await parts.notesSave.click();
    expect(await (await saved).json()).toMatchObject({ status: true, message: "Note added successfully" });
    await expect(parts.notes).toContainText("Wheelchair, needs ramp");

    await page.reload({ waitUntil: "commit" });
    await page.waitForLoadState("domcontentloaded");
    await dash.expectLoaded();
    await dash.selectTab("new");
    const after = dash.requestCardNamed(name);
    await dash.expandCard(after);
    await expect(dash.card(after).notes).toContainText("Wheelchair, needs ramp");
    await expect(dash.card(after).appendNotes).toBeVisible();
  });

  test("ASAP-DISP-006: Append opens the note pre-filled and replaces it @regression @manager @crud", async (
    { page, asapDashboardPage: dash, liveCreateFormPage: form, createdRequests },
    testInfo
  ) => {
    const { card } = await createQueuedRequest(dash, form, createdRequests, testInfo.workerIndex, { note: "First note" });
    const parts = dash.card(card);
    await dash.expandCard(card);
    await parts.appendNotes.click();
    await expect(parts.notesInput).toHaveValue("First note");
    await parts.notesInput.fill("First note. Second line");
    const saved = page.waitForResponse((r) => r.url().includes("/web/Ajax/dispatchOdLiteAddNotes"), { timeout: TIMEOUTS.NAVIGATION });
    await parts.notesSave.click();
    expect(await (await saved).json()).toMatchObject({ status: true });
    await expect(parts.notes).toContainText("First note. Second line");
  });

  test("ASAP-DISP-007: Reject with a reason moves the request from New Requests to Completed @smoke @manager @crud", async (
    { asapDashboardPage: dash, liveCreateFormPage: form, createdRequests },
    testInfo
  ) => {
    const { name, card } = await createQueuedRequest(dash, form, createdRequests, testInfo.workerIndex);
    await dash.rejectRequest(card, "Rider no longer needs a pickup");
    await expect(dash.requestCardNamed(name)).toHaveCount(0);

    await dash.selectTab("completed");
    await expect(dash.visibleLogCards.filter({ hasText: name }).first()).toBeVisible({ timeout: 30_000 });
  });

  // ------------------------------------------------------------------ negative

  test("ASAP-DISP-020: Reject needs a reason; blank or spaces send nothing @regression @negative @manager @crud", async (
    { page, asapDashboardPage: dash, liveCreateFormPage: form, createdRequests },
    testInfo
  ) => {
    const { card } = await createQueuedRequest(dash, form, createdRequests, testInfo.workerIndex);
    let cancels = 0;
    page.on("request", (r) => {
      if (r.url().includes("/web/iframe/cancelRequest")) cancels++;
    });
    await dash.openRejectDialog(card);
    await expect(dash.rejectReason).toHaveValue("");
    for (const reason of ["", "   "]) {
      await dash.rejectReason.fill(reason);
      await dash.rejectYes.click();
      await expect(dash.rejectError).toHaveText("Please provide a reason for rejection");
      await expect(dash.rejectDialog).toBeVisible();
    }
    expect(cancels, "cancelRequest calls").toBe(0);
    await expect(card).toHaveCount(1);
    await dash.rejectNo.click();
    await expect(dash.rejectDialog).toBeHidden();
  });

  test("ASAP-DISP-021: No closes the reject dialog and keeps the request @regression @negative @manager @crud", async (
    { page, asapDashboardPage: dash, liveCreateFormPage: form, createdRequests },
    testInfo
  ) => {
    const { card } = await createQueuedRequest(dash, form, createdRequests, testInfo.workerIndex);
    let cancels = 0;
    page.on("request", (r) => {
      if (r.url().includes("/web/iframe/cancelRequest")) cancels++;
    });
    await dash.openRejectDialog(card);
    await dash.rejectReason.fill("typed, then changed my mind");
    await dash.rejectNo.click();
    await expect(dash.rejectDialog).toBeHidden();
    expect(cancels).toBe(0);
    await expect(card).toHaveCount(1);

    await test.step("reopening starts with an empty reason", async () => {
      await dash.openRejectDialog(card);
      await expect(dash.rejectReason).toHaveValue("");
      await dash.rejectNo.click();
    });
  });

  test("ASAP-DISP-022: An empty note is refused without a request @regression @negative @manager @crud", async (
    { page, asapDashboardPage: dash, liveCreateFormPage: form, createdRequests },
    testInfo
  ) => {
    const { card } = await createQueuedRequest(dash, form, createdRequests, testInfo.workerIndex);
    let saves = 0;
    page.on("request", (r) => {
      if (r.url().includes("dispatchOdLiteAddNotes")) saves++;
    });
    const parts = dash.card(card);
    await dash.expandCard(card);
    await parts.addNotes.click();
    for (const note of ["", "    "]) {
      await parts.notesInput.fill(note);
      await parts.notesSave.click();
      await expect(parts.notesError).toHaveText("Write some notes");
    }
    expect(saves).toBe(0);
  });

  // ------------------------------------------------------------------ edge

  test("ASAP-DISP-040: The largest rider count and a 50-character name are kept as entered @regression @edge @manager @crud", async (
    { asapDashboardPage: dash, liveCreateFormPage: form, createdRequests },
    testInfo
  ) => {
    await form.open(dash.createButton);
    const maxRiders = (await form.riderCountLabels()).length;
    await form.close();
    const base = uniqueRiderName(testInfo.workerIndex);
    const name = (base + "-" + "N".repeat(50)).slice(0, 50);
    const { card } = await createQueuedRequest(dash, form, createdRequests, testInfo.workerIndex, { name, riders: maxRiders });
    await expect(dash.card(card).riderName).toHaveText(name);
    await expect(dash.card(card).guestCount).toHaveText(new RegExp(`^\\s*${maxRiders} Guests\\s*$`));
  });

  test("ASAP-DISP-041: Quotes, ampersands and accents show as typed on the card @regression @edge @manager @crud", async (
    { page, asapDashboardPage: dash, liveCreateFormPage: form, createdRequests },
    testInfo
  ) => {
    const name = `${uniqueRiderName(testInfo.workerIndex)} O'Brien & José "Ž"`;
    const { card } = await createQueuedRequest(dash, form, createdRequests, testInfo.workerIndex, { name });
    await expect(dash.card(card).riderName).toHaveText(name);

    await test.step("same after a reload (server-rendered card)", async () => {
      await page.reload({ waitUntil: "commit" });
      await page.waitForLoadState("domcontentloaded");
      await dash.expectLoaded();
      await dash.selectTab("new");
      await expect(dash.card(dash.requestCardNamed(name)).riderName).toHaveText(name);
    });
  });

  test("ASAP-DISP-042: Notes stop at 200 characters and the reject reason at 250 @regression @edge @manager @crud", async (
    { asapDashboardPage: dash, liveCreateFormPage: form, createdRequests },
    testInfo
  ) => {
    const { card } = await createQueuedRequest(dash, form, createdRequests, testInfo.workerIndex);
    const parts = dash.card(card);
    await dash.expandCard(card);
    await parts.addNotes.click();
    await parts.notesInput.fill("n".repeat(230));
    await expect(parts.notesInput).toHaveValue("n".repeat(200));
    await parts.notesCancel.click();

    await dash.openRejectDialog(card);
    await dash.rejectReason.fill("r".repeat(300));
    await expect(dash.rejectReason).toHaveValue("r".repeat(250));
    await dash.rejectNo.click();
  });
});
