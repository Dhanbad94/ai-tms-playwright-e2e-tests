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
| Pick Me settings | Pick Me Requests on · Request availability "Any time" · "2 routes have no schedule" (Driver Assignment was removed by design on 2026-12-07) |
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
  read (page error, timeout, flags missing) on two attempts: staging's /setting
  sometimes needs more than one 45 s wait, so one slow load is retried on a fresh
  context before the tests fail. Same design as the ASAP guard.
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
| Validation | `pickme-validation.spec.ts` | Rider API: PM-API-004 / RID-008 (field rules and their limits), RID-004, API-010, RID-011, RID-014 and RID-015 (`test.fail`). Operator create: PM-CRT-012, API-006 (`test.fail`), CRT-010, CRT-008 (`test.fail`). PM-BELL-009 (mocked, `@prod`). Staging only, serial, no phone; see "Validation" below |
| Settings rules | `pickme-settings-rules.spec.ts` | PM-SET-006 (forged invalid values), RBAC-004 (Operator can't save), API-011 (`test.fail`: no CSRF check), SET-008 (quick clicks; two tabs) (`@crud`, staging only, serial, settings restored and proven) |
| Driver accept | `pickme-driver-accept.spec.ts` | PM-SET-009 (no Driver Assignment setting: a driver can accept) (`@crud`, staging only, needs the driver API secrets: run in CI or with them in `.env.local`) |
| Driver run | `pickme-driver-run.spec.ts` | PM-DRV-003 (accepted Pick Me stop placed in the run's stop_list at its route place; an un-accepted one is not driven; two accepted stops in route order), PM-DRV-009 (a run with no timezone is dated by the org's day; runs only 00:00 – ~11:30 IST) (`@crud`, staging only, route 2500, driver 1 through the driver API, no phone) |
| Scale and seats | `pickme-scale.spec.ts` | PM-API-007 (parallel dashboard calls < 30 s, read-only, `@prod`), PM-BELL-008 (ten requests at once), PM-ASG-011 (more riders than seats; driver API) (writes: `@crud`, staging only, serial, no phone, every request cancelled) |
| Booked-trip guards | `pickme-booked-guards.spec.ts` | PM-GRD-004 (pending: `test.fail`, bd48d23c; accepted: refused), GRD-005, SCH-047 (pending: `test.fail`; accepted: refused), GRD-007 (pending: `test.fail`; accepted: kept) + control, E2E-006 (`@crud`, staging only, serial, temporary schedule on route 2500, no phone, driver API). Run 2026-12-07: all as marked |
| Shuttle card create | `pickme-shuttle-create.spec.ts` | PM-CRT-003 / ASG-002: the shuttle ⋯ menu's Create Pick Me request (form for that shuttle; nothing sent) and Create & Assign → that shuttle's driver → ASSIGN; PM-CRT-003 / MAP-015 (`test.fail`, dc1ed545: menu below a 1366×768 screen). `@crud`, staging only, operator, driver API; the page's create is intercepted (no SMS) |
| Mid-trip line | `pickme-midtrip-line.spec.ts` | PM-MAP-014 × 2 (operator assign / driver accept while the driver is mid-trip: the run's road is rebuilt through the Pick Me stop and the dashboard's drawn line reaches it). `@crud`, staging only, real driver trip on route 2500, no phone |
| Map pins | `pickme-map-pins.spec.ts` | PM-MAP-001 / 003 / 006 (pin count, colour and title per stop against the server; split once one is assigned; the stop card and its "Request k of K" pager; the assigned card's driver), PM-MAP-013 ("9+" with ten or more). `@crud`, staging only, serial, no phone, every request cancelled by its rider; the operator assigns a driver without a shuttle |
| Map shared stop | `pickme-map-shared-stop.spec.ts` | PM-MAP-012 (a stop on two routes: one pin with "2 routes" in its title and chip, the stop card grouped by route, each request's pager within its own route, "All N requests at this stop", back to a one-route pin when one route's requests close). `@crud`, staging only, manager, no phone; changes route 2500 for the run (book it with the rider-app session) and saves it back |
| Map View shuttle | `pickme-map-view-shuttle.spec.ts` | PM-MAP-006 "View shuttle" (driver 1 holds a shuttle and accepts: the accepted card names driver and shuttle; View shuttle centres the map on the shuttle and opens its card with the request and pickup stop; with the shuttle given back, no shuttle and no button). `@crud`, staging only, operator, driver API, no phone; every operator pickme-action is aborted |
| Map selection | `pickme-map-selection.spec.ts` | PM-MAP-004 (View all drivers opens the rest of the list in the card, above three drivers; a pick is kept through Show fewer; ✕ / Esc close; nothing assigned), PM-MAP-005 (ring on the chosen driver's live shuttle, preview label; driver API) and PM-MAP-007 (Enter / Space on the shuttle card's Pick Me line; driver API). `@crud`, staging only, serial, no phone; every operator pickme-action is aborted |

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
| Settings | sections + values, "N routes have no schedule" tag / warning from the data (SET-001) | no Mode of Operation control at all since 2026-12-11 (SET-004) | stops pill wording / chips (SET-010), same values after another page (SET-011) |
| Roles | Manager menu + flags (RBAC-001), Operator sees the same data (API-008) | Operator: no Settings (RBAC-002), signed out (RBAC-003) | — |
| Dashboard | bell opens Active / History (BELL-012) | the Pick Me UI matches `pickme_create` (BELL-005) | — |
| Endpoints | requests shape (API-001), create options (API-005) | unknown / missing vin (API-003), non-AJAX, route 0 (API-009) | `org_key` query ignored (API-001) |
| Route Schedule | list / empty state (SCH-001), two-step card + Discard (SCH-010) | bad From (SCH-011), To = From / bad To (SCH-012), frequency 0 / 181 (SCH-013) | timepicker rewrites loose input (SCH-011), 1 / 180 accepted (SCH-013) |
| Availability | unscheduled route open (SCH-020), create form matches the API, on-demand stops only (SCH-022) | scheduled route closed with the right message (SCH-021) | "opens at" only before the first trip in org time (SCH-021) |

## Validation (`pickme-validation.spec.ts`, 2026-12-07)

How it stays safe:
- Rider API calls go through `PickmeRawRider` (`pages/FRPickMe/pickme-validation-api.ts`):
  any body or headers, but never a country code and never digits in
  `rider_phone`, so nothing can be texted. Calls that pass are cancelled as the
  rider in `afterEach`, with the usual "restored" proof.
- Operator calls (`operatorCreateCheck`) always send an EMPTY country code.
  TMSLive collects every field error before it calls the rider API, so the
  call can only be refused; each case checks its own error plus the phone error.
- PM-CRT-008 clears the browser's cookies and strips the cookie header from the
  create call, and fills the team's test phone (as PM-CRT-002), so even a
  failure of the session check could only text the team.
- PM-BELL-009 shows FAKE pending requests (`pages/FRPickMe/pickme-waiting-mock.ts`);
  `appWrites` proves the page sent nothing.

Rules as built (source + staging, 2026-12-07):
- Rider API (Joi, `TMSRiderAPI global/validation.js pickMeRequest`): route and
  stop positive integers, riders 1-15, name 1-100, phone 6-20, note up to 255;
  a stop that isn't on-demand on that route (a regular stop, or another route's
  on-demand stop) → code 204 "This stop is not available for pick up requests".
  Name and note are stored exactly as sent (no trimming or tag stripping).
- A forged `x-pickme-operator` → HTTP 401 "Operator session expired, please
  reopen the form" (`reason: malformed`); no rider token → "Access not
  allowed"; a bad one → "Session Expired or Invalid" (both code 401).
- Operator endpoint (`Dashboard.php pickmeCreateRequest`): riders 1-4; the name
  keeps letters, marks, spaces, `.`, `'`, `-` only (after strip_tags) and is cut
  at 50; country code required; phone 6-15 digits; note up to 255.
- The operator form: name `maxlength` 50, note 255, phone keeps digits only.
- Live and reloaded cards show HTML in a name as text (checked with a harmless
  `<b data-qa>` marker). `addNewNotificationToList` in pickup-notification.js
  builds HTML without escaping, but the Pick Me live card does not use it.

Known bugs (`test.fail`, roadmap cards for Bhoopendra):
- PM-RID-014: emoji in a rider's name or note show as "?" on the operator side
  (the rider API keeps them).
- PM-RID-015: a name of only spaces is accepted and saved.
- PM-API-006: pickmeCreateRequest accepts a POST with no or a wrong
  `csrf_token` (session cookies are SameSite=Lax, which limits but does not
  remove the risk).
- PM-CRT-008: signed out, the create call is redirected (303) to /login and the
  form says "Could not reach the server. Please retry." instead of the
  session-expired message.

## Settings rules (`pickme-settings-rules.spec.ts`, 2026-12-07)

- `web/Ajax/updateGlobalSettings` checks the Pick Me keys against a fixed list
  before writing (`pickme_enabled` 0/1, `pickme_availability` any/schedule,
  `pickme_assignment` driver/operator): anything else is "Please select a
  valid option."; a missing value or `inherit` other than 0/1 is "Invalid
  request"; the value is trimmed. Only a Manager may save (Operator:
  "Cannot perform this operation please contact TrackMyShuttle Admin").
