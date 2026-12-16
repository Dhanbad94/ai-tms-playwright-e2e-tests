import { Page, Locator, expect } from "@playwright/test";
import { TIMEOUTS } from "../../constants";

export type AsapTab = "new" | "progress" | "completed";

/** Accessible names of the map-side tab links (the badge number comes first when shown). */
const TAB_NAMES: Record<AsapTab, RegExp> = {
  new: /New Requests$/,
  progress: /In-Progress$/,
  completed: /Completed$/,
};

/**
 * Dispatch page (/dashboard) in On-Demand ASAP mode: the new ASAP UI.
 *
 * TMSLive source:
 *   application/modules/web/views/dashboard/ondemand-dashboard-asap.php  (layout, tabs, search, Create)
 *   application/modules/web/views/dashboard/new-requests-asap.php        (New Requests cards)
 *   application/modules/web/views/dashboard/driver-list-asap.php         (Assign Driver panel)
 *   application/modules/web/views/dashboard/ondemand-listview.php        (List view)
 *   public/web/assets/js-v1/od-asap-ui.js, ondemand-listview.js          (client behaviour)
 *
 * What is read-only and what isn't (checked against network traffic, 2026-12-04):
 * - Selecting a card, opening/cancelling the Assign Driver panel, search and
 *   the Map/List switch are client-side only (the view is kept in sessionStorage).
 * - Clicking a tab (map or list side) POSTs /update-mapfilter, which SAVES the
 *   chosen tab for the user. The page then opens on that tab next time, for
 *   every test sharing the manager account. So no test may assume the starting
 *   tab (use selectTab), and tab-switching tests must not be @prod.
 *
 * Never use networkidle here: Google Maps and socket.io keep the network busy.
 */
export class AsapDashboardPage {
  readonly page: Page;

  // Top bar
  readonly dispatchViewGroup: Locator;
  readonly mapViewButton: Locator;
  readonly listViewButton: Locator;
  readonly searchToggle: Locator;
  readonly searchInput: Locator;
  readonly closeSearchButton: Locator;
  readonly createButton: Locator;

  // Map-side tabs
  readonly newRequestsTab: Locator;
  readonly inProgressTab: Locator;
  readonly completedTab: Locator;
  readonly sortByDropdown: Locator;

  // New Requests
  readonly requestCards: Locator;
  readonly visibleRequestCards: Locator;
  readonly selectedRequestCard: Locator;
  readonly noNewRequestMessage: Locator;
  /** The open card menu (Bootstrap popover from a card's "⋯" button). */
  readonly cardMenu: Locator;

  // In-Progress / Completed (one dispatch log, filtered on the page)
  readonly visibleLogCards: Locator;
  readonly noFilteredRequestMessage: Locator;

  // Assign Driver panel
  readonly driverPanel: Locator;
  readonly driverPanelHeading: Locator;
  readonly driverPanelRequest: Locator;
  readonly driverPanelSearch: Locator;
  readonly driverPanelRows: Locator;
  readonly driverPanelEmpty: Locator;
  readonly driverPanelCancel: Locator;
  readonly driverPanelDispatch: Locator;

  // Panel parts added with the drivers overview and route (Phase 11)
  readonly panelToggle: Locator;
  readonly driverPanelTitle: Locator;
  readonly driverPanelNote: Locator;
  readonly driverPanelFooter: Locator;
  readonly routeRetry: Locator;

  // Stale request banner in the Assign Driver panel (od-asap-ui.js staleBanner, Phase 10)
  readonly staleBanner: Locator;
  readonly staleTitle: Locator;
  readonly staleText: Locator;
  readonly staleStillWaiting: Locator;
  readonly staleRiderGone: Locator;

  // Toast and Reject Request dialog (Phase 3)
  readonly toast: Locator;
  readonly rejectDialog: Locator;
  readonly rejectReason: Locator;
  readonly rejectError: Locator;
  readonly rejectYes: Locator;
  readonly rejectNo: Locator;

