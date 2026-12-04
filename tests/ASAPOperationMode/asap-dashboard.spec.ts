import { test, expect } from "./fixtures/asap-fixtures";
import { ASAP_MODE_DATA, getBaseUrl } from "./fixtures/asap-test-data";
import type { AsapDashboardPage } from "../../pages/ASAPOperationMode";

/**
 * Phase 1: the ASAP Dispatch page (/dashboard), read-only.
 *
 * The queue is shared with the rider-app suite and changes live (socket.io), so
 * tests read counts at run time and compare the badge with the cards inside one
 * poll. They never assume a fixed number of requests.
 */
const baseUrl = getBaseUrl();
const env = (process.env.ENV || "staging").toLowerCase();

/**
 * Open the Dispatch page. Off staging, skip when the new ASAP UI isn't
 * deployed there yet (preprod, 2026-12-04). On staging a missing UI FAILS:
 * it means the page broke, and that must not turn into skips.
 */
async function openDashboard(dash: AsapDashboardPage): Promise<void> {
  await dash.goto(baseUrl);
  test.skip(
    env !== "staging" && !(await dash.hasAsapUi()),
    `The new ASAP dashboard UI (OD_ASAP_NEW_UI) is not deployed on ${env} yet`
  );
  await dash.expectLoaded();
}