- Forged posts use invalid values or the CURRENT value, so even a save that is
  taken changes nothing; every test still restores and proves the baseline.
- Known bug: the save is taken without a `csrf_token` (PM-API-011 `test.fail`,
  same gap as PM-API-006, roadmap card f306d5b7).
- Driver Assignment was removed by design (TMSLive f758d385, 2026-12-07):
  drivers accept in the Driver App and operators can still assign, with no
  setting. PM-SET-001 proves the panel is gone (staging only for now);
  `pickme_assignment` is still validated by the server, so PM-SET-006 and
  PM-RBAC-004 still post it. `pickme-driver-accept.spec.ts` (PM-SET-009)
  keeps the positive check: a driver is offered a new request and accepts it.
  Requests are no-phone; cleanup puts an accepted one back in the queue and
  cancels it as the rider. PM-SET-009 operator / DRV-006 no longer apply.
- Driver API secrets (`STAGING_PICKME_DRIVER{1,2}_PASSCODE`,
  `STAGING_DRIVER_API_BASIC_USER/PASS`) are GitHub secrets. To run one Pick Me
  spec with them: Actions → "Scheduled Tests - Pick Me (Staging)" → Run
  workflow, with `spec` set (e.g. `tests/FRPickMe/pickme-driver-accept.spec.ts`).

