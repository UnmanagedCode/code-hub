# code-hub

A **mobile-first webapp** for launching, monitoring, stopping, and sharing the other webapps in your `~/cc-projects/` workspace — from your phone. Sibling to `code-conductor`; same stack (a Node + Express backend, and a React + Vite + Tailwind v4 + shadcn/Radix frontend built into `frontend/dist` on `npm install`). Embedded in code-conductor, it follows code-conductor's light/dark theme and session-column width live; standalone, its theme follows the OS and the page is a 42rem column. On a wide screen an app's page shows beside the list.

## What it does

- **Discovers** every sibling project that declares a `.hub.json` manifest (plus their `code-conductor` worktrees). One exclusion: `:` is reserved as the worktree-id qualifier, so a directory whose own name contains one is never served — see the limitations below. A sibling dir with no `.hub.json` can still be made startable via **machine-local registration** — see below. A worktree with no manifest/registration of its own inherits its parent project's, so worktrees of a registration-only project (e.g. the embedded host `code-conductor`) still show up.
- **Starts** an app: runs its `start` command as a child process with a `PORT` injected — a free ephemeral one by default, or the app's fixed port (its Settings port, else the manifest's `port`) when it has one — and opens it at the address that works on the device you are on; a device that can't reach it, such as a phone away from home, opens it through a share. Apps can declare multiple named `routes` (e.g. a main page + an editor), each opened separately.
- **Lists the apps to open** in a compact, searchable list: inside code-conductor, the open session's worktree first; then the ones you pinned, then what runs or failed, then the rest by last edit (each app's last git commit date). See `docs/features.md`. One button per app starts it and then opens it, on a device that can't reach the app through a share that it asks about once; its row leads to the app's own page, with everything else.
- **Owns the lifecycle**: code-hub tracks the child's pid/process-group, so **Stop** and **Restart** work by killing that group. Stop works even if the project's source or worktree has since been deleted; Restart needs a source it can start again, and leaves the app running when there is none.
- **Auto-start and auto-share** (per app, from **Settings** on its page; a project's main checkout only, never a worktree): **auto-start** starts the app when code-hub boots, if it isn't already running (boot only — no restart on a crash); **auto-share** shares it on every start (Start, Restart, MCP `start_app` and `restart_app`, a boot auto-start) that doesn't already have a share to keep, once it is ready, with its own stored mode (LAN with its auth/TLS choice, cloudflared or tailscale) and the default login. Failures show in the app's row or on its page and never stop or roll back the start. The always-on host code-conductor (embedded) offers auto-share only — auto-start shows disabled — and is shared every time code-hub boots, a plugin-backend restart included.
- **No periodic refresh**: the list reloads after every action, on **Refresh**, and when you return to the tab; a start, an auto-share, or a link being made or checked is followed to its end by server-side settle waits (`GET /api/apps/:id/settled`).
- **Out-of-date detection**: records the project's git HEAD at launch; flags a running app when HEAD has since moved and offers a one-tap **Restart**.
- **Worktree versions**: serves a project's `code-conductor` worktrees (`<projectsRoot>/.worktrees/<project>/<key>`, app id `<project>:<key>`) — listed under **Versions** on the project's page, found by the search, and in the list while they run or have failed; each independently launchable. A project whose own checkout the root scan doesn't see still gets its worktrees listed: **embedded under code-conductor** the project itself is surfaced from the conductor's record — when that checkout has a `.hub.json` or a registration of its own — and they belong to it (see "Running under code-conductor"). Otherwise they are listed by themselves.
- **Share via cloudflared tunnel, Tailscale Funnel, or LAN, token-protected**: exposes a running app behind a local auth proxy (WebSocket-aware, so socket.io apps work). A share link (and its QR code) carries a per-share token, not credentials — opening it exchanges the token for an httpOnly cookie via a redirect, so the shared app's own relative `fetch()` calls keep working (a URL with embedded credentials breaks those in Chromium). Three modes: a **cloudflared quick tunnel** (public `*.trycloudflare.com` URL, TLS terminated by Cloudflare), a **Tailscale Funnel** (public `https://<machine>.<tailnet>.ts.net` URL, TLS terminated by `tailscaled` on this machine — unlike cloudflared's fresh random hostname per share, the hostname is **the same for every share**), or a **LAN share** (proxy bound to `0.0.0.0`, reachable from any device on the local network, HTTPS by default with a self-signed certificate — no `cloudflared` required). Also shows a username + password for Basic Auth, for curl/API clients that can't hold cookies and for a browser, which then stays logged in — `hub` + a random password per share, unless the app has a **default share login** (a per-app username and/or password set under **Settings** on the app's page or via `PUT /api/apps/:id/settings` — stored in `app-settings.json` and shown masked); both are editable live from the UI and persist (server-side, in memory) for as long as the share lasts, so a page refresh doesn't lose them. A share keeps its link and login through a Restart or a crash of the app, and is **paused** — forwarding nothing — while the app isn't serving; when it ends: `docs/protocol.md` → Paused shares. LAN mode is always available even when neither `cloudflared` nor Tailscale is, and can optionally **disable authentication entirely** (a per-share checkbox) — the proxy then forwards every request/upgrade with no gate at all, and the share URL carries no token or credentials.

