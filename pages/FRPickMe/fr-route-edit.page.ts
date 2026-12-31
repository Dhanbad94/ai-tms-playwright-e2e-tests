import { Locator, Page, Request, expect } from "@playwright/test";
import { TIMEOUTS } from "../../constants";

/** web/Route/saveRoute answer (TMSLive Route::saveRoute / pickmeRefuse). */
export type SaveRouteAnswer = {
  code?: string | number;
  status?: string;
  message?: string;
  pickme_block?: { action: string; total: number; stops: { stop: string; need_driver: number; waiting_trip: number; on_trip: number }[] };
};

const SAVE_ROUTE = /\/web\/Route\/saveRoute\b/;

/**
 * Edit Route (`edit-route?id=<route>`) and the save both it and the Stops page
 * (`add-stop`) post to: `web/Route/saveRoute` (TMSLive route.js / addstop.js).
 *
 * - Remove Stop: the stop card's ⋯ menu > Remove Stop > "Confirm Stop Remove"
 *   Delete. Nothing is sent until Update Route; a route with a schedule then
 *   asks "Confirm Update Route" (its trips are regenerated) and the save goes
 *   out on UPDATE.
 * - A refusal answers code 203 with `pickme_block`, and the page shows the
 *   "Riders are waiting here" modal (pickme-guard-modal.js).
 * - `captureSave` records the exact body the page would post and blocks it,
 *   so a test can put the route back with `replaySave` if a change it expected
 *   to be refused went through.
 */
export class FrRouteEditPage {
  readonly updateRouteButton: Locator;
  readonly guardModal: Locator;

  constructor(
    private readonly page: Page,
    private readonly baseUrl: string,
  ) {
    this.updateRouteButton = page.getByRole("button", { name: /^update route$/i });
    this.guardModal = page.getByRole("dialog", { name: "Riders are waiting here" });
  }

  async goto(routeId: number): Promise<void> {
    await this.page.goto(`${this.baseUrl}/edit-route?id=${routeId}`, { waitUntil: "domcontentloaded", timeout: TIMEOUTS.NAVIGATION });
    await expect(this.page.locator("li.routeNode").nth(1)).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
  }

  /** An on-demand stop card (phone icon) by the stop's name. */
  onDemandCard(stopName: string): Locator {
    return this.page.locator("li.routeNode.stopOnDemand", { hasText: stopName });
  }

  /** ⋯ > Remove Stop > Delete. Only the page changes; nothing is saved yet. */
  async removeStop(stopName: string): Promise<void> {
    const card = this.onDemandCard(stopName);
    await card.locator("button, a").last().click();
    await this.page.getByText("Remove Stop", { exact: true }).locator("visible=true").first().click();
    // The ⋯ popover can stay open over the dialogs and take clicks; Enter on the focused button still confirms.
    const remove = this.page.getByRole("button", { name: "Delete", exact: true });
    const segmentWarning = this.page.getByRole("dialog").filter({ has: this.page.getByRole("heading", { name: "Custom Segment Warning" }) });
    // A stop next to a custom-drawn segment first warns that the segment goes too (page only; nothing is saved yet).
    await expect(remove.or(segmentWarning)).toBeVisible();
    if (await segmentWarning.isVisible()) {
      const proceed = segmentWarning.getByRole("button", { name: "Continue" });
      await proceed.focus();
      await proceed.press("Enter");
    }
    await expect(remove).toBeVisible();
    await remove.focus();
    await remove.press("Enter");
    await expect(card).toHaveCount(0);
  }

  /** Update Route (and UPDATE on "Confirm Update Route" when the route has a schedule). */
  private async pressUpdate(): Promise<void> {
    // "Confirm Update Route" fades in, so wait for its UPDATE (isVisible does not wait). A modal
    // still open from an earlier press covers Update Route: answer it instead of pressing again.
    const confirm = this.page.locator(".update-confirm-modal").getByRole("button", { name: /^update$/i });
    if (!(await confirm.isVisible())) {
      await this.updateRouteButton.click();
      await confirm.waitFor({ state: "visible", timeout: 5_000 }).catch(() => undefined);
    }
    if (await confirm.isVisible()) await confirm.click();
  }