- Scale and seats (`pickme-scale.spec.ts`, 2026-12-07): the two dashboard
  Pick Me calls overlap (no session lock) and answer in about 2–3 s. Ten
  requests about 1.2 s apart (`requested_ts` has 1 s resolution) give ten
  cards; badge, Active count and server agree; newest first. A 15-rider
  request shows a driver whose shuttle has 10 seats with no warning and
  Assign enabled (as built; the assign itself is aborted). PM-ASG-011 logs in
  the automation drivers: don't run it while another session uses them (a
  second login ends the other session's trip).

- Booked-trip guards (`pickme-booked-guards.spec.ts`, run 2026-12-07): the
  cancel, skip-stop and re-save guards find riders by the request's stored
  `trip_id`. A pending request has none (roll mode), so all three let the
  change through (bd48d23c; `test.fail`, each logs the stored value). A
  driver's accept stores it, and then all three hold. After an operator
  reject, a driver's accept answers 400 "This request is no longer available."

- Shuttle card create (`pickme-shuttle-create.spec.ts`, 2026-12-07, passed
  twice): the create POST always carries a country code, so the test
  intercepts it, checks what the page sent, makes a no-phone request through
  the rider API and answers the page with its uid; the assign card, driver
  choice and ASSIGN are real. With a driver on the shuttle the ⋯ menu is
  ~890 px tall, fixed and unscrollable: the flow runs at 1920×1080
  (card dc1ed545).

- Mid-trip line (`pickme-midtrip-line.spec.ts`, 2026-12-07, passed twice): the
  test wraps `google.maps.Polyline` before the page loads (init script) to
  read the lines the dashboard draws, and compares them with the run's road
  from `pickmeShuttle` (`route_polyline`, `run_position`). Both pass the stop
  at 3 m.

- Map pins (`pickme-map-pins.spec.ts`, 2026-12-07, passed twice): the test
  wraps `google.maps.Marker` before the page loads and reads each Pick Me
  pin's SVG bubble (count, fill colours) and title, and clicks it through
  the marker's own listener. Other people's requests can share the stops,
  so each pin is compared with the server's open requests at that stop.

- Map shared stop (`pickme-map-shared-stop.spec.ts`, 2026-12-07, passed
  in CI): no two routes in AUTOFR share a stop, so the test makes one for
  the run. Before changing route 2500 it captures the save Update Route
  would send with nothing changed (blocked). Then it adds route 2499's
  on-demand stop 18607 "Sector 57/58 Chowk" from the Edit Route map's stop
  library as On-Demand and presses Update Route. Adding at the end drops the
  custom segment on route 2500's last stop (the page warns); posting the
  captured save afterwards restores both. The requests are cancelled first:
  the Pick Me guard refuses to drop an on-demand stop with open requests.
  A save body edited by hand to add the stop answers 200 but stores
  nothing, so use the screen (`addLibraryStopAsOnDemand`).

