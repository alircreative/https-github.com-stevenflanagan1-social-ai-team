// Social AI Team dashboard — local server.
// Run from the repo root with:  npm run dashboard   then open http://localhost:4600/dashboard
// No dependencies: uses only Node's built-in modules (Node 22+).

import http from "node:http";
import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PUBLIC = path.join(HERE, "public");
const VIDEOS = path.resolve(process.env.VIDEOS_DIR || path.join(ROOT, "videos"));
const PORT = Number(process.env.PORT || 4600);
const HOST = process.env.HOST || "127.0.0.1";
const IS_WIN = process.platform === "win32";

fs.mkdirSync(VIDEOS, { recursive: true });

// ---------- footage (the person's own clips, e.g. a ChromeOS folder shared with Linux) ----------
const SETTINGS_FILE = path.join(HERE, "settings.json");
const CLIP_RE = /\.(mp4|mov|m4v|webm)$/i;
function readSettings() {
  try { return JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8")); } catch { return {}; }
}
function writeSettings(next) {
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ ...readSettings(), ...next }, null, 2));
}
// Default footage folder inside the repo: copy clips here from the Files app
// (Linux files > social-ai > footage) when sharing a folder with Linux isn't possible.
const DEFAULT_FOOTAGE = path.join(ROOT, "footage");
fs.mkdirSync(DEFAULT_FOOTAGE, { recursive: true });
function footageDir() {
  const d = process.env.FOOTAGE_DIR || readSettings().footageDir;
  if (d && fs.existsSync(d) && fs.statSync(d).isDirectory()) return d;
  const hasClips = (() => { try { return fs.readdirSync(DEFAULT_FOOTAGE).some((f) => CLIP_RE.test(f)); } catch { return false; } })();
  return hasClips ? DEFAULT_FOOTAGE : null;
}
// Folders shared from the ChromeOS Files app appear under /mnt/chromeos.
async function findClipFolders() {
  const roots = ["/mnt/chromeos", path.join(os.homedir())].filter((r) => fs.existsSync(r));
  const found = [];
  async function walk(dir, depth) {
    if (found.length >= 40 || depth > 5) return;
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    const clips = entries.filter((e) => e.isFile() && CLIP_RE.test(e.name)).length;
    if (clips && (!dir.startsWith(ROOT) || dir.startsWith(DEFAULT_FOOTAGE))) found.push({ dir, clips });
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith(".") || e.name === "node_modules" || e.name === "renders") continue;
      const sub = path.join(dir, e.name);
      if (sub === ROOT) { await walk(DEFAULT_FOOTAGE, depth + 1); continue; }
      await walk(sub, depth + 1);
    }
  }
  for (const r of roots) await walk(r, 0);
  return found;
}
async function listClips(dir) {
  const out = [];
  async function walk(d, depth) {
    if (depth > 2 || out.length >= 500) return;
    let entries;
    try { entries = await fsp.readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) await walk(full, depth + 1);
      else if (CLIP_RE.test(e.name)) {
        const st = await fsp.stat(full).catch(() => null);
        if (st) out.push({ rel: path.relative(dir, full), name: e.name, size: st.size, mtime: st.mtimeMs });
      }
    }
  }
  await walk(dir, 0);
  return out.sort((a, b) => b.mtime - a.mtime);
}
function clipPath(rel) {
  const dir = footageDir();
  if (!dir || typeof rel !== "string" || !rel) return null;
  const full = path.resolve(dir, rel);
  if (!full.startsWith(path.resolve(dir) + path.sep) || !CLIP_RE.test(full) || !fs.existsSync(full)) return null;
  return full;
}

// ---------- helpers ----------
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const ITEM_RE = /^[a-z0-9][a-z0-9-]{0,80}$/;
const RES = new Set(["portrait", "landscape", "square"]);

function send(res, code, body, type = "application/json") {
  const data = type === "application/json" ? JSON.stringify(body) : body;
  res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(data);
}
const fail = (res, code, message) => send(res, code, { error: message });

async function readJson(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 1e5) throw new Error("Request too large");
  }
  return raw ? JSON.parse(raw) : {};
}

function videoDir(name) {
  if (!NAME_RE.test(name)) return null;
  const dir = path.join(VIDEOS, name);
  return fs.existsSync(path.join(dir, "index.html")) ? dir : null;
}

