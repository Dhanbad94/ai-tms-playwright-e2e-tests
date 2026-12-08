import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-live-fixtures";
import { envName, getBaseUrl, PICKME_ORG, PICKME_PERSISTENT_SCHEDULE, PICKME_RIDER_HOSTS } from "./fixtures/pickme-test-data";
import { TIMEOUTS } from "../../constants";
import { noPhonePlaceholder, type PickmeCreateRoute } from "../../pages/FRPickMe";

/**
 * Pick Me, rider names the JSON rider API can't express (plan PM-BELL-010, the
 * part pickme-requests-crud.spec.ts leaves out): bytes that are not valid UTF-8
 * and a 4-byte character (emoji). The staging fix this guards: TMSLive's
 * Pick Me JSON (Dashboard::pickmeJson) encodes with JSON_INVALID_UTF8_SUBSTITUTE,
 * so one bad name can't empty the operator's request list.
 *
 * - The request body is sent as raw bytes (a JSON string can't hold invalid
 *   UTF-8), with a guest rider token, the way Rider-Web calls the API. One
 *   guest rider per case: a rider's second create returns its open request
 *   (same uid, the new name ignored). So this
 *   spec does its own guest login and calls instead of PickmeRiderApi (whose
 *   create() takes an object).
 * - Whatever the rider API answers (accepted, cleaned or refused), the operator's
 *   request list must stay valid JSON with status true, and an accepted request
 *   must show its card in the bell with the name as stored ("stored names").
 * - Route 2499, its first on-demand stop, no phone (nobody is texted), no driver.
 *   Every request is cancelled by its rider and read back.
 * - Staging only, @crud, one worker. While it runs, a broken encoding would also
 *   break other sessions' dashboards, so each request lives about a minute.
 */

const baseUrl = getBaseUrl();
const ROUTE = PICKME_PERSISTENT_SCHEDULE.routeId;
const API = `${PICKME_RIDER_HOSTS.api}/rider/api/v3`;
const NOTE = "QA-PM name encoding test (no phone), cancelled by the test";
const CLOSED = ["cancelled", "canceled", "rejected", "expired", "completed", "no_show"];

/** The cases: a label and the name's bytes. */
const CASES: { label: string; name: Buffer }[] = [
  { label: "invalid UTF-8 bytes", name: Buffer.concat([Buffer.from("QA PM Bad "), Buffer.from([0xc3, 0x28]), Buffer.from(" Byte "), Buffer.from([0xff])]) },
  { label: "a 4-byte character (emoji)", name: Buffer.from("QA PM Emoji \u{1F600}", "utf8") },
];

type Created = { label: string; uid: string; ownerKey: string; headers: Record<string, string> };

test.use({ pickmeRequired: true, pickmeRole: "operator" });
test.describe.configure({ mode: "serial", retries: 0, timeout: 5 * 60 * 1000 });