- Map selection (`pickme-map-selection.spec.ts`, 2026-12-07): all three
  cases passed in 2 CI runs after the recorder fix. The shuttles had "no
  map position" only because `recordMarkers()` replaced `google.maps.Marker`
  and the dashboard's SlidingMarker (shuttle markers) calls it on its own
  instance (`Marker.apply(this, …)`); the wrapper now initialises that
  instance. With live shuttles a Google info window can take keyboard
  focus and keep Esc, so Esc is pressed with focus in the Pick Me card.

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
| PM-ASG-001 / 005 / 007 / 008, LIFE-002, E2E-001, RID-013 | Assign panel lists the org's drivers; not-ready driver needs the page's warning dialog ("Assign …?", Choose another / Assign anyway); assigned → Accepted with the driver; rider reads accepted; a stale tab can't assign again; rider cancel removes it |
| PM-RID-005 / 007 | time-dependent: on the persistent route while it is closed, a create is refused with the same message |
| PM-SET-002 / 003 | availability saves, survives a reload, can be set back; "As per Route Schedule" shows the no-schedule warning |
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
| PM-ASG-007 | Driver without a shuttle: NO SHUTTLE row; ASSIGN disabled until a driver is picked, then named; ASSIGN asks "Assign without a shuttle?" in the page's own dialog (no toast, no `confirm()` since 2026-12-08); Choose another sends nothing |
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
| PM-CRT-002 | Create Dispatch → the request is sent with the form's values, "Pick Me request created" in the page's green toaster (message only since 2026-12-11), bell card "Created by you" with 2 riders at the stop, drivers are offered it |
| PM-CRT-003 / ASG-002 | After Create Dispatch the map's assign card opens on the new request; ASSIGN from it gives it to that driver |
| PM-CRT-011 / CRT-009 | A double-click sends one request; the same phone again makes a SECOND request (operators are not limited: rider API decision, so the plan's "reused" note is out of date). Suggestion 03f4fec8: warn the operator first |
| PM-CRT-006 (`pickme-create-closed.spec.ts`) | Route closed: the stop field shows the rider API's reason, Create Dispatch sends nothing, and a direct `pickmeCreateRequest` is refused (`RIDER_API`), nothing created. Runs only while route 2499 is closed (after its last trip, ~22:00 IST weekdays, and Sunday); skips otherwise |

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

## When something Pick Me depends on fails (`pickme-failures.spec.ts`)

Plan PM-BELL-006, PM-ASG-006, PM-MAP-010. Read-only (`@prod`): every failure
is simulated in the browser (`pages/FRPickMe/pickme-failure-mocks.ts`).
Where a card is needed the bell shows a FAKE pending request, built from a
real History row (bucket set to "active", status pending); it never exists on
the server, and pickme-action (assign / decline) is always aborted.

| Test | Failure | What |
|---|---|---|
| PM-BELL-006 | pickmeRequests HTTP 500 on first load | "Could not load Pick Me requests." + "Ref: REQUESTS_HTTP_500" (role=alert), no "empty" list, History "Could not load history"; Retry recovers |
| PM-BELL-006 ×3 | server refusal, expired session, non-JSON page | the message and Ref code for each (REQUESTS_SCHEMA_MISMATCH, SESSION_REQUIRED + the server's text, REQUESTS_BAD_RESPONSE) |
| PM-BELL-006 | a refresh fails after a good load | "Could not refresh Pick Me requests. The list below may be out of date."; the last cards stay |
| PM-ASG-006 ×2 | pickme-drivers HTTP 500 / code 500 | "Could not load drivers. Please try again."; ASSIGN stays disabled (since 2026-12-08; it used to toast "Choose a driver first."), nothing sent |
| PM-MAP-010 | Google Maps SDK + tiles blocked | the Pick Me map stays silent (no Pick Me script errors); bell and Assign work |
| PM-MAP-010 | routing provider down | GraphHopper orgs (AUTOFR): POST /maps/directions and /maps/distance-matrix answer 503; Google orgs: Directions / Distance Matrix aborted. Bell, stop chip and map card work, and the Pick Me UI makes **no** routing call |

Maps on the dashboard (TMSLive `map-service.js`): Google always draws the map;
`MAP_SERVICE_CONFIG.service` = `graphhopper` swaps Google's Directions /
Distance Matrix for the PHP proxy `/maps/*`. The Pick Me map never routes: it
draws the saved lines (`route_polyline`, built by the driver server), so a
GraphHopper outage reaches it only through a trip's road not being ready
(TRIP-001/005, not covered yet).

Validated 2026-12-07 on staging: 9/9 twice (2 workers).

## Races: two people act on the same request (`pickme-races.spec.ts`)

Plan PM-ASG-008 / PM-ASG-005. `@crud`, staging, serial, live requests with the
team test phone.

| Test | What |
|---|---|
| PM-ASG-008 | The Operator (test page) and the Manager (second browser context, `ensurePickmeAuth(browser, "manager")`) assign the same request to different drivers at once. Both pages' `pickme-action` calls are held until both are sent, then released together, so the driver server decides (not the page's own re-read, which PM-ASG-004 covers). Exactly one answers 200; the winner's screen shows "Driver Assigned", the other "Cannot assign \| <server reason>"; rider, drivers and both reloaded screens agree on the winner |
| PM-ASG-005 | The operator has "Reject this request?" open, the driver accepts meanwhile, the operator confirms Reject request: the decline is refused ("Cannot reject \| <reason>"), the card shows the driver, the rider stays accepted |

Route change on assign (TMSLive 2026-12-07): when the chosen driver's shuttle
is on another route, the driver list says "route changes on assign" and ASSIGN
first asks "Change <shuttle>'s route?" (since 2026-12-11 the page's own alertdialog: "Change & assign" / "Keep route") → `web/dashboard/pickmeMoveShuttle`
moves the shuttle to the request's route for good, then assigns and reloads
the dashboard. AUTOFR's Digital Shuttle- 1 runs Lt. Vijyant Thapar Marg, so the
driver who picks it is moved. PM-ASG-008 confirms the move (approved
2026-12-07) and its cleanup moves the shuttle back to its own route through
the dashboard's route change (`changeShuttleData` / `assigntracker`, the call
`dashboard.js edit_tracker` makes), failing loudly if it can't. Toasts are
logged outside the page because the move reloads it.

Validated on route 2499 (Monday 13:07 IST): 2/2 twice; afterwards no open
requests, no held shuttles, Shuttle- 1 back on Lt. Vijyant Thapar Marg.

## Guards: an on-demand stop a rider waits at stays (`pickme-guards-route.spec.ts`)

Plan PM-GRD-003. While a rider waits at an on-demand stop, the dashboard
refuses to drop it from its route (Edit Route) or move it (Stops page):
TMSLive `Route::saveRoute` → `Pickme_Guard_Model::strandedByRouteEdit` /
`strandedByStopEdit`, checked before anything is written. Page objects:
`FrRouteEditPage` / `FrStopsPage` (`pages/FRPickMe/fr-route-edit.page.ts`).
`@crud`, staging, serial.

| Test | What |
|---|---|
| PM-GRD-003 | Edit Route, pending request: Remove Stop + Update Route → code 203, the exact reason, `pickme_block` (1 needs a driver), the "Riders are waiting here" modal; reloaded, the stop is still on the route |
| PM-GRD-003 | Stops page, accepted request: the page's own save with the stop moved ~110 m → refused ("move it or change its type", 1 waiting for its trip); the stop has not moved |

- Route **2500** and its on-demand stop 18615 (Block B, Noida Sector 3): no
  schedule, so a save regenerates no trips, and it takes requests at any
  time. A save on route 2499 would ask "This route has a schedule. Updating
  it will also update its trips", so 2499 is never used here.
- Safety net: each test first captures the exact save the page would send
  with nothing changed (blocked; nothing saved). If the guard ever let the
  change through, `afterEach` posts that capture again and the test fails.
- Removing a stop next to a custom-drawn segment first shows "Custom Segment
  Warning" (page only); the page object continues past it. Update Route does
  nothing while the map is still working out the route, so the page object
  presses it until the save is sent.
- Checked while writing it: the Stops page posts the stop's own `type`
  (pick-up / drop-off mode), not the route's on-demand flag, so an unchanged
  Stops-page save is not refused (no false block).
- Validated on staging 2026-12-07 14:20 IST: 2/2 twice in a row.

## Assigning a driver who is already on a trip (`pickme-midtrip.spec.ts`)

Route 2500 "Lt. Vijyant Thapar Marg" (no schedule, open at any time) and its
on-demand stop 18617 "Udyog Marg Bridge", between 18616 "Sector 15A" and
18618 "Noida Sector-15" on the run. Requests come from the rider API with no
phone, so nobody is texted. The automation driver REALLY starts a trip of its
own on the route through the driver API.

| Test | What | Staging (2026-12-07, 2 runs) |
|---|---|---|
| PM-ASG-009 | The driver is at Sector 15A. The operator assigns them: the card goes straight to "Heading to pickup", the same run now has 18617 in route order (resume-trip), and the driver picks the rider up. Then "Picked up · time" and History "Trip completed" | passes |
| PM-ASG-010 | The driver has driven past 18617 (arrived at Noida Sector-15). The operator assigns them: must not answer "Driver assigned" while 18617 stays off their trip | Was `test.fail` (answered 200 "Driver assigned" with the stop not added; card d7c35b87). Passed unexpectedly in CI 2026-12-11, so `test.fail` is removed; the test now asserts the fixed behaviour. The "already passed this stop" note is still recorded, not asserted |

- **Run order:** the driver API's stop list also has the route's on-demand stops the run doesn't serve (`seq` -1). A stop added mid-run keeps `is_included` "0" but gets a `seq`, so `servedStops()` filters by `seq`.
- **Repeats are safe:** run-stop-progress keeps the first arrived / departed value, so `driveTo` can replay a run from its start.
- **Cleanup:** the test answers its own rider (picked up). afterEach marks any rider still on the run as no-show, sends one that isn't on the run back to the queue, ends the trip and cancels the rest. A rider marked no-show keeps status `accepted` with a pickup mark: that counts as closed (History "No-show").
- **Shared drivers:** the Pick Me specs share the two automation drivers. A second driver-API login ends the first one's trip, so never run two driver specs at the same time, in this repo or another worktree.

## The operator's view of a running trip (`pickme-trip-refresh.spec.ts`, `pickme-trip-skip.spec.ts`)

Both use route 2500 and its on-demand stop 18617 "Udyog Marg Bridge". The request comes from the rider API with no phone, and the automation driver accepts it, starts the trip, picks the rider up and ends the trip through the driver API.

| Test | What | Staging (2026-12-07, 2 runs) |
|---|---|---|
| PM-TRIP-005 | The request's map card is open (from the shuttle's Pick Me line) and the driver starts the trip. Within 30 s of Start Trip the line says "Heading to pickup" and the card no longer says the pickup joins when the trip starts. The 30 s `runFor` cache never shows an old run | passes (the operator saw the trip 2.1 s after Start Trip) |
| PM-TRIP-004 | A temporary schedule on route 2500, then the last stop 18618 "Noida Sector-15" is skipped on the rider's trip (Trip Times, `fr-schedule/trip/stop`). The shuttle card ("View shuttle" on the request card) shows "SKIPPED THIS TRIP (1)" and "Noida Sector-15 · planned time". The map label says "SKIPPED · time" before any departure, "WILL SKIP" while the shuttle is before the stop, and "SKIPPED · time" once it has left the last stop it serves | passes |

