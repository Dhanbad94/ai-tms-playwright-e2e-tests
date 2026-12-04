# Pick Me (Fixed Route mode)

Specs for Pick Me in Fixed Route (FR) orgs: riders ask to be picked up at an
on-demand stop of a fixed route, and an operator or driver serves the request.
The full plan (feature inventory, positive / negative / edge case matrix,
phases, test data, known bugs) is in
[docs/pickme-test-plan.md](../../docs/pickme-test-plan.md).

**Status:** P0 (discovery + foundation, read-only) done on 2026-12-04. The
test org has no routes, stops, drivers or shuttles yet, and its dashboard has
the Pick Me UI off, so P1+ waits for the test data below.

## Rules for this folder

- Every Pick Me task lives here and in `pages/FRPickMe/`, never in the
  ASAP or Settings folders.
- Import `test`/`expect` from `./fixtures/pickme-fixtures`, not from
  `@playwright/test` (see Fixtures below).
- One phase per PR (plan section 3). Each phase covers positive, negative and
  edge cases.
- Tag `@fr-pickme`; test IDs `PM-<AREA>-NNN` (plan section 2). IDs past the
  plan's last number in an area are additions (P0 added PM-SET-010/011,
  PM-BELL-012, PM-API-008/009).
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
| Org | Automated FR Org, tracking ID `AUTOFR`, timezone Asia/Kolkata |
| Mode | Fixed Route ("Current"); On-Demand locked for the Manager ("Admin controlled") |
| Legacy Pick Me org | No (`metaData.pickme_legacy = false`) |
| Users | 1 Manager, 1 Operator. No drivers |
| Routes / stops / schedules | None ("No Routes Available", Route Schedule "No Route Added") |
| Shuttles | None ("No Shuttle Found") |
| Pick Me settings page | Enabled / Any time / Driver Self-Assignment (the defaults: the keys look unsaved) · "0 stops · 0 routes" |
| Dashboard Pick Me UI | **Off**: no bell, no Pick Me scripts (`pickme_on` needs `pickup_request = 1` or `pickme_enabled` saved as `'1'`) |
| Pick Me endpoints | `pickmeRequests` / `pickmeCreateOptions` / `pickmeShuttle` answer (empty data); signed out they redirect (307) to `/login` |
| Operator | Live tracking, Replay, Reports in the menu; `/setting` redirects to `/dashboard` |

`pickme-drivers` and `pickme-action` (driver server) were **not** reached: the
UI only calls them from a pending request's Assign panel, and there are no
requests (nor routes to create one on). They are POSTs, so P0 did not call
them directly.

## Fixtures

`fixtures/pickme-fixtures.ts`:

- `pickmeRole` option (`"manager"` default, `"operator"`, `"none"`): which
  storage state the page uses. Pick Me has its own files,
  `playwright/.auth/<env>-pickme-<role>.json`, written by
  `fixtures/pickme-auth.ts` (one login at a time across workers, reused for
  20 min). It never touches `playwright/.auth/<env>.json` (ASAP org).
- `pickmeRequired` option (default `true`): the test needs the dashboard's Pick
  Me UI. Settings / roles / endpoint tests set it to `false`.
- `requireFrPickme` (auto): skips when the Pick Me credentials aren't set for
  the environment, or the org isn't Fixed Route; skips `pickmeRequired` tests
  when Pick Me is off or the org is legacy. **Fails** when the mode can't be
  read (page error, timeout, flags missing). Same design as the ASAP guard.
- `appWrites`: read-only tests call `appWrites.reset()` before their actions
  and `appWrites.expectNone()` after. Any non-GET/HEAD request or uncaught page
  error fails the test. Background calls (`BACKGROUND_REQUESTS`), requests sent
  from iframes (Rider App preview on Settings), headless Chromium's WebGL error
  ("Could not find a 3d context") and `KNOWN_APP_ERRORS` are ignored.
- `frSettingsPage`, `frDashboardPage`, `pickmeApi` (page objects in
  `pages/FRPickMe/`).

Credentials: `<PREFIX>_PICKME_MANAGER_EMAIL/PASSWORD` and
`<PREFIX>_PICKME_OPERATOR_EMAIL/PASSWORD` (only `STAGING_` exists). Never the
ASAP org's `<PREFIX>_MANAGER_*`. Without them the folder skips.

## Status

