import { Page, Route } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-live-fixtures";
import { getBaseUrl } from "./fixtures/pickme-test-data";
import { ensurePickmeAuth } from "./fixtures/pickme-auth";
import { TIMEOUTS } from "../../constants";
import { FrPickmeRequestsPopup } from "../../pages/FRPickMe/fr-pickme-requests.page";
import { FrDashboardPage } from "../../pages/FRPickMe/fr-dashboard.page";

/**
 * Pick Me races on the operator side (plan PM-ASG-008, PM-ASG-005):
 * - two dashboard users assign the SAME request to different drivers at the
 *   same moment: the driver server must let exactly one win and the other
 *   screen must say why;
 * - the operator confirms "Reject request" after a driver already accepted:
 *   the decline must be refused and the card must show the driver.
 *
 * - The Operator acts in the test's page; the Manager in a second browser
 *   context (two real users of the org).
 * - ASG-008 holds both pages' pickme-action calls until both have been sent
 *   and then lets them through together, so both pass the page's own re-read
 *   and the server decides (otherwise the second click would only meet the
 *   page re-read, which PM-ASG-004 already covers).
 * - Staging only, @crud, serial; live requests with the team test phone.
 */

test.use({ pickmeRole: "operator" });
test.describe.configure({ mode: "serial", timeout: 240_000 });

const PICKME_ACTION = /\/driver\/api\/v1\/pickme-action\b/;

/** Holds each page's pickme-action until `count` of them are waiting (or 30 s pass), then releases them all. */
function actionBarrier(count: number) {
  const waiting: Route[] = [];
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const timer = setTimeout(() => release(), 30_000);
  return {
    async hold(route: Route) {
      waiting.push(route);
      if (waiting.length >= count) {
        clearTimeout(timer);
        release();
      }
      await released;
      await route.continue();
    },
    held: () => waiting.length,
  };
}

/** The JSON of the next pickme-action answer on a page. */
function nextAction(page: Page): Promise<{ code?: number; message?: string }> {
  return page
    .waitForResponse((r) => r.request().method() === "POST" && PICKME_ACTION.test(r.url()), { timeout: TIMEOUTS.NAVIGATION })
    .then((r) => r.json());
}

/** pickmeMoveShuttle answer (TMSLive Dashboard::pickmeMoveShuttle). */
type ShuttleMove = { status: boolean; moved: boolean; route_id: number; old_route_id: number; serial_no: string; tracker_id: number | null; message?: string };

/** Every toast a page shows, kept outside the page so a reload (after a route move) doesn't lose it. */
async function toastLog(page: Page): Promise<string[]> {
  const seen: string[] = [];
  await page.exposeFunction("__pmToastSeen", (entry: string) => {
    if (seen.at(-1) !== entry) seen.push(entry);
  });
  const watch = () => {
    const w = window as unknown as { __pmToastWatch?: boolean; __pmToastSeen: (e: string) => void };
    const el = document.getElementById("toastNotification");
    if (!el || w.__pmToastWatch) return;
    w.__pmToastWatch = true;
    new MutationObserver(() => {
      if (!el.classList.contains("show")) return;
      w.__pmToastSeen(`${el.querySelector(".toast-title")?.textContent ?? ""} | ${el.querySelector(".toast-message")?.textContent ?? ""}`);
    }).observe(el, { attributes: true, attributeFilter: ["class"], childList: true, subtree: true, characterData: true });
  };
  // Later loads (a route move reloads the dashboard) and the page already open.
  await page.addInitScript(`{ const watch = ${watch.toString()}; if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", watch); else watch(); }`);
  await page.evaluate(watch);
  return seen;
}

/**
 * Cleanup: move a shuttle back to `move.old_route_id` through the dashboard's
 * own route change (dashboard.js edit_tracker → changeShuttleData
 * assigntracker), using the shuttle card's hidden fields on a fresh dashboard.
 */
