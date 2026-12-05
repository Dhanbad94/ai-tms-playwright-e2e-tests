import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Dispatch logs of the ASAP Dispatch page (Map view, In-Progress / Completed
 * tabs) and the Share Tracking Link card.
 *
 * App code (for when a selector breaks):
 *   application/views/dispatchLogs/dispatch-logs-asap-completed.php     (finished log card)
 *   application/views/dispatchLogs/dispatch-logs-asap.php               (in-progress log card)
 *   application/modules/web/views/dashboard/ondemand-dashboard-asap.php (sort menu, share card, phone modal)
 *   public/web/assets/js-v1/pbx-old.js        (sortRequestsLog, searchDispatch, .toggle-btn)
 *   public/web/assets/js-v1/footerorg.js      (copyToClipboard, .airport_route_qr)
 *
 * Facts the tests rely on (TMSLive staging-ecs, 2026-12-05):
 * - A log card is `#dispatch-logs-cards .dispatch_card`; finished ones also
 *   carry `.dispatch-completed`. `data-key` is the card's position from the
 *   server (0 = latest).
 * - The status line is `.dispatchTimeStatus`: "Done[ by Operator| by Driver]"
 *   (completed, no time), "Rejected|Canceled by Operator|Driver|System|Guest at
 *   h:mm AM" (Canceled when a driver was set or the guest cancelled), "No Show".
 *   The icon (img.statusIcon) is ic_completed / ic_canceled / ic_info_grey.
 * - Expanding (.toggle-btn) toggles .rotate on the button and slides the stops
 *   (.req-log-shuttle-info) open; the card's .active class only marks the
 *   selected card and stays on after collapsing.
 * - A reason (reject / cancel note) shows in `.reason-card`; it is hidden when
 *   there is none.
 * - Sort (Latest / Oldest / In Progress) is client-side (sortRequestsLog) and
 *   its icon only shows in the search row (after clicking Search):
 *   Latest = data-key ascending, Oldest = descending, In Progress = cards
 *   without .dispatch-completed first, then data-key ascending.
 * - The Share Tracking Link card has SMS Guest, SMS Driver (both SEND texts:
 *   tests never press Send) and Share Links (Tracking ID, rider link, QR).
 */

export type LogSort = "latest" | "oldest" | "progress";
const SORT_VALUE: Record<LogSort, string> = { latest: "0", oldest: "1", progress: "2" };

export class AsapDispatchLogPage {
  readonly page: Page;
  readonly list: Locator;
  readonly cards: Locator;
  readonly sortMenu: Locator;
  readonly sortButton: Locator;
  readonly sortLabel: Locator;
  readonly searchToggle: Locator;
  readonly phoneModal: Locator;
  readonly phoneModalName: Locator;
  readonly phoneModalLink: Locator;
  readonly phoneModalClose: Locator;

  readonly shareButton: Locator;
  readonly shareCard: Locator;
  readonly shareTab: (name: "SMS Guest" | "SMS Driver" | "Share Links") => Locator;
  readonly shareClose: Locator;
  readonly guestPhone: Locator;
  readonly guestSend: Locator;
  readonly driverSelect: Locator;
  readonly driverNote: Locator;
  readonly driverSend: Locator;
  readonly trackingId: Locator;
  readonly riderLink: Locator;
  readonly copyLink: Locator;
  readonly qrDownload: Locator;

  constructor(page: Page) {
    this.page = page;
    this.list = page.locator("#dispatch-logs-cards");
    this.cards = this.list.locator(".dispatch_card").filter({ visible: true });
    this.sortMenu = page.locator(".asap-sortby");
    this.sortButton = this.sortMenu.locator("button.dropdown-toggle-filter");
    this.sortLabel = page.locator("#search_concept");
    this.searchToggle = page.getByRole("button", { name: "Search", exact: true });
    this.phoneModal = page.locator("#view-phone-modal");
    this.phoneModalName = this.phoneModal.locator(".guest-name");
    this.phoneModalLink = this.phoneModal.locator("a.guest-phone");
    this.phoneModalClose = this.phoneModal.locator("[data-dismiss='modal']");

    this.shareButton = page.locator("button.share-btn");
    this.shareCard = page.locator(".od-share-link-card");
    this.shareTab = (name) => this.shareCard.locator("span.share-tab", { hasText: name });
    this.shareClose = this.shareCard.locator("#sms-guest .dismiss-share-card");
    this.guestPhone = page.locator("#msg_phone");
    this.guestSend = page.locator("#send_msg_od");
    this.driverSelect = page.locator("select#numb");
    this.driverNote = page.locator("#dmsg");
    this.driverSend = page.locator("#drivermsgsend");
    this.trackingId = this.shareCard.locator(".hotel_id");
    // The page has a second, empty #airport_route_link (legacy #airport_route block)
    this.riderLink = page.locator("#share-links #airport_route_link");
    this.copyLink = this.shareCard.locator("a.copy[data-id='airport_route_link']");
    this.qrDownload = this.shareCard.locator("a.airport_route_qr");
  }