  // List view
  readonly listView: Locator;
  readonly listViewGroup: Locator;
  readonly listMapButton: Locator;
  readonly listTable: Locator;
  readonly listColumnHeaders: Locator;
  readonly listSearch: Locator;
  readonly listRows: Locator;
  readonly listEmptyMessage: Locator;

  constructor(page: Page) {
    this.page = page;

    this.dispatchViewGroup = page.getByRole("group", { name: "Dispatch view" });
    this.mapViewButton = this.dispatchViewGroup.getByRole("button", { name: "Map" });
    this.listViewButton = this.dispatchViewGroup.getByRole("button", { name: "List" });
    this.searchToggle = page.getByRole("button", { name: "Search", exact: true });
    this.searchInput = page.getByPlaceholder("Search by Rider or Driver");
    this.closeSearchButton = page.getByRole("button", { name: "Close search" });
    this.createButton = page.getByRole("button", { name: "Create", exact: true });

    const tabBar = page.locator(".card-btn");
    this.newRequestsTab = tabBar.getByRole("link", { name: TAB_NAMES.new });
    this.inProgressTab = tabBar.getByRole("link", { name: TAB_NAMES.progress });
    this.completedTab = tabBar.getByRole("link", { name: TAB_NAMES.completed });
    // Sits inside the collapsed search bar, so it is never visible in Map view;
    // the app shows it for the dispatch-log tabs by removing its "hide" class.
    this.sortByDropdown = page.locator(".asap-sortby");

    this.requestCards = page.locator("#selfCardSection .asap-request-card");
    this.visibleRequestCards = this.requestCards.filter({ visible: true });
    this.selectedRequestCard = page.locator("#selfCardSection .asap-request-card.active");
    this.noNewRequestMessage = page.locator("#selfCardSection .no-request-found");
    this.cardMenu = page.locator(".popover").filter({ visible: true });

    this.visibleLogCards = page.locator("#dispatch-logs-cards .dispatch_card").filter({ visible: true });
    this.noFilteredRequestMessage = page.locator(".asap-no-filter-found");

    this.driverPanel = page.locator("#rightPanel");
    this.driverPanelHeading = this.driverPanel.getByRole("heading", { name: "Assign Driver", level: 2 });
    this.driverPanelRequest = this.driverPanel.locator("#asapPanelContext");
    this.driverPanelSearch = this.driverPanel.getByPlaceholder("Search driver or shuttle");
    this.driverPanelRows = this.driverPanel.getByRole("radio");
    this.driverPanelEmpty = this.driverPanel.getByText("No driver found", { exact: true });
    this.driverPanelCancel = this.driverPanel.getByRole("button", { name: "Cancel" });
    this.driverPanelDispatch = this.driverPanel.getByRole("button", { name: /^Dispatch/ });

    // The tab on the right edge of the map that opens / closes the panel
    this.panelToggle = page.locator("#togglePanel");
    // "Assign Driver", "Change Driver", "Driver's route", or "Drivers" (overview, no request open)
    this.driverPanelTitle = this.driverPanel.locator(".top-bar h2");
    this.driverPanelNote = page.locator("#asapPanelNote");
    this.driverPanelFooter = page.locator(".asap-panel-footer");
    this.routeRetry = this.driverPanelNote.getByRole("button", { name: "Retry" });

    this.staleBanner = this.driverPanel.locator(".asap-stale");
    this.staleTitle = this.staleBanner.locator("h4");
    this.staleText = this.staleBanner.locator("p");
    this.staleStillWaiting = this.staleBanner.getByRole("button", { name: "Still waiting · choose driver" });
    this.staleRiderGone = this.staleBanner.getByRole("button", { name: "Rider has gone · reject" });

    this.toast = page.locator(".toaster .tmsg");
    this.rejectDialog = page.locator("#reject-dispatch-modal");
    this.rejectReason = this.rejectDialog.locator("#reject_action_note");
    this.rejectError = this.rejectDialog.locator(".errormessage");
    this.rejectYes = this.rejectDialog.locator(".confirmActionReject");
    this.rejectNo = this.rejectDialog.getByRole("button", { name: "No" });

    this.listView = page.locator("#odListView");
    this.listViewGroup = page.getByRole("group", { name: "View", exact: true });
    this.listMapButton = this.listViewGroup.getByRole("button", { name: "Map" });
    this.listTable = this.listView.getByRole("table");
    // The <th>s are exposed as plain cells, not columnheaders, so target them directly.
    this.listColumnHeaders = this.listTable.locator("thead th");
    this.listSearch = this.listView.getByRole("textbox", { name: "Search" });
    this.listRows = this.listView.locator("tbody tr").filter({ visible: true });
    this.listEmptyMessage = this.listView.locator(".ol-empty").filter({ visible: true });
  }

