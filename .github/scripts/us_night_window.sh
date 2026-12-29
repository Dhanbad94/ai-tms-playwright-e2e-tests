#!/usr/bin/env bash
# Exit 0 when a production run may start now, 1 when it must be skipped.
# Window: 00:00-04:59 US Eastern (21:00-01:59 Pacific), daylight saving included.
# It closes at 05:00 so a run of about an hour ends before the US morning.
# NOW_EPOCH overrides the clock, for testing only.
set -euo pipefail
now="${NOW_EPOCH:-$(date +%s)}"
hour=$((10#$(TZ=America/New_York date -d "@$now" +%H)))
stamp=$(TZ=America/New_York date -d "@$now" '+%Y-%m-%d %H:%M %Z')
if [ "$hour" -lt 5 ]; then
  echo "US night window open ($stamp): production run may start"
  exit 0
fi
echo "::warning::Skipping production run: $stamp is outside the US night window (00:00-04:59 Eastern)"
exit 1
