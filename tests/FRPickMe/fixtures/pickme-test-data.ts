/**
 * Test data for Pick Me (Fixed Route mode) specs.
 *
 * The Pick Me org is a separate org from the ODASAP org used by the ASAP
 * folders, with its own Manager and Operator. Their credentials follow
 * `<PREFIX>_PICKME_<ROLE>_EMAIL/PASSWORD` in `.env.local` / CI secrets
 * (only STAGING_ exists today). Never fall back to the ASAP org's
 * `<PREFIX>_MANAGER_*` credentials.
 */
import * as dotenv from "dotenv";
import type { ScheduleRow } from "../../../pages/FRPickMe/fr-schedule-time";
dotenv.config({ path: ".env.local", quiet: true });

export { getBaseUrl } from "../../ASAPSettings/fixtures/test-data";

export type PickmeRole = "manager" | "operator";

const ENV = (process.env.ENV || "staging").toLowerCase();

/** Credential prefix for the active environment, as in the rest of the suite. */
export function envPrefix(): string {
  if (ENV === "preproduction" || ENV === "preprod") return "PREPRODUCTION";
  if (ENV === "production" || ENV === "prod") return "PROD";
  return "STAGING";
}

/** Short name of the active environment, used in auth file names. */
export function envName(): string {
  return envPrefix().toLowerCase();
}

/** Credentials of the Pick Me org's user for a role; empty strings when not configured. */
export function getPickmeCredentials(role: PickmeRole): { email: string; password: string } {
  const key = `${envPrefix()}_PICKME_${role.toUpperCase()}`;
  return {
    email: process.env[`${key}_EMAIL`] || "",
    password: process.env[`${key}_PASSWORD`] || "",
  };
}

/** True when the role's credentials are set (not missing, not a placeholder). */
export function hasPickmeCredentials(role: PickmeRole): boolean {
  const { email, password } = getPickmeCredentials(role);
  return !!email && !!password && !email.includes("example.com");
}

/**
 * Storage-state file of a Pick Me role. Its own file per environment and role,
 * so it never overwrites the suite's playwright/.auth/<env>.json (ASAP org).
 */
export function pickmeAuthFile(role: PickmeRole): string {
  return `playwright/.auth/${envName()}-pickme-${role}.json`;
}

/**
 * The Pick Me org on staging (observed 2026-12-04). Display values only:
 * the guard decides from the page, not from these.
 */
export const PICKME_ORG = {
  name: "Automated FR Org",
  trackingId: "AUTOFR",
  timezone: "Asia/Kolkata",
} as const;

/** Values the FR Operation Settings page can show (TMSLive fr-operation-setting.php). */
export const PICKME_SETTING_VALUES = {
  availability: ["any", "schedule"],
  assignment: ["driver", "operator"],
} as const;

/**
 * The persistent "strong" Route Schedule: test data that STAYS (never edited
 * or deleted by a test). Created through Settings > Route Schedule by the Pick
 * Me Manager on 2026-12-05 (staging, schedule id 183 then). Org time
 * (Asia/Kolkata):
 *
 * | Days     | Windows                                                        | Trips |
 * |----------|----------------------------------------------------------------|-------|
 * | Mon-Fri  | 06:00-10:00 every 30 · 12:00-14:00 every 60 · 16:00-22:00 every 30 | 25 a day, first 06:00, last 22:00 |
 * | Sat      | 08:00-14:00 every 60                                           | 7, first 08:00, last 14:00 |
 * | Sun      | No Service                                                     | 0     |
 *
 * So, on most days and at most times, the route is in one of the states the
 * Pick Me rules care about: before the first trip, between trips (two gaps on
 * weekdays), after the last trip, or a day without trips (Sunday).
 *
 * Record only: tests read the live schedule (metaData.schedules) and the
 * org-timezone time at run time and never assert these values as the truth.
 * PM-SCH-002 notes a drift from this record as an annotation.
 */
export const PICKME_PERSISTENT_SCHEDULE: {
  createdOn: string;
  scheduleId: number;
  routeId: number;
  routeName: string;
  rows: ScheduleRow[];
} = {
  createdOn: "2026-12-05",
  scheduleId: 183,
  routeId: 2499,
  routeName: "E Block Sector 55 Market",
  rows: [
    {
      days: "1,2,3,4,5",
      times: [
        { from: "06:00 AM", to: "10:00 AM", interval: "30" },
        { from: "12:00 PM", to: "02:00 PM", interval: "60" },
        { from: "04:00 PM", to: "10:00 PM", interval: "30" },
      ],
    },
    { days: "6", times: [{ from: "08:00 AM", to: "02:00 PM", interval: "60" }] },
    { days: "7", times: [{ from: "No Service", to: "", interval: "0" }] },
  ],
};

/**
 * The route kept WITHOUT a schedule (the "unscheduled" half of the pair) and
 * reserved for the @crud spec's temporary schedules, which live only for one
 * test. Any schedule found on it is treated as a leftover of a crashed run
 * once it is older than PICKME_STALE_AFTER_MS (its newest generated trip, by
 * ULID time). Never put a real schedule on this route.
 */
export const PICKME_TEMP_SCHEDULE_ROUTE = { routeId: 2500, routeName: "Lt. Vijyant Thapar Marg" } as const;

/**
 * Rider-Web and rider API hosts on staging, the way Rider-Web calls them (the
 * rider-app test repo's rider-config.ts). Public hosts, no credential. Only the
 * staging-only @crud specs use them, and only through PickmeRiderApi, which
 * never sends a phone number.
 */
export const PICKME_RIDER_HOSTS = {
  ride: "https://rider-staging.trackmyshuttle.com",
  api: "https://riderapi-staging.trackmyshuttle.com",
} as const;

/** A temporary schedule older than this is a crashed run's leftover and is swept. */
export const PICKME_STALE_AFTER_MS = 30 * 60 * 1000;

/**
 * Prefix for everything these specs create (rider names, notes, routes...).
 * Never assume an empty list: find your own data by this prefix.
 */
export const PICKME_PREFIX = "QA-PM";

/** Unique name for one test, e.g. "QA-PM-1765000000000-3". */
export function uniquePickmeName(workerIndex: number): string {
  return `${PICKME_PREFIX}-${Date.now()}-${workerIndex}`;
}