  // ------------------------------------------------------------------ load

  /**
   * Open the Dispatch page. Staging is slow here (about 15s to first byte and
   * 28s to DOMContentLoaded, 2026-12-04), so each wait gets its own
   * NAVIGATION budget. DOMContentLoaded matters: the tab bar renders before
   * it, but the jQuery handlers (tabs, Map/List, search) bind only at
   * document ready, and a click before that does nothing.
   */
  async goto(baseUrl: string): Promise<void> {
    await this.page.goto(`${baseUrl}/dashboard`, { waitUntil: "commit", timeout: TIMEOUTS.NAVIGATION });
    await this.page.waitForLoadState("domcontentloaded", { timeout: TIMEOUTS.NAVIGATION });
  }

  /**
   * True when the server rendered the new ASAP UI (ondemand-dashboard-asap.php,
   * behind OD_ASAP_NEW_UI). Call after goto(): the markup is server-rendered,
   * so it is in the DOM by DOMContentLoaded. Preprod didn't have this UI yet
   * on 2026-12-04.
   */
  async hasAsapUi(): Promise<boolean> {
    return (await this.dispatchViewGroup.count()) > 0;
  }

  async expectLoaded(): Promise<void> {
    await expect(this.newRequestsTab).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
  }

  // ------------------------------------------------------------------ tabs

  tabLink(tab: AsapTab): Locator {
    return { new: this.newRequestsTab, progress: this.inProgressTab, completed: this.completedTab }[tab];
  }

  /**
   * The <li> that carries the tab's "active" class. The `has` locator is
   * resolved inside each <li>, so it must not be rooted at the tab bar.
   */
  tabItem(tab: AsapTab): Locator {
    return this.page
      .locator(".card-btn li")
      .filter({ has: this.page.getByRole("link", { name: TAB_NAMES[tab] }) });
  }

  /**
   * Make `tab` the active map-side tab. Clicks only when it isn't active yet,
   * because a click saves the tab for the user (see the class comment).
   */
  async selectTab(tab: AsapTab): Promise<void> {
    const item = this.tabItem(tab);
    if (!(await item.evaluate((el) => el.classList.contains("active")))) {
      await this.tabLink(tab).click();
    }
    await expect(item).toHaveClass(/\bactive\b/);
  }

  /** Number on a tab's badge; 0 when the badge is hidden (the app hides it at zero). */
  async tabCount(tab: AsapTab): Promise<number> {
    const badge = this.tabLink(tab).locator(".badge");
    if (!(await badge.isVisible())) return 0;
    return Number((await badge.innerText()).trim()) || 0;
  }

  // ------------------------------------------------------------------ cards

