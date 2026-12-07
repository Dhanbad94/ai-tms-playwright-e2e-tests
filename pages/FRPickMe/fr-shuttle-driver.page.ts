import { Page, Locator, Route } from "@playwright/test";
import { TIMEOUTS } from "../../constants";

/**
 * The shuttle card's ⋯ menu on /dashboard (TMSLive continuous-dashboard.php +
 * js-v1/continue-dashboard.js): "Unassign Driver" and "Change Driver".
 *
 * - The menu is a Bootstrap popover cloned from `#popover-content<shuttleId>`;
 *   the card is `#trackerids<shuttleId>`.
 * - Unassign asks first (`#unassign-driverfr`, "YES, Unassign") and posts
 *   `web/dashboard/unassignDriverShuttle`.
 * - Change Driver opens `#assign-driver` (rows `.total-driver`, Confirm
 *   `.assign-driver-btn`) and posts `web/dashboard/driverShuttleAssignmentFr`.
 * - A refusal comes back as {status: false, code, message} and shows in the
 *   error toaster (`.toaster.notification_error .tmsg`); success reloads the page.
 */

/** The server's answer to an unassign / change driver call. */
export type ShuttleDriverAnswer = { status: boolean; code?: string; message?: string; requests?: number[] };

export class FrShuttleDriverMenu {
  readonly page: Page;
  readonly unassignDialog: Locator;
  readonly changeDriverDialog: Locator;
  readonly toaster: Locator;
  readonly toastMessage: Locator;

  constructor(page: Page) {
    this.page = page;
    this.unassignDialog = page.locator("#unassign-driverfr");
    this.changeDriverDialog = page.locator("#assign-driver");
    this.toaster = page.locator(".toaster");
    this.toastMessage = this.toaster.locator(".tmsg");
  }

  card(shuttleId: number): Locator {
    return this.page.locator(`#trackerids${shuttleId}`);
  }

  /** The open ⋯ menu of a shuttle card. */
  menu(): Locator {
    return this.page.locator(".popover").filter({ has: this.page.locator("a.openDriverBox") });
  }

  async openMenu(shuttleId: number): Promise<Locator> {
    await this.card(shuttleId).locator("button.toggle-dot").click();
    const menu = this.menu();
    await menu.waitFor({ timeout: TIMEOUTS.ACTION });
    return menu;
  }

  /**
   * Run `submit` and return the server's answer to the POST matching `path`.
   * The call passes through unchanged; it is read in the route because a
   * success reloads the page before a response listener could read the body.
   */
  private async answerTo(path: RegExp, submit: () => Promise<void>): Promise<ShuttleDriverAnswer> {
    let resolve!: (answer: ShuttleDriverAnswer) => void;
    const answered = new Promise<ShuttleDriverAnswer>((r) => (resolve = r));
    const handler = async (route: Route) => {
      if (route.request().method() !== "POST") return route.continue();
      const response = await route.fetch({ timeout: TIMEOUTS.NAVIGATION });
      const body = await response.text();
      resolve(JSON.parse(body) as ShuttleDriverAnswer);
      await route.fulfill({ response, body });
    };
    await this.page.route(path, handler);
    try {
      await submit();
      return await Promise.race([
        answered,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`No answer to ${path}`)), TIMEOUTS.NAVIGATION)),
      ]);
    } finally {
      await this.page.unroute(path, handler);
    }
  }

  /** Menu → Unassign Driver → YES, Unassign. Returns the server's answer. */
  async unassignDriver(shuttleId: number): Promise<ShuttleDriverAnswer> {
    const menu = await this.openMenu(shuttleId);
    await menu.locator("a.unassign-driverfr").click();
    await this.unassignDialog.waitFor({ timeout: TIMEOUTS.ACTION });
    return this.answerTo(/\/web\/dashboard\/unassignDriverShuttle\b/, () =>
      this.unassignDialog.getByRole("button", { name: "YES, Unassign" }).click(),
    );
  }

  /** Menu → Change Driver → pick `driverName` → Confirm. Returns the server's answer. */
  async changeDriver(shuttleId: number, driverName: string): Promise<ShuttleDriverAnswer> {
    const menu = await this.openMenu(shuttleId);
    await menu.locator("a.openDriverBox").click();
    await this.changeDriverDialog.waitFor({ timeout: TIMEOUTS.ACTION });
    await this.changeDriverDialog.locator(".total-driver").filter({ hasText: driverName }).first().click({ timeout: TIMEOUTS.NAVIGATION });
    return this.answerTo(/\/web\/dashboard\/driverShuttleAssignmentFr\b/, () => this.changeDriverDialog.locator(".assign-driver-btn").click());
  }
}
