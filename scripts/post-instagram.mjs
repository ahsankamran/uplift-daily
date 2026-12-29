// Post an edition to Instagram: one carousel (all cards, with caption and alt
// text) plus one Story per card.
//
//   node scripts/post-instagram.mjs                    # newest edition, if recent and not yet posted
//   node scripts/post-instagram.mjs 2026-12-28         # a specific edition
//   node scripts/post-instagram.mjs [date] --dry-run   # print caption, post nothing
//
// Credentials: ~/.config/uplift/instagram.json, written by setup-instagram.mjs.
// They live outside the repo because the repo is public.
//
// NEVER POSTING TWICE: publishing is not idempotent, and a timeout can hide a
// success. So the container id is written to cards/<date>/.instagram.json
// BEFORE publishing, and the next run asks Instagram whether that container
// was PUBLISHED before trying anything again.
//
// Exit: 0 done / nothing to do · 1 failed (safe to re-run) · 2 not set up

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG = process.env.IG_CONFIG || path.join(os.homedir(), ".config/uplift/instagram.json");
const HOST = process.env.IG_HOST || "https://graph.instagram.com";
const API = `${HOST}/v27.0`;
const POLL_MS = Number(process.env.IG_POLL_MS || 10000);
const RAW = "https://raw.githubusercontent.com/ahsankamran/uplift-daily";
const HASHTAGS = "#uplift #goodnews #quietkindness #smallwonders #everydayjoy";

const DRY = process.argv.includes("--dry-run");
const explicit = process.argv.slice(2).find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));

function decode(s) {
  const named = { amp: "&", quot: '"', apos: "'", nbsp: " ", lt: "<", gt: ">", ndash: "–", mdash: "—",
    lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", hellip: "…", middot: "·" };
  const marks = { acute: "\u0301", grave: "\u0300", uml: "\u0308", circ: "\u0302", tilde: "\u0303", cedil: "\u0327", ring: "\u030a", caron: "\u030c" };
  return String(s)
    .replace(/<[^>]+>/g, "")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&([A-Za-z])(acute|grave|uml|circ|tilde|cedil|ring|caron);/g, (_, c, m) => (c + marks[m]).normalize("NFC"))
    .replace(/&([a-z]+);/gi, (m, n) => named[n.toLowerCase()] ?? m)
    .replace(/\s+/g, " ").trim();
}

// Alt text and photographer credits exist only in the edition's page. Matched
// to stories by photo id, not by position.
function photoDetails(date) {
  const file = path.join(REPO, "issues", `${date}.html`);
  const out = new Map();
  if (!fs.existsSync(file)) return out;
  for (const [art] of fs.readFileSync(file, "utf8").matchAll(/<article[\s\S]*?<\/article>/g)) {
    const id = art.match(/photo-\d+-[0-9a-f]+/i)?.[0];
    if (!id || out.has(id)) continue;
    out.set(id, {
      alt: decode(art.match(/\salt="([^"]*)"/)?.[1] || ""),
      credit: decode(art.match(/Photograph by\s+([^<\n]+)/)?.[1] || ""),
    });
  }
  return out;
}

function buildCaption(entry, details) {
  const [y, m, d] = entry.date.split("-").map(Number);
  const pretty = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
  const credits = [...new Set(entry.stories.map((s) => details.get(photoId(s))?.credit).filter(Boolean))];
  const lines = [`Six good things for ${pretty}.`, ""];
  entry.stories.forEach((s, i) => lines.push(`${i + 1}. ${s.head}`, `${s.place} · via ${s.src}`, ""));
  lines.push("Full stories and original sources: link in bio.", "");
  const tail = [HASHTAGS];
  if (credits.length) tail.unshift(`Photographs: ${credits.join(", ")}.`, "");
  let text = [...lines, ...tail].join("\n");
  if ([...text].length > 2200) text = [...lines.filter((l) => !l.includes(" · via ")), ...tail].join("\n");
  if ([...text].length > 2200) throw new Error("caption is over Instagram's 2,200 characters");
  return text;
}
const photoId = (s) => String(s.img).match(/photo-\d+-[0-9a-f]+/i)?.[0];

