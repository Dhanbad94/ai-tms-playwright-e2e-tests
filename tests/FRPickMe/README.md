# Pick Me (Fixed Route mode)

Specs for Pick Me in Fixed Route (FR) orgs: riders ask to be picked up at an
on-demand stop of a fixed route, and an operator or driver serves the request.
The full plan (feature inventory, positive / negative / edge case matrix,
phases, test data, known bugs) is in
[docs/pickme-test-plan.md](../../docs/pickme-test-plan.md).

**Status:** P0 (discovery + foundation, read-only) and the read-only /
validation part of Route Schedule done on 2026-12-04. The org now has routes,
on-demand stops, shuttles and Pick Me on; it still has no Route Schedule and
no drivers (see "Test data still needed").

## Rules for this folder

- Every Pick Me task lives here and in `pages/FRPickMe/`, never in the
  ASAP or Settings folders.
- Import `test`/`expect` from `./fixtures/pickme-fixtures`, not from
  `@playwright/test` (see Fixtures below).
- One phase per PR (plan section 3). Each phase covers positive, negative and
  edge cases.
- Tag `@fr-pickme`; test IDs `PM-<AREA>-NNN` (plan section 2). IDs past the
  plan's last number in an area are additions (P0 added PM-SET-010/011,
  PM-BELL-012, PM-API-008/009; PM-SCH is a new area, plan 2.14).
- `@prod` only for read-only tests, proven with `appWrites`. Anything that
  creates, assigns or rejects a request is staging-only (`@crud`) and cleans
  up after itself.
- Requests created by tests use a unique rider name (`uniquePickmeName()`,
  `QA-PM-<timestamp>-<worker>`) and a safe phone number only: creating a
  request sends an SMS.
- Never change the org's operation mode. Pick Me settings changed by a test are
  restored in the same test, in a serial project.
- The Operation Settings radios and the Pick Me switch save on change
  (`web/Ajax/updateGlobalSettings`): a read-only test never clicks them.

## The test org (staging, observed 2026-12-04)

| | |
|---|---|
| Org | Automated FR Org, tracking ID `AUTOFR`, timezone Asia/Kolkata (UTC+5:30, no DST) |
| Mode | Fixed Route ("Current"); On-Demand locked for the Manager ("Admin controlled") |
| Legacy Pick Me org | No (`metaData.pickme_legacy = false`) |
| Users | 1 Manager, 1 Operator. **No drivers** |
| Routes | 2: **E Block Sector 55 Market** (2499) and **Lt. Vijyant Thapar Marg** (2500) |
| On-demand (Pick Me) stops | E Block Sector 55 Market: Sector 57/58 Chowk, Block C · Lt. Vijyant Thapar Marg: Block B, Noida Sector 3, Udyog Marg Bridge |
| Standard stops | Lt. Vijyant Thapar Marg: H51, Block A · Sector 15A · Noida Sector-15. E Block Sector 55 Market: not read yet |
| Route Schedules | **None** ("No Route Schedule Added"), so both routes are "unscheduled" |
| Shuttles | Digital Shuttle- 1 (15 seats) and Digital Shuttle- 2 (12 seats), both on E Block Sector 55 Market, no driver. None on Lt. Vijyant Thapar Marg |
| Pick Me settings | Pick Me Requests on · Request availability "Any time" · Driver Assignment "Driver Self-Assignment" · "2 routes have no schedule" |
| Dashboard Pick Me UI | On (`metaData.pickme_create = true`): bell, Active / History, Create Pick Me Request |
| Availability | `pickmeAvailability`: open, no message, for both routes (no schedule = never refused) |
| Requests | 0 today, 0 in history |
| Signed out | the `pickme*` endpoints redirect (307) to `/login` |
| Operator | Live tracking, Replay, Reports in the menu; `/setting` redirects to `/dashboard` |

`pickme-drivers` and `pickme-action` (driver server) were **not** reached: the
UI only calls them from a pending request's Assign panel, and there are no
requests. They are POSTs, so they are not called directly.

## Fixtures

`fixtures/pickme-fixtures.ts`:

- `pickmeRole` option (`"manager"` default, `"operator"`, `"none"`): which
  storage state the page uses. Pick Me has its own files,
  `playwright/.auth/<env>-pickme-<role>.json`, written by
  `fixtures/pickme-auth.ts` (one login at a time across workers, reused for
  20 min). It never touches `playwright/.auth/<env>.json` (ASAP org).
