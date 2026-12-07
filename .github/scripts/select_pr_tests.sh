#!/usr/bin/env bash
# Pick the tests a pull request needs, from its changed files (one per line on stdin).
#
#   select_pr_tests.sh < changed-files.txt
#
# Prints two lines for $GITHUB_OUTPUT:
#   run=true|false
#   args=<extra arguments for `npx playwright test --project=chromium`>
# and a human summary on stderr.
#
# Why: the full suite on every PR took up to 3 h 15 min of runner time per run
# (the staging queue wait is billed too) and used ~80% of the account's
# Actions minutes in early December 2026. The full suite still runs on the
# schedules (scheduled-staging.yml, scheduled-full.yml); a PR runs only:
#   - the whole folder of every test suite it touches (tests/<Suite>/ or the
#     page objects only that suite uses);
#   - @smoke across all suites when it changes shared code (config, fixtures,
#     helpers, utils, constants, package files, auth setup, ...);
#   - nothing when it changes only docs, workflows or Pick Me (tests/FRPickMe
#     needs secrets the PR run doesn't get; it has scheduled-pickme-staging.yml).
# Typecheck (typecheck.yml) still runs on every PR.
set -euo pipefail

declare -A suites=()
shared=""
ignored=0

while IFS= read -r f; do
  [ -z "$f" ] && continue
  case "$f" in
    docs/*|*.md|.github/*|agent-runs/*|app-map.yaml|.gitignore|tsconfig.json|.env.example)
      ignored=$((ignored + 1)) ;;
    tests/FRPickMe/*|pages/FRPickMe/*)
      ignored=$((ignored + 1)) ;;
    tests/ASAPOperationMode/*|pages/ASAPOperationMode/*) suites[ASAPOperationMode]=1 ;;
    tests/ASAPSettings/*|pages/ASAP/*)                   suites[ASAPSettings]=1 ;;
    tests/TMSOnboarding/*)                               suites[TMSOnboarding]=1 ;;
    pages/login_page.ts)                                 suites[TMSOnboarding]=1; suites[ASAPSettings]=1 ;;
    pages/*/*)                                           shared="${shared:-$f}" ;;
    pages/*.ts)                                          suites[TMSOnboarding]=1 ;;
    *)                                                   shared="${shared:-$f}" ;;
  esac
done

if [ -n "$shared" ]; then
  echo "run=true"
  echo "args=--grep @smoke"
  echo "Shared code changed (first: $shared): @smoke across all suites." >&2
elif [ "${#suites[@]}" -gt 0 ]; then
  args=""
  for s in $(printf '%s\n' "${!suites[@]}" | sort); do args="$args tests/$s/"; done
  echo "run=true"
  echo "args=${args# }"
  echo "Suites changed:${args}" >&2
else
  echo "run=false"
  echo "args="
  echo "Only docs / workflows / Pick Me changed ($ignored file(s)): no browser tests on this PR." >&2
fi
