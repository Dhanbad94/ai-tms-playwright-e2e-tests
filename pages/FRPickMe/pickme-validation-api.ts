import type { APIRequestContext, APIResponse, Page } from "@playwright/test";
import { TIMEOUTS } from "../../constants";
import type { RiderHosts } from "./pickme-rider-api";

/**
 * Raw calls for the Pick Me validation spec (PM-API-004 / 006 / 010,
 * PM-RID-004 / 008, PM-CRT-012). Two sides:
 *
 * - `PickmeRawRider`: POST /pick-me-request/ with any body and any headers
 *   (missing fields, wrong types, a forged x-pickme-operator, no token), and
 *   GET /stops-list/. Like PickmeRiderApi it NEVER sends a country code or a
 *   rider_phone with digits, so nothing it creates can text anyone. Anything a
 *   call does create is remembered and cancelled as the rider by
 *   cancelEverythingCreated().
 * - `operatorCreateCheck`: POST web/dashboard/pickmeCreateRequest from the
 *   operator's page with an EMPTY country code, always. TMSLive refuses an
 *   empty country code before it calls the rider API (Dashboard.php
 *   pickmeCreateRequest collects every field error first), so the call can
 *   only ever answer with field errors: nothing is created or texted.
 */

export type RawAnswer = { httpStatus: number; code: number; message: string; response: Record<string, unknown> };

export class PickmeRawRider {
  readonly created: { uid: string; ownerKey: string }[] = [];

  private constructor(
    private readonly request: APIRequestContext,
    private readonly apiBase: string,
    private readonly orgId: string,
    private readonly token: string,
  ) {}

  /** A fresh guest rider, minted the way Rider-Web does (/api/auth/guest). */
  static async guest(request: APIRequestContext, hosts: RiderHosts, orgId: string, deviceId: string): Promise<PickmeRawRider> {
    const org = orgId.toLowerCase();
    const res = await request.post(`${hosts.ride}/api/auth/guest`, {
      data: { device_id: deviceId, orgId: org, forceRemint: false, device_name: "Playwright", device_model: "" },
      timeout: TIMEOUTS.NAVIGATION,
    });
    const body: { response?: { token?: unknown } } = await res.json().catch(() => ({}));
    if (!res.ok() || typeof body.response?.token !== "string") throw new Error(`Guest rider token failed: HTTP ${res.status()}`);
    return new PickmeRawRider(request, `${hosts.api}/rider/api/v3`, org, body.response.token);
  }

  private headers(auth: "guest" | "none" | "invalid", extra: Record<string, string>): Record<string, string> {
    const authorization = auth === "guest" ? `Bearer ${this.token}` : auth === "invalid" ? "Bearer not-a-valid-token" : undefined;
    return { "Content-Type": "application/json", "token-id": this.orgId, ...(authorization ? { Authorization: authorization } : {}), ...extra };
  }

  private async answer(res: APIResponse): Promise<RawAnswer> {
    const body: { code?: unknown; message?: unknown; response?: Record<string, unknown> } = await res.json().catch(() => ({}));
    return { httpStatus: res.status(), code: Number(body.code), message: String(body.message ?? ""), response: body.response ?? {} };
  }

  /**
   * POST /pick-me-request/ with this body as is (fields may be missing or of
   * the wrong type). Throws, before sending, on a country code or a phone with digits.
   */
  async create(
    body: Record<string, unknown>,
    options: { auth?: "guest" | "none" | "invalid"; headers?: Record<string, string> } = {},
  ): Promise<RawAnswer> {
    if ("country_code" in body || /\d/.test(String(body.rider_phone ?? ""))) {
      throw new Error("PickmeRawRider.create never sends a country code or a phone number with digits");
    }
    const res = await this.request.post(`${this.apiBase}/pick-me-request/`, {
      data: body,
      headers: this.headers(options.auth ?? "guest", options.headers ?? {}),
      timeout: TIMEOUTS.NAVIGATION,
    });
    const answer = await this.answer(res);
    const { uid, owner_key: ownerKey } = answer.response;
    if (typeof uid === "string" && typeof ownerKey === "string" && !this.created.some((c) => c.uid === uid)) this.created.push({ uid, ownerKey });
    return answer;
  }

