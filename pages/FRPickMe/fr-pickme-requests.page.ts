import { Page, Locator, expect } from "@playwright/test";
import { TIMEOUTS } from "../../constants";

/**
 * The bell's Pick Me Requests popup on /dashboard, where the operator assigns
 * or rejects a request (TMSLive public/web/assets/js-v1/pickup-notification.js).
 *
 * - A request is a card `.notification-item[data-source="fr"]` carrying the
 *   request uid (`data-uid`), its numeric id (`data-notification-id`) and its
 *   status (`data-status`: pending, accepted...).
 * - Assign opens an inline "Assign Driver" panel under the card, filled from
 *   the driver server's pickme-drivers (ranked). Each row is a radio. ASSIGN
 *   stays disabled until a driver is picked. For a driver who isn't ready
 *   (`data-assignable="0"`, e.g. "NO SHUTTLE") ASSIGN first asks in the page's
 *   own dialog (title by reason, e.g. "Assign without a shuttle?"; "Choose
 *   another" / "Assign anyway"). Since TMSLive 27fe4c630e (2026-12-08) there is
 *   no "Driver warning" toast on picking and no window.confirm().
 *   ASSIGN <FIRST NAME> posts pickme-action {action: 'assign'} to the driver
 *   server, then "Driver Assigned" toasts.
 * - The card's ⋯ menu holds "Dismiss Request" (reject). It asks the page's
 *   own confirm ("Reject this request?" Keep request / Reject request), then
 *   posts pickme-action {action: 'decline'}; "Request rejected" toasts.
 * - History lists ended requests (`.history-item`, keyed by the numeric id).
 *
 * The page offers few accessible names here, so the stable classes and data-*
 * the script itself keys on are used.
 */
export class FrPickmeRequestsPopup {
  readonly page: Page;
  readonly popup: Locator;
  readonly activeTab: Locator;
  readonly historyTab: Locator;
  readonly badge: Locator;
  readonly assignPanel: Locator;
  readonly assignConfirmButton: Locator;
  readonly assignCancelButton: Locator;
  readonly driverRows: Locator;
  readonly toast: Locator;
  readonly toastTitle: Locator;
  readonly toastMessage: Locator;
  readonly confirmDialog: Locator;
  readonly confirmTitle: Locator;
  readonly confirmText: Locator;
  /** The warning dialog's go-ahead ("Assign anyway") and its way back ("Choose another"). */
  readonly assignAnywayButton: Locator;
  readonly chooseAnotherButton: Locator;

  constructor(page: Page) {
    this.page = page;
    this.popup = page.locator("#notificationPopup");
    this.activeTab = this.popup.locator("#activeTab");
    this.historyTab = this.popup.locator("#historyTab");
    this.badge = page.locator("#badgeCount");
    this.assignPanel = this.popup.locator(".assign-driver-panel");
    this.assignConfirmButton = this.assignPanel.locator(".btn-confirm-assign");
    this.assignCancelButton = this.assignPanel.getByRole("button", { name: "CANCEL" });
    this.driverRows = this.assignPanel.locator("label.driver-row");
    this.toast = page.locator("#toastNotification");
    this.toastTitle = this.toast.locator(".toast-title");
    this.toastMessage = this.toast.locator(".toast-message");
    this.confirmDialog = page.getByRole("alertdialog");
    this.confirmTitle = this.confirmDialog.locator(".pm-confirm-title");
    this.confirmText = this.confirmDialog.locator(".pm-confirm-text");
    this.assignAnywayButton = this.confirmDialog.getByRole("button", { name: "Assign anyway" });
    this.chooseAnotherButton = this.confirmDialog.getByRole("button", { name: "Choose another" });
  }

  /** The Active card of a request, by uid. */
  card(uid: string): Locator {
    return this.popup.locator(`.notification-item[data-source="fr"][data-uid="${uid}"]`);
  }

  /** A History row, by the request's numeric id (History rows carry no uid). */
  historyRow(notificationId: string): Locator {
    return this.popup.locator(`.history-item[data-notification-id="${notificationId}"]`);
  }

  /** The Assign Driver row of a driver, by the name the list shows. */
  driverRow(name: string): Locator {
    return this.driverRows.filter({ has: this.page.locator(".driver-name", { hasText: name }) });
  }

