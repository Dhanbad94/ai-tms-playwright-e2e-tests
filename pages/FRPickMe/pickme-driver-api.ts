import { APIRequestContext } from "@playwright/test";

/**
 * The driver side of Pick Me, called the way the driver app calls it
 * (TrackMyShuttle/tms-driver, branch route_pick_me, routes/fix.router.js), so
 * the operator specs can put a driver in the state they need and check what
 * the driver sees after the operator acts.
 *
 *   POST /login                     Basic gateway + phone, isd, passcode, device
 *   GET  /pick-me-list/<routeId>    pending requests + the ones this driver accepted
 *   POST /pick-me-action            {request_id, action: 1 accept | 2 reject | 3 to queue, reason}
 *   GET  /shuttle-list              the org's shuttles (id, name, vin, assigned)
 *   POST /pick-shuttle              {shuttle_update: vin, previous_driver: 0} ("" releases)
 *   GET  /trip-details              the shuttle this driver holds (shuttle_id)
 *   POST /new-start-trip            {route_id, shuttle_id, serial_number, trip_id, service_date}
 *   POST /run-stop-progress         {operation_id, stop_id, occurrence, event: arrived|departed}
 *   POST /pickup-status             {request_id, pickup_status: 1 picked up | 0 no show}
 *   POST /end-trip                  {route_id} (refused while a Pick Me rider is unmarked)
 *
 * The operator's Assign Driver list marks a driver without a shuttle "NO
 * SHUTTLE" (not assignable), so a test that assigns first has the driver pick
 * one (`holdShuttle`) and gives it back in cleanup (`releaseShuttle`).
 *
 * Logging in through the API signs the driver app out on any phone using that
 * account: the Pick Me test drivers are automation-only.
 *
 * Requests go through Node's fetch, not Playwright's APIRequestContext:
 * Playwright writes every request's headers into the trace (kept for failed
 * tests) and into the "Call log" of a failed request's error, so the gateway's
 * Basic credentials and the driver's token would land in HTML reports, JSON
 * results and CI artifacts. fetch is not traced, and its errors carry no headers.
 */

/** Default wait for one driver API call (staging answers in up to ~20 s under load). */
const DRIVER_API_TIMEOUT = 30_000;

/** One driver API request over fetch; returns the HTTP status and the parsed JSON body ({} if none). */
async function driverFetch(
  method: "get" | "post",
  url: string,
  headers: Record<string, string>,
  data?: unknown,
  timeout = DRIVER_API_TIMEOUT,
): Promise<{ status: number; body: Record<string, unknown> }> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: method.toUpperCase(),
      headers,
      ...(data !== undefined ? { body: JSON.stringify(data) } : {}),
      signal: AbortSignal.timeout(timeout),
    });
  } catch (error) {
    // Name the call, never the headers.
    const e = error as Error;
    throw new Error(`Driver API ${method.toUpperCase()} ${new URL(url).pathname} failed: ${e.name === "TimeoutError" ? `no answer within ${timeout} ms` : `${e.name}: ${e.message}`}`);
  }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, body: body && typeof body === "object" ? body : {} };
}

export type PickmeDriverAccount = {
  label: string;
  /** Name the operator's driver list shows. */
  name: string;
  driverId: number;
  phone: string;
  isdCode: string;
  /** Env var holding the passcode (never committed). */
  passcodeEnv: string;
};

export type PickmeDriverAnswer = {
  code: number;
  message: string;
  response: Record<string, unknown>;
};

/** One request row of GET /pick-me-list (fields the specs read). */
export type PickmeDriverRow = {
  request_id: string;
  stop_id: number;
  rider_name: string;
  status: string;
  accepted_by_me: boolean;
  trip_id: number | null;
  service_date: string;
};

export const PICKUP_STATUS = { NO_SHOW: 0, PICKED_UP: 1 } as const;

/** A stop of a started run (new-start-trip stop_list). */
export type RunStop = { stop_id: number; name: string; occurrence?: number };

/** A started run: what a trip test drives stop by stop. */
export type StartedRun = { operationId: string; tripId: number | null; shuttleName: string; stops: RunStop[] };

