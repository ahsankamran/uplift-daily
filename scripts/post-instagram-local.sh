#!/bin/bash
# Hourly launchd entrypoint (com.uplift.instagram): sync, then post the newest
# edition to Instagram if it has not been posted. Hourly because the cloud
# publishes at unpredictable times; a finished day is a quick no-op.
set -uo pipefail
REPO="/Users/keira/projects/uplift-daily"
export PATH="/Users/keira/.nvm/versions/node/v22.22.3/bin:/usr/local/bin:/usr/bin:/bin"
cd "$REPO" || exit 1
echo "===== $(date '+%Y-%m-%d %H:%M:%S %Z') — instagram ====="

# Shared with the 2 PM job: both pull and render in this checkout.
LOCK="$REPO/.render.lock"
if ! mkdir "$LOCK" 2>/dev/null; then echo "another Uplift job is running — next hour"; exit 0; fi
trap 'rmdir "$LOCK" 2>/dev/null' EXIT

# No network on wake is routine; the next run is an hour away.
git pull -q --no-rebase --autostash origin main || { echo "git pull failed — next hour"; exit 0; }

node scripts/post-instagram.mjs
RC=$?
# One alert a day at most; every hourly run still retries.
MARK="$REPO/cards/.instagram-alerted"
if [ "$RC" -ne 0 ] && [ "$(cat "$MARK" 2>/dev/null)" != "$(date +%F)" ]; then
  date +%F > "$MARK"
  bash scripts/alert.sh "Instagram post failed; retrying hourly. See cards/instagram.log" critical
fi
exit "$RC"
