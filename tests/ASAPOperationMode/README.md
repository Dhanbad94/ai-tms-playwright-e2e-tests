# On-Demand ASAP operation mode

Specs for orgs that run **On-Demand in ASAP mode only**: riders ask for a pickup
now and operators dispatch from the ASAP dashboard. Future bookings are off. In
TMSLive terms that is `operation_mode = ONDEMAND` (`'2'`) with `future_booking = 0`.
With `OD_ASAP_NEW_UI` on, the Dispatch page loads `ondemand-dashboard-asap.php`.

The test org is the ODASAP org from `tests/ASAPSettings/fixtures/test-data.ts`.

## Rules for this folder

- Import `test`/`expect` from `./fixtures/asap-fixtures`, not from
  `@playwright/test`. Its auto fixture `requireAsapMode` checks once per worker
  that the org is in ASAP mode and skips the test if it isn't, so an ASAP test
  can't pass against the wrong mode.
- Page objects live in `pages/ASAPOperationMode/` and are exported from its
  `index.ts`. Specs hold no selectors.
- Locators: `getByRole` / `getByLabel` / `getByText` first. Use an `#id` only
  where the app gives no accessible name.
- Use web-first assertions (`await expect(locator)...`). Never use
  `waitForTimeout` or `networkidle`: the dispatch page streams Google Maps
  requests and never goes idle.
- Tests are independent. A test that creates data names its rider with
  `uniqueRiderName()` (prefix `QA-ASAP`) and finds only its own request. The
  rider-app suite writes `PWRider…` requests to the same org, so the queue is
  never empty.
- Tags and IDs follow [CONVENTIONS.md](../../CONVENTIONS.md). Use `@asap-mode`
  on every test. `@prod` is for read-only tests only, and never goes with
  `@crud`. Mutating tests run on staging only.
- Never change the org's operation mode. Never send SMS to real numbers.

## Phases

Each phase is its own PR and is reviewed before the next one starts.

| Phase | Scope | Prefix | Writes data? |
|---|---|---|---|
| 0 | Foundation: folder, fixtures, ASAP-mode guard, Operation Settings check | `ASAP-MODE-` | No (`@prod`) |
| 1 | ASAP dashboard, read-only: layout, Map/List toggle, New Requests / In-Progress / Completed tabs, request cards, driver panel, search | `ASAP-DASH-` | No (`@prod`) |
| 2 | Create New Request form: fields, pick-up/drop-off stops, guest count, ADA, Assign now / Add to queue, client-side validation, Clear, Cancel (never submitted) | `ASAP-FORM-` | No (`@prod`) |
| 3 | Dispatch lifecycle on staging: create to queue, assign driver, dispatch, complete, cancel with reason | `ASAP-DISP-` | Yes (`@crud`, staging only) |
| 4 | List view: columns, filters, export | `ASAP-LIST-` | No |
| 5 | Dispatch logs: ASAP log cards, statuses, share link (Resend SMS not covered) | `ASAP-LOG-` | Read-only, unless it uses Phase 3 data |
| 6 | ASAP-specific settings (driver settings, platform options shown only in ASAP mode) | `ASAP-SET-` | Read-only first |
| 7 | Roles: Manager vs Operator on the ASAP pages | `ASAP-RBAC-` | No |
| 8 | CI: workflow folder choice, `app-map.yaml` code paths, QA agent mapping | — | — |

Phase 3 needs a safe test phone number for the guest phone field before it starts.

## Status