/**
 * The stops a run actually drives: stop_list also lists the route's on-demand
 * stops it does not serve (seq -1), which run-stop-progress refuses ("This
 * stop is not on your running trip"). seq, not is_included: an on-demand stop
 * added to a running run (operator assign, driver accept) keeps is_included "0"
 * but gets its place in seq (is_added true).
 */
export function servedStops<T extends RunStop>(stops: T[]): T[] {
  return stops.filter((s) => {
    const seq = (s as { seq?: unknown }).seq;
    return seq === undefined ? (s as { is_included?: unknown }).is_included !== "0" : Number(seq) >= 0;
  });
}

export class PickmeDriverApi {
  private constructor(
    private readonly request: APIRequestContext,
    private readonly baseUrl: string,
    private readonly token: string,
    readonly account: PickmeDriverAccount,
  ) {}

  /** Log `account` in. Throws with the API's message if login is refused. */
  static async login(
    request: APIRequestContext,
    api: { baseUrl: string; basicAuth: { username: string; password: string } },
    account: PickmeDriverAccount,
  ): Promise<PickmeDriverApi> {
    const passcode = process.env[account.passcodeEnv];
    if (!passcode) throw new Error(`${account.passcodeEnv} is not set (driver ${account.label})`);
    void request; // kept for the callers' signature; the call goes over fetch (see the file comment)
    const { body: answer } = await driverFetch(
      "post",
      `${api.baseUrl}/login`,
      {
        Authorization: `Basic ${Buffer.from(`${api.basicAuth.username}:${api.basicAuth.password}`).toString("base64")}`,
        "Content-Type": "application/json",
      },
      {
        phone_no: account.phone,
        isd_code: account.isdCode,
        passcode,
        device_id: `pw-e2e-pickme-${account.label}`,
        device_type: "1",
        platform: "1",
        model: "Playwright-Automation",
        version: "1.0",
        device_token: "pw-e2e-token",
        device_mac: "00:00:00:00:00:00",
        device_ip_address: "127.0.0.1",
      },
    );
    const body = answer as { code?: number; message?: string; token?: string };
    if (!body.token) throw new Error(`Driver login failed for ${account.label}: code ${body.code} "${body.message}"`);
    return new PickmeDriverApi(request, api.baseUrl, body.token, account);
  }

