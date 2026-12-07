import { Page } from "@playwright/test";
import { TIMEOUTS } from "../../constants";

/** pickme-guard-modal.js input: the stops a refused change would strand. */
export type PickmeBlock = {
  action: string;
  total: number;
  stops: { stop: string; need_driver: number; waiting_trip: number; on_trip: number }[];
};

/** Fr_Schedule::respond(): {status, message, meta}. */
export type ScheduleAnswer = { status: boolean; message: string; meta: { pickme_block?: PickmeBlock; trip_id?: number; state?: string } & Record<string, unknown> };

/**
 * Trip-level schedule writes of the signed-in user, called the way the
 * Settings → Route Schedule → Trip Times scripts call them (AJAX POST, session
 * cookie, no CSRF token: TMSLive has CSRF off and trip-times-data.js sends none).
 *
 *   POST fr-schedule/trip/state {trip_id, state: cancelled | scheduled, note}
 *        (Fr_Schedule::setState: cancels or restores a weekly trip, i.e. that
 *        trip on every such weekday; refused while Pick Me riders wait for it)
 *   POST fr-schedule/trip/stop {trip_id, stop_id, occurrence, skipped}
 *        (Fr_Schedule::overrideStop: skip / un-skip one stop on one trip; a
 *        skip is refused while Pick Me riders wait at that stop for that trip)
 *
 * No page calls trip/state yet ("cancelling one date only ... is not built
 * yet"), so tests call the endpoint directly. Every cancel must be undone with
 * `setTripState(id, "scheduled")`, every skip with `setStopSkipped(..., false)`;
 * use them only on a temporary schedule's trips (a skip write replaces the
 * stop's whole override row).
 */
export class FrScheduleTripApi {
  constructor(
    private readonly page: Page,
    private readonly baseUrl: string,
  ) {}

  setTripState(tripId: number, state: "cancelled" | "scheduled", note = ""): Promise<ScheduleAnswer> {
    return this.post("trip/state", { trip_id: String(tripId), state, note });
  }

  setStopSkipped(tripId: number, stopId: number, occurrence: number, skipped: boolean): Promise<ScheduleAnswer> {
    return this.post("trip/stop", { trip_id: String(tripId), stop_id: String(stopId), occurrence: String(occurrence), skipped: skipped ? "1" : "0" });
  }

  private async post(path: string, form: Record<string, string>): Promise<ScheduleAnswer> {
    const response = await this.page.request.post(`${this.baseUrl}/fr-schedule/${path}`, {
      form,
      headers: { "X-Requested-With": "XMLHttpRequest" },
      timeout: TIMEOUTS.NAVIGATION,
    });
    const text = await response.text();
    try {
      return JSON.parse(text) as ScheduleAnswer;
    } catch {
      throw new Error(`fr-schedule/${path} answered HTTP ${response.status()}: ${text.slice(0, 200)}`);
    }
  }
}
