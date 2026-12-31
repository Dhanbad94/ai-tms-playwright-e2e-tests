#!/usr/bin/env bash
# Wait until no EARLIER test run is still going: in this repo, and in the rider
# and driver app test repos (one queue for the three suites, every environment).
#
#   wait_for_env_turn.sh <staging|preproduction|production> [max_wait_minutes]
#
# Scope (QUEUE_SCOPE, default "all"): since 2026-12-11 the operator, rider and
# driver app suites must not overlap at all. GitHub starts scheduled runs 10-17
# hours late on these repos (measured 2026-12-11), so the cron timetable alone
# can't keep them apart: this queue does. QUEUE_SCOPE=env keeps the old rule
# (only runs on the same environment, this repo only).
#
# Other repos (OTHER_REPOS, space-separated owner/name): their unfinished runs
# whose workflow name matches OTHER_TEST_WORKFLOWS count as test runs. They are
# public, so this run's own GITHUB_TOKEN can list them; no extra secret. The
# rider and driver repos keep their own copy of this queue.
#
# Why: the test environments (staging above all) slow down sharply when two
# runs overlap (login page 1.7s idle, 6.4s median with one 4-worker run,
# 10-24s with two overlapping runs; measured 2026-11-29). GitHub's
# `concurrency:` groups queue runs, but keep only ONE pending run per group:
# a third run cancels the waiting one (two runs were lost that way on
# 2026-11-29). This script is a real first-come-first-served queue instead.
#
# How: lists the repo's recent runs, keeps the unfinished runs of the workflows
# below that target <environment>, and waits while any of them started before
# this run. "Started" is run_started_at, which a re-run resets, so a re-run
# queues behind the runs already waiting. This run itself is ignored, so the
# legs of one matrix run (scheduled-full) still run side by side.
#
# Environment of a run: fixed by the workflow file, or, for the workflows that
# take an `environment` input, read from the "[<env>]" their run-name ends with
# (no tag = staging, the default for push/PR/scheduled runs).
#
# Needs GH_TOKEN with `actions: read`, plus GITHUB_REPOSITORY and GITHUB_RUN_ID
# (both set by Actions). After max_wait_minutes (default 90) it gives up
# waiting and continues with a warning, so a stuck run can't block the queue
# forever. An API error is retried, then treated as "nothing ahead" so CI is
# never blocked by the queue itself.
set -euo pipefail

ENV_NAME="${1:?usage: wait_for_env_turn.sh <environment> [max_wait_minutes]}"
MAX_MIN="${2:-90}"
POLL_SECONDS="${POLL_SECONDS:-60}"
: "${GH_TOKEN:?GH_TOKEN is required}" "${GITHUB_REPOSITORY:?}" "${GITHUB_RUN_ID:?}"
QUEUE_SCOPE="${QUEUE_SCOPE:-all}"
OTHER_REPOS="${OTHER_REPOS-Dhanbad94/ai-tms-riderapp-playwright-e2e-tests Dhanbad94/tms-driverapp-e2e-tests}"
OTHER_TEST_WORKFLOWS="${OTHER_TEST_WORKFLOWS:-^(Rider Tests|Driver App|QA Agent|CI$)}"  # "CI" = the driver repo's PR/push emulator smoke on staging
[ "$QUEUE_SCOPE" = "env" ] && OTHER_REPOS=""

api() { # retry transient API errors a few times
  local i
  for i in 1 2 3; do
    gh api "$@" 2>/dev/null && return 0
    sleep 5
  done
  return 1
}

if ! ME=$(api "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID" --jq .run_started_at); then
  echo "::warning::Couldn't read this run from the API; not waiting for the $ENV_NAME queue."
  exit 0
fi

# shellcheck disable=SC2016  # $vars below are jq variables, not shell
FILTER='
  def env_of:
    if   .path == ".github/workflows/scheduled-staging.yml"    then "staging"
    elif .path == ".github/workflows/scheduled-pickme-staging.yml" then "staging"
    elif .path == ".github/workflows/scheduled-pickme-expiry.yml" then "staging"
    elif .path == ".github/workflows/scheduled-preprod.yml"    then "preproduction"
    elif .path == ".github/workflows/scheduled-production.yml" then "production"
    elif (.path | IN(".github/workflows/playwright.yml",
                     ".github/workflows/qa-agent.yml",
                     ".github/workflows/scheduled-full.yml"))
      then ([.display_title | capture("\\[(?<e>staging|preproduction|production)\\]$") | .e][0] // "staging")
    else null end;
  .workflow_runs[]
  | select(.status != "completed" and .id != $id)
  | select(env_of != null and ($scope == "all" or env_of == $env))
  | select([.run_started_at, .id] < [$me, $id])
  | "  #\(.id) \(.name) (\(.event), \(.status), started \(.run_started_at)) \(.html_url)"
'
# Another repo's test runs (run ids are global, so [started, id] orders across repos too).
# shellcheck disable=SC2016
OTHER_FILTER='
  .workflow_runs[]
  | select(.status != "completed")
  | select(.name | test($names))
  | select([.run_started_at, .id] < [$me, $id])
  | "  \(.repository.full_name) #\(.id) \(.name) (\(.event), \(.status), started \(.run_started_at)) \(.html_url)"
'

# Earlier unfinished test runs: this repo, then the other repos (an API error there is
# a warning, not a block: that repo is then treated as idle for this poll).
list_ahead() {
  local repo out
  api "repos/$GITHUB_REPOSITORY/actions/runs?per_page=100" |
    jq -r --arg env "$ENV_NAME" --arg scope "$QUEUE_SCOPE" --arg me "$ME" --argjson id "$GITHUB_RUN_ID" "$FILTER" || return 1
  for repo in $OTHER_REPOS; do
    if out=$(api "repos/$repo/actions/runs?per_page=50" |
             jq -r --arg names "$OTHER_TEST_WORKFLOWS" --arg me "$ME" --argjson id "$GITHUB_RUN_ID" "$OTHER_FILTER"); then
      [ -n "$out" ] && echo "$out"
    else
      echo "::warning::Couldn't list $repo runs; not waiting for it this time." >&2
    fi
  done
  return 0
}
WHAT="earlier test runs"; [ "$QUEUE_SCOPE" = "env" ] && WHAT="earlier $ENV_NAME runs"

deadline=$(( $(date +%s) + MAX_MIN * 60 ))
waited=0
while :; do
  if ! ahead=$(list_ahead); then
    echo "::warning::Couldn't list this repo's workflow runs; not waiting in the queue."
    exit 0
  fi
  if [ -z "$ahead" ]; then
    [ "$waited" -gt 0 ] && echo "Waited ${waited}s for $WHAT."
    echo "No $WHAT ahead; starting."
    exit 0
  fi
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo "::warning::Still waiting for $WHAT after ${MAX_MIN} min; starting anyway (runs may overlap):"
    echo "$ahead"
    exit 0
  fi
  echo "$(date -u +%H:%M:%S) waiting for $WHAT:"
  echo "$ahead"
  sleep "$POLL_SECONDS"
  waited=$(( waited + POLL_SECONDS ))
done