  /** Parts of a New Requests card. */
  card(card: Locator) {
    return {
      riderName: card.getByRole("heading", { level: 4 }),
      // "2 Guests" followed by a rider-type tag (Guest / Associate / Crew)
      guestCount: card.locator(".total-guest"),
      requestedAgo: card.locator(".selfServeAgo"),
      menuButton: card.locator(".toggle-dot"),
      expandToggle: card.locator(".toggle-btn"),
      asapTag: card.getByText("ASAP", { exact: true }),
      stops: card.getByRole("heading", { level: 5 }),
      addNotes: card.getByText("+ Add Notes"),
      appendNotes: card.locator(".append-notes"),
      notes: card.locator(".notes-details .notes"),
      notesInput: card.locator("textarea.notesdata_textarea"),
      notesSave: card.locator(".notes_submit_btn"),
      notesCancel: card.locator(".notes_cancel_btn"),
      notesError: card.locator(".noteErrMsg"),
      adaIcon: card.locator(".spec-assistance"),
      extras: card.locator(".additional-items li"),
      // Stop names are <h5>s inside the card body; heading-role queries skip them while the card is closed.
      pickupName: card.locator(".pickup-card h5"),
      pickupAddress: card.locator(".pickup-card p"),
      dropoffName: card.locator(".dropoff-card h5"),
      dropoff: card.locator(".dropoff-card"),
      driverSelect: card.getByRole("combobox", { name: "Select Driver" }),
      assignDriverButton: card.getByRole("button", { name: "Assign Driver" }),
      dispatchButton: card.getByRole("button", { name: "Dispatch", exact: true }),
    };
  }

  /** The New Requests card of a rider, by exact name (tests create unique names). */
  requestCardNamed(name: string): Locator {
    // Inner locator rooted at page: filter({ has }) with a container-rooted locator matches nothing.
    return this.requestCards.filter({ has: this.page.getByRole("heading", { level: 4, name, exact: true }) });
  }

  /** New Requests cards whose rider name matches (e.g. /^QA-ASAP-/ for cleanup). */
  requestCardsNamed(pattern: RegExp): Locator {
    return this.requestCards.filter({ has: this.page.getByRole("heading", { level: 4, name: pattern }) });
  }

  /** Open a card (shows addresses, notes, driver controls). */
  async expandCard(card: Locator): Promise<void> {
    if (!(await card.evaluate((el) => el.classList.contains("active")))) {
      await this.card(card).expandToggle.click();
    }
    await expect(card).toHaveClass(/\bactive\b/);
  }

  /** Open the card menu and choose Reject Request (the dialog opens, nothing is sent yet). */
  async openRejectDialog(card: Locator): Promise<void> {
    // A dialog left open (e.g. by a test that just checked its validation) blocks the card menu
    if (await this.rejectDialog.isVisible()) {
      await this.rejectNo.click();
      await expect(this.rejectDialog).toBeHidden();
    }
    await this.card(card).menuButton.click();
    await this.cardMenu.getByText("Reject Request", { exact: true }).click();
    await expect(this.rejectDialog).toBeVisible();
  }

  /**
   * Reject a request with a reason and wait until its card leaves New Requests.
   * Sends POST web/iframe/cancelRequest. The guest is texted the reason only
   * when the request has a phone; tests create requests without one.
   */
  async rejectRequest(card: Locator, reason: string): Promise<void> {
    await this.openRejectDialog(card);
    await this.rejectReason.fill(reason);
    // Staging has taken over 45s to answer under load (2026-12-05)
    // and once never answered at all,
    // so a missing response is tolerated; the card leaving is the real outcome.
    const body = this.page
      .waitForResponse((r) => r.url().includes("/web/iframe/cancelRequest"), { timeout: 2 * TIMEOUTS.NAVIGATION })
      .then((r) => r.json())
      .catch(() => null);
    await this.rejectYes.click();
    const json = await body;
    if (json !== null) expect(json, "cancelRequest response").toMatchObject({ status: true });
    // The card goes when the socket update comes back, often several seconds later.
    await expect(card).toHaveCount(0, { timeout: TIMEOUTS.NAVIGATION });
  }

  /** Badge element of a map-side tab (hidden by the app when the count is 0). */
  tabBadge(tab: AsapTab): Locator {
    return this.tabLink(tab).locator(".badge");
  }

  /** textContent, not innerText: the card's CSS capitalises words ("xxx" would read "Xxx"). */
  async riderNameOf(card: Locator): Promise<string> {
    return ((await this.card(card).riderName.textContent()) ?? "").replace(/\s+/g, " ").trim();
  }

