// Self-check for the control plane's non-trivial pure logic:
// the invariant (box always injected) and path-traversal safety.
import assert from "node:assert";
import path from "node:path";
import { injectWidget, contentType, resolveLivePath } from "./server.js";

// Widget goes before </body> when present...
const withBody = injectWidget("<html><body><h1>hi</h1></body></html>");
assert(withBody.includes("ugs-input"), "widget must be injected");
assert(
  withBody.indexOf("ugs-box") < withBody.indexOf("</body>"),
  "widget must sit before </body>"
);

// ...and is still appended when there is no </body> (invariant holds regardless).
const noBody = injectWidget("<h1>bare fragment</h1>");
assert(noBody.includes("ugs-input"), "widget must be injected even without <body>");

// Content types.
assert.strictEqual(contentType("x/index.html"), "text/html; charset=utf-8");
assert.strictEqual(contentType("x/app.js"), "text/javascript; charset=utf-8");
assert.strictEqual(contentType("x/unknown.zzz"), "application/octet-stream");

// Path traversal must be rejected; normal paths resolve inside LIVE_DIR.
const live = path.resolve("/tmp/live");
assert.strictEqual(resolveLivePath(live, "/../../etc/passwd"), null, "must block traversal");
assert.strictEqual(resolveLivePath(live, "/"), path.join(live, "index.html"));
assert.strictEqual(resolveLivePath(live, "/assets/app.js"), path.join(live, "assets/app.js"));

console.log("ok");