test.describe("ASAP dashboard: layout, cards, panel, search, views @asap-mode @manager", () => {
  test.beforeEach(async ({ asapDashboardPage }) => {
    await openDashboard(asapDashboardPage);
  });

  test.afterEach(async ({ context }) => {
    await context.clearCookies();
  });

  test("ASAP-DASH-001: Dispatch page opens in the ASAP UI @smoke @manager @prod", async ({ asapDashboardPage: dash }) => {
    await test.step("Map/List view switch, with Map selected", async () => {
      await expect(dash.dispatchViewGroup).toBeVisible();
      await expect(dash.mapViewButton).toHaveClass(/\bactive\b/);
      await expect(dash.listViewButton).not.toHaveClass(/\bactive\b/);
    });
    await test.step("Search and Create buttons", async () => {
      await expect(dash.searchToggle).toBeVisible();
      await expect(dash.createButton).toBeVisible();
    });
    await test.step("New Requests, In-Progress and Completed tabs", async () => {
      await expect(dash.newRequestsTab).toBeVisible();
      await expect(dash.inProgressTab).toBeVisible();
      await expect(dash.completedTab).toBeVisible();
    });
  });

  test("ASAP-DASH-002: New Requests badge matches the request cards @regression @manager @prod", async ({ asapDashboardPage: dash }) => {
    await dash.selectTab("new");
    await expect
      .poll(async () => (await dash.tabCount("new")) - (await dash.visibleRequestCards.count()), {
        message: "New Requests badge count minus visible request cards",
      })
      .toBe(0);
    if ((await dash.tabCount("new")) === 0) {
      await expect(dash.noNewRequestMessage).toBeVisible();
      await expect(dash.noNewRequestMessage).toHaveText(/No new request found/);
    } else {
      await expect(dash.noNewRequestMessage).toBeHidden();
    }
  });

  test("ASAP-DASH-003: A request card shows rider, guests, wait time and ASAP tag @regression @manager @prod", async ({ asapDashboardPage: dash }) => {
    await dash.selectTab("new");
    test.skip((await dash.visibleRequestCards.count()) === 0, "No ASAP requests in the queue to inspect");

    const card = dash.card(dash.visibleRequestCards.first());
    await expect(card.riderName).not.toBeEmpty();
    await expect(card.guestCount).toHaveText(/^\s*\d+ Guests?\b/);
    await expect(card.requestedAgo).toHaveText(/ago|now/i);
    await expect(card.asapTag).toBeVisible();
  });

  test("ASAP-DASH-004: The selected card shows stops, notes and driver actions @regression @manager @prod", async ({ asapDashboardPage: dash }) => {
    await dash.selectTab("new");
    test.skip((await dash.visibleRequestCards.count()) === 0, "No ASAP requests in the queue to inspect");

    await expect(dash.selectedRequestCard).toHaveCount(1);
    const card = dash.card(dash.selectedRequestCard);
    await test.step("Pick-up and drop-off stops", async () => {
      await expect(card.stops).toHaveCount(2);
      await expect(card.stops.first()).not.toBeEmpty();
    });
    await test.step("Add Notes, driver dropdown and actions", async () => {
      await expect(card.addNotes).toBeVisible();
      await expect(card.assignDriverButton).toBeVisible();
      await expect(card.dispatchButton).toBeVisible();
    });
    await test.step("Driver dropdown lists the org's drivers", async () => {
      for (const driver of ASAP_MODE_DATA.drivers) {
        await expect(card.driverSelect.getByRole("option", { name: driver, exact: true })).toBeAttached();
      }
    });
  });

  test("ASAP-DASH-005: Clicking another card selects it instead @regression @manager @prod", async ({ asapDashboardPage: dash }) => {
    await dash.selectTab("new");
    test.skip((await dash.visibleRequestCards.count()) < 2, "Needs at least two ASAP requests in the queue");

    const target = dash.visibleRequestCards.nth(1);
    const riderName = await dash.riderNameOf(target);
    await dash.card(target).riderName.click();

    await expect(target).toHaveClass(/\bactive\b/);
    await expect(dash.selectedRequestCard).toHaveCount(1);
    await expect(dash.card(dash.selectedRequestCard).riderName).toHaveText(riderName);
  });

  test("ASAP-DASH-006: Assign Driver opens the driver panel; Cancel closes it @regression @manager @prod", async ({ asapDashboardPage: dash }) => {
    await dash.selectTab("new");
    test.skip((await dash.visibleRequestCards.count()) === 0, "No ASAP requests in the queue to open the panel for");

    const riderName = await dash.riderNameOf(dash.selectedRequestCard);
    await dash.card(dash.selectedRequestCard).assignDriverButton.click();

    await test.step("Panel shows the request and the org's drivers", async () => {
      await dash.expectDriverPanelOpen(true);
      await expect(dash.driverPanelHeading).toBeVisible();
      await expect(dash.driverPanelRequest).toContainText(riderName);
      await expect(dash.driverPanelSearch).toBeVisible();
      for (const driver of ASAP_MODE_DATA.drivers) {
        await expect(dash.driverPanelRow(driver)).toBeVisible();
      }
    });
    await test.step("Dispatch stays disabled until a driver is chosen", async () => {
      await expect(dash.driverPanelDispatch).toBeDisabled();
    });
    await test.step("Cancel closes the panel without dispatching", async () => {
      await dash.driverPanelCancel.click();
      await dash.expectDriverPanelOpen(false);
      await expect(dash.card(dash.selectedRequestCard).riderName).toHaveText(riderName);
    });
  });

  test("ASAP-DASH-007: Search filters New Requests by rider name @regression @manager @prod", async ({ asapDashboardPage: dash }) => {
    await dash.selectTab("new");
    const total = await dash.visibleRequestCards.count();
    test.skip(total === 0, "No ASAP requests in the queue to search");

    const riderName = await dash.riderNameOf(dash.visibleRequestCards.first());

    await test.step("Matching name: only matching cards stay visible", async () => {
      await dash.search(riderName);
      await expect(dash.visibleRequestCards.first()).toBeVisible();
      const names = await dash.visibleRequestCards.getByRole("heading", { level: 4 }).allInnerTexts();
      expect(names.length).toBeGreaterThan(0);
      for (const name of names) expect(name.toLowerCase()).toContain(riderName.toLowerCase());
    });
    await test.step("No match: no cards and the empty message", async () => {
      await dash.search(`zz-no-such-rider-${Date.now()}`);
      await expect(dash.visibleRequestCards).toHaveCount(0);
      await expect(dash.noNewRequestMessage).toBeVisible();
    });
    await test.step("Clearing the search shows the queue again", async () => {
      await dash.clearSearch();
      await expect.poll(() => dash.visibleRequestCards.count()).toBeGreaterThanOrEqual(1);
      await expect(dash.noNewRequestMessage).toBeHidden();
    });
    await test.step("Closing the search brings back the view switch", async () => {
      await dash.closeSearchButton.click();
      await expect(dash.searchInput).toBeHidden();
      await expect(dash.dispatchViewGroup).toBeVisible();
    });
  });

  test("ASAP-DASH-008: List view shows the requests table; Map switches back @regression @manager @prod", async ({ asapDashboardPage: dash }) => {
    await test.step("List view", async () => {
      await dash.switchToListView();
      await expect(dash.listViewGroup.getByRole("button", { name: "List" })).toHaveClass(/\bactive\b/);
      for (const tab of ["new", "progress", "completed"] as const) {
        await expect(dash.listTab(tab)).toBeVisible();
      }
    });
    await test.step("Table columns", async () => {
      // In order; a Flight column appears between them only for orgs with flight numbers.
      await expect(dash.listColumnHeaders).toContainText(["Requested", "Rider Details", "Pick-up & Drop-off", "Driver", "Status", "Action"]);
    });
    await test.step("Map switches back", async () => {
      await dash.switchToMapView();
      await expect(dash.mapViewButton).toHaveClass(/\bactive\b/);
    });
  });
});

