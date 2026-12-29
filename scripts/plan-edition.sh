#!/bin/bash
# Decide which edition a cloud run is for, and whether it is still needed.
# Used by the plan job in .github/workflows/daily.yml.
#
# In:  EVENT       github.event_name
#      INPUT_DATE  optional explicit date (workflow_dispatch)
#      NOW         optional epoch seconds, for testing
# Out: date=, needed= appended to $GITHUB_OUTPUT
set -euo pipefail

node -e '
  const fs = require("fs");
  const now = process.env.NOW ? new Date(process.env.NOW * 1000) : new Date();
  const event = process.env.EVENT || "";
  let date = (process.env.INPUT_DATE || "").trim();
  if (!date) {
    // First cron is 10:17 UTC, so an earlier scheduled start is a late run
    // that belongs to yesterday.
    const late = event === "schedule" && now.getUTCHours() < 10;
    date = new Date(now - (late ? 86400000 : 0)).toISOString().slice(0, 10);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { console.log(`::error::bad edition date "${date}"`); process.exit(1); }

  const m = JSON.parse(fs.readFileSync("issues/index.json", "utf8"));
  const dates = (Array.isArray(m) ? m : m.issues || []).map((e) => e.date).filter(Boolean).sort();
  const newest = dates[dates.length - 1] || "";
  let needed = true;
  if (dates.includes(date)) {
    console.log(`::notice::${date} is already published — nothing to do`);
    needed = false;
  } else if (newest > date) {
    // index.html is always the newest edition; an older one would replace it.
    console.log(`::warning::${date} is older than the newest edition (${newest}) — skipping`);
    needed = false;
  }
  console.log(`edition ${date}, needed=${needed} (now ${now.toISOString()}, event ${event}, newest ${newest})`);
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `date=${date}\nneeded=${needed}\n`);
'