// Runs `npx hyperframes ...` and tracks it as a job the page can poll.
const jobs = new Map();
let jobSeq = 0;
function runHyperframes(args, cwd, label) {
  const id = String(++jobSeq);
  const job = { id, label, status: "running", log: "", startedAt: Date.now(), code: null };
  jobs.set(id, job);
  const child = spawn("npx", ["--yes", "hyperframes@latest", ...args], {
    cwd,
    shell: IS_WIN,
    env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1" },
  });
  const onData = (d) => {
    job.log = (job.log + d.toString()).slice(-6000);
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  child.on("error", (e) => {
    job.status = "failed";
    job.log += `\n${e.message}`;
  });
  child.on("close", (code) => {
    job.code = code;
    job.status = code === 0 ? "done" : "failed";
    job.endedAt = Date.now();
  });
  return job;
}

async function listVideos() {
  const entries = await fsp.readdir(VIDEOS, { withFileTypes: true }).catch(() => []);
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory() || !NAME_RE.test(e.name)) continue;
    const dir = path.join(VIDEOS, e.name);
    if (!fs.existsSync(path.join(dir, "index.html"))) continue;
    const st = await fsp.stat(path.join(dir, "index.html"));
    let renders = [];
    try {
      renders = (await fsp.readdir(path.join(dir, "renders")))
        .filter((f) => /\.(mp4|webm|mov|gif)$/i.test(f))
        .sort()
        .reverse();
    } catch {}
    let edited = st.mtimeMs;
    try {
      for (const f of await fsp.readdir(path.join(dir, "compositions"))) {
        const s = await fsp.stat(path.join(dir, "compositions", f));
        edited = Math.max(edited, s.mtimeMs);
      }
    } catch {}
    const running = [...jobs.values()].find((j) => j.video === e.name && j.status === "running");
    out.push({
      name: e.name,
      edited,
      renders,
      rendering: running ? running.id : null,
      status: running ? "rendering" : renders.length ? "ready" : "draft",
    });
  }
  return out.sort((a, b) => b.edited - a.edited);
}

const previews = new Map(); // video name -> port
let nextPreviewPort = 3002;

// ---------- library pieces (live previews) ----------
// Each piece is downloaded from the HyperFrames registry the first time it is
// previewed, then kept in dashboard/.cache so it works offline afterwards.
const CATALOG = JSON.parse(fs.readFileSync(path.join(PUBLIC, "catalog.json"), "utf8"));
const PIECES = new Map(CATALOG.items.map((i) => [i.n, i]));
const PIECE_CACHE = path.join(HERE, ".cache", "pieces");
const inflight = new Map();

async function fetchPieceFile(item, rel) {
  const local = path.join(PIECE_CACHE, item.n, rel);
  if (fs.existsSync(local)) return local;
  if (inflight.has(local)) return inflight.get(local);
  const job = (async () => {
    const url = `${CATALOG.registry.base}/${item.k}s/${item.n}/${rel.split(path.sep).map(encodeURIComponent).join("/")}`;
    const r = await fetch(url);
    if (!r.ok) return null;
    await fsp.mkdir(path.dirname(local), { recursive: true });
    await fsp.writeFile(local, Buffer.from(await r.arrayBuffer()));
    return local;
  })().finally(() => inflight.delete(local));
  inflight.set(local, job);
  return job;
}

// Plays the piece on a loop; the dashboard sends {hf:"play"} / {hf:"still"}.
const PLAYER_SHIM = `<script>(function(){
var mode=new URLSearchParams(location.search).get("m")||"still",timer=null;
function P(){return window.__player}
function still(){var p=P();if(p){var d=p.getDuration()||4;p.pause&&p.pause();p.renderSeek?p.renderSeek(Math.min(d*0.6,d-0.05)):p.seek(d*0.6);return}
 var T=window.__timelines||{};for(var k in T){try{T[k].progress(0.6).pause()}catch(e){}}}
function play(){var p=P();if(p){var d=p.getDuration()||4;p.seek(0);p.play();clearInterval(timer);
 timer=setInterval(function(){if(p.getTime()>=d-0.06){p.seek(0);p.play()}},150);return}
 var T=window.__timelines||{};for(var k in T){try{T[k].repeat(-1).restart()}catch(e){}}}
function apply(){clearInterval(timer);mode==="play"?play():still()}
var tries=0;(function wait(){if(window.__playerReady||tries++>60){apply()}else setTimeout(wait,100)})();
addEventListener("message",function(e){if(e.data&&e.data.hf){mode=e.data.hf;apply()}});
})();</script>`;
const CLEAR_BG = `<style>html,body,#root,[data-composition-id],.stage,.scene{background:transparent!important;background-image:none!important}</style>`;

