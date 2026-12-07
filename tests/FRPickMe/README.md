# Pick Me (Fixed Route mode)

Specs for Pick Me in Fixed Route (FR) orgs: riders ask to be picked up at an
on-demand stop of a fixed route, and an operator or driver serves the request.
The full plan (feature inventory, positive / negative / edge case matrix,
phases, test data, known bugs) is in
[docs/pickme-test-plan.md](../../docs/pickme-test-plan.md).

**Status:** P0 (discovery + foundation, read-only) and the read-only /
validation part of Route Schedule done on 2026-12-04. On 2026-12-05 the
persistent Route Schedule was created (test data that stays, see below) and
the data-changing Route Schedule cases (mode M, user-approved, staging only)
were added. The org still has no drivers (see "Test data still needed").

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
| Route Schedules | Since 2026-12-05: **one, on E Block Sector 55 Market** (the persistent schedule below). Lt. Vijyant Thapar Marg stays **unscheduled** (and is the only route the @crud spec puts temporary schedules on) |
| Shuttles | Digital Shuttle- 1 (15 seats) and Digital Shuttle- 2 (12 seats), both on E Block Sector 55 Market, no driver. None on Lt. Vijyant Thapar Marg |
| Pick Me settings | Pick Me Requests on · Request availability "Any time" · Driver Assignment "Driver Self-Assignment" · "2 routes have no schedule" |
| Dashboard Pick Me UI | On (`metaData.pickme_create = true`): bell, Active / History, Create Pick Me Request |
| Availability | `pickmeAvailability`: Lt. Vijyant Thapar Marg always open (no schedule = never refused); E Block Sector 55 Market follows its schedule (PM-SCH-021) |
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
- `frScheduleEditor` (@crud spec only): the Route Schedule page object
  WITHOUT the save / delete block. It comes with `scheduleWrites`, which
  records the writes made on purpose (save, delete, validate, settings), so a
  Cancel path can prove nothing was sent, and still aborts reorder, every
  Trip Times trip edit and Create Pick Me Request.
- `pages/FRPickMe/fr-schedule-time.ts`: pure helpers. Expands a saved
  schedule into departures the way TMSLive does, reads "now" in the org
  timezone, and works out what availability should answer
  (`expectedAvailability`). It returns "uncertain" within 3 min of a
  departure and near midnight.

Credentials: `<PREFIX>_PICKME_MANAGER_EMAIL/PASSWORD` and
`<PREFIX>_PICKME_OPERATOR_EMAIL/PASSWORD` (only `STAGING_` exists). Never the
ASAP org's `<PREFIX>_MANAGER_*`. Without them the folder skips.

## Status

| Phase | Spec | Tests |
|---|---|---|
| P0 | `pickme-foundation.spec.ts` | PM-SET-001/004/010/011, PM-RBAC-001/002/003, PM-BELL-005/012, PM-API-001/003/005/008/009 (all `@prod`, read-only) |
| P0 (Route Schedule) | `pickme-route-schedule.spec.ts` | PM-SCH-001/002/020/021/022 (`@prod`, read-only); PM-SCH-010/011/012/013 (form validation, never saved, staging only); PM-SCH-033 (server check, only `fr-schedule/validate` let through, staging only) |
| Route Schedule (data) | `pickme-route-schedule-crud.spec.ts` | PM-SCH-030/019/032, 031, 041, 042, 043, 044, 040/046 (`@crud`, staging only, serial, temporary schedules on Lt. Vijyant Thapar Marg, restore proven after each test) |

Last run (staging, 2026-12-05, no retries): read-only (`--grep-invert @crud`, 2
workers) 24 passed; PM-SCH-020 / 021 passed in a rerun after their trip reads were made
parallel (the first run hit the 90 s timeout on slow staging). `@crud` (1 worker) 7
passed, 12.6 min, every test ending with its "restored" proof. PM-BELL-005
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
2 shuttles, and the persistent Route Schedule on one route (2026-12-05, see
below). Still missing, named with the `QA-PM-` prefix and created by the
Pick Me **Manager** unless noted:

