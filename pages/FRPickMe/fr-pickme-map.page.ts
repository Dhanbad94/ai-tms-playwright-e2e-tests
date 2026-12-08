import { Page, Locator } from "@playwright/test";

/**
 * Pick Me on the dashboard map (TMSLive public/web/assets/js-v1/pickme-map.js):
 *
 * - Banner `.pm-banner`: "You've a New Pick Me Request" / "You've New Pick Me
 *   Requests" with the pending count; "View Requests" opens the bell's list
 *   and hides the banner until a newer request arrives.
 * - Stop chip `.pm-chip-stop` (an overlay above the stop's pin): stop name
 *   and "N needs a driver" / "N assigned". Clicking it opens the map card.
 * - Map card `.pm-card`: the stop or request card with the riders, the top
 *   drivers, REJECT and ASSIGN.
 * - Stop pins: one google.maps.Marker per physical stop with open requests
 *   (renderPins). Its icon is an SVG bubble: the count of open requests
 *   ("9+" above nine), orange (#FF7750) when all wait for a driver, purple
 *   when all are assigned, split half and half when both. Its title is
 *   "<stop> · N request(s) need(s) a driver · M assigned · R riders". The
 *   markers live inside the map script, so `recordMarkers()` wraps the
 *   Marker constructor before the page loads and `pins()` reads them back.
 *   The wrapper keeps subclasses working (the dashboard's SlidingMarker calls
 *   the constructor on its own instance).
 */

/** A Pick Me stop pin as drawn on the map. */
export interface PickmeStopPin {
  title: string;
  /** The number in the bubble ("9+" above nine). */
  count: string;
  /** Bubble fill: one colour, or both for a stop with waiting and assigned requests. */
  fills: string[];
  opacity: number;
  lat: number;
  lng: number;
}

export const PICKME_PIN_ORANGE = "#FF7750";

export class FrPickmeMap {
  readonly page: Page;
  readonly banner: Locator;
  readonly bannerCount: Locator;
  readonly bannerText: Locator;
  readonly viewRequestsButton: Locator;
  readonly card: Locator;
  /** The open map card (there is one card element; it is hidden when closed). */
  readonly openCard: Locator;
  /** Rows of the open stop card, one per request, waiting oldest first then assigned. */
  readonly stopListRows: Locator;
  /** "Request k of K at this stop" in a request card opened from a stop with several. */
  readonly pagerText: Locator;
  readonly pagerPrev: Locator;
  readonly pagerNext: Locator;

  constructor(page: Page) {
    this.page = page;
    this.banner = page.locator(".pm-banner");
    this.bannerCount = this.banner.locator(".pm-banner-count");
    this.bannerText = this.banner.locator(".pm-banner-text");
    this.viewRequestsButton = this.banner.getByRole("button", { name: "View Requests" });
    this.card = page.locator(".pm-card");
    this.openCard = page.locator(".pm-card:visible");
    this.stopListRows = this.openCard.locator("button.pm-sl-row");
    this.pagerText = this.openCard.locator(".pm-group-mid > span");
    this.pagerPrev = this.openCard.locator(".pm-prev");
    this.pagerNext = this.openCard.locator(".pm-next");
  }

  /** The chip over a stop's pin, by stop name. */
  stopChip(stopName: string): Locator {
    return this.page.locator(".pm-chip-stop").filter({ hasText: stopName });
  }

  /** The open stop card's row of a request, by rider name. */
  stopListRow(riderName: string): Locator {
    return this.stopListRows.filter({ has: this.page.locator(".pm-sl-title", { hasText: riderName }) });
  }

  /** Call before the dashboard loads: keeps every google.maps.Marker the page creates in window.__pmMarkers. */
  async recordMarkers(): Promise<void> {
    await this.page.addInitScript(() => {
      type MarkerClass = { __pm?: boolean; prototype: unknown } & (new (o: unknown) => unknown);
      const w = window as unknown as { __pmMarkers: unknown[]; google?: { maps?: { Marker?: MarkerClass } } };
      w.__pmMarkers = [];
      const timer = setInterval(() => {
        const maps = w.google?.maps;
        if (!maps?.Marker || maps.Marker.__pm) return;
        const Original = maps.Marker;
        // Subclasses call the constructor on their own instance: the dashboard's SlidingMarker (shuttle markers)
        // does google.maps.Marker.apply(this, arguments). Initialise that instance then, or the shuttle markers
        // are left empty (no position) on every page that records.
        const Recording = function (this: unknown, ...args: unknown[]) {
          if (!new.target) {
            (Original as unknown as (...a: unknown[]) => void).apply(this, args);
            w.__pmMarkers.push(this);
            return;
          }
          const marker = new Original(args[0]);
          w.__pmMarkers.push(marker);
          return marker;
        } as unknown as MarkerClass;
        Recording.prototype = Original.prototype;
        Recording.__pm = true;
        maps.Marker = Recording;
        clearInterval(timer);
      }, 20);
    });
  }

