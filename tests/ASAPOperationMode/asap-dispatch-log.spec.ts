import { test, expect } from "./fixtures/asap-fixtures";
import { ASAP_RIDER_PREFIX, getBaseUrl, uniqueRiderName } from "./fixtures/asap-test-data";
import { createQueuedRequest } from "./fixtures/asap-requests";
import type { AsapDashboardPage, AsapDispatchLogPage } from "../../pages/ASAPOperationMode";
import type { AppWrites } from "./fixtures/asap-fixtures";
import type { Page } from "@playwright/test";
import { TIMEOUTS } from "../../constants";

/**
 * Phase 5: the dispatch log of the ASAP Dispatch page (In-Progress and
 * Completed tabs of the Map view) and the Share Tracking Link card.
 *
 * Read-only, except the last group (staging @crud), which creates a queued
 * request (Phase 3 helper, never a phone), rejects it and checks its log card.
 *
 * The log is shared and changes live, so checks compare what a card shows with
 * the rules of the card template (see AsapDispatchLogPage), never with fixed
 * numbers. Tests that need data skip when the log has none.
 *
 * Texts: SMS Guest and SMS Driver SEND real texts. Tests never press Send, and
 * every test here aborts the two send endpoints anyway (noSms), so a slip can
 * never reach a phone.
 */
const baseUrl = getBaseUrl();
const env = (process.env.ENV || "staging").toLowerCase();

/** "Done", "Done by Driver", "Rejected by Operator at 9:05 PM", "Canceled by Guest at 11:35 PM", "No Show". */
const STATUS =
  /^(Done( by (Operator|Driver))?|(Rejected|Canceled) by (Operator|Driver|System|Guest) at (0?[1-9]|1[0-2]):[0-5]\d [AP]M|No Show)$/;
/** The guest count line: "1 Guest", "2 Guests", "20 Guests". */
const GUESTS = /^(1 Guest|(0|[2-9]|\d{2,}) Guests)$/;
/** Org of the test account (ODASAP) runs on US Central time. */
const ORG_TIMEZONE = "America/Chicago";

/** Endpoints that send a text: SMS Guest (sendSMSOd) and SMS Driver (senddrivermsg). */
const SMS_ENDPOINTS = /\/(web\/Ajax\/sendSMSOd|senddrivermsg)(\?|$)/;

async function noSms(page: Page): Promise<() => number> {
  let attempts = 0;
  await page.route(SMS_ENDPOINTS, (route) => {
    attempts++;
    return route.abort();
  });
  return () => attempts;
}

async function openLog(dash: AsapDashboardPage, tab: "progress" | "completed"): Promise<void> {
  await dash.goto(baseUrl);
  test.skip(
    env !== "staging" && !(await dash.hasAsapUi()),
    `The new ASAP dashboard UI (OD_ASAP_NEW_UI) is not deployed on ${env} yet`
  );
  await dash.expectLoaded();
  await dash.selectTab(tab);
}

/** Writes other than the tab's saved view preference. */
function unexpectedWrites(appWrites: AppWrites): string[] {
  return appWrites.list().filter((w) => !/\/update-mapfilter$/.test(w));
}

async function requireCards(log: AsapDispatchLogPage, min = 1): Promise<number> {
  const count = await log.cards.count();
  test.skip(count < min, `The log shows ${count} cards; this test needs ${min}`);
  return count;
}

/** "9:05 PM" as minutes after midnight. */
function minutesOf(clock: string): number {
  const m = clock.match(/(\d{1,2}):(\d{2}) ([AP])M/);
  if (!m) return NaN;
  return ((Number(m[1]) % 12) + (m[3] === "P" ? 12 : 0)) * 60 + Number(m[2]);
}

function nowMinutesIn(timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return get("hour") * 60 + get("minute");
}

// =====================================================================================
// Read-only
// =====================================================================================