| # | What | Why | Side effects / limits (TMSLive source) |
|---|---|---|---|
| 2 | 2–3 drivers, one assigned to a shuttle (the user is adding them) | Assign / reject / driver phases (P3, P5, P9) | **Sends an SMS (or WhatsApp) welcome to the driver's phone** (`Ajax::AddUser`); needs safe phone numbers |
| 3 | A shuttle on Lt. Vijyant Thapar Marg (optional) | per-route assignment cases | Uses a licence seat (`max_digital_shuttle`) |

Also needed from the team: driver API credentials (P9), a safe phone number
for rider / operator create SMS (P3/P4), the rider web URL and route link
(P7), and the dev confirmations in plan section 4 (`pickme-drivers`,
`pickme-action`, expiry sweep, rider cancel, `pick-me-availability`, settings
enforcement, `created_by`, `PICKME_OPERATOR_SECRET`).

## The persistent Route Schedule (test data, stays)

Created 2026-12-05 at about 07:56 IST through Settings > Route Schedule >
+ Create Schedule, by the Pick Me Manager, the way a user would (staging
schedule id 183, `model = 1`, trips generated in the same save). Recorded as
`PICKME_PERSISTENT_SCHEDULE` in `fixtures/pickme-test-data.ts`. **No test
edits or deletes it**; the @crud spec proves after every test that it is
byte-for-byte unchanged.

Route **E Block Sector 55 Market** (2499) only. Org time (Asia/Kolkata):

| Days | Windows (From – To, every) | Trips a day | First / last |
|---|---|---|---|
| Mon–Fri | 06:00 AM – 10:00 AM, 30 min · 12:00 PM – 02:00 PM, 60 min · 04:00 PM – 10:00 PM, 30 min | 25 | 06:00 AM / 10:00 PM |
| Sat | 08:00 AM – 02:00 PM, 60 min | 7 | 08:00 AM / 02:00 PM |
| Sun | No Service | 0 | — |

Why it is "strong": on most days and at most times the route is in one of
the states the Pick Me rules care about, so the read-only tests always have
something to check.
- **Before the first trip:** weekdays before 06:00, Saturday before 08:00.
  "Pick Me opens at …" with "As per Route Schedule", open with "Any time".
- **Between trips:** gaps of 2 hours on weekdays (10:00–12:00 and
  14:00–16:00), with no gap rule, so the route is open.
- **After the last trip:** weekdays after 22:00 and Saturday after 14:00.
  Closed with "No more trips on this route today" (L16), whatever the setting.
- **A day without trips:** Sunday. Closed all day (L16), and the card shows a
  "No Service" row.

It covers several windows and frequencies (30 and 60 min), a first and a
last trip, weekdays vs Saturday vs a No Service day, and the card's
multi-slot and multi-row layout (PM-SCH-002).

Tests never hardcode these clock times. PM-SCH-021 expands the **live**
schedule (`metaData.schedules`), takes "now" from the server
(`pickmeRequests.server_time` in the org timezone) and works out the expected
answer. Within 3 minutes of a departure it accepts either documented answer.
PM-SCH-002 adds an annotation if the live schedule drifts from the record.

**Lt. Vijyant Thapar Marg** (2500) stays **unscheduled**: it is the
unscheduled half of the pair (PM-SCH-020), and the only route the @crud spec
puts temporary schedules on. Don't put a real schedule on it.

Side effects checked in the TMSLive source before saving (none reach a
person):
- Save (`Ajax::updateRouteSchedule`) writes `route_schedules`, `rs_timings`
  and `stop_schedules` (`Schedule_model::insert_stop_schedules`). It then
  generates `fr_trips` and `fr_trip_stops` (`Fr_Daywise_Model::generateForSchedule`).
- Delete (`Ajax::routeScheduleStatus`, action 3) soft-deletes the schedule.
- `fr-schedule/validate` is a pure check (`Fr_Schedule_Rules::validateRows`).
- Request availability (`updateGlobalSettings`, `pickme_availability`) only
  stores the value.
- None of these paths sends SMS, email, push or a socket event, and no CI hook
  does either. Trips are visible to riders and drivers in their apps; the org
  has no drivers.

## Route Schedule cases that change data (`pickme-route-schedule-crud.spec.ts`)

