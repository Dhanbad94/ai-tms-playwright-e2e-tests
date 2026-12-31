import type { Locator, Page } from "@playwright/test";

/**
 * What automatic driver assignment shows on the ASAP Dispatch page.
 *
 * App code (for when a selector breaks):
 *   public/web/assets/js-v1/od-asap-ui.js            recommendationFor / recChips / the panel note (POST web/Ajax/asapRecommendation)
 *   public/web/assets/js-v1/auto-assign-waiting.js   badges, operator alert (POST web/Ajax/autoAssignWaiting + socket autoAssignWaiting)
 *   tms-driver: global/autoRecommend.js (the recommendation), global/autoAssignRetry.js (the waiting entries)
 *
 * Facts the tests rely on (read 2026-12-16):
 * - Assign Driver asks asapRecommendation for the request (cached 20 s per
 *   request). Answer: { recommendation: null } while auto-assign is off, else
 *   { status, best, autoAssign: { status, reason }, drivers: { <id>: entry } }.
 *   A ranked entry has rank, best, pickupAt, ridersDelayed and maybe
 *   unavailable; an excluded one has excluded + reason.
 * - Driver cards show the chips: "Best match" or "#<rank>", "Pickup in ~N min",
 *   "Delays N riders", and in red the unavailable / excluded text. Ranked
 *   drivers are listed first.
 * - #asapPanelContext gets one .asap-rec-note: the waiting message, else
 *   "Automatic assignment couldn't assign this request: <reason>", else
 *   "No driver fits this request right now.".
 * - Waiting entries (autoAssignWaiting on load, the socket event after): a
 *   .aaw-badge first in the Map card and last in the List row's Status cell:
 *   "Auto assign at <day time>" / "Auto assign pending" / "Needs a driver"
 *   (.aaw-attention) / "No driver on shift" (.aaw-warn) / "Assign by hand".
 *   An entry turning to attention by socket raises #aawAlerts .aaw-alert once.
 */
export class AsapAutoAssignPage {
  readonly page: Page;
  readonly panelNote: Locator;
  readonly alerts: Locator;

  constructor(page: Page) {
    this.page = page;
    this.panelNote = page.locator("#asapPanelContext .asap-rec-note");
    this.alerts = page.locator("#aawAlerts .aaw-alert");
  }

  /** The org's drivers as Assign Driver lists them (id from #dispatch_driver, name from ASAP_DRIVERS). */
  async orgDrivers(): Promise<{ id: number; name: string }[]> {
    return this.page.evaluate(() => {
      const info = (window as unknown as { ASAP_DRIVERS?: Record<number, { name?: string }> }).ASAP_DRIVERS ?? {};
      return Array.from(document.querySelectorAll<HTMLOptionElement>("#dispatch_driver option"))
        .map((o) => parseInt(o.value, 10))
        .filter((id) => id > 0)
        .map((id) => ({ id, name: (info[id]?.name ?? "").trim() }));
    });
  }

  /** The waiting badge of a Map request card. */
  cardBadge(card: Locator): Locator {
    return card.locator(":scope > .aaw-badge");
  }

  /** The waiting badge in a List row's Status cell. */
  rowBadge(requestId: number): Locator {
    return this.page.locator(`#odListView .ol-row[data-id="${requestId}"] .ol-c-status .aaw-badge`);
  }

  /** The panel's driver cards in order: id, name, and the texts of their chips. */
  async driverCards(): Promise<{ id: number; name: string; chips: string[]; red: string[] }[]> {
    return this.page.locator("#recommended-drivers-list .asap-driver-row").evaluateAll((rows) =>
      rows.map((r) => ({
        id: Number(r.getAttribute("data-id")),
        name: (r.querySelector(".recommended-driver-name")?.textContent ?? "").trim(),
        chips: Array.from(r.querySelectorAll(".chip-set")).map((c) => (c.textContent ?? "").trim()),
        red: Array.from(r.querySelectorAll(".chip-set.asap-rec-out")).map((c) => (c.textContent ?? "").trim()),
      }))
    );
  }

  /** "Wed 4:50 AM" for unix seconds, as the badges write it (org time zone). */
  async timeText(seconds: number): Promise<string> {
    return this.page.evaluate((s) => {
      const tz = (window as unknown as { orgTimezone?: string }).orgTimezone || undefined;
      return new Date(s * 1000).toLocaleString("en-US", { timeZone: tz, weekday: "short", hour: "numeric", minute: "2-digit" });
    }, seconds);
  }

  /**
   * Play a socket autoAssignWaiting event into the page's own listeners
   * (socket2, tms-driver's portal socket). Nothing goes over the network.
   */
  async socketWaiting(requestId: number, entry: Record<string, unknown> | null): Promise<void> {
    await this.page.evaluate(
      ({ id, e }) => {
        type Sock = { listeners?: (ev: string) => Array<(d: unknown) => void>; _callbacks?: Record<string, Array<(d: unknown) => void>> };
        const s = (window as unknown as { socket2?: Sock }).socket2;
        const fns = s?.listeners ? s.listeners("autoAssignWaiting") : s?._callbacks?.["$autoAssignWaiting"] ?? [];
        if (!fns.length) throw new Error("No autoAssignWaiting listener on socket2");
        fns.forEach((fn) => fn({ code: 200, response: { dispatch: id, waiting: e } }));
      },
      { id: requestId, e: entry }
    );
  }
}
