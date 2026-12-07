import { test, expect, liveRiderName } from "./fixtures/pickme-live-fixtures";
import { getBaseUrl, PICKME_TEMP_SCHEDULE_ROUTE } from "./fixtures/pickme-test-data";
import { FrRouteEditPage, FrStopsPage, SaveRouteAnswer, movedStopBody } from "../../pages/FRPickMe/fr-route-edit.page";

/**
 * Pick Me guards on routes and stops (plan PM-GRD-003): while a rider waits at
 * an on-demand stop, the dashboard refuses to drop that stop from its route
 * (Edit Route) or to move it (Stops page). TMSLive Route::saveRoute →
 * Pickme_Guard_Model::strandedByRouteEdit / strandedByStopEdit, checked before
 * anything is written; the refusal carries pickme_block for the "Riders are
 * waiting here" modal.
 *
 * - Route 2500 (Lt. Vijyant Thapar Marg) and its on-demand stop 18615: no
 *   schedule, so a save there regenerates no trips, and it takes requests at
 *   any time. Route 2499's persistent schedule is never touched.
 * - Each test first captures the exact save the page would send with nothing
 *   changed (blocked, nothing saved). If the guard ever let the change through,
 *   the test posts that capture again, so the route / stop is put back, and fails.
 * - Staging only, @crud, serial; live requests with the team test phone.
 */

test.use({ pickmeRole: "manager" });
test.describe.configure({ mode: "serial", timeout: 240_000 });

const GUARD_ROUTE = { id: PICKME_TEMP_SCHEDULE_ROUTE.routeId, onDemandStopId: 18615 } as const;
/** ~110 m north: well past the guard's ~10 m "same marker" tolerance. */
const MOVE_DEG = 0.001;

/** Pickme_Guard_Model::message() for open requests. */
function openMessage(who: "This route" | "This stop", stop: string, action: string): string {
  return `${who} has 1 open Pick Me request (${stop}) today, so you cannot ${action}. Reject the waiting requests first; accepted ones must be served or moved back to the queue from the driver app.`;
}

