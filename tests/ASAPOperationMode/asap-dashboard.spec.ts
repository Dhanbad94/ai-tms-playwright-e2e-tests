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
      // A request that already has a note offers Append instead of + Add Notes (Phase 3 creates such requests)
      await expect(card.addNotes.or(card.appendNotes).filter({ visible: true }).first()).toBeVisible();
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
    const plain = await dash.searchableRequestCard();
    // A stored name with repeated spaces can't be found by its shown name (ASAP-DASH-029)
    test.skip(!plain, "No ASAP request whose stored rider name matches its shown name");
    const riderName = await dash.riderNameOf(plain!);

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
      await expect(dash.listColumnHeaders).toContainText(["Requested", "Rider Details", "Pick-up", "Drop-off", "Driver", "Status", "Action"]);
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
  test("ASAP-DASH-025: Choosing a log tab saves it on the server for this user @regression @manager", async ({ asapDashboardPage: dash, page }) => {
    // Documents WHY no test may assume its starting tab: the choice is saved per user
    // (POST /update-mapfilter, od_filter.tab = 2 for In-Progress/Completed, 1 for New Requests).
    // The reload itself isn't asserted: every worker shares the manager account, so another
    // test can overwrite the saved tab between this test's save and its reload.
    await dash.selectTab("new");
    const saved = page.waitForRequest((r) => r.url().includes("update-mapfilter") && r.method() === "POST");
    await dash.selectTab("completed");
    const request = await saved;
    const form = new URLSearchParams(request.postData() ?? "");
    const filter = JSON.parse(form.get("data_value") ?? "{}");
    expect(String(filter.tab), "saved tab (2 = dispatch log)").toBe("2");
    expect((await request.response())?.ok(), "update-mapfilter response").toBe(true);
  });
});

test.describe("ASAP dashboard: search edge cases @asap-mode @manager", () => {
  test.beforeEach(async ({ asapDashboardPage }) => {
    await openDashboard(asapDashboardPage);
    await asapDashboardPage.selectTab("new");
  });

  test.afterEach(async ({ context }) => {
    await context.clearCookies();
  });

  test("ASAP-DASH-013: Search ignores letter case @regression @manager @prod", async ({ asapDashboardPage: dash, appWrites }) => {
    test.skip((await dash.visibleRequestCards.count()) === 0, "No ASAP requests in the queue to search");
    const plain = await dash.searchableRequestCard();
    // A stored name with repeated spaces can't be found by its shown name (ASAP-DASH-029)
    test.skip(!plain, "No ASAP request whose stored rider name matches its shown name");
    const riderName = await dash.riderNameOf(plain!);
    appWrites.reset();

    for (const query of [riderName.toLowerCase(), riderName.toUpperCase()]) {
      await test.step(`"${query}"`, async () => {
        await dash.search(query);
        await expect(dash.visibleRequestCards.getByRole("heading", { name: riderName, exact: true })).toBeVisible();
      });
    }
    appWrites.expectNone();
  });

  test("ASAP-DASH-014: Search matches part of a name @regression @manager @prod", async ({ asapDashboardPage: dash }) => {
    test.skip((await dash.visibleRequestCards.count()) === 0, "No ASAP requests in the queue to search");
    const plain = await dash.searchableRequestCard();
    // A stored name with repeated spaces can't be found by its shown name (ASAP-DASH-029)
    test.skip(!plain, "No ASAP request whose stored rider name matches its shown name");
    const riderName = await dash.riderNameOf(plain!);
    test.skip(riderName.length < 6, "Rider name too short for a middle-of-name search");
    const middle = riderName.slice(2, riderName.length - 2);

    await dash.search(middle);
    await expect(dash.visibleRequestCards.getByRole("heading", { name: riderName, exact: true })).toBeVisible();
    for (const name of await dash.visibleRequestCards.getByRole("heading", { level: 4 }).allInnerTexts()) {
      expect(name.toLowerCase()).toContain(middle.toLowerCase());
    }
  });

  for (const [id, label, query] of [
    ["015a", "regex/special characters", "(*+?[\\^$|"],
    ["015b", "HTML markup", "<b>x</b><script>"],
    ["015c", "a 300-character string", "x".repeat(300)],
  ] as const) {
    test(`ASAP-DASH-${id}: Search with ${label} finds nothing and doesn't break the page @regression @negative @manager @prod`, async ({ asapDashboardPage: dash, appWrites }) => {
      const before = await dash.visibleRequestCards.count();
      appWrites.reset();

      await dash.search(query);
      await expect(dash.visibleRequestCards).toHaveCount(0);
      await expect(dash.noNewRequestMessage).toBeVisible();

      await dash.clearSearch();
      await expect.poll(() => dash.visibleRequestCards.count()).toBeGreaterThanOrEqual(before > 0 ? 1 : 0);
      appWrites.expectNone();
    });
  }

  test("ASAP-DASH-016: Map search covers riders, not stop names @regression @negative @manager @prod", async ({ asapDashboardPage: dash }) => {
    test.skip((await dash.visibleRequestCards.count()) === 0, "No ASAP requests in the queue to search");
    // Placeholder: "Search by Rider or Driver". The List view search also covers stops; the Map search doesn't.
    await dash.search(ASAP_MODE_DATA.stops[1]);
    await expect(dash.visibleRequestCards).toHaveCount(0);
    await expect(dash.noNewRequestMessage).toBeVisible();
  });
});

