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
were added. Later on 2026-12-05 the untouched plan items were covered:
more Route Schedule validation, Pick Me requests made through the rider API
with no phone (`pickme-requests-crud.spec.ts`) and the settings that change
data (`pickme-settings-crud.spec.ts`). The user added drivers to the org; tests
only pick them from the Assign panel and never change them.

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
- Requests created by tests carry **no rider phone**: they go through the
  rider API with no country code and a letters-only placeholder
  (`noPhonePlaceholder()`), which the source shows never texts anyone (see
  "Pick Me requests and settings that change data"). The operator's Create
  Pick Me Request form always texts the rider and is never submitted. Never
  print, log or commit a phone number; refer to drivers by name.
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
| Users | 1 Manager, 1 Operator. Drivers added by the user on 2026-12-05 (e.g. "Automated Android Driver", no shuttle, so the Assign panel marks it not ready). Tests never edit them |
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

`pickme-drivers` and `pickme-action` (driver server) are reached only from a
pending request's Assign panel / Reject, by `pickme-requests-crud.spec.ts`
(since 2026-12-05). They are POSTs, so no test calls them directly.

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
| Route Schedule (data) | `pickme-route-schedule-crud.spec.ts` | PM-SCH-030/019/032, 031, 041, 042, 043, 044, 040/046, 045 (time window) (`@crud`, staging only, serial, temporary schedules on Lt. Vijyant Thapar Marg, restore proven after each test) |
| Route Schedule (more V, entry) | `pickme-route-schedule.spec.ts` | PM-SCH-014/015/016/017/018 (form validation, never saved, staging only); PM-SCH-004 (`@prod`, read-only) |
| Requests (data) | `pickme-requests-crud.spec.ts` | PM-RID-001/003/009, BELL-001/002/003/004/010 + MAP-015, ASG-003/LIFE-001/E2E-006, ASG-001/005/007/008/LIFE-002/E2E-001/RID-013, RID-005/007 (time-dependent) (`@crud`, staging only, serial) |
| Settings (data) | `pickme-settings-crud.spec.ts` | PM-SET-002/003, SET-005/SCH-048/RID-006/E2E-005/BELL-005 (`@crud`, staging only, serial, settings restored and proven) |

Run on 2026-12-05 for the untouched items (staging, no retries, 1 worker for writes):
PM-SCH-004 / 014 / 016 / 018 passed, PM-SCH-015 / 017 passed after the fixes
below; PM-SCH-033 passed 3 of 3 runs alone; `pickme-settings-crud.spec.ts` 2
passed; `pickme-requests-crud.spec.ts` 4 passed, 1 skipped by time (PM-RID-005 / 007: the persistent route was open; driver used: Automated Android Driver). Read-only folder run (`--grep-invert @crud`, 2 workers): 28 passed, PM-SCH-020 / 021 failed on staging network timeouts (ETIMEDOUT) and passed in a rerun alone. PM-SCH-045 skipped (outside its 00:00–00:25 window). Every write test ended with
its "restored" proof.