  /**
   * Press Update Route until the page actually sends the save: while the map is
   * still working out the route the button does nothing, so a press can be lost.
   */
  private async pressUntilSent(): Promise<Request> {
    let sent: Request | undefined;
    await expect(async () => {
      const request = this.page.waitForRequest(SAVE_ROUTE, { timeout: 8_000 });
      await this.pressUpdate();
      sent = await request;
    }).toPass({ timeout: TIMEOUTS.NAVIGATION, intervals: [2_000] });
    return sent!;
  }

  /**
   * Add an existing org stop (the map's stop library) to the route as an
   * on-demand stop, the way an operator does: its library marker > "Click to
   * Add this Stop" > Add New Stop with the stop filled in > Stop Type
   * On-Demand > ADD. When the route's last stop has a custom segment the page
   * first warns that adding at the end removes it; that is accepted (the
   * caller puts the route back with `replaySave`). Only the page changes;
   * nothing is saved until `save()`.
   */
  async addLibraryStopAsOnDemand(stopId: number, stopName: string): Promise<void> {
    const index = await this.page.evaluate((id) => {
      const lib = (window as unknown as { airport_array?: { stop_id?: unknown; id?: unknown }[] }).airport_array ?? [];
      return lib.findIndex((a) => String(a.stop_id) === String(id) || String(a.id) === String(id));
    }, stopId);
    expect(index, `stop ${stopId} is in the Edit Route stop library`).toBeGreaterThanOrEqual(0);
    await this.page.evaluate((i) => {
      const w = window as unknown as { newM: unknown[]; google: { maps: { event: { trigger(target: unknown, name: string): void } } } };
      w.google.maps.event.trigger(w.newM[i], "click");
    }, index);
    await this.page.getByText(/^Click to Add this Stop$/).locator("visible=true").first().click({ timeout: TIMEOUTS.ACTION });
    const form = this.page.locator("#addNewStopModal");
    const segmentWarning = this.page.getByRole("dialog").filter({ has: this.page.getByRole("heading", { name: "Custom Segment Warning" }) });
    // The hidden form is in the page from the start: wait for whichever of the two is shown.
    await expect.poll(async () => (await form.isVisible()) || (await segmentWarning.isVisible()), { timeout: TIMEOUTS.ACTION }).toBe(true);
    if (await segmentWarning.isVisible()) await segmentWarning.getByRole("button", { name: "Continue" }).click();
    await expect(form).toBeVisible({ timeout: TIMEOUTS.ACTION });
    await expect(this.page.locator("#stopName")).toHaveValue(stopName);
    await this.page.locator("#stopTypeDropdown .stop-input-wrapper").click();
    await this.page.locator('#stopTypeDropdown .stop-dropdown-item[data-value="OD"]').click();
    await expect(this.page.locator("#stopTypeText")).toHaveText("On-Demand");
    await this.page.locator("#btnAddStop").click();
    await expect(this.onDemandCard(stopName)).toHaveCount(1, { timeout: TIMEOUTS.NAVIGATION });
  }

  /** Save the edited route and return the server's answer. */
  async save(): Promise<SaveRouteAnswer> {
    const response = await (await this.pressUntilSent()).response();
    return parseAnswer((await response?.text()) ?? "");
  }

  /** The body Update Route would post right now, captured and blocked (nothing is saved). */
  async captureSave(): Promise<string> {
    await this.page.route(SAVE_ROUTE, (route) => route.abort());
    try {
      // The aborted save makes the page alert "error"; Playwright dismisses it.
      return (await this.pressUntilSent()).postData() ?? "";
    } finally {
      await this.page.unroute(SAVE_ROUTE);
    }
  }

  /** Post a captured body again, the way the page posts it (AJAX form post). */
  async replaySave(body: string): Promise<SaveRouteAnswer> {
    const response = await this.page.request.post(`${this.baseUrl}/web/Route/saveRoute`, {
      data: body,
      headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8", "X-Requested-With": "XMLHttpRequest" },
      timeout: TIMEOUTS.NAVIGATION,
    });
    return parseAnswer(await response.text());
  }
}

/**
 * The Stops page (`add-stop`): Edit Stop > Update Stop posts `web/Route/saveRoute`
 * with `update_arr` (no routeId); `Route::saveRoute` refuses a move or a type
 * change of a stop riders wait at (`strandedByStopEdit`).
 */
export class FrStopsPage {
  constructor(
    private readonly page: Page,
    private readonly baseUrl: string,
  ) {}

  async goto(): Promise<void> {
    await this.page.goto(`${this.baseUrl}/add-stop`, { waitUntil: "domcontentloaded", timeout: TIMEOUTS.NAVIGATION });
    await expect(this.page.locator("li.stopCardBox").first()).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
  }

