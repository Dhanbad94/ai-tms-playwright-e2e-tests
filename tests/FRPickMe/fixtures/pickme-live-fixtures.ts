import { test as base, expect } from "./pickme-fixtures";
import { FrPickmeRequestsPopup } from "../../../pages/FRPickMe/fr-pickme-requests.page";
import { FrPickmeCreatePanel } from "../../../pages/FRPickMe/fr-pickme-create.page";
import { PickmeDriverAccount, PickmeDriverApi } from "../../../pages/FRPickMe/pickme-driver-api";
import { PickmeRiderSeed, PickmeSeedBody } from "../../../pages/FRPickMe/pickme-rider-seed";
import { envName, envPrefix, PICKME_ORG } from "./pickme-test-data";

/**
 * Fixtures for the Pick Me specs that act on LIVE requests (operator assign /
 * reject): a real request is created through the rider API, the operator acts
 * on it in /dashboard, and the rider API and the driver API read the result.
 *
 *   import { test, expect } from "./fixtures/pickme-live-fixtures";
 *
 * - `pickmeLive`: the staging setup below. Skips anywhere but staging (these
 *   tests create requests and text the team's test phone).
 * - `pickmeRider`: a guest rider; teardown cancels every request it created
 *   and FAILS if one is left open.
 * - `pickmeRouteOpen`: skips (with the API's reason) when the route takes no
 *   requests right now, e.g. "day_over" after the day's last trip.
 * - `seedRequest(name?)`: creates one request on the on-demand stop; returns its uid.
 * - `pickmeDrivers`: the two automation drivers logged in through the driver
 *   API. Skips when their passcodes or the driver gateway credentials are not
 *   set. Teardown ends any trip they left open on the route (unmarked riders
 *   become no-show) and gives back any shuttle they hold.
 * - `requestsPopup`: the bell's Pick Me Requests popup (page object).
 * - `createPanel`: the operator's Create Pick Me Request panel (page object).
 * - `operatorRequests`: uids of requests the OPERATOR created (the rider
 *   cannot cancel those). Teardown closes each one still open through the
 *   driver API (reject; an accepted one goes back to the queue first) and
 *   FAILS if one stays open in the operator's own list.
 *
 * Secrets (never committed; `.env.local` locally, repository secrets in CI):
 *   <PREFIX>_PICKME_DRIVER1_PASSCODE, <PREFIX>_PICKME_DRIVER2_PASSCODE,
 *   <PREFIX>_DRIVER_API_BASIC_USER, <PREFIX>_DRIVER_API_BASIC_PASS
 */

export type PickmeLiveSetup = {
  urls: { ride: string; api: string; driverApi: string };
  route: { id: number; name: string };
  onDemandStop: { id: number; name: string };
  /** The team's test phone: the rider API texts it. Never use another number. */
  riderPhone: { countryCode: string; number: string };
  drivers: [PickmeDriverAccount, PickmeDriverAccount];
};

/** Staging, org AUTOFR (seen 2026-12-05). */
export const PICKME_LIVE_STAGING: PickmeLiveSetup = {
  urls: {
    ride: "https://rider-staging.trackmyshuttle.com",
    api: "https://riderapi-staging.trackmyshuttle.com",
    driverApi: "https://driverapi-staging.trackmyshuttle.com/driver/api/v1",
  },
  route: { id: 2499, name: "E Block Sector 55 Market" },
  onDemandStop: { id: 18607, name: "Sector 57/58 Chowk" },
  riderPhone: { countryCode: "+91", number: "8676913831" },
  drivers: [
    { label: "pickme-driver-1", name: "Automated Android Driver", driverId: 3656, phone: "9205313836", isdCode: "+91", passcodeEnv: "STAGING_PICKME_DRIVER1_PASSCODE" },
    { label: "pickme-driver-2", name: "Automated iOS Driver", driverId: 3657, phone: "9205313837", isdCode: "+91", passcodeEnv: "STAGING_PICKME_DRIVER2_PASSCODE" },
  ],
};

/** Rider names keep letters only in the rider app; seeded names follow suit. */
export function liveRiderName(): string {
  const letters = Date.now().toString(36).replace(/[^a-z]/g, "").slice(-6) || "seed";
  return `QA PM ${letters}`;
}

type PickmeLiveFixtures = {
  pickmeLive: PickmeLiveSetup;
  pickmeRider: PickmeRiderSeed;
  pickmeRouteOpen: void;
  seedRequest: (riderName?: string) => Promise<string>;
  pickmeDrivers: [PickmeDriverApi, PickmeDriverApi];
  requestsPopup: FrPickmeRequestsPopup;
  createPanel: FrPickmeCreatePanel;
  operatorRequests: string[];
};

