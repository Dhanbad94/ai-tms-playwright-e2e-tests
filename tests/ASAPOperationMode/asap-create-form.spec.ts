import { test, expect } from "./fixtures/asap-fixtures";
import { ASAP_MODE_DATA, FORM_PHONES, getBaseUrl, uniqueRiderName } from "./fixtures/asap-test-data";
import { FORM_ERRORS, QUEUE_NOTE, SUBMIT_LABELS } from "../../pages/ASAPOperationMode";
import type { AsapCreateFormPage, AsapDashboardPage } from "../../pages/ASAPOperationMode";

/**
 * Phase 2: the Create New Request form on the ASAP Dispatch page.
 *
 * VALIDATION ONLY: nothing is ever submitted. Every test gets the form through
 * the `createFormPage` fixture, which aborts every submit endpoint
 * (SUBMIT_ENDPOINTS: pendingDispatchDriver, pendingDispatch, ondemandDispatch,
 * doDispatch) before the page opens, and afterEach proves that no submit was attempted and
 * no other write was sent (`appWrites`). So these tests are read-only (@prod);
 * they skip where the new ASAP UI isn't deployed (preprod, 2026-12-04).
 *
 * The name check runs on keyup, so names are typed (typeName), never fill()ed,
 * except in ASAP-FORM-026, which pastes on purpose.
 */
const baseUrl = getBaseUrl();
const env = (process.env.ENV || "staging").toLowerCase();
/** First two stops the form offers, read in openForm (the shared org's stops get renamed). */
let STOP_A = "";
let STOP_B = "";
const DRIVER = ASAP_MODE_DATA.driverWithoutShuttle;
const RIDER = "QA-ASAP-form";

/** Open the Dispatch page and the Create form (skip off staging when the ASAP UI is missing). */
async function openForm(dash: AsapDashboardPage, form: AsapCreateFormPage): Promise<void> {
  await dash.goto(baseUrl);
  test.skip(
    env !== "staging" && !(await dash.hasAsapUi()),
    `The new ASAP dashboard UI (OD_ASAP_NEW_UI) is not deployed on ${env} yet`
  );
  await dash.expectLoaded();
  await form.open(dash.createButton);
  [STOP_A, STOP_B] = (await form.stopNames("pickup")).slice(0, 2);
  expect(STOP_B, "the org offers at least two stops").toBeTruthy();
}

/** Name + both stops: everything except the driver step. */
async function fillRequired(form: AsapCreateFormPage, name = RIDER): Promise<void> {
  await form.selectStop("pickup", STOP_A);
  await form.selectStop("dropoff", STOP_B);
  await form.typeName(name);
}

