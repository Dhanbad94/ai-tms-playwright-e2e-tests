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
| 0 | `operation-mode.spec.ts` | ASAP-MODE-001..002 |
| 1 | `asap-dashboard.spec.ts` | ASAP-DASH-001..008 (`@prod`), ASAP-DASH-009..012 (tab switching, staging) |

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

## Run

```bash
npx playwright test tests/ASAPOperationMode                 # staging (default ENV)
ENV=preproduction npx playwright test tests/ASAPOperationMode --grep @prod
```