test.describe("ASAP dispatch log: cards, sort, search, share @asap-mode @manager", () => {
  test.beforeEach(async () => {
    // Staging's dashboard takes 10-45s to load
    test.slow();
  });

  test.afterEach(async ({ context }) => {
    await context.clearCookies();
  });

  // ------------------------------------------------------------------ positive

  test("ASAP-LOG-001: Completed lists finished requests; the badge counts them and each card shows rider, guests, age and status @smoke @manager @prod", async (
    { page, asapDashboardPage: dash, asapLogPage: log, appWrites }
  ) => {
    await noSms(page);
    await openLog(dash, "completed");
    appWrites.reset();
    await requireCards(log);
    const cards = await log.cardData();

    expect(cards.every((c) => c.done), "every card on Completed is a finished request").toBe(true);
    // Other workers' @crud tests can finish a request in between: compare the two in one read
    await expect
      .poll(async () => (await dash.tabCount("completed")) - (await log.cards.count()), { message: "Completed badge = cards shown" })
      .toBe(0);
    await expect(dash.noFilteredRequestMessage).toBeHidden();

    for (const c of cards) {
      expect(c.name, `card ${c.id} has a rider name`).not.toBe("");
      expect(c.guests, `card ${c.id} guest count`).toMatch(GUESTS);
      expect(c.status, `card ${c.id} status`).toMatch(STATUS);
    }
    const first = log.card(log.cards.first());
    await expect(first.ago).toHaveText(/^\s*(\d+[smhd] ago|just now|now)\s*$/i);
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-LOG-002: Each status has its icon; Rejected cards never name a driver @regression @manager @prod", async (
    { page, asapDashboardPage: dash, asapLogPage: log }
  ) => {
    await noSms(page);
    await openLog(dash, "completed");
    await requireCards(log);
    const facts = await log.cards.evaluateAll((els) =>
      els.map((el) => ({
        id: el.id,
        status: (el.querySelector(".dispatchTimeStatus")?.textContent ?? "").replace(/\s+/g, " ").trim(),
        icon: el.querySelector("img.statusIcon")?.getAttribute("src") ?? "",
        iconClass: el.querySelector("img.statusIcon")?.className ?? "",
        driver: (el.querySelector(".driver-name")?.textContent ?? "").replace(/\s+/g, " ").trim(),
      }))
    );
    for (const f of facts) {
      if (f.status.startsWith("Done")) {
        expect(f.icon, `${f.id} ${f.status}`).toMatch(/ic_completed\.svg$/);
        expect(f.iconClass).toMatch(/\bcompleted\b/);
      } else if (/^(Rejected|Canceled) by/.test(f.status)) {
        expect(f.icon, `${f.id} ${f.status}`).toMatch(/ic_canceled\.svg$/);
        expect(f.iconClass).toMatch(/\bcompleted\b/);
      } else if (f.status === "No Show") {
        expect(f.icon, `${f.id} ${f.status}`).toMatch(/ic_info_grey\.svg$/);
        expect(f.iconClass).toMatch(/\bin-progress\b/);
      }
      // "Rejected" is the template's word for a request that never had a driver
      if (f.status.startsWith("Rejected by")) expect(f.driver, `${f.id} has no driver`).toBe("--");
    }
  });

  test("ASAP-LOG-003: The toggle opens a card's stops and notes and closes them again @regression @manager @prod", async (
    { page, asapDashboardPage: dash, asapLogPage: log, appWrites }
  ) => {
    await noSms(page);
    await openLog(dash, "completed");
    await requireCards(log);
    appWrites.reset();
    const card = log.cards.first();
    const parts = log.card(card);

    await test.step("closed: stops are hidden, the status and driver line are shown", async () => {
      expect(await log.isExpanded(card)).toBe(false);
      await expect(parts.routeInfo).toBeHidden();
      await expect(parts.status).toBeVisible();
      await expect(parts.driverName).toBeVisible();
    });

    await test.step("open: pick-up and drop-off with names, the note line", async () => {
      await log.expand(card);
      await expect(parts.pickupName).toBeVisible();
      await expect(parts.pickupName).not.toHaveText(/^\s*$/);
      await expect(parts.dropoffName).toBeVisible();
      await expect(parts.notes).toBeVisible();
      await expect(parts.notes).not.toHaveText(/^\s*$/); // "--" when there is no note
      await expect(card, "the opened card is the selected one").toHaveClass(/\bactive\b/);
    });

    await test.step("closed again", async () => {
      await log.collapse(card);
    });
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-LOG-004: A reason box shows only on cards that have a reason @regression @manager @prod", async (
    { page, asapDashboardPage: dash, asapLogPage: log }
  ) => {
    await noSms(page);
    await openLog(dash, "completed");
    await requireCards(log);
    const facts = await log.cards.evaluateAll((els) =>
      els.map((el) => {
        const box = el.querySelector(".reason-card") as HTMLElement | null;
        return {
          id: el.id,
          shown: !!box && box.offsetParent !== null,
          label: (el.querySelector(".reason-label")?.textContent ?? "").trim(),
          text: (el.querySelector(".reason-text")?.textContent ?? "").trim(),
        };
      })
    );
    for (const f of facts) {
      expect(f.shown, `${f.id}: reason box shown iff there is a reason`).toBe(f.text !== "");
      if (f.shown) expect(f.label).toBe("Reason:");
    }
    test.skip(!facts.some((f) => f.shown), "No card with a reason to check the shown case");
  });

  test("ASAP-LOG-005: The card menu shows the phone and opens the Phone Number dialog for that rider @regression @manager @prod", async (
    { page, asapDashboardPage: dash, asapLogPage: log, appWrites }
  ) => {
    await noSms(page);
    await openLog(dash, "completed");
    await requireCards(log);
    // Prefer a card with a phone; the numbers are compared, never printed
    const index = await log.cards.evaluateAll((els) =>
      Math.max(0, els.findIndex((el) => !!el.querySelector("[data-target='#view-phone-modal']")?.getAttribute("data-phone")))
    );
    const card = log.cards.nth(index);
    const name = (await log.card(card).riderName.innerText()).trim();
    appWrites.reset();

    const menu = await log.openMenu(card);
    const phoneItem = menu.locator("a[data-target='#view-phone-modal']");
    const phone = (await phoneItem.getAttribute("data-phone")) ?? "";
    if (phone === "") await expect(phoneItem.locator(".txt")).toHaveText("--");
    else expect((await phoneItem.locator(".txt").innerText()).trim() === phone, "menu shows the rider's number").toBe(true);

    await phoneItem.click();
    await expect(log.phoneModal).toBeVisible();
    await expect(log.phoneModal.getByRole("heading", { name: "Phone Number" })).toBeVisible();
    await expect(log.phoneModalName).toHaveText(name);
    if (phone !== "") {
      // The dialog formats the number (dashes); compare digits, and never put a number in the report
      const digits = (s: string | null) => (s ?? "").replace(/\D/g, "");
      await expect.poll(async () => digits(await log.phoneModalLink.innerText()) === digits(phone), "dialog shows the rider's number").toBe(true);
      expect(digits(await log.phoneModalLink.getAttribute("href")) === digits(phone), "tel: link dials the rider's number").toBe(true);
    }

    await log.phoneModalClose.first().click();
    await expect(log.phoneModal).toBeHidden();
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-LOG-006: The request time tooltip reads 'Requested <age> on <day> at <time>' @regression @manager @prod", async (
    { page, asapDashboardPage: dash, asapLogPage: log }
  ) => {
    await noSms(page);
    await openLog(dash, "completed");
    await requireCards(log);
    const parts = log.card(log.cards.first());
    const ago = (await parts.ago.innerText()).trim();
    await expect(parts.requestedTooltip).toHaveText(
      new RegExp(`^\\s*Requested ${ago.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} on (Mon|Tue|Wed|Thu|Fri|Sat|Sun) at (0[1-9]|1[0-2]):[0-5]\\d [AP]M\\s*$`)
    );
  });

  test("ASAP-LOG-007: Sort orders the log Latest, Oldest and In Progress first @regression @manager @prod", async (
    { page, asapDashboardPage: dash, asapLogPage: log, appWrites }
  ) => {
    await noSms(page);
    await openLog(dash, "completed");
    await requireCards(log, 2);
    appWrites.reset();
    const keys = async () => (await log.cardData()).map((c) => c.key);
    const ascending = (a: number[]) => a.every((k, i) => i === 0 || a[i - 1] < k);

    try {
      await test.step("Oldest: server order reversed", async () => {
        await log.sortBy("oldest");
        const k = await keys();
        expect(ascending([...k].reverse()), `keys ${k.slice(0, 10).join(",")}...`).toBe(true);
      });
      await test.step("In Progress: unfinished first, then latest first", async () => {
        await log.sortBy("progress");
        const all = await log.list.locator(".dispatch_card").evaluateAll((els) =>
          els.map((el) => ({ key: Number(el.getAttribute("data-key")), done: el.classList.contains("dispatch-completed") }))
        );
        const firstDone = all.findIndex((c) => c.done);
        expect(all.slice(firstDone === -1 ? all.length : firstDone).every((c) => c.done), "no unfinished card after a finished one").toBe(true);
        expect(ascending(all.filter((c) => c.done).map((c) => c.key))).toBe(true);
      });
      await test.step("Latest: server order (newest first)", async () => {
        await log.sortBy("latest");
        expect(ascending(await keys())).toBe(true);
      });
      await expect(log.sortLabel).toHaveText(/^\s*Latest\s*$/i);
    } finally {
      if ((await log.sortLabel.getAttribute("data-sort")) !== "0") await log.sortBy("latest");
    }
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-LOG-008: Search filters the Completed log by rider name @regression @manager @prod", async (
    { page, asapDashboardPage: dash, asapLogPage: log }
  ) => {
    test.fail(
      true,
      "Known bug (2026-12-05): searchDispatch() (pbx-old.js) only hides cards with a .result-name element; " +
        "finished cards (dispatch-logs-asap-completed.php) use .completed-name, so the search keeps every Completed card " +
        "and shows 'No dispatch request found' above them. When this passes, delete this test.fail line."
    );
    await noSms(page);
    await openLog(dash, "completed");
    const total = await requireCards(log, 2);
    const cards = await log.cardData();
    // A term that matches some cards but not all: the last card's name
    const term = cards[cards.length - 1].name;
    const matching = cards.filter((c) => c.name.toUpperCase().includes(term.toUpperCase())).length;
    test.skip(matching === total, "Every card has the same name; nothing to filter out");

    await dash.search(term);
    await expect(log.cards).toHaveCount(matching);
    await expect(page.locator(".no-dispatch-found")).toBeHidden();
  });

  test("ASAP-LOG-009: Share Links shows the org's Tracking ID, a working rider link, copy and QR @regression @manager @prod", async (
    { page, context, asapDashboardPage: dash, asapLogPage: log, appWrites }
  ) => {
    await noSms(page);
    await openLog(dash, "completed");
    appWrites.reset();
    await log.openShareCard();
    await log.selectShareTab("Share Links");

    const link = (await log.riderLink.innerText()).trim();
    const orgId = link.split("/").pop() ?? "";

    await test.step("Tracking ID and link name the same org; the link is under this site's /a/", async () => {
      expect(orgId, "rider link ends with the org's tracking ID").toMatch(/^[A-Za-z0-9_-]+$/);
      await expect(log.trackingId).toHaveText(`Tracking ID: ${orgId}`);
      expect(link).toBe(`${new URL(baseUrl).origin}/a/${orgId}`);
    });

    await test.step("the rider link opens", async () => {
      const response = await page.request.get(link, { timeout: TIMEOUTS.NAVIGATION });
      expect(response.status(), "rider link status").toBeLessThan(400);
    });

    await test.step("Copy puts the link on the clipboard and says Copied", async () => {
      await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(baseUrl).origin });
      await log.copyLink.click();
      await expect(log.shareCard.locator(".copied_link")).toHaveText("Copied");
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);
    });

    await test.step("the QR opens the QR image of the link in a new tab", async () => {
      // qrlogo.php?...&data=<link>/q redirects to the generated /qr-codes/<hash>.png
      const target = new URL((await log.qrDownload.getAttribute("alt")) ?? "", baseUrl);
      expect(target.pathname).toMatch(/\/qrlogo\.php$/);
      expect(target.searchParams.get("data")).toBe(`${link}/q`);
      // The new tab's page event waits for qrlogo.php, which staging serves slowly
      const popup = context.waitForEvent("page", { timeout: 2 * TIMEOUTS.NAVIGATION });
      await log.qrDownload.click();
      const qr = await popup;
      await qr.waitForLoadState("domcontentloaded");
      expect(new URL(qr.url()).pathname).toMatch(/\/(qrlogo\.php|qr-codes\/[0-9a-f]+\.png)$/);
      const image = await page.request.get(qr.url(), { timeout: TIMEOUTS.NAVIGATION });
      expect(image.status()).toBe(200);
      expect(image.headers()["content-type"]).toMatch(/^image\//);
      await qr.close();
    });

    await log.closeShareCard();
    expect(unexpectedWrites(appWrites)).toEqual([]);
  });

  test("ASAP-LOG-010: In-Progress shows only unfinished requests or its empty message; the search row offers sort on log tabs only @regression @manager @prod", async (
    { page, asapDashboardPage: dash, asapLogPage: log }
  ) => {
    await noSms(page);
    await openLog(dash, "progress");
    const cards = await log.cardData();
    expect(cards.every((c) => !c.done), "no finished card on In-Progress").toBe(true);
    expect(await dash.tabCount("progress"), "In-Progress badge = cards shown").toBe(cards.length);
    if (cards.length === 0) {
      await expect(dash.noFilteredRequestMessage).toBeVisible();
      await expect(dash.noFilteredRequestMessage).toHaveText(/^\s*No in-progress request found\s*$/);
    } else {
      await expect(dash.noFilteredRequestMessage).toBeHidden();
    }
    await log.openSortRow();
    await expect(log.sortMenu).toBeVisible();

    await dash.selectTab("completed");
    await expect(log.sortMenu).toBeVisible();
    if ((await log.cards.count()) > 0) await expect(dash.noFilteredRequestMessage).toBeHidden();

    await dash.selectTab("new");
    await expect(log.sortMenu).toBeHidden();
  });

  // ------------------------------------------------------------------ negative

  test("ASAP-LOG-020: SMS Guest keeps Send disabled until a phone is typed and flags a wrong number @regression @negative @manager @prod", async (
    { page, asapDashboardPage: dash, asapLogPage: log }
  ) => {
    const smsAttempts = await noSms(page);
    await openLog(dash, "completed");
    await log.openShareCard();
    await log.selectShareTab("SMS Guest");
    const error = page.locator('.input-error[data-error="msg_phone"]');

    await expect(log.guestPhone).toHaveValue("");
    await expect(log.guestSend, "Send with no phone").toBeDisabled();

    await log.guestPhone.pressSequentially("12345");
    await expect(log.guestSend, "Send with 5 digits").toBeDisabled();

    await log.guestPhone.fill("");
    await log.guestPhone.pressSequentially("0000000000");
    await expect(error, "a 10-digit number that is not valid is flagged").toHaveClass(/\bactive\b/);
    await expect(error).not.toHaveText(/^\s*$/);

    await log.guestPhone.fill("");
    await log.guestPhone.press("Backspace"); // keyup: the app re-checks and disables Send again
    await expect(log.guestSend, "Send after clearing").toBeDisabled();
    await log.closeShareCard();
    expect(smsAttempts(), "no text was sent").toBe(0);
  });

  test("ASAP-LOG-021: SMS Driver offers the drivers and keeps Send disabled until a message is typed @regression @negative @manager @prod", async (
    { page, asapDashboardPage: dash, asapLogPage: log }
  ) => {
    const smsAttempts = await noSms(page);
    await openLog(dash, "completed");
    await log.openShareCard();
    await log.selectShareTab("SMS Driver");

    // Option values are driver phone numbers: check them as booleans, never print them
    const drivers = await log.driverSelect.locator("option").evaluateAll((os) => os.filter((o) => (o as HTMLOptionElement).value !== "").length);
    expect(drivers, "drivers to choose from").toBeGreaterThan(0);
    // The first driver may come pre-selected (seen on staging with several drivers); Send still needs a message
    await expect(log.driverNote).toHaveValue("");
    await expect(log.driverSend, "Send with no message").toBeDisabled();

    // Current behaviour: any keystroke enables Send, even spaces only. The click handler
    // (dashboard.js) trims the message and refuses it, but tests never press Send.
    await log.driverNote.pressSequentially("   ");
    await expect(log.driverSend, "Send after typing spaces only (current behaviour)").toBeEnabled();
    await log.driverNote.fill("");
    await log.closeShareCard();
    expect(smsAttempts(), "no text was sent").toBe(0);
  });

  test("ASAP-LOG-022: A search that matches no rider hides every log card @regression @negative @manager @prod", async (
    { page, asapDashboardPage: dash, asapLogPage: log }
  ) => {
    test.fail(true, "Same known bug as ASAP-LOG-008: the search never hides Completed cards. When this passes, delete this line.");
    await noSms(page);
    await openLog(dash, "completed");
    await requireCards(log);
    await dash.search(`zz-no-such-rider-${Date.now()}`);
    await expect(log.cards).toHaveCount(0);
    await expect(page.locator(".no-dispatch-found")).toBeVisible();
  });

  test("ASAP-LOG-023: A rider without a phone shows '--' in the menu and an empty number in the dialog @regression @negative @manager @prod", async (
    { page, asapDashboardPage: dash, asapLogPage: log }
  ) => {
    await noSms(page);
    await openLog(dash, "completed");
    await requireCards(log);
    const index = await log.cards.evaluateAll((els) =>
      els.findIndex((el) => el.querySelector("[data-target='#view-phone-modal']")?.getAttribute("data-phone") === "")
    );
    test.skip(index < 0, "Every rider in the log has a phone");
    const card = log.cards.nth(index);
    const menu = await log.openMenu(card);
    const phoneItem = menu.locator("a[data-target='#view-phone-modal']");
    await expect(phoneItem.locator(".txt")).toHaveText("--");

    // Current behaviour (UX finding): the dialog opens with an empty number and a bare tel: link
    await phoneItem.click();
    await expect(log.phoneModal).toBeVisible();
    await expect(log.phoneModalLink).toHaveText("");
    await expect(log.phoneModalLink).toHaveAttribute("href", "tel:");
    await log.phoneModalClose.first().click();
    await expect(log.phoneModal).toBeHidden();
  });

  // ------------------------------------------------------------------ edge

  test("ASAP-LOG-040: A long rider name fits its card without pushing the menu off @regression @edge @manager @prod", async (
    { page, asapDashboardPage: dash, asapLogPage: log }
  ) => {
    await noSms(page);
    await openLog(dash, "completed");
    await requireCards(log);
    const cards = await log.cardData();
    const longest = cards.reduce((a, b) => (b.name.length > a.name.length ? b : a));
    test.skip(longest.name.length < 30, `Longest rider name has ${longest.name.length} characters; need 30+`);
    const card = log.list.locator(`#${longest.id}`);
    await card.scrollIntoViewIfNeeded();
    const box = await card.boundingBox();
    const menu = await log.card(card).menuButton.boundingBox();
    const name = await log.card(card).riderName.boundingBox();
    expect(box && menu && name, "card, menu and name are laid out").toBeTruthy();
    expect(menu!.x + menu!.width, "menu button inside the card").toBeLessThanOrEqual(box!.x + box!.width + 1);
    expect(name!.x + name!.width, "name inside the card").toBeLessThanOrEqual(box!.x + box!.width + 1);
    await expect(log.card(card).menuButton).toBeVisible();
  });

  test("ASAP-LOG-041: Switching tabs keeps the chosen sort and the card count @regression @edge @manager @prod", async (
    { page, asapDashboardPage: dash, asapLogPage: log }
  ) => {
    await noSms(page);
    await openLog(dash, "completed");
    await requireCards(log, 2);
    const before = await log.cardData();
    try {
      await log.sortBy("oldest");
      await dash.selectTab("progress");
      await dash.selectTab("completed");
      await expect(log.sortLabel).toHaveAttribute("data-sort", "1");
      const after = await log.cardData();
      expect(after.length).toBe(before.length);
      expect(after[0].key, "still oldest first").toBe(Math.max(...after.map((c) => c.key)));
    } finally {
      await log.sortBy("latest");
    }
  });
});