| Phase | Spec | Tests |
|---|---|---|
| P0 | `pickme-foundation.spec.ts` | PM-SET-001/004/010/011, PM-RBAC-001/002/003, PM-BELL-005/012, PM-API-001/003/005/008/009 (all `@prod`, read-only) |

Last run (staging, 2026-12-04, 2 workers, no retries): 13 passed, 1 skipped
(PM-BELL-012: Pick Me UI off for the org), 5.8 min.

| Area | Positive | Negative | Edge |
|---|---|---|---|
| Settings | sections + values (SET-001) | mode locked, click changes nothing (SET-004) | stops pill wording / chips (SET-010), same values after another page (SET-011) |
| Roles | Manager menu + flags (RBAC-001), Operator sees the same data (API-008) | Operator: no Settings (RBAC-002), signed out (RBAC-003) | — |
| Dashboard | bell opens Active / History (BELL-012, needs Pick Me on) | no bell / scripts / create while off (BELL-005) | — |
| Endpoints | requests shape (API-001), create options (API-005) | unknown / missing vin (API-003), non-AJAX, route 0 (API-009) | `org_key` query ignored (API-001) |

## Test data needed before P1 (proposal, nothing created yet)

Each item is created by the Pick Me **Manager** in the UI unless noted, named
with the `QA-PM-` prefix.

| # | What | Proposed names | Where | Side effects / limits (TMSLive source) |
|---|---|---|---|---|
| 1 | Pick Me UI on for the dashboard | — | Admin: Admin features "Pickup Request" (`pickup_request = 1`), **or** Manager: Operation Settings switch off → on, which saves `pickme_enabled = 1` | Settings save only; no SMS / email. The Manager path is two saves |
| 2 | 6 stops | `QA-PM Stop A1`, `A2` (on-demand), `A3` (standard); `QA-PM Stop B1`, `B2` (on-demand), `B3` (standard) | Stops > ADD STOP | None found |
| 3 | 2 FR routes | `QA-PM Route Scheduled` (A1, A2, A3), `QA-PM Route Unscheduled` (B1, B2, B3) | Routes > CREATE ROUTE; stop type "On-Demand" in the route editor = `rs_type 2` | None found. Routes are limited by the free route colours ("Maximum route limit reached") |
| 4 | Route Schedule for the first route only | trips across the day | Settings > Route Schedule | None found (no SMS / mail in `Fr_Schedule`) |
| 5 | 3 drivers | `QA-PM Driver One` (shuttle), `QA-PM Driver Two` (small shuttle), `QA-PM Driver Three` (no shuttle) | Settings > User Management > ADD USER, role Driver | **Sends an SMS (or WhatsApp) welcome to the driver's phone** (`Ajax::AddUser` → `sendMobileSms`); no email. Needs safe phone numbers |
| 6 | 2 shuttles | `QA-PM Shuttle 12` (12 seats), `QA-PM Shuttle 2` (2 seats) | Dashboard shuttle list "+ Add" | Licence: Add is only offered while shuttles < `max_digital_shuttle` (admin setting), else "Shuttle Limit Reached". Today "+ Add" is offered (room for at least one; the limit itself isn't shown to a Manager). Uses licence seats |
| 7 | Driver → shuttle assignment | One → Shuttle 12, Two → Shuttle 2 | Dashboard / driver settings | None found |

Also needed from the team: driver API credentials (P9), a safe phone number
for rider / operator create SMS (P3/P4), the rider web URL and route link
(P7), and the dev confirmations in plan section 4 (`pickme-drivers`,
`pickme-action`, expiry sweep, rider cancel, `pick-me-availability`, settings
enforcement, `created_by`, `PICKME_OPERATOR_SECRET`).

## Findings to confirm with the developers (2026-12-04, staging)

- **Settings say Enabled, the dashboard says off.** With no saved
  `pickme_enabled`, Operation Settings shows "Pick Me Requests: Enabled"
  (OPERATION-SETTINGS.md: a missing key means the default, `1`), but the
  dashboard turns the Pick Me UI on only for `pickup_request = 1` or
  `pickme_enabled === '1'`, so a Manager sees "Enabled" and no bell. Not
  asserted until the intended behaviour is confirmed.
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

## Run

```bash
# staging only; --no-deps skips tests/auth.setup.ts (ASAP org login), which Pick Me doesn't use
npx playwright test tests/FRPickMe --project=chromium --no-deps
```
