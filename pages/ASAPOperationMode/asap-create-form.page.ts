import { Page, Locator, expect } from "@playwright/test";
import { TIMEOUTS } from "../../constants";

export type StopField = "pickup" | "dropoff";
export type RequestMode = "now" | "queue";

/** Button labels per mode (od-asap-ui.js LABEL_DISPATCH / LABEL_QUEUE). CSS shows them upper-case. */
export const SUBMIT_LABELS: Record<RequestMode, RegExp> = {
  now: /^\s*Create Dispatch\s*$/i,
  queue: /^\s*Create Request\s*$/i,
};

/** Validation texts (global-msg.js) shown in `.input-error[data-error=<field>]`. */
export const FORM_ERRORS = {
  phoneFormat: "Phone number is not in correct format.",
  enterPhone: "Enter phone number.",
} as const;

export const QUEUE_NOTE = "The request goes to New Requests. Assign a driver from there when one is free.";

const STOP_SELECT_ID: Record<StopField, string> = { pickup: "dispatch_pickup", dropoff: "dispatch_dropoff" };

/** Field values read straight from the form controls. */
export type FormValues = {
  name: string;
  phone: string;
  country: string;
  count: string;
  pickup: string;
  dropoff: string;
  note: string;
  room: string;
  ada: boolean;
  driver: string;
};

/**
 * "Create New Request" form on the ASAP Dispatch page (/dashboard), opened by Create.
 *
 * TMSLive source:
 *   application/modules/web/views/dashboard/ondemand-dashboard-asap.php  (markup: #create-od-request, form#dispatch-form)
 *   public/web/assets/js-v1/pbx-old.js   checkCanDispatch (button enable rule), validateFormData (submit
 *                                        checks), checkLength (phone), clearRequestForm (Clear)
 *   public/web/assets/js-v1/od-asap-ui.js mode toggle, driver picker, button label
 *
 * Behaviour that matters for tests (verified on staging 2026-12-04):
 * - The submit button enables when name (trimmed) + pick-up + drop-off are set AND
 *   (Add to queue OR a driver is picked). The check runs on KEYUP of the name field,
 *   so type with pressSequentially; fill() skips it and leaves a stale button state.
 * - The phone is optional. An invalid phone never disables the button: the
 *   "not in correct format" hint shows at >= 10 digits and submit stops with
 *   "Enter phone number.". The default country is India (+91).
 * - Submitting POSTs web/Ajax/pendingDispatchDriver (Add to queue),
 *   pendingDispatch (driver without a shuttle) or ondemandDispatch (driver with
 *   a shuttle); each creates a real request. Phase 2 tests block all of them
 *   (fixtures SUBMIT_ENDPOINTS) and assert none was called.
 * - The form scrolls with mCustomScrollbar (CSS transforms), which Playwright
 *   can't scroll into view: `reveal()` scrolls it to the element first.
 * - Stop pins and the form state live in the browser only (cookies), never on
 *   the server. Stop and driver pickers send no requests unless the driver has a
 *   shuttle (route calculation): use a driver without one in read-only tests.
 */
export class AsapCreateFormPage {
  readonly page: Page;

  readonly root: Locator;
  readonly title: Locator;
  readonly closeButton: Locator;

  // Step 1: stops
  readonly pickupSelect: Locator;
  readonly dropoffSelect: Locator;
  readonly pickupPin: Locator;
  readonly dropoffPin: Locator;

  // Step 2: rider
  readonly nameInput: Locator;
  readonly countSelect: Locator;
  readonly countToggle: Locator;
  readonly phoneInput: Locator;
  readonly countryInput: Locator;
  readonly adaCheckbox: Locator;
  readonly adaLabel: Locator;
  readonly noteInput: Locator;
  readonly roomInput: Locator;