test.describe("ASAP Create New Request form (never submitted) @asap-mode @manager", () => {
  test.beforeEach(async ({ asapDashboardPage, createFormPage, appWrites }) => {
    await openForm(asapDashboardPage, createFormPage);
    appWrites.reset();
  });

  test.afterEach(async ({ blockedDispatch, appWrites, context }) => {
    blockedDispatch.expectNone();
    appWrites.expectNone();
    await context.clearCookies();
  });

  // ------------------------------------------------------------------ positive

  test("ASAP-FORM-001: Create opens an empty form in Assign now mode @smoke @manager @prod", async ({ createFormPage: form }) => {
    await test.step("stops, rider and driver fields are shown", async () => {
      await expect(form.stopToggle("pickup")).toHaveAttribute("title", "Select Pick-up");
      await expect(form.stopToggle("dropoff")).toHaveAttribute("title", "Select Drop-off");
      await expect(form.nameInput).toHaveAttribute("placeholder", "Rider Name");
      await expect(form.countToggle).toHaveAttribute("title", "1 Rider");
      await expect(form.phoneInput).toHaveAttribute("placeholder", "Rider Phone No.");
      await expect(form.adaLabel).toHaveAttribute("title", "Special Assistance");
      await expect(form.noteInput).toHaveAttribute("placeholder", "Note to Driver");
      await expect(form.roomInput).toHaveAttribute("placeholder", "Room Number");
      await expect(form.driverSearch).toHaveAttribute("placeholder", "Search driver or shuttle");
    });
    await test.step("fields start empty", async () => {
      expect(await form.values()).toEqual({
        name: "", phone: "", country: "", count: "1", pickup: "", dropoff: "", note: "", room: "", ada: false, driver: "",
      });
    });
    await test.step("Assign now is selected, with the driver list and a disabled Create Dispatch", async () => {
      await form.expectMode("now");
      await expect(form.driverRows.first()).toBeVisible();
      await form.expectSubmitDisabled();
      await expect(form.clearButton).toBeEnabled();
    });
  });

  test("ASAP-FORM-002: Pick-up and drop-off offer the same stops, shown by name @regression @manager @prod", async ({ createFormPage: form }) => {
    const pickups = await form.stopNames("pickup");
    expect(pickups.length, "stops in the org").toBeGreaterThanOrEqual(2);
    expect(await form.stopNames("dropoff")).toEqual(pickups);

    // Rendered list = the select's options, names as plain text (names with < ' & stay text)
    const menu = await form.openStopMenu("pickup");
    await expect(menu.getByRole("option").getByRole("heading", { level: 5 })).toHaveText(pickups);
  });

  test("ASAP-FORM-003: The chosen pick-up is left out of the drop-off list @regression @manager @prod", async ({ createFormPage: form }) => {
    const all = await form.stopNames("pickup");
    await form.selectStop("pickup", STOP_A);
    await expect.poll(() => form.stopNames("dropoff")).toEqual(all.filter((s) => s !== STOP_A));
    const menu = await form.openStopMenu("dropoff");
    await expect(menu.getByRole("heading", { level: 5, name: STOP_A, exact: true })).toHaveCount(0);
  });

  test("ASAP-FORM-004: Add to queue hides the driver list and relabels the button; Assign now restores it @regression @manager @prod", async ({ createFormPage: form }) => {
    await form.chooseMode("queue");
    await form.expectMode("queue");
    await expect(form.queueNote).toHaveText(QUEUE_NOTE);

    await form.chooseMode("now");
    await form.expectMode("now");
  });

  test("ASAP-FORM-005: Add to queue needs only name and stops to enable Create Request @regression @manager @prod", async ({ createFormPage: form }) => {
    await form.chooseMode("queue");
    await fillRequired(form);
    await form.expectSubmitEnabled();
    await expect(form.submitButton).toHaveText(SUBMIT_LABELS.queue);
    expect((await form.values()).driver).toBe("");
  });

  test("ASAP-FORM-006: Assign now enables Create Dispatch once a driver is picked; the list folds to that driver @regression @manager @prod", async ({ createFormPage: form }) => {
    await fillRequired(form);
    await form.expectSubmitDisabled();

    await form.pickDriver(DRIVER);
    await form.expectSubmitEnabled();
    await expect(form.submitButton).toHaveText(SUBMIT_LABELS.now);
    expect((await form.values()).driver).not.toBe("");

    await test.step("folded: only the picked driver and Change driver", async () => {
      await expect(form.driverRows).toHaveCount(1);
      await expect(form.driverRow(DRIVER)).toHaveClass(/\bactive\b/);
      await expect(form.changeDriverButton).toBeVisible();
    });
    await test.step("Change driver reopens the full list, keeping the pick", async () => {
      await form.changeDriverButton.click();
      await expect.poll(() => form.driverRows.count()).toBeGreaterThan(1);
      await expect(form.driverRow(DRIVER)).toHaveAttribute("aria-selected", "true");
      await form.expectSubmitEnabled();
    });
  });

  test("ASAP-FORM-007: Rider count runs 1..max with singular and plural labels @regression @manager @prod", async ({ createFormPage: form }) => {
    const labels = await form.riderCountLabels();
    expect(labels.length, "rider count options").toBeGreaterThanOrEqual(2);
    expect(labels).toEqual(labels.map((_, i) => (i === 0 ? "1 Rider" : `${i + 1} Riders`)));

    await form.selectRiderCount(5);
    expect((await form.values()).count).toBe("5");
    await form.selectRiderCount(labels.length);
    expect((await form.values()).count).toBe(String(labels.length));
  });

  test("ASAP-FORM-008: A valid phone shows no error and sets the country code @regression @manager @prod", async ({ createFormPage: form }) => {
    await form.typePhone(FORM_PHONES.valid);
    await expect(form.phoneInput).toHaveValue(FORM_PHONES.valid);
    await expect(form.countryInput).toHaveValue("91");
    expect(await form.activeErrors()).toEqual([]);
  });

  test("ASAP-FORM-009: Special Assistance, note and room accept input @regression @manager @prod", async ({ createFormPage: form }) => {
    await form.reveal(form.adaLabel);
    await form.adaLabel.click();
    await expect(form.adaCheckbox).toBeChecked();
    await form.adaLabel.click();
    await expect(form.adaCheckbox).not.toBeChecked();

    await form.reveal(form.noteInput);
    await form.noteInput.fill("Wheelchair, gate 4");
    await form.roomInput.fill("A-101");
    const values = await form.values();
    expect(values.note).toBe("Wheelchair, gate 4");
    expect(values.room).toBe("A-101");
  });

  test("ASAP-FORM-010: Clear resets every field and disables the button @regression @manager @prod", async ({ createFormPage: form }) => {
    await fillRequired(form);
    await form.selectRiderCount(3);
    await form.typePhone(FORM_PHONES.valid);
    await form.reveal(form.adaLabel);
    await form.adaLabel.click();
    await form.noteInput.fill("note");
    await form.roomInput.fill("101");
    await form.pickDriver(DRIVER);
    await form.expectSubmitEnabled();

    await form.clickClear();
    await expect
      .poll(() => form.values())
      .toEqual({ name: "", phone: "", country: "", count: "1", pickup: "", dropoff: "", note: "", room: "", ada: false, driver: "" });
    await expect(form.countToggle).toHaveAttribute("title", "1 Rider");
    await expect(form.driverRows.and(form.page.locator("[aria-selected=true]"))).toHaveCount(0);
    expect(await form.stopNames("dropoff"), "drop-off list is complete again").toEqual(await form.stopNames("pickup"));
    await form.expectSubmitDisabled();
    await form.expectMode("now");
  });

  test("ASAP-FORM-011: Closing the form keeps what was entered @regression @manager @prod", async ({ asapDashboardPage: dash, createFormPage: form }) => {
    await form.chooseMode("queue");
    await fillRequired(form);
    await form.close();
    await form.open(dash.createButton);

    const values = await form.values();
    expect(values.name).toBe(RIDER);
    await expect.poll(() => form.selectedStop("pickup")).toBe(STOP_A);
    await expect.poll(() => form.selectedStop("dropoff")).toBe(STOP_B);
    await form.expectMode("queue");
    await form.expectSubmitEnabled();
  });

  test("ASAP-FORM-012: Driver search matches name or shuttle, ignoring case @regression @manager @prod", async ({ createFormPage: form }) => {
    const total = await form.driverRows.count();
    const withShuttle = ASAP_MODE_DATA.drivers[0];
    const shuttle = (await form.driverRow(withShuttle).locator(".asap-pick-shuttle").innerText()).trim();

    await form.searchDrivers(DRIVER.toUpperCase());
    await expect(form.driverRow(DRIVER)).toBeVisible();
    for (const text of await form.driverRows.locator(".asap-pick-name").allInnerTexts()) {
      expect(text.toLowerCase()).toContain(DRIVER.toLowerCase());
    }
    await expect(form.driverMeta).toHaveText(new RegExp(`^\\d+ of ${total} drivers match$`));

    await test.step("by shuttle name (partial, lower case)", async () => {
      expect(shuttle, `${withShuttle} has a shuttle to search by`).not.toMatch(/^$|no shuttle/i);
      await form.searchDrivers(shuttle.slice(0, -1).toLowerCase());
      await expect(form.driverRow(withShuttle)).toBeVisible();
    });
  });

  test("ASAP-FORM-013: Stop search ignores case and also matches the address @regression @manager @prod", async ({ createFormPage: form }) => {
    const target = STOP_B; // "Terminal 5E"
    const menu = await form.searchStops("pickup", target.slice(0, 5).toUpperCase());
    const shown = form.stopMenuOptions("pickup");
    await expect(shown.getByRole("heading", { level: 5, name: target, exact: true })).toBeVisible();
    for (const text of await shown.allInnerTexts()) {
      expect(text.toLowerCase(), "every match contains the search in its name or address").toContain(target.slice(0, 5).toLowerCase());
    }
    await menu.getByRole("textbox").fill("");
    await expect(shown).toHaveCount((await form.stopNames("pickup")).length);
  });

  // ------------------------------------------------------------------ negative

  test("ASAP-FORM-020: An empty form can't be submitted in either mode @regression @negative @manager @prod", async ({ createFormPage: form }) => {
    await form.expectSubmitDisabled();
    await form.chooseMode("queue");
    await form.expectSubmitDisabled();
    // A click on the disabled button does nothing (afterEach: no submit was sent)
    await form.submitButton.click({ force: true });
    expect(await form.activeErrors()).toEqual([]);
  });

  test("ASAP-FORM-021: Each missing required field keeps Create Request disabled @regression @negative @manager @prod", async ({ createFormPage: form }) => {
    await form.chooseMode("queue");
    await test.step("no pick-up (name + drop-off only)", async () => {
      await form.typeName(RIDER);
      await form.selectStop("dropoff", STOP_B);
      await form.expectSubmitDisabled();
    });
    await test.step("all three set: enabled (drop-off is kept when the pick-up differs)", async () => {
      await form.selectStop("pickup", STOP_A);
      await expect.poll(() => form.selectedStop("dropoff")).toBe(STOP_B);
      await form.expectSubmitEnabled();
    });
    await test.step("no name (deleted)", async () => {
      await form.typeName("");
      await form.expectSubmitDisabled();
    });
    await test.step("no drop-off (after Clear: name + pick-up only)", async () => {
      await form.clickClear();
      await form.typeName(RIDER);
      await form.selectStop("pickup", STOP_A);
      await form.expectSubmitDisabled();
    });
  });

  test("ASAP-FORM-022: Assign now stays disabled without a driver @regression @negative @manager @prod", async ({ createFormPage: form }) => {
    await fillRequired(form);
    await form.selectRiderCount(2);
    await form.typePhone(FORM_PHONES.valid);
    await form.expectSubmitDisabled();
    await expect(form.submitButton).toHaveText(SUBMIT_LABELS.now);
  });

  test("ASAP-FORM-023: A name of only spaces doesn't count @regression @negative @manager @prod", async ({ createFormPage: form }) => {
    await form.chooseMode("queue");
    await form.selectStop("pickup", STOP_A);
    await form.selectStop("dropoff", STOP_B);
    await form.typeName("   ");
    await form.expectSubmitDisabled();
    await form.nameInput.pressSequentially("A");
    await form.expectSubmitEnabled();
  });

  test("ASAP-FORM-024: An invalid 10+ digit phone shows the format hint; a short one doesn't yet @regression @negative @manager @prod", async ({ createFormPage: form }) => {
    for (const phone of FORM_PHONES.invalidLong) {
      await form.typePhone(phone);
      await expect(form.fieldError("dispatch_guest_phone")).toHaveText(FORM_ERRORS.phoneFormat);
      await expect(form.fieldError("dispatch_guest_phone")).toHaveClass(/\bactive\b/);
      await expect(form.countryInput).toHaveValue("");
    }
    await form.typePhone(FORM_PHONES.short);
    await expect(form.fieldError("dispatch_guest_phone")).not.toHaveClass(/\bactive\b/);
    await form.typePhone(FORM_PHONES.invalidLong[0]);
    await form.clearPhone();
    await expect(form.fieldError("dispatch_guest_phone")).not.toHaveClass(/\bactive\b/);
  });

  test("ASAP-FORM-025: Submitting with an invalid phone is stopped with 'Enter phone number.' @regression @negative @manager @prod", async ({ createFormPage: form }) => {
    await fillRequired(form);
    await form.pickDriver(DRIVER);
    for (const phone of [FORM_PHONES.invalidLong[0], FORM_PHONES.short]) {
      await form.typePhone(phone);
      // An invalid phone doesn't disable the button: the check happens on submit
      await form.expectSubmitEnabled();
      await form.clickSubmit();
      await expect(form.fieldError("dispatch_guest_phone")).toHaveText(FORM_ERRORS.enterPhone);
      await expect(form.phoneInput).toBeFocused();
    }
    await expect(form.root).toBeVisible();
  });

  test("ASAP-FORM-026: A pasted blank name is caught on submit @regression @negative @manager @prod", async ({ createFormPage: form }) => {
    await fillRequired(form);
    await form.pickDriver(DRIVER);
    await form.expectSubmitEnabled();
    // fill() = paste: no keyup, so the button keeps its enabled state until submit
    await form.nameInput.fill("   ");
    await form.clickSubmit();
    await form.expectSubmitDisabled();
    await expect(form.root).toBeVisible();
  });

  test("ASAP-FORM-027: Switching to Add to queue drops the picked driver @regression @negative @manager @prod", async ({ createFormPage: form }) => {
    await fillRequired(form);
    await form.pickDriver(DRIVER);
    await form.chooseMode("queue");
    expect((await form.values()).driver).toBe("");
    await form.expectSubmitEnabled();

    await form.chooseMode("now");
    await form.expectSubmitDisabled();
    await expect(form.driverRows.and(form.page.locator("[aria-selected=true]"))).toHaveCount(0);
  });

  test("ASAP-FORM-028: The phone field ignores letters and symbols @regression @negative @manager @prod", async ({ createFormPage: form }) => {
    await form.typePhone("ab-c!@# ");
    await expect(form.phoneInput).toHaveValue("");
    await form.typePhone("98a76b54c32d10");
    await expect(form.phoneInput).toHaveValue(FORM_PHONES.valid);
  });

  test("ASAP-FORM-029: Driver search with no match says so; Escape brings the list back @regression @negative @manager @prod", async ({ createFormPage: form }) => {
    const total = await form.driverRows.count();
    await form.searchDrivers("zz-no-such-driver");
    await expect(form.driverRows).toHaveCount(0);
    await expect(form.noDriverMessage).toHaveText("No driver found");
    await expect(form.driverMeta).toHaveText(`0 of ${total} drivers match`);

    await form.driverSearch.press("Escape");
    await expect(form.driverSearch).toHaveValue("");
    await expect(form.driverRows).toHaveCount(total);
    await form.expectSubmitDisabled();
  });

  test("ASAP-FORM-030: Stop search with no match lists nothing @regression @negative @manager @prod", async ({ createFormPage: form }) => {
    await form.searchStops("pickup", "zz-no-such-stop");
    await expect(form.stopMenuOptions("pickup")).toHaveCount(0);
    await form.closeStopMenu();
    expect((await form.values()).pickup).toBe("");
  });

  // ------------------------------------------------------------------ edge

  test("ASAP-FORM-040: Text fields stop at their maximum length @regression @edge @manager @prod", async ({ createFormPage: form }) => {
    await form.typeName("N".repeat(55));
    await expect(form.nameInput).toHaveValue("N".repeat(50));
    await form.reveal(form.noteInput);
    await form.noteInput.fill("n".repeat(200));
    await expect(form.noteInput).toHaveValue("n".repeat(150));
    await form.roomInput.fill("R".repeat(15));
    await expect(form.roomInput).toHaveValue("R".repeat(10));
    await form.typePhone("12345678901234567890");
    expect((await form.phoneInput.inputValue()).length, "phone digits are capped").toBeLessThanOrEqual(15);
  });

  test("ASAP-FORM-041: Names with quotes, markup and accents are kept as typed @regression @edge @manager @prod", async ({ createFormPage: form }) => {
    const name = `O'Brien & <b>José</b> "Ž"`;
    await form.chooseMode("queue");
    await form.selectStop("pickup", STOP_A);
    await form.selectStop("dropoff", STOP_B);
    await form.typeName(name);
    await expect(form.nameInput).toHaveValue(name);
    await expect(form.root.locator("b", { hasText: "José" })).toHaveCount(0);
    await form.expectSubmitEnabled();
  });

  test("ASAP-FORM-042: The chosen drop-off is left out of the pick-up list, so a stop can't be both @regression @edge @manager @prod", async ({ createFormPage: form }) => {
    const all = await form.stopNames("pickup");
    await form.chooseMode("queue");
    await fillRequired(form);
    await expect.poll(() => form.stopNames("pickup")).toEqual(all.filter((s) => s !== STOP_B));
    const menu = await form.openStopMenu("pickup");
    await expect(menu.getByRole("heading", { level: 5, name: STOP_B, exact: true })).toHaveCount(0);
    await form.closeStopMenu();
    expect(await form.selectedStop("pickup")).toBe(STOP_A);
    await form.expectSubmitEnabled();
  });

  test("ASAP-FORM-043: Changing the pick-up puts the old one back in the drop-off list @regression @edge @manager @prod", async ({ createFormPage: form }) => {
    await form.selectStop("pickup", STOP_A);
    await expect.poll(() => form.stopNames("dropoff")).not.toContain(STOP_A);
    await form.selectStop("pickup", STOP_B);
    await expect.poll(() => form.stopNames("dropoff")).toContain(STOP_A);
    expect(await form.stopNames("dropoff")).not.toContain(STOP_B);
  });

  test("ASAP-FORM-044: A pinned pick-up survives Clear; a new pick-up unpins it @regression @edge @manager @prod", async ({ createFormPage: form }) => {
    await form.selectStop("pickup", STOP_A);
    await form.pin("pickup");
    await expect(form.pickupPin).toHaveClass(/\bactive\b/);
    await form.typeName(RIDER);

    await form.clickClear();
    await expect.poll(async () => (await form.values()).name).toBe("");
    await expect.poll(() => form.selectedStop("pickup")).toBe(STOP_A);

    await form.selectStop("pickup", STOP_B);
    await expect(form.pickupPin).not.toHaveClass(/\bactive\b/);
    await form.clickClear();
    await expect.poll(async () => (await form.values()).pickup).toBe("");
  });

  test("ASAP-FORM-045: Enter in driver search picks the first match and never submits @regression @edge @manager @prod", async ({ createFormPage: form }) => {
    await form.chooseMode("queue");
    await fillRequired(form);
    await form.chooseMode("now");
    await form.searchDrivers(DRIVER);
    await expect(form.driverRows.first()).toBeVisible();
    const first = (await form.driverRows.first().locator(".asap-pick-name").innerText()).replace(/Suggested/, "").trim();
    test.skip(first !== DRIVER, `First match is "${first}" (may have a shuttle and send route requests)`);

    await form.driverSearch.press("Enter");
    await expect(form.driverRow(DRIVER)).toHaveAttribute("aria-selected", "true");
    await form.expectSubmitEnabled();
    await expect(form.root).toBeVisible();
  });

  test("ASAP-FORM-046: After a reload the form is closed and empty; the label matches the mode @regression @edge @manager @prod", async ({ page, asapDashboardPage: dash, createFormPage: form }) => {
    await form.chooseMode("queue");
    await fillRequired(form);
    await page.reload({ waitUntil: "domcontentloaded" });
    await dash.expectLoaded();
    await expect(form.root).toBeHidden();

    await form.open(dash.createButton);
    expect((await form.values()).name).toBe("");
    await expect(form.stopToggle("pickup")).toHaveClass(/\bbs-placeholder\b/);
    // The browser may restore the mode toggle on reload; the button label must follow it
    const queue = (await form.addToQueueButton.getAttribute("aria-checked")) === "true";
    await form.expectMode(queue ? "queue" : "now");
    await form.expectSubmitDisabled();
  });
});