  /** Parts of a log card. */
  card(card: Locator) {
    return {
      riderName: card.locator(".guest-name h4"),
      guestCount: card.locator(".total-guest"),
      ago: card.locator(".request-time > span").first(),
      requestedTooltip: card.locator(".tool-tip-text"),
      menuButton: card.locator(".toggle-dot"),
      expandToggle: card.locator(".toggle-btn"),
      status: card.locator(".dispatchTimeStatus"),
      statusIcon: card.locator("img.statusIcon"),
      driverName: card.locator(".driver-name"),
      reasonCard: card.locator(".reason-card"),
      reasonText: card.locator(".reason-text"),
      pickupName: card.locator(".pickup-card h5"),
      pickupAddress: card.locator(".pickup-card p"),
      dropoffName: card.locator(".dropoff-card h5"),
      dropoffAddress: card.locator(".dropoff-card p"),
      notes: card.locator(".notes-details .notes .text"),
      routeInfo: card.locator(".req-log-shuttle-info"),
    };
  }

  /** The log card of a rider, by exact name. */
  cardNamed(name: string): Locator {
    return this.cards.filter({ has: this.page.locator(".guest-name h4", { hasText: new RegExp(`^\\s*${escapeRegExp(name)}\\s*$`) }) });
  }

  /** Card facts in display order (from the DOM, read once). */
  async cardData(): Promise<{ id: string; key: number; done: boolean; name: string; status: string; guests: string }[]> {
    return this.cards.evaluateAll((els) =>
      els.map((el) => ({
        id: el.id,
        key: Number(el.getAttribute("data-key")),
        done: el.classList.contains("dispatch-completed"),
        name: (el.querySelector(".guest-name h4")?.textContent ?? "").trim(),
        status: (el.querySelector(".dispatchTimeStatus")?.textContent ?? "").replace(/\s+/g, " ").trim(),
        guests: (el.querySelector(".total-guest")?.textContent ?? "").replace(/\s+/g, " ").trim(),
      }))
    );
  }

  /** True when the card's details (stops, notes) are open: pbx-old.js toggles .rotate on .toggle-btn. */
  async isExpanded(card: Locator): Promise<boolean> {
    return this.card(card).expandToggle.evaluate((el) => el.classList.contains("rotate"));
  }

  async expand(card: Locator): Promise<void> {
    if (!(await this.isExpanded(card))) await this.card(card).expandToggle.click();
    await expect(this.card(card).expandToggle).toHaveClass(/\brotate\b/);
    await expect(this.card(card).routeInfo).toBeVisible();
  }

  async collapse(card: Locator): Promise<void> {
    if (await this.isExpanded(card)) await this.card(card).expandToggle.click();
    await expect(this.card(card).expandToggle).not.toHaveClass(/\brotate\b/);
    // slideToggle('slow') takes ~600ms
    await expect(this.card(card).routeInfo).toBeHidden();
  }

  /** Open a card's menu (Bootstrap popover); returns the visible popover. */
  async openMenu(card: Locator): Promise<Locator> {
    await this.card(card).menuButton.click();
    const popover = this.page.locator(".popover").filter({ visible: true });
    await expect(popover).toHaveCount(1);
    return popover;
  }

  /**
   * The sort icon sits in the search row, which is hidden until the Search icon
   * is clicked (ondemand-listview.css: .request-log-search is display:none
   * unless the bar has .od-search-open).
   */
  async openSortRow(): Promise<void> {
    if (!(await this.sortButton.isVisible())) await this.searchToggle.click();
  }

  async sortBy(sort: LogSort): Promise<void> {
    await this.openSortRow();
    await this.sortButton.click();
    await this.sortMenu.locator(`.dropdown-menu a[data-value="${SORT_VALUE[sort]}"]`).click();
    await expect(this.sortLabel).toHaveAttribute("data-sort", SORT_VALUE[sort]);
  }

  /** The active tab's <li> catches the click, so only click a tab that is not active. */
  async selectShareTab(name: "SMS Guest" | "SMS Driver" | "Share Links"): Promise<void> {
    const item = this.shareTab(name).locator("xpath=..");
    if (!(await item.evaluate((el) => el.classList.contains("active")))) await this.shareTab(name).click();
    await expect(item).toHaveClass(/\bactive\b/);
  }

  async openShareCard(): Promise<void> {
    if (!(await this.shareCard.isVisible())) await this.shareButton.click();
    await expect(this.shareCard).toBeVisible();
  }

  async closeShareCard(): Promise<void> {
    await this.selectShareTab("SMS Guest");
    await this.shareClose.click();
    await expect(this.shareCard).toBeHidden();
  }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
