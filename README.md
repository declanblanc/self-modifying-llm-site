# user-generated-site

A near-blank site with one input box: **"What would you like to change about this
site?"** A visitor's prompt is handed to a real coding agent ([opencode]) that
edits the site's actual project; the control plane commits it and rebuilds. The
new build is served to everyone.

**The one invariant:** the input box always exists. It is injected by the server
at serve time, after the agent's build, so the agent literally cannot remove it.

## How it works

- `server.js` — control plane (never edited by the agent). Serves the last good
  build, injects the input box into every page, runs the agent on each prompt.
- `site/` — the starter project (Vite). Copied to `data/site/` on first run; that
  copy is the live, agent-editable git repo.
- `data/live/` — the last **successfully built** output. A change is published here
  only if its build succeeds; a broken change is reverted (`git reset --hard`) and
  the previous version keeps serving. So a bad prompt can't take the site down.

## Run locally

Requires Node ≥ 20, plus `opencode` and `git` for changes to work:

```sh
npm i -g opencode-ai         # or: curl -fsSL https://opencode.ai/install | bash
cp .env.example .env         # set OPENCODE_MODEL + your provider key
npm start                    # http://localhost:8787
```

Then open the URL, type a change, submit. First submit is slower (installs deps).

Run the self-check:

```sh
npm test
```

## Model / provider

Provider-agnostic via opencode. Set `OPENCODE_MODEL` (as `provider/model`) and the
matching key in `.env`. A cheap hosted model (OpenRouter) or a local `ollama/...`
model both work; see `.env.example`. opencode also supports `opencode auth login`
if you prefer stored credentials over env keys.

## Deploy on a home server (ThinkPad)

1. Clone the repo, `cp .env.example .env`, fill it in.
2. Install `opencode` (`npm i -g opencode-ai`) and `git` on the box.
3. Run as a service:
   ```sh
   # edit User + WorkingDirectory first
   sudo cp deploy/user-generated-site.service /etc/systemd/system/
   sudo systemctl enable --now user-generated-site
   ```
4. Expose it to friends without opening ports, using a Cloudflare Tunnel:
   ```sh
   cloudflared tunnel --url http://localhost:8787
   ```
   (Prints a public `https://…trycloudflare.com` URL. For a stable URL, set up a
   named tunnel per Cloudflare's docs.)

## Security

There is essentially none, by design (a toy for friends). Anyone with the URL can
make the agent edit files and run `npm install`, which executes package install
scripts on the host. Treat the box as untrusted: run it in a container/VM if you
care about your LAN, and don't put real secrets on it beyond the one provider key.
See the plan's "Stretch goals" for a gateway-model prompt filter.

[opencode]: https://opencode.ai