/**
 * Safety-net check: the submit block must catch a submit that passes every
 * client check. Staging only (not @prod): if the block ever stops matching,
 * this would create one queued request with no phone (no SMS), named
 * QA-ASAP-..., and the test fails on the spot.
 */
test.describe("ASAP Create form: submit block self-check @asap-mode @manager", () => {
  test.beforeEach(async ({ asapDashboardPage, createFormPage }) => {
    test.skip(env !== "staging", "Staging-only safety-net check");
    await openForm(asapDashboardPage, createFormPage);
  });

  test.afterEach(async ({ context }) => {
    await context.clearCookies();
  });

  test("ASAP-FORM-050: A valid Add to queue submit is aborted in the browser @regression @manager", async ({
    createFormPage: form,
    blockedDispatch,
    appWrites,
  }, testInfo) => {
    await form.chooseMode("queue");
    await fillRequired(form, uniqueRiderName(testInfo.workerIndex));
    await form.expectSubmitEnabled();
    appWrites.reset();

    await form.clickSubmit();
    await expect.poll(() => blockedDispatch.attempts(), { message: "submit requests caught by the block" }).toBe(1);
    // The only write the page tried is the aborted submit itself
    expect(appWrites.list().filter((e) => !e.startsWith("page error"))).toEqual(["POST /web/Ajax/pendingDispatchDriver"]);
  });
});