- **Why the last stop:** WILL SKIP shows only while the shuttle's next stop comes before the skipped one. A departure from the origin (seq 0) doesn't count as progress, so the test leaves B-78 and H51 Block A first.
- **Skip guard:** the trip guards refuse to skip a stop with an open Pick Me request on that trip. That's why 18618 is skipped, not the rider's stop.
- **Leaving the last served stop:** `PickmeDriverApi.leave(run, stopId)` arrives at and leaves every stop up to and including it (`driveTo` stops on arrival).
- **Not checked:** whether the base route line is redrawn (a Google Maps line with no test hook).
- **Cleanup (TRIP-004):** the rider is answered or cancelled and read back, the skip is undone, the schedule is emptied and deleted, and the route is shown to have no schedule and no trips ("restored" annotation). The helpers are copies from `pickme-booked-guards.spec.ts`.

## A shuttle with its ignition off but on a trip (`pickme-trip-ignition.spec.ts`)

The automation shuttles send no GPS, so the left list shows them as IGNITION OFF. The driver accepts a no-phone request at 18617 and REALLY starts a trip (driver API). The test skips if the shuttle happens to be reporting ("Running").

| Test | What | Staging (2026-12-07, 2 runs) |
|---|---|---|
| PM-TRIP-006 | From "View shuttle" on the request card, and from the shuttle's name in the left list (the dashboard's focusMap), the Pick Me card says "On trip" and no "This shuttle is not running." box shows | passes (Digital Shuttle -3, IGNITION OFF) |