  /**
   * The first visible request card whose stored rider name is the same as the
   * name on screen (no repeated spaces). The search matches the raw stored text,
   * so a name like "A  B" cannot be found by the "A B" a user sees; tests that
   * search by the shown name need a card like this. Null when there is none.
   */
  async searchableRequestCard(): Promise<Locator | null> {
    const raw = await this.visibleRequestCards.evaluateAll((cards) =>
      cards.map((c) => c.querySelector(".request-name h4")?.textContent ?? ""));
    const i = raw.findIndex((t) => t.trim() !== "" && !/\s{2,}/.test(t.trim()));
    return i < 0 ? null : this.visibleRequestCards.nth(i);
  }

  /** The first visible request card whose stored rider name has a repeated space, or null. */
  async doubleSpacedRequestCard(): Promise<Locator | null> {
    const raw = await this.visibleRequestCards.evaluateAll((cards) =>
      cards.map((c) => c.querySelector(".request-name h4")?.textContent ?? ""));
    const i = raw.findIndex((t) => / {2,}/.test(t.trim()));
    return i < 0 ? null : this.visibleRequestCards.nth(i);
  }

  // ------------------------------------------------------------------ search

  async search(text: string): Promise<void> {
    if (!(await this.searchInput.isVisible())) await this.searchToggle.click();
    await this.searchInput.fill("");
    // The app filters on keyup, so type rather than fill.
    await this.searchInput.pressSequentially(text);
  }

  async clearSearch(): Promise<void> {
    await this.searchInput.press("ControlOrMeta+a");
    await this.searchInput.press("Backspace");
  }

  // ------------------------------------------------------------------ driver panel

  /** The panel slides in when open; when closed it carries the "slide" class (off-screen). */
  async expectDriverPanelOpen(open: boolean): Promise<void> {
    if (open) await expect(this.driverPanel).not.toHaveClass(/\bslide\b/);
    else await expect(this.driverPanel).toHaveClass(/\bslide\b/);
  }

  /** Type into the panel's driver search (filters on keyup). */
  async searchDrivers(text: string): Promise<void> {
    await this.driverPanelSearch.fill("");
    await this.driverPanelSearch.pressSequentially(text);
  }

  async clearDriverSearch(): Promise<void> {
    await this.driverPanelSearch.press("ControlOrMeta+a");
    await this.driverPanelSearch.press("Backspace");
  }

  /** Select a New Requests card (click its name) and open Assign Driver for it. */
  async openAssignPanel(card: Locator): Promise<void> {
    await this.card(card).riderName.click();
    await expect(card).toHaveClass(/\bactive\b/);
    await this.card(card).assignDriverButton.click();
    await this.expectDriverPanelOpen(true);
  }

  driverPanelRow(driverName: string): Locator {
    return this.driverPanelRows.filter({ has: this.page.getByRole("heading", { name: driverName, exact: true }) });
  }

  /** The route block the panel puts inside a driver's card (ETA, seats, current route). */
  driverRoute(row: Locator): Locator {
    return row.locator(".asap-itin");
  }

  /** Names of the panel's drivers that have a shuttle, and of those that have none ("--"). */
  async driversByShuttle(): Promise<{ withShuttle: string[]; without: string[] }> {
    const rows = await this.driverPanelRows.evaluateAll((els) =>
      els.map((r) => ({
        name: (r.querySelector(".recommended-driver-name")?.textContent ?? "").trim(),
        shuttle: (r.querySelector(".driver-shuttle-relation")?.textContent ?? "").trim(),
      })));
    return {
      withShuttle: rows.filter((r) => r.shuttle && r.shuttle !== "--").map((r) => r.name),
      without: rows.filter((r) => !r.shuttle || r.shuttle === "--").map((r) => r.name),
    };
  }

  /** Pick / un-pick a driver in the panel by clicking their name (a click inside their route block does nothing). */
  async clickDriver(driverName: string): Promise<void> {
    await this.driverPanelRow(driverName).getByRole("heading", { name: driverName, exact: true }).click();
  }