  // Step 3: driver
  readonly assignNowButton: Locator;
  readonly addToQueueButton: Locator;
  readonly queueNote: Locator;
  readonly driverPicker: Locator;
  readonly driverSearch: Locator;
  readonly driverRows: Locator;
  readonly driverMeta: Locator;
  readonly noDriverMessage: Locator;
  readonly changeDriverButton: Locator;
  readonly driverSelect: Locator;

  // Footer
  readonly clearButton: Locator;
  readonly submitButton: Locator;

  constructor(page: Page) {
    this.page = page;
    this.root = page.locator("#create-od-request");
    this.title = page.locator("#formTitle");
    this.closeButton = this.root.locator(".close-btn");

    this.pickupSelect = page.locator("#dispatch_pickup");
    this.dropoffSelect = page.locator("#dispatch_dropoff");
    this.pickupPin = page.locator("#stop-pin-btn-pick");
    this.dropoffPin = page.locator("#stop-pin-btn-drop");

    this.nameInput = page.locator("#dispatch_guest_name");
    this.countSelect = page.locator("#dispatch_guest_count");
    this.countToggle = page.locator("button[data-id=dispatch_guest_count]");
    this.phoneInput = page.locator("#dispatch_guest_phone");
    this.countryInput = page.locator("#guest_country");
    this.adaCheckbox = page.locator("#guest_ada");
    this.adaLabel = page.locator("label[for=guest_ada]");
    this.noteInput = page.locator("#guest_note");
    this.roomInput = page.locator("#room_number");

    this.assignNowButton = page.locator(".asap-mode-btn[data-mode=now]");
    this.addToQueueButton = page.locator(".asap-mode-btn[data-mode=queue]");
    this.queueNote = page.locator(".asap-queue-note");
    this.driverPicker = page.locator("#asapFormPicker");
    this.driverSearch = page.locator("#asap_form_driver_search");
    this.driverRows = page.locator("#asapFormDrivers .asap-driver-row");
    this.driverMeta = page.locator("#asapFormMeta");
    this.noDriverMessage = page.locator("#asapFormDrivers .asap-driver-empty");
    this.changeDriverButton = page.locator("#asapFormDrivers .asap-change-driver");
    this.driverSelect = page.locator("#dispatch_driver");

    this.clearButton = page.locator("#clear_form");
    this.submitButton = page.locator("#do_dispatch");
  }

  /** Open the form from the Dispatch page's Create button. */
  async open(createButton: Locator): Promise<void> {
    await createButton.click();
    await expect(this.root).toBeVisible({ timeout: TIMEOUTS.ACTION });
    await expect(this.title).toHaveText("Create New Request");
  }

  async close(): Promise<void> {
    await this.closeButton.click();
    await expect(this.root).toBeHidden();
  }

  /** Scroll the form's custom scrollbar so `target` is on screen (no-op outside the scroll area). */
  async reveal(target: Locator): Promise<void> {
    await target.first().evaluate((el) => {
      const box = el.closest("#create-od-request .new-request-wrap");
      const $ = (window as unknown as { jQuery?: (el: Element) => { mCustomScrollbar?: (...a: unknown[]) => void } }).jQuery;
      if (box && $) $(box).mCustomScrollbar?.("scrollTo", el, { scrollInertia: 0 });
    });
  }

  /** The visible bootstrap-select button for a stop field. */
  stopToggle(field: StopField): Locator {
    return this.page.locator(`button[data-id=${STOP_SELECT_ID[field]}]`);
  }

  /** The open dropdown of a stop field (with its own search box). */
  stopMenu(field: StopField): Locator {
    return this.page.locator(`button[data-id=${STOP_SELECT_ID[field]}] ~ .dropdown-menu`).first();
  }

  /** Rendered dropdown options of a stop field that are currently shown. */
  stopMenuOptions(field: StopField): Locator {
    return this.stopMenu(field).getByRole("option").filter({ visible: true });
  }