async function servePiece(req, res, name, rel, url) {
  const item = PIECES.get(name);
  if (!item || !item.h) return fail(res, 404, "Unknown piece");
  if (!rel) rel = item.h;
  rel = path.normalize(rel);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return fail(res, 400, "Bad path");
  const file = await fetchPieceFile(item, rel).catch(() => null);
  if (!file) return fail(res, 404, "Not found");
  if (rel === item.h) {
    let html = await fsp.readFile(file, "utf8");
    const inject = (url.searchParams.get("bg") === "clear" ? CLEAR_BG : "") +
      `<script src="${CATALOG.registry.runtime}"></script>` + PLAYER_SHIM;
    html = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, inject + "</body>") : html + inject;
    return send(res, 200, html, "text/html; charset=utf-8");
  }
  return serveFile(req, res, file);
}

// ---------- static files ----------
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json",
  ".js": "text/javascript",
  ".css": "text/css",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".gif": "image/gif",
  ".jpg": "image/jpeg",
  ".txt": "text/plain",
  ".glb": "model/gltf-binary",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".woff2": "font/woff2",
  ".webp": "image/webp",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".m4v": "video/mp4",
};

async function serveDashboard(res) {
  // The page is authored without a document skeleton (it is also published as a
  // hosted preview), so wrap it here for the local browser.
  const body = await fsp.readFile(path.join(PUBLIC, "index.html"), "utf8");
  send(
    res,
    200,
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><style>body{margin:0;font:14px system-ui,sans-serif}[hidden]{display:none!important}img{max-width:100%}</style></head><body>${body}</body></html>`,
    TYPES[".html"]
  );
}

function serveFile(req, res, file) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return fail(res, 404, "Not found");
    const type = TYPES[path.extname(file).toLowerCase()] || "application/octet-stream";
    const range = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
    if (range) {
      const start = range[1] ? Number(range[1]) : 0;
      const end = range[2] ? Number(range[2]) : st.size - 1;
      res.writeHead(206, {
        "Content-Type": type,
        "Content-Range": `bytes ${start}-${end}/${st.size}`,
        "Accept-Ranges": "bytes",
        "Content-Length": end - start + 1,
      });
      fs.createReadStream(file, { start, end }).pipe(res);
    } else {
      res.writeHead(200, { "Content-Type": type, "Content-Length": st.size, "Accept-Ranges": "bytes" });
      fs.createReadStream(file).pipe(res);
    }
  });
}

// ---------- routes ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const p = decodeURIComponent(url.pathname);
  try {
    if (req.method === "GET" && (p === "/" || p === "/dashboard" || p === "/dashboard/")) {
      if (p === "/") {
        res.writeHead(302, { Location: "/dashboard" });
        return res.end();
      }
      return serveDashboard(res);
    }
    if (req.method === "GET" && p === "/catalog.json") return serveFile(req, res, path.join(PUBLIC, "catalog.json"));
    if (req.method === "GET" && /^\/thumbs\/[a-z0-9-]+\.jpg$/.test(p)) return serveFile(req, res, path.join(PUBLIC, p));

    // Live library previews: /piece/<name>/<file path>
    let pm = /^\/piece\/([a-z0-9-]+)\/(.*)$/.exec(p);
    if (req.method === "GET" && pm) return servePiece(req, res, pm[1], pm[2], url);

    // Rendered videos: /files/<video>/<file>
    let m = /^\/files\/([^/]+)\/([^/]+)$/.exec(p);
    if (req.method === "GET" && m) {
      const dir = videoDir(m[1]);
      if (!dir || !/^[\w.-]+\.(mp4|webm|mov|gif)$/i.test(m[2])) return fail(res, 404, "Not found");
      return serveFile(req, res, path.join(dir, "renders", m[2]));
    }

    if (req.method === "GET" && p === "/api/status") {
      return send(res, 200, { ok: true, videosDir: VIDEOS, node: process.version });
    }
    if (req.method === "GET" && p === "/api/videos") return send(res, 200, { videos: await listVideos() });

    if (req.method === "GET" && p === "/api/footage") {
      const dir = footageDir();
      if (!dir) return send(res, 200, { dir: null, suggestions: await findClipFolders(), clips: [] });
      return send(res, 200, { dir, clips: await listClips(dir) });
    }
    if (req.method === "POST" && p === "/api/footage") {
      const { dir } = await readJson(req);
      if (dir === null) { writeSettings({ footageDir: null }); return send(res, 200, { ok: true }); }
      const d = typeof dir === "string" ? dir.trim() : "";
      if (!d || !fs.existsSync(d) || !fs.statSync(d).isDirectory())
        return fail(res, 400, "That folder wasn't found. Share it with Linux in the Files app first, then pick it here.");
      writeSettings({ footageDir: path.resolve(d) });
      return send(res, 200, { ok: true });
    }
    if (req.method === "GET" && p === "/footage-file") {
      const full = clipPath(url.searchParams.get("p"));
      if (!full) return fail(res, 404, "Clip not found");
      return serveFile(req, res, full);
    }

    if (req.method === "POST" && p === "/api/videos") {
      const { name, resolution = "portrait", clip, transcribe = true } = await readJson(req);
      if (!NAME_RE.test(name || "")) return fail(res, 400, "Use lowercase letters, numbers and dashes for the name, like spring-sale.");
      if (!RES.has(resolution)) return fail(res, 400, "Pick portrait, landscape or square.");
      if (fs.existsSync(path.join(VIDEOS, name))) return fail(res, 409, `A video called ${name} already exists.`);
      const args = ["init", name, "--non-interactive", "--skip-skills", "--resolution", resolution];
      if (clip) {
        const full = clipPath(clip);
        if (!full) return fail(res, 400, "That clip wasn't found in your footage folder.");
        args.push("--video", full);
        if (!transcribe) args.push("--skip-transcribe");
      }
      const job = runHyperframes(args, VIDEOS, `Create ${name}`);
      return send(res, 202, { job: job.id });
    }

    m = /^\/api\/videos\/([^/]+)\/(preview|render|add)$/.exec(p);
    if (req.method === "POST" && m) {
      const [, name, action] = m;
      const dir = videoDir(name);
      if (!dir) return fail(res, 404, "That video folder wasn't found.");

      if (action === "preview") {
        let port = previews.get(name);
        if (!port) {
          port = nextPreviewPort++;
          previews.set(name, port);
          const job = runHyperframes(["preview", "--port", String(port), "--no-open"], dir, `Preview ${name}`);
          // Forget the port if the studio exits, so the next click starts a new one.
          const timer = setInterval(() => {
            if (job.status !== "running") {
              previews.delete(name);
              clearInterval(timer);
            }
          }, 2000);
        }
        return send(res, 200, { url: `http://localhost:${port}` });
      }

      if (action === "render") {
        const busy = [...jobs.values()].find((j) => j.video === name && j.status === "running");
        if (busy) return send(res, 200, { job: busy.id });
        const { quality = "draft" } = await readJson(req);
        const q = ["draft", "standard", "high"].includes(quality) ? quality : "draft";
        const job = runHyperframes(["render", "--quality", q], dir, `Render ${name}`);
        job.video = name;
        return send(res, 202, { job: job.id });
      }

      if (action === "add") {
        const { item } = await readJson(req);
        if (!ITEM_RE.test(item || "")) return fail(res, 400, "Unknown library piece.");
        const job = runHyperframes(["add", item, "--dir", dir, "--no-clipboard"], dir, `Add ${item} to ${name}`);
        return send(res, 202, { job: job.id });
      }
    }

    m = /^\/api\/jobs\/(\d+)$/.exec(p);
    if (req.method === "GET" && m) {
      const job = jobs.get(m[1]);
      if (!job) return fail(res, 404, "Job not found.");
      const { id, label, status, log, code, startedAt, endedAt } = job;
      return send(res, 200, { id, label, status, log, code, startedAt, endedAt });
    }

    return fail(res, 404, "Not found");
  } catch (e) {
    return fail(res, 500, e.message || "Something went wrong.");
  }
});

server.listen(PORT, HOST, () => {
  console.log(`\n  Social AI Team dashboard is running.`);
  console.log(`  Open:   http://localhost:${PORT}/dashboard`);
  console.log(`  Videos: ${VIDEOS}`);
  console.log(`  Stop:   press Ctrl + C\n`);
});
