import { Page, Locator, FrameLocator, expect } from "@playwright/test";
import { TIMEOUTS } from "../constants";

/**
 * Reports (top-nav "Reports" -> /insights).
 *
 * Replaced the Analytics menu in Dec 2026, for Managers AND Operators. The
 * page is a shell around an iframe (#insightsFrame) served by the analytics
 * app (analytics-<env>.trackmyshuttle.com/<org_key>/<tab>), which has its own
 * tab bar: Operations, Dispatches, Feedback, Alerts, Engagement, Raw data. The
 * active tab carries aria-current="page" and each tab has its own path.
 *
 * The iframe URL carries a short-lived JWT in its #fragment
 * (#token=<jwt>). Never log the iframe src: read it through getEmbedInfo(),
 * which returns the decoded claims and never the token itself.
 */

export interface ReportsTab {
  /** Button text in the analytics tab bar */
  name: string;
  /** Last path segment of the iframe URL for this tab */
  path: string;
  /** The tab's <h1> */
  heading: string | RegExp;
  /** Section headings (<h2>/<h3>) the tab always shows, even with no data */
  sections: string[];
}

/** The analytics tab bar (observed on preprod, 2026-12-02). */
export const REPORTS_TABS: ReportsTab[] = [
  { name: "Operations", path: "ops", heading: "Operations", sections: ["Mileage per day", "Running vs idle time"] },
  { name: "Dispatches", path: "rides", heading: "Dispatches", sections: ["Dispatches per day", "Dispatches by shuttle", "Dispatches by driver", "ETA accuracy"] },
  { name: "Feedback", path: "feedback", heading: "Feedback", sections: ["Feedback per day", "Rider ratings"] },
  { name: "Alerts", path: "safety", heading: "Alerts", sections: ["Alerts by shuttle"] },
  { name: "Engagement", path: "engagement", heading: /^Engagement/, sections: ["Guest Views", "By Device"] },
  { name: "Raw data", path: "raw", heading: "Raw data", sections: ["What ran", "How service ran", "Who rode"] },
];

/** Decoded, token-free view of the iframe's embed link. */
export interface InsightsEmbedInfo {
  /** e.g. "analytics-staging.trackmyshuttle.com" */
  host: string;
  /** org key from the iframe path (/<org_key>/<tab>) */
  pathOrgKey: string;
  /** first tab path shown, e.g. "ops" */
  tabPath: string;
  /** where the token sits: "fragment" (never sent to a server), "query", or "none" */
  tokenLocation: "fragment" | "query" | "none";
  /** decoded JWT payload, or null if there's no token / it can't be decoded */
  claims: Record<string, unknown> | null;
}

export class ReportsPage {
  readonly page: Page;

  // Top navigation
  readonly reportsMenuLink: Locator;
  readonly analyticsMenuLink: Locator;
  /** The nav item marked active (li.active wraps the current menu link) */
  readonly activeMenuLink: Locator;

  // Shell page
  readonly insightsIframe: Locator;
  readonly insights: FrameLocator;

  // Inside the analytics frame
  readonly frameHeading: Locator;
  readonly orgUnavailableHeading: Locator;
  readonly tryAgainButton: Locator;
  /** Month/date-range picker, e.g. "December 2026" */
  readonly periodPicker: Locator;

  constructor(page: Page) {
    this.page = page;

    this.reportsMenuLink = page.getByRole("link", { name: "Reports", exact: true });
    this.analyticsMenuLink = page.getByRole("link", { name: "Analytics" });
    this.activeMenuLink = page.locator(".headerBottomMenu li.active > a.touch-link");

    this.insightsIframe = page.locator("iframe#insightsFrame");
    this.insights = page.frameLocator("iframe#insightsFrame");

    this.frameHeading = this.insights.getByRole("heading", { level: 1 });
    this.orgUnavailableHeading = this.insights.getByRole("heading", { name: "Organization not available" });
    this.tryAgainButton = this.insights.getByRole("button", { name: "TRY AGAIN" });
    this.periodPicker = this.insights.getByRole("button", { name: /^[A-Z][a-z]+ \d{4}$/ });
  }

  // ==================== NAVIGATION ====================

  /** Open /insights directly. */
  async goto(baseUrl: string): Promise<void> {
    await this.page.goto(`${baseUrl}/insights`, { waitUntil: "domcontentloaded" });
  }

  /** Click the top-nav Reports link and wait for /insights. */
  async clickReportsMenu(): Promise<void> {
    // The top nav can take a while on a loaded staging; wait for it before
    // clicking (a bare click gets only the 10s action timeout).
    await expect(this.reportsMenuLink).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
    await this.reportsMenuLink.click();
    await this.page.waitForURL(/\/insights/, { timeout: TIMEOUTS.NAVIGATION });
  }

  /** Click a tab in the analytics frame's tab bar. */
  async clickTab(tab: ReportsTab): Promise<void> {
    await this.tabButton(tab).click();
  }

  tabButton(tab: ReportsTab): Locator {
    return this.insights.getByRole("button", { name: tab.name, exact: true });
  }

  // ==================== READS ====================

  /**
   * Wait until the analytics frame has rendered either a tab (h1) or its
   * "Organization not available" state, and say which.
   */
  async waitForInsights(): Promise<"loaded" | "org-unavailable"> {
    await expect(this.frameHeading.or(this.orgUnavailableHeading).first()).toBeVisible({
      timeout: TIMEOUTS.NAVIGATION,
    });
    return (await this.orgUnavailableHeading.isVisible()) ? "org-unavailable" : "loaded";
  }

  /** Current path of the analytics frame, with the org key replaced by "<org>". */
  async getFramePath(): Promise<string> {
    const frame = this.page.frames().find((f) => f.name() === "insightsFrame" || /analytics[-.]/.test(f.url()));
    if (!frame) return "";
    return new URL(frame.url()).pathname.replace(/^\/[^/]+/, "/<org>");
  }

  /**
   * Parse the iframe's embed link WITHOUT exposing the token: returns host,
   * path parts, where the token sits, and the decoded JWT claims.
   */
  async getEmbedInfo(): Promise<InsightsEmbedInfo> {
    const src = (await this.insightsIframe.getAttribute("src")) || "";
    const url = new URL(src);
    const [, pathOrgKey = "", tabPath = ""] = url.pathname.split("/");
    const fragmentToken = new URLSearchParams(url.hash.replace(/^#/, "")).get("token");
    const queryToken = url.searchParams.get("token");
    const token = fragmentToken || queryToken;
    return {
      host: url.host,
      pathOrgKey,
      tabPath,
      tokenLocation: fragmentToken ? "fragment" : queryToken ? "query" : "none",
      claims: token ? decodeJwtPayload(token) : null,
    };
  }

  // ==================== VERIFICATIONS ====================

  async verifyReportsMenuActive(): Promise<void> {
    await expect(this.activeMenuLink).toHaveText("Reports");
  }

  /** The tab is selected (aria-current="page"), shows its heading, sections and path. */
  async verifyTabShown(tab: ReportsTab): Promise<void> {
    await expect(this.tabButton(tab)).toHaveAttribute("aria-current", "page");
    await expect(this.frameHeading).toHaveText(tab.heading);
    for (const section of tab.sections) {
      await expect(this.insights.getByRole("heading", { name: section, exact: true })).toBeVisible();
    }
    await expect.poll(() => this.getFramePath()).toBe(`/<org>/${tab.path}`);
  }
}

/** Decode a JWT's payload (no signature check: we only read our own claims). */
function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}