  /** Stop names offered by a stop field (the underlying <select>, placeholder excluded). */
  async stopNames(field: StopField): Promise<string[]> {
    const select = field === "pickup" ? this.pickupSelect : this.dropoffSelect;
    return select.locator("option").evaluateAll((options) =>
      options.filter((o) => (o as HTMLOptionElement).value !== "").map((o) => (o.textContent ?? "").trim())
    );
  }

  async openStopMenu(field: StopField): Promise<Locator> {
    await this.reveal(this.stopToggle(field));
    await this.stopToggle(field).click();
    const menu = this.stopMenu(field);
    await expect(menu.getByRole("textbox")).toBeVisible();
    return menu;
  }

  async closeStopMenu(): Promise<void> {
    await this.page.keyboard.press("Escape");
  }

  async selectStop(field: StopField, stopName: string): Promise<void> {
    const menu = await this.openStopMenu(field);
    // Each option is "icon + <h5>name</h5> + <p>address</p>": match on the name heading.
    // The inner locator is rooted at page: filter({ has }) with a container-rooted locator matches nothing.
    await menu
      .getByRole("option")
      .filter({ has: this.page.getByRole("heading", { level: 5, name: stopName, exact: true }) })
      .click();
    await expect.poll(() => this.selectedStop(field)).toBe(stopName);
  }

  /** Name of the stop chosen in a stop field ("" when none). The button title also holds the address. */
  async selectedStop(field: StopField): Promise<string> {
    const select = field === "pickup" ? this.pickupSelect : this.dropoffSelect;
    return select.evaluate((el) => {
      const s = el as HTMLSelectElement;
      return s.value === "" ? "" : (s.selectedOptions[0]?.textContent ?? "").trim();
    });
  }

  /** Type into a stop field's dropdown search; leaves the menu open. */
  async searchStops(field: StopField, text: string): Promise<Locator> {
    const menu = await this.openStopMenu(field);
    await menu.getByRole("textbox").fill(text);
    return menu;
  }

  async pin(field: StopField): Promise<void> {
    const pin = field === "pickup" ? this.pickupPin : this.dropoffPin;
    await this.reveal(pin);
    await pin.click();
  }

  /** Type the rider name like a user (keyup runs the button check). */
  async typeName(text: string): Promise<void> {
    await this.reveal(this.nameInput);
    await this.nameInput.click();
    await this.nameInput.press("ControlOrMeta+A");
    await this.nameInput.press("Backspace");
    if (text) await this.nameInput.pressSequentially(text);
  }

  async typePhone(digits: string): Promise<void> {
    await this.clearPhone();
    if (digits) await this.phoneInput.pressSequentially(digits);
  }

  async clearPhone(): Promise<void> {
    await this.reveal(this.phoneInput);
    await this.phoneInput.click();
    await this.phoneInput.press("ControlOrMeta+A");
    await this.phoneInput.press("Backspace");
  }

  /** "1 Rider", "2 Riders", ... as offered by the rider count picker. */
  async riderCountLabels(): Promise<string[]> {
    return this.countSelect.locator("option").evaluateAll((options) => options.map((o) => (o.textContent ?? "").trim()));
  }

  async selectRiderCount(count: number): Promise<void> {
    await this.reveal(this.countToggle);
    await this.countToggle.click();
    const label = count === 1 ? "1 Rider" : `${count} Riders`;
    await this.page
      .locator("button[data-id=dispatch_guest_count] ~ .dropdown-menu")
      .first()
      .locator("li a")
      .filter({ hasText: new RegExp(`^\\s*${label}\\s*$`) })
      .click();
    await expect(this.countToggle).toHaveAttribute("title", label);
  }

  async chooseMode(mode: RequestMode): Promise<void> {
    const button = mode === "now" ? this.assignNowButton : this.addToQueueButton;
    await this.reveal(button);
    await button.click();
    await expect(button).toHaveAttribute("aria-checked", "true");
  }