  card(stopName: string): Locator {
    return this.page.locator("li.stopCardBox", { has: this.page.locator("h4", { hasText: stopName }) });
  }

  /** Edit Stop on a stop, then Update Stop with nothing changed: the body it would post, captured and blocked. */
  async captureUnchangedSave(stopName: string): Promise<string> {
    const card = this.card(stopName);
    await expect(card).toHaveCount(1);
    // The card's popover holds editCard(<index>); the ⋯ toggle opens it.
    const index = await card.locator("li.editbtn a").getAttribute("onclick").then((s) => /editCard\((\d+)\)/.exec(s ?? "")?.[1]);
    expect(index, "Edit Stop action on the card").toBeTruthy();
    await this.page.evaluate((i) => (window as unknown as { editCard: (n: number) => void }).editCard(Number(i)), index);
    const update = this.page.getByRole("button", { name: /^update stop$/i });
    await expect(update).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
    let body = "";
    await this.page.route(SAVE_ROUTE, (route) => {
      body = route.request().postData() ?? "";
      return route.abort();
    });
    try {
      await update.click();
      await expect.poll(() => body, { timeout: TIMEOUTS.NAVIGATION }).not.toBe("");
    } finally {
      await this.page.unroute(SAVE_ROUTE);
    }
    return body;
  }
}

/** A Stops-page save body with the stop moved `dLat` degrees north (every copy of its latitude in the payload). */
export function movedStopBody(body: string, stopId: number, dLat: number): string {
  const params = new URLSearchParams(body);
  const data = JSON.parse(params.get("data") ?? "{}") as Record<string, unknown>;
  let moved = 0;
  const shift = (stop: Record<string, unknown> | undefined) => {
    if (stop && Number(stop.stop_id) === stopId && stop.latitude !== undefined) {
      stop.latitude = (Number(stop.latitude) + dLat).toFixed(8);
      moved++;
    }
  };
  for (const key of ["update_arr", "coordinates"]) {
    const value = data[key];
    const list = typeof value === "string" && value.startsWith("[") ? (JSON.parse(value) as Record<string, unknown>[]) : value;
    if (Array.isArray(list)) list.forEach((s) => shift(s as Record<string, unknown>));
    else if (list && typeof list === "object") Object.values(list as Record<string, Record<string, unknown>>).forEach(shift);
    if (typeof value === "string" && value.startsWith("[")) data[key] = JSON.stringify(list);
  }
  if (!moved) throw new Error(`stop ${stopId} not found in the Stops page save body`);
  params.set("data", JSON.stringify(data));
  return params.toString();
}

type SaveStop = Record<string, unknown>;

function editStops(body: string, edit: (stops: SaveStop[]) => SaveStop[]): string {
  const params = new URLSearchParams(body);
  const data = JSON.parse(params.get("data") ?? "{}") as Record<string, unknown>;
  const raw = data.coordinates;
  const stops = (typeof raw === "string" ? JSON.parse(raw) : raw) as SaveStop[];
  if (!Array.isArray(stops) || !stops.length) throw new Error("no stop list (coordinates) in the Edit Route save body");
  const edited = edit(stops);
  data.coordinates = typeof raw === "string" ? JSON.stringify(edited) : edited;
  params.set("data", JSON.stringify(data));
  return params.toString();
}

/** The stop ids an Edit Route save body links to the route, in order. */
export function savedStopIds(body: string): number[] {
  let ids: number[] = [];
  editStops(body, (stops) => {
    ids = stops.map((s) => Number(s.stop_id));
    return stops;
  });
  return ids;
}

/** An Edit Route save body without an on-demand stop (the way back from `withOnDemandStop`). */
export function withoutOnDemandStop(body: string, stopId: number): string {
  return editStops(body, (stops) => {
    const hit = stops.filter((s) => Number(s.stop_id) === stopId);
    if (hit.some((s) => String(s.type) !== "2")) throw new Error(`stop ${stopId} is a standard stop of the route, not an on-demand one`);
    return stops.filter((s) => Number(s.stop_id) !== stopId);
  });
}

function parseAnswer(text: string): SaveRouteAnswer {
  try {
    return JSON.parse(text.trim()) as SaveRouteAnswer;
  } catch {
    return { code: "unparsed", message: text.slice(0, 200) };
  }
}
