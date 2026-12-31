# Slack Test Report + "View Report Results" CTA

Posts the custom **Test Dashboard** summary to Slack with a **View Report Results**
button that opens the full HTML dashboard.

## Pieces

| File | Role |
|---|---|
| [`helpers/generate-report.ts`](../helpers/generate-report.ts) | Reads `test-results.json` → writes `dashboard-report.html` (the dashboard) + `report-summary.json` (metrics, the single source of truth). |
| [`helpers/parse-stats.py`](../helpers/parse-stats.py) | Reads `test-results.json` → one `areas=Area:passed:failed:flaky;…` line (areas = the folders under `tests/`). |
| [`helpers/slack-notify.py`](../helpers/slack-notify.py) | Posts the Slack message in the **rider repo's design** (every workflow uses it; plain Python, no npm install). |

## The message (rider repo design, since 2026-12-08)

Same rules as `ai-tms-riderapp-playwright-e2e-tests` (`rider-staging.yml`, "Send Slack notification"):

- **Passed / failed comes from the failed-test count, not the job result.** Passed only when `FAILED` is a whole number equal to 0 and the run wasn't cancelled. A non-test step failing (e.g. the Pages publish losing a push race) can't turn an all-passed run red; missing results, a crash or cancellation always show as failed.
- **One attachment:** header `✅ <Title> Tests Passed` / `❌ <Title> Tests Failed` (green `#36a64f` / red `#dc3545`); fields *Environment*, *Test Type*, *Total*, *Duration*, *Passed \| Failed*, *Flaky*, then one per area (`*Pick Me:* 100 ✅  15 ❌  0 ⚠️`; the rider repo splits ASAP vs Future Booking); the **View Report Results** button.
- **The dashboard's count cards are clickable** (as in the rider repo): Total / Passed / Failed / Skipped / Passed on Retry / Retried filter the test table, matching filter chips sit above it, and a search box filters by test name. The Slack fields themselves are plain text, as in the rider repo's message; the button is the one link.
- **The button never dead-links:** the per-run Pages URL is polled (18 × 10 s) before posting; if it isn't live yet the button links the Actions run page.
- **The Pages publish step is `continue-on-error`:** the report is a side artifact, not the verdict.

## Local usage

```bash
npm run report:dashboard   # build dashboard-report.html + report-summary.json
npm run notify:slack       # post to Slack (DRY-RUN prints the payload if no webhook; pass the counts as env)
npm run report:notify      # dashboard, area counts, then the post from report-summary.json
```

Environment variables (see the script's header for all of them):

| Var | Purpose |
|---|---|
| `SLACK_WEBHOOK_URL` | Incoming-webhook URL. **Unset → dry-run** (prints the payload). |
| `TITLE`, `ENVIRONMENT`, `TEST_TYPE`, `RESULT` | Header subject, fields, and the job result (only `cancelled` matters for the verdict). |
| `TOTAL`, `PASSED`, `FAILED`, `FLAKY`, `DURATION`, `AREAS` | The counts; or `SUMMARY_FILE` (report-summary.json) and `AREAS_FILE`. |
| `REPORT_URL`, `RUN_URL` | Per-run dashboard (polled) and the Actions run page (fallback). |

## CI wiring

The CTA is live in **all five** workflows (`playwright.yml` + the four
`scheduled-*`). Each run: builds the dashboard → **publishes it to a per-run
`gh-pages` folder** → posts to Slack with a **View Report Results** button that
opens *that run's* rendered report.

```
generate-report.ts
 → Stage:   dashboard-report.html → public/index.html + public/dashboard-report.html (+ playwright-report/ for drill-down)
 → Publish: peaceiris/actions-gh-pages@v4   publish_dir: ./public   destination_dir: ${{ github.run_id }}   keep_files: true
 → Resolve: report_url = https://<owner>.github.io/<repo>/<run_id>/dashboard-report.html   (else → Actions run)
 → Notify:  Slack card, "View Report Results" → report_url
```

Why `peaceiris/actions-gh-pages` (and not `actions/deploy-pages`):
- **Per-run permanent URLs** (`destination_dir: <run_id>` + `keep_files: true`) — every message links to its own run, no "latest-only" overwrite.
- **No `github-pages` environment** — it pushes to a `gh-pages` branch with just `contents: write` + `GITHUB_TOKEN`, so there's no environment linter error.

| Workflow | Slack body |
|---|---|
| `playwright.yml`, `scheduled-staging/preprod/production`, `scheduled-pickme-staging/expiry` | `helpers/slack-notify.py`; the test job adds the `areas` output (`helpers/parse-stats.py`), the notify job checks out `helpers/` only |
| `scheduled-full.yml` | `helpers/slack-notify.py` with `SUMMARY_FILE` / `AREAS_FILE` from the chromium job's artifact (`report-areas.txt` holds counts only) |

### One-time setup
**Settings → Pages → Source: Deploy from a branch → `gh-pages` / `/ (root)`.**
The `peaceiris` action creates/pushes the `gh-pages` branch on the first run.
Until Pages is enabled the CTA falls back to the Actions run page (never
dead-links). If your org restricts Actions, allowlist `peaceiris/actions-gh-pages`.

`helpers/notify-slack.ts` (the earlier TypeScript notifier) was removed on 2026-12-08: `slack-notify.py` replaces it everywhere, including `npm run notify:slack`.
