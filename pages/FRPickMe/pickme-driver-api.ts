import { APIRequestContext } from "@playwright/test";

/**
 * The driver side of Pick Me, called the way the driver app calls it
 * (TrackMyShuttle/tms-driver, branch route_pick_me, routes/fix.router.js), so
 * the operator specs can put a driver in the state they need and check what
 * the driver sees after the operator acts.
 *
 *   POST /login                     Basic gateway + phone, isd, passcode, device
 *   GET  /pick-me-list/<routeId>    pending requests + the ones this driver accepted
 *   POST /pick-me-action            {request_id, action: 1 accept}
 *   GET  /shuttle-list              the org's shuttles (id, name, vin, assigned)
 *   POST /pick-shuttle              {shuttle_update: vin, previous_driver: 0} ("" releases)
 *   GET  /trip-details              the shuttle this driver holds (shuttle_id)
 *
 * The operator's Assign Driver list marks a driver without a shuttle "NO
 * SHUTTLE" (not assignable), so a test that assigns first has the driver pick
 * one (`holdShuttle`) and gives it back in cleanup (`releaseShuttle`).
 *
 * Logging in through the API signs the driver app out on any phone using that
 * account: the Pick Me test drivers are automation-only.
 */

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
};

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
    const res = await request.post(`${api.baseUrl}/login`, {
      headers: {
        Authorization: `Basic ${Buffer.from(`${api.basicAuth.username}:${api.basicAuth.password}`).toString("base64")}`,
        "Content-Type": "application/json",
      },
      data: {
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
    });
    const body: { code?: number; message?: string; token?: string } = await res.json().catch(() => ({}));
    if (!body.token) throw new Error(`Driver login failed for ${account.label}: code ${body.code} "${body.message}"`);
    return new PickmeDriverApi(request, api.baseUrl, body.token, account);
  }

  private async call(method: "get" | "post", path: string, data?: unknown, timeout?: number): Promise<PickmeDriverAnswer> {
    const res = await this.request[method](`${this.baseUrl}/${path}`, {
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
      ...(data !== undefined ? { data } : {}),
      ...(timeout !== undefined ? { timeout } : {}),
    });
    const body: { code?: unknown; message?: unknown; response?: unknown } = await res.json().catch(() => ({}));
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

  /** The shuttle this driver holds right now (0 = none). */
  async heldShuttle(): Promise<number> {
    return Number((await this.call("get", "trip-details")).response.shuttle_id ?? 0);
  }

  /** Pick the org's first free shuttle (the driver app's "select shuttle"). Returns its name. */
  async holdShuttle(): Promise<string> {
    const shuttles = (await this.call("get", "shuttle-list")).response.shuttles as { name: string; vin: string; assigned: boolean }[] | undefined;
    const shuttle = (shuttles ?? []).find((s) => !s.assigned);
    if (!shuttle) throw new Error(`No free shuttle for ${this.account.label}`);
    const picked = await this.call("post", "pick-shuttle", { shuttle_update: shuttle.vin, previous_driver: 0 });
    if (picked.code !== 200) throw new Error(`pick-shuttle refused for ${this.account.label}: ${picked.message}`);
    return shuttle.name;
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
