import { Page, Route } from "@playwright/test";
import { TIMEOUTS } from "../../constants";

/**
 * Simulated failures for the dashboard's Pick Me UI (plan PM-BELL-006,
 * PM-ASG-006, PM-MAP-010). Everything here answers or aborts the page's own
 * requests in the browser; nothing reaches a server that could change data.
 *
 * - `PickmeRequestsMock`: web/dashboard/pickmeRequests (the bell's list).
 *   Modes: pass through, HTTP error, server refusal {status:false, code},
 *   a non-JSON body, or the real answer plus one FAKE pending request built
 *   from a real History row (so the card has the server's real shape).
 * - `blockDriverApi`: the driver server's pickme-drivers fails; pickme-action
 *   (assign / decline) is ALWAYS aborted and counted, so no test can assign.
 * - `blockGoogleMaps`: the Google Maps SDK and tiles (maps.googleapis.com,
 *   maps.gstatic.com) fail. Fonts stay.
 * - `blockRouting`: the routing provider fails, both ways the org can be set
 *   up (TMSLive map-service.js, MAP_SERVICE_CONFIG.service):
 *     graphhopper → the PHP proxy POST /maps/directions and /maps/distance-matrix
 *     google      → the SDK's DirectionsService / DistanceMatrixService calls
 *   and counts the routing calls the page made.
 */

export const FAKE_REQUEST_ID = 990000001;
export const FAKE_REQUEST_UID = "01QAPMFAKEMOCKREQUEST00001";
export const FAKE_RIDER_NAME = "QA PM Mock";

type RequestsBody = { status: boolean; data?: { today?: Record<string, unknown>[]; history?: Record<string, unknown>[]; held?: unknown[] } } & Record<string, unknown>;

export type RequestsMode =
  | { kind: "pass" }
  | { kind: "http"; status: number }
  | { kind: "refuse"; code: string; message: string }
  | { kind: "garbage" }
  | { kind: "fakePending" };

export class PickmeRequestsMock {
  mode: RequestsMode = { kind: "pass" };
  /** How many pickmeRequests calls the page made since install. */
  calls = 0;

  private constructor(private readonly page: Page) {}

  static async install(page: Page, mode: RequestsMode = { kind: "pass" }): Promise<PickmeRequestsMock> {
    const mock = new PickmeRequestsMock(page);
    mock.mode = mode;
    await page.route(/\/web\/dashboard\/pickmeRequests\b/, (route) => mock.handle(route));
    return mock;
  }

  private async handle(route: Route): Promise<void> {
    this.calls++;
    const mode = this.mode;
    if (mode.kind === "http") return route.fulfill({ status: mode.status, contentType: "text/html", body: `<h1>${mode.status}</h1>` });
    if (mode.kind === "garbage") return route.fulfill({ status: 200, contentType: "text/html", body: "<html><body>Bad gateway</body></html>" });
    if (mode.kind === "refuse") return route.fulfill({ json: { status: false, code: mode.code, message: mode.message } });
    // Staging answers pickmeRequests in 1-20 s; the 10 s action timeout is too tight.
    const response = await route.fetch({ timeout: TIMEOUTS.NAVIGATION });
    if (mode.kind === "pass") return route.fulfill({ response });
    const body = (await response.json()) as RequestsBody;
    const template = body.data?.history?.[0] ?? body.data?.today?.[0];
    if (!body.status || !template) return route.fulfill({ response, json: body });
    const fake = {
      ...template,
      id: FAKE_REQUEST_ID,
      uid: FAKE_REQUEST_UID,
      // renderPickmeToday drops rows with bucket "history" (the template is a History row).
      bucket: "active",
      status: "pending",
      state: "pending",
      label: "Pending",
      responded_at: null,
      closed_at: null,
      picked_up_ts: null,
      pickup_status: null,
      is_open: true,
      rider_name: FAKE_RIDER_NAME,
      rider_count: 1,
      driver_name: null,
      assigned_driver_id: null,
      operation_id: null,
    };
    body.data = { ...body.data, today: [fake, ...(body.data?.today ?? []).filter((r) => r.id !== FAKE_REQUEST_ID)] };
    return route.fulfill({ response, json: body });
  }
}

/** pickme-drivers fails (HTTP 500, or a refusal body when `refuse`); pickme-action is always aborted. Returns the counts. */
export async function blockDriverApi(page: Page, options: { refuse?: boolean } = {}): Promise<{ driverLists: () => number; actions: () => number }> {
  let driverLists = 0;
  let actions = 0;
  await page.route(/\/driver\/api\/v1\/pickme-drivers\b/, (route) => {
    driverLists++;
    return options.refuse
      ? route.fulfill({ json: { code: 500, message: "Simulated failure", data: null } })
      : route.fulfill({ status: 500, contentType: "text/plain", body: "Simulated failure" });
  });
  await page.route(/\/driver\/api\/v1\/pickme-action\b/, (route) => {
    actions++;
    return route.abort();
  });
  return { driverLists: () => driverLists, actions: () => actions };
}

/** The Google Maps SDK and tiles fail to load (fonts.googleapis.com is left alone). */
export async function blockGoogleMaps(page: Page): Promise<void> {
  await page.route(/^https:\/\/maps\.(googleapis|gstatic)\.com\//, (route) => route.abort("connectionrefused"));
}

/** Routing fails whichever provider the org uses; returns how many routing calls the page made. */
export async function blockRouting(page: Page): Promise<() => number> {
  let calls = 0;
  await page.route(/\/maps\/(directions|distance-matrix)\b/, (route) => {
    calls++;
    return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ status: "UNAVAILABLE", message: "Simulated GraphHopper outage" }) });
  });
  await page.route(/maps\.googleapis\.com\/.*(DirectionsService|DistanceMatrixService)/, (route) => {
    calls++;
    return route.abort("connectionrefused");
  });
  return () => calls;
}