- `pickmeRequired` option (default `true`): the test needs the dashboard's Pick
  Me UI. Settings / roles / endpoint / schedule tests set it to `false`.
- `requireFrPickme` (auto): skips when the Pick Me credentials aren't set for
  the environment, or the org isn't Fixed Route; skips `pickmeRequired` tests
  when Pick Me is off or the org is legacy. **Fails** when the mode can't be
  read (page error, timeout, flags missing). Same design as the ASAP guard.
- `appWrites`: read-only tests call `appWrites.reset()` before their actions
  and `appWrites.expectNone()` after. Any non-GET/HEAD request or uncaught page
  error fails the test. Background calls (`BACKGROUND_REQUESTS`), requests sent
  from iframes (Rider App preview on Settings), headless Chromium's WebGL error
  ("Could not find a 3d context") and `KNOWN_APP_ERRORS` are ignored.
- `blockedWrites`: aborts, in the browser, every Route Schedule save / delete /
  reorder / trip-edit call and the operator create-request call
  (`BLOCKED_WRITE_ENDPOINTS`), and counts the attempts. Form tests call
  `blockedWrites.expectNone()`: nothing was even tried.
- `frSettingsPage`, `frDashboardPage`, `frRouteSchedulePage` (comes with
  `blockedWrites`), `pickmeApi` (page objects in `pages/FRPickMe/`).

Credentials: `<PREFIX>_PICKME_MANAGER_EMAIL/PASSWORD` and
`<PREFIX>_PICKME_OPERATOR_EMAIL/PASSWORD` (only `STAGING_` exists). Never the
ASAP org's `<PREFIX>_MANAGER_*`. Without them the folder skips.

## Status

| Phase | Spec | Tests |
|---|---|---|
| P0 | `pickme-foundation.spec.ts` | PM-SET-001/004/010/011, PM-RBAC-001/002/003, PM-BELL-005/012, PM-API-001/003/005/008/009 (all `@prod`, read-only) |
| P0 (Route Schedule) | `pickme-route-schedule.spec.ts` | PM-SCH-001/020/021/022 (`@prod`, read-only); PM-SCH-010/011/012/013 (form validation, never saved, staging only) |

Last run (staging, 2026-12-05, `tests/FRPickMe`, 2 workers, no retries): 21
passed, 1 skipped (PM-SCH-021: the org has no Route Schedule), 9.3 min. PM-BELL-005
and PM-BELL-012 now run with Pick Me on. Staging is slow (Settings 30-40 s,
`pickmeCreateOptions` 10-15 s), so page loads and controls that wait on them use
`TIMEOUTS.NAVIGATION`.

| Area | Positive | Negative | Edge |
|---|---|---|---|
| Settings | sections + values, "N routes have no schedule" tag / warning from the data (SET-001) | mode locked, click changes nothing (SET-004) | stops pill wording / chips (SET-010), same values after another page (SET-011) |
| Roles | Manager menu + flags (RBAC-001), Operator sees the same data (API-008) | Operator: no Settings (RBAC-002), signed out (RBAC-003) | — |
| Dashboard | bell opens Active / History (BELL-012) | the Pick Me UI matches `pickme_create` (BELL-005) | — |
| Endpoints | requests shape (API-001), create options (API-005) | unknown / missing vin (API-003), non-AJAX, route 0 (API-009) | `org_key` query ignored (API-001) |
| Route Schedule | list / empty state (SCH-001), two-step card + Discard (SCH-010) | bad From (SCH-011), To = From / bad To (SCH-012), frequency 0 / 181 (SCH-013) | timepicker rewrites loose input (SCH-011), 1 / 180 accepted (SCH-013) |
| Availability | unscheduled route open (SCH-020), create form matches the API, on-demand stops only (SCH-022) | scheduled route closed with the right message (SCH-021) | "opens at" only before the first trip in org time (SCH-021) |

## Test data still needed

Done since P0: Pick Me UI on, 2 routes with on-demand and standard stops,
2 shuttles. Still missing, named with the `QA-PM-` prefix and created by the
Pick Me **Manager** unless noted:

