#!/usr/bin/env bash
# Wait until no EARLIER workflow run is still testing the same environment.
#
#   wait_for_env_turn.sh <staging|preproduction|production> [max_wait_minutes]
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
  | select(env_of == $env)
  | select([.run_started_at, .id] < [$me, $id])
  | "  #\(.id) \(.name) (\(.event), \(.status), started \(.run_started_at)) \(.html_url)"
'

deadline=$(( $(date +%s) + MAX_MIN * 60 ))
waited=0
while :; do
  if ! ahead=$(api "repos/$GITHUB_REPOSITORY/actions/runs?per_page=100" |
               jq -r --arg env "$ENV_NAME" --arg me "$ME" --argjson id "$GITHUB_RUN_ID" "$FILTER"); then
    echo "::warning::Couldn't list workflow runs; not waiting for the $ENV_NAME queue."
    exit 0
  fi
  if [ -z "$ahead" ]; then
    [ "$waited" -gt 0 ] && echo "Waited ${waited}s for earlier $ENV_NAME runs."
    echo "No earlier run is testing $ENV_NAME; starting."
    exit 0
  fi
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo "::warning::Still waiting for earlier $ENV_NAME runs after ${MAX_MIN} min; starting anyway (runs may overlap):"
    echo "$ahead"
    exit 0
  fi
  echo "$(date -u +%H:%M:%S) waiting for earlier run(s) on $ENV_NAME:"
  echo "$ahead"
  sleep "$POLL_SECONDS"
  waited=$(( waited + POLL_SECONDS ))
done
