# Conventions

How this repo is organized and the patterns every test/page-object change
should follow. Scaffolded from the code that already exists here — when in
doubt, match what the surrounding files do; update this doc in the same PR
if you deliberately deviate.

See also [`app-map.yaml`](app-map.yaml) (feature → URL → page object → spec →
tags) and [`docs/slack-report.md`](docs/slack-report.md) (CI/reporting).

## Folder layout

```
tests/
  auth.setup.ts, auth.teardown.ts   # storageState login/cleanup (see Auth below)
  TMSOnboarding/                    # login, activate account, forgot password, dashboard, profile
  ASAPSettings/
    fixtures/test-data.ts           # ASAP-specific fixtures (org config, tab hashes, test users...)
    *.spec.ts                       # one spec file per settings tab / feature
  FRPickMe/                         # Pick Me in Fixed Route mode only (plan: docs/pickme-test-plan.md)
  ASAPOperationMode/                # On-Demand ASAP operation mode only (see its README.md)
    fixtures/asap-fixtures.ts       # test.extend: page-object fixtures + auto ASAP-mode guard
    fixtures/asap-test-data.ts      # ASAP-mode data (stops, drivers, unique rider names)
    *.spec.ts
pages/
  *.ts                              # TMSOnboarding-era page objects (flat, snake_case files)
  ASAP/
    index.ts                        # barrel export — add new ASAP page objects here
    settings-base.page.ts           # shared tab nav + ensureAuthenticated, extend for new tabs
    *.page.ts                       # one page object per settings tab (kebab-case files)
  ASAPOperationMode/                # page objects for tests/ASAPOperationMode (barrel: index.ts)
  FRPickMe/                         # page objects for tests/FRPickMe (created in Pick Me P0)
constants/index.ts                  # global TIMEOUTS/VIEWPORTS/PATHS/TAGS (see "Two TIMEOUTS objects" below)
utils/test-data.ts                  # TMSOnboarding environment/credential resolution (TEST_DATA)
helpers/                            # cross-cutting utilities (report generation, Slack notify, cookie banner...)
common/                             # legacy utilities (result processing, XML, etc.) — mostly pre-existing, low churn
app-map.yaml                        # feature map (keep in sync with new specs/page objects)
```

Two page-object eras coexist: flat files directly under `pages/` (login,
dashboard, profile, activate account, forgot password, legacy settings) use
snake_case filenames; the newer `pages/ASAP/*.page.ts` set uses kebab-case and
is exported through `pages/ASAP/index.ts`. Follow whichever convention matches
the feature you're extending; default to the `ASAP/` pattern for new settings
tabs.

## Page Object pattern

- One class per page/feature, named `<Feature>Page` (e.g. `OrganizationSettingsPage`).
- Constructor takes `page: Page`, declares every locator as a `readonly Locator` field, built once in the constructor — never re-queried ad hoc inside methods unless it's dynamic (e.g. `getUserRowByEmail(email)`).
- Method naming: `goto()` / `navigateToX()` for navigation, `clickX()` for actions, `getX()` for reading a value, `verifyX()`/`expectX()` for assertions bundled into a helper, `isXEnabled()`/`isXVisible()` for booleans.
- Methods return `Promise<void>` for actions, typed objects for multi-field reads (see `getOrganizationInfo()`, `getUserData()`).
- New ASAP settings-tab page objects extend or compose `SettingsBasePage` (for `navigateToSettings`, `clickTab`, `ensureAuthenticated`) rather than duplicating tab-navigation logic.

## Locator strategy (in priority order)

1. **`getByRole`** (120+ uses) — the default. Use with `{ name: ... }`, and `{ exact: true }` whenever the visible text could be a substring of something else (see gotcha below).
2. **`getByText` / `getByPlaceholder`** when there's no meaningful role.
3. **CSS id/class `page.locator(...)`** when the element has a stable `id` (e.g. `#org_name`, `#editModalManager`) — common here because the app has very few `data-testid` attributes (only 2 occurrences in this whole repo, both in a documented fallback-selector list for the login form).
4. **Never XPath**, and never an auto-generated/positional class. (Zero XPath usage in this repo — keep it that way.)

When a locator can resolve to multiple elements (settings pages especially —
see gotchas below), scope it: `.first()` is a last resort; prefer scoping to
`:visible` or the specific active container so you don't silently read from a
hidden duplicate.

## Tagging

Tags actually in use (grep `tests/**/*.spec.ts` for the current source of truth):