Plan section 2.14, mode **M**, approved by the user on 2026-12-05. Staging
only (skipped elsewhere), `@crud` (never `@prod`), and
`test.describe.configure({ mode: "serial", retries: 0 })`. Run it alone with
`PW_WORKERS=1` (see Run) so no read-only spec reads availability while a
temporary schedule exists. The read-only availability tests also guard
against that themselves: they read each route's generated trips before and
after the answers, and skip if a schedule changed mid-read.

| Test | What it does |
|---|---|
| PM-SCH-030 / 019 / 032 | Discard on a filled card sends nothing. Save creates the schedule (`model 1`), opens Trip Times on its route and generates exactly the expected trips. The card prints what was saved. With every route scheduled, **+ Add Schedule** says "Please create a new route first". Delete: CANCEL keeps it and sends nothing; DELETE removes it, and the route is open again |
| PM-SCH-031 | Edit: add a window. The same schedule id is updated, and the card and trips follow. Clear All on an edit puts the saved values back; Discard sends nothing |
| PM-SCH-041 | Last trip of the day 20 min ago → closed "No more trips on this route today", in the API and under the stop field of Create Pick Me Request (never submitted) |
| PM-SCH-042 | Between two trips (now − 30 min and now + 30 min) → open, no message |
| PM-SCH-043 | Trips on the other six weekdays only → closed (L16) today |
| PM-SCH-044 | Specific Date = tomorrow (org date) → the card names the date, two date trips; closed (L16) today |
| PM-SCH-040 / 046 | First trip at now + 20 min. With "Any time" → open. Switch to "As per Route Schedule" → closed "Pick Me opens at <h:mm A>" in org time, in the API and in the panel while the browser runs in America/New_York. Switch back → open |
| PM-SCH-033 (in `pickme-route-schedule.spec.ts`) | A row the page accepts but the server refuses (every 30 min in a 20-min window). The validate pre-flight stops it and the From / To boxes are highlighted. Only `fr-schedule/validate` is let through; the save is never sent |

Times are placed relative to "now" in org time, read from the server just
before filling. A case skips when its window would cross midnight.

**Which route, and why:** temporary schedules go on **Lt. Vijyant Thapar
Marg**, the route without a persistent schedule. No dedicated `QA-PM` route
was created. A route needs stops and a path drawn on the map, and every route
shows up for riders in the rider app; its create / delete side effects were
not reviewed in the source. One reserved route that already exists has fewer
moving parts. The app allows **one schedule per route** ("route_exist"), so
nothing else can share the route while a test runs.

**Naming:** the card has no name field. `schedule_name` is a hidden input,
and the staging table has no such column (it is missing from the list
response). So a temporary schedule can't be called `QA-PM-<timestamp>-<worker>`;
it is known by its route. Its age comes from its trips: `fr_trips.uid` is a
ULID, whose first 10 characters encode the creation time.

**Cleanup and restore (afterEach, so it also runs on failure):**
1. Remove the temporary schedule, if one is left:
   - **First empty its trips.** Edit every row to "No Service" and save; the
     save deletes every trip the schedule no longer produces. Check that
     `fr-schedule/grouped` shows none.
   - **Then delete it** via the confirmation dialog.
   Deleting alone would leave the trips behind (see Findings). Trips of a
   deleted schedule could keep the route "scheduled" for the rider API, and
   no UI can remove them.
2. In `finally`, put Request availability back to the value read before the
   test.
3. **Proof**, after a fresh load:
   - no schedule and no generated trip on the temporary route;
   - the persistent schedule unchanged (same id, route and saved JSON);
   - Request availability and Pick Me Requests as before;
   - `pickmeAvailability` for the temporary route open with no message.
   The proof is a test step with soft assertions, so a failed restore fails
   the test, and the "restored" annotation records the result.

**Stale sweep (beforeEach):** a schedule already on the temporary route is a
crashed run's leftover when its newest trip (by ULID time) is more than
30 min old, or it has no trip. It is emptied and deleted the same way, with
its JSON in a "stale sweep" annotation. A younger one means another run is
using the route, and the test skips.

Never touched: the persistent schedule, any other route, reorder, Trip Times
trip edits. Create Pick Me Request stays blocked (`scheduleWrites`), and the
Pick Me switch is never changed.

**Still blocked (listed, not implemented):**

