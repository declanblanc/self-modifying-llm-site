// Control plane for the self-modifying site.
//
// Two planes:
//   1. This server — never edited by the agent. Serves the last successfully-built
//      site, injects the fixed input box into every page, and runs the coding
//      agent when a visitor submits a prompt.
//   2. The editable project (SITE_DIR) — a real Vite git repo the agent rewrites.
//
// The input box is injected here at serve time, after the agent's build, by code
// the agent cannot reach. So its existence is structurally impossible to remove —
// that is the one hard invariant, enforced without any validation logic.

import { createServer } from "node:http";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = import.meta.dirname;
const PORT = Number(process.env.PORT) || 8787;
const STARTER_DIR = process.env.STARTER_DIR || path.join(ROOT, "site");
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, "data");
const SITE_DIR = process.env.SITE_DIR || path.join(DATA_DIR, "site");
const LIVE_DIR = process.env.LIVE_DIR || path.join(DATA_DIR, "live");
const MODEL = process.env.OPENCODE_MODEL || ""; // e.g. openrouter/anthropic/claude-sonnet-4-5

// ponytail: reject-when-busy, single process — one edit at a time, fine for friends.
let busy = false;

// ---------------------------------------------------------------------------
// Pure helpers (unit-tested in test.mjs)
// ---------------------------------------------------------------------------

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

export function contentType(filePath) {
  return CONTENT_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream";
}

// The fixed input box + its script. Injected into every served HTML page.
const WIDGET = `
<div id="ugs-box" style="position:fixed;left:0;right:0;bottom:0;z-index:2147483647;background:#111;color:#eee;font-family:system-ui,sans-serif;padding:12px 16px;box-shadow:0 -2px 12px rgba(0,0,0,.4)">
  <form id="ugs-form" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;max-width:900px;margin:0 auto">
    <label for="ugs-input" style="flex:1 1 100%;font-size:14px;opacity:.85">What would you like to change about this site?</label>
    <input id="ugs-input" autocomplete="off" placeholder="e.g. make the background dark and add a title"
      style="flex:1 1 300px;padding:10px 12px;border:1px solid #444;border-radius:6px;background:#1c1c1c;color:#eee;font-size:15px" />
    <button id="ugs-btn" type="submit"
      style="padding:10px 18px;border:0;border-radius:6px;background:#4f8cff;color:#fff;font-size:15px;cursor:pointer">Change it</button>
    <div id="ugs-status" style="flex:1 1 100%;font-size:13px;min-height:16px;opacity:.85"></div>
  </form>
</div>
<script>
(function () {
  var form = document.getElementById("ugs-form");
  var input = document.getElementById("ugs-input");
  var btn = document.getElementById("ugs-btn");
  var status = document.getElementById("ugs-status");
  var pollTimer = null;

  function lock(msg) { input.disabled = true; btn.disabled = true; status.textContent = msg || ""; }
  function unlock(msg) { input.disabled = false; btn.disabled = false; status.textContent = msg || ""; }

  // Poll until the current change finishes, then reload to show the new build.
  function pollUntilFree() {
    if (pollTimer) return;
    pollTimer = setInterval(function () {
      fetch("/api/status").then(function (r) { return r.json(); }).then(function (s) {
        if (!s.busy) { clearInterval(pollTimer); pollTimer = null; location.reload(); }
      }).catch(function () {});
    }, 3000);
  }

  // If a change is already running when the page loads, show the locked state.
  fetch("/api/status").then(function (r) { return r.json(); }).then(function (s) {
    if (s.busy) { lock("Changes are under way…"); pollUntilFree(); }
  }).catch(function () {});

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var prompt = input.value.trim();
    if (!prompt) return;
    lock("Changes are under way…");
    fetch("/api/change", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: prompt }),
    }).then(function (r) {
      return r.json().then(function (body) { return { code: r.status, body: body }; });
    }).then(function (res) {
      if (res.code === 200 && res.body.ok) {
        status.textContent = "Done. Reloading…";
        location.reload();
      } else if (res.code === 409) {
        unlock("Someone else is making a change. Waiting for it to finish…");
        lock("Someone else is making a change. Waiting for it to finish…");
        pollUntilFree();
      } else {
        unlock("That change didn't work: " + (res.body.error || "unknown error"));
      }
    }).catch(function (err) {
      unlock("Network error: " + err);
    });
  });
})();
</script>
`;

export function injectWidget(html) {
  if (html.includes("</body>")) return html.replace("</body>", WIDGET + "</body>");
  return html + WIDGET;
}

// Reject paths that escape the live directory (basic traversal guard).
export function resolveLivePath(liveDir, urlPath) {
  const clean = decodeURIComponent(urlPath.split("?")[0]);
  const rel = clean === "/" ? "index.html" : clean.replace(/^\/+/, "");
  const full = path.resolve(liveDir, rel);
  if (full !== liveDir && !full.startsWith(liveDir + path.sep)) return null;
  return full;
}

// ---------------------------------------------------------------------------
// Process helpers
// ---------------------------------------------------------------------------

function run(cmd, args, cwd) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env: process.env });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", (err) => resolve({ code: -1, out: out + "\n" + err.message }));
    child.on("close", (code) => resolve({ code, out }));
  });
}

async function git(args) {
  return run("git", args, SITE_DIR);
}

