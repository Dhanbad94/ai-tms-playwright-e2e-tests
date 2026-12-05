/**
 * Test data for On-Demand ASAP operation mode specs.
 *
 * Reuses the ASAP org config and credentials from the ASAPSettings fixtures, so
 * there is one source of truth for the test org.
 */
export { getBaseUrl, getCredentials, ASAP_ORG_CONFIG } from "../../ASAPSettings/fixtures/test-data";

/** Fixed data in the ODASAP test org (observed on staging, 2026-12-04). */
export const ASAP_MODE_DATA = {
  /**
   * Two of the on-demand stops offered in Create New Request (pick-up and drop-off).
   * The org has more (10 on 2026-12-04). Form / dispatch specs pick the first two
   * at run time: other suites rename stops in this shared org.
   */
  stops: ["Automated OD ASAP", "Terminal 5E"],
  /** Drivers that always exist in the test org */
  drivers: ["Automation Driver", "Automation Driver 2"],
  /**
   * Driver with NO shuttle. Picking it in the form sends no request; picking a
   * driver with a shuttle triggers route-calculation POSTs, so read-only tests use this one.
   */
  driverWithoutShuttle: "Automation Driver 2",
} as const;

/**
 * Phone inputs for Create New Request validation (never submitted). The form's
 * default country is India (+91), so "valid" means valid there.
 */
export const FORM_PHONES = {
  valid: "9876543210",
  /** 10+ digits but not a valid number: shows the format hint */
  invalidLong: ["0000000000", "5555555555"],
  /** Under 10 digits: no hint while typing, still blocked on submit */
  short: "99999",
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
