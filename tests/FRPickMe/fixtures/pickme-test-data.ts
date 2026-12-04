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
 * Prefix for everything these specs create (rider names, notes, routes...).
 * Never assume an empty list: find your own data by this prefix.
 */
export const PICKME_PREFIX = "QA-PM";

/** Unique name for one test, e.g. "QA-PM-1765000000000-3". */
export function uniquePickmeName(workerIndex: number): string {
  return `${PICKME_PREFIX}-${Date.now()}-${workerIndex}`;
}
