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

### Phases 9-14: the Dispatch changes of 2026-12-07..15 (planned 2026-12-15)

TMSLive `staging-ecs` changed the ASAP Dispatch tab after Phase 6 (commits by
shahwaz_Backend and Mohd Shakir, Dec 7-15): `od-asap-ui.js` (+400 lines),
the new `od-late.js` and `auto-assign-waiting.js`, the List view boards
(`ondemand-listview-board.js`), bulk Import (`ondemand-listview-import.js`,
`Ajax::odImportRead`, `Ajax::odImportMemory`) and Export on more tabs.
Each phase below is its own PR and covers positive, negative and edge cases.

| Phase | Scope | Prefix | Writes data? |
|---|---|---|---|
| 9 | Re-baseline: update the Phase 1-6 specs that the intended changes broke (Export now on New Requests, switching tab clears the search, new driver-panel texts and request header) | existing IDs | No |
| 10 | Late and stale requests (`od-late.js`): the 5 / 30 / 120 min rules and the duration text, the Map card badge, the List row status, the panel's "Requested … ago" banner, "Rider has gone · reject" (reason filled in; No keeps the request), "Still waiting · choose driver" (note saved, banner gone) | `ASAP-LATE-` | Read-only with `page.clock` for age; the note write is staging `@crud` |
| 11 | Driver panel: overview with no request open (pick a driver to see their route; "no shuttle" note), an In-Progress card opens its driver's route, the new route list (pick-up / drop-off chips, seats left, late notes), "Working out the route…" and Retry after 15 s | `ASAP-PANEL-` | No (route requests delayed with `page.route`) |
| 12 | Auto-assign on the dashboard: recommendation chips and order (Best match, #rank, Pickup in ~N min, Delays N riders, unavailable), the "couldn't assign" / "no driver fits" notes, the waiting badges (Auto assign at / pending, No driver on shift, Needs a driver, Assign by hand) on cards and List rows, the operator alert and its close, socket updates | `ASAP-AUTO-` | No: `asapRecommendation` / `autoAssignWaiting` answers are mocked. No live check (decided 2026-12-15: turning Assign Automatically on in the test org would auto-assign the rider suite's requests) |
| 13 | Bulk Import: file types (xlsx, csv, tsv, paste), column matching and the remembered layout, row checks (unknown or shared stop names, pick-up only / drop-off only stops, rider count, phone rules), the 500-row cap, the sample file, Cancel | `ASAP-IMP-` | Never submitted (submit endpoints aborted); one staging `@crud` import of no-phone rows, rejected afterwards |
| 14 | List view boards and calendar: Timeline lanes per driver and "Not assigned", By stop cards and filters, "Show as timeline", ASAP Today = last 24 h, the calendar changes, Export from New Requests / In-progress | `ASAP-BOARD-` | No |
| 3b | Dispatch with a driver: assign, dispatch, complete, cancel with reason (Phase 3's second half) | `ASAP-DISP-` | Yes (`@crud`, staging only) |

Order: 9, 10, 11, 13, 14, 12, 3b, then 7 and 8.

Phase 14 covers the boards only: the calendar change (no date chooser for ASAP) and Export from every tab were covered in Phase 9.

Phase 9 (done 2026-12-16) re-baselined the specs against the 2026-12-15
staging build:

- Columns: "Pick-up & Drop-off" is now two columns, Pick-up and Drop-off (DASH-008, LIST-001).
- ASAP lists have no date chooser. `#olDates` is hidden and every tab holds the
  last EXPIREDIN hours. LIST-007 now checks this. LIST-008 (Custom single day),
  LIST-024 (Custom Apply / future days) and LIST-041 (31-day picker) were
  removed; that UI is not shown for ASAP. Export's own date range is still covered (014, 022, 042).
- Export is on every tab (LIST-001). The "Selected rows only" scope was removed (LIST-010).
- Changing tab now clears the search text as well as the filters (LIST-040).
- Automatic Driver Assignment is offered for ASAP (enabled, new description,
  no "Coming soon" note); SET-021 checks it without clicking it.
- `autoAssignWaiting` and `asapRecommendation` POSTs run on every Dispatch load;
  they are in `BACKGROUND_REQUESTS`.
- Searches by rider name use a card whose stored name has no repeated spaces
  (`searchableRequestCard()`). New `test.fail` tests record two bugs:
  - DASH-029: a name stored with two spaces can't be found by the name shown (roadmap 9ec20346).
  - SET-042: Settings loads `watch-tutorial.js` twice, so two players open (roadmap 749eb0cf).

## Status

| Phase | Spec | Tests |
|---|---|---|
| 0 | `operation-mode.spec.ts` | ASAP-MODE-001..006 |
| 1 | `asap-dashboard.spec.ts` | ASAP-DASH-001..029 (028 and 029 are `test.fail`: List search misses names with accented capitals; Map and List search miss names stored with repeated spaces) (tab-switching tests 009..012 and 025 are staging-only; the rest `@prod`) |
| 2 | `asap-create-form.spec.ts` | ASAP-FORM-001..013 (positive), 020..030 (negative), 040..046 (edge); all `@prod`, never submitted. ASAP-FORM-050: staging-only check that the submit block works |
| 3 (part 1) | `asap-dispatch-queue.spec.ts` | ASAP-DISP-001..007 (positive), 020..022 (negative), 040..042 (edge); staging only (`@crud`): real requests in Add to queue mode, no phone, rejected afterwards |
| 4 | `asap-list-view.spec.ts` | ASAP-LIST-001..007, 009..015 (positive), 020..023, 025 (negative), 040, 042, 043 (edge); 008, 024 and 041 were removed in Phase 9 (no date chooser for ASAP); read-only, `@prod` (skips where the ASAP UI isn't deployed) |
| 5 | `asap-dispatch-log.spec.ts` | ASAP-LOG-001..010 (positive), 020..023 (negative), 040..041 (edge): read-only, `@prod`. ASAP-LOG-050..051: staging `@crud`, a queued request (no phone) rejected and checked in Completed. 008, 022 and 051 are `test.fail` for known bugs (search, reason cut at `&`) |
| 6 | `asap-settings.spec.ts` | ASAP-SET-001..006 (positive), 020..022 (negative), 040..042 (edge); read-only and enforced (every write is aborted and fails the test), `@prod`. 041 and 042 are `test.fail` (a capacity radio is named `driverSetting`; two tutorial players) |
| 10 | `asap-late.spec.ts` | ASAP-LATE-001..005 (positive), 020..022 (negative), 040 (edge): read-only, `@prod`. ASAP-LATE-006 and 041: staging `@crud`, their own queued request (no phone) gets a "still waiting" note and is rejected afterwards |
| 11 | `asap-driver-panel.spec.ts` | ASAP-PANEL-003, 022, 040, 041: picking a driver for a request, read-only, `@prod`. ASAP-PANEL-001, 002, 020, 021, 042, 043: the drivers overview, read-only but staging-only (changes the saved Map tab) |
| 12 | `asap-auto-assign.spec.ts` | ASAP-AUTO-001..007 (positive), 020..022 (negative), 040..042 (edge); staging `@crud`: each test makes its own queued request (no phone, rejected afterwards). `asapRecommendation` / `autoAssignWaiting` are mocked and socket events played in the page, except 020 (the real answer: auto-assign is off) |
| 13 | `asap-import.spec.ts` | ASAP-IMP-001..007, 009, 010 (positive), 020..024 (negative), 040..046 (edge): read-only, `@prod` (Create and the saved layout are aborted in the browser). 044, 045 and 046 are `test.fail` for known bugs. ASAP-IMP-050: staging `@crud`, imports two no-phone requests (rejected afterwards) and checks the remembered layout |
| 14 | `asap-boards.spec.ts` | ASAP-BOARD-001..010 (positive), 020..022 (negative), 040..043 (edge): read-only, `@prod`. Most show a made-up day in the page (`fixtures/asap-board-data.ts`); 009 and 010 check the real data against the List tabs. 043 is `test.fail` ("1 rides") |

Every phase covers positive, negative and edge cases:

| Area | Positive | Negative | Edge |
|---|---|---|---|
| Operation mode | ASAP selected (001), descriptions + highlight (004) | Future/Both disabled (002), clicking them changes nothing (003), signed out → login (006) | still selected after reload (005) |
| Layout, tabs | ASAP UI (001), badge = cards (002), tab filters (009–011) | — | badge hidden at 0 (022), tab saved on the server (025), List ↔ Map tab sync (012) |
| Cards | details (003), selected card (004), select another (005), chevron (019) | — | every card's details and Guest/Guests grammar (017), card menu (018) |
| Search | filters by rider (007) | stop names not searched (016), no match (007) | case (013), substring (014), special chars / HTML / 300 chars (015a–c), name stored with repeated spaces (029, `test.fail`) |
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
| List: columns, rows | columns, toolbar and default sort per tab, Export on every tab (LIST-001); rows show their own rider / stops / status, badge = rows (002) | — | — |
| List: filters | Completed outcome (003); pick-up + drop-off + needs together (004); New rider-count chips (015) | nothing matches → empty state, nothing to export (020); Cancel discards (021); search no match + Clear search (025) | changing tab clears the filters and the search text (040) |
| List: sort, group, boards | every Completed sort order (005); group by driver / stop, kept after reload (006); Timeline / By stop, kept after reload (009) | — | — |
| List: dates | no date chooser for ASAP on any tab, no range loaded (007) | — | — |
| List: export | CSV byte for byte (010); real .xlsx / .pdf (011); chosen columns + Phone (012); Filtered vs Everything (013); Last 7 days range (014) | missing / reversed / > 31-day range refused, no request (022); no column → disabled (023) | exactly 31 days (042); quotes / & / accents kept in CSV (043) |
| Late: the rule | 5 / 30 / 120 min limits, labels, durations (LATE-001) | — | — |
| Late: Map cards | badge on every request over 2 h, red, under the header (002) | completed dispatches get none (022) | 119 / 120 / 121 min and 10 h 30 min; late but not stale shows nothing (040) |
| Late: List rows | "Rider may have left · Waiting …", red, still Long wait for the filters (003) | — | — |
| Late: stale banner | requested time + call first + both buttons (004); Rider has gone → Reject for that request, reason filled (005); Still waiting saves the note, banner goes (006, `@crud`) | under 2 h no banner (020); Rider has gone + No rejects nothing, menu Reject starts empty (021) | a second confirmation replaces the first (041, `@crud`) |
| Panel: overview | no request open = "Drivers" overview, every driver, nothing picked, no footer (PANEL-001); a driver with a shuttle shows their route, picking again hides it (002) | no shuttle → "no route to show", a driver with one clears it (020); search narrows, no match → No driver found (021) | closing it closes the route, reopens empty (042); Completed = overview, New Requests = Assign Driver (043) |
| Panel: route for a request | "Working out the route…", Dispatch off + spinner, then ETA / seats at pick-up, Dispatch on; un-pick clears (003) | over 15 s → "The route is taking too long. Retry", Dispatch off (022) | Retry while the first request hangs gets Dispatch on (040); a click inside the route block keeps the driver picked (041) |
| Auto: recommendation chips | Best match / #2 first, Pickup in ~N min, Delays 1 rider / 2 riders, excluded driver's reason in red (AUTO-001); off-shift driver listed with the red reason, no "Delays 0" (002) | auto-assign off in the org: no chips, no note (020); the read fails: no chips, drivers still listed and pickable, not asked again at once (021) | pickup time passed = ~0 min, no pickup time, an unknown driver id ignored (041) |
| Auto: panel note | "couldn't assign: <reason>", cached 20 s, then "No driver fits this request right now." (003); the waiting message (004), plus the recommendation's reason (005) | — | — |
| Auto: waiting badges | "Auto assign at <time>" on the card and List row with its title (004); red "Needs a driver" (005); amber "No driver on shift" with both times, "Assign by hand" (007) | only the request's own card gets one, an unknown id adds none (022) | "at <time>" turns into "pending" when the time passes (040); one badge after Map → List → Map and tab changes (042) |
| Auto: live updates, alert | socket adds / changes / removes the badge; turning to attention alerts once, × closes it (006) | already in attention at load: no alert (005) | a request not on the page is named "Request #<id>" (022) |
| Import: file step | opens on step 1, Next needs a paste (IMP-001); CSV / TSV / text read in the browser (003); .xlsx read by the server (004); the sample file imports back ready (005) | one column, header only, empty file (020); PDF / Word, over 5 MB (021); a fake .xlsx (022) | 500 rows whole, 501 warns and keeps 500, paste and Excel (040); quotes, semicolons, BOM, CRLF (041); blank Excel rows drop requests (044, `test.fail`) |
| Import: match and review | header names (002), values without a header (006), a Route column (007), change a match and Back (009), untick rows (010) | row checks: count, phone, name / note length, same stop, missing fields; Create blocked (023); Cancel / × / backdrop / Escape send nothing and reopen empty (024) | pick-up-only / drop-off-only / twin stops (042); fixing or unticking unblocks Create (043); invisible tick boxes (045) and "Try again: 0" (046), both `test.fail` |
| Import: create | two ticked rows created as Add to queue with no phone, the unticked one not; "Created", Close; in New Requests; layout remembered after reload (050, `@crud`) | — | — |
| Boards: Timeline | summary cards, legend, "Last 24 hours · since …", now line (BOARD-001); Not assigned lane, a lane per driver with shuttle and state (On trip / Next / Needs shuttle / Done / Trip not started) (002); Needs attention (003); card and Driver's run popovers, close by ×, Escape, second click (004); drivers with no rides folded (005) | nobody waiting (020); no rides at all (021); a canceled ride is on no board (022) | the 24 h window: 23 h shown, 25 h not, an open request older than 24 h stays (040); the clock and the "<day> 12 AM" label (041); "1 rides" (043, `test.fail`) |
| Boards: By stop | who has no shuttle yet, Needs action rows longest wait first, the three columns of chips (006); All stops, "Show as timeline" with its stat cards and filters, both kept after a reload (007); the List search dims the rest, switching board clears it (008) | "Every request has a driver", "No stop needs you right now", "Everyone has a shuttle." (020); "No open requests", "No rides on this day." (021); a search that matches nothing (022) | 14 riders at one stop: "+N more" / "Show less" (042) |
| Boards: real data | Not assigned and By stop count the New Requests (009); board data = the List's tabs, every driver on the Timeline (010) | — | — |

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
- Changing tab clears every filter and the search text (by design, per the
  app's code). The Completed panel has no drop-off picker.
- ASAP orgs have no date chips (`#olDates` is `display:none`): every tab holds
  the last EXPIREDIN hours. Only the Export dialog can load a date range.
- The Export dialog's date range reads with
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
- Not covered: Share (opens the sidebar share card, which sends links).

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
  Settings currently has two players (the script loads twice; SET-042), so
  positive checks use `.first()`.
- Automatic Driver Assignment is enabled for ASAP since 2026-12-15. It saves on
  click: never click it (it would auto-assign the rider suite's requests).
- Not covered: changing any setting (Operation Hours, capacity, Driver
  Assignment, Rider App toggles), creating a Service Area Schedule, playing the video.

## Late and stale gotchas (Phase 10)

- `page.clock` can't be used on the Dispatch page: after `fastForward` the
  page stops answering (2026-12-16). Ages are set on a card in the page only
  (`ageCardInPage`: its `data-requested`, then a class toggle so the app's
  MutationObserver redraws the badges now instead of at the 30s timer).
- The List view re-renders from the server every 30s, so changing a row's
  `data-created` doesn't stick: List checks use the real requests (the org's
  New Requests are many hours old).
- Unassigned Map cards get a badge only when stale (2 h). "Running late" and
  "Very late" are for assigned rides (Map log cards, List In-progress rows),
  measured against now + the pick-up ETA. There are no assigned rides in the
  org until Phase 3b, so those are covered only by the rule (LATE-001).
- The stale banner prints the rider's phone, and the org's requests have one.
  Tests compare it in the page (`staleTextMatches`) and never print it.
- "Still waiting" is remembered for the page only: after a reload the banner
  asks again (noted on roadmap 50202cdd). LATE-041 relies on that.
- Not covered: the 200-character note limit (the note is skipped silently;
  roadmap 50202cdd), and confirming a reject (Yes) from the banner.

## Driver panel gotchas (Phase 11)

- The route for a picked driver is worked out in the browser from POST
  `web/Ajax/driverApi/v2/distance-matrix` and `web/dashboard/pythonProxy/api/optimized`
  (reads) and Google Directions; the panel reads it from the old
  `#recomendationPopup`. Holding distance-matrix with `page.route` gives the
  "Working out the route…" and (after 15 s) "taking too long · Retry" states.
- Only "Automation Driver" has a shuttle (Automated Shuttle-1). Drivers without
  one can still be picked and dispatched: the org has the driver app.
- The overview shows only with the Map's In-progress or Completed tab (New
  Requests always has an open request). Choosing a tab saves it for the user,
  so those tests are staging-only and put New Requests back.
- Click a driver by their name (`clickDriver`): a click inside their route
  block is ignored by design.
- Known bug, not automated: Retry, then the first slow answer arriving closes
  the panel and un-picks the driver (roadmap ecea55b8; 6 of 7 forced runs, too
  timing-dependent for a stable test).
- Not covered yet: an In-Progress card opening its driver's route, and the
  route list (pick-up / drop-off chips, seats left, late notes). They need a
  dispatch with a driver (Phase 3b).

## Auto-assign gotchas (Phase 12)

- Assign Automatically is off in the test org (on would auto-assign the rider
  suite's requests), so `asapRecommendation` answers `{recommendation: null}`
  and `autoAssignWaiting` answers no entries. The spec mocks both with
  `page.route` in the shapes tms-driver writes (`global/autoRecommend.js`,
  `global/autoAssignRetry.js`) and plays `autoAssignWaiting` socket events
  into `socket2`'s own listener (`AsapAutoAssignPage.socketWaiting`).
- `autoAssignWaiting` is read once, on load: set the mock, then reload.
- The recommendation is cached for 20 s per request, a failed read too.
  Driver ids must be known before the panel opens: `orgDrivers()` reads them
  from `#dispatch_driver` and `ASAP_DRIVERS`.
- Other workers' requests share the page, so count `asapRecommendation` calls
  per request id. Picking a driver with a shuttle sends route POSTs: pick one
  without.
- Known bug, not automatable here: the PHP `autoAssignWaiting` keeps only
  `retryFrom`, `alertAt`, `attention` and `reason`, so after a reload a stopped
  request shows "Needs a driver" instead of "Assign by hand", and a nobody-on-shift
  one "Auto assign pending" instead of "No driver on shift" (roadmap 62445511).
- No alert for requests already in attention on load (by design; improvement
  e2a91fa5). An alert is raised once per request per page load: a request that leaves
  attention and comes back is not alerted again.
## Import gotchas (Phase 13)

- Import is on the List view (IMPORT, `#olImport`). Create sends POST
  `pendingDispatchDriver` per row (Add to queue), then POST `odImportMemory`
  (the header layout and any stops picked for place names, per org). Read-only
  tests abort both with `page.route`; `odImportRead` (the .xlsx reader) is a
  read. The List view also POSTs `dispatchLogsContent` (a refresh) by itself.
- Files are made in memory (`fixtures/asap-import-files.ts`). The .xlsx writer
  uses the app's own `window.OdListExport.zip`. Upload a download under its own
  name: the dialog chooses the reader by the file extension, and a download's
  temp path has none.
- Every `<select>` is a bootstrap-select: `selectOption({ force: true })`.
- The tick boxes are hidden off-screen by `layout.css` (roadmap 0fba1082), so
  `setTick` / `setAll` click them in the page.
- The org's stops (`window.dispatchStops[orgKey].stops`) are an array: stops
  added for IMP-042 are pushed (jQuery's `$.each` skips named keys on an array).
- IMP-050 saves one layout in the org's import memory (header with "QA Ref"),
  the same each run; after the first run it is always "remembered".
- Rider counts are read as 1-2 digits: "100" in a file is "Could not read",
  while 100 typed in the table is "Use 1 to 99".
- Known bugs: blank Excel rows silently drop requests past sheet row 502
  (roadmap 81a90c14, IMP-044); "Try again: 0 requests" with nothing ticked
  (roadmap 3753ab07, IMP-046). Suggestion: confirm before Escape / backdrop
  drops a checked import (roadmap f6665ced).

## Boards gotchas (Phase 14)

- Both boards are drawn in the browser from the JSON in `#olBoardData`. Tests
  replace it with a made-up day built around "now" (`fullDay`,
  `everyoneAssigned`, `emptyDay`) and call `OdBoard.redraw()`. The rides,
  drivers and ids are fake, the stops are the org's.
- The List re-reads the page every 30 s, on socket events, and when it is
  opened, and that replaces `#olBoardData`. `holdListRefresh` aborts those
  re-reads (only the page's own address, fetched by script). Call it before
  `switchToListView`: a re-read started by opening the List can land after
  the made-up day is in.
- Don't click a made-up request's Assign or chip: it would open the driver
  panel for a request the server doesn't know.
- ASAP boards show a rolling 24 h window (`Last 24 hours · since <day> <h>:00`),
  not a calendar day; open requests stay on it however old they are.
- Switching board (List / Timeline / By stop) clears the List search by design.
- Stop mode and stop filter are kept in localStorage (`olbStopMode`,
  `olbStopFilter`) with the board (`odListBoard`); the spec clears them
  before and after each test.
- Known bug: a driver's run with one ride says "1 rides" (roadmap 6228d6f4,
  BOARD-043).
- Not in this phase: the date chooser (none for ASAP since 2026-12-15,
  LIST-007) and Export on every tab (Phase 9, LIST-001 / 010). Planned trips
  (`trips`) are future-booking only and are not on ASAP boards.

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