  /** The Pick Me stop pins on the map now (needs `recordMarkers()` before the page loaded). */
  async pins(): Promise<PickmeStopPin[]> {
    return this.page.evaluate(() => {
      type Marker = {
        getMap(): unknown;
        getTitle(): string | undefined;
        getIcon(): string | { url?: string } | undefined;
        getOpacity(): number | undefined;
        getPosition(): { lat(): number; lng(): number } | undefined;
      };
      const pins: { title: string; count: string; fills: string[]; opacity: number; lat: number; lng: number }[] = [];
      for (const marker of (window as unknown as { __pmMarkers?: Marker[] }).__pmMarkers ?? []) {
        if (!marker.getMap()) continue;
        const icon = marker.getIcon();
        const url = (typeof icon === "string" ? icon : icon?.url) ?? "";
        if (!url.startsWith("data:image/svg+xml")) continue;
        const svg = decodeURIComponent(url.slice(url.indexOf(",") + 1));
        // The stop bubble is the 44x36 SVG with a count; rings and shuttle icons have other shapes.
        if (!svg.includes('width="44" height="36"')) continue;
        const fills = [...svg.matchAll(/fill="(#[0-9A-Fa-f]{6})"/g)].map((m) => m[1].toUpperCase()).filter((c) => c !== "#FFFFFF" && c !== "#FFF");
        const position = marker.getPosition();
        pins.push({
          title: marker.getTitle() ?? "",
          count: (svg.match(/<text[^>]*>([^<]*)<\/text>/) ?? [])[1] ?? "",
          fills: [...new Set(fills)],
          opacity: marker.getOpacity() ?? 1,
          lat: position?.lat() ?? NaN,
          lng: position?.lng() ?? NaN,
        });
      }
      return pins;
    });
  }

  /**
   * The selection rings on the map now (pickme-map.js showPreview: a 44x44
   * SVG circle drawn on the chosen driver's shuttle). Needs `recordMarkers()`.
   */
  async rings(): Promise<{ lat: number; lng: number; colour: string; dashed: boolean }[]> {
    return this.page.evaluate(() => {
      type Marker = { getMap(): unknown; getIcon(): string | { url?: string } | undefined; getPosition(): { lat(): number; lng(): number } | undefined };
      const rings: { lat: number; lng: number; colour: string; dashed: boolean }[] = [];
      for (const marker of (window as unknown as { __pmMarkers?: Marker[] }).__pmMarkers ?? []) {
        if (!marker.getMap()) continue;
        const icon = marker.getIcon();
        const url = (typeof icon === "string" ? icon : icon?.url) ?? "";
        if (!url.startsWith("data:image/svg+xml")) continue;
        const svg = decodeURIComponent(url.slice(url.indexOf(",") + 1));
        if (!svg.includes('width="44" height="44"') || !svg.includes('r="18"')) continue;
        const position = marker.getPosition();
        rings.push({
          lat: position?.lat() ?? NaN,
          lng: position?.lng() ?? NaN,
          colour: ((svg.match(/stroke="(#[0-9A-Fa-f]{6})"/) ?? [])[1] ?? "").toUpperCase(),
          dashed: svg.includes("stroke-dasharray"),
        });
      }
      return rings;
    });
  }

  /** Where the dashboard draws a shuttle (its markerArray marker), by the shuttle name in the left list; null if not on the map. */
  async shuttlePosition(shuttleName: string): Promise<{ lat: number; lng: number } | null> {
    return this.page.evaluate((name) => {
      type Marker = { getPosition(): { lat(): number; lng(): number } | undefined; getMap?(): unknown };
      const card = Array.from(document.querySelectorAll('[id^="trackerids"]')).find((el) => (el.querySelector(".shuttlefocus")?.textContent ?? "").trim() === name);
      if (!card) return null;
      const sid = card.id.replace("trackerids", "");
      const marker = (window as unknown as { markerArray?: Record<string, Marker> }).markerArray?.[sid];
      const position = marker?.getPosition();
      return position ? { lat: position.lat(), lng: position.lng() } : null;
    }, shuttleName);
  }

  /** The dashboard map's centre now (the page's global `map`), or null before the map is up. */
  async mapCenter(): Promise<{ lat: number; lng: number } | null> {
    return this.page.evaluate(() => {
      const m = (window as unknown as { map?: { getCenter?(): { lat(): number; lng(): number } | undefined } }).map;
      const c = m?.getCenter?.();
      return c ? { lat: c.lat(), lng: c.lng() } : null;
    });
  }

  /** The pin of a stop, by stop name (its title starts with it), or undefined. */
  async pin(stopName: string): Promise<PickmeStopPin | undefined> {
    return (await this.pins()).find((p) => p.title.startsWith(`${stopName} · `));
  }

  /** Click a stop's pin, the way a mouse click on the map would (the marker's own click listener). */
  async clickPin(stopName: string): Promise<void> {
    const clicked = await this.page.evaluate((name) => {
      type Marker = { getMap(): unknown; getTitle(): string | undefined };
      const w = window as unknown as { __pmMarkers?: Marker[]; google: { maps: { event: { trigger(target: unknown, name: string): void } } } };
      const marker = (w.__pmMarkers ?? []).find((m) => m.getMap() && (m.getTitle() ?? "").startsWith(`${name} · `));
      if (!marker) return false;
      w.google.maps.event.trigger(marker, "click");
      return true;
    }, stopName);
    if (!clicked) throw new Error(`No Pick Me pin on the map for "${stopName}"`);
  }
}