async function moveShuttleBack(page: Page, move: ShuttleMove): Promise<{ code?: string | number; message?: string }> {
  await new FrDashboardPage(page).goto(getBaseUrl());
  return page.evaluate(async ({ routeId, serialNo }) => {
    const serial = Array.from(document.querySelectorAll<HTMLInputElement>('input[id^="serial_no"]')).find((i) => i.value === serialNo);
    if (!serial) return { code: "no-card", message: `no shuttle card with serial ${serialNo}` };
    const key = serial.id.slice("serial_no".length);
    const value = (id: string) => (document.getElementById(id + key) as HTMLInputElement | null)?.value ?? "";
    const w = window as unknown as { base_url: string; csrfToken?: string; socket?: { emit: (e: string, d: unknown) => void } };
    const data = { routeid: String(routeId), trackerid: key, shuttle_id: value("shuttle_id"), vin_no: value("vin_no"), serial_no: serialNo };
    const response = await fetch(`${w.base_url}web/dashboard/changeShuttleData`, {
      method: "POST",
      headers: { "X-Requested-With": "XMLHttpRequest" },
      body: new URLSearchParams({ action: "assigntracker", data: JSON.stringify(data), batch: "false", csrf_token: w.csrfToken ?? "" }),
    });
    const text = await response.text();
    let answer: { code?: string | number; message?: string };
    try {
      answer = JSON.parse(text);
    } catch {
      return { code: response.status, message: text.slice(0, 200) };
    }
    if (String(answer.code) === "200") w.socket?.emit("changeRoute", { routeid: routeId, trackerid: Number(key), serial_no: serialNo });
    return answer;
  }, { routeId: move.old_route_id, serialNo: move.serial_no });
}

