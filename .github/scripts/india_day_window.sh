#!/usr/bin/env bash
# Exit 0 when a SCHEDULED staging / preproduction run may start now, 1 when it
# must be skipped. Manual runs are not checked.
# Window: 09:00-16:59 IST (03:30-11:29 UTC), night in the US: the PHP server is
# shared with US daytime use, which starts about 18:30 IST (08:00 EST).
# Same idea as the rider repo's copy, which closes at 16:00 (longer runs).
# NOW_EPOCH overrides the clock, for testing only.
set -euo pipefail
now="${NOW_EPOCH:-$(date +%s)}"
hour=$((10#$(TZ=Asia/Kolkata date -d "@$now" +%H)))
stamp=$(TZ=Asia/Kolkata date -d "@$now" '+%Y-%m-%d %H:%M IST')
if [ "$hour" -ge 9 ] && [ "$hour" -lt 17 ]; then
  echo "India day window open ($stamp): scheduled run may start"
  exit 0
fi
echo "::warning::Skipping scheduled run: $stamp is outside India day hours (09:00-16:59 IST)"
exit 1