test.describe("Pick Me — guards: an on-demand stop a rider waits at cannot be dropped or moved @fr-pickme @manager @crud @e2e", () => {
  let restore: (() => Promise<SaveRouteAnswer>) | null = null;

  test.beforeEach(() => {
    restore = null;
  });

  test.afterEach(async () => {
    if (!restore) return;
    const back = await restore();
    expect(String(back.code), `put back after a change the guard should have refused: ${JSON.stringify(back)}`).toBe("200");
  });

  /** A request at route 2500's on-demand stop; returns its uid and the stop's name as the dashboard shows it. */
  async function seedAtGuardStop(
    pickmeRider: { create: (body: import("../../pages/FRPickMe/pickme-rider-seed").PickmeSeedBody) => Promise<string> },
    pickmeApi: { requests: () => Promise<{ data: { today: Record<string, unknown>[] } }> },
    phone: { countryCode: string; number: string },
  ): Promise<{ uid: string; stopName: string }> {
    const uid = await pickmeRider.create({
      route_id: GUARD_ROUTE.id,
      stop_id: GUARD_ROUTE.onDemandStopId,
      requested_capacity: 1,
      rider_name: liveRiderName(),
      country_code: phone.countryCode,
      rider_phone: phone.number,
      note: "Playwright automation - cancelled automatically",
    });
    const row = (await pickmeApi.requests()).data.today.find((r) => r.uid === uid);
    expect(row, "the request is in the dashboard's Active list").toBeTruthy();
    return { uid, stopName: String(row!.stop_name) };
  }

  test("PM-GRD-003: Edit Route — removing the on-demand stop a rider waits at (pending) is refused: \"Riders are waiting here\" (1 needs a driver), the stop stays on the route @regression @negative", async ({
    page,
    pickmeRider,
    pickmeApi,
    pickmeLive,
  }) => {
    const { uid, stopName } = await seedAtGuardStop(pickmeRider, pickmeApi, pickmeLive.riderPhone);
    const edit = new FrRouteEditPage(page, getBaseUrl());

    const original = await test.step("capture the route's save with nothing changed (blocked; the way back if needed)", async () => {
      await edit.goto(GUARD_ROUTE.id);
      await expect(edit.onDemandCard(stopName)).toHaveCount(1);
      return edit.captureSave();
    });

    const answer = await test.step(`remove "${stopName}" and press Update Route`, async () => {
      await edit.goto(GUARD_ROUTE.id);
      await edit.removeStop(stopName);
      const a = await edit.save();
      if (String(a.code) === "200") restore = () => edit.replaySave(original);
      return a;
    });

    await test.step("refused, with the reason and the modal's data", async () => {
      expect(String(answer.code), `saveRoute answer: ${JSON.stringify(answer)}`).toBe("203");
      expect(answer.message).toBe(openMessage("This route", stopName, "remove or change those on-demand stops"));
      expect(answer.pickme_block).toEqual({
        action: "remove or change those on-demand stops",
        total: 1,
        stops: [{ stop: stopName, need_driver: 1, waiting_trip: 0, on_trip: 0 }],
      });
    });

    await test.step("the page shows \"Riders are waiting here\" with the stop and what to do", async () => {
      await expect(edit.guardModal).toBeVisible();
      await expect(edit.guardModal).toContainText("You can't remove or change those on-demand stops while 1 Pick Me request is open:");
      await expect(edit.guardModal.locator(".pmg-list li")).toHaveText([`${stopName}1 needs a driver`]);
      await expect(edit.guardModal).toContainText("Assign or reject the requests that need a driver");
      await edit.guardModal.getByRole("button", { name: "OK" }).click();
      await expect(edit.guardModal).toHaveCount(0);
    });

    await test.step("reloaded, the stop is still on the route and the rider still waits", async () => {
      await edit.goto(GUARD_ROUTE.id);
      await expect(edit.onDemandCard(stopName)).toHaveCount(1);
      expect((await pickmeRider.read(uid)).response.status).toBe("pending");
    });
  });

  test("PM-GRD-003: Stops page — moving the on-demand stop a rider waits at (accepted, waiting for its trip) is refused with the reason; the stop does not move @regression @negative", async ({
    page,
    pickmeRider,
    pickmeApi,
    pickmeDrivers,
    pickmeLive,
  }) => {
    const [driver] = pickmeDrivers;
    const { uid, stopName } = await seedAtGuardStop(pickmeRider, pickmeApi, pickmeLive.riderPhone);
    await test.step("a driver accepts it (driver API)", async () => {
      const accepted = await driver.accept(uid);
      expect(accepted.code, accepted.message).toBe(200);
    });
    const stops = new FrStopsPage(page, getBaseUrl());

    const original = await test.step(`capture the Stops page save of "${stopName}" with nothing changed (blocked; the way back if needed)`, async () => {
      await stops.goto();
      return stops.captureUnchangedSave(stopName);
    });

    const answer = await test.step("save it moved ~110 m north (the page's own save body)", async () => {
      const edit = new FrRouteEditPage(page, getBaseUrl());
      const a = await edit.replaySave(movedStopBody(original, GUARD_ROUTE.onDemandStopId, MOVE_DEG));
      if (String(a.code) === "200") restore = () => edit.replaySave(original);
      return a;
    });

    await test.step("refused, with the reason and the modal's data", async () => {
      expect(String(answer.code), `saveRoute answer: ${JSON.stringify(answer)}`).toBe("203");
      expect(answer.message).toBe(openMessage("This stop", stopName, "move it or change its type"));
      expect(answer.pickme_block).toEqual({
        action: "move it or change its type",
        total: 1,
        stops: [{ stop: stopName, need_driver: 0, waiting_trip: 1, on_trip: 0 }],
      });
    });

    await test.step("the stop has not moved; the rider is still accepted", async () => {
      await stops.goto();
      const now = await stops.captureUnchangedSave(stopName);
      const latitude = (body: string) => {
        const data = JSON.parse(new URLSearchParams(body).get("data") ?? "{}") as { update_arr?: ({ stop_id?: string; latitude?: string } | null)[] };
        return (data.update_arr ?? []).find((s) => Number(s?.stop_id) === GUARD_ROUTE.onDemandStopId)?.latitude;
      };
      expect(latitude(now)).toBe(latitude(original));
      expect((await pickmeRider.read(uid)).response.status).toBe("accepted");
    });
  });
});