| Case | Why |
|---|---|
| SCH-047 | Guard on a trip that holds a booked Pick Me rider: needs a Pick Me request (sends an SMS; needs a safe phone number) and a driver |
| SCH-048 | Pick Me off → "not available right now": needs the developers to confirm the rider API enforces `pickme_enabled` |
| SCH-045 | Overnight trip (departure past 24:00) and a request at 00:10: needs a run between 00:00 and 00:30 org time; the rules are unit-tested by dev (B1 / B2) |
| SCH-018 | Overnight window accepted as running past midnight: confirm intent first |
| SCH-004 | Routes page "Set Route Schedule": a read case, not done yet |
| SCH-014 – 017 | More client-validation (V) cases: not done yet |

## Findings to confirm with the developers (2026-12-04, staging)

Added 2026-12-05 (Route Schedule writes, TMSLive source + staging):

- **Deleting a schedule leaves its trips.** `routeScheduleStatus` only
  soft-deletes `route_schedules`; the `fr_trips` / `fr_trip_stops` rows stay
  ("a deleted schedule's trips are not deleted with it", Fr_Daywise_Model).
  TMSLive's own readers join `route_schedules` and skip them. Does the rider
  API's availability query (`pickMeWindow` / `pickMeDayIsOver`, not in this
  repo) do the same? If not, a deleted schedule keeps refusing requests on its
  route forever. The @crud spec avoids finding out the hard way by emptying
  the trips (edit to "No Service") before every delete.
- **Deleting the last schedule keeps `stop_schedules`.** `routeScheduleStatus`
  calls `delete_stop_schedules()` only inside `if ($schedules != null)`, that
  is, only when another schedule is still live. Deleting the org's only
  schedule leaves its legacy stop schedules behind. Not reached here: the
  persistent schedule always remains.
- **The page misses one server rule.** "Every 30 min" in a 20-min window
  passes the page's checks (Save enabled). The validate pre-flight refuses it
  and the boxes are highlighted (PM-SCH-033). Low impact: the backstop works.
- **No `schedule_name` column on staging.** The card's name input is hidden
  and the list response has no `schedule_name`, so schedules can't carry a
  test name.
- **Settings sends Trip Times reads over POST on every load** once a schedule
  exists (`fr-schedule/flags`, `fr-schedule/grouped`). The read-only guards
  now treat them as background reads.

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

## Operator assigns / rejects a live request (`pickme-assign.spec.ts`)

Plan PM-ASG and LIFE-001/002 (phase P6). Staging only, `@crud`, serial.

- A REAL request is created through the rider API (`pages/FRPickMe/pickme-rider-seed.ts`)
  on route 2499's on-demand stop "Sector 57/58 Chowk", with the team's test
  phone only (the API texts it; one active request per phone). The fixture
  cancels it afterwards and fails the test if it stays open.
- The Pick Me Operator acts in the bell popup (`pages/FRPickMe/fr-pickme-requests.page.ts`).
- The two automation drivers are logged in through the driver API
  (`pages/FRPickMe/pickme-driver-api.ts`): to hold a shuttle (a driver without
  one is "NO SHUTTLE", not assignable), to accept first, and to read what they
  see afterwards. Their shuttles are given back in teardown.
- Skips (never passes) when the route takes no requests right now, with the
  API's reason (e.g. `day_over`).

| Test | What |
|---|---|
| PM-ASG-001 / LIFE-002 | Assign to a driver with a shuttle → "Driver Assigned" toast, card "Waiting for trip start" + driver, badge −1, rider reads `accepted`, the driver sees it `accepted_by_me`, the other driver no longer sees it pending |
| PM-ASG-003 / LIFE-001 | Dismiss Request → "Reject this request?"; Keep request sends nothing; Reject request → toast, History "Declined", rider reads `rejected`, drivers stop seeing it |
| PM-ASG-007 | Driver without a shuttle: NO SHUTTLE row, "Driver warning" toast, ASSIGN asks `confirm()`; dismissing sends nothing |
| PM-ASG-004 | A driver accepts while the panel is open → the operator sends no assign, the panel closes, the card shows the driver who took it |