// Build the site and, only on success, publish it to LIVE_DIR (atomic-ish swap).
async function buildAndPublish() {
  const install = await run("npm", ["install", "--no-audit", "--no-fund"], SITE_DIR);
  if (install.code !== 0) return { ok: false, log: install.out };
  const build = await run("npm", ["run", "build"], SITE_DIR);
  if (build.code !== 0) return { ok: false, log: build.out };

  const dist = path.join(SITE_DIR, "dist");
  if (!fs.existsSync(dist)) return { ok: false, log: "build produced no dist/ directory\n" + build.out };

  const tmp = LIVE_DIR + ".new";
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.cpSync(dist, tmp, { recursive: true });
  fs.rmSync(LIVE_DIR, { recursive: true, force: true });
  fs.renameSync(tmp, LIVE_DIR);
  return { ok: true, log: build.out };
}

// Write a minimal fallback page so the input box is always reachable, even if the
// very first build never succeeds.
function writeFallbackLive() {
  fs.mkdirSync(LIVE_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(LIVE_DIR, "index.html"),
    "<!doctype html><html><head><meta charset='utf-8'><title>site</title></head><body><main style='font-family:system-ui;padding:40px'><h1>Nothing here yet</h1><p>Use the box below to create this site.</p></main></body></html>"
  );
}

// First-boot seeding: create the editable repo from the starter, then build.
async function initialize() {
  fs.mkdirSync(DATA_DIR, { recursive: true });

  if (!fs.existsSync(path.join(SITE_DIR, ".git"))) {
    fs.rmSync(SITE_DIR, { recursive: true, force: true });
    fs.cpSync(STARTER_DIR, SITE_DIR, { recursive: true });
    await git(["init", "-q"]);
    await git(["config", "user.email", "bot@user-generated-site"]);
    await git(["config", "user.name", "site-bot"]);
    await git(["add", "-A"]);
    await git(["commit", "-q", "-m", "initial site"]);
  }

  if (!fs.existsSync(path.join(LIVE_DIR, "index.html"))) {
    const res = await buildAndPublish();
    if (!res.ok) {
      console.error("Initial build failed; serving fallback page.\n" + res.log);
      writeFallbackLive();
    }
  }
}

// Discard everything the agent did — tracked changes and new untracked files —
// back to a known-good commit. `git clean` respects .gitignore, so node_modules
// and dist are left alone.
async function rollback(savedHead) {
  if (savedHead) await git(["reset", "--hard", savedHead]);
  await git(["clean", "-fd"]);
}

// Run the coding agent on a prompt, rebuild, and publish only if it all succeeds.
// opencode edits the working tree but does not commit, so the control plane
// commits on success and rolls the working tree back on any failure.
async function applyChange(prompt) {
  const head = await git(["rev-parse", "HEAD"]);
  const savedHead = head.code === 0 ? head.out.trim() : null;

  const args = ["run"];
  if (MODEL) args.push("--model", MODEL);
  args.push(prompt);
  const agent = await run("opencode", args, SITE_DIR);

  if (agent.code !== 0) {
    await rollback(savedHead);
    return { ok: false, error: "the coding agent failed", log: agent.out };
  }

  const built = await buildAndPublish();
  if (!built.ok) {
    await rollback(savedHead);
    return { ok: false, error: "the change broke the build, so it was reverted", log: built.log };
  }

  await git(["add", "-A"]);
  await git(["commit", "-q", "-m", "change: " + prompt.slice(0, 72)]);
  return { ok: true };
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => resolve(data));
  });
}

function serveStatic(req, res) {
  let target = resolveLivePath(LIVE_DIR, req.url);
  if (target === null) return sendJson(res, 400, { error: "bad path" });

  // SPA / clean-URL fallback: unknown extensionless path -> index.html.
  if (!fs.existsSync(target) && !path.extname(target)) {
    target = path.join(LIVE_DIR, "index.html");
  }
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    return sendJson(res, 404, { error: "not found" });
  }

  const type = contentType(target);
  if (type.startsWith("text/html")) {
    const html = injectWidget(fs.readFileSync(target, "utf8"));
    res.writeHead(200, { "content-type": type });
    return res.end(html);
  }
  res.writeHead(200, { "content-type": type });
  fs.createReadStream(target).pipe(res);
}

const server = createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/api/status") {
    return sendJson(res, 200, { busy });
  }

  if (req.method === "POST" && req.url === "/api/change") {
    if (busy) return sendJson(res, 409, { error: "a change is already in progress" });
    let prompt = "";
    try {
      prompt = (JSON.parse(await readBody(req)).prompt || "").toString().trim();
    } catch {
      return sendJson(res, 400, { error: "invalid request body" });
    }
    if (!prompt) return sendJson(res, 400, { error: "empty prompt" });

    busy = true;
    try {
      const result = await applyChange(prompt);
      return sendJson(res, result.ok ? 200 : 500, result);
    } finally {
      busy = false;
    }
  }

  if (req.method === "GET") return serveStatic(req, res);
  return sendJson(res, 405, { error: "method not allowed" });
});

// Only start when run directly (so test.mjs can import the pure helpers).
if (process.argv[1] === import.meta.filename) {
  initialize().then(() => {
    server.listen(PORT, () => {
      console.log(`user-generated-site running on http://localhost:${PORT}`);
      console.log(`  editable project: ${SITE_DIR}`);
      console.log(`  serving build:    ${LIVE_DIR}`);
      console.log(`  agent model:      ${MODEL || "(opencode default)"}`);
    });
  });
}