  /** Open or close the panel with the tab on the map's right edge. */
  async setPanelOpen(open: boolean): Promise<void> {
    if ((await this.driverPanel.evaluate((p) => !p.classList.contains("slide"))) !== open) await this.panelToggle.click();
    await this.expectDriverPanelOpen(open);
  }

  // ------------------------------------------------------------------ lateness (od-late.js, Phase 10)

  /** The lateness badge of a Map card: its own row under the card header. */
  lateBadge(card: Locator): Locator {
    return card.locator(".od-late-row > .od-late-badge");
  }

  /** A New Requests card by its request id (the card is #selfServeCard<id>). */
  requestCardById(id: number): Locator {
    return this.page.locator(`#selfCardSection #selfServeCard${id}`);
  }

  async requestIdOf(card: Locator): Promise<number> {
    return Number(((await card.getAttribute("id")) ?? "").replace("selfServeCard", ""));
  }

  /** Request time of a card (unix seconds, data-requested). */
  async requestedAtOf(card: Locator): Promise<number> {
    return Number(await card.getAttribute("data-requested")) || 0;
  }

  /** Ids of the visible New Requests cards older than `minMinutes`. */
  async idsOfCardsOlderThan(minMinutes: number): Promise<number[]> {
    return this.visibleRequestCards.evaluateAll((cards, min) => {
      const now = Date.now() / 1000;
      return cards
        .filter((c) => {
          const at = Number(c.getAttribute("data-requested")) || 0;
          return at > 0 && (now - at) / 60 >= min;
        })
        .map((c) => Number(c.id.replace("selfServeCard", "")));
    }, minMinutes);
  }

  /**
   * Whether the stale banner's paragraph is `text` plus, when the request has a
   * rider phone, "Phone: <that phone>". Compared in the page and answered as a
   * boolean, so no phone number reaches a log or a report.
   */
  async staleTextMatches(card: Locator, text: string): Promise<{ matches: boolean; hasPhone: boolean }> {
    const phone = await card.evaluate((c) =>
      c.querySelector(`#phoneBox${c.id.replace("selfServeCard", "")} a`)?.getAttribute("data-phone") ?? "");
    return this.staleText.evaluate((p, [t, ph]) => {
      const got = (p as HTMLElement).innerText.replace(/\s+/g, " ").trim();
      return { matches: got === (ph ? `${t} Phone: ${ph}` : t), hasPhone: ph !== "" };
    }, [text, phone] as const);
  }

  /**
   * Make a card look `minutes` old in this page only (its data-requested), then
   * let the page redraw the lateness badges. The app redraws them on any change
   * to the card list (a MutationObserver on classes) and every 30s; a class is
   * toggled so the redraw happens now. Nothing is sent to the server.
   */
  async ageCardInPage(card: Locator, minutes: number): Promise<void> {
    await card.evaluate((c, m) => {
      // 1s past the mark so the rule's ">=" boundary is crossed; the label rounds to whole minutes
      c.setAttribute("data-requested", String(Math.floor(Date.now() / 1000) - m * 60 - 1));
      c.classList.add("qa-aged");
      c.classList.remove("qa-aged");
    }, minutes);
  }

  // ------------------------------------------------------------------ list view

  listTab(tab: AsapTab): Locator {
    const name = { new: /New Requests$/, progress: /In-progress$/, completed: /Completed$/ }[tab];
    return this.listView.getByRole("tab", { name });
  }

  /** Type into the List view search (filters on input). */
  async searchList(text: string): Promise<void> {
    await this.listSearch.fill("");
    await this.listSearch.pressSequentially(text);
  }

  async switchToListView(): Promise<void> {
    await this.listViewButton.click();
    await expect(this.listView).toBeVisible();
  }

  async switchToMapView(): Promise<void> {
    await this.listMapButton.click();
    await expect(this.listView).toBeHidden();
    await expect(this.dispatchViewGroup).toBeVisible();
  }
}