| # | What | Why | Side effects / limits (TMSLive source) |
|---|---|---|---|
| 1 | A Route Schedule on **one** route only (e.g. E Block Sector 55 Market), trips across the day | SCH-002 / 021, the scheduled vs unscheduled pair for the rider (P7) and availability phases | None found (no SMS / mail in `Fr_Schedule`). Generates `fr_trips` |
| 2 | 2–3 drivers, one assigned to a shuttle | Assign / reject / driver phases (P3, P5, P9) | **Sends an SMS (or WhatsApp) welcome to the driver's phone** (`Ajax::AddUser`); needs safe phone numbers |
| 3 | A shuttle on Lt. Vijyant Thapar Marg (optional) | per-route assignment cases | Uses a licence seat (`max_digital_shuttle`) |

Also needed from the team: driver API credentials (P9), a safe phone number
for rider / operator create SMS (P3/P4), the rider web URL and route link
(P7), and the dev confirmations in plan section 4 (`pickme-drivers`,
`pickme-action`, expiry sweep, rider cancel, `pick-me-availability`, settings
enforcement, `created_by`, `PICKME_OPERATOR_SECRET`).

## Route Schedule cases that change data (proposal, not implemented)

Plan section 2.14, mode **M**. Staging only, serial project, each case cleans
up in the same test (`finally`), and only after approval:

| Cases | What the test does | Cleanup | Risk to the user's data |
|---|---|---|---|
| SCH-030 / 031 / 032 | Create a schedule on a route that has none, edit it, delete it (Cancel path first) | Delete via the confirmation; check the empty state again | If cleanup fails, a schedule stays and the route turns "scheduled": riders may be told "No more trips" / "opens at". Never runs on a route that already had a schedule |
| SCH-033 | Send a clash the client misses to `fr-schedule/validate` | Nothing saved, if validate is a pure check (to confirm) | Low; treated as M until a dev confirms validate writes nothing |
| SCH-040 – 045 | Temporary schedule placed relative to "now" in org time (first trip now + 15 min, last trip now − 20 min, two trips, other days only, tomorrow only, overnight) and read availability | Delete the schedule; generated `fr_trips` go with it (to confirm) | As above, plus live trips may show to riders and drivers for a few minutes |
| SCH-040 (setting) | Switch Request availability Any time → As per Route Schedule, and back | Restore the saved value in `finally` | The radios save on change: while the test runs, real riders are held to the schedule |
| SCH-047 | Skip a trip that holds a booked Pick Me rider | Cancel the request, restore the trip | Needs a request (SMS to a safe phone) and a driver |
| SCH-048 | Turn Pick Me off and read availability | Turn it back on | Riders can't ask for a pickup while it runs; blocked until enforcement is confirmed |

## Findings to confirm with the developers (2026-12-04, staging)

- **"25:00" becomes 01:00 AM.** The Route Schedule time fields use a
  timepicker that rewrites loose input before the page checks it: "9 o'clock"
  → 09:00 AM, "9:5" → 09:05 AM, and "25:00" silently wraps to 01:00 AM instead
  of being refused. PM-SCH-011 asserts what happens today.
- **Settings throws "hideLoading is not defined"** on some loads: the Rider App
  preview iframe (`fr-rider-setting.php`, `<iframe id="contentFrame"
  onload="hideLoading()">`) calls a function the Settings page doesn't define.
  Minor; `appWrites` ignores it (`KNOWN_APP_ERRORS`) so it doesn't fail every
  read-only test. (`hideLoading` exists, but only inside a closure in
  `fr-cover.js`.) The same iframe POSTs `/api/auth/guest` and rider API reads
  when it loads; `appWrites` ignores requests sent from iframes.
- Signed out, the `pickme*` endpoints redirect to `/login` (307) before the
  endpoint runs, so the `SESSION_REQUIRED` code (plan API-002) is only seen
  when a session exists without an org. PM-RBAC-003 asserts the redirect.
- Note (no longer reproducible): at P0, with no saved `pickme_enabled`,
  Operation Settings showed "Pick Me Requests: Enabled" while the dashboard
  had the Pick Me UI off (it needs `pickup_request = 1` or `pickme_enabled ===
  '1'`). Pick Me has since been turned on for the org, so both agree now; the
  default-value mismatch is still worth a look for new orgs.

## Run

```bash
# staging only; --no-deps skips tests/auth.setup.ts (ASAP org login), which Pick Me doesn't use
npx playwright test tests/FRPickMe --project=chromium --no-deps
```