test.describe("Pick Me — two people act on the same request @fr-pickme @operator @crud @e2e", () => {
  test.beforeEach(async ({ frDashboardPage }) => {
    await frDashboardPage.goto(getBaseUrl());
  });

  test("PM-ASG-008: the Operator and the Manager assign the same request to different drivers at the same moment → exactly one assign wins; the other screen shows \"Cannot assign\" with the reason; both end on the winner @regression @negative", async ({
    page,
    browser,
    seedRequest,
    pickmeRider,
    pickmeDrivers,
    pickmeLive,
    requestsPopup: operatorPopup,
  }) => {
    const [driverA, driverB] = pickmeDrivers;
    await test.step("both drivers pick a shuttle, so both are assignable (driver API)", async () => {
      await driverA.holdShuttle();
      await driverB.holdShuttle();
    });

    const managerContext = await browser.newContext({ storageState: await ensurePickmeAuth(browser, "manager"), ignoreHTTPSErrors: true });
    const moves: { page: Page; move: ShuttleMove }[] = [];
    try {
      const managerPage = await managerContext.newPage();
      const operatorToasts = await toastLog(page);
      const managerToasts = await toastLog(managerPage);
      await new FrDashboardPage(managerPage).goto(getBaseUrl());
      const managerPopup = new FrPickmeRequestsPopup(managerPage);
      const sides = [
        { name: "Operator", page, popup: operatorPopup, driver: driverA, toasts: operatorToasts },
        { name: "Manager", page: managerPage, popup: managerPopup, driver: driverB, toasts: managerToasts },
      ];

      const uid = await seedRequest("QA PM Race Two");
      const barrier = actionBarrier(2);
      for (const side of sides) await side.page.route(PICKME_ACTION, (route) => barrier.hold(route));

      const needsMove = await test.step("both open Assign on the request and pick a different driver", async () => {
        for (const side of sides) await side.popup.openAndFind(uid);
        const flags: boolean[] = [];
        for (const side of sides) {
          await side.popup.openAssign(uid);
          const row = side.popup.driverRow(side.driver.account.name);
          await row.click();
          // AUTOFR has one shuttle on the Pick Me route: the driver on the other shuttle is moved on assign.
          flags.push(/route changes on assign/.test((await row.textContent()) ?? ""));
        }
        return flags;
      });

      const [operatorAnswer, managerAnswer] = await test.step("both press ASSIGN (the page that moves a shuttle confirms \"Change & assign\"); the two assigns reach the driver server together", async () => {
        const answers = Promise.all(sides.map((side) => nextAction(side.page)));
        await Promise.all(sides.map((side) => side.popup.assignConfirmButton.click()));
        for (const [i, side] of sides.entries()) {
          if (!needsMove[i]) continue;
          const dialog = side.page.getByRole("alertdialog", { name: /^Change .+'s route\?$/ });
          await expect(dialog).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
          const moved = side.page.waitForResponse((r) => /\/web\/dashboard\/pickmeMoveShuttle\b/.test(r.url()), { timeout: TIMEOUTS.NAVIGATION });
          await dialog.getByRole("button", { name: "Change & assign" }).click();
          const move = (await (await moved).json()) as ShuttleMove;
          expect(move.status, `route move: ${JSON.stringify(move)}`).toBe(true);
          if (move.moved) moves.push({ page: side.page, move });
        }
        const result = await answers;
        expect(barrier.held(), "both assigns were sent (each page's re-read saw the request pending)").toBe(2);
        return result;
      });

      const answers = [operatorAnswer, managerAnswer];
      await test.step("exactly one assign wins; the other is refused with a reason", async () => {
        expect(answers.filter((a) => a.code === 200), `answers: operator ${JSON.stringify(operatorAnswer)}, manager ${JSON.stringify(managerAnswer)}`).toHaveLength(1);
        expect(answers.find((a) => a.code !== 200)?.message ?? "", "the refusal says why").toMatch(/\S/);
      });

      const winnerIndex = operatorAnswer.code === 200 ? 0 : 1;
      const win = sides[winnerIndex]!;
      const lose = sides[1 - winnerIndex]!;
      const loserMessage = answers[1 - winnerIndex]!.message;

      await test.step(`the winner's screen (${win.name}) confirms; the other (${lose.name}) shows "Cannot assign" with the server's reason`, async () => {
        const winText = needsMove[winnerIndex] ? "The shuttle moved to this route and the request has been assigned." : "The request has been assigned.";
        const loseText = needsMove[1 - winnerIndex] ? `The route was changed, but: ${loserMessage}` : loserMessage;
        await expect.poll(() => win.toasts).toContain(`Driver Assigned | ${winText}`);
        await expect.poll(() => lose.toasts).toContain(`Cannot assign | ${loseText}`);
      });

      await test.step("the rider and the drivers agree on the winner", async () => {
        expect((await pickmeRider.read(uid)).response.status).toBe("accepted");
        expect((await win.driver.findRequest(pickmeLive.route.id, uid))?.accepted_by_me).toBe(true);
        expect((await lose.driver.findRequest(pickmeLive.route.id, uid))?.accepted_by_me ?? false).toBe(false);
      });

      await test.step("both screens (reloaded) show the card accepted by the winner", async () => {
        for (const side of sides) {
          await side.page.unroute(PICKME_ACTION);
          // The page that moved a shuttle reloads itself ~1.8 s after the assign (pickmeMoveShuttle):
          // a goto that this reload interrupts is simply tried again.
          await expect(async () => {
            await new FrDashboardPage(side.page).goto(getBaseUrl());
          }).toPass({ timeout: 2 * TIMEOUTS.NAVIGATION, intervals: [2_000] });
          const card = await side.popup.openAndFind(uid);
          await expect(card).toHaveAttribute("data-status", "accepted", { timeout: TIMEOUTS.NAVIGATION });
          await expect(card.locator(".pmn-driver")).toHaveText(win.driver.account.name);
        }
      });
    } finally {
      // Put every moved shuttle back on its own route, the way the dashboard's route change does.
      const failed: string[] = [];
      for (const { page: movedPage, move } of moves) {
        const back = await moveShuttleBack(movedPage, move).catch((e: Error) => ({ code: "error", message: e.message }));
        if (String(back.code) !== "200") failed.push(`${move.serial_no} → route ${move.old_route_id}: ${JSON.stringify(back)}`);
      }
      await managerContext.close();
      expect(failed, "moved shuttles put back on their own route").toEqual([]);
    }
  });

  test("PM-ASG-005: the operator confirms \"Reject request\" after a driver already accepted → the decline is refused (\"Cannot reject\" with the reason); the card shows the driver; the rider stays accepted @regression @negative", async ({
    page,
    seedRequest,
    pickmeRider,
    pickmeDrivers,
    pickmeLive,
    requestsPopup: popup,
  }) => {
    const [driver] = pickmeDrivers;
    const uid = await seedRequest("QA PM Late Reject");
    const card = await popup.openAndFind(uid);
    const toasts = await popup.recordToasts();

    await test.step("the operator opens \"Reject this request?\"", async () => {
      await popup.openReject(uid);
      await expect(popup.confirmDialog.getByRole("heading")).toHaveText("Reject this request?");
    });

    await test.step("meanwhile the driver accepts it (driver API)", async () => {
      const accepted = await driver.accept(uid);
      expect(accepted.code, accepted.message).toBe(200);
    });

    const answer = await test.step("the operator confirms Reject request: the driver server refuses", async () => {
      const action = nextAction(page);
      await popup.confirmDialog.getByRole("button", { name: "Reject request" }).click();
      return action;
    });
    expect(answer.code, `decline after accept: ${JSON.stringify(answer)}`).not.toBe(200);

    await test.step("the operator reads why, and the card shows the driver", async () => {
      await expect.poll(toasts).toContain(`Cannot reject | ${answer.message}`);
      await expect(card).toHaveAttribute("data-status", "accepted", { timeout: TIMEOUTS.NAVIGATION });
      await expect(card.locator(".pmn-driver")).toHaveText(driver.account.name);
    });

    await test.step("the rider still reads accepted; the driver still has it", async () => {
      expect((await pickmeRider.read(uid)).response.status).toBe("accepted");
      expect((await driver.findRequest(pickmeLive.route.id, uid))?.accepted_by_me).toBe(true);
    });
  });
});