  /** A driver row by the driver's exact name (row text also holds shuttle and load). */
  driverRow(driverName: string): Locator {
    return this.driverRows.filter({
      has: this.page.locator(".asap-pick-name", { hasText: new RegExp(`^\\s*${escapeRegExp(driverName)}\\s*(Suggested)?\\s*$`) }),
    });
  }

  async pickDriver(driverName: string): Promise<void> {
    const row = this.driverRow(driverName);
    await this.reveal(row);
    await row.click();
    await expect(row).toHaveAttribute("aria-selected", "true");
  }

  async searchDrivers(text: string): Promise<void> {
    await this.reveal(this.driverSearch);
    await this.driverSearch.fill(text);
  }

  async clickClear(): Promise<void> {
    await this.reveal(this.clearButton);
    await this.clearButton.click();
  }

  /**
   * Click the submit button. Phase 2 calls it only with the submit endpoints
   * blocked (blockedDispatch); Phase 3 submits for real.
   *
   * The button is a form submit: Playwright's click() can take the form POST
   * for a navigation and wait for it forever. A DOM click fires the same
   * handlers (and does nothing while the button is disabled, like a user's).
   */
  async clickSubmit(): Promise<void> {
    await this.reveal(this.submitButton);
    await expect(this.submitButton).toBeVisible();
    // A real click first moves focus off the field being typed in, which fires its
    // change/blur validation; the DOM click below would skip that, so blur first.
    await this.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await this.submitButton.evaluate((el) => (el as HTMLButtonElement).click());
  }

  /** The validation message slot of a field. */
  fieldError(field: string): Locator {
    return this.root.locator(`.input-error[data-error="${field}"]`).first();
  }

  /** Validation messages currently shown, as "field: text". */
  async activeErrors(): Promise<string[]> {
    return this.root
      .locator(".input-error.active")
      .evaluateAll((els) => els.map((e) => `${(e as HTMLElement).dataset.error}: ${(e.textContent ?? "").trim()}`));
  }

  async values(): Promise<FormValues> {
    return this.page.evaluate(() => {
      const val = (sel: string) => (document.querySelector(sel) as HTMLInputElement | null)?.value ?? "";
      return {
        name: val("#dispatch_guest_name"),
        phone: val("#dispatch_guest_phone"),
        country: val("#guest_country"),
        count: val("#dispatch_guest_count"),
        pickup: val("#dispatch_pickup"),
        dropoff: val("#dispatch_dropoff"),
        note: val("#guest_note"),
        room: val("#room_number"),
        ada: (document.querySelector("#guest_ada") as HTMLInputElement | null)?.checked ?? false,
        driver: val("#dispatch_driver"),
      };
    });
  }

  /** Submit button is disabled (the app sets both the attribute and the pointer-event class). */
  async expectSubmitDisabled(): Promise<void> {
    await expect(this.submitButton).toBeDisabled();
    await expect(this.submitButton).toHaveClass(/\bpointer-event\b/);
  }

  async expectSubmitEnabled(): Promise<void> {
    await expect(this.submitButton).toBeEnabled();
    await expect(this.submitButton).not.toHaveClass(/\bpointer-event\b/);
  }

  async expectMode(mode: RequestMode): Promise<void> {
    const [on, off] = mode === "now" ? [this.assignNowButton, this.addToQueueButton] : [this.addToQueueButton, this.assignNowButton];
    await expect(on).toHaveAttribute("aria-checked", "true");
    await expect(off).toHaveAttribute("aria-checked", "false");
    await expect(this.submitButton).toHaveText(SUBMIT_LABELS[mode]);
    if (mode === "now") {
      await expect(this.driverPicker).toBeVisible();
      await expect(this.queueNote).toBeHidden();
    } else {
      await expect(this.driverPicker).toBeHidden();
      await expect(this.queueNote).toBeVisible();
    }
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
