import { APIRequestContext, APIResponse } from "@playwright/test";

/**
 * Seeds REAL Pick Me requests the way a rider does, through the rider API
 * (plan P3), so the operator specs have a live request to assign or reject.
 *
 *   POST {ride}/api/auth/guest                       guest JWT (the rider web's own route)
 *   POST {api}/rider/api/v3/pick-me-request/         create  {route_id, stop_id, requested_capacity, rider_name, country_code, rider_phone, note}
 *   GET  {api}/rider/api/v3/pick-me-request/<uid>    read
 *   POST {api}/rider/api/v3/pick-me-request/<uid>/cancel
 *
 * Headers: `Authorization: Bearer <guest JWT>` and `token-id: <tracking id, lower case>`.
 * Results are in the body `code` (HTTP 200 for most refusals too).
 *
 * The API texts the rider's phone, and allows ONE active request per phone:
 * seed with the team's test phone only, and one request at a time.
 * `cancelEverythingCreated()` closes whatever this client created.
 */

export type PickmeRiderAnswer = {
  code: number;
  message: string;
  response: Record<string, unknown>;
};

export type PickmeSeedBody = {
  route_id: number;
  stop_id: number;
  requested_capacity: number;
  rider_name: string;
  country_code: string;
  rider_phone: string;
  note: string;
};

/** Statuses after which a request is over for the rider. */
export const PICKME_RIDER_CLOSED = ["cancelled", "rejected", "expired"];

/** Pickup states of an accepted request a trip has already dealt with. */
export const PICKME_RIDER_SERVED = ["picked_up", "no_show", "skipped", "trip_ended"];

/** True when the rider read says the request needs nothing more: closed, served, or its run ended. */
export function isPickmeRequestOver(response: Record<string, unknown>): boolean {
  return (
    PICKME_RIDER_CLOSED.includes(String(response.status)) ||
    PICKME_RIDER_SERVED.includes(String(response.pickup_state)) ||
    response.run_ended === true
  );
}

export class PickmeRiderSeed {
  /** Requests this client created: uid + owner key (cleanup list). */
  readonly created: { uid: string; ownerKey: string }[] = [];

  private constructor(
    private readonly request: APIRequestContext,
    private readonly apiBase: string,
    private readonly orgId: string,
    private readonly token: string,
  ) {}

  /** A fresh guest rider of the org (its own device id). Throws if the mint is refused. */
  static async guest(
    request: APIRequestContext,
    urls: { ride: string; api: string },
    trackingId: string,
    deviceId: string,
  ): Promise<PickmeRiderSeed> {
    const org = trackingId.toLowerCase();
    const res = await request.post(`${urls.ride}/api/auth/guest`, {
      data: { device_id: deviceId, orgId: org, forceRemint: false, device_name: "Playwright", device_model: "" },
    });
    const body: { code?: number; message?: string; response?: { token?: unknown } } = await res.json().catch(() => ({}));
    const token = body.response?.token;
    if (!res.ok() || typeof token !== "string") {
      throw new Error(`Rider guest token mint failed: HTTP ${res.status()} code ${body.code} "${body.message}"`);
    }
    return new PickmeRiderSeed(request, `${urls.api}/rider/api/v3`, org, token);
  }

  private headers(ownerKey?: string): Record<string, string> {
    return {
      "Content-Type": "application/json",
      "token-id": this.orgId,
      Authorization: `Bearer ${this.token}`,
      ...(ownerKey ? { "x-pickme-key": ownerKey } : {}),
    };
  }

  private async answer(res: APIResponse): Promise<PickmeRiderAnswer> {
    const body: { code?: unknown; message?: unknown; response?: unknown } = await res.json().catch(() => ({}));
    return {
      code: Number(body.code),
      message: String(body.message ?? ""),
      response: (body.response && typeof body.response === "object" ? body.response : {}) as Record<string, unknown>,
    };
  }

  /** Whether the route takes Pick Me requests right now: {open, reason, message}. */
  async availability(routeId: number): Promise<{ open: boolean; reason: string; message: string }> {
    const answer = await this.answer(
      await this.request.get(`${this.apiBase}/pick-me-availability?route_id=${routeId}`, { headers: this.headers() }),
    );
    return { open: answer.response.open === true, reason: String(answer.response.reason ?? ""), message: String(answer.response.message ?? answer.message) };
  }

  /** Create a request; returns its uid. Throws with the API's message when refused. */
  async create(body: PickmeSeedBody): Promise<string> {
    const answer = await this.answer(await this.request.post(`${this.apiBase}/pick-me-request/`, { data: body, headers: this.headers() }));
    const uid = answer.response.uid;
    const ownerKey = answer.response.owner_key;
    if (answer.code !== 200 || typeof uid !== "string") {
      throw new Error(`Pick Me request was not created: code ${answer.code} "${answer.message}"`);
    }
    this.created.push({ uid, ownerKey: typeof ownerKey === "string" ? ownerKey : "" });
    return uid;
  }

  /** Read a request this rider created. */
  async read(uid: string): Promise<PickmeRiderAnswer> {
    return this.answer(await this.request.get(`${this.apiBase}/pick-me-request/${encodeURIComponent(uid)}`, { headers: this.headers() }));
  }

  async cancel(uid: string, reason = "Automation cleanup"): Promise<PickmeRiderAnswer> {
    return this.answer(
      await this.request.post(`${this.apiBase}/pick-me-request/${encodeURIComponent(uid)}/cancel`, { data: { reason }, headers: this.headers() }),
    );
  }

  /**
   * Cleanup: cancel every request this client created that is still open,
   * then check each reads back closed (or served by a trip). Throws listing any left open, so a leak
   * fails loudly instead of piling up on the org.
   */
  async cancelEverythingCreated(): Promise<void> {
    const leftOpen: string[] = [];
    for (const { uid } of this.created) {
      const before = await this.read(uid);
      if (!isPickmeRequestOver(before.response)) await this.cancel(uid);
      const after = await this.read(uid);
      if (!isPickmeRequestOver(after.response)) leftOpen.push(`${uid} (${String(after.response.status ?? after.message)})`);
    }
    if (leftOpen.length) throw new Error(`Pick Me requests left open after cleanup: ${leftOpen.join(", ")}`);
  }
}
