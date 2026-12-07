import { test, expect } from "./fixtures/pickme-live-fixtures";
import { getBaseUrl } from "./fixtures/pickme-test-data";
import { TIMEOUTS } from "../../constants";
import { FrShuttleDriverMenu } from "../../pages/FRPickMe/fr-shuttle-driver.page";

/**
 * Pick Me guards (plan PM-GRD, phase P8): the dashboard must not strand a
 * rider a driver has accepted. While the driver holds an accepted request
 * (waiting for its trip, or on a running trip), the operator cannot unassign
 * the driver from their shuttle or put another driver on it
 * (TMSLive Pickme_Guard_Model, Dashboard::unassignDriverShuttle /
 * driverShuttleAssignmentFr). Pending requests never block.
 *
 * - Staging only, @crud, serial. A request is seeded through the rider API and
 *   accepted through the driver API; the fixtures cancel it, end any trip and
 *   give the shuttle back. If a guard ever lets the change through, the only
 *   effect is the shuttle release the cleanup does anyway.
 * - Not covered here on purpose: delete / block a driver (GRD-002) — if the
 *   guard failed, that change is not undone by the cleanup.
 */

test.use({ pickmeRole: "operator" });
test.describe.configure({ mode: "serial", timeout: 240_000 });

/** Guard_Model::message() for one request waiting for its trip. */
function waitingMessage(driver: string, stop: string, action: string): string {
  return `${driver} has 1 accepted Pick Me request (${stop}) waiting for the trip to start, so you cannot ${action} yet. Move them back to the queue from the driver app first.`;
}

test.describe("Pick Me — guards: a driver holding a rider keeps their shuttle @fr-pickme @operator @crud @e2e", () => {
  test.beforeEach(async ({ frDashboardPage }) => {
    await frDashboardPage.goto(getBaseUrl());
  });

  test("PM-GRD-001: a driver with an accepted request waiting for its trip cannot be unassigned from the shuttle → refused with the reason; the driver keeps the shuttle and the rider stays accepted @regression @negative", async ({
    page,
    seedRequest,
    pickmeRider,
    pickmeDrivers,
    pickmeLive,
  }) => {
    const [driver] = pickmeDrivers;
    const menu = new FrShuttleDriverMenu(page);
    await driver.holdShuttle();
    const shuttleId = await driver.heldShuttle();
    const uid = await seedRequest("QA PM Guard");
    expect((await driver.accept(uid)).code).toBe(200);
    await page.reload();

    const answer = await test.step("Unassign Driver → YES, Unassign: the server refuses (PICKME_ASSIGNED)", () => menu.unassignDriver(shuttleId));
    const message = waitingMessage(driver.account.name, pickmeLive.onDemandStop.name, "unassign this driver");
    expect(answer.status).toBe(false);
    expect(answer.code).toBe("PICKME_ASSIGNED");
    expect(answer.message).toBe(message);
    expect(answer.requests).toHaveLength(1);

    await test.step("the operator reads the reason in the error toast", async () => {
      await expect(menu.toaster).toHaveClass(/notification_error/);
      await expect(menu.toastMessage).toHaveText(message);
    });

    await test.step("nothing changed: the driver still holds the shuttle, the rider still reads accepted", async () => {
      expect(await driver.heldShuttle()).toBe(shuttleId);
      expect((await pickmeRider.read(uid)).response.status).toBe("accepted");
    });
  });

  test("PM-GRD-001: Change Driver to another driver on that shuttle is refused the same way (\"replace them on this shuttle\") @regression @negative", async ({
    page,
    seedRequest,
    pickmeRider,
    pickmeDrivers,
    pickmeLive,
  }) => {
    const [driver, otherDriver] = pickmeDrivers;
    const menu = new FrShuttleDriverMenu(page);
    await driver.holdShuttle();
    const shuttleId = await driver.heldShuttle();
    const uid = await seedRequest("QA PM Guard Change");
    expect((await driver.accept(uid)).code).toBe(200);
    await page.reload();

    const answer = await test.step(`Change Driver → ${otherDriver.account.name} → Confirm: the server refuses`, () =>
      menu.changeDriver(shuttleId, otherDriver.account.name),
    );
    const message = waitingMessage(driver.account.name, pickmeLive.onDemandStop.name, "replace them on this shuttle");
    expect(answer.status).toBe(false);
    expect(answer.code).toBe("PICKME_ASSIGNED");
    expect(answer.message).toBe(message);
    await expect(menu.toastMessage).toHaveText(message);

    await test.step("nothing changed: the driver keeps the shuttle, the other driver still has none, the rider stays accepted", async () => {
      expect(await driver.heldShuttle()).toBe(shuttleId);
      expect(await otherDriver.heldShuttle()).toBe(0);
      expect((await pickmeRider.read(uid)).response.status).toBe("accepted");
    });
  });

  test("PM-GRD-001: on a running trip the refusal says so (\"until that trip ends\") @regression @negative", async ({
    page,
    seedRequest,
    pickmeDrivers,
    pickmeLive,
  }) => {
    const [driver] = pickmeDrivers;
    const menu = new FrShuttleDriverMenu(page);
    await driver.holdShuttle();
    const shuttleId = await driver.heldShuttle();
    const uid = await seedRequest("QA PM Guard Trip");
    expect((await driver.accept(uid)).code).toBe(200);
    await test.step("the driver starts the trip (driver API)", async () => {
      const row = await driver.findRequest(pickmeLive.route.id, uid);
      await driver.startTrip(pickmeLive.route.id, row?.trip_id ?? null, row?.service_date ?? null);
    });
    await page.reload();

    const answer = await menu.unassignDriver(shuttleId);
    const message = `${driver.account.name} has 1 accepted Pick Me request (${pickmeLive.onDemandStop.name}) on a running trip, so you cannot unassign this driver until that trip ends.`;
    expect(answer.status).toBe(false);
    expect(answer.code).toBe("PICKME_ASSIGNED");
    expect(answer.message).toBe(message);
    await expect(menu.toastMessage).toHaveText(message);
    expect(await driver.heldShuttle()).toBe(shuttleId);
  });

  test("PM-GRD-005 / GRD-006: once the driver moves the request back to the queue (only pending left), Unassign Driver goes through @regression", async ({
    page,
    seedRequest,
    pickmeRider,
    pickmeDrivers,
  }) => {
    const [driver] = pickmeDrivers;
    const menu = new FrShuttleDriverMenu(page);
    await driver.holdShuttle();
    const shuttleId = await driver.heldShuttle();
    const uid = await seedRequest("QA PM Guard Queue");
    expect((await driver.accept(uid)).code).toBe(200);

    await test.step("the driver moves it back to the queue, as the refusal tells the operator to (driver API)", async () => {
      expect((await driver.moveToQueue(uid)).code).toBe(200);
      expect((await pickmeRider.read(uid)).response.status).not.toBe("accepted");
    });
    await page.reload();

    await test.step("Unassign Driver now succeeds and the driver no longer holds the shuttle", async () => {
      const reload = page.waitForEvent("load", { timeout: TIMEOUTS.NAVIGATION });
      const answer = await menu.unassignDriver(shuttleId);
      expect(answer.status, answer.message).toBe(true);
      await reload;
      await expect.poll(() => driver.heldShuttle(), { timeout: 30_000 }).toBe(0);
    });
  });
});