test.describe("ASAP dashboard: card and driver panel edge cases @asap-mode @manager", () => {
  test.beforeEach(async ({ asapDashboardPage }) => {
    await openDashboard(asapDashboardPage);
    await asapDashboardPage.selectTab("new");
  });

  test.afterEach(async ({ context }) => {
    await context.clearCookies();
  });

  test("ASAP-DASH-017: Every request card has complete details, with Guest/Guests grammar @regression @manager @prod", async ({ asapDashboardPage: dash }) => {
    const count = await dash.requestCards.count();
    test.skip(count === 0, "No ASAP requests in the queue to inspect");

    for (let i = 0; i < count; i++) {
      const card = dash.card(dash.requestCards.nth(i));
      const name = (await card.riderName.innerText()).trim();
      expect(name, `card ${i + 1} rider name`).not.toBe("");
      const guests = (await card.guestCount.innerText()).trim();
      const n = Number(guests.match(/^(\d+)/)?.[1]);
      expect(n, `card ${i + 1} (${name}) guest count`).toBeGreaterThanOrEqual(1);
      expect(guests, `card ${i + 1} (${name}) Guest/Guests`).toMatch(n === 1 ? /^1 Guest\b(?!s)/ : /^\d+ Guests\b/);
      await expect(card.requestedAgo, `card ${i + 1} (${name}) wait time`).toHaveText(/ago|now/i);
    }
  });

  test("ASAP-DASH-018: The card menu offers Reject Request and the rider's phone; clicking away closes it @regression @manager @prod", async ({ asapDashboardPage: dash, page, appWrites }) => {
    test.skip((await dash.visibleRequestCards.count()) === 0, "No ASAP requests in the queue");
    appWrites.reset();

    await dash.card(dash.visibleRequestCards.first()).menuButton.click();
    await expect(dash.cardMenu).toBeVisible();
    await expect(dash.cardMenu).toContainText("Reject Request");
    await expect(dash.cardMenu.getByText(/^\+?[\d-]{7,}$|^--$/)).toBeVisible();

    // Never click Reject here (that's a write). Close the menu by clicking elsewhere.
    await page.mouse.click(5, 300);
    await expect(dash.cardMenu).toHaveCount(0);
    appWrites.expectNone();
  });

  test("ASAP-DASH-019: The chevron on a collapsed card expands it @regression @manager @prod", async ({ asapDashboardPage: dash }) => {
    test.skip((await dash.visibleRequestCards.count()) < 2, "Needs at least two ASAP requests in the queue");
    const collapsed = dash.visibleRequestCards.nth(1);
    await expect(collapsed).not.toHaveClass(/\bactive\b/);

    await dash.card(collapsed).expandToggle.click();
    await expect(collapsed).toHaveClass(/\bactive\b/);
    await expect(dash.card(collapsed).assignDriverButton).toBeVisible();
    await expect(dash.selectedRequestCard).toHaveCount(1);
  });

  test("ASAP-DASH-020: Driver panel search: case, spaces, shuttle names, no match @regression @negative @manager @prod", async ({ asapDashboardPage: dash, appWrites }) => {
    test.skip((await dash.visibleRequestCards.count()) === 0, "No ASAP requests in the queue to open the panel for");
    await dash.card(dash.selectedRequestCard).assignDriverButton.click();
    await dash.expectDriverPanelOpen(true);
    const allRows = await dash.driverPanelRows.count();
    const [driver1, driver2] = ASAP_MODE_DATA.drivers;
    appWrites.reset();

    await test.step("Lower case and surrounding spaces still match", async () => {
      await dash.searchDrivers(`   ${driver1.toLowerCase()}   `);
      await expect(dash.driverPanelRow(driver1)).toBeVisible();
      await expect(dash.driverPanelRow(driver2)).toBeVisible();
    });
    await test.step("A full name narrows to that driver", async () => {
      await dash.searchDrivers(driver2.toUpperCase());
      await expect(dash.driverPanelRows).toHaveCount(1);
      await expect(dash.driverPanelRow(driver2)).toBeVisible();
    });
    await test.step("A shuttle name finds its driver", async () => {
      await dash.searchDrivers("Automated Shuttle");
      await expect(dash.driverPanelRow(driver1)).toBeVisible();
    });
    for (const query of ["zz-no-such-driver", "(*["]) {
      await test.step(`No match for "${query}": empty message`, async () => {
        await dash.searchDrivers(query);
        await expect(dash.driverPanelRows).toHaveCount(0);
        await expect(dash.driverPanelEmpty).toBeVisible();
      });
    }
    await test.step("Clearing the search lists every driver again", async () => {
      await dash.clearDriverSearch();
      await expect(dash.driverPanelRows).toHaveCount(allRows);
    });
    appWrites.expectNone();
  });

  test("ASAP-DASH-021: Picking a driver in the panel, picking again un-picks; Cancel clears the card @regression @manager @prod", async ({ asapDashboardPage: dash, appWrites }) => {
    test.skip((await dash.visibleRequestCards.count()) === 0, "No ASAP requests in the queue to open the panel for");
    const card = dash.card(dash.selectedRequestCard);
    await card.assignDriverButton.click();
    await dash.expectDriverPanelOpen(true);
    // A driver WITHOUT a shuttle: picking one with a shuttle starts route calculations on the server.
    const row = dash.driverPanelRow(ASAP_MODE_DATA.drivers[1]);
    appWrites.reset();

    await row.click();
    await expect(row).toHaveAttribute("aria-checked", "true");
    await expect(card.driverSelect).not.toHaveValue("");

    await row.click();
    await expect(row).toHaveAttribute("aria-checked", "false");
    await expect(card.driverSelect).toHaveValue("");

    await row.click();
    await expect(row).toHaveAttribute("aria-checked", "true");
    await dash.driverPanelCancel.click();
    await dash.expectDriverPanelOpen(false);
    await expect(card.driverSelect).toHaveValue("");
    appWrites.expectNone();
  });

  test("ASAP-DASH-022: A tab badge shows its count, and is hidden at zero @regression @manager @prod", async ({ asapDashboardPage: dash }) => {
    for (const tab of ["new", "progress", "completed"] as const) {
      await test.step(tab, async () => {
        const badge = dash.tabBadge(tab);
        if (await badge.isVisible()) {
          await expect(badge).toHaveText(/^\s*[1-9]\d*\s*$/);
        } else {
          expect(await dash.tabCount(tab)).toBe(0);
        }
      });
    }
  });
});

