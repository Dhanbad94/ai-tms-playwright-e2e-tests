/**
 * Test data for On-Demand ASAP operation mode specs.
 *
 * Reuses the ASAP org config and credentials from the ASAPSettings fixtures, so
 * there is one source of truth for the test org.
 */
export { getBaseUrl, getCredentials, ASAP_ORG_CONFIG } from "../../ASAPSettings/fixtures/test-data";

/** Fixed data in the ODASAP test org (observed on staging, 2026-12-04). */
export const ASAP_MODE_DATA = {
  /** Pre-defined on-demand stops offered in Create New Request (pick-up and drop-off) */
  stops: ["Automated OD ASAP", "Terminal 5E"],
  /** Drivers that always exist in the test org */
  drivers: ["Automation Driver", "Automation Driver 2"],
} as const;

/**
 * Prefix for every rider these specs create. Requests named "PWRider..." come
 * from the rider-app suite, which writes to the same org, so tests must find
 * their own requests by this unique prefix, never assume an empty queue.
 */
export const ASAP_RIDER_PREFIX = "QA-ASAP";

/** Unique rider name for one test, e.g. "QA-ASAP-1765000000000-3". */
export function uniqueRiderName(workerIndex: number): string {
  return `${ASAP_RIDER_PREFIX}-${Date.now()}-${workerIndex}`;
}
