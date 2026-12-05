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
 */
export class FrPickmeMap {
  readonly page: Page;
  readonly banner: Locator;
  readonly bannerCount: Locator;
  readonly bannerText: Locator;
  readonly viewRequestsButton: Locator;
  readonly card: Locator;

  constructor(page: Page) {
    this.page = page;
    this.banner = page.locator(".pm-banner");
    this.bannerCount = this.banner.locator(".pm-banner-count");
    this.bannerText = this.banner.locator(".pm-banner-text");
    this.viewRequestsButton = this.banner.getByRole("button", { name: "View Requests" });
    this.card = page.locator(".pm-card");
  }

  /** The chip over a stop's pin, by stop name. */
  stopChip(stopName: string): Locator {
    return this.page.locator(".pm-chip-stop").filter({ hasText: stopName });
  }
}
