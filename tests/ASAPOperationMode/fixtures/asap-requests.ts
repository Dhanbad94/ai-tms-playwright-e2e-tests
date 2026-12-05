import { expect, type Locator } from "@playwright/test";
import type { AsapCreateFormPage, AsapDashboardPage } from "../../../pages/ASAPOperationMode";
import type { CreatedRequests } from "./asap-fixtures";
import { uniqueRiderName } from "./asap-test-data";
import { TIMEOUTS } from "../../../constants";

/**
 * Real requests for the staging-only @crud specs (Phase 3, Phase 5).
 * Add to queue mode, NEVER a phone (no SMS). Register the name with the
 * createdRequests fixture so it is rejected afterwards.
 */
export type QueuedRequest = {
  name?: string;
  riders?: number;
  ada?: boolean;
  note?: string;
  room?: string;
};

/** Create a request in Add to queue mode (no phone) and return its New Requests card. */
export async function createQueuedRequest(
  dash: AsapDashboardPage,
  form: AsapCreateFormPage,
  created: CreatedRequests,
  workerIndex: number,
  options: QueuedRequest = {}
): Promise<{ name: string; card: Locator; pickup: string; dropoff: string }> {
  const name = options.name ?? uniqueRiderName(workerIndex);
  await form.open(dash.createButton);
  // Shared org: stops get renamed, so pick the first two at run time
  const [pickup, dropoff] = (await form.stopNames("pickup")).slice(0, 2);
  expect(dropoff, "the org offers at least two stops").toBeTruthy();
  await form.chooseMode("queue");
  await form.selectStop("pickup", pickup);
  await form.selectStop("dropoff", dropoff);
  await form.typeName(name);
  if (options.riders && options.riders > 1) await form.selectRiderCount(options.riders);
  if (options.ada) {
    await form.reveal(form.adaLabel);
    await form.adaLabel.click();
  }
  if (options.note) {
    await form.reveal(form.noteInput);
    await form.noteInput.fill(options.note);
  }
  if (options.room) {
    await form.reveal(form.roomInput);
    await form.roomInput.fill(options.room);
  }
  expect((await form.values()).phone, "never create a request with a phone (SMS)").toBe("");
  await form.expectSubmitEnabled();

  created.add(name); // before submit: cleaned up even if the checks below fail
  // Staging has answered this in up to ~60s under load (2026-12-04)
  const response = dash.page.waitForResponse((r) => r.url().includes("/web/Ajax/pendingDispatchDriver"), {
    timeout: 2 * TIMEOUTS.NAVIGATION,
  });
  await form.clickSubmit();
  expect(await (await response).json(), "pendingDispatchDriver response").toMatchObject({
    status: true,
    message: "Request Submitted",
  });
  const card = dash.requestCardNamed(name);
  await expect(card).toHaveCount(1, { timeout: 30_000 });
  return { name, card, pickup, dropoff };
}
