# GitHub Workflows Documentation

This directory contains all automated CI/CD workflows for the AI TMS Playwright E2E Tests project.

## Overview

| Workflow | Trigger | Purpose | Schedule |
|----------|---------|---------|----------|
| [playwright.yml](#playwrightyml) | Push to main, PR, Manual | Tests what a PR changed (smoke on push to main) | On push/PR to main |
| [scheduled-staging.yml](#scheduled-stagingyml) | Scheduled, Manual | Automated testing on staging environment | Smoke Mon–Fri 06:07 UTC (11:37 IST), Regression Tue/Thu 08:37 UTC (14:07 IST) |
| [scheduled-pickme-staging.yml](#scheduled-pickme-stagingyml) | Scheduled, Manual | Pick Me (Fixed Route) on staging, one worker, no retries | Tue/Thu 11:37 UTC (17:07 IST) |
| [scheduled-full.yml](#scheduled-fullyml) | Scheduled, Manual | Full multi-browser test suite | Saturday 06:07 UTC (11:37 IST) |
| [scheduled-production.yml](#scheduled-productionyml) | Scheduled, Manual | Production health checks (read-only @prod only) | Daily 00:07 UTC (05:37 IST), US night hours only |
| [scheduled-preprod.yml](#scheduled-prepprepd.ymlyml) | Scheduled, Manual | Pre-production validation | Mon–Fri 07:52 UTC (13:22 IST) |
| [update-version.yml](#update-versionyml) | Manual dispatch | Automates version bumping in package files | On demand |
| [qa-agent.yml](#qa-agentyml) | Scheduled, Manual | AI QA agent (report-only): runs impacted tests, triages failures, posts to Slack | Mon/Wed/Fri 10:37 UTC (16:07 IST, staging) |
| [typecheck.yml](#typecheckyml) | PR, push to main, Manual | `tsc --noEmit` gate (Playwright's esbuild doesn't type-check) | On every PR |
| [prune-gh-pages.yml](#prune-gh-pagesyml) | Scheduled, Manual | Keeps only the newest N per-run dashboards on gh-pages (default 60) | Sunday 03:00 UTC |

---

## Detailed Workflow Descriptions

### playwright.yml
**Purpose**: Validates Playwright tests on every PR and push to main
- **Triggers**: 
  - Push to `main` branch
  - Pull requests to `main` branch
  - Manual dispatch with environment/test type selection
- **What it does** (chromium only; the `select` job decides, `.github/scripts/select_pr_tests.sh`):
  - **Pull request**: the whole folder of each test suite the PR touches; `@smoke` across all suites when shared code changes (config, fixtures, helpers, utils, constants, package files, auth setup); **no browser tests** when only docs, workflows or Pick Me change (Pick Me runs in `scheduled-pickme-staging.yml`). Typecheck still runs on every PR.
  - **Push to main**: `@smoke`. The full suite runs on the schedules.
  - **Manual run**: everything, or the chosen `test_type` tag, on the chosen environment
  - Generates test reports
  - Why: the full suite on every PR took up to 3 h 15 min of runner time per run and used most of the account's Actions minutes (December 2026)
- **Configuration**: 
  - `environment`: staging, preproduction, production (default: staging)
  - `test_type`: all, smoke, regression, critical (default: all)

---

### scheduled-staging.yml
**Purpose**: Automated testing on staging environment
- **Schedule**:
  - **Smoke tests**: Monday-Friday at 06:07 UTC (11:37 IST)
  - **Regression tests**: Tuesday & Thursday at 08:37 UTC (14:07 IST), chosen by which cron fired
- **Features**:
  - Secret verification before running tests
  - Slack notifications on failure
  - Test result uploads to test management system
  - Supports multiple test suites: ASAPSettings, TMSOnboarding
- **Configuration**:
  - `test_type`: smoke, regression, critical, all (default: smoke)
  - `test_suite`: all, ASAPSettings, TMSOnboarding (default: all)
- **Manual Trigger**: Yes, allows override of test type and suite

---

### scheduled-pickme-staging.yml
**Purpose**: Pick Me (Fixed Route mode) tests on staging, org AUTOFR (`tests/FRPickMe`)
- **Schedule**: Tuesday & Thursday at 11:37 UTC (17:07 IST, inside route 2499's Pick Me hours); outside them the live tests skip with the API's reason
- **Why its own workflow**: the live tests create real Pick Me requests with the team's test phone (the rider API texts it, ~20 messages a run) and log the automation drivers in, so they run alone, one worker, no retries
- **Secrets**: `STAGING_PICKME_MANAGER_EMAIL/PASSWORD`, `STAGING_PICKME_OPERATOR_EMAIL/PASSWORD`, `STAGING_PICKME_DRIVER1/2_PASSCODE`, `STAGING_DRIVER_API_BASIC_USER/PASS`; skipped when they are missing
- **Queue**: waits behind earlier operator, rider and driver app test runs (`wait_for_env_turn.sh`)
- **Manual Trigger**: Yes (Actions → Scheduled Tests - Pick Me (Staging) → Run workflow). Optional `spec` input: spec files or a folder under `tests/FRPickMe` (default: the whole folder), e.g. `tests/FRPickMe/pickme-driver-accept.spec.ts` to run one spec with the CI secrets and no texts. Scheduled runs always run the whole folder.

---

### scheduled-full.yml
**Purpose**: Comprehensive multi-browser testing on staging
- **Schedule**: Saturday at 06:07 UTC (11:37 IST)
- **Browsers**: Chromium, Firefox, WebKit (parallel execution)
- **What it does**:
  - Full cross-browser validation
  - Tests against multiple environments (staging/preproduction)
  - Parallel job execution for faster results
- **Configuration**:
  - `environment`: staging, preproduction (default: staging)
  - `browsers`: all, chromium, firefox, webkit (default: all)
  - `test_suite`: all, ASAPSettings, TMSOnboarding (default: all)

---

### scheduled-production.yml
**Purpose**: Production health checks (read-only, non-destructive tests only)
- **Schedule**:
  - **Daily** at 00:07 UTC (05:37 IST) — read-only `@prod` health check. GitHub starts it 5–9 h late, which lands it overnight ET
  - Skipped (manual runs too) unless it is 00:00–04:59 US Eastern (`.github/scripts/us_night_window.sh`); runs with `PW_WORKERS=1`
- **⚠️ Safety Features**:
  - Manual runs require confirmation (`CONFIRM` string)
  - Execution is always restricted to read-only `@prod`-tagged tests (`--grep @prod`)
  - Non-destructive operations only
  - Triggers critical alerts on failure
  - Tests against production environment
- **Configuration**:
  - `test_type`: smoke, regression, critical (default: smoke)
  - `test_suite`: all, ASAPSettings, TMSOnboarding (default: all)
  - `confirm_production`: Must type "CONFIRM" to execute

---

### scheduled-preprod.yml
**Purpose**: Pre-production environment validation
- **Schedule**: Monday–Friday at 07:52 UTC (13:22 IST; overnight ET) — full suite
- **Supports**: All test types and suites
- **Use case**: Validate changes before production deployment

---

### update-version.yml
**Purpose**: Automates semantic version bumping
- **Trigger**: Manual dispatch only (`workflow_dispatch`)
- **What it does**:
  - Bumps version in `package.json` and `package-lock.json`
  - Creates feature branch with version tag
  - Opens pull request for review
  - Creates GitHub Release (when run from `main` branch)
- **Version Bump Options**:
  - `major`: Increments major version (e.g., 1.0.0 → 2.0.0)
  - `minor`: Increments minor version (e.g., 1.0.0 → 1.1.0)
  - `patch`: Increments patch version (e.g., 1.0.0 → 1.0.1)

---

### qa-agent.yml
**Purpose**: Runs the AI QA agent from `docs/QA_AGENT_PROMPT.md` with Claude Code in headless mode
- **Trigger**: Mon/Wed/Fri 10:37 UTC (16:07 IST, staging), or manual dispatch — choose `staging` or `preproduction` (production is refused)
- **Across runs**: reads the previous successful run's saved result to compare build stamps, and (with the app source) diffs the deployed branch since that run
- **Report-only**: read-only job token; the agent can only read files and run `npx playwright test`. It opens no PRs or issues and edits nothing.
- **What it does**: runs `@smoke` (plus impacted tags when a diff is available; `@prod` only on preproduction), classifies every failure, posts a Slack summary, and uploads the result JSON, the final answer, a tool-call timeline (`.tools.md`, incl. refused calls) and the full redacted transcript (`.jsonl`) as an artifact. The run goes red if the agent returns no result.
- **Required secret**: `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`; uses the Claude subscription, no API billing)
- **Optional**: repo variable `APP_REPO` + secret `APP_REPO_DEPLOY_KEY` (preferred) or `APP_REPO_READ_TOKEN` for diff-driven impact mapping; without them, or if checkout fails, the run is in no-diff mode

---

### typecheck.yml
**Purpose**: Fast TypeScript gate — `npm run typecheck` (`tsc --noEmit`). Playwright runs tests through esbuild, which strips types without checking them.
- **Trigger**: every pull request, pushes to `main`, manual

---

### prune-gh-pages.yml
**Purpose**: Keeps the gh-pages branch from growing forever (the test workflows publish one dashboard folder per run with `keep_files: true`).
- **Trigger**: Sundays 03:00 UTC, or manual with a `keep` count (default 60)
- **What it does**: deletes all but the newest N numeric run folders and pushes the result

---

### No overlapping test runs (operator, rider, driver app)
Staging slows sharply under load (login page 1.7s idle, 2.9s median with 2 workers, 6.4s with 4, 10–24s with two overlapping runs), and the three suites share the staging orgs, routes 2499/2500 and drivers 3656/3657. Since 2026-12-11, **no two test runs of the operator, rider and driver app suites overlap, on any environment**. Two things keep them apart:

**1. One timetable** for the three repos (each repo sets its own crons to it). Minutes are off :00 / :30, where GitHub's scheduler is busiest. Each slot leaves the longest recent run plus about 15 minutes.

| IST | UTC cron | Days | Run (longest recent) |
|---|---|---|---|
| 05:37 | `7 0` | daily | Operator Production (US night hours only) |
| 11:37 | `7 6` | Mon–Fri | Operator Staging smoke (15m) |
| 12:07 | `37 6` | Mon/Wed/Fri | Rider Staging (62m) |
| 12:07 | `37 6` | Tue/Thu | Driver Staging (25m) |
| 13:22 | `52 7` | Mon–Fri | Operator Preprod (30m) |
| 14:07 | `37 8` | Mon/Wed/Fri | Rider Preprod (35m) |
| 14:07 | `37 8` | Tue/Thu | Operator Staging regression (15m) |
| 14:52 | `22 9` | Mon/Wed/Fri | Rider Production (16m) |
| 15:22 | `52 9` | Wed / Fri | Driver Preprod (Wed) / Driver Production (Fri) |
| 15:37 | `7 10` | Tue/Thu | Driver Pick Me Staging (10m) |
| 16:07 | `37 10` | Mon/Wed/Fri | Operator QA agent |
| 16:37 | `7 11` | Mon/Wed/Fri | Rider QA agent |
| 17:07 | `37 11` | Tue/Thu | Operator Pick Me Staging (45m), inside Pick Me hours |
| 17:07 | `37 11` | Wed | Rider Staging, 2nd run |
| 18:22 | `52 12` | Wed | Rider Preprod, 2nd run |
| 21:40 | `10 16` | Mon–Fri | Operator Pick Me Expiry (5m), needs the evening |
| Sat 11:37 | `7 6` | Sat | Operator Full multi-browser suite (180m) |

**2. A shared queue**, because GitHub starts scheduled runs on these repos 10–17 hours late (measured 2026-12-11), so the cron times alone can't keep runs apart. Every test job (`playwright.yml`, `scheduled-staging.yml`, `scheduled-pickme-staging.yml`, `scheduled-pickme-expiry.yml`, `scheduled-full.yml`, `scheduled-preprod.yml`, `scheduled-production.yml`, `qa-agent.yml`) starts its test step with **`.github/scripts/wait_for_env_turn.sh <env>`**. It waits while any earlier unfinished test run exists, in this repo or in the rider (`Rider Tests …`, `QA Agent`) and driver (`Driver App …`, and `CI`, its PR/push emulator smoke) repos: a first-come-first-served queue. Those repos are public, so the job's own `GITHUB_TOKEN` can list their runs. The job log shows "waiting for earlier test runs" with links.

- **Nothing is cancelled.** This replaced the shared `e2e-staging` concurrency group (PR #34), which kept only one pending run and cancelled the rest.
- **The other repos** run their own copy of the queue, so a run there also waits for ours.
- **Matrix legs** of one `scheduled-full.yml` run don't wait for each other.
- **A re-run** queues behind the runs already waiting.
- **Limits:** the wait gives up after 90 minutes and starts anyway, with a warning. If the API fails for this repo, it doesn't wait at all; if it fails for another repo, that repo counts as idle for that check. Job timeouts include those 90 minutes.
- **Old rule:** `QUEUE_SCOPE=env` waits only for this repo's runs on the same environment.
- **Stale PR runs:** a new push to a PR cancels that PR's older `playwright.yml` run.

---

## Running Workflows Manually

### Via GitHub UI
1. Go to **Actions** tab in the repository
2. Select the workflow you want to run
3. Click **Run workflow** button
4. Select input parameters (if applicable)
5. Click **Run workflow** to execute

### Via GitHub CLI
```bash
# List available workflows
gh workflow list

# Run a specific workflow
gh workflow run playwright.yml -f test_type=smoke

# Run version update workflow
gh workflow run update-version.yml -f version_bump=minor
```

---

## Environment Configuration

Workflows rely on GitHub Secrets for credentials:
- `STAGING_USER_EMAIL`: Staging environment user
- `STAGING_USER_PASSWORD`: Staging environment password
- `PREPROD_USER_EMAIL`: Pre-prod environment user
- `PREPROD_USER_PASSWORD`: Pre-prod environment password
- `PROD_USER_EMAIL`: Production user (read-only)
- `PROD_USER_PASSWORD`: Production password (read-only)
- `SLACK_WEBHOOK_URL`: Slack notifications
- `TEST_RAIL_API_KEY`: TestRail integration (optional)

---

## Test Results & Reports

All workflows generate:
- **Playwright Reports**: HTML test reports with traces
- **JUnit XML**: Test result exports for CI integration
- **Slack Notifications**: Failure alerts to team channels
- **TestRail Sync**: Automatic test result uploads (when configured)

---

## Best Practices

1. **Always use environment selectors** when running tests across different environments
2. **Production tests should be read-only** — never run destructive operations
3. **Monitor scheduled runs** — check Slack notifications and test dashboards
4. **Review PRs from version workflows** before merging
5. **Keep secrets up-to-date** — rotate credentials regularly
6. **Use test type filters** for faster CI/CD on PRs (smoke tests recommended)

---

## Troubleshooting

### Tests failing in workflow but passing locally
- Check GitHub Secrets are set correctly
- Verify environment URLs are accessible
- Ensure test data is available in the target environment

### Workflow not triggering on schedule
- Verify cron syntax is correct
- Check branch protection rules don't block workflow
- Ensure workflow file is committed to the main branch

### Manual dispatch not showing input options
- Refresh GitHub Actions page
- Confirm workflow file syntax is valid (use `yamllint` to validate)

---

## Related Files
- [Main README](../README.md) — Project overview and setup
- [Playwright Config](../playwright.config.ts) — Test configuration
- [Test Data](../test-data.json) — Test fixtures and data
