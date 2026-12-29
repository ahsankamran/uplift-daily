// One-time Instagram setup:  npm run instagram-setup
// Checks the access token, saves it outside the repo, and turns on hourly
// auto-posting. Run it in a normal Terminal window; the token stays hidden.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG = path.join(os.homedir(), ".config/uplift/instagram.json");
const LABEL = "com.uplift.instagram";
const PLIST = path.join(os.homedir(), "Library/LaunchAgents", `${LABEL}.plist`);

if (!process.stdin.isTTY) {
  console.error("Run this in a normal Terminal window, so the token stays private.");
  process.exit(2);
}
function ask(q, hidden) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  return new Promise((done) => {
    rl.question(q, (a) => { rl.close(); if (hidden) process.stdout.write("\n"); done(a.trim()); });
    if (hidden) rl._writeToOutput = () => {};
  });
}

const token = await ask("Paste the Instagram access token (it stays hidden), then press Return: ", true);
const res = await fetch(`https://graph.instagram.com/v27.0/me?${new URLSearchParams({ fields: "user_id,username", access_token: token })}`);
const me = await res.json().catch(() => ({}));
if (!res.ok || !me.user_id) {
  console.error(`Instagram did not accept that token: ${me.error?.message || `HTTP ${res.status}`}`);
  process.exit(1);
}
console.log(`\nConnected to @${me.username}.`);
console.log("Turning this on posts the newest edition right away, then every new edition automatically.");
if (!/^y(es)?$/i.test(await ask(`Start posting publicly to @${me.username}? (yes/no) `))) {
  console.log("Nothing saved, nothing posted.");
  process.exit(0);
}

fs.mkdirSync(path.dirname(CONFIG), { recursive: true, mode: 0o700 });
fs.writeFileSync(CONFIG, JSON.stringify({ token, userId: String(me.user_id), username: me.username, refreshedAt: new Date().toISOString() }, null, 2) + "\n", { mode: 0o600 });
fs.chmodSync(CONFIG, 0o600);

const log = path.join(REPO, "cards/instagram.log");
fs.writeFileSync(PLIST, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key><string>${LABEL}</string>
    <key>ProgramArguments</key>
    <array><string>/bin/bash</string><string>${REPO}/scripts/post-instagram-local.sh</string></array>
    <key>StartInterval</key><integer>3600</integer>
    <key>RunAtLoad</key><true/>
    <key>StandardOutPath</key><string>${log}</string>
    <key>StandardErrorPath</key><string>${log}</string>
</dict>
</plist>
`);
const domain = `gui/${process.getuid()}`;
try { execFileSync("launchctl", ["bootout", `${domain}/${LABEL}`], { stdio: "ignore" }); } catch {} // not loaded yet
execFileSync("launchctl", ["bootstrap", domain, PLIST], { stdio: "inherit" });
console.log(`\nDone. The newest edition should appear on @${me.username} in a few minutes.\nLog: ${log}`);
