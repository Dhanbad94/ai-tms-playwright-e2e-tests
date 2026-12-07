import type { Browser, Page } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-fixtures";
import { envName, getBaseUrl } from "./fixtures/pickme-test-data";
import { ensurePickmeAuth } from "./fixtures/pickme-auth";
import { TIMEOUTS } from "../../constants";
import { FrOperationSettingsPage } from "../../pages/FRPickMe/fr-operation-settings.page";
import type { FrOperationState } from "../../pages/FRPickMe";

/**
 * Pick Me settings on the server side (plan PM-SET-006 / 008; additions
 * PM-RBAC-004, PM-API-011): what web/Ajax/updateGlobalSettings accepts, who
 * may change it, and that quick or parallel saves end in the state the
 * manager sees.
 *
 * Server rules (TMSLive Ajax.php updateSettingWithAllChecks, 2026-12-07):
 * pickme_enabled 0 / 1, pickme_availability any / schedule, pickme_assignment
 * driver / operator; anything else "Please select a valid option." BEFORE any
 * write. value is trimmed and required, inherit 0 / 1, else "Invalid
 * request". Only a Manager (or an admin login) may save.
 *
 * - Staging only, @crud, serial, one worker. Forged posts use invalid values
 *   (refused before any write) or the CURRENT value (no change even if taken).
 *   The tests that really change a setting restore it.
 * - beforeEach records the three values; afterEach puts every one back and
 *   proves it after a fresh load ("restored" annotation), like
 *   pickme-settings-crud.spec.ts.
 * - Pick Me on this org can be "As per Route Schedule" or "Operator only" for
 *   up to a minute: don't run the rider-app Pick Me suite at the same time.
 */

const baseUrl = getBaseUrl();
const UPDATE = /\/web\/Ajax\/updateGlobalSettings\b/;

type SaveAnswer = { httpStatus: number; status?: boolean | string; message?: string };

/** POST updateGlobalSettings from a signed-in page, as fr-operation-setting.js does (inherit 1), or with the fields given. */
async function forgeSave(page: Page, fields: Record<string, string>, csrf: "page" | "none" = "page"): Promise<SaveAnswer> {
  return page.evaluate(
    async ({ fields, csrf }) => {
      const w = window as unknown as { csrfToken?: string; base_url: string };
      const form = new URLSearchParams(fields);
      if (csrf === "page") form.set("csrf_token", w.csrfToken ?? "");
      const res = await fetch(`${w.base_url}web/Ajax/updateGlobalSettings`, {
        method: "POST",
        body: form,
        headers: { "X-Requested-With": "XMLHttpRequest" },
        redirect: "manual",
      });
      const text = await res.text();
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(text);
      } catch {
        body = { message: text.slice(0, 120) };
      }
      return { httpStatus: res.status, ...body };
    },
    { fields, csrf },
  );
}

/** A second signed-in page of the same role, on its own context. */
async function secondPage(browser: Browser, role: "manager" | "operator"): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({ storageState: await ensurePickmeAuth(browser, role), ignoreHTTPSErrors: true });
  const page = await context.newPage();
  return { page, close: () => context.close() };
}

let baseline: FrOperationState | undefined;