test.describe("Pick Me — rider names the JSON API can't express @fr-pickme @operator @crud", () => {
  test.skip(envName() !== "staging", "Creates Pick Me requests: staging only");

  let context: APIRequestContext | undefined;
  let created: Created[] = [];
  let route: PickmeCreateRoute | undefined;

  /** A fresh guest rider (own device id): the rider API keeps one open request per rider and answers a second create with the first one. */
  const guestHeaders = async (): Promise<Record<string, string>> => {
    const org = PICKME_ORG.trackingId.toLowerCase();
    const guest = await context!.post(`${PICKME_RIDER_HOSTS.ride}/api/auth/guest`, {
      data: { device_id: `pw-pmutf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, orgId: org, forceRemint: false, device_name: "Playwright", device_model: "" },
      timeout: TIMEOUTS.NAVIGATION,
    });
    const token = ((await guest.json().catch(() => ({}))) as { response?: { token?: string } }).response?.token;
    expect(token, "a guest rider token").toBeTruthy();
    return { "Content-Type": "application/json", "token-id": org, Authorization: `Bearer ${token}` };
  };

  const read = async (c: Created) =>
    (await (await context!.get(`${API}/pick-me-request/${c.uid}`, { headers: { ...c.headers, "x-pickme-key": c.ownerKey }, timeout: TIMEOUTS.NAVIGATION })).json().catch(() => ({}))) as {
      response?: { status?: string };
    };

  test.beforeEach(async ({ pickmeApi, playwright }) => {
    created = [];
    route = ((await pickmeApi.createOptions()).data?.routes ?? []).find((r) => r.route_id === ROUTE);
    test.skip(!route?.stops.length, `Route ${ROUTE} has no on-demand stop`);
    const open = await pickmeApi.availability(ROUTE);
    test.skip(!open.data?.open, `Route ${ROUTE} takes no requests now: ${JSON.stringify(open.data)}`);
    context = await playwright.request.newContext();
  });

  test.afterEach(async ({ pickmeApi }, testInfo) => {
    const open: string[] = [];
    for (const c of created) {
      let status = String((await read(c)).response?.status ?? "");
      if (!CLOSED.includes(status)) {
        await context!.post(`${API}/pick-me-request/${c.uid}/cancel`, { data: {}, headers: { ...c.headers, "x-pickme-key": c.ownerKey }, timeout: TIMEOUTS.NAVIGATION });
        status = String((await read(c)).response?.status ?? "");
      }
      if (!CLOSED.includes(status)) open.push(`${c.uid} (${status})`);
    }
    const uids = created.map((c) => c.uid);
    if (uids.length) {
      const left = ((await pickmeApi.requests()).data.today as Record<string, unknown>[]).filter((r) => r.bucket === "active" && uids.includes(String(r.uid)));
      expect.soft(left, "none of ours still active").toEqual([]);
    }
    testInfo.annotations.push({ type: "cancelled", description: `${uids.length} request(s) cancelled by their rider` });
    await context?.dispose();
    if (open.length) throw new Error(`Still open after cleanup: ${open.join(", ")}`);
  });

  test("PM-BELL-010: invalid UTF-8 and a 4-byte character in a rider's name don't break the operator's request list; an accepted request shows its card @regression @edge", async ({
    page,
    frDashboardPage,
    pickmeApi,
  }, testInfo) => {
    const stop = route!.stops[0];
    const answers: Record<string, string> = {};

    await test.step("the rider API gets each name as raw bytes", async () => {
      for (const c of CASES) {
        const headers = await guestHeaders();
        const body = Buffer.concat([
          Buffer.from(`{"route_id":${ROUTE},"stop_id":${stop.stop_id},"requested_capacity":1,"rider_name":"`),
          c.name,
          Buffer.from(`","rider_phone":"${noPhonePlaceholder()}","note":"${NOTE}"}`),
        ]);
        const res = await context!.post(`${API}/pick-me-request/`, { data: body, headers, timeout: TIMEOUTS.NAVIGATION });
        const text = await res.text();
        let json: { code?: number; message?: string; response?: { uid?: string; owner_key?: string } } | null = null;
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
        expect(json, `${c.label}: the rider API answers with valid JSON (HTTP ${res.status()})`).not.toBeNull();
        answers[c.label] = `HTTP ${res.status()} code ${json!.code} "${json!.message}"`;
        if (json!.code === 200 && json!.response?.uid && json!.response.owner_key) created.push({ label: c.label, uid: json!.response.uid, ownerKey: json!.response.owner_key, headers });
      }
      testInfo.annotations.push({ type: "rider API answers", description: JSON.stringify(answers) });
      expect(new Set(created.map((c) => c.uid)).size, "one request per case (separate riders)").toBe(created.length);
    });

    await test.step("the operator's request list is still valid JSON with status true, and holds every accepted request", async () => {
      const res = await pickmeApi.raw("web/dashboard/pickmeRequests");
      const text = await res.text();
      let list: { status?: boolean; code?: string; data?: { today?: Record<string, unknown>[] } } | null = null;
      try {
        list = JSON.parse(text);
      } catch {
        list = null;
      }
      expect(list, "pickmeRequests is valid JSON").not.toBeNull();
      expect(list!.status, `pickmeRequests status (code ${list!.code})`).toBe(true);
      const rows = list!.data?.today ?? [];
      const stored: Record<string, unknown> = {};
      for (const c of created) {
        const row = rows.find((r) => String(r.uid) === c.uid);
        expect(row, `${c.label}: the request is in the operator's list`).toBeDefined();
        stored[c.label] = row?.rider_name ?? row?.name ?? null;
      }
      testInfo.annotations.push({ type: "stored names", description: JSON.stringify(stored) });
    });

    await test.step("the bell shows a card for every accepted request", async () => {
      await frDashboardPage.goto(baseUrl);
      await frDashboardPage.openRequests();
      for (const c of created) {
        const card = frDashboardPage.activeCard(c.uid);
        await expect(card, `${c.label}: its card`).toHaveCount(1, { timeout: TIMEOUTS.NAVIGATION });
        await expect(card.locator(".notification-count")).toContainText("1 rider · QA PM");
      }
      testInfo.annotations.push({ type: "cards", description: JSON.stringify(await Promise.all(created.map(async (c) => frDashboardPage.activeCard(c.uid).locator(".notification-count").innerText()))) });
      void page;
    });
  });
});
