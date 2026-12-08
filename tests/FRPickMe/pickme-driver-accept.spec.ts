import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-live-fixtures";
import { getBaseUrl, PICKME_ORG, PICKME_RIDER_HOSTS, PICKME_TEMP_SCHEDULE_ROUTE } from "./fixtures/pickme-test-data";
import { noPhonePlaceholder, PickmeRiderApi } from "../../pages/FRPickMe";

/**
 * With no Driver Assignment setting, an on-duty driver can accept a pending
 * request (plan PM-SET-009, the "assignment" part).
 *
 * TMSLive f758d385 (2026-12-07) removed the Driver Assignment panel
 * (pickme_assignment) by design: drivers accept in the Driver App and
 * operators can still assign, with no setting. So "Operator Assignment Only"
 * (PM-SET-009 operator / PM-DRV-006) no longer applies; this spec keeps the
 * positive check that drivers can accept, whatever value an old org row holds.
 * PM-SET-001 proves the panel is gone.
 *
 * - Staging only, @crud, serial, one worker. Requests come from the rider API
 *   with NO phone (no country code, letters-only placeholder), on the
 *   unscheduled route, so no rider is texted.
 * - Cleanup: a request the driver accepted is put back in the queue by the
 *   driver, then every request is cancelled as the rider and read back closed.
 *   No setting is changed.
 * - Logs in the automation drivers through the driver API, which signs the
 *   driver app out on any phone using those accounts (automation-only).
 */

const baseUrl = getBaseUrl();
const ROUTE = PICKME_TEMP_SCHEDULE_ROUTE.routeId;
const NOTE = "QA-PM driver accept test (no phone), cancelled by the test";

test.describe("Pick Me: a driver can accept a pending request (writes, staging only) @fr-pickme @manager @crud", () => {
  test.use({ pickmeRequired: false });
  test.describe.configure({ mode: "serial", retries: 0, timeout: 6 * 60 * 1000 });

  let rider: PickmeRiderApi | undefined;
  let riderContext: APIRequestContext | undefined;
  const accepted: { uid: string; by: number }[] = [];

  test.beforeEach(async ({ frSettingsPage, pickmeApi, pickmeLive, playwright }, testInfo) => {
    void pickmeLive; // staging-only gate
    accepted.length = 0;
    await frSettingsPage.goto(baseUrl);
    const state = await frSettingsPage.readState();
    test.skip(!state.isFixedRoute || !state.pickmeEnabled, "Pick Me is off or the org isn't Fixed Route");
    const open = await pickmeApi.availability(ROUTE);
    test.skip(!open.data?.open, `The route doesn't take requests now: ${JSON.stringify(open.data)}`);
    riderContext = await playwright.request.newContext();
    rider = await PickmeRiderApi.guest(riderContext, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-pmaccept-${testInfo.testId.slice(0, 8)}-${Date.now().toString(36)}`);
  });

  test.afterEach(async ({ pickmeDrivers }, testInfo) => {
    const errors: string[] = [];
    const lines: string[] = [];
    for (const { uid, by } of accepted) {
      try {
        await pickmeDrivers[by].moveToQueue(uid, "Automation cleanup");
      } catch (error) {
        errors.push(`back to queue ${uid}: ${(error as Error).message.split("\n")[0]}`);
      }
    }
    if (rider) {
      try {
        lines.push(...(await rider.cancelEverythingCreated()));
      } catch (error) {
        errors.push((error as Error).message);
      }
    }
    if (riderContext) await riderContext.dispose();
    rider = undefined;
    riderContext = undefined;
    testInfo.annotations.push({ type: "restored", description: lines.join("; ") || "nothing created" });
    if (errors.length) throw new Error(`Cleanup failed: ${errors.join("; ")}`);
  });

  async function newRequest(stopId: number, name: string): Promise<string> {
    const answer = await rider!.create({ route_id: ROUTE, stop_id: stopId, requested_capacity: 1, rider_name: name, rider_phone: noPhonePlaceholder(), note: NOTE });
    expect(answer.code, answer.message).toBe(200);
    return String(answer.response.uid);
  }

  test("PM-SET-009: with no Driver Assignment setting a driver sees the pending request and can accept it @regression", async ({ pickmeApi, pickmeDrivers }) => {
    const stop = ((await pickmeApi.createOptions()).data?.routes ?? []).find((r) => r.route_id === ROUTE)!.stops[0];
    const uid = await newRequest(stop.stop_id, "QA PM Driver Accept");
    const [driver] = pickmeDrivers;
    await expect.poll(async () => (await driver.findRequest(ROUTE, uid))?.status, { message: "offered to the driver", timeout: 60_000 }).toBe("pending");
    const answer = await driver.accept(uid);
    expect(answer.code, answer.message).toBe(200);
    accepted.push({ uid, by: 0 });
    expect((await rider!.read(uid, rider!.created.find((c) => c.uid === uid)?.ownerKey)).response.status).toBe("accepted");
  });
});