Earlier run (staging, 2026-12-05, no retries): read-only (`--grep-invert @crud`, 2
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
| 2 | ~~Drivers~~ added by the user on 2026-12-05. Still useful: one driver assigned to a shuttle and on duty, so an assign without the "not ready" confirm (ASG-001 happy path) and seat checks (ASG-011) can run | Assign phases | Adding a driver **sends an SMS (or WhatsApp) welcome** (`Ajax::AddUser`); tests never add or edit drivers |
| 3 | A shuttle on Lt. Vijyant Thapar Marg (optional) | per-route assignment cases | Uses a licence seat (`max_digital_shuttle`) |

Also needed from the team: driver API credentials (P9), a safe rider phone
number for the operator's Create Pick Me Request (CRT-002 / 003 / 009), the rider web URL and route link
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
| SCH-047 | Guard on a trip that holds a booked Pick Me rider: now feasible (no-phone requests, operator assign), not built in this round |
| SCH-045 | Built (PM-SCH-045) but runs only between 00:00 and 00:25 org time and skips otherwise; not yet run inside the window |

Done since: SCH-048 (in `pickme-settings-crud.spec.ts`), SCH-018 (as built,
confirm intent), SCH-004 and SCH-014 – 017 (in `pickme-route-schedule.spec.ts`).

## Pick Me requests and settings that change data (`pickme-requests-crud.spec.ts`, `pickme-settings-crud.spec.ts`)

Approved for staging on 2026-12-05. Both specs are `@crud`, staging only,
serial, one worker, and never `@prod`. Run them one after the other, not at the
same time as `pickme-route-schedule-crud.spec.ts` (all three use the unscheduled
route) or the rider-app Pick Me suite (same org).

**How a request is made without a phone.** The operator's Create Pick Me
Request always sends a country code, so it texts the rider; it is not used
(CRT-002 / 003 / 009 stay blocked until there is a safe rider number). Tests
create requests through the rider API instead, the way Rider-Web does
(`PickmeRiderApi`), with **no country code** and a letters-only placeholder
for the required `rider_phone` (`noPhonePlaceholder()`, e.g.
`no-phone-abcdefgh`). Checked in the source (TMSRiderAPI and tms-driver,
`staging-ecs`, 2026-12-05):

| Step | Who hears about it |
|---|---|
| Create | Dashboards (socket). On-duty drivers get a push "Pick up at <stop>" only when the org has `operator_bypass` on. The rider's "Ride request submitted" text needs a country code: never sent |
| Operator assign | The assigned driver gets a push. The rider's text needs a saved phone starting with "+": never sent |
| Operator reject | Socket frames only. Rider text as above: never sent |
| Rider cancel | Socket frames only |

The user approved notifying the org's drivers (2026-12-05). Tests only pick a
driver from the org's existing list (Assign panel) and never edit drivers.

**Cleanup and proof.** Every request a test creates is remembered; afterEach
cancels each one still open as the rider (allowed for pending, and accepted
but not yet on a run), reads each back as closed, and checks the operator's
Active list holds none of them ("restored" annotation). Settings a test
changes are put back and checked after a fresh load. The settings spec's
afterEach restores all three Operation Settings values and proves them.

| Test | What |
|---|---|
| PM-RID-001 / 003 / 009 | create pending (4 riders); same rider + stop again → same request; 0 / 16 riders, a non on-demand stop and a second live request refused; an unscheduled route takes requests with "As per Route Schedule" |
| PM-BELL-001 / 002 / 003 / 004 / 010, MAP-015 | live toast, badge, card (name with accents / apostrophe); counts match the server; reload shows it once; View Requests; list fits 1280×720 |
| PM-ASG-003 / LIFE-001 / E2E-006 | Reject asks first (Keep sends nothing), then declines: History "Declined", rider reads rejected |
| PM-ASG-001 / 005 / 007 / 008, LIFE-002, E2E-001, RID-013 | Assign panel lists the org's drivers; not-ready driver needs confirm(); assigned → Accepted with the driver; rider reads accepted; a stale tab can't assign again; rider cancel removes it |
| PM-RID-005 / 007 | time-dependent: on the persistent route while it is closed, a create is refused with the same message |
| PM-SET-002 / 003 | availability and assignment save, survive a reload, can be set back; "As per Route Schedule" shows the no-schedule warning |
| PM-SET-005 / SCH-048 / RID-006 / E2E-005 / BELL-005 | Pick Me off hides the request options, closes every route for riders ("Pick Me requests are not available right now"), refuses a create; on again reopens |

## Findings to confirm with the developers (2026-12-04, staging)

Added 2026-12-05 (untouched items, staging + TMSLive source):

- **Routes page link preselects nothing (PM-SCH-004).** Each route's menu
  links to Settings (`setting?#routeSchedule`, new tab), reading "View Route
  Schedule" or "Set Route Schedule". The link carries no route, and the
  Settings page never sets the route it would preselect (`contextRouteId` is
  read but no controller sets it), so the manager has to find the route again.
- **Pick Me off keeps the dashboard Pick Me UI in this org.** With
  `pickme_enabled` off, riders are refused ("Pick Me requests are not available
  right now") but `metaData.pickme_create` stays true, because the legacy
  `pickup_request` flag is on. So BELL-005's "off" case can't be seen here.
- **Errors stay hidden while typing in From / To.** The keyup check runs with
  errors hidden; leaving the frequency field (or picking from a menu) shows
  them. PM-SCH-015 relies on that. Not a bug, noted for test writers.
- **Two "No Service" rows for the same days are accepted.** The duplicate
  check only flags a row with real times on a day another row marks No Service
  ("No Service already set for these days", PM-SCH-017). Confirm that two
  No Service rows are meant to be allowed.
- **Overnight windows are accepted (PM-SCH-018).** 10:00 PM → 02:00 AM saves
  as running past midnight. Confirm intent.

Added 2026-12-05 (Route Schedule writes, TMSLive source + staging):

- **Deleting a schedule leaves its trips.** `routeScheduleStatus` only
  soft-deletes `route_schedules`; the `fr_trips` / `fr_trip_stops` rows stay
  ("a deleted schedule's trips are not deleted with it", Fr_Daywise_Model).
  TMSLive's own readers join `route_schedules` and skip them, and so does the
  rider API (TMSRiderAPI `staging-ecs`: `getPickMeRouteTrips` and the legacy
  `stop_schedules` join both filter deleted schedules), so riders are not
  affected. Filed as a data clean-up ticket. The @crud spec still empties the
  trips (edit to "No Service") before every delete, so it leaves no orphans.
- **Deleting the last schedule keeps `stop_schedules`.** `routeScheduleStatus`
  calls `delete_stop_schedules()` only inside `if ($schedules != null)`, that
  is, only when another schedule is still live. Deleting the org's only
  schedule leaves its legacy stop schedules behind. Not reached here: the
  persistent schedule always remains. The rider API filters deleted schedules
  in that join too, so riders are not affected; filed as a data clean-up ticket.
- **The page misses one server rule.** "Every 30 min" in a 20-min window
  passes the page's checks (Save enabled). The validate pre-flight refuses it
  and the boxes are highlighted (PM-SCH-033). Low impact: the backstop works.
  Confirmed in the source (no client check for it) and filed as a ticket.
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

## Run

```bash
# staging only; --no-deps skips tests/auth.setup.ts (ASAP org login), which Pick Me doesn't use
# read-only and form tests (2 workers at most on shared staging)
PW_WORKERS=2 npx playwright test tests/FRPickMe --project=chromium --no-deps --grep-invert @crud
# then the Route Schedule writes, alone and one at a time
PW_WORKERS=1 npx playwright test tests/FRPickMe/pickme-route-schedule-crud.spec.ts --project=chromium --no-deps
# then the request and settings writes, one spec at a time (same route and org)
PW_WORKERS=1 npx playwright test tests/FRPickMe/pickme-requests-crud.spec.ts --project=chromium --no-deps
PW_WORKERS=1 npx playwright test tests/FRPickMe/pickme-settings-crud.spec.ts --project=chromium --no-deps
```