  private async call(method: "get" | "post", path: string, data?: unknown, timeout?: number): Promise<PickmeDriverAnswer> {
    const { body } = await driverFetch(method, `${this.baseUrl}/${path}`, { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" }, data, timeout);
    return {
      code: Number(body.code),
      message: String(body.message ?? ""),
      response: (body.response && typeof body.response === "object" ? body.response : {}) as Record<string, unknown>,
    };
  }

  /** This driver's row for a request in pick-me-list (undefined when the driver is not offered it). */
  async findRequest(routeId: number, uid: string): Promise<PickmeDriverRow | undefined> {
    const list = await this.call("get", `pick-me-list/${routeId}`);
    const stops = (list.response.stops ?? []) as { requests?: PickmeDriverRow[] }[];
    return stops.flatMap((s) => s.requests ?? []).find((r) => r.request_id === uid);
  }

  accept(uid: string): Promise<PickmeDriverAnswer> {
    return this.call("post", "pick-me-action", { request_id: uid, action: 1 });
  }

  /** Reject a pending request for every driver (action 2; a reason is required). */
  reject(uid: string, reason = "Automation cleanup"): Promise<PickmeDriverAnswer> {
    return this.call("post", "pick-me-action", { request_id: uid, action: 2, reason });
  }

  /** Give an accepted request back to the queue (action 3; a reason is required). */
  moveToQueue(uid: string, reason = "Automation cleanup"): Promise<PickmeDriverAnswer> {
    return this.call("post", "pick-me-action", { request_id: uid, action: 3, reason });
  }

  // ---- the trip ---------------------------------------------------------

  /**
   * Start the trip a request was booked on (trip_id / service_date from
   * pick-me-list; null trip = a run of its own) with the shuttle the driver
   * holds, picking a free one first if it holds none. Throws with the API's
   * message when refused.
   */
  async startTrip(routeId: number, tripId: number | null, serviceDate: string | null): Promise<StartedRun> {
    const shuttles = (await this.call("get", "shuttle-list")).response.shuttles as
      | { id: number; name: string; vin: string; serial: string; assigned: boolean }[]
      | undefined;
    const held = await this.heldShuttle();
    let shuttle = (shuttles ?? []).find((s) => held !== 0 && s.id === held);
    if (!shuttle) {
      shuttle = (shuttles ?? []).find((s) => !s.assigned);
      if (!shuttle) throw new Error(`No free shuttle for ${this.account.label}`);
      const picked = await this.call("post", "pick-shuttle", { shuttle_update: shuttle.vin, previous_driver: 0 });
      if (picked.code !== 200) throw new Error(`pick-shuttle refused: ${picked.message}`);
    }
    const started = await this.call("post", "new-start-trip", {
      route_id: routeId,
      shuttle_id: shuttle.id,
      serial_number: shuttle.serial,
      trip_id: tripId ?? "",
      service_date: serviceDate ?? "",
    });
    if (started.code !== 200) throw new Error(`new-start-trip refused: ${started.message}`);
    const operation = (started.response.operation ?? {}) as { operation_id?: string; fr_trip_id?: number };
    return {
      operationId: String(operation.operation_id),
      tripId: operation.fr_trip_id ?? tripId,
      shuttleName: shuttle.name,
      stops: (started.response.stop_list ?? []) as RunStop[],
    };
  }

  /**
   * The driver's running run as the driver server has it NOW (POST /resume-trip,
   * read only: what the driver app reads after a restart). Its stop list carries
   * on-demand stops added since Start Trip (e.g. by an operator's assign).
   * Throws with the API's message when there is no open run.
   */
  async resumeRun(): Promise<StartedRun> {
    const resumed = await this.call("post", "resume-trip", {});
    if (resumed.code !== 200) throw new Error(`resume-trip refused: ${resumed.message}`);
    const operation = (resumed.response.operation ?? {}) as { operation_id?: string; fr_trip_id?: number | null };
    const stops = servedStops((resumed.response.stop_list ?? []) as RunStop[]);
    return {
      operationId: String(operation.operation_id),
      tripId: operation.fr_trip_id ?? null,
      shuttleName: "",
      stops: stops.map((s) => ({ stop_id: Number(s.stop_id), name: s.name, occurrence: s.occurrence })),
    };
  }

  /** The service date the driver server gave the open run (operation.service_date from /resume-trip). */
  async runServiceDate(): Promise<string> {
    const resumed = await this.call("post", "resume-trip", {});
    if (resumed.code !== 200) throw new Error(`resume-trip refused: ${resumed.message}`);
    return String((resumed.response.operation as { service_date?: string } | undefined)?.service_date ?? "");
  }

  /** Arrive at and leave every stop before `stopId`, then arrive at it. */
  async driveTo(run: StartedRun, stopId: number): Promise<void> {
    await this.drive(run, stopId, false);
  }

  /**
   * Arrive at and leave every stop up to and including `stopId`: the shuttle
   * has left it and not yet reached the next one. run-stop-progress keeps the
   * first value of a repeat, so stops already arrived at / left stay as they were.
   */
  async leave(run: StartedRun, stopId: number): Promise<void> {
    await this.drive(run, stopId, true);
  }

  private async drive(run: StartedRun, stopId: number, leaveTarget: boolean): Promise<void> {
    for (const stop of run.stops) {
      const progress = (event: string) =>
        this.call("post", "run-stop-progress", { operation_id: run.operationId, stop_id: stop.stop_id, occurrence: stop.occurrence ?? 0, event });
      const arrived = await progress("arrived");
      if (arrived.code !== 200) throw new Error(`arrived at ${stop.name} refused: ${arrived.message}`);
      if (stop.stop_id === stopId && !leaveTarget) return;
      const departed = await progress("departed");
      if (departed.code !== 200) throw new Error(`departed ${stop.name} refused: ${departed.message}`);
      if (stop.stop_id === stopId) return;
    }
    throw new Error(`Stop ${stopId} is not on the run`);
  }

  /** One run-stop-progress event ("arrived" / "departed") for a stop, answered as is (for refusal checks). */
  stopProgress(operationId: string, stopId: number, occurrence: number, event: "arrived" | "departed"): Promise<PickmeDriverAnswer> {
    return this.call("post", "run-stop-progress", { operation_id: operationId, stop_id: stopId, occurrence, event });
  }

  markPickup(uid: string, status: (typeof PICKUP_STATUS)[keyof typeof PICKUP_STATUS]): Promise<PickmeDriverAnswer> {
    return this.call("post", "pickup-status", { request_id: uid, pickup_status: status });
  }

  endTrip(routeId: number): Promise<PickmeDriverAnswer> {
    return this.call("post", "end-trip", { route_id: routeId });
  }

  /**
   * Cleanup: end this driver's open trip on `routeId`, if any. Riders still
   * unmarked are marked no-show first (end-trip refuses otherwise). Safe to
   * call when no trip is running.
   */
  async finishOpenTrip(routeId: number): Promise<void> {
    let ended = await this.endTrip(routeId);
    const pending = (ended.response.pending_pick_me ?? []) as { request_id: string }[];
    if (ended.code !== 200 && pending.length > 0) {
      for (const p of pending) await this.markPickup(p.request_id, PICKUP_STATUS.NO_SHOW);
      ended = await this.endTrip(routeId);
      if (ended.code !== 200) throw new Error(`Could not end the trip on route ${routeId}: ${ended.message}`);
    }
  }

  /** The shuttle this driver holds right now (0 = none). */
  async heldShuttle(): Promise<number> {
    return Number((await this.call("get", "trip-details")).response.shuttle_id ?? 0);
  }

  /**
   * Pick a free shuttle (the driver app's "select shuttle"): the first free one
   * whose VIN is in `prefer`, else the org's first free one. Returns its name.
   */
  async holdShuttle(prefer: string[] = []): Promise<string> {
    const shuttles = (await this.call("get", "shuttle-list")).response.shuttles as { name: string; vin: string; assigned: boolean }[] | undefined;
    const free = (shuttles ?? []).filter((s) => !s.assigned);
    const shuttle = free.find((s) => prefer.includes(s.vin)) ?? free[0];
    if (!shuttle) throw new Error(`No free shuttle for ${this.account.label}`);
    const picked = await this.call("post", "pick-shuttle", { shuttle_update: shuttle.vin, previous_driver: 0 });
    if (picked.code !== 200) throw new Error(`pick-shuttle refused for ${this.account.label}: ${picked.message}`);
    return shuttle.name;
  }

  /**
   * The driver app's on / off duty switch (POST /active-status). The operator's
   * driver list marks an off-duty driver "OFF DUTY" (still assignable, with a
   * note). A test that switches a driver off must switch it back on in cleanup.
   */
  async setOnDuty(on: boolean): Promise<void> {
    const answer = await this.call("post", "active-status", { status: on ? 1 : 0 });
    if (answer.code !== 200) throw new Error(`active-status ${on ? 1 : 0} refused for ${this.account.label}: ${answer.message}`);
  }

  /**
   * Cleanup: give back the shuttle this driver holds, if any. The release can
   * take a minute to answer on staging although it takes effect at once, so
   * the call is capped at 15 s and the release is confirmed through
   * trip-details instead.
   */
  async releaseShuttle(): Promise<void> {
    if ((await this.heldShuttle()) === 0) return;
    await this.call("post", "pick-shuttle", { shuttle_update: "", previous_driver: 0 }, 15_000).catch(() => undefined);
    const deadline = Date.now() + 30_000;
    while ((await this.heldShuttle()) !== 0) {
      if (Date.now() > deadline) throw new Error(`${this.account.label} still holds a shuttle after release`);
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
  }
}
