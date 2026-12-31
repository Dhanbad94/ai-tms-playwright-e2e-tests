import { APIRequestContext, APIResponse } from "@playwright/test";
import { TIMEOUTS } from "../../constants";

/** GET web/dashboard/pickmeRequests (Dashboard::pickmeRequests). */
export type PickmeRequestsResponse = {
  status: boolean;
  code?: string;
  message: string;
  timezone?: string;
  next_change_at?: number | null;
  server_time?: number;
  data: { today: Record<string, unknown>[]; history: Record<string, unknown>[]; held?: unknown[] };
};

/**
 * The operator web's own Pick Me read endpoints, called the way the dashboard
 * calls them (AJAX GET with the session cookie). Read-only: this class has no
 * method that writes. Assign / reject go to the driver server and creating a
 * request goes through pickmeCreateRequest; neither belongs here.
 *
 * TMSLive: controllers/Dashboard.php pickmeRequests (4218), pickmeShuttle
 * (4319), pickmeAvailability (4587), pickmeCreateOptions (4705). Each takes the
 * org from the session, never from the request.
 *
 * Pass a request context that carries the session, e.g. `page.request` or
 * `context.request`.
 */
export class PickmeApi {
  /** CodeIgniter's is_ajax_request() looks for this header; without it the endpoints refuse. */
  static readonly AJAX = { "X-Requested-With": "XMLHttpRequest" } as const;

  constructor(
    private readonly request: APIRequestContext,
    private readonly baseUrl: string,
  ) {}

  private get(path: string, options: { ajax?: boolean; followRedirects?: boolean } = {}): Promise<APIResponse> {
    return this.request.get(`${this.baseUrl}/${path}`, {
      headers: options.ajax === false ? {} : PickmeApi.AJAX,
      maxRedirects: options.followRedirects === false ? 0 : undefined,
      // Staging answers these in 1-20s under load; the 10s action timeout is too tight.
      timeout: TIMEOUTS.NAVIGATION,
    });
  }

  /** Raw response, for status / redirect checks. */
  raw(path: string, options: { ajax?: boolean; followRedirects?: boolean } = {}): Promise<APIResponse> {
    return this.get(path, options);
  }

  async requests(query = ""): Promise<PickmeRequestsResponse> {
    return (await this.get(`web/dashboard/pickmeRequests${query}`)).json();
  }

  async createOptions(): Promise<{ status: boolean; code?: string; data?: { org: string; routes: PickmeCreateRoute[]; /** Operation Settings "Maximum riders per request" (since 2026-12-08). */ max_riders?: number } }> {
    return (await this.get("web/dashboard/pickmeCreateOptions")).json();
  }

  async shuttle(vin?: string): Promise<{ status: boolean; message: string; data: { operation: unknown; stops: unknown[]; pickme: unknown[] } }> {
    const query = vin === undefined ? "" : `?vin=${encodeURIComponent(vin)}`;
    return (await this.get(`web/dashboard/pickmeShuttle${query}`)).json();
  }

  /** Asks the rider API whether a route takes Pick Me now (read-only on both sides). */
  async availability(routeId: number | string): Promise<{ status: boolean; code?: string; message?: string; data?: { open: boolean; message: string } }> {
    return (await this.get(`web/dashboard/pickmeAvailability?route_id=${encodeURIComponent(String(routeId))}`)).json();
  }
}

export type PickmeCreateRoute = {
  route_id: number;
  route_name: string;
  route_color: string;
  stops: { stop_id: number; name: string; latitude: number; longitude: number }[];
};
