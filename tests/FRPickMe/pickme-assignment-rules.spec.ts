import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "./fixtures/pickme-live-fixtures";
import { getBaseUrl, PICKME_ORG, PICKME_RIDER_HOSTS, PICKME_TEMP_SCHEDULE_ROUTE } from "./fixtures/pickme-test-data";
import { noPhonePlaceholder, PickmeRiderApi, type FrOperationState } from "../../pages/FRPickMe";

/**
 * Driver Assignment in Operation Settings, end to end through the driver API
 * (plan PM-SET-009 "operator → driver can't accept", PM-DRV-006 at API level).
 *
 * - "Driver Self-Assignment" (pickme_assignment = driver): an on-duty driver
 *   sees a pending request and can accept it (positive control).
 * - "Operator Assignment Only" (pickme_assignment = operator): drivers must not
 *   be offered pending requests and an accept must be refused.
 *
 * Source (2026-12-07): TMSLive saves pickme_assignment (fr-operation-setting.js);
 * tms-driver (route_pick_me and staging-ecs) never reads it.
 *
 * - Staging only, @crud, serial, one worker. Requests come from the rider API
 *   with NO phone (no country code, letters-only placeholder), on the
 *   unscheduled route, so no rider is texted.
 * - Cleanup: a request the driver accepted is put back in the queue by the
 *   driver, then every request is cancelled as the rider and read back closed;
 *   Driver Assignment is put back and proven after a fresh load.
 * - Logs in the automation drivers through the driver API, which signs the
 *   driver app out on any phone using those accounts (automation-only).
 */

const baseUrl = getBaseUrl();
const ROUTE = PICKME_TEMP_SCHEDULE_ROUTE.routeId;
const NOTE = "QA-PM assignment test (no phone), cancelled by the test";

test.describe("Pick Me Driver Assignment enforced for drivers (writes, staging only) @fr-pickme @manager @crud", () => {
  test.use({ pickmeRequired: false });
  test.describe.configure({ mode: "serial", retries: 0, timeout: 6 * 60 * 1000 });

  let baseline: FrOperationState | undefined;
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
    baseline = state;
    riderContext = await playwright.request.newContext();
    rider = await PickmeRiderApi.guest(riderContext, PICKME_RIDER_HOSTS, PICKME_ORG.trackingId, `pw-pmassign-${testInfo.testId.slice(0, 8)}-${Date.now().toString(36)}`);
  });

  test.afterEach(async ({ frSettingsPage, pickmeDrivers }, testInfo) => {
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
    const before = baseline;
    baseline = undefined;
    if (before) {
      try {
        await frSettingsPage.goto(baseUrl);
        await frSettingsPage.setAssignment(before.assignment as "driver" | "operator");
        await frSettingsPage.goto(baseUrl);
        expect.soft(await frSettingsPage.readState(), "Operation Settings restored").toEqual(before);
      } catch (error) {
        errors.push(`restoring Driver Assignment: ${(error as Error).message.split("\n")[0]}`);
      }
    }
    testInfo.annotations.push({ type: "restored", description: lines.join("; ") || "nothing created" });
    if (errors.length) throw new Error(`Cleanup failed: ${errors.join("; ")}`);
  });

  async function newRequest(stopId: number, name: string): Promise<string> {
    const answer = await rider!.create({ route_id: ROUTE, stop_id: stopId, requested_capacity: 1, rider_name: name, rider_phone: noPhonePlaceholder(), note: NOTE });
    expect(answer.code, answer.message).toBe(200);
    return String(answer.response.uid);
  }

  test("PM-SET-009: with Driver Self-Assignment a driver sees the pending request and can accept it @regression", async ({ frSettingsPage, pickmeApi, pickmeDrivers }) => {
    await frSettingsPage.setAssignment("driver");
    const stop = ((await pickmeApi.createOptions()).data?.routes ?? []).find((r) => r.route_id === ROUTE)!.stops[0];
    const uid = await newRequest(stop.stop_id, "QA PM Self Assign");
    const [driver] = pickmeDrivers;
    await expect.poll(async () => (await driver.findRequest(ROUTE, uid))?.status, { message: "offered to the driver", timeout: 60_000 }).toBe("pending");
    const answer = await driver.accept(uid);
    expect(answer.code, answer.message).toBe(200);
    accepted.push({ uid, by: 0 });
    expect((await rider!.read(uid, rider!.created.find((c) => c.uid === uid)?.ownerKey)).response.status).toBe("accepted");
  });

  test("PM-SET-009 / DRV-006: with Operator Assignment Only drivers are not offered the request and can't accept it @regression @negative", async ({
    frSettingsPage,
    pickmeApi,
    pickmeDrivers,
  }) => {
    test.fail(
      true,
      "Expected bug (2026-12-07, from source): tms-driver never reads pickme_assignment, so 'Operator Assignment Only' does not stop drivers. " +
        "When this passes, delete this test.fail line."
    );
    await frSettingsPage.setAssignment("operator");
    const stop = ((await pickmeApi.createOptions()).data?.routes ?? []).find((r) => r.route_id === ROUTE)!.stops[0];
    const uid = await newRequest(stop.stop_id, "QA PM Operator Only");
    const [driver] = pickmeDrivers;

    const answer = await test.step("the driver tries to accept it", async () => {
      const result = await driver.accept(uid);
      if (result.code === 200) accepted.push({ uid, by: 0 });
      // Shown in the CI log: an expected failure's reason isn't in the report
      const status = (await rider!.read(uid, rider!.created.find((c) => c.uid === uid)?.ownerKey)).response.status;
      const offered = (await driver.findRequest(ROUTE, uid)) !== undefined;
      console.log(`PM-DRV-006 operator-only: accept answered ${result.code} "${result.message}"; rider status ${status}; offered to the driver: ${offered}`);
      test.info().annotations.push({ type: "observed", description: `accept ${result.code} "${result.message}", rider ${status}, offered ${offered}` });
      return result;
    });
    await test.step("the request is still pending for the operator to assign", async () => {
      expect((await rider!.read(uid, rider!.created.find((c) => c.uid === uid)?.ownerKey)).response.status, `accept answered ${answer.code} "${answer.message}"`).toBe("pending");
      expect(answer.code, "the accept is refused").not.toBe(200);
    });
    await test.step("the driver's list doesn't offer it", async () => {
      expect(await driver.findRequest(ROUTE, uid)).toBeUndefined();
    });
  });
});