| Tag | Meaning |
|---|---|
| `@smoke` | critical-path, fast, run on every environment incl. production |
| `@regression` | full coverage, not necessarily fast |
| `@prod` | read-only, safe to run against production/preprod (see "Prod-safety" below) |
| `@crud` | mutates data — never add `@prod` to a `@crud` test |
| `@negative` | invalid-input / error-path tests |
| `@edge` | boundary / unusual-input cases: max lengths, special characters, state after reload |
| `@security` | checks that input can't be abused: markup shown as text, forged or missing tokens refused, CSRF (never an exploit, only harmless markers) |
| `@e2e` | multi-step journeys spanning more than one page object |
| `@manager`, `@operator` | which role the test logs in as |
| `@asap`, `@asap-mode`, `@fr-pickme`, `@settings`, `@whatsapp`, `@rbac`, `@profile`, `@reports` | feature-area grouping |
| `@performance` | has a timing assertion |
| `@navigation` | pure nav-flow check |
| `@system`, `@integration` | TMSOnboarding legacy classification |
| `@quarantine` | flaky test parked by the QA agent — **excluded from every run** (`grepInvert` in `playwright.config.ts`); run on purpose with `RUN_QUARANTINE=1 npx playwright test --grep @quarantine` |

`constants/index.ts` also defines a `TAGS` object with `@critical`, `@flaky`,
`@slow`, `@admin`, `@api` — these are **reserved/aspirational**, not yet
applied to any test. Don't assume they're wired into any workflow's `--grep`
filter; check `.github/workflows/*.yml` before relying on a tag to select a
CI run.

### Prod-safety rule
`@prod` means **strictly read-only** — verifies UI/state, navigates, client-side
validation only. It must never create/edit/delete data, submit a real form, or
toggle a persisted setting. The 2026-09 tagging pass removed `@prod` from every
test that failed when actually run against production, and from everything
carrying `@crud`/`@e2e`/`@negative` by default — follow that precedent for any
new test.
A `@negative` test may keep `@prod` only when it can't write by construction,
e.g. the ASAP-FORM tests: the `createFormPage` fixture aborts the submit
request in the browser and every test asserts nothing was sent.

## Test IDs

Numeric/alpha prefixes per feature, kept sequential within a file:

| Prefix | Feature |
|---|---|
| `OS-` | Organization Settings (display) |
| `ORG-EDIT-`, `ORG-E2E-` | Organization edit flow |
| `REP-`, `REP-TAB-` | Reports (Insights) page and its analytics tabs |
| `ASAP-MODE-` | On-Demand ASAP operation mode precondition (Settings > Operation Settings) |
| `ASAP-DASH-` | ASAP Dispatch page (/dashboard): layout, cards, driver panel, search, Map/List, tabs |
| `PM-SET/RID/BELL/MAP/ASG/CRT/DRV/TRIP/LIFE/GRD/API/RBAC/SCH/E2E-` | Pick Me in Fixed Route mode (`tests/FRPickMe`, plan `docs/pickme-test-plan.md` section 2; `PM-SCH` = Route Schedule) |
| `ASAP-FORM-` | ASAP Create New Request form: fields, stops, rider, driver step, validation, Clear (never submitted) |
| `ASAP-DISP-` | ASAP request / dispatch lifecycle on staging (`@crud`): create, notes, reject; driver steps later |
| `ASAP-LIST-` | ASAP Dispatch List view: columns, filters, sort, group, dates, boards, Export (read-only) |
| `ASAP-LOG-` | ASAP dispatch log: log cards, statuses, sort, search, Share Tracking Link card; 050-051 reject a request on staging |
| `ASAP-SET-` | Settings as an ASAP org sees it: tabs shown/hidden, Operation Settings, Operation Hours, Service Area Schedule, Rider App fields, Driver App tutorial (read-only, writes aborted) |
| `NAV-MANAGE-` | "Manage" CTA navigation |
| `SN-`, `SET-NAV-` | Settings left-panel tab navigation |
| `UM-R/C/U/D/P-`, `UM-CRUD-` | User Management: Read/Create/Update/Delete/Password-reset, full lifecycle |
| `RBAC-` | Role-based access |
| `WA-NAV/READ/CRUD-` | WhatsApp settings |
| `PROF-NAV/VIEW/TABS/PWD/VAL-` | Profile page |

TMSOnboarding login/dashboard tests use descriptive titles instead of ID
prefixes ("should display...", "Operator: Login, verify menus..."). Either
style is fine — match whichever the file already uses.

## Fixtures & test data

Three layers — know which one you're reaching for:

- **`constants/index.ts`** — global, environment-independent constants (`TIMEOUTS`, `VIEWPORTS`, `PATHS`, `TAGS`, error/success message strings, selector fallbacks).
- **`utils/test-data.ts`** — `TEST_DATA`, resolved once from `process.env.ENV` (staging/preproduction/production), used by TMSOnboarding specs and `auth.setup.ts`.
- **`tests/ASAPSettings/fixtures/test-data.ts`** — ASAP-specific: `getCredentials(role)`, `getBaseUrl()`, `ASAP_ORG_CONFIG`, `SETTINGS_TAB_HASHES`/`SETTINGS_TAB_NAMES`, `EXISTING_USERS`, `generateTestUser()`, its own `TIMEOUTS`/`PERFORMANCE_THRESHOLDS`.

⚠️ **Two different `TIMEOUTS` objects exist** — `constants/index.ts` uses
UPPERCASE keys (`TIMEOUTS.ACTION`, `.NAVIGATION`, `.TEST_TIMEOUT`...) and is
what `playwright.config.ts` and `auth.setup.ts` use; the ASAPSettings fixtures
file uses lowercase keys (`TIMEOUTS.short`, `.medium`, `.navigation`) for specs
under `tests/ASAPSettings/`. They are **not the same object** — importing the
wrong one is a real, easy mistake. Check the import path, not just the name.

Dynamic test users: `generateTestUser(role)` produces
`test.user.<timestamp>@example.com` — always clean these up (even in a
`finally`/`afterEach`), because leftover accounts from interrupted runs
eventually hit the test org's user limit and make unrelated Create-User tests
fail with no obvious cause.

## Auth / storageState

- `tests/auth.setup.ts` logs in once per environment, saves
  `playwright/.auth/<env>.json`; the `chromium` project depends on `setup`
  and reuses that file. `auth.teardown.ts` deletes it after the run.
- A test that needs to start unauthenticated (login page tests, RBAC tests
  that log in as a specific role) uses `test.use({ storageState: { cookies: [], origins: [] } })`.
- The shared session can expire mid-run (observed ~5–15 min on staging).
  `SettingsBasePage.ensureAuthenticated(baseUrl)` detects a redirect to
  `/login` and transparently re-authenticates — call it (or route through
  `navigateToSettings`, which already does) rather than assuming the session
  is always valid.

## Assertion style

- Prefer Playwright's auto-waiting `expect(locator).toBeVisible()` /
  `.toHaveValue()` / `.toHaveURL()` over manual polling.