  /**
   * Open the bell and wait for a request's card. The bell reloads
   * pickmeRequests (1-20 s on staging) and re-renders the list when it
   * answers, which would close a menu or panel opened before; so this waits
   * for that answer first.
   */
  async openAndFind(uid: string): Promise<Locator> {
    const reload = this.page.waitForResponse((r) => /\/web\/dashboard\/pickmeRequests\b/.test(r.url()), { timeout: TIMEOUTS.NAVIGATION });
    await this.page.locator("#notificationBtn").click({ timeout: TIMEOUTS.NAVIGATION });
    await expect(this.popup).toHaveClass(/\bshow\b/);
    await reload;
    const card = this.card(uid);
    await expect(card).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
    return card;
  }

  /** Assign on a pending card: the panel opens and its driver rows load. */
  async openAssign(uid: string): Promise<void> {
    await this.card(uid).locator(".assign-btn").click();
    // Assign re-reads pickmeRequests before it opens the panel (1-20 s on staging).
    await expect(this.assignPanel).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
    await expect(this.driverRows.first()).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
  }

  /**
   * Assign a pending request to an assignable driver from the bell and wait
   * for the driver server's answer. Returns its {code, message}.
   */
  async assignTo(uid: string, driverName: string): Promise<{ code?: number; message?: string }> {
    await this.openAssign(uid);
    const row = this.driverRow(driverName);
    await expect(row).toHaveAttribute("data-assignable", "1");
    await row.click();
    const action = this.page.waitForResponse(
      (r) => r.request().method() === "POST" && /\/driver\/api\/v1\/pickme-action\b/.test(r.url()),
      { timeout: TIMEOUTS.NAVIGATION },
    );
    await this.assignConfirmButton.click();
    return (await (await action).json()) as { code?: number; message?: string };
  }

  /** ⋯ menu > Dismiss Request: the reject confirmation opens. */
  async openReject(uid: string): Promise<void> {
    const card = this.card(uid);
    const dismiss = card.getByRole("button", { name: /Dismiss Request/ });
    // A socket event or a background reload can re-render the list and close
    // the menu right after it opened: open it again until the item shows.
    await expect(async () => {
      if (!(await dismiss.isVisible())) await card.locator(".notification-menu-btn").click();
      await expect(dismiss).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: TIMEOUTS.NAVIGATION });
    await dismiss.click();
    await expect(this.confirmDialog).toBeVisible();
  }

  /**
   * Start recording every toast the page shows ("title | message"). The page
   * has ONE toast element and a newer toast replaces the shown one at once
   * (e.g. the socket's "New Ride Request" right after "Pick Me request
   * created"), so read the record, not the element, when two can overlap.
   */
  async recordToasts(): Promise<() => Promise<string[]>> {
    await this.page.evaluate(() => {
      const w = window as unknown as { __pmToasts?: string[] };
      if (w.__pmToasts) return;
      w.__pmToasts = [];
      const el = document.getElementById("toastNotification");
      if (el) {
        new MutationObserver(() => {
          if (!el.classList.contains("show")) return;
          const entry = `${el.querySelector(".toast-title")?.textContent ?? ""} | ${el.querySelector(".toast-message")?.textContent ?? ""}`;
          if (w.__pmToasts!.at(-1) !== entry) w.__pmToasts!.push(entry);
        }).observe(el, { attributes: true, attributeFilter: ["class"], childList: true, subtree: true, characterData: true });
      }
      // The page's own toaster (message only, ~3 s): "toaster:success | <message>" / "toaster:error | <message>".
      const toaster = document.querySelector(".toaster");
      if (toaster) {
        new MutationObserver(() => {
          const message = toaster.querySelector(".tmsg")?.textContent ?? "";
          if (!toaster.classList.contains("active") || !message) return;
          const entry = `toaster:${toaster.classList.contains("notification_error") ? "error" : "success"} | ${message}`;
          if (w.__pmToasts!.at(-1) !== entry) w.__pmToasts!.push(entry);
        }).observe(toaster, { attributes: true, attributeFilter: ["class"], childList: true, subtree: true, characterData: true });
      }
    });
    return () => this.page.evaluate(() => [...((window as unknown as { __pmToasts?: string[] }).__pmToasts ?? [])]);
  }

  async expectToast(title: string, message: string | RegExp): Promise<void> {
    await expect(this.toastTitle).toHaveText(title, { timeout: TIMEOUTS.NAVIGATION });
    await expect(this.toastMessage).toHaveText(message);
  }

  /** The bell badge as a number (0 when hidden or empty). */
  async badgeCount(): Promise<number> {
    if (!(await this.badge.isVisible())) return 0;
    return Number((await this.badge.innerText()).trim()) || 0;
  }
}