// ---- Instagram ----
let cfg;
async function ig(method, endpoint, params = {}, base = API) {
  const body = new URLSearchParams({ ...params, access_token: cfg.token });
  const url = `${base}/${endpoint}`;
  let res;
  try {
    res = method === "GET"
      ? await fetch(`${url}?${body}`, { signal: AbortSignal.timeout(60000) })
      : await fetch(url, { method, body, signal: AbortSignal.timeout(120000) });
  } catch (e) {
    throw new Error(`${method} ${endpoint}: ${e.name === "TimeoutError" ? "timed out" : e.message}`);
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) {
    const e = json.error || {};
    throw new Error(`${method} ${endpoint}: HTTP ${res.status} ${e.message || ""} ${e.error_user_msg || ""}`.trim());
  }
  return json;
}

function saveConfig() {
  const tmp = `${CONFIG}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, CONFIG);
}

// Tokens last 60 days and can be renewed once a day old. Renewing weekly
// leaves about seven weeks of slack if this machine is off.
async function refreshToken() {
  if (Date.now() - Date.parse(cfg.refreshedAt) < 7 * 86400000) return;
  try {
    const r = await ig("GET", "refresh_access_token", { grant_type: "ig_refresh_token" }, HOST);
    if (!r.access_token) throw new Error("no token in the reply");
    cfg.token = r.access_token;
    cfg.refreshedAt = new Date().toISOString();
    saveConfig();
    console.log("access token renewed for 60 days");
  } catch (e) {
    console.log(`token renewal failed, using the current one: ${e.message}`);
  }
}

async function waitReady(id) {
  for (let i = 0; i < 30; i++) {
    const { status_code: s } = await ig("GET", id, { fields: "status_code" });
    if (s === "FINISHED") return;
    if (s === "ERROR" || s === "EXPIRED") throw new Error(`Instagram could not process container ${id} (${s})`);
    await sleep(POLL_MS);
  }
  throw new Error(`container ${id} was still processing after 5 minutes`);
}

// slot = { pending?, done? } within the state file.
async function publishOnce(state, save, slot, label, create) {
  const cur = state[slot] || {};
  if (cur.done) return console.log(`${label}: already posted`);
  if (cur.pending) {
    // Throws if Instagram cannot be reached: unknown must not mean "retry".
    const { status_code: s } = await ig("GET", cur.pending, { fields: "status_code" });
    if (s === "PUBLISHED") {
      state[slot] = { done: `container:${cur.pending}` };
      save();
      return console.log(`${label}: a previous run had already posted it`);
    }
  }
  const container = await create();
  await waitReady(container);
  state[slot] = { pending: container };
  save();
  const { id } = await ig("POST", `${cfg.userId}/media_publish`, { creation_id: container });
  state[slot] = { done: id };
  save();
  console.log(`${label}: posted`);
}

// ---- image hosting ----
// Instagram only takes JPEGs from a public URL. They go to a one-commit
// `ig-cards` branch, replaced each day so the repo does not grow. Uses a
// private index, so the working tree and main are never touched.
function hostImages(date, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "uplift-ig-"));
  const env = { ...process.env, GIT_INDEX_FILE: path.join(dir, "index") };
  const git = (...a) => execFileSync("git", a, { cwd: REPO, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  try {
    for (const f of files) {
      const jpg = path.join(dir, "card.jpg");
      execFileSync("/usr/bin/sips", ["-s", "format", "jpeg", "-s", "formatOptions", "90", f.png, "--out", jpg], { stdio: "ignore" });
      git("update-index", "--add", "--cacheinfo", `100644,${git("hash-object", "-w", jpg)},${date}/${f.name}`);
    }
    const commit = git("commit-tree", git("write-tree"), "-m", `Instagram cards for ${date}`);
    git("push", "--force", "origin", `${commit}:refs/heads/ig-cards`);
    return (name) => `${RAW}/${commit}/${date}/${name}`;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function assertPublic(url) {
  for (let i = 0; i < 6; i++) {
    const r = await fetch(url, { method: "HEAD" }).catch(() => null);
    if (r?.ok && r.headers.get("content-type")?.startsWith("image/jpeg")) return;
    await sleep(5000);
  }
  throw new Error(`card is not publicly reachable: ${url}`);
}

async function main() {
  const manifest = readJson(path.join(REPO, "issues/index.json"));
  const list = (Array.isArray(manifest) ? manifest : manifest.issues).filter((e) => e.stories?.length);
  const newest = list.reduce((a, b) => (b.date > a.date ? b : a));
  const entry = explicit ? list.find((e) => e.date === explicit) : newest;
  if (!entry) throw new Error(`no edition for ${explicit}`);
  const { date } = entry;

  // Unattended runs only post a fresh edition: today's or yesterday's (UTC).
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  if (!explicit && date < yesterday) return console.log(`newest edition is ${date}, too old to post`);

  const details = photoDetails(date);
  const caption = buildCaption(entry, details);
  if (DRY) {
    console.log(`${caption}\n\n[${[...caption].length} characters]\n\nAlt text:`);
    entry.stories.forEach((s, i) => console.log(`${i + 1}. ${details.get(photoId(s))?.alt || "(none)"}`));
    return;
  }

  if (!fs.existsSync(CONFIG)) {
    console.log("Instagram is not set up. Run: npm run instagram-setup");
    process.exitCode = 2;
    return;
  }
  cfg = readJson(CONFIG);
  await refreshToken();

  const cards = path.join(REPO, "cards", date);
  const stateFile = path.join(cards, ".instagram.json");
  const state = fs.existsSync(stateFile) ? readJson(stateFile) : {};
  const n = entry.stories.length;
  const slots = ["carousel", ...entry.stories.map((_, i) => `story${i + 1}`)];
  if (slots.every((s) => state[s]?.done)) return console.log(`${date} is already fully posted`);
  const save = () => { fs.writeFileSync(`${stateFile}.tmp`, JSON.stringify(state, null, 2)); fs.renameSync(`${stateFile}.tmp`, stateFile); };

  const files = ["feed", "story"].flatMap((kind) =>
    entry.stories.map((_, i) => ({ png: path.join(cards, kind, `${i + 1}.png`), name: `${kind}-${i + 1}.jpg` })));
  if (files.some((f) => !fs.existsSync(f.png))) {
    execFileSync(process.execPath, [path.join(REPO, "scripts/render-archive-cards.mjs"), date], { cwd: REPO, stdio: "inherit" });
    const missing = files.find((f) => !fs.existsSync(f.png));
    if (missing) throw new Error(`card did not render: ${missing.png}`);
  }
  const url = hostImages(date, files);
  await Promise.all(files.map((f) => assertPublic(url(f.name))));

  await publishOnce(state, save, "carousel", `${date} carousel`, async () => {
    const children = [];
    for (let i = 0; i < n; i++) {
      const alt = details.get(photoId(entry.stories[i]))?.alt;
      const { id } = await ig("POST", `${cfg.userId}/media`, {
        image_url: url(`feed-${i + 1}.jpg`), is_carousel_item: "true", ...(alt ? { alt_text: alt.slice(0, 1000) } : {}),
      });
      children.push(id);
    }
    for (const c of children) await waitReady(c);
    return (await ig("POST", `${cfg.userId}/media`, { media_type: "CAROUSEL", children: children.join(","), caption })).id;
  });
  for (let i = 0; i < n; i++) {
    await publishOnce(state, save, `story${i + 1}`, `${date} story ${i + 1}/${n}`, async () =>
      (await ig("POST", `${cfg.userId}/media`, { media_type: "STORIES", image_url: url(`story-${i + 1}.jpg`) })).id);
  }
}

main().catch((e) => { console.error(`Instagram: ${e.message}`); process.exit(1); });
