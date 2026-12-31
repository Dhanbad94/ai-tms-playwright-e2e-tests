# Pick Me (Fixed Route mode): end-to-end automation plan

Written as a plan on 2026-12-04; since then P0, Route Schedule and the untouched items (2026-12-05) were automated. The Feasibility column holds each case's real status: ✅ done (test id and spec), 🟡 partly / built but not yet run / not built, ⛔ blocked (reason). A case is ✅ only when its test ran and passed on staging.

**Where the work goes:** every Pick Me task lives in its own folders, separate from the rest of the suite:
- specs: `tests/FRPickMe/` (fixtures in `tests/FRPickMe/fixtures/`)
- page objects: `pages/FRPickMe/` (barrel `index.ts`)
- tag `@fr-pickme`, test ID prefixes `PM-*` (section 2), added to `CONVENTIONS.md` and `app-map.yaml` in P0

Each phase in section 3 is one reviewable PR. Every area covers positive, negative and edge cases.

Security-relevant findings are not listed in this public repository; they were shared with the team separately.

**Sources read** (read-only):
- TMSLive `staging-ecs` @ `d38a22411c`: the docs in `docs/pickme-route-schedule-simulation/` and the three QA runs (16, 17, 18 Nov).
- `HANDOFF_pickme-driver-list.md`.
- The code listed in section 1.
- The three QA test repos (operator web, rider web, driver app).

**Legend**
- **Verified:** read in code or doc.
- **Suspected:** not reproduced on staging.
- Mutating flags: `@prod` = read-only, safe on preprod and production; `@crud` = writes data, staging only.

---

## 0. Existing coverage (to avoid duplicates)

| Repo | Pick Me / FR coverage today |
|---|---|
| `ai-tms-playwright-e2e-tests` (operator web, this repo) | **None.** It has On-Demand ASAP (`tests/ASAPOperationMode`), Settings, Reports and login only. |
| `ai-tms-riderapp-playwright-e2e-tests` (rider web) | **None.** It has On-Demand only (`tests/on-demand/{asap-only,future-booking-only,platform}`). |
| `tms-driverapp-e2e-tests` (Kotlin/Appium, driver app) | **None.** It is an On-Demand foundation; per its README it is "not yet built or executed". |
| TMSLive's own dev tests (`scripts/test_pickme_*`) | Unit and headless coverage for the dev team, not e2e on staging:<br>- `test_pickme_lifecycle.php`: 92 classifier cases (timezones, DST, 24:30 trips)<br>- query builder / request window / operator identity / dashboard queries<br>- `test_pickme_driver_contract.js`<br>- `test_pickme_map_browser.cjs`, `test_pickme_popup.cjs`, `test_pickme_load_error_browser.cjs` (stubbed map and socket) |
| A local Rider-Web checkout | Stale (Aug 2025): it only has `FR/FrRoute`, no `PickMeModal`. The rider UI must be studied on staging rider web. |

Consequence: all e2e coverage below is new. Pure classifier and timezone logic is already unit-tested by dev, so e2e covers only representative lifecycle cases plus the staging wiring.

---

## 1. Feature inventory