/**
 * Tab switching SAVES the chosen tab for the user (POST /update-mapfilter), so
 * these tests are not @prod and always put New Requests back afterwards.
 */
test.describe("ASAP dashboard: In-Progress and Completed tabs @asap-mode @manager", () => {
  test.beforeEach(async ({ asapDashboardPage }) => {
    await openDashboard(asapDashboardPage);
  });

  test.afterEach(async ({ asapDashboardPage, context }) => {
    // Restore the default tab for everyone sharing the manager account.
    await asapDashboardPage.selectTab("new").catch(() => {});
    await context.clearCookies();
  });

  test("ASAP-DASH-009: In-Progress tab lists only in-progress dispatches @regression @manager", async ({ asapDashboardPage: dash }) => {
    await dash.selectTab("progress");

    await expect(dash.visibleRequestCards).toHaveCount(0);
    await expect(dash.sortByDropdown).not.toHaveClass(/\bhide\b/);
    await expect
      .poll(async () => (await dash.tabCount("progress")) - (await dash.visibleLogCards.count()), {
        message: "In-Progress badge count minus visible dispatch cards",
      })
      .toBe(0);
    if ((await dash.tabCount("progress")) === 0) {
      await expect(dash.noFilteredRequestMessage).toHaveText(/No in-progress request found/);
    } else {
      await expect(dash.visibleLogCards.and(dash.page.locator(".dispatch-completed"))).toHaveCount(0);
    }
  });

  test("ASAP-DASH-010: Completed tab lists only finished dispatches @regression @manager", async ({ asapDashboardPage: dash }) => {
    await dash.selectTab("completed");

    await expect(dash.visibleRequestCards).toHaveCount(0);
    await expect(dash.sortByDropdown).not.toHaveClass(/\bhide\b/);
    await expect
      .poll(async () => (await dash.tabCount("completed")) - (await dash.visibleLogCards.count()), {
        message: "Completed badge count minus visible dispatch cards",
      })
      .toBe(0);
    if ((await dash.tabCount("completed")) === 0) {
      await expect(dash.noFilteredRequestMessage).toHaveText(/No completed request found/);
    } else {
      const count = await dash.visibleLogCards.count();
      await expect(dash.visibleLogCards.and(dash.page.locator(".dispatch-completed"))).toHaveCount(count);
    }
  });

  test("ASAP-DASH-011: Back on New Requests, the sort option goes away and the queue returns @regression @manager", async ({ asapDashboardPage: dash }) => {
    await dash.selectTab("completed");
    await dash.selectTab("new");

    await expect(dash.sortByDropdown).toHaveClass(/\bhide\b/);
    await expect(dash.visibleLogCards).toHaveCount(0);
    await expect
      .poll(async () => (await dash.tabCount("new")) - (await dash.visibleRequestCards.count()))
      .toBe(0);
  });

  test("ASAP-DASH-012: A tab chosen in List view is selected in Map view too @regression @manager", async ({ asapDashboardPage: dash }) => {
    await dash.selectTab("new");
    await dash.switchToListView();
    await dash.listTab("progress").click();
    await expect(dash.listTab("progress")).toHaveClass(/\bactive\b/);

    await dash.switchToMapView();
    await expect(dash.tabItem("progress")).toHaveClass(/\bactive\b/);
    await expect(dash.tabItem("new")).not.toHaveClass(/\bactive\b/);
  });
});