test.describe("ASAP dashboard: List view edge cases @asap-mode @manager", () => {
  test.beforeEach(async ({ asapDashboardPage }) => {
    await openDashboard(asapDashboardPage);
    await asapDashboardPage.selectTab("new");
  });

  test.afterEach(async ({ context }) => {
    await context.clearCookies();
  });

  test("ASAP-DASH-023: List search finds a rider; no match shows a message whose Clear search restores the rows @regression @negative @manager @prod", async ({ asapDashboardPage: dash, appWrites }) => {
    // An ASCII name: names with non-ASCII capitals hit a known bug (ASAP-DASH-028)
    // and so do stored names with repeated spaces (ASAP-DASH-029)
    const names = (await dash.visibleRequestCards.getByRole("heading", { level: 4 }).allTextContents()).map((n) => n.trim());
    const riderName = names.find((n) => /^[\x20-\x7e]+$/.test(n) && !/\s{2,}/.test(n));
    test.skip(!riderName, "No ASAP request with a plain ASCII rider name in the queue to search");
    await dash.switchToListView();
    await expect(dash.listRows.first()).toBeVisible();
    const rowsBefore = await dash.listRows.count();
    appWrites.reset();

    await test.step("Matching rider", async () => {
      await dash.searchList(riderName!);
      await expect(dash.listRows.filter({ hasText: riderName }).first()).toBeVisible();
      for (const text of await dash.listRows.allInnerTexts()) expect(text).toContain(riderName);
    });
    await test.step("No match: message names the search, Clear search restores", async () => {
      const query = `zz-no-such-rider-${Date.now()}`;
      await dash.searchList(query);
      await expect(dash.listRows).toHaveCount(0);
      await expect(dash.listEmptyMessage).toContainText(query);
      await dash.listEmptyMessage.getByRole("button", { name: "Clear search" }).click();
      await expect(dash.listSearch).toHaveValue("");
      await expect.poll(() => dash.listRows.count()).toBe(rowsBefore);
    });
    appWrites.expectNone();
  });

  test("ASAP-DASH-028: List search finds a rider whose name has a non-ASCII capital (É, Ž) @regression @edge @manager @prod", async ({ asapDashboardPage: dash }) => {
    test.fail(
      true,
      "Known bug (2026-12-07): ondemand-listview.php builds data-search with strtolower(), which leaves non-ASCII capitals " +
        "(Ž, É, Ö) as they are, while the page lowercases the query in JS. When this passes, delete this test.fail line."
    );
    const names = (await dash.visibleRequestCards.getByRole("heading", { level: 4 }).allTextContents()).map((n) => n.replace(/\s+/g, " ").trim());
    const riderName = names.find((n) => /\p{Lu}/u.test(n.replace(/[A-Z]/g, "")));
    // Pass (and so fail the test.fail) when there is no such rider: skip instead
    test.skip(!riderName, "No ASAP request whose rider name has a non-ASCII capital (Phase 3 / Phase 5 @crud tests create them)");
    await dash.switchToListView();
    await expect(dash.listRows.first()).toBeVisible();
    await dash.searchList(riderName!);
    await expect(dash.listRows.filter({ hasText: riderName }).first()).toBeVisible();
  });

  test("ASAP-DASH-029: Map and List search find a rider whose stored name has two spaces in a row, by the name shown @regression @edge @manager @prod", async ({ asapDashboardPage: dash }) => {
    test.fail(
      true,
      "Known bug (2026-12-15, roadmap 9ec20346): both searches match the stored name with its repeated spaces, while the card " +
        "shows them collapsed, so the name an operator can see finds nothing. When this passes, delete this test.fail line."
    );
    const card = await dash.doubleSpacedRequestCard();
    // Pass (and so fail the test.fail) when there is no such rider: skip instead
    test.skip(!card, "No ASAP request whose stored rider name has repeated spaces");
    const shown = await dash.riderNameOf(card!);
    await test.step("Map search", async () => {
      await dash.search(shown);
      await expect(dash.visibleRequestCards.first()).toBeVisible();
      await dash.clearSearch();
    });
    await test.step("List search", async () => {
      await dash.switchToListView();
      await expect(dash.listRows.first()).toBeVisible();
      await dash.searchList(shown);
      await expect(dash.listRows.first()).toBeVisible();
    });
  });

  test("ASAP-DASH-024: List and Map show the same New Requests count @regression @manager @prod", async ({ asapDashboardPage: dash }) => {
    await dash.switchToListView();
    await expect
      .poll(async () => {
        const listText = await dash.listTab("new").innerText();
        const listCount = Number(listText.match(/\d+/)?.[0] ?? 0);
        return listCount - (await dash.tabCount("new"));
      }, { message: "List New Requests count minus Map badge" })
      .toBe(0);
  });

  test("ASAP-DASH-026: List view is kept after a reload (same tab session) @regression @manager @prod", async ({ asapDashboardPage: dash }) => {
    // Two Dispatch-page loads (beforeEach + reload); staging can take ~45s each.
    test.slow();
    await dash.switchToListView();
    await openDashboard(dash);
    await expect(dash.listView).toBeVisible();
    await dash.switchToMapView();
  });
});

test.describe("ASAP dashboard: signed out @asap-mode", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("ASAP-DASH-027: Signed-out users are sent to login from the Dispatch page @regression @negative @prod", async ({ page }) => {
    await page.goto(`${baseUrl}/dashboard`, { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(/\/login/);
  });
});
