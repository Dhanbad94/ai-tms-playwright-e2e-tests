import { test, expect } from "./fixtures/pickme-live-fixtures";
import { getBaseUrl, PICKME_ORG } from "./fixtures/pickme-test-data";
import { TIMEOUTS } from "../../constants";

/**
 * Pick Me requests nobody serves are closed at the end of the day (plan
 * PM-LIFE-004/005/006, scenario S4 of TMSLive
 * docs/pickme-route-schedule-simulation/PICKME-REQUEST-EXPIRY.md).
 *
 * The driver server's sweep (tms-driver global/pickme_expire.js, every 60 s)
 * closes a request once no trip of its service day can carry it: the day's
 * last trip departed more than the grace (15 min, frNextTripBufferMin; AUTOFR
 * sets no pickme_expire_grace_min) ago and no run is driving.
 *   - pending  → status expired, close_reason no_trip_left
 *   - accepted, its driver never ran a trip → status expired, close_reason not_served
 * The dashboard then lists it in History as "Expired" with the reason the
 * rider was told (Pickme_Lifecycle::$closeReasons = tms-driver EXPIRE_REASONS).
 *
 * - Real time, no settings changed: the test is made shortly before route
 *   2499's last trip (weekdays 22:00 IST) and waits for the sweep, so it runs
 *   only from the evening workflow (scheduled-pickme-expiry.yml), which sets
 *   PICKME_EXPIRY=1. Elsewhere it skips.
 * - The team phone holds one open request at a time, so one case per evening:
 *   Mon/Wed/Fri pending, Tue/Thu accepted (PICKME_EXPIRY_CASE overrides).
 * - Staging only, @crud; up to ~45 min per run.
 */

test.use({ pickmeRole: "operator" });
test.describe.configure({ mode: "serial", timeout: 60 * 60_000 });

/** tms-driver frNextTripBufferMin: minutes after a trip departs during which it can still take a request. */
const GRACE_MS = 15 * 60_000;
/** One sweep a minute, plus staging lag. */
const SWEEP_MS = 5 * 60_000;
/** Never hold the team phone longer than this before the deadline. */
const MAX_LEAD_MS = 45 * 60_000;

/** tms-driver fr_pickme.EXPIRE_REASONS, word for word. */
const CLOSE_REASONS = {
  no_trip_left: "The last shuttle of the day has gone.",
  not_served: "The shuttle that accepted this request did not run.",
} as const;

type ExpiryCase = "pending" | "accepted";

/** The case this evening runs: PICKME_EXPIRY_CASE, else by the org's weekday. */
function eveningCase(): ExpiryCase {
  const forced = process.env.PICKME_EXPIRY_CASE;
  if (forced === "pending" || forced === "accepted") return forced;
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: PICKME_ORG.timezone, weekday: "short" }).format(new Date());
  return weekday === "Tue" || weekday === "Thu" ? "accepted" : "pending";
}

/** Epoch ms of `secs` after the start of `serviceDate` in `zone` (24:30 = 00:30 the next day). */
function wallClock(serviceDate: string, secs: number, zone: string): number {
  const [y, m, d] = serviceDate.split("-").map(Number) as [number, number, number];
  const naive = Date.UTC(y, m - 1, d) + secs * 1000;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(naive));
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const zoneAsUtc = Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second"));
  return naive - (zoneAsUtc - naive);
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-GB", { timeZone: PICKME_ORG.timezone, hour: "2-digit", minute: "2-digit" });