## Quick start

Needs Node ≥22.12.

```sh
npm install               # installs dependencies and builds the UI (`prepare` → frontend/dist)
CONDUCTOR_PLUGIN_DATA_DIR=<dir> npm start   # serves the UI on http://127.0.0.1:7000; <dir> is an absolute path where code-hub keeps its data
npm run dev               # optional: Vite dev server, `/api` proxied to :7000 (override with PLUGIN_BACKEND)
```

Open the UI, and it lists every sibling project with a `.hub.json`. Override the port with `PORT`, the workspace scanned with `PROJECTS_ROOT`. Until the UI is built, the backend still starts but answers every UI path with a plain-text `503` ("UI not built — run npm install"); the API stays up. UI internals: `docs/architecture.md` → Frontend.

## The `.hub.json` manifest

Place a `.hub.json` at a project's root to make it servable:

```jsonc
{
  "start": "npm start",     // REQUIRED — a single blocking foreground command
  "name": "My App",         // optional display name (default: directory name)
  "healthPath": "/",        // optional HTTP path polled for readiness
  "readyWhen": "listening", // optional regex matched against stdout/stderr
  "port": 3000,             // optional FIXED port for this checkout (1024-65535);
                            //   omit for a free port. Worktrees always get a free
                            //   port. A busy fixed port refuses the start.
  "routes": [               // optional named URLs the app serves (default: one implicit "/")
    { "name": "Main",   "path": "/" },
    { "name": "Editor", "path": "/editor.html" }
  ]
}
```

- `start` must **bind `$PORT`** (injected by code-hub — a free port, or the app's Settings port / the manifest's `port` when set) and **stay up until killed**. code-hub launches it via `bash -lc` in its own process group; there is no separate stop command — code-hub stops the app by killing that group (SIGTERM, then SIGKILL after a 3s grace period).
- **Readiness**: `readyWhen` (stdout/stderr regex) → else `healthPath` (any HTTP response) → else a default TCP connect probe on `$PORT`. Bounded to 30s; on timeout the app stays running but is flagged readiness-unconfirmed. `readyWhen` is matched against a bounded window under a time limit, and nested-quantifier patterns are rejected at load — see `docs/protocol.md`.

## Machine-local registration (no `.hub.json` needed)