| Phase | Spec | Tests |
|---|---|---|
| 0 | `operation-mode.spec.ts` | ASAP-MODE-001..006 |
| 1 | `asap-dashboard.spec.ts` | ASAP-DASH-001..028 (028 is `test.fail`: List search misses names with accented capitals) (tab-switching tests 009..012 and 025 are staging-only; the rest `@prod`) |
| 2 | `asap-create-form.spec.ts` | ASAP-FORM-001..013 (positive), 020..030 (negative), 040..046 (edge); all `@prod`, never submitted. ASAP-FORM-050: staging-only check that the submit block works |
| 3 (part 1) | `asap-dispatch-queue.spec.ts` | ASAP-DISP-001..007 (positive), 020..022 (negative), 040..042 (edge); staging only (`@crud`): real requests in Add to queue mode, no phone, rejected afterwards |
| 4 | `asap-list-view.spec.ts` | ASAP-LIST-001..015 (positive), 020..025 (negative), 040..043 (edge); read-only, `@prod` (skips where the ASAP UI isn't deployed) |
| 5 | `asap-dispatch-log.spec.ts` | ASAP-LOG-001..010 (positive), 020..023 (negative), 040..041 (edge): read-only, `@prod`. ASAP-LOG-050..051: staging `@crud`, a queued request (no phone) rejected and checked in Completed. 008, 022 and 051 are `test.fail` for known bugs (search, reason cut at `&`) |
| 6 | `asap-settings.spec.ts` | ASAP-SET-001..006 (positive), 020..022 (negative), 040..041 (edge); read-only and enforced (every write is aborted and fails the test), `@prod`. 041 is `test.fail` (a capacity radio is named `driverSetting`) |

Every phase covers positive, negative and edge cases:

| Area | Positive | Negative | Edge |
|---|---|---|---|
| Operation mode | ASAP selected (001), descriptions + highlight (004) | Future/Both disabled (002), clicking them changes nothing (003), signed out → login (006) | still selected after reload (005) |
| Layout, tabs | ASAP UI (001), badge = cards (002), tab filters (009–011) | — | badge hidden at 0 (022), tab saved on the server (025), List ↔ Map tab sync (012) |
| Cards | details (003), selected card (004), select another (005), chevron (019) | — | every card's details and Guest/Guests grammar (017), card menu (018) |
| Search | filters by rider (007) | stop names not searched (016), no match (007) | case (013), substring (014), special chars / HTML / 300 chars (015a–c) |
| Driver panel | opens and cancels (006), pick / un-pick, Cancel clears (021) | no match, special chars (020) | case, spaces, shuttle name (020) |
| List view | table columns (008), same count as Map (024) | no-match message and Clear search (023) | kept after reload (026) |
| Access | — | signed out → login (027) | — |
| Form: open, fields | empty form, Assign now default (FORM-001), close keeps input (011) | empty form disabled in both modes (020) | reload: closed and empty, label follows mode (046) |
| Form: stops | same stops in both lists (002), pick-up left out of drop-off (003) | stop search no match (030) | search case / address (013), chosen drop-off left out of pick-up, so a stop can't be both (042), old pick-up back in the list (043), pin survives Clear (044) |
| Form: rider | count 1..max, Rider/Riders (007), valid phone (008), ADA / note / room (009) | each required field missing (021), name of spaces (023), invalid phone hint (024) and submit block (025), pasted blank name (026), letters in phone (028) | max lengths (040), quotes / markup / accents (041) |
| Form: driver step | queue mode (004, 005), driver picked enables Dispatch + fold / Change driver (006) | no driver (022), queue drops the driver (027), driver search no match + Escape (029) | driver search by case / shuttle (012), Enter picks without submitting (045) |
| Form: Clear | resets every field (010) | — | pinned stop kept (044) |
| Queue: create | request in New Requests with toast, guests, wait time, pick-up, ASAP tag (DISP-001); opened card details (002); no-extras card (003); kept after reload (004) | — | largest rider count + 50-character name (040); quotes / & / accents on the card and after reload (041) |
| Queue: notes | add a note, kept after reload (005); Append pre-fills and replaces (006) | empty or blank note refused, nothing sent (022) | note max 200 (042) |
| Queue: reject | reject with a reason → leaves New Requests, shows in Completed (007) | no reason / spaces only (020); No keeps the request and clears the reason (021) | reason max 250 (042) |
| List: columns, rows | columns, toolbar and default sort per tab (LIST-001); rows show their own rider / stops / status, badge = rows (002) | Export not offered on New / In-progress (001) | — |
| List: filters | Completed outcome (003); pick-up + drop-off + needs together (004); New rider-count chips (015) | nothing matches → empty state, nothing to export (020); Cancel discards (021); search no match + Clear search (025) | changing tab clears filters, keeps search and date range (040) |
| List: sort, group, boards | every Completed sort order (005); group by driver / stop, kept after reload (006); Timeline / By stop, kept after reload (009) | — | — |
| List: dates | Yesterday / Last 7 days from the server, Today back to live (007); Custom single day (008) | Apply waits for a day, future days off, Cancel keeps Today (024) | range picker stops at 31 days (041) |
| List: export | CSV byte for byte (010); real .xlsx / .pdf (011); chosen columns + Phone (012); Filtered vs Everything (013); Last 7 days range (014) | missing / reversed / > 31-day range refused, no request (022); no column → disabled (023) | exactly 31 days (042); quotes / & / accents kept in CSV (043) |

`appWrites` (fixtures): read-only tests call `appWrites.reset()` before their
actions and `appWrites.expectNone()` after. Any non-GET request the test causes,
or any uncaught page error, fails the test. Known background calls are ignored
(see `BACKGROUND_REQUESTS`).

## Dashboard gotchas (Phase 1)

- Preprod doesn't have the new ASAP UI yet (2026-12-04). The ASAP-DASH tests
  skip off staging when the UI is missing, and fail on staging.
- Clicking a tab saves it for the user (POST `/update-mapfilter`). Every test
  sharing the manager account then opens on that tab, so call `selectTab()`
  instead of assuming New Requests, and keep tab tests out of `@prod`.
- The tab bar renders before the page's jQuery handlers bind. `goto()` waits
  for DOMContentLoaded too; a click before that does nothing.
- `filter({ has })` resolves its locator inside each match. Root the inner
  locator at `page`, never at a container (`.card-btn`, the pane).
- The sort dropdown and the search box live in a collapsed bar: check the
  `hide` class for the sort option, and open search with the Search button.
- The dashboard POSTs `routeReset` by itself (on load and on a timer). It's
  housekeeping that expires dispatches older than `EXPIREDIN` hours. Any
  visitor's page sends it, so the write guard ignores it.
- Playwright won't click the label of a disabled radio (actionability); use
  `force: true` when the test is that the browser ignores the click.
- The saved tab is shared by every worker (one manager account), so assert the
  save request (025), never what a reload shows.

## Create form gotchas (Phase 2)

- Never submit for real: `createFormPage` depends on `blockedDispatch`, which
  aborts every submit endpoint before the page opens (`SUBMIT_ENDPOINTS`:
  `pendingDispatchDriver` for Add to queue, `pendingDispatch` for a driver
  without a shuttle, `ondemandDispatch` for one with a shuttle, plus the
  form's legacy `doDispatch` action). ASAP-FORM-050 proves the block works. afterEach asserts zero
  submit attempts and no other writes.
- The button check (`checkCanDispatch`) runs on KEYUP of the name field. Type
  names with `typeName()` (pressSequentially). `fill()` acts like a paste and
  leaves a stale button state (that's what FORM-026 tests).
- The phone is optional and never disables the button. The format hint shows at
  10+ digits; submit stops with "Enter phone number.". Default country: India
  (+91), so `1234567890` is VALID there; use `0000000000` / `5555555555`.
- The form scrolls with mCustomScrollbar (transforms), which Playwright can't
  scroll: actions call `reveal()` first ("element is outside of the viewport").
- Stop dropdowns are bootstrap-select with a search box; options are
  "icon + h5 name + address", so pick by the level-5 heading.
- Picking a driver WITH a shuttle starts route-calculation POSTs; read-only
  tests use "Automation Driver 2" (no shuttle). Once picked, the list folds to
  that driver: clicking the row again reopens the list (it doesn't un-pick).
- Stop pins are cookies (`<org>_dispatch_pickup/dropoff`), client-side only;
  afterEach clears cookies.
- Staging under load: run with `PW_WORKERS=2`. More workers push page loads
  past the 45s navigation budget.

## Dispatch gotchas (Phase 3)

- Staging only, `@crud`. Requests are created in **Add to queue mode with no
  phone**: `pendingDispatchDriver` texts the rider only when a phone is given,
  and Reject (`web/iframe/cancelRequest`) texts the reason only to a request
  with a phone. So no SMS / WhatsApp is sent to anyone.
- Driver steps (assign, dispatch, complete, cancel a dispatch) are NOT covered
  yet: assigning a driver can text the driver's phone (`pendingDispatch`,
  `sendDispatchMessage`). They wait for the user to confirm the test drivers'
  phones are safe.
- Every request is named `QA-ASAP-<timestamp>-<worker>` and registered with
  `createdRequests` BEFORE submit. Afterwards the fixture rejects the test's
  requests still in New Requests, plus `QA-ASAP` requests older than 30 min
  (crashed runs). It never touches the rider-app suite's `PWRider...` requests.
- Submit with a DOM click (`clickSubmit()`): Playwright's `click()` on the form
  submit can wait forever for a "navigation" that never comes.
  It blurs the focused field first, as a real click would: the name check
  also runs on change/blur, and a bare DOM click skipped it (ASAP-FORM-026).
- After a successful reject the card leaves the list only when the socket
  update comes back (several seconds): `rejectRequest()` waits for the card,
  never re-clicks. A second reject of the same request answers "Something went
  wrong!.".
- Staging has left `cancelRequest` unanswered for over 90s (2026-12-05), so
  `rejectRequest()` checks the response only if one arrives; the card leaving
  New Requests is the pass condition.
- A closed card hides its stop `<h5>`s from heading-role queries: use
  `card().pickupName` / `dropoffName`.
- Run Phase 3 with `PW_WORKERS=1` on staging: each test loads the dashboard,
  creates, maybe reloads, and rejects.

## List view gotchas (Phase 4)

- Every row is a `tr.ol-row` carrying its data as attributes and a
  `data-export` JSON record (what Export writes). Tests compare what the list
  shows with those attributes, so they hold for any data in the shared org.
- Checkboxes and radios (filters, export scope and columns) are hidden inputs
  moved off-screen; click their `<label>` (`setChecked()`), never the input.
- Rider-count chips exist only in the New Requests filter panel.
- Changing tab clears every filter (by design, per the app's code); the search
  text and the date range stay. The Completed panel has no drop-off picker.
- A Custom single day of yesterday is shown as the Yesterday chip.
- The date label stays visible on Today ("Fri, Dec 4"); it hides only when no
  date chip is chosen.
- Yesterday / Last 7 days / Custom and the Export dialog's date range read with
  `POST web/Ajax/exportDispatchRange` (and `odBoardTrips` for the boards).
  These are reads; the guard allows them (`LIST_READ_POSTS`). Staging can take
  far longer than an action timeout: use `waitForRangeLoad()`.
- Export builds the file in the browser (CSV: BOM, CRLF, every cell quoted, a
  leading `= + - @` gets `'` unless it looks like a phone number). Tests rebuild
  the expected CSV from the rows' records and compare byte for byte. Files are
  deleted straight after the check (rider data).
- Export dates and the file name use the browser clock (New York in
  `playwright.config`); the list's Today and the date picker use the org's day
  (`#odListView[data-today]`). Date checks skip the last minutes before midnight.
- Group and board are kept in localStorage (`odListGroup`, `odListBoard`); the
  spec clears them after each test. Choosing a tab still POSTs
  `/update-mapfilter` (saved view preference, as in Phase 1).
- Not covered: Share (opens the sidebar share card, which sends links) and the
  disabled "Selected rows only" export option (no row selection in the list yet).

## Dispatch log gotchas (Phase 5)

- Finished cards come from `application/views/dispatchLogs/dispatch-logs-asap-completed.php`
  (not `dashboard/ondemand-completed.php`); in-progress ones from `dispatch-logs-asap.php`.
- Status text: "Done[ by Operator| by Driver]" (no time), "Rejected|Canceled by
  Operator|Driver|System|Guest at h:mm AM" ("Rejected" = no driver was ever set),
  "No Show". Icons: `ic_completed` / `ic_canceled` / `ic_info_grey`.
- Expanded = `.toggle-btn.rotate` with the stops (`.req-log-shuttle-info`) shown.
  The card's `.active` class only marks the selected card and stays after collapsing.
- Sort (Latest / Oldest / In Progress) is client-side on `data-key` (0 = latest);
  the current sort is `#search_concept[data-sort]`. Reset it to Latest after a test.
- The global search does NOT filter Completed cards (they have no `.result-name`)
  and shows "No dispatch request found" above them: ASAP-LOG-008 / 022 are
  `test.fail` until it is fixed.
- The Share card's SMS Guest and SMS Driver tabs send real texts. Tests never press
  Send, and `noSms()` aborts `web/Ajax/sendSMSOd` and `senddrivermsg` in every test.
- The QR icon opens `qrlogo.php?...&data=<rider link>/q` in a new tab (its `alt`
  holds the URL); Copy uses `document.execCommand("copy")` and shows "Copied".
- A reject reason is cut at the first `&` and `+` becomes a space (the app sends
  it unencoded): ASAP-LOG-051 is `test.fail`; other tests use reasons without them.
- The sort icon only shows in the search row: `openSortRow()` clicks Search first.
  The sort label reads "LATEST" (upper case).
- The share card's active tab `<li>` catches clicks: use `selectShareTab()`.
- SMS Driver's `select#numb` option values are driver phone numbers: never assert
  on them with text matchers (they would be printed in the report).
- The QR link (`qrlogo.php`) redirects to `/qr-codes/<hash>.png`; the new tab's
  page event can take 10s+ on staging.
- Not covered: Resend SMS, the QR signage PDF, sending any text.

## Settings gotchas (Phase 6)

- **Settings controls save on click**, with no Update step. Operation Hours
  "Run 24/7" (`onclick="OperationHours(1,1)"`) POSTs `update-operation-hours`
  the moment it is clicked; "Custom Hours" POSTs `update-custom-hours`. Every
  test calls `blockWrites()`, which aborts any request but GET/HEAD/OPTIONS,
  background traffic and known reads, and `afterEach` fails if one was tried.
  `web/Stop_Schedule/updateDayWiseStopSchedule` is a read despite its name.
- Menu rules (`profile/setting.php`): ASAP shows Operation Hours, Service Area
  Schedule and Escalations; Stop Schedule needs future booking; Route Schedule
  and Shuttle Automation are Fixed Route only. The Stop Schedule pane is
  rendered for every mode (only its menu link is gated), so tests check it is
  hidden, not absent.
- `setting.js` opens the tab named by the URL hash once, on jQuery ready. A
  hash-only `goto` on an open /setting page does nothing: `goto()` leaves the
  page first.
- /setting is heavy on staging (DOMContentLoaded can pass 45s, and the menu
  shows before the tab handlers attach): `goto()` waits for the document and
  jQuery to be ready, up to 90s.
- Operation Settings has two elements with `id="platformSetting"`; the pane is
  `div.tab-pane#platformSetting`.
- Watch Tutorial (`watch-tutorial.js`) opens `#tutorialPlayerModal` directly when
  the mode has one video (ASAP: `Driver_App_Tutorial_1_ASAP.mp4`). The `<video>`
  has no size until it loads, so check the modal, not the video, for visibility.
- Not covered: changing any setting (Operation Hours, capacity, Driver
  Assignment, Rider App toggles), creating a Service Area Schedule, playing the video.

## Shared queue in CI

CI runs every spec in parallel against the same staging org, so the read-only
specs see requests the `@crud` specs (Phase 3, Phase 5) are creating and
rejecting. Read-only tests must not assume a card stays, that names are plain
ASCII, or that a card has no note; read names with `textContent` (the cards
capitalise words with CSS, so `innerText` changes them).

## Findings to confirm with the developers (2026-12-04, staging)

- **Assign Driver panel, driver WITH a shuttle:** picking "Automation Driver"
  starts route calculations (`distance-matrix` ~7.6s, then `api/optimized`
  ~11s, both 200), but Dispatch stayed disabled for 60s. Picking a driver
  WITHOUT a shuttle enables Dispatch at once, and the "no shuttle" note never
  shows. Suspected bug, not covered by a test until the intended behaviour is
  confirmed (Phase 3 dispatches for real).
- **Search keeps a trailing space:** "PWRiderhdflqvx " finds nothing (the input
  isn't trimmed; a leading space happens to match). Minor; not asserted.
- **Create form, stop search with no match says "Loading..."** instead of a
  "no results" message (bootstrap-select `noneResultsText`). Not asserted (030
  only checks no options are listed).
- **Create form, placeholders change after Clear:** "Select Pick-up" / "Select
  Drop-off" become "Pick Up" / "Drop Off". Cosmetic; not asserted.
- **Create form, a pasted blank name** keeps the button enabled until submit
  (no keyup). Submit then blocks it with no message shown (026 asserts the block
  only).
- **Rejecting an already-rejected request** answers "Something went wrong!."
  instead of saying it's already rejected (seen when a second click raced the
  slow card removal). Minor; not asserted.
- **Map vs List search scope differ:** List search covers stops, room and flight
  numbers; Map search covers rider/driver only (asserted as current behaviour, 016).

## Run

```bash
npx playwright test tests/ASAPOperationMode                 # staging (default ENV)
ENV=preproduction npx playwright test tests/ASAPOperationMode --grep @prod
```