- `waitForTimeout` is used sparingly and only for documented, non-deterministic
  UI behavior (e.g. ~300ms after opening a Bootstrap popover, ~400–600ms after
  a toggle's auto-save) — don't add a bare `waitForTimeout` to paper over a
  flaky locator; fix the locator or the wait condition instead.
- Never weaken or delete an assertion to make a test pass. If you believe an
  assertion is checking the wrong thing, say so in the PR description and get
  it reviewed — don't silently loosen it.
- A test whose root cause is a live app bug (not a stale locator) should be
  **left failing** with the bug issue linked in a comment, not skipped —
  unless the whole file/feature is under active, fast-moving development (see
  User Management below), in which case the maintainer may choose to
  `test.describe.skip` the whole suite rather than chase a moving target.

## Known gotchas (read before touching the settings pages)

- **Active-tab signal:** the active settings tab carries no `active` class or
  `aria-expanded`; `aria-controls` is inconsistent across tabs. The only
  reliable signal is the **URL hash matching the tab's `href`**. For the
  hashless default tab (Organization), check its content heading instead.
- **`clickTab` on the heavy settings page:** the sidebar has a custom-scrollbar
  overlay that intercepts real pointer clicks even with `click({force:true})`.
  `settings-base.page.ts` dispatches the tab's own click via
  `tab.evaluate(el => el.click())`, which fires the Bootstrap handler directly.
  Don't regress this to a plain `.click()`.
- **Multiple tabpanels in the DOM:** the settings page renders ~8 tabpanels
  (most hidden). An unscoped `page.getByRole("tabpanel")` is a strict-mode
  violation — scope to the visible one (`.locator("visible=true").first()`).
- **WhatsApp-style toggles** are CSS switches with a `display:none` input —
  click the visible `.toggle-track` sibling, assert with `toBeAttached()` (not
  `toBeVisible()`) on the input itself.
- **Google Maps renders duplicate zoom controls** (one hidden) — scope to
  `:visible` or you'll get a strict-mode violation or click the wrong one.
- **"Manage" CTA / any substring-prone link name:** `getByRole("link", {name:"Manage"})`
  also matches `automated.manager@...` — always pass `exact: true` for short
  link/button names that could be substrings of something else on the page.
- **Organization edit modal:** the edit button opens the modal directly (no
  longer via an intermediate popover link — don't resurrect the old
  `.popover.in a.manager_edit_org` pattern). The empty-fields bug
  ([#19](https://github.com/Dhanbad94/ai-tms-playwright-e2e-tests/issues/19))
  no longer reproduces on staging as of 2026-11-28. **Update reloads the whole
  /setting page**, so the modal only disappears after that heavy reload — wait
  with a page-load budget, not 10s.
- **Tests that edit shared org data must restore to a fixed value**, never to
  "whatever was displayed when the test started". ORG-EDIT-002 used to do
  that, and each failed restore stacked another " QA" onto the test org's name
  ("Automated OD ASAP QA QA QA QA"). Restore to `ASAP_ORG_CONFIG.name`, from a
  freshly loaded page, without letting a restore error hide the test's own.
- **Same-URL reload can fake persistence:** `page.goto()` to the URL you're
  already on lets Chrome restore form-control state, so a checkbox can look
  saved when nothing reached the server (this happened with the Escalations
  toggles). To prove a setting persisted, visit another page first or read
  it in a fresh browser context.
- **Escalations vs. WhatsApp toggles differ:** WhatsApp toggles auto-save and
  use a `+ .toggle-track` sibling; Escalations toggles save nothing on their
  own and use a `<label for="...">`. Both hide the `<input>` (display:none).
- **Real-time notification settings (Escalations, WhatsApp):** scope is
  limited to the enable/disable controls (agreed with the owner). Don't
  automate saving complete rules; they can call/SMS real people.

## CI / environments

- `ENV` env var selects `staging | preproduction | production` everywhere
  (config, fixtures, auth). Credentials follow `<PREFIX>_<ROLE>_EMAIL/PASSWORD`.
- Run tests with `ENV=<env> npx playwright test --project=chromium --grep <tag>`.
  `./run-tests -e <env> -f <filter> --bc` also exists but has **no tag option**,
  and without `--bc` it adds firefox/webkit projects this config doesn't define.
  `package.json` has `test:smoke`, `test:staging`, etc. for common combinations.
- The AI QA agent runs as `.github/workflows/qa-agent.yml` (report-only,
  Mon/Wed/Fri + on demand); its prompt is `docs/QA_AGENT_PROMPT.md`.
- `typecheck.yml` runs `npm run typecheck` (`tsc --noEmit`) on every PR: keep it
  at zero errors. `prune-gh-pages.yml` keeps the newest 60 dashboards on Pages.
- GitHub Actions: `playwright.yml` (push/PR), `scheduled-staging.yml` (full
  suite), `scheduled-preprod.yml` / `scheduled-production.yml` (**`@prod`
  only — read-only**), `scheduled-full.yml` (weekly, chromium-only). Every
  workflow publishes a custom dashboard (`helpers/generate-report.ts`) and a
  Slack summary (`helpers/slack-notify.py`, the rider repo's design: verdict from
  the failed count, per-area counts, a "View Report Results" CTA that never
  dead-links) — see `docs/slack-report.md`.
- **Staging can't take much parallel load.** CI runs against staging use 2 workers
  (`playwright.config.ts`; `PW_WORKERS` overrides), and every test job first runs
  `.github/scripts/wait_for_env_turn.sh`, which waits until no earlier run is
  testing the same environment, so runs queue first-come-first-served instead
  of overlapping, and nothing gets cancelled. Don't add an environment-wide
  `concurrency:` group: GitHub keeps only one pending run per group and cancels
  the rest. A new workflow that tests an environment needs that wait step,
  `actions: read`, and an entry in the script. (Measured 2026-11-29: login
  page 1.7s idle, 2.9s median with 2 workers, 6.4s with 4, 10-24s with two
  overlapping runs.)
- **Never point any of this at production with a mutating test.** The prod/
  preprod scheduled workflows enforce `--grep @prod`; don't bypass that when
  running manually against those URLs.

## Git / PR workflow

- Work on a feature/fix branch, never commit straight to `main`.
- Commit messages: imperative summary line, body explaining *why*, ending with
  a `Co-Authored-By: Claude …` trailer when AI-assisted.
- Before pushing: `npx tsc --noEmit` must be clean, and any test you
  touched/added should be run against staging (not just type-checked) with
  evidence pasted into the PR description.

## Open gaps (fill in as these become available)

- `{{APP_REPO}}` is not available to automation yet — `app-map.yaml`'s
  `app_code_path` fields are all `unknown`. Diff-based impact analysis can't
  run until this exists.
- No second test organization exists — cross-org data-leak checks aren't
  automatable yet.
- `settings_driver_app` has a page object but zero test coverage — a good
  first target for new test authoring.
