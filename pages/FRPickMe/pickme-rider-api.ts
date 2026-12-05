import { APIRequestContext, APIResponse } from "@playwright/test";
import { TIMEOUTS } from "../../constants";

/** The rider API's envelope: HTTP status plus the body's own code / message / response. */
export type RiderAnswer<T = Record<string, unknown>> = {
  httpStatus: number;
  code: number;
  message: string;
  response: T;
};

/** Body of POST /pick-me-request/ as Rider-Web sends it. */
export type RiderCreateBody = {
  route_id: number;
  stop_id: number;
  requested_capacity: number;
  rider_name: string;
  rider_phone: string;
  note: string;
};

export type RiderHosts = {
  /** Rider-Web host; its /api/auth/guest mints the guest rider JWT. */
  ride: string;
  /** Rider API host (paths under /rider/api/v3). */
  api: string;
};

/** Statuses after which a request needs no cleanup. */
export const RIDER_CLOSED_STATUSES = ["cancelled", "rejected", "declined", "expired"];

/**
 * A request body field that is not a phone number: letters only, unique per
 * request (the rider API's one-live-request rule also matches on rider_phone).
 * `rider_phone` is required (6-20 characters), but with no country code and no
 * digits nothing can ever text it:
 * - TMSRiderAPI createPickMeRequest sends the "Ride request submitted" text only
 *   when the country code has digits (`if (countryDigits && riderLink)`);
 * - tms-driver pickMeRiderSms (assign / decline / expiry texts) sends only when
 *   the saved phone starts with "+", which it never does without a country code.
 */
export function noPhonePlaceholder(): string {
  const letters = Array.from({ length: 8 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
  return `no-phone-${letters}`;
}

/**
 * The rider side of Pick Me, called the way Rider-Web calls it, for the
 * staging-only @crud request spec. NEVER sends a country code, so no request
 * it creates can text anyone (see noPhonePlaceholder). Every request it
 * creates is remembered for cleanup (cancel as the rider, which the rider API
 * allows for pending requests and accepted ones not yet on a run, and which
 * only sends socket frames).
 */
export class PickmeRiderApi {
  readonly created: { uid: string; ownerKey: string }[] = [];

  private constructor(
    private readonly request: APIRequestContext,
    private readonly apiBase: string,
    private readonly orgId: string,
    private readonly token: string | null,
  ) {}

  /** A fresh guest rider (own device id, so own rider_id). */
  static async guest(request: APIRequestContext, hosts: RiderHosts, orgId: string, deviceId: string): Promise<PickmeRiderApi> {
    const org = orgId.toLowerCase();
    const res = await request.post(`${hosts.ride}/api/auth/guest`, {
      data: { device_id: deviceId, orgId: org, forceRemint: false, device_name: "Playwright", device_model: "" },
      timeout: TIMEOUTS.NAVIGATION,
    });
    const body: { code?: number; message?: string; response?: { token?: unknown } } = await res.json().catch(() => ({}));
    const token = body.response?.token;
    if (!res.ok() || typeof token !== "string") {
      throw new Error(`Guest rider token failed: HTTP ${res.status()} code ${body.code} "${body.message}"`);
    }
    return new PickmeRiderApi(request, `${hosts.api}/rider/api/v3`, org, token);
  }

  private headers(ownerKey?: string): Record<string, string> {
    return {
      "Content-Type": "application/json",
      "token-id": this.orgId,
      ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
      ...(ownerKey ? { "x-pickme-key": ownerKey } : {}),
    };
  }

  private async answer(res: APIResponse): Promise<RiderAnswer> {
    const body: { code?: unknown; message?: unknown; response?: Record<string, unknown> } = await res.json().catch(() => ({}));
    return { httpStatus: res.status(), code: Number(body.code), message: String(body.message ?? ""), response: body.response ?? {} };
  }

  async availability(routeId: number): Promise<RiderAnswer> {
    return this.answer(
      await this.request.get(`${this.apiBase}/pick-me-availability`, { params: { route_id: routeId }, headers: this.headers(), timeout: TIMEOUTS.NAVIGATION }),
    );
  }

  /**
   * POST /pick-me-request/ with NO country code (the field is left out, so the
   * rider API stores the placeholder as is). Throws if a caller sneaks one in.
   */
  async create(body: RiderCreateBody): Promise<RiderAnswer> {
    if ("country_code" in (body as Record<string, unknown>) || /\d/.test(body.rider_phone)) {
      throw new Error("PickmeRiderApi.create never sends a country code or a phone number with digits");
    }
    const res = await this.request.post(`${this.apiBase}/pick-me-request/`, { data: body, headers: this.headers(), timeout: TIMEOUTS.NAVIGATION });
    const answer = await this.answer(res);
    const uid = answer.response.uid;
    const ownerKey = answer.response.owner_key;
    if (typeof uid === "string" && typeof ownerKey === "string" && !this.created.some((c) => c.uid === uid)) {
      this.created.push({ uid, ownerKey });
    }
    return answer;
  }

  async read(uid: string, ownerKey?: string): Promise<RiderAnswer> {
    return this.answer(
      await this.request.get(`${this.apiBase}/pick-me-request/${encodeURIComponent(uid)}`, { headers: this.headers(ownerKey), timeout: TIMEOUTS.NAVIGATION }),
    );
  }

  async cancel(uid: string, ownerKey?: string): Promise<RiderAnswer> {
    return this.answer(
      await this.request.post(`${this.apiBase}/pick-me-request/${encodeURIComponent(uid)}/cancel`, {
        data: {},
        headers: this.headers(ownerKey),
        timeout: TIMEOUTS.NAVIGATION,
      }),
    );
  }

  /**
   * Cancel every request this rider created that is still open, then read each
   * back. Returns one line per request ("<uid>: <status>") and throws, after
   * trying all of them, if any is still open.
   */
  async cancelEverythingCreated(): Promise<string[]> {
    const lines: string[] = [];
    const open: string[] = [];
    for (const { uid, ownerKey } of this.created) {
      let status = String((await this.read(uid, ownerKey)).response.status ?? "");
      if (!RIDER_CLOSED_STATUSES.includes(status)) {
        await this.cancel(uid, ownerKey);
        status = String((await this.read(uid, ownerKey)).response.status ?? "");
      }
      lines.push(`${uid}: ${status}`);
      if (!RIDER_CLOSED_STATUSES.includes(status)) open.push(`${uid} (${status})`);
    }
    if (open.length) throw new Error(`Pick Me requests still open after cleanup: ${open.join(", ")}`);
    return lines;
  }
}