Secrets (`.env.local` locally; repository secrets for CI, none set yet):
`STAGING_PICKME_OPERATOR_EMAIL/PASSWORD` (already used), `STAGING_PICKME_DRIVER1_PASSCODE`,
`STAGING_PICKME_DRIVER2_PASSCODE`, `STAGING_DRIVER_API_BASIC_USER`, `STAGING_DRIVER_API_BASIC_PASS`.

Findings from this spec (2026-12-05), filed:
- 30ea123c (High, security): the live (socket) card puts the rider's name and
  phone into the page unescaped; the rider API accepts any characters. From
  code, not tried.
- d092e258 (Low): a request that arrives live shows the old card design
  ("1 Rider • name • Just now") until the list reloads. The spec accepts both.

## The operator follows a request through the trip (`pickme-operator-trip.spec.ts`)

Plan E2E-004, LIFE-003, TRIP-001/002, plus a new PM-E2E-007 (the no-show version). Staging only, `@crud`, serial. Each test REALLY starts
and ends a trip on route 2499: the operator assigns the request from the bell, and
the driver (driver API) starts the trip it was booked on, reaches the stop,
marks the rider, and ends the trip. The card follows each step by socket.

| Test | Card / History |
|---|---|
| PM-E2E-004 / LIFE-003 / TRIP-001 / TRIP-002 | "Waiting for trip start" → "Heading to pickup" → "Picked up · h:mm AM" → leaves Active; History "Trip completed" with the driver; the rider reads `picked_up`, `run_ended` |
| PM-E2E-007 | "No-show" (miss tone) → History "No-show", the driver, "The driver marked the rider as not at the stop" |

The driver fixture ends any trip left open (unmarked riders become no-show)
before the rider fixture checks the request is over, then gives the shuttle back.

## The operator creates a request (`pickme-create.spec.ts`)

Plan PM-CRT (phase P4). The form tests never save (`blockedWrites`). The create
tests (`@crud`, staging, serial) submit for real with the team test phone. The
phone country is set to +91 and checked before anything is sent, so the text
can never go to a stranger with the same digits. A rider cannot cancel an
operator's request, so `operatorRequests` closes each one through the driver
API and fails the test if one stays open.