| # | Area / actor | What it does | TMSLive files (operator side) | Status |
|---|---|---|---|---|
| F1 | **Operation Settings (FR)** | Pick Me Requests on/off (`pickme_enabled`); Request availability Any time / As per Route Schedule (`pickme_availability`); Driver Assignment (`pickme_assignment`) was removed by design on 2026-12-07 (TMSLive f758d385); the server still validates the key. Mode of Operation is admin-only. Routes without a schedule are listed as a warning. | `views/profile/fr-operation-setting.php`, `controllers/Ajax.php:3156` (allowed values), `updateSettingWithAllChecks` | **Implemented, saved and shown.** Whether other services enforce it depends on them:<br>- the rider API (`pickme_enabled`, `availability`) — implementation not confirmed<br>- the driver server (`pickme_assignment`) — moot, the setting was removed (2026-12-07)<br>(OPERATION-SETTINGS.md: "change nothing until those teams add the checks") |
| F2 | **Rider creates a request** (Rider-Web + rider API) | `POST /pick-me-request/` needs an on-demand stop (`rs_type 2`).<br>- Refused after the day's last trip (L16).<br>- With `schedule`, refused before the first trip ("Pick Me opens at …").<br>- With `enabled = 0`, refused ("not available right now").<br>- Duplicate (same rider, stop and day) returns the open request.<br>- SMS "Ride request submitted" with a link.<br>- Socket `fr_pickme_request`. | Not in TMSLive (TMSRiderAPI, Rider-Web) | Create: **implemented**. Availability API `pick-me-availability`: on staging per the 1 Dec docs, **verify**. Rider cancel: **not implemented** as of the 28 Oct hand-off, **verify**. |
| F3 | **Operator bell / banner / request list** | Banner "You've New Pick Me Requests · View Requests"; the bell badge counts **pending** only.<br>- Active tab: pending + waiting + on_trip.<br>- History tab: latest 100, labelled No response / Not picked up / Trip completed / Declined / Cancelled / Expired.<br>- Reloads from the DB on load, bell open, focus, every socket event, reconnect and `next_change_at`.<br>- Error codes `REQUESTS_TIMEOUT`, `SESSION_REQUIRED`, etc. | `js-v1/pickup-notification.js`, `Dashboard::pickmeRequests` (4218), `models/Pickme_Lifecycle.php` | **Implemented** |
| F4 | **Operator map** | - Pins: orange = waiting with rider count, purple = accepted; one pin per stop and status.<br>- Popup: top-3 drivers, ASSIGN `<NAME>`, REJECT/Dismiss, "Request k of K" pager, waiting time (amber from 5 min).<br>- See / View all drivers panel with ‹ back, ✕ and Exit Selection.<br>- Driver preview: dashed line, ringed shuttle.<br>- Accepted popup: View shuttle.<br>- Shuttle Pick Me card `pickmeShuttle`: "Stop k of N", skipped stops, "Waiting for trip start / Heading to pickup / Picked up".<br>- Stop info-window section "PICK ME WAITING AT THIS STOP".<br>- Esc closes. No Google Maps → module silent. | `js-v1/pickme-map.js`, `css-v2/pickme-map.css`, `Dashboard::pickmeShuttle` (4319), `pickmeByVin` | **Implemented.** ETA / "Trip delayed" impact chips are **not built** (no data). |
| F5 | **Operator assign / reject** | Assign re-reads the DB, then the driver server `POST driver/api/v1/pickme-action {action:'assign', driver_id, assigned_by}`. Reject = `{action:'decline'}`. Driver list = `driver/api/v1/pickme-drivers` (ranked, `assignable`, `assign_error`, `shuttle_capacity`); a warning needs a `confirm()`.<br>Legacy orgs (`PICKME_LEGACY_ORG_KEYS`) are Dismiss-only and client-side. | `pickup-notification.js:233, 509, 2074` | Operator side **implemented**. Driver-server endpoints are called; the 28 Oct docs said "exist on no driver branch". **Verify on staging first (P0)**: if missing, the popup shows "Could not load drivers". |
| F6 | **Operator creates a request** (1 Dec) | Form: route, on-demand stop, 1–4 riders, name (cleaned, ≤ 50), phone with country code (6–15 digits), note ≤ 255.<br>- Create / Create & Dispatch / Create & Assign from a shuttle; five entry points plus a map-click stop pick.<br>- A closed route shows the rider API's message and blocks submit.<br>- Server: `guest-user` + `pick-me-request` with an HMAC operator token (`created_by`).<br>- Card shows "Created by you / operator". | `js-v1/pickme-create.js`, `Dashboard::pickmeCreateRequest/pickmeAvailability/pickmeCreateOptions` (4503–4752) | **Implemented** in TMSLive. Needs:<br>- `PICKME_OPERATOR_SECRET` set on both sides, or the form returns "not set up for this environment"<br>- `created_by` column (`004_fr_schema.sql` §11) on the staging DB — **open**<br>- rider API `x-pickme-operator` support |
| F7 | **Driver app** (tms-driver + mobile) | - Pending list (`getPendingPickMe`, `pickMeSlot`: offered while the next trip can carry it, 15 min buffer).<br>- Accept / reject `POST /pick-me-action` (row lock, `pending` guard).<br>- Start Trip claims accepted requests and inserts OD stops (`placeOnDemandStops`).<br>- Stop progress (`arrived_at` / `departed_at`), end trip releases unvisited ones. | Not in TMSLive | Accept / reject / start: **implemented**. Stop progress, saved road (L2/L3), expiry sweep: **designed; staging status unknown**. |
| F8 | **Lifecycle / history / expiry** | Classifier states: pending, waiting, on_trip, completed, not_served, no_response, declined, cancelled, expired. Constants: `PENDING_GRACE` 1 h, `PENDING_TRIP_GRACE` 15 min, `TRIP_GRACE` 2 h, `RUN_HOURS` 24.<br>Driver-server expiry sweep (`expired` with a reason) designed 30 Nov. | `Pickme_Lifecycle.php`, `Dashboard::pickmeRequests` | Classifier: **implemented**. Sweep / `broadcast_until`: **designed; nobody wrote `broadcast_until` as of the docs**. |
| F9 | **Guards** (don't strand a held rider) | Refuses, with a `pickme_block` modal, when an Active Pick Me rider is held:<br>- changing a driver's shuttle or deleting / blocking a driver<br>- deleting a route or editing its stops (removing an on-demand stop)<br>- schedule trip edits (skip / cancel on booked trips) | `models/Pickme_Guard_Model.php`, `js-v1/pickme-guard-modal.js`; callers: `Ajax.php:50`, `Dashboard.php:3927/3950/4060`, `Route.php:817/964/988/999`, `Fr_Schedule.php:1383`, `admin/Ajax_Util.php:475` | **Implemented** |
| F10 | **Sockets / contracts** | `fr_pickme_request` → `new_fr_pickme_request`; `pickup_request` (accept / reject / assign / expired); `pickmeStatus` to the rider room (expiry design); session-lock fix (50 ms retry). | `pickup-notification.js`, `Session_predis_driver.php` | **Implemented**, relayed by the driver server |

---

## 2. Test case matrix

Prefixes: `PM-SET`, `PM-RID`, `PM-BELL`, `PM-MAP`, `PM-ASG`, `PM-CRT`, `PM-DRV`, `PM-TRIP`, `PM-LIFE`, `PM-GRD`, `PM-API`, `PM-RBAC`, `PM-SCH`, `PM-E2E`.

Layer key:
- **OP** = operator Playwright (this repo, `tests/FRPickMe/` + `pages/FRPickMe/`)
- **RW** = rider Playwright repo
- **DRV** = Kotlin driver repo
- **API** = Playwright `request` API tests (this repo)

Feasibility key: ✅ automatable now ("✅ done" = a test on `main`) · 🟢 built, not merged yet · 🐞 known bug (a `test.fail` or a filed card) · 🟡 needs data or setup · ⛔ blocked (missing service or decision) · ➖ no longer applies (removed by design).

**Status (2026-12-08), 154 rows:** ✅ 125 · 🟢 5 · 🐞 9 · 🟡 8 · ⛔ 6 · ➖ 1 (recounted from the rows: BELL-007 done in its own spec; MAP-015 done in #81, MAP-001 in #87, MAP-006 in #86, MAP-011 in #88, BELL-010 in #89; DRV-006 no longer applies since Driver Assignment was removed; the blocked DRV rows re-checked on 2026-12-08 against the driver app device tests and the driver API tests in both repos; DRV-003 done and DRV-009 built in an open PR). Since the driver API runs trips (PM-E2E-004), rows that said "needs a driver to start a real trip" are now done or feasible.

What is left, by kind:
- **Built, waiting for a merge or a run:** DRV-009 (driver run date with no timezone, open PR, runs only 00:00 – ~11:30 IST); LIFE-004 / 005 / 006 (expiry, merged in #61, scheduled evening workflow; first run 2026-12-08 21:40 IST); CRT-006 (closed-route create, open PR, runs only while route 2499 is closed); RID-005 / 007 and SCH-045 (built, skip outside their time window, not yet run inside it).
- **Bugs:** GRD-004 (pending), SCH-047 (skip) and GRD-007 (re-save) wait for bd48d23c (`test.fail`); ASG-010 dropped `test.fail` on 2026-12-11 (d7c35b87 looks fixed: the test passed unexpectedly); RID-014 / 015, CRT-008, API-006 and API-011 are `test.fail` until their cards are fixed.
- **Feasible now, not built:** none.
- **Needs data or a time window:** RID-012, LIFE-007, TRIP-003, BELL-005.
- **Partly done:** DRV-005 (operator-rejected done; accepting an expired request waits for the expiry spec to pass). MAP-001's route dropdown part is done since 2026-12-08 (`pickme-map-route-filter.spec.ts`), and MAP-006's View shuttle (`pickme-map-view-shuttle.spec.ts`).
- **No longer applies:** DRV-006 and SET-009's `operator` part (Driver Assignment removed by design, 2026-12-07).
- **Blocked:** a looping route on AUTOFR (DRV-007, test data); legacy orgs (BELL-011, ASG-012); an environment without the operator secret (CRT-007); deleting or blocking a driver (GRD-002, not allowed); accept racing the expiry sweep (LIFE-008, card f42c1491).
- **Map cases:** MAP-011 is automated since 2026-12-08 (`pickme-map-offduty.spec.ts`); MAP-001 / 003 / 004 / 006 / 007 / 012 / 013 are now automated by wrapping `google.maps.Marker`; MAP-005 runs in CI since the recorder fix; a read-only hook is requested in card 779f601a.

### 2.1 Settings — PM-SET (OP)

| ID | Type | Case | Mut | Feas |
|---|---|---|---|---|
| SET-001 | P | Manager sees Pick Me Requests / Request availability with the current values; a missing key shows the defaults (Enabled / Any time). Driver Assignment is gone (removed by design 2026-12-07, TMSLive f758d385) | @prod | ✅ (panel absent asserted on staging only) |
| SET-002 | P | Toggle each setting, save, reload: the value persists (restore afterwards) | @crud | ✅ done: PM-SET-002 / 003 (`pickme-settings-crud.spec.ts`; Request availability only since Driver Assignment was removed 2026-12-07) |
| SET-003 | P | "As per Route Schedule" lists routes without a schedule as a warning | @prod | ✅ done: PM-SET-002 / 003 (`pickme-settings-crud.spec.ts`) |
| SET-004 | N | Manager can't change Mode of Operation: since staging's 2026-12-11 Settings redesign the panel is gone (no Fixed Route / On-Demand radios); the Fixed Route pane is shown (before: On-Demand disabled with "contact TrackMyShuttle Support") | @prod | ✅ |
| SET-005 | N | Disabling Pick Me hides or disables the dependent options (as the UI defines it) | @crud | ✅ done: PM-SET-005 (`pickme-settings-crud.spec.ts`) |
| SET-006 | N | Server rejects values outside {0,1} / {any,schedule} / {driver,operator} (forged `updateGlobalSettings` post on staging) | @crud | ✅ done: PM-SET-006 (`pickme-settings-rules.spec.ts`): 9 invalid values → "Please select a valid option.", missing value / inherit 2 → "Invalid request", nothing changed |
| SET-007 | N | Operator role: no Settings access (RBAC) | @prod | ✅ done: PM-RBAC-002 (`pickme-foundation.spec.ts`) |
| SET-008 | E | Rapid toggle on/off/on, and two tabs saving different values: last write wins, UI consistent after reload | @crud | ✅ done: PM-SET-008 (`pickme-settings-rules.spec.ts`): three quick clicks end on the last; two Manager tabs saving different settings keep both |
| SET-009 | E | Effect checks (cross-app, see E2E): `enabled = 0` → rider refused; `schedule` before the first trip → "Pick Me opens at h:mm"; `operator` → driver can't accept | @crud | ✅ done: `enabled = 0` (PM-SET-005 / RID-006), `schedule` before the first trip (PM-SCH-040); a driver can accept (PM-SET-009, `pickme-driver-accept.spec.ts`). The `operator` part no longer applies: Driver Assignment was removed by design (TMSLive f758d385, 2026-12-07; card 2a25cd4b) |

### 2.2 Rider request — PM-RID (RW + API)

| ID | Type | Case | Mut | Feas |
|---|---|---|---|---|
| RID-001 | P | Rider opens an FR route; on-demand stops offer Pick Me; submit with 1–4 riders → "Ride request submitted", status pending | @crud | ✅ done: PM-RID-001 (`pickme-requests-crud.spec.ts`), rider API with no phone |
| RID-002 | P | Status page / polling shows pending → accepted (driver and shuttle) → on trip → picked up | @crud | ✅ done: pending → accepted (PM-ASG-001 / E2E-001); on trip → picked up, the rider reads `on_trip` then `picked_up` (PM-E2E-004, `pickme-operator-trip.spec.ts`, trip driven through the driver API) |
| RID-003 | P | Same rider, stop and day again → the existing open request is returned (no duplicate row) | @crud | ✅ done: PM-RID-003 (`pickme-requests-crud.spec.ts`) |
| RID-004 | N | Standard (non on-demand) stop → "This stop is not available for pick up requests" | @crud | ✅ done: PM-RID-004 (`pickme-validation.spec.ts`): a real regular stop of the route and another route's on-demand stop |
| RID-005 | N | After the last trip of the day → "No more trips on this route today" | @crud | 🟡 built, time-dependent: PM-RID-005 / 007 (`pickme-requests-crud.spec.ts`) runs only while the persistent route is closed; skipped in the 2026-12-05 run (route open), not yet executed |
| RID-006 | N | `pickme_enabled = 0` → "Pick Me requests are not available right now" / button hidden | @crud | ✅ done: PM-RID-006 (`pickme-settings-crud.spec.ts`); the rider API refuses with "Pick Me requests are not available right now" |
| RID-007 | N | `schedule` before the first trip → "Pick Me opens at …" (`opens_at`) | @crud | 🟡 built, time-dependent: PM-RID-005 / 007 (`pickme-requests-crud.spec.ts`) runs only before the day's first trip with "As per Route Schedule"; skipped in the 2026-12-05 run, not yet executed |
| RID-008 | N | Riders 0 / 5, name empty / > 50, phone < 6 / > 20, note > 255, missing country code → field errors (UI and Joi) | @prod (UI) / @crud (API) | ✅ done (API): PM-API-004 / RID-008 (`pickme-validation.spec.ts`). The rider API allows a name up to 100 (Joi); 50 is the operator form / TMSLive limit (PM-CRT-010 / 012) |
| RID-009 | E | Route without a schedule + `schedule` → accepted at any time (product decision) | @crud | ✅ done: PM-RID-009 (`pickme-requests-crud.spec.ts`) |
| RID-010 | E | Schedule exists but no trips today → refused (L16); trips exist but none today or ahead → accepted | @crud | ✅ done: PM-RID-010a / b (`pickme-rider-schedule.spec.ts`, temporary schedule on route 2500). No trip today (other weekdays only) → the create is refused with L16 and nothing is saved. Every row No Service (a schedule with 0 trips) → accepted as pending, like a route without trips |
| RID-011 | E | Unicode / emoji / HTML in the name and note: stored cleaned, shown escaped on the operator side (no markup rendered) | @crud | ✅ done: PM-RID-011 (`pickme-validation.spec.ts`): stored as sent (no cleaning in the rider API), shown as text live and after a reload. Emoji: PM-RID-014 `test.fail` (TMSLive shows "?") |
| RID-012 | E | Overnight window (22:00–02:00): request at 00:40 is saved for the previous service day (bugs B1 / B2) | @crud | 🟡 time window: PM-SCH-045 (`pickme-route-schedule-crud.spec.ts`) runs only 00:00–00:25 org time, skips otherwise |
| RID-013 | N | Rider cancel → `cancelled`, operator card removed | @crud | ✅ done: PM-RID-013 (`pickme-requests-crud.spec.ts`); rider cancel is implemented (pending, and accepted not yet on a run) |
| RID-014 | E | Emoji in the name / note reach the operator unchanged (addition) | @crud | 🐞 PM-RID-014 `test.fail` (`pickme-validation.spec.ts`): TMSLive pickmeRequests returns "?" |
| RID-015 | N | A name of only spaces is refused (addition) | @crud | 🐞 PM-RID-015 `test.fail` (`pickme-validation.spec.ts`): saved as a pending request named "   " |

### 2.3 Operator bell / list — PM-BELL (OP)

| ID | Type | Case | Mut | Feas |
|---|---|---|---|---|
| BELL-001 | P | A new request appears live (socket): banner with count, bell badge +1, card with riders · name · stop · phone, "Just now" | @crud | ✅ done: PM-BELL-001 (`pickme-requests-crud.spec.ts`) |
| BELL-002 | P | Badge = pending count; "Active N" = pending + waiting + on_trip; History ≤ 100 with labels | @prod | ✅ done: PM-BELL-002 (`pickme-requests-crud.spec.ts`) |
| BELL-003 | P | Reload / refocus / reconnect re-renders from the DB (same cards, no duplicates keyed by id) | @prod | ✅ done: PM-BELL-003 (`pickme-requests-crud.spec.ts`) |
| BELL-004 | P | "View Requests" opens the list; the banner hides; it comes back on the next new request | @crud | ✅ done: PM-BELL-004 (`pickme-requests-crud.spec.ts`) (skips if the map banner isn't drawn) |
| BELL-005 | N | Org with Pick Me off / non-FR org: no banner, bell section or card slots | @prod | 🟡 partly: Pick Me on (PM-BELL-005, `pickme-foundation.spec.ts`); with Pick Me off this org keeps the UI (legacy `pickup_request` on, PM-SET-005, `pickme-settings-crud.spec.ts`), so the "off" case needs an org with both flags off |
| BELL-006 | N | Load failure shows "Could not load Pick Me requests" with `Ref: <code>`; Retry works (simulate with `page.route` abort) | @prod | ✅ |
| BELL-007 | E | Socket card arrives before the DB row → one card after the reload (dedupe by id) | @crud | ✅ done: PM-BELL-007 (`pickme-socket-before-row.spec.ts`). The test's own browser hides our row from the page's pickmeRequests reads while the real `new_fr_pickme_request` frame arrives (nothing faked on the server). The frame adds the card; once the row is readable and after a reload there is exactly one card; replaying the frame adds no card, toast or badge. Recorded, not asserted: a read without the row drops the socket card until the next read (renderPickmeToday redraws every card from the rows) |
| BELL-008 | E | Many requests (≥ 10 at one stop): list rows, counts, scroll; order is newest first (UX note: popup is oldest first) | @crud | ✅ done: PM-BELL-008 (`pickme-scale.spec.ts`): ten no-phone requests → ten live cards, no duplicates; badge and Active count = the server's active count; newest first after a reload; the list scrolls to the oldest. Pushes a notification per request to the org's (automation) drivers |
| BELL-009 | E | Waiting-time formatting: m → "h m" → "d h"; amber from 5 min (Playwright `clock` for browser time) | @prod | ✅ done: PM-BELL-009 (`pickme-validation.spec.ts`, mocked list). As built: "Just now" / "Waiting N min" / "Waiting H h [M min]", the request time from 24 h; late (`pmn-late`) from **10** min, not 5 |
| BELL-010 | E | Invalid UTF-8 / special characters in a name don't break the JSON (regression of the staging fix) | @crud | ✅ done: accents / apostrophe / hyphen / dot in the name (PM-BELL-010, `pickme-requests-crud.spec.ts`); invalid UTF-8 bytes and a 4-byte character sent as raw bytes (PM-BELL-010, `pickme-name-encoding.spec.ts`, staging 2026-12-08, 2/2): the operator's list stays valid JSON (bad bytes stored as "�") and every card shows. Emoji read back as "?" on the operator side: card 8df8b334 (PM-RID-014 `test.fail`) |
| BELL-011 | E | Legacy org (`PICKME_LEGACY_ORG_KEYS`): Dismiss only, no POST, no emit | @prod | ⛔ blocked: needs access to a legacy org (`PICKME_LEGACY_ORG_KEYS`) |

### 2.4 Operator map — PM-MAP (OP)

| ID | Type | Case | Mut | Feas |
|---|---|---|---|---|
| MAP-001 | P | Orange pin per stop with the rider count; purple for accepted ("OD · stop"); pins follow the route dropdown | @prod | ✅ done: PM-MAP-001 (`pickme-map-pins.spec.ts`, route 2500): one pin per stop, its bubble count and title match the server's open requests there, orange while all wait, split orange / purple once one is assigned, at the stop's position. The route dropdown: PM-MAP-001 (`pickme-map-route-filter.spec.ts`, route 2499, staging 2026-12-08, 2/2): hiding the route with its eye toggle takes its pin off within a filter tick, showing it brings the pin back, focusing another route alone hides nothing. The org's saved map filter is never written (the test answers `update-mapfilter`) |
| MAP-002 | P | Pin click → popup (stop, route, N waiting, riders, top-3 drivers, first assignable preselected, button "ASSIGN `<NAME>`") | @prod (open only) | ✅ done: PM-MAP-002 / MAP-008 (`pickme-live-alerts.spec.ts`), opened from the stop chip: stop, route, waiting count, rider, drivers, REJECT and ASSIGN. Clicking the Google Maps pin itself is still not automated |
| MAP-003 | P | Pager "Request k of K" ‹ › steps oldest first | @prod | ✅ done: PM-MAP-003 (`pickme-map-pins.spec.ts`): the pin opens the stop card (our requests oldest first, rider counts); a request card shows "Request k of K at this stop", › / ‹ step through them in order, ‹ disabled on the first |
| MAP-004 | P | View all drivers panel: ‹ back keeps the selection, ✕ / Exit Selection / Esc close | @prod | ✅ done: PM-MAP-004 (`pickme-map-selection.spec.ts`): "View all drivers (N)" turns the request card into "All drivers (N)" with N rows; a pick marks only that row (CANCEL / ASSIGN) and is kept through ‹ back; CANCEL returns to the request; ✕ and Esc close the card; nothing assigned. As built there is no "Exit Selection" control. Updated for TMSLive 27fe4c630e (staging 2026-12-08): the "All drivers" panel is gone; "View all drivers (N)" (above three drivers) opens the rest under the first three in the same card and turns into "Show fewer", which keeps the pick |
| MAP-005 | P | Selecting a driver ring-highlights the shuttle and draws the dashed preview | @prod | ✅ done: PM-MAP-005 (`pickme-map-selection.spec.ts`, driver API): choosing the driver who holds a shuttle draws the selection ring on that shuttle (a `google.maps.Marker`, read by the recorder; it follows the live shuttle, within 100 m) with a preview label naming it; choosing a driver without a shuttle takes both away. No preview line without a trip (as built). It first showed "not checked" because the marker recorder broke the dashboard's shuttle markers (fixed: SlidingMarker calls the Marker constructor on its own instance) |
| MAP-006 | P | Accepted pin popup: "accepted by `<driver>`", waiting for trip start / heading to pickup, View shuttle | @prod | ✅ PM-MAP-006 (`pickme-map-pins.spec.ts`): the assigned request's card from the pin shows its progress pill (not "Waiting for a driver") and the driver, no Assign. "View shuttle" in PM-MAP-006 (`pickme-map-view-shuttle.spec.ts`, driver API): driver 1 holds a shuttle and accepts; the card names the driver and the shuttle, View shuttle closes it, centres the map on the shuttle and opens the shuttle's card ("Not on a trip", the Pick Me request with "Pickup at <stop>"); once the shuttle is given back the card shows neither the shuttle nor the button |
| MAP-007 | P | Shuttle card Pick Me block is clickable (mouse and Enter) and opens the request popup | @prod | ✅ done: the mouse click opens the request (`pickme-trip-ignition.spec.ts`); Enter and Space on the shuttle card's Pick Me line (role button, tabindex 0) open it too (PM-MAP-007, `pickme-map-selection.spec.ts`, driver API) |
| MAP-008 | P | Stop info-window shows "PICK ME WAITING AT THIS STOP" with Assign | @prod | ✅ done: PM-MAP-002 / MAP-008 (`pickme-live-alerts.spec.ts`), the stop's map card with Assign (opened from the stop chip, not the pin) |
| MAP-009 | N | Org or stop without Pick Me: no extra controls; stop info-window HTML unchanged | @prod | ✅ |
| MAP-010 | N | Google Maps blocked (`page.route`) → module silent, bell still works, no page errors | @prod | ✅ |
| MAP-011 | N | Clicking an off-duty driver's shuttle while selecting → refused with the reason | @prod | ✅ done: PM-MAP-011 (`pickme-map-offduty.spec.ts`, staging 2026-12-08, 2/2). As built, only a driver out on a trip of ANOTHER route is refused (tms-driver `pickMeEligibleDrivers`; off duty, signed out and shuttle-less are assignable by design, with a note). That driver's shuttle click warns with the reason and ASSIGN is refused ("Cannot assign", same reason; request stays pending). An off-duty driver's shuttle click warns "This driver is off duty." and picks them. Since TMSLive 27fe4c630e (staging 2026-12-08) the shuttle click no longer picks a driver: it only worked inside the "All drivers" panel, which is no longer reachable (asked the developer whether that is intended). The test now checks the same refusal and warning from the card's rows: an "Unavailable" pill with the reason (since 2026-12-11 an off-duty driver is assignable and its pill shows the shuttle state), "Cannot assign" in the page's red toaster, and "Assign an off-duty driver?" in the page's own dialog |
| MAP-012 | E | Same stop on two routes → two pins; label and route identifiable (known UX gap #5) | @prod | ✅ PM-MAP-012 (`pickme-map-shared-stop.spec.ts`, staging, writes). As built, a shared stop is ONE pin (one physical place) whose title and chip say "2 routes"; its stop card lists the requests under one heading per route; a request card pages only through its own route's requests and links back with "All N requests at this stop"; once one route's requests close the pin is a plain one-route pin again. No two routes share a stop in the test org, so each run adds route 2499's stop 18607 to route 2500 on Edit Route (stop library > On-Demand) and saves route 2500 back afterwards |
| MAP-013 | E | > 9 waiting → pin shows "9+" while the popup says 10 (known UX #4) | @crud | ✅ done: PM-MAP-013 (`pickme-map-pins.spec.ts`): with ten or more open at one stop the bubble says "9+", while the title, the stop card ("N requests need a driver", N rows) and the pager ("Request 1 of N") give the real number |
| MAP-014 | E | Rider joined mid-trip: the line must reach the Pick Me stop (known BUG 17-Nov #1) | @crud | ✅ done: PM-MAP-014 × 2 (`pickme-midtrip-line.spec.ts`): a rider joins a running trip by operator assign and by driver accept; the run's road is rebuilt (route_version up, `ready`), passes the stop (3 m), the stop's `run_position` lands on it (3 m), and the dashboard's dashed detour for the selected shuttle (a 221-point road line, read from the map's polylines) reaches it. The 17-Nov bug is fixed on staging (2026-12-07) |
| MAP-015 | E | 1280×720 viewport: popup fits, the `<` toggle doesn't cover the badge (UX #17) | @prod | ✅ done: the request list fits 1280×720 and the badge is not covered (PM-MAP-015, `pickme-requests-crud.spec.ts`); the map card opened from the stop pin fits 1280×720 as the stop list, one request and "View all drivers", its ✕ / REJECT / ASSIGN / rows are not covered, and the ‹ toggle covers neither the banner nor the bell badge, panel open or collapsed (PM-MAP-015, `pickme-map-popup-fit.spec.ts`). Findings: the banner covers Watch Tutorial and the route dropdown at 1280 while it shows (924d4a8f); the card's driver names are cut off with no ellipsis (4e3e7ba7). 🐞 dc1ed545: the shuttle ⋯ menu doesn't fit 1366×768 with a driver (PM-CRT-003 / MAP-015 `test.fail`, `pickme-shuttle-create.spec.ts`) |

### 2.5 Assign / reject — PM-ASG (OP)

| ID | Type | Case | Mut | Feas |
|---|---|---|---|---|
| ASG-001 | P | Assign a pending request to the preselected driver → toast, card "Accepted · driver · Waiting for trip start", badge −1, shuttle selected | @crud | ✅ done: PM-ASG-001 (`pickme-requests-crud.spec.ts`), through the "not ready" confirm (the org's drivers have no shuttle); a ready driver without the confirm needs a driver on a shuttle and on duty |
| ASG-002 | P | Assign from the panel to a non-default driver; from a stop info-window; from a shuttle card | @crud | ✅ done: from the request-list panel (PM-ASG-001, `pickme-assign.spec.ts`), from the map's assign card after Create & Dispatch (PM-CRT-003 / ASG-002, `pickme-create.spec.ts`) and from a shuttle card: Create & Assign chooses that shuttle's driver, ASSIGN gives it to them (PM-CRT-003 / ASG-002, `pickme-shuttle-create.spec.ts`, at 1920×1080). 🐞 dc1ed545: with a driver on the shuttle, the ⋯ menu's "Create Pick Me request" is below a 1280×720 / 1366×768 screen (`test.fail`) |
| ASG-003 | P | Reject (Dismiss) → History "Declined"; drivers stop seeing it; the pin disappears | @crud | ✅ done: PM-ASG-003 (`pickme-requests-crud.spec.ts`) |
| ASG-004 | N | Driver accepted a moment earlier → Assign refused "Already accepted by X"; the open panel closes | @crud | ✅ done: PM-ASG-004 (`pickme-assign.spec.ts`): a driver accepts (driver API, the automation drivers) while the Assign panel is open → the operator cannot assign; the card shows that driver |
| ASG-005 | N | Reject after a driver accepted → refused, card shows Accepted, no emit | @crud | ✅ done: PM-ASG-005 (`pickme-races.spec.ts`): Reject confirmed after a driver accepted → "Cannot reject" with the reason, the card shows the driver, the rider stays accepted |
| ASG-006 | N | Driver list unavailable → "Could not load drivers. Try again"; Assign disabled | @prod (route mock) | ✅ |
| ASG-007 | N | Non-assignable driver (`assignable 0`) shows `assign_error`; a warning needs `confirm()` (accept or cancel paths) | @crud | ✅ done: PM-ASG-007 (`pickme-requests-crud.spec.ts`, `pickme-assign.spec.ts`); the listed driver has no shuttle. Since TMSLive 27fe4c630e (staging 2026-12-08) the warning is the page's own dialog ("Assign without a shuttle?", Choose another / Assign anyway), not confirm(), and picking shows no toast; Choose another sends nothing, Assign anyway assigns |
| ASG-008 | E | Two operators assign different drivers at the same time → one wins, the other gets a clear message | @crud | ✅ done: PM-ASG-008 (`pickme-requests-crud.spec.ts`), a stale second tab can't assign again |
| ASG-009 | E | Assign while the driver is mid-trip → linked to the open run immediately (joins the trip) | @crud | ✅ done: PM-ASG-009 (`pickme-midtrip.spec.ts`, route 2500): the request joins the running run (card "Heading to pickup" at once, stop inserted in route order), then picked up and Trip completed |
| ASG-010 | E | Driver already passed the stop → not assignable (`passed_stop`) | @crud | ✅ PM-ASG-010 (`pickme-midtrip.spec.ts`). Was 🐞 card d7c35b87 (the assign answered "Driver assigned" with the stop not added); passed unexpectedly in CI 2026-12-11, so `test.fail` is removed. A driver who drove past the stop is still not flagged in the list (`passed_stop` only counts stops the run left): recorded, not asserted |
| ASG-011 | E | Seats: riders > free seats → row greyed, or warning (as built) | @crud | ✅ done: PM-ASG-011 (`pickme-scale.spec.ts`): 15 riders, the driver's row shows "10 seats" (the shuttle's total seats), no warning, Assign stays enabled (as built: tms-driver has no capacity check); the assign is never sent |
| ASG-012 | E | Legacy org: no Assign button | @prod | ⛔ blocked: needs access to a legacy org |

### 2.6 Operator create — PM-CRT (OP)

| ID | Type | Case | Mut | Feas |
|---|---|---|---|---|
| CRT-001 | P | Open the form from each of the five entry points; route list = FR routes; stops = on-demand only | @prod | ✅ |
| CRT-002 | P | Create → request appears pending, "Created by you"; rider gets the SMS (safe number) | @crud | ✅ done: PM-CRT-002 (`pickme-create.spec.ts`), with the team test phone (+91), so the text only goes to the team |
| CRT-003 | P | Create & Dispatch → assign card opens; Create & Assign from a shuttle → that driver | @crud | ✅ done: Create & Dispatch → the map's assign card → that driver (PM-CRT-003 / ASG-002, `pickme-create.spec.ts`); Create & Assign from a shuttle card: the form opens for that shuttle and route ("For <shuttle> · <route>", Clear keeps the route), the assign card opens with that shuttle's driver chosen, ASSIGN → that driver (`pickme-shuttle-create.spec.ts`; the page's create is intercepted and replaced by a no-phone rider-API request, so no SMS) |
| CRT-004 | P | Map click while the form is open picks the stop | @prod | ✅ |
| CRT-005 | N | Each field rule: no stop; riders 0 / 5; empty name; name with digits / symbols (cleaned); phone < 6 / > 15 digits; no country code; note 256 chars → the exact messages | @prod (client) / @crud (server) | ✅ |
| CRT-006 | N | Route closed (Pick Me off / before the first trip / after the last) → rider API message shown, submit blocked | @crud | 🟢 built, not run inside its window yet: a closed route shows the API's message under the stop field (PM-SCH-022 / 041); the full case (submit blocked, a direct `pickmeCreateRequest` refused with `RIDER_API`, nothing created) is PM-CRT-006 (`pickme-create-closed.spec.ts`, open PR). It runs only while route 2499 is closed (after its last trip, ~22:00 IST weekdays, and Sunday) and skips otherwise |
| CRT-007 | N | Environment without the secret → "Creating Pick Me requests is not set up for this environment" | @crud | ⛔ blocked: needs an environment without `PICKME_OPERATOR_SECRET` (staging has it) |
| CRT-008 | N | Session expired → "Your session has expired. Please sign in again." | @crud | 🐞 PM-CRT-008 `test.fail` (`pickme-validation.spec.ts`): signed out, the call is redirected to /login and the form says "Could not reach the server. Please retry." |
| CRT-009 | E | Same phone + stop + day again → open request reused; different phone → new request | @crud | ✅ done, as built: PM-CRT-011 / CRT-009 (`pickme-create.spec.ts`): the same phone again while its request is open makes a second, separate request. Operators are not limited; reuse applies only to the rider app |
| CRT-010 | E | Name exactly 50 / 51 characters (truncated); note exactly 255; Unicode letters accepted; HTML stripped | @crud | ✅ done (form): PM-CRT-010 (`pickme-validation.spec.ts`): name 50, note 255, phone digits only; server cleaning in PM-CRT-012 |
| CRT-011 | E | Double-click submit → one request | @crud | ✅ |
| CRT-012 | N | Server rules of pickmeCreateRequest, one field at a time: riders 1 to the org's "Maximum riders per request" (default 4, since 2026-12-08: above it, "A request can have up to N riders. Make another request for the rest."), a name with letters (symbols / digits / tags removed), an on-demand stop of the route, note ≤ 255 (addition) | @crud (never creates: empty country code) | ✅ done: PM-CRT-012 (`pickme-validation.spec.ts`) |

### 2.7 Driver app — PM-DRV (DRV, Kotlin/Appium)

| ID | Type | Case | Mut | Feas |
|---|---|---|---|---|
| DRV-001 | P | On-duty driver sees the pending request (route, stop, riders) | @crud | ✅ done on a device: [PM-DRV-001] in the driver app repo `tms-driverapp-e2e-tests` (`PickMeRequestsTest.kt`, PR #3, 7/7 on an Android 14 emulator on staging, 2026-12-07): banner, request box and the rider in the review sheet. Weekly CI is that repo's PR #4 (open). |
| DRV-002 | P | Accept → operator card Accepted live; rider status accepted | @crud | ✅ done: device accept [PM-DRV-005] in the driver app repo `tms-driverapp-e2e-tests`; operator card Accepted live with the driver API accept, PM-ASG-004 / E2E-002 (`pickme-assign.spec.ts`); rider reads accepted, PM_TRIP_API_001 (rider repo). |
| DRV-003 | P | Start Trip claims waiting requests; the OD stop sits at the right position in the stop list | @crud | ✅ done at the API layer: PM-DRV-003 (`pickme-driver-run.spec.ts`, staging 2026-12-08, 3/3): the accepted on-demand stop is added (`is_added`) with the request on it, its `seq` right after the served stop before it and right before the one after it, planned (`arrive_at`) in between; served stops are numbered 0..n-1 in route order and `/resume-trip` has the same order; an on-demand stop with no accepted request keeps `seq` -1 and "arrived" there is refused ("not on your running trip"); two accepted stops each take their own place. Start Trip claiming the accepted request is PM-E2E-004. The app's drawing of the list is not automated |
| DRV-004 | P | Arrive / depart the Pick Me stop → rider picked up; end trip | @crud | ✅ done at the API layer: arrive at the stop, rider marked picked up, trip ends (PM_TRIP_API_001 in the rider repo; PM-E2E-004 / TRIP-001 here). The app screens for it are not automated (the driver app repo `tms-driverapp-e2e-tests` covers requests, not the trip). |
| DRV-005 | N | Accept a request the operator rejected / that expired → "This request has expired" or refused | @crud | 🟡 partly: after the operator rejects, the driver's accept is refused and the rider still reads rejected (PM-E2E-006, `pickme-booked-guards.spec.ts`). Not covered: accepting a request that has EXPIRED (needs the expiry sweep first; feasible after `pickme-expiry.spec.ts` passes). |
| DRV-006 | N | `pickme_assignment = operator` → no broadcast, accept refused | @crud | ➖ no longer applies: Driver Assignment was removed by design (TMSLive f758d385, 2026-12-07): drivers accept in the Driver App, operators can still assign. The `test.fail` was dropped; a driver accepting stays covered by PM-SET-009 (`pickme-driver-accept.spec.ts`) |
| DRV-007 | E | Looping route: OD stop placement (known bug: 21 % misplaced) | @crud | ⛔ blocked: needs a looping route on AUTOFR (test data from the user). The driver API can now check the placement, so a device is no longer needed. |
| DRV-008 | E | End trip with an unvisited Pick Me stop → request released and flagged | @crud | ✅ done, as built: the trip can't end while a Pick Me rider at an unvisited stop is unmarked; end-trip is refused and names the request and its stop (`pending_pick_me`), PM_TRIP_API_004 (rider repo). After marking no-show it ends (PM_TRIP_API_005). The plan's "released and flagged" is not how tms-driver works. |
| DRV-009 | E | App sends no timezone → America/Chicago default (known) | @crud | 🟢 built, not run inside its window yet: PM-DRV-009 (`pickme-driver-run.spec.ts`): with no timezone sent, a run started with no service date must get the org's date (`operation.service_date` from `/resume-trip`) and the driver must be offered the org-day request. The org's date and Chicago's differ only 00:00 – ~11:30 IST, so it skips otherwise (seen 2026-12-08 15:00 IST: both 2026-12-08); dispatch it by hand in that window. No device needed |

*Device coverage lives in the driver app repo `tms-driverapp-e2e-tests` (`src/test/kotlin/tms/driver/pickme/`, `./gradlew pickMeTest`; its PM-DRV-001 – 007 numbering is its own: requests, reject, accept, move to queue, rider cancel). Trip steps are covered at the driver API layer (rider repo `tests/pick-me/pick-me-trip-api.spec.ts`, and `pickme-operator-trip.spec.ts` here). Re-checked 2026-12-08.*

### 2.8 Trip / run — PM-TRIP (OP, driven via the driver API)

| ID | Type | Case | Mut | Feas |
|---|---|---|---|---|
| TRIP-001 | P | After the driver starts the trip: shuttle card "Heading to pickup", "Stop k of N", dashed → solid road when ready | @crud | ✅ done: PM-E2E-004 / TRIP-001 (`pickme-operator-trip.spec.ts`): card "Heading to pickup" after the driver API starts the trip. "Stop k of N" and the road style (map visuals) are not checked |
| TRIP-002 | P | Picked up → card "Picked up"; popup says the same (known BUG F1: popup still "heading to pickup") | @crud | ✅ done: PM-E2E-004 / TRIP-002 (`pickme-operator-trip.spec.ts`): card "Picked up · time". The popup's text (known F1) is a map visual and is not checked |
| TRIP-003 | N | Stale unclosed run (> 24 h) not shown as "On trip" (regression of the 16 Nov fix) | @prod | 🟡 no data: needs a run left open > 24 h (none on staging; making one needs a driver trip) |
| TRIP-004 | E | Skipped stop shows "SKIPPED · time" / "WILL SKIP"; the base route is not redrawn | @prod | ✅ done: `pickme-trip-skip.spec.ts` (staging, temporary schedule on route 2500; the skip is set through Trip Times, `fr-schedule/trip/stop`). Checks the shuttle card's "SKIPPED THIS TRIP (1)" with the planned time, and the map label SKIPPED · time → WILL SKIP → SKIPPED · time. The base route redraw is not checked (Google Maps line, no hook) |
| TRIP-005 | E | 30 s `runFor` cache: popup updates within 30 s of Start Trip (known F2) | @crud | ✅ done: `pickme-trip-refresh.spec.ts`. With the request's map card open, the Pick Me line and the card show the started trip within 30 s (2.1 s on staging) |
| TRIP-006 | E | Shuttle with ignition off but an open run → "On trip" card, no "not running" dialog | @prod | ✅ done: PM-TRIP-006 (`pickme-trip-ignition.spec.ts`). The automation shuttle reports IGNITION OFF while its driver is on a real trip (driver API). From View shuttle and from the shuttle's name in the left list, the Pick Me card says "On trip" and no "This shuttle is not running." box shows |

### 2.9 Lifecycle / expiry — PM-LIFE (OP + API)

| ID | Type | Case | Mut | Feas |
|---|---|---|---|---|
| LIFE-001 | P | Rejected / cancelled → History immediately | @crud | ✅ done: PM-ASG-003 (Declined) and PM-RID-013 (Cancelled), `pickme-requests-crud.spec.ts` |
| LIFE-002 | P | Accepted for a later trip → Active "Waiting for trip start" | @crud | ✅ done: PM-ASG-001 / LIFE-002 (`pickme-requests-crud.spec.ts`), Active "Accepted" with the driver |
| LIFE-003 | P | Trip ended with the rider on it → History "Trip completed" | @crud | ✅ done: PM-E2E-004 / LIFE-003 (`pickme-operator-trip.spec.ts`): History "Trip completed" with the driver |
| LIFE-004 | N | Pending, never answered past grace → closed, not left "Pending" | @crud | 🟢 built: the driver server's sweep now closes it (History "Expired", not "No response"); covered with LIFE-006, `pickme-expiry.spec.ts` (evening workflow). Not validated live yet: the 2026-12-07 evening run failed twice locally before the test (staging settings page >45 s from this machine, environment); first scheduled CI run 2026-12-08 21:40 IST |
| LIFE-005 | N | Accepted, no run, day over → closed as not served | @crud | 🟢 built: `pickme-expiry.spec.ts` PM-LIFE-005 (evening workflow, Tue/Thu): History "Expired · The shuttle that accepted this request did not run.". Not validated live yet: the 2026-12-07 evening run failed twice locally before the test (staging settings page >45 s from this machine, environment); first scheduled CI run 2026-12-08 21:40 IST |
| LIFE-006 | E | Expiry sweep: S2 / S3 / S5 / A2 scenarios → `expired` with a reason; the rider gets `pickmeStatus` | @crud | 🟢 S4 built: `pickme-expiry.spec.ts` PM-LIFE-006 (evening workflow, Mon/Wed/Fri), `no_trip_left`. S3 (live run) / S5 (cancelled last trip, now refused by the trip guard) / A2 (no schedule, midnight) not built. Not validated live yet: the 2026-12-07 evening run failed twice locally before the test (staging settings page >45 s from this machine, environment); first scheduled CI run 2026-12-08 21:40 IST |
| LIFE-007 | E | Overnight trip: Monday request at 23:10 still Active at 00:30 (B3) | @crud | 🟡 time window (23:10 → 00:30 org time); not built |
| LIFE-008 | E | Accept vs expiry in the same second → exactly one outcome | @crud | ⛔ blocked: the driver API can accept, but hitting the sweep's 60 s tick in the same second is not deterministic (needs a dev hook: requested in card f42c1491, a staging-only trigger for one sweep) |

### 2.10 Guards — PM-GRD (OP)

| ID | Type | Case | Mut | Feas |
|---|---|---|---|---|
| GRD-001 | N | Change the shuttle of a driver holding a waiting / on-trip rider → refused, modal lists the stops (need driver / waiting trip / on trip) | @crud | ✅ done: PM-GRD-001 × 3 (`pickme-guards.spec.ts`): Unassign Driver, Change Driver and on a running trip are refused with the reason; the driver keeps the shuttle |
| GRD-002 | N | Delete or block that driver (web and admin) → refused with the message | @crud | ⛔ blocked: deleting / blocking a driver (not allowed) |
| GRD-003 | N | Remove an on-demand stop with an Active request from the route → refused, modal | @crud | ✅ done: PM-GRD-003 × 2 (`pickme-guards-route.spec.ts`, route 2500, no schedule): Edit Route remove (pending, modal) and Stops page move (accepted); each test captures the unchanged save first and re-posts it if a change ever goes through |
| GRD-004 | N | Skip or cancel a schedule trip with a booked Pick Me → refused | @crud | 🐞 card bd48d23c (High), `pickme-booked-guards.spec.ts` (temporary schedule on route 2500, run 2026-12-07): with a PENDING rider the cancel goes through (stored `trip_id` null; PM-GRD-004 `test.fail`); with an ACCEPTED rider it is refused with the reason and `pickme_block` (PM-GRD-004 passes: the driver's accept stores `trip_id`) |
| GRD-005 | P | The same edits with no held rider (only pending ones) → allowed | @crud | ✅ done: PM-GRD-005 / GRD-006 (`pickme-guards.spec.ts`): with only pending requests left, Unassign Driver goes through |
| GRD-006 | E | Pending-only requests never block a driver change | @crud | ✅ done: PM-GRD-005 / GRD-006 (`pickme-guards.spec.ts`) |
| GRD-007 | E | Re-save a schedule with a booked Pick Me → trip kept (`tripsWithBookedPickup`) | @crud | 🐞 `pickme-booked-guards.spec.ts` (run 2026-12-07): a re-save that no longer produces the booked trip DELETES it when the rider is pending (PM-GRD-007 `test.fail`, same root cause as bd48d23c) and keeps it when the rider is accepted (passes); control: with nobody booked the trip is removed (passes) |

### 2.11 API / contracts — PM-API (API)

| ID | Type | Case | Mut | Feas |
|---|---|---|---|---|
| API-001 | P | `GET web/dashboard/pickmeRequests` shape: today / history, state, label, `next_change_at`; org comes from the session (a query-string `org_key` is ignored) | @prod | ✅ |
| API-002 | N | No session → `SESSION_REQUIRED`; another org's data never returned | @prod | ✅ |
| API-003 | P | `pickmeShuttle?vin=` returns only the session org's runs; unknown vin → empty | @prod | ✅ |
| API-004 | P / N | `pickmeCreateRequest` validation matrix (mirrors CRT-005) | @crud | ✅ done: PM-API-004 / RID-008 (`pickme-validation.spec.ts`) for the rider API; the operator endpoint's own rules: PM-CRT-012 |
| API-005 | P | `pickmeCreateOptions` = FR routes + `rs_type 2` stops only | @prod | ✅ |
| API-006 | N | CSRF missing on create / settings → refused | @crud | 🐞 PM-API-006 `test.fail` (`pickme-validation.spec.ts`): pickmeCreateRequest accepts a POST with no or a wrong csrf_token on staging |
| API-010 | N | Rider API: a forged x-pickme-operator header → 401 (never a rider's request); no / invalid rider token → refused (addition) | @crud | ✅ done: PM-API-010 (`pickme-validation.spec.ts`) |
| API-011 | N | updateGlobalSettings without the page's CSRF token → refused (addition) | @crud (current value only) | 🐞 PM-API-011 `test.fail` (`pickme-settings-rules.spec.ts`): saved on staging |
| API-007 | E | Parallel AJAX on dashboard load < 30 s (session-lock fix regression) | @prod | ✅ done: PM-API-007 (`pickme-scale.spec.ts`): `pickmeRequests` and `pickmeCreateOptions` overlap and both answer < 30 s after DOMContentLoaded (about 2–3 s each on staging), read-only |

### 2.12 RBAC — PM-RBAC (OP)

| ID | Type | Case | Mut | Feas |
|---|---|---|---|---|
| RBAC-001 | P | Manager: bell, map, create, assign | @prod | ✅ |
| RBAC-002 | P / N | Operator: dashboard Pick Me works; no Settings | @prod | ✅ done: PM-RBAC-002 (`pickme-foundation.spec.ts`) |
| RBAC-003 | N | Signed out → all `pickme*` endpoints refuse; `/setting` → login | @prod | ✅ |
| RBAC-004 | N | Operator: a hand-made settings save (availability, assignment, Pick Me off) is refused (addition) | @crud (refused, nothing changes) | ✅ done: PM-RBAC-004 (`pickme-settings-rules.spec.ts`) |

### 2.13 Cross-app E2E — PM-E2E

| ID | Flow | Feas |
|---|---|---|
| E2E-001 | Rider creates (API or RW) → operator sees it live → operator assigns → rider status accepted | ✅ done: PM-ASG-001 / E2E-001 (`pickme-requests-crud.spec.ts`): rider API create → live card → operator assign → rider reads accepted |
| E2E-002 | Rider creates → driver accepts (driver API) → operator card Accepted live → operator Assign refused | ✅ done: PM-ASG-004 (`pickme-assign.spec.ts`): rider API create → driver accepts (driver API) → the operator card shows the driver → Assign refused |
| E2E-003 | Operator creates → SMS link → rider status page shows it | ✅ done (needs a person to pass the link in): PM-E2E-003 (`pickme-sms-link.spec.ts`). Step 1: the operator creates a request for an approved phone (one real text). Step 2 (with the link from that text): it opens THIS request on a fresh phone-sized browser, the rider cancels it there, and the operator's History shows "Cancelled · The rider cancelled". Validated 2026-12-07 with the second phone. The rider's cancel reason doesn't reach the operator (improvement, not filed yet) |
| E2E-004 | Full trip: assign → start trip → picked up → end → History "Trip completed" | ✅ done: PM-E2E-004 / LIFE-003 / TRIP-001 / TRIP-002 (`pickme-operator-trip.spec.ts`): assign → start trip → picked up → end → History "Trip completed" |
| E2E-005 | Settings effect: `enabled = 0` → rider refused; restore | ✅ done: PM-SET-005 / E2E-005 (`pickme-settings-crud.spec.ts`) |
| E2E-006 | Reject → driver list drops it; driver accept refused | ✅ done: reject → rider reads rejected, drivers are no longer offered it (PM-ASG-003, `pickme-assign.spec.ts`); after the operator's reject both drivers' accepts are refused (400 "This request is no longer available.") and the rider still reads rejected (PM-E2E-006, `pickme-booked-guards.spec.ts`) |

### 2.14 Route Schedule — PM-SCH (OP + API)

Added 2026-12-04 at the user's request ("include the testing of route schedule"). Sources: `views/profile/settings_routeschedule.php`, `js-v1/route-schedule.js`, the route-schedule handlers in `js-v1/settingmap.js` (`validateScheduleRule`, `isNewSlotValid`), `Ajax::updateRouteSchedule` / `routeScheduleStatus` / `sortSchedules`, `controllers/Fr_Schedule.php`, `models/Fr_Daywise_Model.php`, `Dashboard::pickmeAvailability`, RIDER-PICKME-SETTINGS.md.

How it works:
- Settings > Route Schedule lists one card per live schedule (`route_schedules`, status 1 / 2, not deleted, route not a draft); `metaData.schedules` on the page holds the same list. With none, it shows "No Route Schedule Added" and **+ Create Schedule**.
- The card is two-step: route first (`.has-route`), then rows of Days (Everyday / weekdays, or a Specific Date / Date Range) × From / To / "Shuttles Depart Every" (1–180 min, or No Frequency / No Service / Run 24/7). Save stays disabled until every field is answered and valid.
- Save = `fr-schedule/validate` pre-flight, then `web/Ajax/updateRouteSchedule`. A new schedule is created as `model = 1` and its trips are generated into `fr_trips` (`Fr_Daywise_Model::generateForSchedule`). Delete = `routeScheduleStatus` action 3 after the `#delete__routeModal` confirmation. Drag = `sortSchedules`. Trip Times edits = `fr-schedule/*`.
- The rider API decides availability from `fr_trips` in the org timezone:
  - a route with no trips is never refused;
  - after the day's last trip: "No more trips on this route today" (L16), with both settings;
  - with "As per Route Schedule" only, before the first trip: "Pick Me opens at h:mm A".
- The operator reads the answer through `web/dashboard/pickmeAvailability` (open / message / reason) and shows it under the stop field of Create Pick Me Request.

Mode key: **R** = read-only (`@prod`) · **V** = client validation only, never saved (save / delete endpoints aborted in the browser; staging, not `@prod`) · **M** = mutating (staging only, needs approval).

| ID | Type | Case | Mode | Feas |
|---|---|---|---|---|
| SCH-001 | P | List: one card per live schedule (count = `metaData.schedules`), or the empty state with **+ Create Schedule** | R | ✅ |
| SCH-002 | P | A card shows its route, day groups, windows and frequency the way they were saved | R | ✅ done (persistent schedule) |
| SCH-003 | P | Operation Settings: the "N routes have no schedule" tag and warning name exactly the Pick Me routes without a schedule; the warning shows only with "As per Route Schedule" (covered in PM-SET-001) | R | ✅ |
| SCH-004 | P | Routes page "Set Route Schedule" opens Add Schedule preselected on that route (`data-context-action`) | R | ✅ done (as built): PM-SCH-004 (`pickme-route-schedule.spec.ts`); the link carries no route and nothing preselects it (finding) |
| SCH-005 | N | Operator: no Settings, so no Route Schedule (`/setting` → dashboard; covered by PM-RBAC-002) | R | ✅ |
| SCH-010 | P | Card step 1 shows only the route picker; picking a route shows Days / From / To; Save disabled; Discard resets and closes | V | ✅ |
| SCH-011 | N / E | From not a clock time ("13:75 PM", "abc", "noon") → "Use a time like 09:00 AM"; Save disabled. Loose input the timepicker can read is rewritten first: "9 o'clock" and "<b>9</b>" → 09:00 AM, "9:5" → 09:05 AM, **"25:00" → 01:00 AM** (silent wrap: confirm intent) | V | ✅ |
| SCH-012 | N | To = From → "End time can't match start time"; To not a clock time → "Use a time like 09:00 AM" | V | ✅ |
| SCH-013 | N / E | Frequency 0 or 181 → Save disabled; 1, 15, 180 → enabled; input `maxlength = 3` | V | ✅ |
| SCH-014 | N | No day picked → Save disabled; "Pick at least one day" on a row with times but no day | V | ✅ done: PM-SCH-014 (`pickme-route-schedule.spec.ts`) |
| SCH-015 | N | Specific Date / Date Range: past date → "Date cannot be in the past"; impossible date → "Not a real date"; range without end → "Select an end date" | V | ✅ done: PM-SCH-015 (`pickme-route-schedule.spec.ts`) |
| SCH-016 | N | Two windows on the same days that share a departure (e.g. 09:00–11:00 / 15 and 10:00–12:00 / 30) → "10:00 AM clashes with another departure."; moving one by a minute clears it | V | ✅ done: PM-SCH-016 (`pickme-route-schedule.spec.ts`) |
| SCH-017 | N | "No Service" next to a real time on the same row → "Remove the other time first"; No Service twice for the same days → "No Service already set for these days" | V | ✅ done: PM-SCH-017 (`pickme-route-schedule.spec.ts`) |
| SCH-018 | E | Overnight window (e.g. 10:00 PM → 02:00 AM) is accepted as running past midnight, not refused as "end before start" | V | ✅ done (as built, confirm intent): PM-SCH-018 (`pickme-route-schedule.spec.ts`) |
| SCH-019 | N | **+ Add Schedule** when every route already has one → "Please create a new route first" | V | ✅ done (in the @crud spec, while a temporary schedule makes every route scheduled) |
| SCH-020 | P | Pick Me route without a schedule → `pickmeAvailability` open, no message, with either setting | R | ✅ |
| SCH-021 | P / N | Scheduled route → open, or closed with "No more trips on this route today" (after the last trip) / "Pick Me opens at h:mm A" (before the first, "As per Route Schedule" only, time still ahead in org tz); checked against the org-timezone time at run time | R | ✅ done (expected answer worked out from the live schedule) |
| SCH-022 | P | Create Pick Me Request: the stop list is the route's on-demand stops; a closed route shows the same message under the stop field before any submit; open shows nothing (never submitted) | R | ✅ |
| SCH-030 | P | Save a new QA-PM schedule → card appears, Trip Times grid opens, `fr_trips` generated; delete it → empty state again | M | ✅ done |
| SCH-031 | P | Edit a saved schedule (add a window) → card updates; Clear All on an edit restores the saved values | M | ✅ done |
| SCH-032 | N | Delete confirmation: Cancel keeps the schedule; Yes removes it | M (Cancel path R) | ✅ done |
| SCH-033 | N | Server backstop: a clash the client misses is refused by `fr-schedule/validate` / `frValidateNewOverlaps` with the box highlighted | V+ (validate confirmed a pure check in the source; only it is let through, the save stays blocked) | ✅ done |
| SCH-040 | P | "As per Route Schedule", now before the first trip of a schedule placed at now + 15 min → closed, "Pick Me opens at <time>"; after it starts → open | M | ✅ done |
| SCH-041 | P | Either setting, last trip at now − 20 min → closed, "No more trips on this route today" (L16) | M | ✅ done |
| SCH-042 | E | Between two trips of the same day → open (no gap rule) | M | ✅ done |
| SCH-043 | E | Schedule exists but no trip today (days exclude today) → closed (next trip is another day); trips exist but none today or ahead → open | M | ✅ done |
| SCH-044 | E | Specific-date schedule for tomorrow only → closed today, opens tomorrow | M | ✅ done |
| SCH-045 | E | Overnight trip (departure 24:30) and a request at 00:10 → counted on the previous service day (B1 / B2 in section 5) | M | 🟡 time window: PM-SCH-045 (`pickme-route-schedule-crud.spec.ts`) runs only 00:00–00:25 org time and skips otherwise; not yet run inside the window |
| SCH-046 | E | Org timezone (Asia/Kolkata, UTC+5:30, no DST) vs browser timezone (tests run as America/New_York): the server decides in org time; the browser shows "opens at" in org time, not local | M (with SCH-040) | ✅ done |
| SCH-047 | N | Guard: skipping / cancelling a trip that holds a booked Pick Me rider is refused; re-saving keeps that trip (`tripsWithBookedPickup`, PM-GRD-004/007) | M | 🐞 `pickme-booked-guards.spec.ts` (run 2026-12-07): skipping the Pick Me stop on the booked trip is taken with a pending rider (PM-SCH-047 `test.fail`, bd48d23c) and refused with an accepted one (passes); cancel: PM-GRD-004; per trip and after the rider cancels: PM-GRD-005 (passes); re-save: PM-GRD-007 |
| SCH-048 | E | Pick Me disabled (`pickme_enabled = 0`) → closed "not available right now" regardless of schedule | M (setting) | ✅ done: PM-SCH-048 (`pickme-settings-crud.spec.ts`) |

Browser-only labels (the create form's "Checking Pick Me hours…", waiting times) use Playwright `page.clock`; server availability uses the real org-timezone clock, so mutating cases place a temporary schedule relative to "now" and delete it afterwards.

**Status (2026-12-05):** the persistent Route Schedule is on E Block Sector 55 Market (test data that stays; `tests/FRPickMe/README.md`, `PICKME_PERSISTENT_SCHEDULE`). Lt. Vijyant Thapar Marg stays unscheduled and is the only route that gets temporary schedules. Mode M cases are in `tests/FRPickMe/pickme-route-schedule-crud.spec.ts` (staging, `@crud`, serial, restore proven in afterEach). Every delete empties the schedule's trips first, because `routeScheduleStatus` leaves `fr_trips` behind. SCH-004, SCH-014 – 018 (`pickme-route-schedule.spec.ts`) and SCH-048 (`pickme-settings-crud.spec.ts`) are done since. Still open: SCH-045 (built, runs only 00:00–00:25 org time, not yet run inside the window) and SCH-047 (now feasible, not built).

**Case counts** (P / N / E):

| Area | P | N | E | Total |
|---|---|---|---|---|
| SET | 3 | 4 | 2 | 9 |
| RID | 3 | 5 | 5 | 13 |
| BELL | 4 | 2 | 5 | 11 |
| MAP | 8 | 3 | 4 | 15 |
| ASG | 3 | 4 | 5 | 12 |
| CRT | 4 | 4 | 3 | 11 |
| DRV | 4 | 2 | 3 | 9 |
| TRIP | 2 | 1 | 3 | 6 |
| LIFE | 3 | 2 | 3 | 8 |
| GRD | 1 | 4 | 2 | 7 |
| API | 3 | 2 | 2 | 7 (API-004 counted as P) |
| RBAC | 2 | 1 | 0 | 3 |
| SCH | 12 | 13 | 6 | 31 |
| E2E | — | — | — | 6 flows |
| **All** | | | | **148** (142 cases + 6 E2E flows) |

---

## 3. Phased plan (one reviewable PR per phase)

| Phase | Scope | Depends on | Layer | Can run in parallel with |
|---|---|---|---|---|
| **P0** | Discovery and foundation, read-only:<br>- confirm the staging FR org, routes (with / without schedule), on-demand stops, drivers / shuttles<br>- confirm `pickme-drivers` / `pickme-action` respond, the sweep exists, `created_by` column + secret are present<br>- folders `tests/FRPickMe/` and `pages/FRPickMe/`, page objects, an **FR-mode guard** fixture (like the ASAP guard) and the `appWrites` guard; tags `@fr-pickme`, prefixes `PM-*` | user inputs (section 4) | OP | — |
| **P1** | PM-SET (read + staging save / restore), PM-RBAC basics; PM-SCH read-only and validation cases (R / V, done early in P0) | P0 | OP | P2a, P3 |
| **P2a** | PM-API read endpoints (API-001/002/003/005/007), PM-BELL / PM-MAP read-only with route mocks (BELL-006, MAP-009/010, ASG-006) | P0 | OP / API | P1, P3 |
| **P3** | **Seeding layer:** API helper that creates requests via the rider API `guest-user` + `pick-me-request` (safe phone, note tag `qa-pickme-<run>`), plus cleanup by operator reject. API validation (RID-004/008/011, API-004/006) | P0, phone number | API | P1, P2a |
| **P4** | PM-CRT form (client validation @prod; submit @crud) | P3 (for the cleanup pattern) | OP | P5 |
| **P5** | PM-BELL / PM-MAP live (socket arrival, pins, popup, pager, panel) on seeded data | P3 | OP | P4 |
| **P6** | PM-ASG assign / reject / conflicts (two contexts), lifecycle LIFE-001/002 | P5; driver list working | OP | P7 |
| **P7** | Rider web Pick Me (PM-RID UI) in the rider repo | P3 | RW | P6 |
| **P8** | Guards PM-GRD (needs a held request from P6) | P6 | OP | — |
| **P9** | Driver-side via the driver API: accept, start trip, progress, end (DRV-002/003/005 at API level), PM-TRIP, E2E-002/004 | driver API creds, approval | API + OP | — |
| **P10** | Time-dependent: availability windows, expiry, overnight, `No response` / `Not picked up` (crafted schedules relative to now) | P9; schedule edit allowed | OP / API | — |
| **P11** | Driver mobile app (Appium) PM-DRV | Appium env ready | DRV | any |
| **P12** | CI wiring (staging-only `@crud`, `@prod` subset on preprod once Pick Me is there), `app-map.yaml`, QA agent mapping | all | CI | — |

**Orchestration for the cross-app flows**
- One worker per flow (`mode: 'serial'` inside a flow). Each flow owns unique data: rider name `QA-PM-<ts>-<worker>` and its own stop where possible.
- Flows pass the request `uid` between steps (rider API → operator UI → driver API).
- **Wait on real signals**, never sleeps:
  - socket event `new_fr_pickme_request` / `pickup_request` (listen via `page.on('websocket')`, or poll `pickmeRequests`)
  - the DB state through `pickmeRequests`
- Cleanup in `afterEach`: reject pending requests, and end any started trip through the driver API.
- The org's Pick Me state is shared (one org), so settings-changing tests run in a serial project that restores defaults.

---

## 4. Test data and prerequisites (ask the user)

| Need | Why | Ask |
|---|---|---|
| A staging **FR org** with `pickup_request = 1`, `operation_mode = 1`, **not** in `PICKME_LEGACY_ORG_KEYS`, plus a Manager (and Operator) login | Everything | Org key, creds stored in `.env.local` / CI secrets |
| ≥ 2 FR routes: one **with** a Route Schedule, one **without**; each with ≥ 2 on-demand stops (`rs_type 2`) and 1 standard stop | Availability rules, wording differences | Route ids / names |
| ≥ 2 drivers with shuttles (one shuttle with low capacity), one driver without a shuttle | Driver list, seats, assignable / `assign_error` | Names; **driver API creds** to set on-duty / accept / start trip |
| A **safe phone number** (or a range) for rider SMS | Rider create and operator create send SMS | Same blocker as ASAP Phase 3 |
| Rider web URL + route code / link for the FR route | RW tests | URL |
| Permission to edit the Pick Me settings, route schedules (crafted windows) and route stops on that org | SET, guards, time cases | Yes / no |
| Confirmation of what is deployed on staging: `pickme-drivers`, `pickme-action`, expiry sweep, rider cancel, `pick-me-availability`, settings enforcement, `created_by` column, `PICKME_OPERATOR_SECRET` | Which cases are blocked | Dev team answer (P0 probes some of it) |
| Optional: a second FR org with Pick Me **off**, and the legacy org | Negative cases | Org keys |

**Making time-dependent cases deterministic**
- **Server rules** (availability, L16, expiry, lifecycle) use the real clock in the org timezone. Create a dedicated test schedule whose trips are placed relative to "now" in the org tz (e.g. first trip now + 15 min for "before first trip"; last trip now − 20 min for "after last"). Delete it after the test.
- **Browser-only labels** (waiting time, amber at 5 min, "h m" / "d h"): use Playwright `page.clock`.
- **Overnight / DST:** keep them at API / unit level (dev's `test_pickme_lifecycle.php` already covers them). For e2e, one overnight case only if an org timezone where staging time falls in a 22:00–02:00 window can be arranged; otherwise mark it manual.

---

## 5. Bugs and risks identified (from code and docs; none reproduced on staging by this plan)

| # | Sev | Class | Finding | Evidence |
|---|---|---|---|---|
| 1 | High | APP_BUG (legacy dashboard) | A route colour missing from the icon palette throws while the map loads, and **every shuttle after it is left off the map** | qa-2026-11-17/README.md "Found in the flow" F3 (`editRouteAction`, `drawNoShuttleRoute`, `new_icons[colour]` undefined) |
| 2 | High | DESIGN_GAP | Nobody writes `broadcast_until` → pending requests never expire; the rider waits forever (expiry sweep designed 30 Nov, deploy status unknown) | PICKME-REQUEST-EXPIRY.md §1; phase1-operator-flow.md §8 Q3 |
| 3 | High | APP_BUG (driver server) | Start Trip places a Pick Me stop at the nearest route-line point: 47/224 (21 %) misplaced on looping routes | qa-2026-11-16/README.md finding 1 |
| 4 | High (verify: likely fixed) | APP_BUG (driver server) | Scheduled route, request accepted after the day's last trip → "ASAP today", never claimed by tomorrow's trip. A restriction was approved on 16 Nov ("No more trips on this route today"), and RIDER-PICKME-SETTINGS.md (26 Nov) describes it as live in the rider API, so it may already be fixed: confirm in P0 | qa-2026-11-16 finding 2 |
| 5 | Med | APP_BUG (rider API) | B1: `serviceDate` uses the calendar date, so a 00:40 request on an overnight route is saved for the wrong day | PICKME-REQUEST-EXPIRY.md §2.2a |
| 6 | Med | APP_BUG (rider API) | B2: `dayIsOver` uses the calendar date, so the rider is refused while an overnight trip is 20 min away | same |
| 7 | Med | APP_BUG (TMSLive) | B3: a pending request leaves Active at 24:00 while drivers can still accept it until 00:45. Partly mitigated by `PENDING_GRACE` 1 h — **verify** | same; `Pickme_Lifecycle.php:17-18` |
| 8 | Med | APP_BUG (driver server) | The driver app defaults "today" to America/Chicago when no timezone is sent | pickme-history-lifecycle.md §1 |
| 9 | Med | APP_BUG (dashboard) | Rider joined mid-trip: the solid road is drawn without reaching their stop | qa-2026-11-17 #1, screenshot 17. **Verified fixed 2026-12-07:** PM-MAP-014 (`pickme-midtrip-line.spec.ts`) |
| 10 | Med | APP_BUG (dashboard) | After pickup, the shuttle card says "Picked up" but the request popup still says "heading to pickup" | qa-2026-11-17 F1 |
| 11 | Low | APP_BUG (dashboard) | `runFor` caches trip data for 30 s: stale "Joins the route when the trip starts" after Start Trip | qa-2026-11-17 F2 |
| 12 | Med | DESIGN_GAP | Rider cancel not implemented (only `cancel:false` is ever sent) | handoff-rider-app.md §1 (28 Oct) — verify |
| 13 | Med | DESIGN_GAP | Settings are saved but not enforced by the rider API / driver server (`enabled`, `availability`, `assignment`) until those teams ship | **Verified 2026-12-07:** `enabled` and `availability` are enforced by the rider API; `assignment` is moot: the setting was removed by design on 2026-12-07 (TMSLive f758d385) |
| 14 | Med | ENV_ISSUE | Operator create needs the `created_by` column on the staging / prod DB and `PICKME_OPERATOR_SECRET` on both sides; otherwise "not set up" | OPERATOR-PICKME-CREATE.md §6, §7.4 |
| 15 | Low | DESIGN_GAP | No drive time for the Pick Me leg → later planned times early by the detour; the road isn't saved yet (L2/L3) | qa-2026-11-16 findings 3, 5 |
| 16 | Low | DESIGN_GAP | An operator reject and "every driver rejected" both store `rejected` (indistinguishable) | phase1-operator-flow.md §8 Q5 |
| 17 | Low | APP_BUG (suspected) | Phone rule mismatch: TMSLive accepts 6–15 digits while its comment says the rider API's Joi allows 6–20. Country code only checked non-empty | `Dashboard.php` `pickmeCreateRequest`, ~line 4529 (comment at ~4527) |
| 18 | Low | UX | Busiest stop's label hidden at zoom 15; overlapping pins (a click on a label opened the neighbour stop); "9+" vs 10; shared stop's two pins with one label; list newest first vs popup oldest first; rows don't name the route; "16 / 24 Active" unlabelled | qa-2026-11-17 #2–#5, #11–#15 |
| 19 | Low | UX | "Waiting for trip start" shown while the shuttle is already On Trip (accepted after start) | qa-2026-11-16 finding 6 |
| 20 | — | TEST_DATA | 100/630 local routes have duplicate `rs_index`, so stop order is arbitrary; check the staging test routes | qa-2026-11-16 finding 7 |
| 21 | — | Product conflict | Settings say "Any time: riders can request at any hour" but the API still refuses after the last trip (L16) | RIDER-PICKME-SETTINGS.md §4 Q2 |
| 22 | Regress | Fixed | Stale > 24 h run shown as "On trip" (fixed 16 Nov); "Could not load Pick Me requests" session-lock queuing (fixed 2 Nov) — add regression tests | qa-2026-11-16 #8; staging-verification.md §1 |

---

## 6. Suggestions and open questions

**Testability (for dev)**
1. `data-testid` on: banner, bell, request cards (keep `data-uid`), pins, popup, pager, driver rows, Assign / Reject, create form fields, guard modal.
2. A staging-only cleanup endpoint, or a note tag, to delete `fr_pickme_requests` created by QA (`note LIKE 'qa-pickme-%'`).
3. A staging-only "run expiry sweep now" trigger and a server clock-offset header, so expiry and availability tests don't depend on wall-clock windows.
4. Expose socket events in a debug hook (e.g. `window.PickmeFR.events`) so tests assert on deliveries without sniffing websockets.
5. Ship `pickme-drivers` contract tests in the driver server: the operator renders whatever it is sent.
6. Document which staging services enforce the three settings, with dates.

**Open questions (product / dev)**
1. Lead time before the first trip ("Pick Me opens at") — exactly at departure?
2. Should "Any time" disable L16?
3. Overnight service-day rule (B1–B3): ship together?
4. Expiry: reuse `expired`? Send an SMS on expiry? Show the reason?
5. Phase-2 values (`pickme_trip_mode = one`, `pickme_max_wait_min`)?
6. Wording D2 for "accepted after trip started".
7. "Assign all at this stop" and seat checks?
8. Which env gets Pick Me first after staging (preprod has no FR Pick Me data yet?)