- **Left list:** the focus control is the shuttle's name (`.shuttlefocus`, onclick focusMap). A click elsewhere on the card doesn't focus the shuttle.
- **Why no box:** focusMap only refuses a shuttle the page has never heard from, or one that isn't reporting while the "running only" filter is on. Pick Me's focusMap wrapper then opens the shuttle's Pick Me card from its open run.
- **Cleanup:** the rider is picked up and the trip ended. afterEach marks / requeues / cancels anything left and reads each request back.

## A rider's request on a route with no trip today (`pickme-rider-schedule.spec.ts`)

Uses a temporary schedule on route 2500 (the persistent schedule is never touched) and a request from the rider API with no phone at 18617 "Udyog Marg Bridge". No driver is used.

| Test | What | Staging (2026-12-07, 2 runs) |
|---|---|---|
| PM-RID-010a | The schedule runs on every weekday except today: the route has trips, none today. The rider's request is refused with "No more trips on this route today" (L16) and nothing is saved | passes |
| PM-RID-010b | The schedule exists but every row is "No Service" (0 trips). It counts as a route without trips: the request is accepted as pending, then cancelled | passes |

- **Cleanup:** the request is cancelled and read back, the schedule is deleted, and the route is shown to have no schedule and no trips ("restored" annotation).
- **Shares route 2500:** while it runs, route 2500 has a schedule (closed in 010a). Don't run it at the same time as other specs that use route 2500.

## The rider's text message link (`pickme-sms-link.spec.ts`, needs a person)

PM-E2E-003: an operator creates a request from the dashboard, the rider API texts a real phone a link, and that link opens the same request. The text reaches a real phone, so a person passes the link in. Never part of the unattended runs.

| Step | Run with | What |
|---|---|---|
| 1 | `PICKME_E2E003=create` (+ `PICKME_E2E003_PHONE=team\|second`) | The operator's Create Pick Me Request form creates a request on E Block Sector 55 Market for one of the two approved phones. **Sends one real text.** The "created" annotation gives the uid. `retries: 0`, so it never texts twice |
| 2 | `PICKME_SMS_LINK=<link>` `PICKME_E2E003_UID=<uid>` | The link opens in a fresh Pixel 7 browser and must load THAT request (Finding Driver, stop, "QA PM Sms Link (1 Rider)", note). The rider cancels it there with a reason ("Request Canceled Successfully!"), and the operator's History shows "Cancelled · The rider cancelled" |
| close | `PICKME_E2E003=close` `PICKME_E2E003_UID=<uid>` | Closes a request step 1 left open (rejected through the driver API by the `operatorRequests` teardown, then checked). Uses a driver login, so check that no other session is using the drivers |

- **Phones:** only the team test phone and +91 9205313831 (approved by the user on 2026-12-07). The spec refuses anything else.
- **Validated** on staging 2026-12-07 with the second phone: step 1, then step 2 passed.
- **Finding:** the reason the rider picks is sent (`{"reason": …}`) but isn't on the request or the operator's row (`close_reason` null), so the operator never sees why the rider cancelled. Suggested as an improvement.
- The link page itself (reload, other routes, cancel sheet) is covered in the rider repo, `pick-me-link-cancel-end.spec.ts`.

## The map card on a 1280×720 screen (`pickme-map-popup-fit.spec.ts`)

Route 2499 (the scheduled route), its first on-demand stop: two no-phone requests, so the stop pin opens the stop's list. No driver is used. The pin is clicked through the marker's own listener (`FrPickmeMap.recordMarkers` / `clickPin`).

| Test | What | Staging (2026-12-07, 2 runs) |
|---|---|---|
| PM-MAP-015 | At 1280×720 the card fits the window as the stop list, one request and "View all drivers"; its ✕, REJECT, ASSIGN and rows are on top at their centres. The ‹ toggle doesn't overlap the banner's or the bell's badge, with the panel open or collapsed (the panel is opened again at the end) | passes |

- **"On top":** the element at the control's centre is the control. A disabled ASSIGN ignores the pointer, so its own container there counts as not covered.
- **The banner** hides itself some seconds after the page loads, so its badge is checked as soon as it shows (skipped with a note if it never shows).
- **Recorded, not asserted:** what the banner covers while it shows (Watch Tutorial and the route dropdown at 1280: card 924d4a8f) and driver names the card cuts off (3 of 3, no ellipsis or tooltip: card 4e3e7ba7).
- **Cleanup:** both requests are cancelled by their riders and read back.