  async read(uid: string, ownerKey: string): Promise<RawAnswer> {
    return this.answer(
      await this.request.get(`${this.apiBase}/pick-me-request/${encodeURIComponent(uid)}`, {
        headers: this.headers("guest", { "x-pickme-key": ownerKey }),
        timeout: TIMEOUTS.NAVIGATION,
      }),
    );
  }

  /** Every stop id the route serves (GET /stops-list/), on-demand or not. */
  async stopIds(routeId: number): Promise<number[]> {
    const answer = await this.answer(
      await this.request.get(`${this.apiBase}/stops-list/`, { params: { route_id: routeId }, headers: this.headers("guest", {}), timeout: TIMEOUTS.NAVIGATION }),
    );
    const stops = (answer.response.stops ?? []) as { id?: unknown }[];
    return stops.map((s) => Number(s.id)).filter((id) => Number.isInteger(id) && id > 0);
  }

  /** Cancel (as the rider) whatever a call created; returns "<uid>: <status>" lines and throws if one stays open. */
  async cancelEverythingCreated(): Promise<string[]> {
    const lines: string[] = [];
    const open: string[] = [];
    for (const { uid, ownerKey } of this.created) {
      let status = String((await this.read(uid, ownerKey)).response.status ?? "");
      if (!["cancelled", "rejected", "declined", "expired"].includes(status)) {
        await this.request.post(`${this.apiBase}/pick-me-request/${encodeURIComponent(uid)}/cancel`, {
          data: {},
          headers: this.headers("guest", { "x-pickme-key": ownerKey }),
          timeout: TIMEOUTS.NAVIGATION,
        });
        status = String((await this.read(uid, ownerKey)).response.status ?? "");
      }
      lines.push(`${uid}: ${status}`);
      if (!["cancelled", "rejected", "declined", "expired"].includes(status)) open.push(`${uid} (${status})`);
    }
    if (open.length) throw new Error(`Requests still open after cancel: ${open.join(", ")}`);
    return lines;
  }
}

export type OperatorCreateFields = { route_id: number; stop_id: number; riders: number | string; rider_name: string; rider_phone: string; note: string };
export type OperatorCreateAnswer = { httpStatus: number; status?: boolean; code?: string; message?: string; errors?: Record<string, string> };

/**
 * POST web/dashboard/pickmeCreateRequest from the signed-in page, ALWAYS with
 * an empty country code (see the file comment: it can only be refused).
 * `csrf`: "page" sends the page's token, "none" leaves it out, "wrong" sends a bad one.
 */
export async function operatorCreateCheck(page: Page, fields: OperatorCreateFields, csrf: "page" | "none" | "wrong" = "page"): Promise<OperatorCreateAnswer> {
  return page.evaluate(
    async ({ fields, csrf }) => {
      const w = window as unknown as { csrfToken?: string; base_url: string };
      const form = new URLSearchParams();
      if (csrf === "page") form.set("csrf_token", w.csrfToken ?? "");
      if (csrf === "wrong") form.set("csrf_token", "0".repeat(32));
      for (const [key, value] of Object.entries(fields)) form.set(key, String(value));
      form.set("country_code", "");
      const res = await fetch(`${w.base_url}web/dashboard/pickmeCreateRequest`, {
        method: "POST",
        body: form,
        headers: { "X-Requested-With": "XMLHttpRequest" },
        redirect: "manual",
      });
      const body = await res.json().catch(() => ({}));
      return { httpStatus: res.status, ...body };
    },
    { fields, csrf },
  );
}
