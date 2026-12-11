import { Page, Locator, expect } from "@playwright/test";
import { TIMEOUTS } from "../../constants";

/**
 * The operator's Create Pick Me Request panel on /dashboard and the map's
 * request card it can open (TMSLive public/web/assets/js-v1/pickme-create.js,
 * pickme-map.js).
 *
 * - "Pick Me request" (top bar, next to the bell) opens the panel. Routes and
 *   on-demand stops come from web/dashboard/pickmeCreateOptions; picking a
 *   route asks web/dashboard/pickmeAvailability and a closed route shows its
 *   message as the stop error.
 * - Field errors show once the operator has tried to submit (the "pmc-err-*"
 *   lines). The phone is an intl-tel-input that starts on the country the
 *   dashboard's SMS Guest field shows.
 * - "Create Dispatch" POSTs web/dashboard/pickmeCreateRequest (creates a REAL
 *   request and texts the rider), closes the panel, toasts "Pick Me request
 *   created", reloads the bell and opens the map's assign card for the new
 *   request (`.pm-card[data-kind="request"]`).
 *
 * Form tests block pickmeCreateRequest (the `blockedWrites` fixture).
 *
 * Route and On-demand stop (staging since 2026-12-11): each is a button
 * (aria-haspopup="listbox") that opens a `role="listbox"` of `role="option"`
 * rows (`data-i` = position among the real options). The original <select>
 * stays in the DOM, display:none and aria-hidden, and holds the value and the
 * options: read from the select, pick through the button with pickFromList().
 */
export class FrPickmeCreatePanel {
  readonly page: Page;
  readonly openButton: Locator;
  readonly panel: Locator;
  /** The hidden <select>s: value, options, disabled. */
  readonly routeSelect: Locator;
  readonly stopSelect: Locator;
  /** The visible pickers (open the listbox). */
  readonly routePicker: Locator;
  readonly stopPicker: Locator;
  readonly nameInput: Locator;
  readonly ridersSelect: Locator;
  /** The visible Riders picker (a listbox like Route / On-demand stop since 2026-12-11). */
  readonly ridersPicker: Locator;
  readonly phoneInput: Locator;
  readonly noteInput: Locator;
  readonly stopError: Locator;
  readonly riderError: Locator;
  readonly submitError: Locator;
  readonly clearButton: Locator;
  readonly dispatchButton: Locator;
  readonly closeButton: Locator;
  /** The map's request card (assign / reject from the map). */
  readonly mapCard: Locator;

  constructor(page: Page) {
    this.page = page;
    this.openButton = page.getByRole("button", { name: "Pick Me request" });
    this.panel = page.getByRole("dialog", { name: "Create Pick Me Request" });
    this.routeSelect = this.panel.locator("select.pmc-route");
    this.stopSelect = this.panel.locator("select.pmc-stop");
    this.routePicker = this.panel.getByRole("button", { name: "Route", exact: true });
    this.stopPicker = this.panel.getByRole("button", { name: "On-demand stop", exact: true });
    this.nameInput = this.panel.getByLabel("Rider name");
    this.ridersSelect = this.panel.locator("select.pmc-riders");
    this.ridersPicker = this.panel.getByRole("button", { name: "Riders", exact: true });
    this.phoneInput = this.panel.getByLabel("Rider phone");
    this.noteInput = this.panel.getByLabel("Notes");
    this.stopError = this.panel.locator(".pmc-err-stop");
    this.riderError = this.panel.locator(".pmc-err-rider");
    this.submitError = this.panel.locator(".pmc-err-submit");
    this.clearButton = this.panel.getByRole("button", { name: "Clear" });
    this.dispatchButton = this.panel.locator(".pmc-dispatch");
    this.closeButton = this.panel.getByRole("button", { name: "Close" });
    this.mapCard = page.locator('.pm-card[data-kind="request"]');
  }

  /**
   * Open the panel from the top bar. The button appears only once
   * pickmeCreateOptions answers: 10-20 s after the dashboard is ready on
   * staging, up to a minute when staging is slow (seen 2026-12-05).
   */
  async open(): Promise<void> {
    await this.openButton.click({ timeout: 90_000 });
    await expect(this.panel).toBeVisible();
  }

  /**
   * Pick a route and wait until the form has its availability: the change
   * shows "Checking Pick Me hours…" at once and clears it when
   * pickmeAvailability answers or fails (the form gives that call 20 s; a
   * timed-out call sends no response, so this waits on the line, not on a
   * response).
   */
  async chooseRoute(routeId: number): Promise<void> {
    await pickFromList(this.routePicker, this.routeSelect, String(routeId));
    await expect(this.panel.locator(".pmc-avail")).toHaveText("", { timeout: TIMEOUTS.NAVIGATION });
  }

  /** Pick an on-demand stop through its picker, as a user does. */
  async chooseStop(stopId: number | string): Promise<void> {
    await pickFromList(this.stopPicker, this.stopSelect, String(stopId));
  }

  /** Choose the rider count through the Riders picker. */
  async chooseRiders(count: number): Promise<void> {
    await pickFromList(this.ridersPicker, this.ridersSelect, String(count));
  }

  /** Values of a select's real options (the empty placeholder left out). */
  async optionValues(select: Locator): Promise<string[]> {
    return (await select.locator("option").evaluateAll((options) => options.map((o) => (o as HTMLOptionElement).value))).filter(Boolean);
  }

  /** The dial code the phone field has selected, e.g. "91" (intl-tel-input). */
  async phoneDialCode(): Promise<string> {
    return this.page.evaluate(() => {
      const $ = (window as unknown as { jQuery: (s: string) => { intlTelInput: (m: string) => { dialCode?: string } } }).jQuery;
      return String($(".pmc-phone").intlTelInput("getSelectedCountryData")?.dialCode ?? "");
    });
  }

  /**
   * Put the phone field on a country by its ISO code (intl-tel-input
   * setCountry). Test setup only: it guarantees the text goes to the team's
   * test phone and never to a stranger with the same digits elsewhere.
   */
  async setPhoneCountry(iso2: string): Promise<void> {
    await this.page.evaluate((iso) => {
      const $ = (window as unknown as { jQuery: (s: string) => { intlTelInput: (m: string, v: string) => void } }).jQuery;
      $(".pmc-phone").intlTelInput("setCountry", iso);
    }, iso2);
  }

  /** The map card's driver row (a radio), by driver name. */
  mapCandidate(driverName: string): Locator {
    return this.mapCard.locator("label.pm-cand").filter({ has: this.page.locator(".pm-cand-driver", { hasText: driverName }) });
  }
}

/**
 * Pick `value` in one of the Create form's listbox pickers: open the picker,
 * click the row at that option's position, and wait until the hidden <select>
 * holds the value (the form's change handlers run off the select).
 */
export async function pickFromList(picker: Locator, select: Locator, value: string): Promise<void> {
  const values = (await select.locator("option").evaluateAll((options) => options.map((o) => (o as HTMLOptionElement).value))).filter(Boolean);
  const index = values.indexOf(value);
  if (index < 0) throw new Error(`"${value}" is not offered (options: ${values.join(", ")})`);
  await picker.click();
  await picker.page().locator('[role="listbox"]:visible').locator(`[role="option"][data-i="${index}"]`).click();
  await expect(select).toHaveValue(value);
}