For a sibling dir you don't want to (or can't) add a `.hub.json` to, register it instead: `$CONDUCTOR_PLUGIN_DATA_DIR/registrations.json` is a hand-editable JSON object keyed by app id (a project's directory basename, or `<project>:<key>` for a worktree — the same `id` a real `.hub.json` would use), each value the same shape as a `.hub.json` body (`start` required; `name`/`healthPath`/`readyWhen`/`port`/`routes` optional). It's consulted only for a dir that has **no** `.hub.json` of its own — a real manifest, even a broken one, always wins over a registration. Two MCP tools manage it: `register_app` (`{ id, start, name?, healthPath?, readyWhen?, port? }` — `routes` isn't expressible in the tool's schema, add it by hand-editing the file directly) and `unregister_app` (`{ id }`). Apps sourced from the registry are otherwise identical to manifest-based ones (worktree classification, discovery, start/stop all behave the same). See `docs/protocol.md` for the full schema and precedence rules.

## Key defaults

| Setting | Default | Override |
|---|---|---|
| App port | a free ephemeral port | the app's **Settings** port, else optional `port` in `.hub.json` / `registrations.json` (default checkout only; worktrees always get a free port, and a busy fixed port refuses the start rather than moving) |
| UI port | `7000` | `PORT` |
| UI host | `127.0.0.1` | `HOST` |
| Projects root | parent dir of this repo | `PROJECTS_ROOT` (the conductor injects this when embedded, so the hub scans the conductor's own root) |
| cloudflared binary | `cloudflared` (from `PATH`) | `CODEHUB_CLOUDFLARED_BIN` |
| tailscale binary | `tailscale` (from `PATH`) | `CODEHUB_TAILSCALE_BIN` |
| LAN share TLS | on (HTTPS, self-signed) | Toggle per share from the **Edit** form (`TLS (HTTPS)`); `POST /api/apps/:id/share` accepts `tls?: boolean` (default on) |
| Default share login | `hub` + random password per share | per-app, in **Settings** on the app's page, or `PUT /api/apps/:id/settings` |
| Auto-start / auto-share | off | per-app (main checkouts only; the always-on host code-conductor takes `autoShare` only), in **Settings** on the app's page, or `PUT /api/apps/:id/settings` (`autoStart`, `autoShare`) |
| Runtime state | `$CONDUCTOR_PLUGIN_DATA_DIR/state.json`; every other file code-hub writes is listed in `docs/protocol.md` → Data dir | — |
| Machine-local registrations | `$CONDUCTOR_PLUGIN_DATA_DIR/registrations.json` | — |
| Host-relay rendezvous (shared secret, relay address) | `$CONDUCTOR_PLUGIN_DATA_DIR/relay/` (`relay.json` written by code-hub, `host.json` by the relay; dir `0700`) | the relay's `--projects-root` |
| Bridge-address fallback (ready apps forwarded at the container's bridge address) | on, as `bridgeFallback` in `$CONDUCTOR_PLUGIN_DATA_DIR/hub-settings.json` | **Hub settings** under the list, or `PUT /api/hub-settings`; a hand edit takes effect on the next start |
| App settings (default share login, fixed port, auto-start, auto-share, how other devices open the project) | `$CONDUCTOR_PLUGIN_DATA_DIR/app-settings.json` (mode `0600`, plaintext; migrated once at startup from an older `share-defaults.json`) | — |

## Trust model & limitations

- **Single-user, local, no auth, no DB.** code-hub runs the `start` command of any discovered `.hub.json` — treat the workspace as trusted code you own. Don't expose the code-hub UI itself to untrusted networks.
- code-hub only **reads** other projects and **runs their `start` command**; it never edits them.
- Sharing is **gated by default** in all three modes: opening a share link exchanges its token (in the URL, valid until the share ends) for an httpOnly cookie, so the shared document's own URL never carries credentials. HTTP Basic Auth (username `hub` + a per-share random password unless the app has a default share login, both editable live from the UI) remains available for curl/API clients that can't hold cookies, and for a browser, which then stays logged in. **Tunnel mode**: TLS is terminated by Cloudflare, so the token exchange, cookie, and any Basic Auth are encrypted in transit; authentication cannot be disabled for a tunnel share. **Tailscale Funnel mode**: the app is published on the internet at the node's MagicDNS name; TLS is terminated by `tailscaled` **on this machine**, which then forwards plain HTTP to the local auth proxy, so the token exchange, cookie, and any Basic Auth are encrypted across the internet hop. Authentication cannot be disabled for a tailscale share, and each **Funnel port** (443, 8443, 10000) holds **one tailscale share at a time** (a second attempt on a held port is refused with `409` naming the app that holds it). **LAN mode**: **TLS is on by default** — the proxy serves HTTPS with a per-share self-signed certificate (kept in memory only), so the token/cookie/Basic-Auth are encrypted on the LAN hop, and the cookies are marked `Secure`. Because the cert is self-signed, browsers show a one-time "connection is not private" warning to click through (no public CA can vouch for a LAN IP) — this is the expected first-visit UX. TLS can be turned off (falling back to **cleartext** plain HTTP) from the **Edit** form's **TLS (HTTPS)** toggle, or a per-share `tls: false`; only do that on a network you trust. Because http↔https can't switch on a live proxy, flipping the toggle **re-shares** the app — a fresh URL/QR and a reset password (back to the app's default login, if set) — unlike the authentication toggle, which flips the same share in place. A LAN share can also opt out of the gate entirely (a per-share checkbox) — no token, no cookie, no Basic Auth, requests/upgrades forward with no gate; only do this on a network you fully trust. Tokens/passwords live in server memory for the lifetime of the share (a page refresh re-reveals the password, the QR, and the Open magic-link; nothing about a live share is written to disk) and a share does not survive a code-hub restart in any mode (re-share for a fresh URL) — a tailscale share's *URL* is stable across restarts, but the share itself still ends with code-hub's process.
- **A default share password is stored in plaintext** in `$CONDUCTOR_PLUGIN_DATA_DIR/app-settings.json`, protected only by its `0600` file mode. `GET /api/apps/:id/settings` never returns it, but while a share seeded from it is live, `GET /api/apps` serves that share's real password (as `tunnel.password`, which Copy uses) — the on-screen mask is a shoulder-surfing measure, not a security boundary. See `docs/protocol.md` ("App settings").
- **A live share's Edit never changes the stored default login**, and the default can't be pinned from a live share: to keep a share's generated password as the default, type it into **Settings**.
- **A share outlives its app's process.** Once the process is gone, the gate still answers and everything past it gets a `503`; the proxy asks for the app's current port on every request, so another process that takes the old port is not reached through the link. **This follows the process, not the listener:** if the process stays alive but stops listening (a watcher whose server died), the share is not paused, and a visitor reaches whatever process binds that port next. Short windows also stay open between a crash and code-hub noticing it, and between code-hub picking a free port and the app binding it.
- **Auto-share at boot can open a public share unattended.** An app ticked for both auto-start and auto-share is shared as code-hub boots — for cloudflared or tailscale, at a public URL — with nobody at the UI. So is the always-on host code-conductor when ticked for auto-share, on every code-hub boot. An app code-hub *adopts* at boot (still running from before the restart) is never auto-shared.
- **No periodic refresh.** Changes nothing in the page caused — an app crashing later, a funnel dying, an older commit running, new projects or worktrees, the availability badges, a start from another tab or by MCP, the host relay connecting or dropping (which changes share URLs and Start URLs; `GET /api/apps` reflects it within seconds) — show on the next **Refresh** or tab return.
- **Tailscale Funnel shares** carry two limitations worth knowing before you hand the URL out:
  - **The URL is stable, not immutable.** It is the node's MagicDNS name, so it survives code-hub restarts and machine reboots — that stability is the entire reason this mode exists next to cloudflared. But it is the node's *identity*, and identity can churn: if the node ever re-registers under a name already taken in the tailnet (a container or VM rebuild is the usual cause), Tailscale appends a numeric suffix and the URL changes. A node that was `<machine>.<tailnet>.ts.net` becomes `<machine>-1.<tailnet>.ts.net`. code-hub re-reads the current name from `tailscale status` on every share, so a rename yields a correct new URL rather than a stale one, but a link handed out before the rename is dead.
  - **One tailscale share per Funnel port.** Each share runs on one of Funnel's public ports (443, 8443, 10000); a share on a port another app holds is refused with `409` naming that app. Pick another port or stop sharing that app first (see `docs/features.md`). (LAN and cloudflared shares are unaffected and can run alongside it.)
- **The UI is built on install.** `npm install` builds `frontend/dist` from devDependencies, so an install that skips them (`NODE_ENV=production`, `npm_config_omit=dev` — including in the environment of a code-conductor that runs the Library hook) leaves the UI unbuilt, and it answers `503` until a full `npm install`.
- **In a code-conductor worktree, build with `npm run prepare`, never `npm install`.** The worktree's `node_modules` is a symlink to the main checkout's, so `npm install` there would install into the main checkout. The worktree hook does not build, so a fresh worktree answers `503` until `npm run prepare` runs. `npm run prepare` and `npm test` (which builds first, then runs Vitest) still write Vite's and Vitest's small temp and cache files into the linked `node_modules` (details: `docs/architecture.md` → Frontend).
- **Projects on a code-conductor *registered (remote) system* are not served.** Their tree is on another machine, and code-conductor roots their worktrees on that machine too — neither is reachable by code-hub's filesystem scan, so such projects are dropped from the conductor overlay rather than listed for a directory that isn't here.
- **A directory name containing `:` is not servable.** code-hub identifies a worktree as `<project>:<key>`, so `:` is reserved: a project directory, or a worktree's project/key directory, whose name contains one is skipped even with a perfectly valid `.hub.json`. Without the reservation a project literally named `a:b` and the worktree `a/b` would claim the same id, and `.worktrees/a/b:c` and `.worktrees/a:b/c` would claim the same id as each other — two checkouts behind one row, with every Start/Stop/Share reaching whichever the filesystem happened to list first. The skip is logged to the server console whenever it cost you a servable app, and silent when it didn't. The log names the **skipped checkout**, which is not always the directory to rename: for `.worktrees/a/b:c` the offending component is in the named path, but for `.worktrees/a:b/c` the `:` is in the *project* component, so the fix is renaming `.worktrees/a:b` (and any `<projectsRoot>/a:b` checkout of the same project, which is refused for the same reason and logged separately). `register_app` refuses such an id too, naming the reservation.
- **Fixed ports** (a **Settings** port, else `port` in `.hub.json`/`registrations.json`) are per-checkout and deliberately strict:
  - A Settings port overrides the manifest's; blank falls back to it. It applies on the next start or restart.
  - The default checkout binds exactly the declared port. If that port is busy, **the start is refused** (`409`) — code-hub never falls back to a free one, since a fixed port that quietly moves is worse than no fixed port at all. A consequence worth knowing: a **rapid restart can hit `EADDRINUSE`** while the previous child's socket is still draining, and it refuses rather than moving. Retry a moment later.
  - **Worktrees never inherit a fixed port** — they always get a free one, so a worktree and its parent checkout can run side by side. This holds even though git carries the parent's `.hub.json` (fixed port included) into the worktree.
  - **LAN share on the fixed port depends on how the app binds**, which code-hub can't control (it injects only `$PORT`). An app that binds **loopback only** leaves the LAN addresses free, so the gated LAN share takes the app's own port. An app that binds **all interfaces** (`0.0.0.0` — what a plain `app.listen(PORT)` does) already holds that port on every address; its gated share **falls back to a free port**, with a warning on the app's page. That warning matters: such an app is already answering on the LAN at the fixed port with **no authentication** — a fixed port doesn't create that exposure, it just makes it predictable. Bind loopback-only if you want the gate to be the only way in. The same fallback can also be caused by an *unrelated* process holding that LAN port, which means something quite different (your app isn't LAN-reachable at all), so code-hub tries to establish which case it is. It errs toward warning: it stays quiet only when it positively shows the holder is *not* your app, and warns whenever it can't tell — including on macOS and Windows, where the check it relies on can't run at all. It never claims exact attribution; a squatter and your app look identical at the socket level.

## Running under code-conductor

code-hub is the first `code-conductor` plugin: `conductor.plugin.json` (repo root) declares its start command, `GET /api/health` liveness path, and an MCP endpoint (`POST /api/mcp`, tools `list_apps`/`start_app`/`restart_app`/`stop_app`/`register_app`/`unregister_app`) that mirrors the HTTP API. Standalone use (`npm start`) needs `CONDUCTOR_PLUGIN_DATA_DIR` set (code-conductor sets it for you) — the plugin manifest and MCP endpoint are inert unless a conductor calls them. How the UI loads the conductor's bridge and theme, and how it behaves without them: `docs/architecture.md` → code-conductor plugin integration, Frontend. See `docs/protocol.md` for the MCP contract and the UI's CSP.

When embedded, code-hub also asks the conductor where each project's tree actually is (`GET $CONDUCTOR_URL/api/projects`), and uses that answer as a strictly additive **overlay** on its own filesystem scan. The scan only sees directories directly under the projects root, so a project whose tree lives elsewhere — outside the root, or nested under a dot-dir the scan skips, like `.plugins/` — is invisible to standalone code-hub however servable it is. The overlay surfaces those projects as ordinary apps at their real path, with real git info and a working Start, on the same terms as any other project: a `.hub.json` or a `registrations.json` entry is required, and without one it isn't listed at all, exactly as for a manifest-less directory under the root. Their worktrees (which the conductor nests at `<projectsRoot>/.worktrees/<project>/<key>` whatever directory the tree itself lives in) then have a main checkout to belong to. **The filesystem scan always wins**: the overlay is consulted only for a name the root scan produced no directory for. Every failure keeps the last good answer: conductor down, restarting, slow (past `FETCH_TIMEOUT_MS` in `src/conductorProjects.js`), or answering with a non-2xx, non-JSON or non-array body changes nothing — the listing keeps whatever the last successful answer supplied, and code-hub retries after a few seconds. Each failure streak is logged once to the server console, naming the cause, and the next successful refresh logs a recovery note. The first fetch is awaited at boot, so a slow conductor can delay startup by up to that budget. A *successful* answer always replaces it, including one that lists nothing code-hub can use. Only with no successful answer yet (including standalone) is the listing purely filesystem-derived. At most one conductor call every 5 seconds, never on the request path.

When embedded, code-hub surfaces the host `code-conductor` checkout as an **always-on** app without needing a `.hub.json` of its own. It locates the checkout from the `CONDUCTOR_PROJECT_DIR` env var the conductor injects — so it shows up even when the conductor's own checkout lives **outside** the scanned `PROJECTS_ROOT` (a conductor with a custom root). Older conductors that don't inject `CONDUCTOR_PROJECT_DIR` fall back to discovering a `code-conductor/` dir under the root via an **internal, process-lifetime-only registration** (never persisted, not exposed via `register_app`). Running code-hub standalone (no `CONDUCTOR_*` env vars), `code-conductor` doesn't show up at all unless separately given a `.hub.json` or a machine-local registration.

## Host relay (code-hub in Docker)

In a **bridge-networked container**, a LAN share's URL is the container's bridge address, which no other device can reach, and no app port is published to the host. The **host relay** (`relay/relay.py` + `relay/protocol.json`, Python ≥3.9, standard library only) runs on the Docker host and fixes both, with **no configuration**:

- **LAN shares** appear on the host's LAN address; TLS and the auth gate stay end to end inside code-hub.
- **Every running app is mirrored on the host's `127.0.0.1`** once it is ready (or, not confirmed ready, once its port is listening), and its Start URL shows that address while mirrored.

```sh
python3 relay/relay.py      # from the code-hub checkout, on the host (Windows: py -3 relay\relay.py)
make relay                  # the same, via the checkout's Makefile (run `make help` for PYTHON / ARGS)
```

No env and no flags: the relay finds code-hub's store by walking up from its own directory, and the two meet through `$CONDUCTOR_PLUGIN_DATA_DIR/relay/` (under code-conductor `<projectsRoot>/.code-conductor/plugins/data/code-hub/relay/`) — code-hub writes the shared secret there, the relay writes its listen address — whatever the start order. code-hub dials out and holds one mutually authenticated session (the secret never crosses the wire); the host listeners live exactly as long as that session. A relay problem never fails a share — it falls back to the container's own addresses and says why; without a relay, such a share is flagged container-internal: the panel warns and hides the QR.

Independently of the relay, code-hub forwards each ready app at the bridge address (the bridge-address fallback, on by default; `bridgeFallback` in `hub-settings.json`, see Key defaults).

Per-platform setup, discovery, `--advertise`, all flags, a systemd unit, the security model and limitations: `docs/host-relay.md`.

## Testing

```sh
npm test                   # rebuilds the UI (npm run prepare) so tests/dist.test.mjs checks
                           #   the current source, then the node:test suite (no network,
                           #   uses fakes), the frontend typecheck (tsc -p frontend) and Vitest
npm run test:web           # just the Vitest suite
CODEHUB_PYTHON=python3.9 npm test # the interpreter the host-relay tests spawn
                                  #   (default python3; win32: py -3; needs ≥3.9)
CODEHUB_SKIP_PYTHON=1 npm test    # skip the host-relay tests explicitly; without
                                  #   this, a missing or too-old Python FAILS them
RUN_REAL_CLOUDFLARED=1 npm test   # also runs the real-cloudflared smoke test
RUN_REAL_TAILSCALE=1 npm test     # also runs the real-tailscale smoke tests — these
                                  #   open a REAL public Funnel on this node for a
                                  #   few seconds (they pin that killing the funnel
                                  #   process removes the funnel config). The
                                  #   end-to-end gate check additionally needs this
                                  #   host to resolve its own MagicDNS name, and
                                  #   skips with a reason when it can't.
```

## Docs

- `docs/features.md` — UI and user-facing features
- `docs/protocol.md` — `.hub.json` schema + HTTP API
- `docs/architecture.md` — modules, process/state lifecycle, test patterns
- `docs/host-relay.md` — the host relay for code-hub in a bridge-networked container (LAN shares on the host's LAN, apps mirrored on its loopback): setup, discovery, flags, security model, limits

## License

This project is licensed under the GNU Affero General Public License v3.0 or later (AGPL-3.0-or-later). Copyright (c) 2026 UnmanagedCode. See [LICENSE](LICENSE) for details.