## Pins follow the route dropdown (`pickme-map-route-filter.spec.ts`)

Route 2499 (the scheduled route), its first on-demand stop: one no-phone request. No driver is used. Each route in the dashboard's route dropdown that isn't focused has an eye toggle ("Show/Hide on this view only"); pickme-map.js `applyRouteFilter` re-reads `mapFilterArray.hiddenRoutes` every 2 s and redraws the Pick Me pins.

| Test | What | Staging (2026-12-08, 2 runs) |
|---|---|---|
| PM-MAP-001 | Focus route 2500 (the focused route has no eye toggle): 2499's pin stays. Hide 2499: the pin leaves within a filter tick, and the page would save `hiddenRoutes: ["2499"]`. Show it again: the pin comes back | passes (no pins left on the map while 2499 is hidden) |

- **Nothing is saved:** the eye toggle and the focus both write the org's map filter (`update-mapfilter` → `org_data` `c_filter`, shared by every dashboard user of the org). The test answers that call itself (as `text/html`, like the real endpoint: the page JSON.parses the text), records what would have been saved, and reloads at the end to show the hidden routes and the focused route are unchanged ("restored").
- **The banner** sits over the dropdown button while it shows (card 924d4a8f), so the test waits for it to hide itself (about 10 s; annotated).
- **Recorded:** other writes to the dashboard while toggling (none) and pins of other routes while 2499 is hidden.
- **Cleanup:** the request is cancelled by its rider and read back.

## Choosing a driver by clicking their shuttle (`pickme-map-offduty.spec.ts`)