| Test | What |
|---|---|
| PM-CRT-001 | Routes = the server's Fixed Route routes; a route's stops = its on-demand stops only |
| PM-CRT-005 | The form's messages: route + stop, stop, "valid name", "valid phone number"; riders 1..max; Clear empties everything; nothing sent |
| PM-CRT-002 | Create Dispatch → the request is sent with the form's values, "Pick Me request created" toast, bell card "Created by you" with 2 riders at the stop, drivers are offered it |
| PM-CRT-003 / ASG-002 | After Create Dispatch the map's assign card opens on the new request; ASSIGN from it gives it to that driver |
| PM-CRT-011 / CRT-009 | A double-click sends one request; the same phone again makes a SECOND request (operators are not limited: rider API decision, so the plan's "reused" note is out of date). Suggestion 03f4fec8: warn the operator first |

Seen while writing it (staging, 2026-12-05):
- The "Pick Me request" button appears only once pickmeCreateOptions answers,
  up to a minute after load when staging is slow; the file allows 4 min a test.
- Card 2795e524 (Low): Create Dispatch gives up opening the assign card after
  10 s when the list reload is slow. PM-CRT-003 asserts the card opens, so it
  FAILS when that happens (seen 1 in 5 runs): that is the bug, not the test.
  Also the socket's "New Ride Request" toast replaces "Pick Me request
  created" (the test records every toast instead of reading the one slot).
- The map's assign card opens right where the bell popup opens and hides it,
  so tests read the bell on a fresh load after a create.
- Route 2499's schedule has no trips Saturday after 14:00 IST or on Sunday:
  the live tests skip then ("day_over"). Validated on 2026-12-05 (Saturday)
  with a temporary local switch to route 2500 / stop 18615: 5/5 twice.

## Live alerts while the dashboard is open (`pickme-live-alerts.spec.ts`)

Plan PM-BELL / PM-MAP (phase P5) and the operator side of RID-013. The
dashboard is open and idle; a rider creates or cancels a request through the
rider API and the page must react without a reload (driver server socket
`new_fr_pickme_request`). `@crud`, staging, serial; the map is read through
`FrPickmeMap` (`pages/FRPickMe/fr-pickme-map.page.ts`).

| Test | What |
|---|---|
| PM-BELL-001 / BELL-004 / RID-013 | New request: "New Ride Request" toast, banner with the count, badge +1, stop chip "needs a driver". View Requests opens the card and hides the banner. The rider cancels: the card leaves and the badge goes back. The next request brings the banner back |
| PM-MAP-002 / MAP-008 | The stop chip opens the map card: stop, route, "request needs a driver", the rider, REJECT and ASSIGN |
| PM-RID-013 | The rider cancels while the Assign panel is open: "Request cancelled" toast, the panel closes, the card leaves |
| PM-BELL-003 | A reload shows the request once, with the same badge |

Seen while writing it (staging, 2026-12-05):
- The banner's "seen" state is a COUNT, not a list of requests: it shows only
  when the pending count is above the count last seen. A cancel followed by a
  new request before the map re-reads leaves the count unchanged, so the new
  request gets no banner (seen once). The test waits for the stop chip to go
  before the next request; to be filed (Low) when the roadmap is reachable.
- Validated with the same temporary local switch to route 2500 / stop 18615
  (Saturday after 14:00 IST): 4/4 twice.

## Guards: a driver holding a rider keeps their shuttle (`pickme-guards.spec.ts`)

Plan PM-GRD (phase P8). While a driver holds an accepted request (waiting for
its trip, or on a running trip), the dashboard refuses to unassign the driver
from their shuttle or put another driver on it (TMSLive `Pickme_Guard_Model`,
`Dashboard::unassignDriverShuttle` / `driverShuttleAssignmentFr`). The
shuttle card's ⋯ menu is read through `FrShuttleDriverMenu`
(`pages/FRPickMe/fr-shuttle-driver.page.ts`). `@crud`, staging, serial.

| Test | What |
|---|---|
| PM-GRD-001 | Accepted, waiting for its trip: Unassign Driver is refused (`PICKME_ASSIGNED`, the exact reason in the error toast); the driver keeps the shuttle, the rider stays accepted |
| PM-GRD-001 | Change Driver to the other driver: refused ("replace them on this shuttle"); nothing changes |
| PM-GRD-001 | On a running trip: refused "until that trip ends" |
| PM-GRD-005 / GRD-006 | After the driver moves the request back to the queue (only pending left): Unassign Driver goes through |

If a guard ever let a change through, the only effect is the shuttle release
the cleanup does anyway. Not covered on purpose: delete / block a driver
(GRD-002; the cleanup could not undo it if the guard failed), route stop edits
(GRD-003) and schedule trip skips (GRD-004 / 007): next guard slice.

Seen while writing it (staging, 2026-12-05), to be filed when the roadmap is
reachable:
- Low: the Unassign Driver dialog names the driver without the space between
  first and last name ("AutomatedAndroid Driver"; the view joins
  `user_first_name . user_last_name`).
- Low: after a refusal the "Unassign Driver" confirm dialog stays open behind
  the toast.
- Suggestion: driver / shuttle refusals show only a toast that disappears
  after a few seconds, while route and schedule refusals use the "Riders are
  waiting here" modal (`pickme-guard-modal.js`) with the stops and what to do.
  The long reason is easy to miss in a toast; use the modal for both.
- Validated with the temporary local switch to route 2500 / stop 18615
  (Saturday after 14:00 IST): 4/4 twice.

## Run

```bash
# staging only; --no-deps skips tests/auth.setup.ts (ASAP org login), which Pick Me doesn't use
# read-only and form tests (2 workers at most on shared staging)
PW_WORKERS=2 npx playwright test tests/FRPickMe --project=chromium --no-deps --grep-invert @crud
# then the Route Schedule writes, alone and one at a time
PW_WORKERS=1 npx playwright test tests/FRPickMe/pickme-route-schedule-crud.spec.ts --project=chromium --no-deps
# then the operator assign / reject on live requests, alone and one at a time
PW_WORKERS=1 npx playwright test tests/FRPickMe/pickme-assign.spec.ts tests/FRPickMe/pickme-operator-trip.spec.ts tests/FRPickMe/pickme-create.spec.ts tests/FRPickMe/pickme-live-alerts.spec.ts tests/FRPickMe/pickme-guards.spec.ts --project=chromium --no-deps
```