test.describe("Pick Me settings: server rules, roles and parallel saves (writes, staging only) @fr-pickme @manager @crud", () => {
  test.use({ pickmeRequired: false });
  test.describe.configure({ mode: "serial", retries: 0, timeout: 6 * 60 * 1000 });
  test.skip(envName() !== "staging", "Changes Pick Me settings: staging only");

  test.beforeEach(async ({ frSettingsPage }, testInfo) => {
    baseline = undefined;
    await frSettingsPage.goto(baseUrl);
    const state = await frSettingsPage.readState();
    test.skip(!state.isFixedRoute, "The org is not in Fixed Route mode");
    test.skip(!state.pickmeEnabled, "Pick Me Requests is off: the availability and assignment radios are hidden");
    baseline = state;
    testInfo.annotations.push({ type: "baseline", description: JSON.stringify(state) });
  });

  test.afterEach(async ({ frSettingsPage }, testInfo) => {
    const before = baseline;
    baseline = undefined;
    if (!before) return;
    const errors: string[] = [];
    const restore = async (what: string, fn: () => Promise<void>) => {
      try {
        await fn();
      } catch (error) {
        errors.push(`${what}: ${(error as Error).message.split("\n")[0]}`);
      }
    };
    await restore("reload", () => frSettingsPage.goto(baseUrl));
    await restore("Pick Me Requests", () => frSettingsPage.setPickmeEnabled(before.pickmeEnabled));
    await restore("Request availability", () => frSettingsPage.setAvailability(before.availability as "any" | "schedule"));
    await restore("Driver Assignment", () => frSettingsPage.setAssignment(before.assignment as "driver" | "operator"));
    await test.step("proof: the values before the test are back (fresh load)", async () => {
      await frSettingsPage.goto(baseUrl);
      const now = await frSettingsPage.readState();
      expect.soft(now, "Operation Settings restored").toEqual(before);
      testInfo.annotations.push({ type: "restored", description: JSON.stringify(now) });
    });
    if (errors.length) throw new Error(`Restore failed: ${errors.join("; ")}`);
  });

  test("PM-SET-006: the server refuses values outside each setting's options (and a missing value or a bad inherit) and changes nothing @regression @negative", async ({
    page,
    frSettingsPage,
  }) => {
    const invalid: [string, string][] = [
      ["pickme_enabled", "2"],
      ["pickme_enabled", "yes"],
      ["pickme_enabled", "-1"],
      ["pickme_enabled", "1.0"],
      ["pickme_availability", "always"],
      ["pickme_availability", "ANY"],
      ["pickme_availability", "any;schedule"],
      ["pickme_assignment", "admin"],
      ["pickme_assignment", "Driver"],
    ];
    for (const [key, value] of invalid) {
      await test.step(`${key} = "${value}"`, async () => {
        expect(await forgeSave(page, { key, value, inherit: "1" })).toMatchObject({ status: false, message: "Please select a valid option." });
      });
    }
    await test.step("no value / inherit 2 → Invalid request", async () => {
      expect(await forgeSave(page, { key: "pickme_availability", inherit: "1" })).toMatchObject({ status: false, message: "Invalid request" });
      expect(await forgeSave(page, { key: "pickme_availability", value: baseline!.availability, inherit: "2" })).toMatchObject({
        status: false,
        message: "Invalid request",
      });
    });
    await test.step("edge: the current value with spaces around it is trimmed and taken (no change)", async () => {
      expect(await forgeSave(page, { key: "pickme_availability", value: ` ${baseline!.availability} `, inherit: "1" })).toMatchObject({ status: true });
    });
    await test.step("nothing changed (fresh load)", async () => {
      await frSettingsPage.goto(baseUrl);
      expect(await frSettingsPage.readState()).toEqual(baseline);
    });
  });

  test("PM-RBAC-004: an Operator can't change Pick Me settings, even with a hand-made save @regression @negative @security", async ({ browser, frSettingsPage }) => {
    const operator = await secondPage(browser, "operator");
    try {
      await operator.page.goto(`${baseUrl.replace(/\/$/, "")}/dashboard`, { waitUntil: "commit" });
      await operator.page.waitForFunction(
        () => document.readyState !== "loading" && typeof (window as unknown as { jQuery?: unknown }).jQuery === "function",
        undefined,
        { timeout: TIMEOUTS.NAVIGATION * 2 },
      );
      const changes: [string, string][] = [
        ["pickme_availability", baseline!.availability === "any" ? "schedule" : "any"],
        ["pickme_assignment", baseline!.assignment === "driver" ? "operator" : "driver"],
        ["pickme_enabled", "0"],
      ];
      for (const [key, value] of changes) {
        await test.step(`${key} → ${value}`, async () => {
          expect(await forgeSave(operator.page, { key, value, inherit: "1" })).toMatchObject({
            status: false,
            message: "Cannot perform this operation please contact TrackMyShuttle Admin",
          });
        });
      }
    } finally {
      await operator.close();
    }
    await frSettingsPage.goto(baseUrl);
    expect(await frSettingsPage.readState(), "the Manager still sees the same values").toEqual(baseline);
  });

  test("PM-API-011: a settings save without the page's CSRF token is refused @regression @negative @security", async ({ page }) => {
    test.fail(
      true,
      "Known bug (2026-12-07, staging): web/Ajax/updateGlobalSettings saves without a csrf_token (same gap as PM-API-006, roadmap f306d5b7). " +
        "When this passes, delete this test.fail line."
    );
    // The CURRENT value: even when the save is taken, nothing changes
    const answer = await forgeSave(page, { key: "pickme_availability", value: baseline!.availability, inherit: "1" }, "none");
    expect(answer.status, `answered ${JSON.stringify(answer)}`).not.toBe(true);
    expect(answer.httpStatus).toBe(403);
  });

  test("PM-SET-008: three quick clicks on Request availability end on the last one, on the server and after a reload @regression @edge", async ({ page, frSettingsPage }) => {
    const other = baseline!.availability === "any" ? "schedule" : "any";
    const sequence = [other, baseline!.availability, other] as const;
    const answers: string[] = [];
    page.on("response", async (response) => {
      if (!UPDATE.test(response.url())) return;
      const key = new URLSearchParams(response.request().postData() || "").get("key");
      if (key === "pickme_availability") answers.push(JSON.stringify(await response.json().catch(() => ({}))));
    });
    for (const value of sequence) {
      // No wait between the clicks: each one posts at once
      await (value === "any" ? frSettingsPage.anyTimeRadio : frSettingsPage.perScheduleRadio).check({ force: true });
    }
    await expect.poll(() => answers.length, { timeout: TIMEOUTS.NAVIGATION, message: "three saves answered" }).toBe(3);
    expect(answers.every((a) => a.includes('"status":true')), answers.join(" | ")).toBe(true);
    await expect(frSettingsPage.saveState).toHaveText("All changes saved");
    await frSettingsPage.goto(baseUrl);
    expect((await frSettingsPage.readState()).availability, "after a reload: the last click").toBe(other);
  });

  test("PM-SET-008: two Manager tabs saving different settings keep both; a stale tab doesn't put back the value it shows @regression @edge", async ({
    browser,
    frSettingsPage,
  }) => {
    const otherAvailability = baseline!.availability === "any" ? "schedule" : "any";
    const otherAssignment = baseline!.assignment === "driver" ? "operator" : "driver";
    const tabB = await secondPage(browser, "manager");
    try {
      const settingsB = new FrOperationSettingsPage(tabB.page);
      await settingsB.goto(baseUrl);
      expect(await settingsB.readState(), "tab B opened on the same values").toEqual(baseline);

      await test.step("tab A changes Request availability", async () => {
        await frSettingsPage.setAvailability(otherAvailability);
      });
      await test.step("tab B, still showing the old availability, changes Driver Assignment", async () => {
        expect((await settingsB.readState()).availability, "tab B is stale").toBe(baseline!.availability);
        await settingsB.setAssignment(otherAssignment);
      });
      await test.step("both changes stay: a fresh load in either tab shows both", async () => {
        for (const settings of [frSettingsPage, settingsB]) {
          await settings.goto(baseUrl);
          expect(await settings.readState()).toMatchObject({ availability: otherAvailability, assignment: otherAssignment });
        }
      });
    } finally {
      await tabB.close();
    }
  });
});
