import type { Page } from "@playwright/test";
import { TIMEOUTS } from "../../constants";

/**
 * PM-BELL-009: the bell's list answers with FAKE pending requests of chosen
 * ages, built on a real row so the cards have the server's real shape.
 * Everything happens in the browser (route.fulfill); nothing is saved.
 *
 * The rule under test (pickup-notification.js pickmeSince / pickmeMetaHtml):
 * under 1 min "Just now"; under 60 min "Waiting N min"; then "Waiting H h" or
 * "Waiting H h M min"; from 24 h the request's display_time instead. The card
 * gets the `pmn-late` class from 10 minutes.
 */

export type FakeWait = { label: string; ageSeconds: number };

export const FAKE_WAIT_BASE_ID = 990001000;
export const FAKE_WAIT_DISPLAY_TIME = "QA display time";

export function fakeWaitUid(index: number): string {
  return `01QAPMWAITMOCK${String(index).padStart(12, "0")}`;
}

/** Install before the page loads. Returns false from `usable()` when there was no row to copy. */
export async function mockWaitingRequests(page: Page, waits: FakeWait[]): Promise<{ usable: () => boolean }> {
  let usable = true;
  await page.route(/\/web\/dashboard\/pickmeRequests\b/, async (route) => {
    const response = await route.fetch({ timeout: TIMEOUTS.NAVIGATION });
    const body = (await response.json()) as { status: boolean; data?: { today?: Record<string, unknown>[]; history?: Record<string, unknown>[] } };
    const template = body.data?.history?.[0] ?? body.data?.today?.[0];
    if (!body.status || !template) {
      usable = false;
      return route.fulfill({ response, json: body });
    }
    const now = Math.floor(Date.now() / 1000);
    const fakes = waits.map((wait, index) => ({
      ...template,
      id: FAKE_WAIT_BASE_ID + index,
      uid: fakeWaitUid(index),
      bucket: "active",
      status: "pending",
      state: "pending",
      label: "Pending",
      responded_at: null,
      closed_at: null,
      picked_up_ts: null,
      pickup_status: null,
      is_open: true,
      rider_name: `QA PM Wait ${wait.label}`,
      rider_count: 1,
      driver_name: null,
      assigned_driver_id: null,
      operation_id: null,
      requested_ts: now - wait.ageSeconds,
      display_time: FAKE_WAIT_DISPLAY_TIME,
    }));
    // Only the fakes in Active, so the counts and the order are the test's own
    body.data = { ...body.data, today: fakes };
    return route.fulfill({ response, json: body });
  });
  return { usable: () => usable };
}