test.describe("Pick Me — a request nobody serves is closed after the day's last trip @fr-pickme @operator @crud @e2e", () => {
  test.beforeEach(() => {
    test.skip(process.env.PICKME_EXPIRY !== "1", "real-time expiry: runs only from the evening workflow (PICKME_EXPIRY=1)");
  });

  for (const kind of ["pending", "accepted"] as const) {
    const title =
      kind === "pending"
        ? "PM-LIFE-006 / LIFE-004: a request no driver answers stays Pending until the last trip + 15 min, then the sweep closes it: rider \"expired\", History \"Expired · The last shuttle of the day has gone.\" @regression"
        : "PM-LIFE-005: a request a driver accepted but never drove a trip for is closed after the last trip + 15 min: rider \"expired\", History \"Expired · The shuttle that accepted this request did not run.\", the driver no longer holds it @regression";

    test(title, async ({ page, seedRequest, pickmeRider, pickmeApi, pickmeDrivers, pickmeLive, frDashboardPage, requestsPopup }) => {
      test.skip(eveningCase() !== kind, `this evening runs the ${eveningCase()} case (one open request per phone)`);
      const [driver] = pickmeDrivers;
      const reasonKey = kind === "pending" ? "no_trip_left" : "not_served";

      const uid = await seedRequest(kind === "pending" ? "QA PM Expiry" : "QA PM Not Served");

      const { id, deadline } = await test.step("the request is booked on today's service day; read the day's last trip", async () => {
        const row = ((await pickmeApi.requests()).data.today as Record<string, unknown>[]).find((r) => r.uid === uid);
        expect(row, "the new request is in the dashboard's Active list").toBeTruthy();
        expect(row!.status).toBe("pending");
        expect(row!.last_depart_secs, "the route has a schedule today (last_depart_secs)").not.toBeNull();
        const lastTrip = wallClock(String(row!.service_date), Number(row!.last_depart_secs), PICKME_ORG.timezone);
        const lead = lastTrip + GRACE_MS - Date.now();
        test.skip(lastTrip <= Date.now(), `the day's last trip (${clock(lastTrip)}) has already left`);
        test.skip(lead > MAX_LEAD_MS, `the day's last trip is ${clock(lastTrip)}: too far ahead to wait for`);
        test.info().annotations.push({ type: "expiry", description: `${kind}: last trip ${clock(lastTrip)}, sweep due from ${clock(lastTrip + GRACE_MS)}` });
        return { id: String(row!.id), deadline: lastTrip + GRACE_MS };
      });

      if (kind === "accepted") {
        await test.step("a driver accepts it, then drives no trip (driver API)", async () => {
          const accepted = await driver.accept(uid);
          expect(accepted.code, accepted.message).toBe(200);
          expect((await pickmeRider.read(uid)).response.status).toBe("accepted");
        });
      }

      await test.step(`until the last trip + 15 min (${clock(deadline)}) the request stays open`, async () => {
        await expect
          .poll(() => Date.now(), { timeout: deadline - Date.now() + 60_000, intervals: [30_000] })
          .toBeGreaterThanOrEqual(deadline - 60_000);
        expect((await pickmeRider.read(uid)).response.status).toBe(kind);
      });

      await test.step("the sweep closes it within a few minutes: the rider reads \"expired\"", async () => {
        await expect
          .poll(async () => String((await pickmeRider.read(uid)).response.status ?? ""), { timeout: SWEEP_MS, intervals: [20_000] })
          .toBe("expired");
      });

      await test.step(`the dashboard's History has it as Expired, with why (${reasonKey}), closed after the deadline`, async () => {
        const row = ((await pickmeApi.requests()).data.history as Record<string, unknown>[]).find((r) => r.uid === uid);
        expect(row, "the request is in History").toBeTruthy();
        expect(row).toMatchObject({ status: "expired", close_reason: reasonKey, bucket: "history", label: "Expired", reason: CLOSE_REASONS[reasonKey] });
        expect(Number(row!.responded_ts) * 1000, "closed no earlier than the last trip + grace").toBeGreaterThanOrEqual(deadline - 60_000);
      });

      await test.step("the bell shows it in History: Expired and the reason", async () => {
        await frDashboardPage.goto(getBaseUrl());
        await page.locator("#notificationBtn").click({ timeout: TIMEOUTS.NAVIGATION });
        await requestsPopup.historyTab.click();
        const history = requestsPopup.historyRow(id);
        await expect(history).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
        await expect(history.locator(".pmn-pill")).toHaveText("Expired");
        await expect(history).toContainText(CLOSE_REASONS[reasonKey]);
      });

      await test.step("drivers are no longer offered it, and the one who accepted no longer holds it", async () => {
        const offered = await driver.findRequest(pickmeLive.route.id, uid);
        expect(offered?.status ?? "not listed").not.toMatch(/^(pending|accepted)$/);
        expect(offered?.accepted_by_me ?? false).toBe(false);
      });
    });
  }
});