// =====================================================================================
// Staging @crud: a rejected request in the log
// =====================================================================================

test.describe("ASAP dispatch log: a rejected request (staging) @asap-mode @manager @crud", () => {
  test.beforeEach(async ({ page, asapDashboardPage: dash }) => {
    test.skip(env !== "staging", "Creates real requests: staging only");
    test.slow();
    await noSms(page);
    await dash.goto(baseUrl);
    await dash.expectLoaded();
    await dash.selectTab("new");
  });

  test.afterEach(async ({ context }) => {
    await context.clearCookies();
  });

  test("ASAP-LOG-050: A rejected request tops Completed with its name, guests, stops, note, reason and 'Rejected by Operator' @regression @manager @crud", async (
    { page, asapDashboardPage: dash, liveCreateFormPage: form, asapLogPage: log, createdRequests },
    testInfo
  ) => {
    // 50 characters with quotes, an ampersand and accents
    const name = `${uniqueRiderName(testInfo.workerIndex)} O'Brien & José "Ž"`.padEnd(50, "x").slice(0, 50);
    const note = `Gate 3 & "lobby" - José's bags`;
    // No "&" here: see ASAP-LOG-051
    const reason = `Rider's plan changed, "José" left`;
    const { card, pickup, dropoff } = await createQueuedRequest(dash, form, createdRequests, testInfo.workerIndex, {
      name,
      riders: 2,
      note,
    });
    await dash.rejectRequest(card, reason);
    const rejectedAt = nowMinutesIn(ORG_TIMEZONE);

    await dash.selectTab("completed");
    const logCard = log.cardNamed(name);
    await expect(logCard).toHaveCount(1, { timeout: 30_000 });
    const parts = log.card(logCard);

    await test.step("Latest puts it first (after any newer test requests)", async () => {
      await log.sortBy("latest");
      const all = await log.cardData();
      const at = all.findIndex((c) => c.name === name);
      // Only other workers' test requests (finished after ours) may come before it
      expect(all.slice(0, at).every((c) => c.name.startsWith(`${ASAP_RIDER_PREFIX}-`)), `cards above ours: ${at}`).toBe(true);
    });

    await test.step("the card shows what was entered", async () => {
      await expect(parts.riderName).toHaveText(name);
      await expect(parts.guestCount).toHaveText(/^\s*2 Guests\s*$/);
      await expect(parts.status).toHaveText(/^\s*Rejected by Operator at (0?[1-9]|1[0-2]):[0-5]\d [AP]M\s*$/);
      const minutes = minutesOf((await parts.status.innerText()).trim());
      const diff = Math.min(Math.abs(minutes - rejectedAt), 1440 - Math.abs(minutes - rejectedAt));
      expect(diff, `status time is now in ${ORG_TIMEZONE} (±5 min)`).toBeLessThanOrEqual(5);
      await expect(parts.statusIcon).toHaveAttribute("src", /ic_canceled\.svg$/);
      await expect(parts.driverName).toHaveText(/^\s*--\s*$/);
      await expect(parts.reasonCard).toBeVisible();
      await expect(parts.reasonText).toHaveText(reason);
    });

    await test.step("opened: the stops and the note", async () => {
      await log.expand(logCard);
      await expect(parts.pickupName).toHaveText(pickup);
      await expect(parts.dropoffName).toHaveText(dropoff);
      await expect(parts.notes).toHaveText(note);
      await log.collapse(logCard);
    });

    await test.step("its menu shows no phone", async () => {
      const menu = await log.openMenu(logCard);
      await expect(menu.locator("a[data-target='#view-phone-modal'] .txt")).toHaveText("--");
      await page.keyboard.press("Escape");
      await log.card(logCard).menuButton.click(); // the popover toggles
    });

    await test.step("Oldest puts it last (before any newer test requests)", async () => {
      try {
        await log.sortBy("oldest");
        const all = await log.cardData();
        const at = all.findIndex((c) => c.name === name);
        expect(all.slice(at + 1).every((c) => c.name.startsWith(`${ASAP_RIDER_PREFIX}-`)), `cards below ours: ${all.length - at - 1}`).toBe(true);
      } finally {
        await log.sortBy("latest");
      }
    });

    await test.step("same after a reload (server-rendered card)", async () => {
      await page.reload({ waitUntil: "commit" });
      await page.waitForLoadState("domcontentloaded");
      await dash.expectLoaded();
      await dash.selectTab("completed");
      const reloaded = log.card(log.cardNamed(name));
      await expect(reloaded.riderName).toHaveText(name);
      await expect(reloaded.reasonText).toHaveText(reason);
      await expect(reloaded.status).toHaveText(/^\s*Rejected by Operator at /);
    });
  });

  test("ASAP-LOG-051: A reject reason with '&' and '+' is kept whole @regression @edge @manager @crud", async (
    { asapDashboardPage: dash, liveCreateFormPage: form, asapLogPage: log, createdRequests },
    testInfo
  ) => {
    test.fail(
      true,
      "Known bug (2026-12-05): the reject handler (pbx-old.js, .confirmActionReject) builds the POST body by string " +
        "concatenation without encoding, so the reason is cut at '&' and '+' turns into a space. " +
        "When this passes, delete this test.fail line."
    );
    const reason = "Gate 2 & lobby + bags";
    const { name, card } = await createQueuedRequest(dash, form, createdRequests, testInfo.workerIndex);
    await dash.rejectRequest(card, reason);
    await dash.selectTab("completed");
    const logCard = log.cardNamed(name);
    await expect(logCard).toHaveCount(1, { timeout: 30_000 });
    await expect(log.card(logCard).reasonText).toHaveText(reason);
  });
});