export const test = base.extend<PickmeLiveFixtures>({
  pickmeLive: async ({}, use, testInfo) => {
    testInfo.skip(envName() !== "staging", `Live Pick Me requests are created on staging only (ENV=${envName()})`);
    await use(PICKME_LIVE_STAGING);
  },

  pickmeRider: async ({ pickmeLive, playwright }, use, testInfo) => {
    const request = await playwright.request.newContext();
    const rider = await PickmeRiderSeed.guest(request, pickmeLive.urls, PICKME_ORG.trackingId, `pw-op-${testInfo.workerIndex}-${Date.now()}`);
    try {
      await use(rider);
    } finally {
      try {
        await rider.cancelEverythingCreated();
      } finally {
        await request.dispose();
      }
    }
  },

  pickmeRouteOpen: async ({ pickmeLive, pickmeRider }, use, testInfo) => {
    const availability = await pickmeRider.availability(pickmeLive.route.id);
    testInfo.skip(!availability.open, `Route ${pickmeLive.route.id} takes no Pick Me requests now: ${availability.reason} "${availability.message}"`);
    await use();
  },

  seedRequest: async ({ pickmeLive, pickmeRider, pickmeRouteOpen }, use) => {
    void pickmeRouteOpen; // dependency only: skip before creating anything when the route is closed
    await use(async (riderName = liveRiderName()) => {
      const body: PickmeSeedBody = {
        route_id: pickmeLive.route.id,
        stop_id: pickmeLive.onDemandStop.id,
        requested_capacity: 1,
        rider_name: riderName,
        country_code: pickmeLive.riderPhone.countryCode,
        rider_phone: pickmeLive.riderPhone.number,
        note: "Playwright automation - cancelled automatically",
      };
      return pickmeRider.create(body);
    });
  },

  // Depends on pickmeRider so it is torn down FIRST: the trip ends before the
  // rider's cleanup reads the requests (a rider cannot cancel on a running trip).
  pickmeDrivers: async ({ pickmeLive, pickmeRider, playwright }, use, testInfo) => {
    void pickmeRider;
    const prefix = envPrefix();
    const basicAuth = { username: process.env[`${prefix}_DRIVER_API_BASIC_USER`] || "", password: process.env[`${prefix}_DRIVER_API_BASIC_PASS`] || "" };
    const missing = [
      ...pickmeLive.drivers.map((d) => d.passcodeEnv),
      `${prefix}_DRIVER_API_BASIC_USER`,
      `${prefix}_DRIVER_API_BASIC_PASS`,
    ].filter((name) => !process.env[name]);
    testInfo.skip(missing.length > 0, `Driver API secrets are not set: ${missing.join(", ")}`);
    const request = await playwright.request.newContext();
    const api = { baseUrl: pickmeLive.urls.driverApi, basicAuth };
    const drivers: [PickmeDriverApi, PickmeDriverApi] = [
      await PickmeDriverApi.login(request, api, pickmeLive.drivers[0]),
      await PickmeDriverApi.login(request, api, pickmeLive.drivers[1]),
    ];
    try {
      await use(drivers);
    } finally {
      try {
        for (const driver of drivers) {
          await driver.finishOpenTrip(pickmeLive.route.id);
          await driver.releaseShuttle();
        }
      } finally {
        await request.dispose();
      }
    }
  },

  requestsPopup: async ({ page }, use) => {
    await use(new FrPickmeRequestsPopup(page));
  },

  createPanel: async ({ page }, use) => {
    await use(new FrPickmeCreatePanel(page));
  },

  // Depends on the drivers: torn down before them, while their sessions can still reject.
  operatorRequests: async ({ pickmeDrivers, pickmeLive, pickmeApi }, use) => {
    const uids: string[] = [];
    await use(uids);
    // An assign the page sent just before the test ended can still land after
    // a first close (staging answers in up to ~20 s): close, wait, check
    // again, up to three rounds.
    const close = async (uid: string) => {
      for (const driver of pickmeDrivers) {
        if ((await driver.findRequest(pickmeLive.route.id, uid))?.accepted_by_me) await driver.moveToQueue(uid);
      }
      if ((await pickmeDrivers[0].findRequest(pickmeLive.route.id, uid))?.status === "pending") await pickmeDrivers[0].reject(uid);
    };
    const openStatus = async (uid: string) => {
      const rows = (await pickmeApi.requests()).data.today as { uid?: string; status?: string }[];
      const status = rows.find((r) => r.uid === uid)?.status;
      return status === "pending" || status === "accepted" ? status : null;
    };
    const leftOpen: string[] = [];
    for (const uid of uids) {
      let status: string | null = null;
      for (let round = 0; round < 3; round++) {
        await close(uid);
        await new Promise((resolve) => setTimeout(resolve, 5_000));
        status = await openStatus(uid);
        if (!status) break;
      }
      if (status) leftOpen.push(`${uid} (${status})`);
    }
    if (leftOpen.length) throw new Error(`Operator-created Pick Me requests left open after cleanup: ${leftOpen.join(", ")}`);
  },
});

export { expect };