Route 2499, its first on-demand stop: one no-phone request. Both automation drivers are used, plus route 2500. While "View all drivers" is open, a click on a driver's shuttle marker picks that driver (pickme-map.js `bindShuttleClicks` → `choose`); the test triggers the marker's own click listener (the dashboard's `markerArray`).

| Test | What | Staging (2026-12-08, 2 runs) |
|---|---|---|
| PM-MAP-011 | Driver 1 runs a trip on route 2500: its card row says "Unavailable" (reason in the title) and "On a trip · <route>"; picked, a ring on its shuttle; ASSIGN is refused ("Cannot assign" in the page's red toaster); the request stays pending with nobody on it. Driver 2 holds a shuttle and is off duty: since 2026-12-11 its row has no "Off duty" / "Unavailable" pill (an assignable driver's pill shows the shuttle state); ASSIGN asks "Assign an off-duty driver?", Choose another sends nothing. Every pickme-action is aborted. Since 2026-12-08 a shuttle click on the map no longer picks a driver (the "All drivers" panel that allowed it is unreachable) | updated 2026-12-08, not yet run |

- **As built, only one kind of driver is refused:** one out on a trip of another route (tms-driver `pickMeEligibleDrivers`). Off duty, signed out and without a shuttle are assignable by design, with a note. The plan row asked for "off duty → refused", so the test checks the refusal on the driver the app really refuses and the warning on the off-duty one.
- **Off duty:** `PickmeDriverApi.setOnDuty(false)` (POST /active-status, the driver app's switch). Cleanup always switches the driver back on.
- **Never assigns to driver 3:** Pick Me Android Driver (TRIP-003's stale run on 2499) is the list's preselected first row. ASSIGN is pressed only once driver 1's row is the chosen one.
- **Cleanup:** driver 2 back on duty, the rider cancels, driver 1's trip ends, both shuttles are released and checked ("restored").
- **Shared drivers:** don't run it at the same time as any other driver spec.

## Rider names the JSON API can't express (`pickme-name-encoding.spec.ts`)

Plan PM-BELL-010 (the accents / apostrophe part is in `pickme-requests-crud.spec.ts`). Route 2499, its first on-demand stop, no phone, no driver. Guards the staging fix in TMSLive `Dashboard::pickmeJson` (`JSON_INVALID_UTF8_SUBSTITUTE`).

| Test | What | Staging (2026-12-08, 2 runs) |
|---|---|---|
| PM-BELL-010 | A name with invalid UTF-8 bytes and one with an emoji, each posted as raw bytes by its own guest rider: the rider API answers valid JSON; the operator's pickmeRequests stays valid JSON with status true and holds both; the bell shows both cards | passes. Stored: "QA PM Bad �( Byte �" and "QA PM Emoji ?" |

- **Raw bytes:** a JSON string can't hold invalid UTF-8, so the spec builds the body itself and does its own guest login (PickmeRiderApi.create takes an object).
- **One rider per case:** a rider's second create returns its open request (same uid, the new name ignored; Rider-Web takes the rider to it), so each case has its own guest rider.
- **Emoji become "?"** when TMSLive reads them (database.php `char_set` utf8): card 8df8b334, tracked by PM-RID-014 (`test.fail`). Recorded here, not asserted.
- **Shared list:** if the encoding fix regressed, pickmeRequests would fail for every AUTOFR dashboard while the requests are open, so each lives about a minute. Tell the other sessions before running it.
- **Cleanup:** each request is cancelled by its rider and read back.

## A live card before its database row (`pickme-socket-before-row.spec.ts`)

Plan PM-BELL-007. Route 2499, its first on-demand stop, one no-phone request, no driver. How the dashboard takes a new request (TMSLive `pickup-notification.js`): the socket2 handler for `new_fr_pickme_request` adds a card at once (`addPickmeCard` skips an id that already has a card) and re-reads `web/dashboard/pickmeRequests`, which redraws every Pick Me card from the rows (`renderPickmeToday`).

| Test | What | Staging (2026-12-08, 2 runs) |
|---|---|---|
| PM-BELL-007 | The page's list reads leave our row out (in the test's browser only) while the real frame arrives: the frame adds the card and the toast; once the row is readable and after a reload there is exactly one card; replaying the same frame (as a socket reconnect does) adds no card, no toast, and doesn't raise the badge | passes. Card while the row is hidden: 0 (dropped by the redraw until the next read) |

- **Nothing faked on the server:** the frame is the real one. `page.route` only strips rows with our unique rider name from the page's own pickmeRequests answers while the test holds it.
- **Recorded, not asserted:** a read without the row drops the socket card. In real use the row is saved before the frame goes out, so this is a note, not a bug.
- **Badge:** it counts the whole org's pending requests (and legacy notifications), and other sessions change it. So the replay check only requires it not to rise above both its earlier value and the server's pending count.
- **Cleanup:** the request is cancelled by its rider and read back.

## End of day: requests nobody serves are closed (`pickme-expiry.spec.ts`)

Plan PM-LIFE-004 / 005 / 006 (scenario S4 of TMSLive
`docs/pickme-route-schedule-simulation/PICKME-REQUEST-EXPIRY.md`). The driver
server's sweep (tms-driver `global/pickme_expire.js`, every 60 s) closes a
request once the day's last trip left more than 15 min ago
(`frNextTripBufferMin`; AUTOFR sets no `pickme_expire_grace_min`) and no run
is driving it. `@crud`, staging, real time.

| Test | What |
|---|---|
| PM-LIFE-006 / LIFE-004 | Nobody answers: stays Pending until the last trip + 15 min, then rider `expired`, History "Expired · The last shuttle of the day has gone." (`close_reason` `no_trip_left`), closed no earlier than the deadline |
| PM-LIFE-005 | A driver accepts and drives no trip: closed at the same time, History "Expired · The shuttle that accepted this request did not run." (`not_served`); the driver no longer holds it |

- Runs only from `scheduled-pickme-expiry.yml` (Mon-Fri 16:10 UTC = 21:40
  IST, before route 2499's 22:00 last trip; ~45 min), which sets
  `PICKME_EXPIRY=1`. Everywhere else it skips.
- The team phone holds one open request at a time, so one case per evening:
  Mon/Wed/Fri pending, Tue/Thu accepted (`PICKME_EXPIRY_CASE=pending|accepted`
  overrides).
- No settings change. The hidden per-org expiry keys (`pickme_max_wait_min`
  …) have no UI; writing them would go through the settings endpoint that
  accepts any key (card 963e4e88), so the test waits for the real deadline.
- Still open: LIFE-007 (overnight trips: AUTOFR has no window past
  midnight) and LIFE-008 (accept racing the sweep).

## Run

```bash
# staging only; --no-deps skips tests/auth.setup.ts (ASAP org login), which Pick Me doesn't use
# read-only and form tests (2 workers at most on shared staging)
PW_WORKERS=2 npx playwright test tests/FRPickMe --project=chromium --no-deps --grep-invert @crud   # includes pickme-failures.spec.ts
# then the Route Schedule writes, alone and one at a time
PW_WORKERS=1 npx playwright test tests/FRPickMe/pickme-route-schedule-crud.spec.ts --project=chromium --no-deps
# then the operator assign / reject on live requests, alone and one at a time
PW_WORKERS=1 npx playwright test tests/FRPickMe/pickme-assign.spec.ts tests/FRPickMe/pickme-operator-trip.spec.ts tests/FRPickMe/pickme-create.spec.ts tests/FRPickMe/pickme-live-alerts.spec.ts tests/FRPickMe/pickme-guards.spec.ts tests/FRPickMe/pickme-races.spec.ts tests/FRPickMe/pickme-guards-route.spec.ts tests/FRPickMe/pickme-midtrip.spec.ts tests/FRPickMe/pickme-trip-refresh.spec.ts tests/FRPickMe/pickme-trip-skip.spec.ts tests/FRPickMe/pickme-rider-schedule.spec.ts tests/FRPickMe/pickme-trip-ignition.spec.ts tests/FRPickMe/pickme-map-popup-fit.spec.ts tests/FRPickMe/pickme-map-route-filter.spec.ts tests/FRPickMe/pickme-map-offduty.spec.ts tests/FRPickMe/pickme-name-encoding.spec.ts tests/FRPickMe/pickme-socket-before-row.spec.ts --project=chromium --no-deps
# then the request and settings writes, one spec at a time (same route and org)
PW_WORKERS=1 npx playwright test tests/FRPickMe/pickme-requests-crud.spec.ts --project=chromium --no-deps
PW_WORKERS=1 npx playwright test tests/FRPickMe/pickme-settings-crud.spec.ts --project=chromium --no-deps
```
