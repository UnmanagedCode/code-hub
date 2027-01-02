# Protocol: `.hub.json` manifest + HTTP API

## `.hub.json` (project root)

| Field | Type | Required | Meaning |
|---|---|---|---|
| `start` | string | **yes** | Blocking foreground command. Must bind `$PORT` and stay up until killed. Run via `bash -lc` in its own process group with `env.PORT` set to the app's port: the app's Settings `port`, else the manifest's `port`, on a non-worktree checkout, otherwise an allocated free port. |
| `name` | string | no | Display name (default: directory basename). |
| `healthPath` | string | no | HTTP path polled for readiness; any HTTP response = ready. |
| `readyWhen` | string | no | Regex matched against the child's stdout/stderr, read back from its log file (see "App output logs"), to detect readiness. Matched in bounded windows under a time limit; see "`readyWhen` matching" below. |
| `port` | integer | no | Fixed port for the **default checkout**; `1024`–`65535`. When absent, a free ephemeral port is allocated on every start. Worktrees always get a free port and never inherit this. An app's Settings `port` overrides it. A busy fixed port **refuses the start** (`409`) rather than falling back — a port that quietly moves defeats the point of pinning it. |
| `routes` | array | no | Named URLs the app serves. Non-empty array of `{ name, path }`; `name` a non-empty string, `path` a string starting with `/`. When absent, a single implicit route at `/` is used. |

Readiness precedence: `readyWhen` → `healthPath` → default TCP connect probe on `$PORT`. A start moves from `starting` to:

| Status | When | Then |
|---|---|---|
| `ready` | the check passes | — |
| `unconfirmed` | the limit (`READY_LIMIT_MS` in `src/runner.js`, 30s) passes with the process alive; `error` is `nothing is listening on port <port> after 30s`, `no answer from <healthPath> after 30s` or `no output matched readyWhen /<pattern>/ within 30s` | the check goes on every `LATE_POLL_MS`; passing turns the app `ready` and clears `error` |
| `unconfirmed` | the check itself fails (the `readyWhen` match deadline); `error` is its message | the check ends; the app stays `unconfirmed` |
| `crashed` | the start command exits, or never spawns, before `ready` (an exit while `unconfirmed` included) | — |

An `unconfirmed` app's process is alive: it has its port, URLs and routes, Stop, Restart and Share work on it, and Start answers `409`. It is not auto-shared, then or if it turns `ready` later. Validation rejects missing/empty `start`, non-string optionals, a `routes` value that isn't a non-empty array, any route entry missing `name` or with a `path` not starting with `/`, a `port` that isn't an integer in `1024`–`65535` (`"port" must be an integer between 1024 and 65535 (got 80)`), and a `readyWhen` that is not a valid regex or nests a repeating quantifier (`"readyWhen" nests a repeating quantifier inside a repeated group ("(a+)+"), …`) — loudly, naming the offending file (e.g. `routes[1].path is required and must start with "/"`). Rejecting a bad `port` at validation time means it surfaces as a `manifestError`/`400`, never as an opaque child crash. A broken manifest surfaces as a non-startable app (with `manifestError`), not a hidden one.

**`readyWhen` matching** (constants in `src/readyWhen.js`):
- Each poll tick tests only output that arrived since the last tick plus `READY_OVERLAP_CHARS` of tail, cut into slices of at most `READY_WINDOW_CHARS`; consecutive slices overlap by `READY_OVERLAP_CHARS`.
- A match whose text is at most `READY_OVERLAP_CHARS` long is always found, including one split across two output chunks. A match longer than `READY_WINDOW_CHARS` is never found; in between is not guaranteed.
- `^` and `$` (no `m` flag) anchor to slice edges, so they can also match where a slice starts or ends mid-output. Don't rely on them for line boundaries.
- All slices of one tick must finish within `READY_MATCH_DEADLINE_MS`. Past it, matching stops and the app reads `unconfirmed` with an error naming the pattern (`readyWhen /<pattern>/ exceeded its <n>ms match deadline and was stopped`); the process keeps running and can be stopped or restarted as usual.
- Rejected at load: invalid regex syntax (`"readyWhen" is not a valid regular expression (…)`), and a repeated group that contains a repeating quantifier (`"readyWhen" nests a repeating quantifier inside a repeated group ("(a+)+"); this shape is rejected because patterns of it can backtrack exponentially …`). The rule is a conservative syntactic one: it rejects every pattern of that shape, including ones that happen to run in polynomial time. Repeating quantifiers are `*`, `+`, `{n,}` and `{n,m}` with `m >= 2`, lazy or not; `?`, `{n}`, `{0,1}` and `{1,1}` are not. Rejected: `(a+)+`, `(\w+\s?)+$`, `(a{1,5})+`, `(?:x*y)*`. Accepted: `(ab)+`, `(a?)+`, `(a+)b+`, `(a+){0,1}`, `[(a+)+]`.
- The load-time check is a heuristic. It does not catch overlapping alternation under repetition (`(a|a)+$`), adjacent overlapping quantifiers (`.*a.*b.*c`) or backreferences; the slice size and the deadline bound those.

There is **no `stop` command**: code-hub owns the lifecycle and stops an app by killing the tracked process group (SIGTERM, then SIGKILL after a 3s grace period).

## Data dir: `$CONDUCTOR_PLUGIN_DATA_DIR`

Every file code-hub persists (logs, `registrations.json`, `app-settings.json`, `hub-settings.json`, `pins.json`, `state.json`, `hub-errors.log`, `login-key`, `lan-certs/`, the `relay/` rendezvous dir) lives in its data dir, `$CONDUCTOR_PLUGIN_DATA_DIR` — under code-conductor `<projectsRoot>/.code-conductor/plugins/data/code-hub/`. This page and the others write paths relative to it.

- The variable must be a non-empty absolute path. Otherwise boot exits non-zero, printing `CONDUCTOR_PLUGIN_DATA_DIR is not set — code-hub keeps its data in the directory code-conductor provides; to run code-hub standalone, set CONDUCTOR_PLUGIN_DATA_DIR to an absolute directory path` (a relative or empty value prints `… must be an absolute path (got …)`). Error code `ENODATADIR`.
- Standalone: `CONDUCTOR_PLUGIN_DATA_DIR=<dir> npm start`. code-hub creates `<dir>` lazily on first write.
- `PROJECTS_ROOT` still names the scanned projects root; it is not the data dir's base.

## App output logs: `$CONDUCTOR_PLUGIN_DATA_DIR/logs/`

- code-hub opens `<id>.log` (`O_APPEND`) and hands the fd to the app as both stdout and stderr; the app doesn't open it. `<id>` is `encodeURIComponent(app id)` (`appLog.logFile`). Directory mode `0700`, file mode `0600`. A failed open fails the start with the path in the error.
- Stdout and stderr are interleaved in the order of the app's `write(2)` calls; an app's own stdio buffering can reorder its logical output.
- Every start (Start, Restart, auto-start) truncates the file and deletes `<id>.log.1`.
- The app's process holds the fd it was handed, so it keeps being written across code-hub restarts; an adopted app's output is readable there. An adopted app with no log file has no recoverable output (see `docs/architecture.md` → Startup reconciliation).
- Rotation: every `LOG_SWEEP_MS`, any log over `LOG_CAP_BYTES` has its last `LOG_CAP_BYTES` copied to `<id>.log.1` (one generation, overwriting the previous; older bytes are dropped, and since the cut is byte-based the kept text can begin mid-line or mid-character) and is then truncated. Skipped for an app whose start is in progress (any readiness kind: the file is claimed from the start until it settles).
- Retention: the `.log`/`.log.1` of an id that is not running and not mid-start is deleted once its last write is older than `LOG_RETENTION_MS`; an orphan `.log.1` likewise. A running app's log is never deleted. Stopping an app keeps its log.
- Limitations: lines written between the copy and the truncate are lost. Nothing rotates while no code-hub runs, so the log can grow far past `LOG_CAP_BYTES`; the first sweep at boot keeps only its last `LOG_CAP_BYTES` in `.log.1` and drops the rest of the backlog. That `.log.1` stays until the next rotation overwrites it, the app's next start deletes it, or — for an id that is not running — retention removes it after `LOG_RETENTION_MS`.
- Constants live in `src/appLog.js`. `GET /api/apps/:id/log` (below) serves the end of an app's output; `App.error` carries the crash tail. MCP `list_apps` in json format carries a crashed app's whole retained output ring as `output` (`outputTruncated` when the ring dropped older bytes) and the file's path as `logFile`.

## Hub error log: `hub-errors.log` (`$CONDUCTOR_PLUGIN_DATA_DIR/hub-errors.log`)

The hub's own crash record, written only by a direct `node server.js` run (`installProcessGuards()` in `src/processGuard.js`; `start()` alone installs nothing). Directly in the data dir, not under `logs/` (the app-log sweep owns that). Mode `0600`.

- One JSON line per record: `at` (ISO time), `kind`, `action`, `stream` (only for `stdioError`), `code` (`error.code` or `null`), `message` (`error.message`, or the inspected value for a non-`Error`), `stack` (or `null`). `message` and `stack` are each cut to `MAX_FIELD_CHARS`.
- Policy by `kind`:

| `kind` | When | `action` |
|---|---|---|
| `stdioError` | an `'error'` event on the hub's own `process.stdout` / `process.stderr` (e.g. `EPIPE` once the reader is gone) | `continue` |
| `unhandledRejection` | a rejection with no handler | `continue` |
| `uncaughtException` | a synchronous throw reaching the top | `exit` — recorded first, then exit code `1` |

- Bound: when a record would take the file past `ERROR_LOG_CAP_BYTES`, the file is renamed to `hub-errors.log.1` (one generation, overwriting the previous) and a fresh file begins. Constants live in `src/errorLog.js`.
- Writing is synchronous and never throws; it is a no-op returning `false` when the data dir is unset or unwritable, and creates nothing eagerly.
- Cause: `console.*` swallows stream errors, so console output into a closed peer is harmless. A direct `process.stdout.write` / `process.stderr.write` after the peer closes emits an unhandled `'error'` that Node turns into exit code `1`. No hub code does that directly today; the stdio guard exists to record and survive the next one.
- Limitations: no endpoint serves the file. After a stdio error, output to that stream is lost (the other stream still works). Only the first error per stream is recorded.

## Machine-local registration: `registrations.json` (`$CONDUCTOR_PLUGIN_DATA_DIR/registrations.json`)

A JSON object keyed by **app id** — a project's directory basename, or `<project>:<key>` for a worktree (see "Worktree manifest inheritance") — each value the same shape as a `.hub.json` body above (validated with the identical schema — `start` required, `name`/`healthPath`/`readyWhen`/`port`/`routes` optional). Fills in a manifest for a project dir or worktree checkout that has **no** `.hub.json` of its own; a real `.hub.json`, even a broken one, always wins over a registration for the same id. Managed via the `register_app`/`unregister_app` MCP tools below, or by hand-editing the file directly (needed for `routes`, since it isn't expressible in `register_app`'s tool schema).

Robustness, mirroring `.hub.json`/`state.json` conventions: whole-file JSON that fails to parse, or isn't a JSON object, is logged (`console.warn`) and treated as an empty registry — it never hides real `.hub.json` apps. A per-entry validation failure (e.g. missing `start`) surfaces that one app as non-startable with `manifestError`, exactly like a broken `.hub.json` does. A registry entry whose key names no discovered app is logged and skipped — no phantom app. One exception is deliberately silent: a key naming a project with at least one **servable** worktree under `<projectsRoot>/.worktrees/` never warns, since that registration is legitimately consumed by those worktrees (the adopted / out-of-root project case). "Servable" excludes a checkout refused for the reserved `:` (below) — nothing consumes a refused one, so a key whose only worktrees are refused **does** warn as orphaned, on every listing, alongside the refusal warning naming the checkout. If you are hand-editing this file, that pair of warnings is the signal to rename the offending directory rather than to re-add the key.

## App settings: `app-settings.json` (`$CONDUCTOR_PLUGIN_DATA_DIR/app-settings.json`)

Per-app settings (`src/appSettings.js`): the default login a **new** share of the app starts with, in every mode; the app's fixed port; whether code-hub starts the app at boot; how it shares the app once a start reaches ready; and how the project opens on devices that can't reach its apps. Managed via `GET`/`PUT`/`DELETE /api/apps/:id/settings` (below), which the **Settings** on an app's page uses.

- **Shape:** `{ "<id>": { "username"?: string, "password"?: string, "autoStart"?: true, "autoShare"?: { "mode": "tunnel"|"lan"|"tailscale", "auth": boolean, "tls"?: boolean, "funnelPort"?: 443|8443|10000 }, "port"?: number, "openVia"?: { "mode": "tunnel"|"lan"|"tailscale", "funnelPort"?: 443|8443|10000 } } }`, keyed by **exact app id**. A worktree (`<project>:<key>`) does **not** inherit its parent project's entry, except `openVia`, which is read from the project's.
- **Per field, independently:**

  | Field | Unset means | Set means |
  |---|---|---|
  | `username` | `hub` | every new share's Basic-Auth username |
  | `password` | a CSPRNG password per share | every new share's password (masked in the UI, `passwordIsDefault: true`) |
  | `autoStart` | off (stored only as `true`) | `appManager.autoStartAll()` starts the app at boot when it isn't already running |
  | `port` | the manifest's `port`, else a free port | the fixed port of every start of the app, overriding the manifest's; an integer in the fixed-port range (`isValidFixedPort`, `MIN_FIXED_PORT`–`MAX_FIXED_PORT` in `src/projects.js`). `start` normalises the stored value: a hand-edited canonical integer string (see `readPort` in `src/appSettings.js`) in range is read as the integer; any other stored value, an out-of-range integer or a zero-padded string included, makes `start` refuse a main checkout with `400` (MCP code `SETTINGS_INVALID`). A worktree ignores the stored port, so it never refuses. The settings API and the listing's `settings.port` report the stored value as-is |
  | `autoShare` | off | every start of the app (`start`, `restart`, MCP `start_app`/`restart_app`, boot auto-start) shares it with these options once readiness settles to `ready`, with the default login above — except a start that began with a live share, which is kept as it is (nor does ending the share during that start bring an auto-share). An app that settles `unconfirmed` is not shared (`autoShareError`: `app was not confirmed ready — not shared`), even if it turns `ready` later. For the always-on host code-conductor (never started by code-hub): `appManager.autoShareAlwaysOn()` shares it at every code-hub boot, unless it already has a share |

  | `openVia` | ask | how a device that can't reach the project's apps opens them. On the **project's** entry only, and used by all its worktrees. Written by `POST …/reach` and `PUT …/open-via`; the settings `PUT` doesn't take it. `funnelPort`: the port the main checkout's first such tailscale share got, tried first from then on |

  An entry with none of these (`STORED_KEYS` in `src/appSettings.js`) is deleted, never kept. `autoShare` is stored **normalised** by the same validation `POST …/share` uses (`validateShareOptions` in `src/shareOptions.js`): `auth` defaults to `true`, `tls` is kept for `lan` only and defaults to `true`, `funnelPort` is kept for `tailscale` only and defaults to `443`, any other key is dropped. A stored `tailscale` `autoShare` with no `funnelPort` is read — and reported by `GET …/settings` and the listing's `settings.autoShare` — as `funnelPort: 443`; the file itself is not rewritten.
- **Main checkouts only:** `autoStart`, `autoShare` and `port` act on a project's main checkout. Enabling any (`autoStart: true`, a non-null `autoShare`, or a non-null `port`) for a **worktree** is refused with `400` (`auto-start, auto-share and a fixed port apply only to a project's main checkout — '<id>' is a worktree`). The **host code-conductor** (`alwaysOn`) takes `autoShare`; `autoStart: true` or a non-null `port` for it is refused with `400` (`auto-start and a fixed port don't apply to '<id>' — it is the host code-conductor, which is always on (auto-share does apply)`), the whole body included. A refused body writes nothing. Clearing them is always accepted, and a hand-written `autoStart` on the host conductor's entry is ignored (`autoStartAll()` excludes it). Whether an id is a worktree comes from discovery (or the running record of a source-removed app), never from the id's shape. A hand-written toggle or port on a worktree entry is ignored: no auto-start, no auto-share, a free port; a hand-written port on the host conductor's entry is ignored too (code-hub never starts it).
- **Location:** always under `$CONDUCTOR_PLUGIN_DATA_DIR/`, never in a project tree.
- **Mode `0600`:** every write goes to a tmp file created `0600`, `chmod 0600`, then renamed over the file — so the file is owner-only even if it pre-existed looser. `state.json`/`registrations.json` are written with the process umask. **Plaintext at rest** — the file mode is the only protection.
- **Read on every call** (no in-memory cache). Writes (`update`/`clear`) are serialised in-process, so concurrent PUTs for different ids don't drop each other's entry.
- **Corrupt file:** invalid JSON is renamed to `app-settings.json.corrupt` (chmodded `0600`, since it may still hold passwords) with a `console.warn` that omits the parse error (its message can quote the file), and treated as empty; valid JSON that isn't an object is warned about and treated as empty.
- **Not auto-deleted** when an app is unregistered or removed; `DELETE …/settings` clears a stale entry.
- **Migration from `share-defaults.json`** (`migrateLegacyFile()`, first thing in `appManager.init()`): `share-defaults.json` present and `app-settings.json` absent → renamed to `app-settings.json` (contents unchanged — its `username`/`password` entries are valid entries here, with both toggles off) and chmodded `0600`. Both present → neither is touched, `app-settings.json` is used, and a `console.warn` names both paths. Otherwise nothing happens. Idempotent.

## Hub settings: `hub-settings.json` (`$CONDUCTOR_PLUGIN_DATA_DIR/hub-settings.json`)

Hub-wide settings (`src/hubSettings.js`, filename `HUB_SETTINGS_FILENAME`). Managed via `PUT /api/hub-settings` (below), which the UI's **Hub settings** dialog uses; the current values ride on every `GET /api/apps` as `hubSettings`.

- **Shape:** `{ "bridgeFallback": boolean }`.

  | Field | Default (file or key absent) | Meaning |
  |---|---|---|
  | `bridgeFallback` | `true` | open each ready app, and each `unconfirmed` one whose port is listening, at the container's bridge address (WSL 2 VM's NAT address) through an in-process forwarder (see "`urls`" under the `App` shape) |

- **Invalid file:** unreadable, invalid JSON, not a JSON object, or a non-boolean `bridgeFallback` → a `console.warn` naming the path (never quoting the parse error) and the defaults. The file is left as it is.
- **Read once per path** and cached: a **hand edit takes effect on the next code-hub start**. `PUT /api/hub-settings` updates the cache and applies at once.
- **Writes:** serialised in-process; tmp file → rename, mode `0644` (nothing secret).
- No migration: an absent file means the defaults.

## Pins: `pins.json` (`$CONDUCTOR_PLUGIN_DATA_DIR/pins.json`)

The pinned apps (`src/pins.js`, filename `PINS_FILENAME`), managed by the `…/pin` routes below; the list rides on every `GET /api/apps` as `pins`.

- **Shape:** a JSON array of app ids in pin order, e.g. `["web","api"]`. No file = the default list: `["code-conductor"]` (the host conductor's id) when embedded in code-conductor, `[]` standalone. Reading writes nothing; the first change that alters the default writes the whole list. An existing file is taken as it is, `[]` included.
- **Read on every call** (no cache), so a hand edit shows on the next listing.
- **Invalid file:** invalid JSON, or not an array → renamed to `pins.json.corrupt`, a `console.warn` naming the path (without the parse error), and the list is the default one, as with no file. Entries that aren't non-empty strings, and repeats (the first wins), are skipped with a `console.warn` and dropped from the file at the next change. A file that exists but can't be read is an error (`500`), never an empty list.
- **Dormant pins:** an id that names no listed main checkout keeps its place and has no effect. Removing or unregistering an app leaves its pin; `DELETE …/pin` never `404`s, so it can be removed.
- **Concurrency:** operations run one at a time and each changes the stored list rather than replacing it, so changes to different pins from different clients are all kept. Pinning a pinned id and unpinning an unpinned one succeed and change nothing.
- **Writes:** tmp file → rename; an operation that leaves the order unchanged writes nothing.

## Login key: `login-key` (`$CONDUCTOR_PLUGIN_DATA_DIR/login-key`)

The key that signs the share proxy's login cookies (`src/loginKey.js`, filename `LOGIN_KEY_FILENAME`; cookies below).

- **Format:** random bytes (`KEY_BYTES`) in unpadded base64url plus a newline (`VALID`), mode `0600`.
- **Read on every share**, not cached and not created at boot.

| State | Result |
|---|---|
| missing | a new key is written (tmp file → `chmod 0600` → rename) |
| malformed | the same, with a `console.warn` that doesn't quote the content |
| can't be read or written (any other error) | the file is left alone, a `console.error`, a random key for this share only: its logins end with the share, and the share itself works |
| two shares at once in one process | serialised, so both get the same key |
| two code-hub starts race | the last rename wins, and both processes read that key from their next share on; people who logged in to one share may have to log in once more |

## LAN certificates: `lan-certs/` (`$CONDUCTOR_PLUGIN_DATA_DIR/lan-certs/<encodeURIComponent(id)>.pem`)

Each app's own self-signed certificate, served by its LAN shares over TLS (`src/lanCert.js`, directory `LAN_CERTS_DIRNAME`, path `lanCertFile(id)`). Every share of the app serves it, before and after a code-hub restart, so its fingerprint stays the same. A worktree is an app of its own (`<project>:<key>`; `:` is `%3A` in the filename).

- **Format:** the private key PEM followed by the certificate PEM, in one file, mode `0600`. The key is in no HTTP or MCP answer, in no other file and in no log.
- **Names (SAN):** `localhost`, `127.0.0.1`, the machine's LAN IPv4s and the host relay's advertised addresses, as known when the certificate is made. It is never reissued for an address that appears later, such as that of a relay that connects after a share at boot. A client that compares only the fingerprint doesn't notice; one that trusts an imported copy still warns at an address it lacks.
- **Expiry:** not checked; an expired certificate is served on. A certificate is valid for the `validityDays` default of `generateSelfSigned` (`src/selfsigned.js`).
- **Read on every TLS LAN share**, not cached and not created at boot.
- **Kept** when the app is unregistered or removed: an app that takes the same id serves the same certificate.
- **To get a new one:** stop sharing, delete the file, share again. Whoever accepted the old fingerprint is asked again.

| State | Result |
|---|---|
| missing | a new certificate is made and written (tmp file → `chmod 0600` → rename) |
| not a usable key and certificate | the same, with a `console.warn` that names the file and doesn't quote the content |
| can't be read or written (any other error) | the share fails with that error; the file is left alone, and so is a share the app already has |

## In-memory registration (process-lifetime only, never persisted)

Same schema/validation as `registrations.json`, but held in a module-level `Map` (`registerInMemory`/`unregisterInMemory` in `src/projects.js`) instead of on disk — it is never read from or written to `registrations.json`. Precedence for a dir with no `.hub.json`: in-memory wins over a disk registry entry for the same id; a real `.hub.json` still wins over either. Apps sourced this way carry `source: "memory"`. Not exposed via `register_app`/`unregister_app` — those tools remain disk-only. Currently used for exactly one purpose: `appManager.init()` registers the host `code-conductor` checkout this way when code-hub runs embedded (see `docs/architecture.md`), since the conductor carries no `.hub.json` of its own.

## Worktree manifest inheritance

For a project on code-conductor's **local system** — the only kind code-hub scans — cc nests every worktree at `<projectsRoot>/.worktrees/<project>/<key>` (its `LOCAL_WORKTREES_DIRNAME`), whatever directory the project's own tree lives in. (A project on a registered remote system gets a different root — that system's configured `worktreesDir`, else a `.worktrees` beside the project's tree — which never lands under the scanned root.) The intermediate directory name **is** the parent project by construction, so parenthood is read straight off it: nothing about `<key>` is inspected, and **no `<projectsRoot>/<project>` directory is required** — an adopted / out-of-root project's worktrees still surface (with the project's own row when the conductor overlay below supplies one, else listed by themselves). Such a worktree is resolved with the same precedence as any other dir — its own `.hub.json`, then its own in-memory registration, then its own disk registration — all keyed by its app id, `<project>:<key>`. Only when none of those exist for the worktree itself does it fall back to its **parent** project's manifest, resolved with that same precedence (parent's `.hub.json` → parent's in-memory registration → parent's disk registration), inheriting the parent's `source`. This is what lets worktrees of an in-memory-registered project (e.g. the host `code-conductor` when code-hub runs embedded, see `docs/architecture.md`) surface at all, since such a project has no `.hub.json` for git to carry into the worktree checkout. The parent resolves by **name**, against its directory and both registries, so an out-of-root parent can still donate a manifest via a registration. That directory is `<projectsRoot>/<project>` unless the conductor overlay (below) knows the project's real tree and the root scan produced no directory of that name — in which case it is the recorded tree, so an out-of-root parent's own `.hub.json` donates too, not just a registration. If the parent itself has no manifest source, or its own manifest source is broken, the worktree is not inherited into and is skipped entirely — a broken parent manifest never surfaces as an error on the worktree, and never fails discovery. A worktree's **own** broken manifest/registration does surface, as a non-startable app still carrying `isWorktree: true` and its `project`.

**`port` is always stripped from a worktree entry** (`manifest.port` reads `null`), whatever its source. A fixed port is per-checkout, so this applies to both routes by which a worktree could acquire one: the parent-manifest fallback above, and the far more common case of git carrying the parent's tracked `.hub.json` — fixed port included — into the worktree checkout. Enforced once in `discoverApps()`, so every consumer sees a worktree as dynamically-ported without having to re-check.

## Conductor project overlay (embedded only)

Surfaces the projects code-conductor knows about that code-hub's own filesystem scan cannot see — their tree is outside `PROJECTS_ROOT`, or nested under a dot-directory the root scan skips (`.plugins/<name>` is the common case). They become ordinary main-checkout rows at their real path, and a project's worktrees under `<projectsRoot>/.worktrees/` then have a main checkout to belong to. Worktrees are **not** a precondition for the row.

**Trigger:** `CONDUCTOR_PLUGIN_ID` + `CONDUCTOR_URL` both set (the same "embedded" test `src/hostConductor.js` owns). Standalone code-hub never makes this call and its listing is exactly the filesystem scan's answer.

**Call:** `GET ${CONDUCTOR_URL}/api/projects`, the conductor's own listing — a bare JSON array of `{ name, path, system, ... }`. Fired at `appManager.init()` (awaited once, off the request path) and lazily by discovery once 5s have passed since the last **attempt** — success or failure alike, which is what holds a down conductor to one call per 5s however often the listing is loaded; never awaited on a request. Each call is bounded by `FETCH_TIMEOUT_MS` in `src/conductorProjects.js`; the one awaited at `appManager.init()` can therefore delay boot by up to that budget.

**What it contributes:** a `name -> absolute tree directory` map (`src/conductorProjects.js`). `discoverApps()` uses it for exactly two things, both additive:

1. A **third pass** emitting a main-checkout row (`isWorktree: false`, `path` = the recorded tree) for a project that (a) the root scan produced **no directory of that name** for, (b) whose recorded path still stats as a directory, and (c) **has a manifest source** there — a `.hub.json`, or a `registrations.json`/in-memory entry keyed by the project name. Condition (c) is the same bar the root pass applies to a directory under the root: no `.hub.json` and no registration ⇒ no row. A manifest source that is present but **broken** counts, and surfaces as a non-startable row carrying its `manifestError`, exactly as in-root.
2. The directory a project **name** resolves to for manifest resolution, so such a project's own `.hub.json` is read at its real tree — both for its own row and for its worktrees' inheritance (see above).

**Precedence:** the filesystem scan wins. A name the root scan produced a directory for is served from that directory, in discovery and in `appDir()` alike, and the overlay row is dropped. That drop gets a `console.warn` naming both paths when it cost a row — the conductor records a **different** directory that still exists and **has a manifest source**, so code-hub could have served it. Either the row on screen describes a checkout the conductor does not mean by that name (wrong path, wrong git info, and any worktrees of that project), or there is no row at all where there would have been one. Silent when the conductor's tree has vanished or has no manifest source, since nothing servable was lost — the same scoping the `:` refusals use. Behaviour is unchanged in every case; the warning exists because the disagreement is otherwise silent.

**Rows dropped**, all silently:

- `system` isn't `local` — a project on a registered remote system: its tree *and* its worktrees are on another machine, so neither is under the scanned root and code-hub can serve neither.
- `name` empty, dot-leading, not a single path segment, or carrying the reserved `:` — code-hub's own id rules refuse such a name anyway (a dot-prefixed or `:`-bearing `<project>` under `.worktrees/` is skipped or refused), so the drop costs nothing that was ever visible.
- `path` empty or not absolute — what the conductor emits for a row whose project record it could not parse. It is telling code-hub it does not know where that tree is, so there is no directory to serve and nothing to say; any worktrees of that project stay listed without a main checkout, which is the honest rendering of exactly that.

**Degradation:** every failure — not embedded, connection refused, conductor restarted on another port, timeout, non-2xx, non-JSON, not an array — **keeps the last good answer**, so no failure can empty the listing. Every failure except "not embedded" is logged: one `console.warn` per failure streak naming the cause (`timed out after …ms`, `HTTP <status>`, `response body is not a JSON array`, or the error message with its `cause.code`), then one `console.log` when a refresh next succeeds. Dropped rows stay silent. A *successful* answer always replaces it, including an empty array or one whose every row is refused: that is the conductor saying it knows of no project here, which is an answer. With no successful fetch the overlay is empty and discovery is exactly the filesystem answer.

**`register_app` on a conductor-known id.** `appDir()` and the overlay pass place a project through one predicate (`overlayAppDir()` in `src/projects.js`) over the same snapshot, so they resolve a name to the same directory wherever the root scan's verdict is the same for both. It is not for a root entry that is a **symlink** to a directory: the root scan reads `Dirent.isDirectory()` (false for a symlink) and emits the overlay row at the conductor's tree, while `appDir()` stats the path, follows the link, and answers `<projectsRoot>/<name>`. Whether a symlinked root entry should be served at all predates this overlay, which only makes both answers visible at once. They deliberately differ on condition (c), and that is the one case where a resolvable id has no row: a project with no manifest source shows nothing, yet `register_app` accepts it. It must — `register_app` exists to make a project servable *without* a `.hub.json`, so the id has to resolve before the registration exists. The asymmetry closes itself for as long as the overlay knows the project: registering supplies the manifest source, and the app appears on the next listing. Should the conductor later stop listing it — a successful catalog that no longer names it always replaces the snapshot — a project with no worktrees under the root has nothing left to consume the entry, and the orphaned-registry-key warning starts firing; `unregister_app` is the answer then. Refused, with the ordinary `'<id>' is not an existing directory under the projects root` and nothing written: an id in no snapshot (conductor unreachable, project unknown, or on a remote system) and one whose recorded tree no longer exists.

## HTTP API (`/api`, JSON)

**Writes from another website are refused.** Every method but `GET`, `HEAD` and `OPTIONS`, on every path under `/api` (`refuseForeignWrites` in `src/requestOrigin.js`, before the body is read):

| `Origin` header | Answer |
|---|---|
| absent (a worker, the MCP bridge, curl) | passes |
| an exact `http(s)` origin whose host and port equal `Host`'s, read under `Origin`'s scheme (so a default port may be left out) | passes |
| anything else, `null` included | `403 { error }`, nothing runs |

A proxy in front of code-hub must therefore forward `Host` and `Origin` unchanged, as code-conductor's proxy, the share proxy and `npm run dev` do. A host name that an attacker points at code-hub's own address (DNS rebinding) passes: code-hub keeps no list of its own names.

| Method + path | Body | Response |
|---|---|---|
| `GET /api/health` | — | `{ ok: true }` — cheap liveness probe, independent of `appManager` |
| `GET /api/apps` | — | `{ cloudflaredAvailable, tailscaleAvailable, funnelPorts: [{ port, holder }], hubSettings: { bridgeFallback }, environment, pins: [id], bridgeCheckUrl, apps: [App] }` (`bridgeCheckUrl`: the origin a page on localhost can ask whether it reaches the bridge address, or `null`; see "`here`" below; `environment`: `"container"` (Docker/Podman), `"wsl"` (WSL 2 with NAT networking) or `"host"` (anything else, WSL 1 and mirrored WSL 2 included) — `container` and `wsl` take the host-relay and bridge-fallback paths; `hubSettings`: see "Hub settings" above; `funnelPorts`: every Funnel port — `443`, `8443`, `10000`, in that order — and the id of the app whose tailscale share holds it, a share still coming up included, or `null` when free; a funnel that died on its own reads as free. Only code-hub's own shares count: a port served outside code-hub reads as free) |
| `POST /api/apps/:id/start` | — | running record; resumes a paused share (`409` already running, a start or restart of it already under way, its old process group still alive (only waited for when it has a paused share), a `stop` that landed meanwhile, or the app has a fixed port (its Settings `port`, else its manifest's) that is already in use — it never falls back to a free one) |
| `POST /api/apps/:id/reach` | `{ mode?: "tunnel"\|"lan"\|"tailscale", ends?: string\|null }` | `{ id }` once the start or share is under way; the listing and `…/settled` tell how it goes. Makes the app openable on the device that asks (see "`here`" below): starts it when it is down, and shares it by `mode`, which the project then remembers, else by its `openVia`. No share when the device turns out to reach the running app, nor for an app that settles `unconfirmed` (`autoShareError`, as for an auto-share). Without `mode`, a link that opens here or is on its way is left alone. `409` with `code: "ASK"` when the user must choose: no remembered way, one that can't be used now, or a link this device can't use and that would end — nothing is started, shared or stored. An explicit `mode` replaces the app's link when `ends` is that link's `tunnel.url`; any other link, with `ends` left out or `null` too, is an `ASK`. The `mode` is stored only when the start isn't refused before its spawn. So is a `mode` sent while the app is being started or restarted, or a share of it made. `400` another `mode` or `ends`; `404` unknown app; without a `mode`, `409` `LIFECYCLE_BUSY` as for `start` |
| `PUT /api/apps/:id/open-via` | `{ mode: "tunnel"\|"lan"\|"tailscale"\|null }` | `{ id, openVia }`; sets the way that the app's project remembers, or `null` to ask. Starts and shares nothing (`400` another `mode`; `404` unknown app) |
| `POST /api/apps/:id/stop` | — | `{ id, status: "stopped" }`; ends the share. During a `start` or `restart` it ends that too, which then answers `409` |
| `POST /api/apps/:id/restart` | — | running record; keeps the share (see "Paused shares"). Checks the manifest and settings (a refusal leaves the app running), stops, waits for the old process group to be gone (bounded by `STOP_WAIT_MS` in `src/runner.js`), then starts; an app that isn't running is started. `409` if that group is still alive at the bound or the fixed port was taken meanwhile — the app is left stopped, a share paused, and the message says so — or as for `start` when one is already under way or a `stop` lands |
| `POST /api/apps/:id/share` | `{ mode?: "tunnel"\|"lan"\|"tailscale", auth?: boolean, tls?: boolean, funnelPort?: 443\|8443\|10000 }` (default `"tunnel"`, `auth` default `true`; `tls` LAN-only, default `true` = on; `funnelPort` tailscale-only, default `443`) | `{ kind, url, urls?, funnelPort?, auth, tls?, proxyPort?, fixedPortFallback?, fixedPortHolder?, relay?, containerInternal?, username?, password?, passwordIsDefault?, links }` (`proxyPort`/`fixedPortFallback`/`fixedPortHolder`/`relay`/`containerInternal` LAN mode only; `funnelPort` tailscale mode only — otherwise a `tailscale` share's response has the same shape as a `tunnel` share's; read its proxy port from `GET /api/apps`'s `tunnel.proxyPort`) (`400` bad mode/`auth`/`tls` type, a `funnelPort` that isn't one of `443`, `8443`, `10000` (checked in every mode, kept only for tailscale), or `auth:false` with `mode:"tunnel"` or `mode:"tailscale"`; `409` not running, the requested Funnel port is already held by another app's tailscale share, a share of the same running app is already in flight (one share operation per app at a time: while one is in flight, another share of the same running app is refused, not queued (`'<id>' already has a share starting — wait for it to finish before sharing again`), whereas a share after a restart waits for the old process's in-flight share, which can no longer commit, instead of being refused; between a restart's two processes any share is refused, `'<id>' is restarting — share it once it is running`), or the app was stopped/restarted — or its share was ended (`the share of '<id>' was cancelled by Stop sharing while it was starting` — an auto-share cancelled this way records no `autoShareError`) — while its share was still coming up, in any mode (that share is abandoned: its proxy closed and its tunnel/funnel child killed); `501` `tunnel` mode when cloudflared absent, or `tailscale` mode when tailscale is unavailable; `500` a tailscale share whose funnel tailscale refused, e.g. a Funnel port served outside code-hub — the message carries tailscale's first output line) |
| `PATCH /api/apps/:id/share/credentials` | `{ username?, password? }` (at least one) | `{ id, username, password, passwordIsDefault }`. Edits the live share only and never writes `app-settings.json`; any other body key is ignored. A `password` edit sets `passwordIsDefault: false`. `links` are unchanged by the edit. The edit ends login cookies, not link cookies. (`400` bad/missing body or the active share has `auth:false`; `409` no active share.) |
| `PATCH /api/apps/:id/share/auth` | `{ enabled: boolean }` | `{ id, auth }` (`links` track the gate: see below; `400` non-boolean `enabled`, or the active share is `mode:"tunnel"` or `mode:"tailscale"` — both are always gated; `409` no active share) |
| `DELETE /api/apps/:id/share` | — | `{ id, tunnel: null }` |
| `GET /api/apps/:id/settings` | — | `{ id, username: string\|null, hasPassword: boolean, autoStart: boolean, autoShare: { mode, auth, tls?, funnelPort? }\|null, port: number\|null }` — **never the password**; a tailscale `autoShare` always carries `funnelPort` (`443` where the stored entry has none) (`404` unknown app) |
| `PUT /api/apps/:id/settings` | `{ username?, password?, autoStart?, autoShare?, port? }`, at least one — per field: absent = keep. `username`/`password`: `null` = clear, non-empty string = set (trimmed). `autoStart`: boolean (`false` clears). `autoShare`: `null` = clear, else `{ mode, auth?, tls?, funnelPort? }`. `port`: `null` = clear, else an integer `1024`–`65535` | the `GET` shape after the update (`400` body not an object, none of the five keys, an empty/whitespace/non-string login field, a non-boolean `autoStart`, a `port` that is not `null` or an integer in range, an `autoShare` that isn't an object or `null` or that `POST …/share` would refuse (same message), or a toggle or port enabled for a worktree, or `autoStart: true` or a port for the host code-conductor — nothing is written; `404` unknown app). Clearing every field deletes the entry |
| `DELETE /api/apps/:id/settings` | — | `{ id, username: null, hasPassword: false, autoStart: false, autoShare: null, port: null }` — idempotent, and **never `404`s**, so an entry for a removed app can still be cleared. Clears `openVia` too |
| `GET /api/apps/:id/log` | — | `{ text, cut }`: the last `OUTPUT_CAP` (`src/runner.js`) of what the app has written since its last start, whether it still runs or not; a part that a rotation has just moved to `<id>.log.1` is joined to it. `cut`: older output is left out. An app without a log file: `{ text: "", cut: false }`. `404` for an app that is neither listed nor running. Read once per request: nothing follows the file |
| `GET /api/apps/:id/settled[?until=started]` | — | `{ id, settled: boolean }`, a **long-poll**. With `until=started`: answers once the app's latest **start** is over (readiness settled, or the start was refused), an auto-share after it perhaps still running. Any other `until`: `400`. Without it: answers once the app's latest transition is over — a start: readiness settled (`ready`, `unconfirmed` or `crashed`), plus the auto-share or the share of a `reach` that follows it; a `reach` of a running app: its share; and the check of a cloudflared link, after a manual share too (Stop or Stop sharing ends it); for the always-on host code-conductor, its boot auto-share; a start tracked while waiting (a restart) is waited for too, and a restart refused before it touched the app leaves the start under way to be waited for — `settled: true`; or at the server cap (`SETTLE_WAIT_MS` in `src/autoRun.js`) with `settled: false`. With nothing in flight (stopped, adopted, settled) it answers at once with `settled: true`. Never `404`s. How the UI uses both: `docs/architecture.md` → Frontend, I/O |
| `PUT /api/apps/:id/pin` | — | `{ pins }`; appends the id, or leaves it where it is (`400` a worktree; `404` unknown app) |
| `DELETE /api/apps/:id/pin` | — | `{ pins }` — idempotent, and **never `404`s** |
| `POST /api/apps/:id/pin/move` | exactly one of `{ before: id }` / `{ after: id }` | `{ pins }` with `:id` next to the named pin (`400` any other body, or naming `:id` itself; `409` either id not pinned) |
| `PUT /api/hub-settings` | `{ bridgeFallback: boolean }` — exactly that key | `{ bridgeFallback }` after the update, applied to every app's forwarder at once (`400` body not an object, any other key, or a non-boolean `bridgeFallback` — nothing is written) |
| `GET /api/relay` | — | `{ state: "off"\|"absent"\|"connecting"\|"retrying"\|"waiting"\|"up", error: string\|null, addresses: [ip], setup }`: the host relay's connection (`docs/architecture.md`, `src/hostRelay.js`; `error` is why it isn't connected, also for an `off` whose secret couldn't be created) and how to start it. `setup` is `null` on a plain host, else `{ python, projectsRoot, checkout, dataDir, expectedDataDir, problem: null\|"data-dir"\|"outside", folder: string\|null, commands: [{ platform: "posix"\|"windows", command }] }`: `python` the oldest the relay runs on; `checkout` code-hub's own folder; `folder` where to run the command, as code-hub sees it (`null`: anywhere); `problem` `data-dir` when `dataDir` isn't `expectedDataDir` (the relay wouldn't find it), `outside` when `checkout` isn't inside `projectsRoot`, each with no commands. The secret is never in it. Not part of `GET /api/apps` or MCP `list_apps` |

`id` is the app id: a main checkout's directory basename, or `<project>:<key>` for a worktree (composed by `worktreeId()` in `src/projects.js`, the only place it is built). Worktree keys are scoped per project by code-conductor, so the `<project>:` qualifier is what keeps two projects' same-named worktrees distinct. **`:` is reserved**, which is what makes the id injective. Any directory name feeding an id is refused if it contains one: a root directory (else `a:b` and worktree `a/b` claim the same id) and a worktree's `<project>` or `<key>` (else `.worktrees/a/b:c` and `.worktrees/a:b/c` both claim `a:b:c`). code-hub **enforces this over its own id namespace** rather than assuming code-conductor keeps `:` out of a project name or key: such a directory is not served, and the refusal is logged (`console.warn`, naming the directory) whenever it cost something servable and silent when it cost nothing. `register_app` likewise rejects a `:`-bearing id that matches no worktree, naming the reservation rather than claiming the directory doesn't exist. The id is **opaque** — never split back apart — and always a single path segment: `:` is a legal `pchar`, so `/api/apps/:id/*` matches it either encoded or raw. The UI sends it `encodeURIComponent`'d (`:` → `%3A`), which is the right practice for an opaque id and what the tests exercise.

`start`/`restart` answer with the persisted `store.apps[id]` record, `{ id, project, path, isWorktree, branch, pid, pgid, port, fixedPort, startedSha, startedAt, tunnel }`, plus the app's live `urls` (see the `App` shape; never persisted). Here `tunnel` is the share kept from before the start, `{ kind, url, paused }`, or `null`; its links are in the listing, and so is an auto-share this start goes on to make. `fixedPort` is the effective fixed port at start — the app's Settings `port`, else the manifest's (`null` for a dynamically-ported app and for every worktree); `port` is what the app actually bound, and for a fixed-port app the two are always equal — a fixed port never moves. The app's own kept LAN share may hold that port on the LAN addresses: the start then only needs it free on loopback, and an app that binds every interface fails on it: `409` when it dies at once, else it reads `crashed`. When its output has an `EADDRINUSE`, either error says that the LAN share may be what holds the port and that Stop sharing frees it, and does not say that starting resumes the link.

**Paused shares.** A share lasts until `stop`, `DELETE …/share`, a code-hub restart, or the death of its own cloudflared or funnel process (noticed at the next listing, `start`, `restart` or `reach`, which drops the share and frees a funnel's port). While its app isn't serving it is paused (`tunnel.paused`). The app is serving when `ready`, `unconfirmed` with its port listening, or adopted and alive; the always-on host conductor always is. "Listening" means the port has accepted a connection once: an app whose process lives on after it stops listening still counts as serving, so its share forwards to whatever binds that port next.
- Kept through a pause: `url`/`urls`, `links`, login, `auth`, TLS certificate, proxy port, visitors' sessions, and the cloudflared or funnel child.
- The gate answers first (`401`, or the `302` of a sign-in link). Past it HTTP gets `503` with `Cache-Control: no-store` and `Retry-After`: a self-reloading, script-free HTML page when `Accept` names `text/html`, else plain text. A WebSocket upgrade gets `503`.
- Going down cuts what is in flight: WebSockets close, a response already begun ends early, a request not yet answered gets the `503`.
- `status` is `starting`, with no `port` or `urls`, between a restart's two processes. An app that is down keeps its listing entry's `tunnel` until the share ends.

**Shares are token/cookie protected by default, in any mode, with a Basic-Auth fallback.** `share` stands up a local reverse proxy (fresh free port). Opening a share link exchanges its `?__hubauth=<token>` query param, on any path, for an httpOnly link cookie (302 redirect to the same path, the other query parameters byte for byte, the token stripped); subsequent requests forward on that cookie. The token is **not used up**: every link works, any number of times, until the share ends. HTTP Basic Auth remains available for curl/API clients that can't retain cookies, and gives a browser a login cookie; it uses the app's default share login (`app-settings.json`, above) where set — each field independently — else username `hub` + a CSPRNG password generated per share. The token and the link cookie's secret are always CSPRNG-generated per share. Either path forwards authenticated HTTP **and WebSocket upgrades** (a valid `?__hubauth=<token>` query, either cookie, or Basic; a non-browser WebSocket client can connect to `wss://<host>/?__hubauth=<token>` directly, and no cookie is set on an upgrade). `__hubauth` params are always removed from the request line the app receives, on upgrades whether or not the share is gated to `http://localhost:<appPort>`.

| | Link cookie | Login cookie |
|---|---|---|
| Set by | the `302` that answers `?__hubauth=<token>` | the response to a request that passed Basic Auth without a valid login cookie, and a renewal |
| Name | `hub_link_<app>`, over HTTPS `hub_link_tls_<app>` | `hub_login_<app>`, over HTTPS `hub_login_tls_<app>` |
| Value | the per-share random secret | `<issuedAt ms>.<HMAC-SHA256, base64url>`, keyed with `login-key`, over `JSON.stringify([appId, issuedAt, username, password])` with the current login |
| Accepted | until that share ends; a login edit doesn't affect it | while the MAC matches and it is younger than `MAX_AGE_MS` by the server's clock |
| Renewed | no | once it is `RENEW_AFTER_MS` old |

- `<app>`: the first 16 bytes of SHA-256 of the app id, base64url.
- Attributes: `Path=/; Max-Age=<MAX_AGE_MS in s>; HttpOnly; SameSite=Lax`, plus `Secure` when the proxy serves HTTPS. Constants and both cookies: `src/shareCookies.js`.
- A login cookie survives closing the browser, a re-share and a code-hub restart, for the same app and login at the same address (not across a cloudflared share's changing hostname, and not with a generated password). Changing the login back to an earlier one makes a still-young cookie from that time valid again.
- **Issue and renewal**, each credential checked independently: a valid login cookie younger than `RENEW_AFTER_MS` → nothing set; an older one → renewed; no valid login cookie with valid Basic Auth → issued; a link cookie alone → nothing set. A valid link cookie or `Authorization` header doesn't change these.
- The login cookie goes on whatever answers a request past the gate: the app's response of any status, the `503` page, the `502`. Never on the `401`, the link's `302`, an upgrade, or with `auth: false`.
- **A response carrying a hub cookie:** the cookie is appended to the app's `Set-Cookie`; `Cache-Control` loses `public`, `s-maxage` and any `private`, gains an unqualified `private` and keeps the rest; `CDN-Cache-Control`, `Cloudflare-CDN-Cache-Control` and `Surrogate-Control` are dropped. Every other response reaches the visitor as the app sent it. The link's `302` has `Cache-Control: no-store`.

- `mode: "tunnel"` (default): the proxy binds loopback-only and cloudflared points at it, publishing `https://<sub>.trycloudflare.com`. `501` if `cloudflared` isn't installed. `auth` cannot be `false` for this mode (`400`).
- `mode: "tailscale"`: the proxy binds loopback-only and a **Tailscale Funnel** points at it on the public port `funnelPort` (`443`, `8443` or `10000`; default `443`), publishing the node's MagicDNS name — `https://<machine>.<tailnet>.ts.net` on 443, `https://<machine>.<tailnet>.ts.net:<funnelPort>` on the others. The URL is **derived** from `tailscale status --json` (`Self.DNSName`, trailing dot stripped), never scraped from CLI output, and is re-read on every share — so a node rename produces a correct new URL rather than a stale one. Unlike cloudflared's random hostname per share it is the same for every share, though not immutable: a node that re-registers under a taken name gets a numeric suffix and a new URL (see the README's limitations). `tailscaled` terminates TLS on-machine and forwards plain HTTP to the proxy, so this hop is `tls:false` like `tunnel`. Always gated — `auth` cannot be `false` (`400`). **One per Funnel port:** each port holds one tailscale share; a share on a port another app holds is refused `409` with `'<holder>' already has a tailscale share on Funnel port <n> — stop sharing that app, or share on another port`. Re-sharing the app that holds a port replaces its own share normally, on that port or another (which frees the old one). Shares on different ports run side by side. A port served outside code-hub (the user's own `tailscale serve`/`funnel`) or not allowed by the tailnet is refused by tailscale itself: the share fails with `tailscale funnel exited (code=1) before the funnel came up: <tailscale's first output line>` (e.g. `listener already exists for port 8443`), and leaves no proxy and no claim behind. `501` when tailscale is unavailable (`tailscale status --json` doesn't report `BackendState: "Running"` with a non-empty `Self.DNSName`). The funnel runs as a **foreground** `tailscale funnel --https=<funnelPort>` child whose pid is persisted (`state.json`'s tailscale `tunnel` is `{ kind, url, pid, proxyPort, auth: true, funnelPort }`); teardown is SIGTERM to that process, which removes that funnel's config and only it — so a tailscale share, like every other, does not survive a code-hub restart.
- `mode: "lan"`: the proxy binds `0.0.0.0` instead — no cloudflared involved. **Fixed-port apps:** when the app declares a `port`, code-hub first tries to bind the proxy on that same port across the machine's specific LAN IPv4 addresses, so the LAN share URL carries the app's own port. Whether that works depends on how the app itself binds, which code-hub cannot know (it injects only `$PORT`), so it attempts the bind and reads the result rather than guessing: an app bound **loopback-only** leaves the LAN addresses free and the share lands on the fixed port (`fixedPortFallback: false`); an app bound to **all interfaces** (`0.0.0.0`, what a plain `app.listen(PORT)` does) already holds that port on every address, the bind fails with `EADDRINUSE`, and the gated share **falls back to a free port** with `fixedPortFallback: true` and a logged warning.

  An `EADDRINUSE` alone does not say *who* holds the port, and the two possible causes mean opposite things, so code-hub establishes the cause rather than assuming it and reports it as `fixedPortHolder`:
  - `"app"` — the port is held by a bind covering **every** address, which is *almost certainly* the app's own: `start` proved the port free on all addresses before spawning, so the app was its first holder and anything arriving later could only take addresses the app left free. That premise is established at spawn time, though, and this is a share-time conclusion — `share` only knows the start command's wrapper process is alive, not that the app's own listener is still up, so a reloader restarting the server briefly frees the port machine-wide and something else could take the wildcard in that window. Treated as a loud exposure warning, phrased as near-certainty rather than fact.
  - `"other"` — the port is *not* wildcard-held, so an unrelated process holds a LAN address at it and the app is **not** LAN-reachable there. This is the only value that licenses staying quiet, because it is the only one backed by a positive measurement.
  - `"unknown"` — the cause probe could not establish anything. This is **not** an all-clear and is surfaced as a conditional exposure warning: the probe binds a loopback alias, and only Linux configures the whole `127.0.0.0/8`, so on macOS and Windows it fails for *every* port and this is the value they always get. Failing safe here is deliberate — staying silent would hide a genuine ungated exposure, which is the worse direction to be wrong in.

  `fixedPortHolder` is `null` whenever `fixedPortFallback` is `false`. Note that none of these values is an exact attribution: a squatter and the app are indistinguishable at the socket level, and code-hub deliberately does no process inspection. In the fixed-port case the proxy is deliberately **not** bound on loopback, which is why the loopback URL is dropped from `urls`: `<scheme>://localhost:<fixedPort>` would reach the app directly, ungated. `url` is the machine's first non-loopback LAN IPv4 URL (falls back to a `localhost` URL if the host has no LAN interface); `urls` lists every LAN IPv4 URL found (secondary devices can try an alternate if the primary is unreachable, e.g. a Docker bridge address). **TLS is on by default** (`tls` defaults to `true`, overridable per share): the proxy serves HTTPS with the app's self-signed certificate (see "LAN certificates" above), URLs are `https://`, and both cookies are marked `Secure` and take their HTTPS names. Browsers show a one-time self-signed warning. `tls: false` serves plain HTTP (`http://`, no `Secure` cookie), and the token/cookie/Basic-Auth then cross the LAN in cleartext. Passing `auth: false` drops the gate entirely: no token/cookie/Basic-Auth is generated or checked, requests and WebSocket upgrades forward with no gate (`__hubauth` is still removed from upgrade request lines), and the response has no `username`/`password` (each link's `openUrl` is its plain address).

Response fields: `kind` (`"tunnel"`, `"lan"` or `"tailscale"`), `url` (primary shareable URL), `urls` (LAN mode only — all candidate URLs), `funnelPort` (tailscale mode only — the Funnel port the share runs on), `auth` (whether the share is gated), `tls` (LAN mode — whether the proxy serves HTTPS; scheme of `url`/`urls` follows it; a `tailscale` share is always `tls:false` on the proxy hop for the same reason a `tunnel` share is — tailscaled terminates TLS on-machine and forwards plain HTTP), `proxyPort` (LAN mode only in this response — the port the gated proxy actually bound; equals the app's fixed `port` unless it had to fall back. A `tunnel` or `tailscale` share does not return it: its proxy is always a fresh free port on loopback, and `GET /api/apps` reports it as `tunnel.proxyPort` for every kind), `fixedPortFallback` (LAN mode — `true` when a fixed-port app's gated share could not take that port, see above), `fixedPortHolder` (LAN mode — `"app" | "other" | "unknown"` naming the established cause of that fallback, `null` when there was none; only `"app"` asserts the app is reachable ungated on the LAN), `links` (every mode, see below), `username`/`password` (the Basic-Auth login) — also omitted when `auth` is `false`, `passwordIsDefault` (gated shares — `true` when the proxy was seeded with the app's stored default password and no share-time password edit has changed it since; the UI masks the password on this flag, `password` itself is always the real value). Credentials live in the server process for the share's lifetime — **never written to `state.json` or logged** — so `GET /api/apps`'s `tunnel.password` re-reveals them across a UI reload; the same call also re-serves `tunnel.links` (rebuilt from the live proxy token), so the links and QRs survive a full UI refresh that wipes the client's in-memory share response. `PATCH .../share/credentials` edits the creds in place on the live proxy (no new URL/token). A share does **not** survive a code-hub restart, in any mode: on startup any orphaned share record is cleared (its in-process proxy is gone) and the app needs re-sharing (a visitor's login does survive, once the app is shared again at the same address with the same login) — the next share always starts again from the app's default login if one is set (else `hub` + a fresh auto-generated password), even if the previous one was edited. A LAN TLS toggle re-shares, so it too returns to the default login. Changing the stored default while a share is live leaves that share's password as it is (and still `passwordIsDefault: true`) until the next share.

**`links`** — in the `POST …/share` response and `tunnel`: one per route of the app, in manifest order (one `/` route named after the app when none are declared):

| Field | Value |
|---|---|
| `name`, `path` | the route's |
| `urls` | the route's address on each of the share's addresses (`urls`, else `url`), primary first, without the token; `/` is the bare base |
| `openUrl` | the link to hand out: `urls[0]` with `__hubauth=<token>` in its query (before any `#`), so no credentials appear in it; `urls[0]` itself when `auth` is `false` |
| `qrSvg` | the QR of `openUrl`, a per-app cached render, redone only when an `openUrl` changes |

**LAN share through the host relay** (code-hub in a bridge-networked container or WSL 2 with NAT networking; `docs/host-relay.md`). In a container (`/.dockerenv` or `/run/.containerenv`) or WSL 2 (NAT), every LAN share is also exposed through the host relay (scope `lan`, its proxy port) whenever a relay session is up — at share time or later — with no configuration. The response and `tunnel` carry:

- `relay` (`RelayInfo`): `null` when code-hub isn't in a container or WSL 2 (NAT), or no relay is running on the host (no relay file); else `{ state, error, port, requestedPort, portFallback, recovery }`:

  | Situation | `relay` | `url` / `urls` |
  |---|---|---|
  | code-hub is connecting to or retrying the relay (an attempt in flight, or a backoff timer armed — a relay file that couldn't be read included) | `{ state: "down", error: <the last error — a connection or relay-file read error — or null>, port: null, requestedPort: <proxy port>, portFallback: false, recovery: "retrying" }` | the container's own LAN URLs |
  | the relay file's content can't be used (another protocol version, invalid, not a regular small file), or it names a listen address this environment can't reach (a loopback listen under WSL 2: restart the relay with `--wsl`) — no retry until it changes | `"down"`, `error`: why, `recovery: "relay-file"` | the container's own LAN URLs |
  | session up, the relay has not reported on this port yet | `"down"`, `error: "waiting for the relay to bind the port"`, `recovery: "binding"` | the container's own LAN URLs |
  | session up, port bound on the host | `{ state: "up", error: null, port: <host port>, requestedPort: <proxy port>, portFallback, recovery: null }` | `<scheme>://<advertised host ip>:<relay.port>` per advertised address — the host URLs only |
  | session up, the relay could not bind it | `{ state: "failed", error: <the relay's message>, port: null, …, recovery: null }` — `no_lan_address`, a bind error, or over `maxPorts` | the container's own LAN URLs |

  `portFallback` is `true` when the proxy port was busy on the host and the relay took a free one. A relay problem **never fails the share**. A share made while a session is up waits for the relay's answer about its port (at most `STATUS_WAIT_MS` in `src/hostRelay.js`) before it answers.
- `containerInternal`: `true` when the relay isn't `up` and the share's LAN addresses are internal to code-hub's environment: in a container, bridge addresses only (every LAN IPv4 in `172.16.0.0/12`); in WSL 2 (NAT), any LAN address. The UI then warns and hides the QR.

The certificate served through the relay is the app's own (see "LAN certificates" above), and a relay change doesn't alter it. Every relay change — the session coming up or dropping, the port bound, the addresses changing — re-points `tunnel.url`/`urls`/`relay` (and so every link and QR) and persists; `GET /api/apps` reflects it within seconds. Stop sharing, Stop and an abandoned share withdraw the port from the relay at once; a kept share keeps it through a restart.

`PATCH .../share/auth` flips the gate on a **LAN** share in place — same proxy, port, token, username/password; a tunnel or tailscale share rejects this with `400` (always gated). The underlying proxy's password, token and link cookie secret always exist regardless of the share's initial `auth` value — the token and link secret are generated, the password is seeded from the app's default share login or else generated — and are never regenerated on a toggle, so a token link stays valid across an off→on round-trip. The **links change with the gate**: every `openUrl` and `qrSvg` carries the token while it is on and is plain while it is off. `GET /api/apps`'s `tunnel.auth`/`tunnel.username`/`tunnel.password`/`tunnel.links` reflect the live state immediately after a toggle (no re-share needed).

### `App` shape (from `GET /api/apps`)

```jsonc
{
  "id": "myapp",
  "project": "myapp",          // parent project (a worktree's is the `<project>` in its id)
  "name": "My App",
  "path": "/abs/path",
  "isWorktree": false,
  "branch": null,              // worktree branch, else null
  "status": "stopped",         // stopped | starting | ready | running (adopted: alive, readiness not tracked) | unconfirmed (alive, readiness not confirmed) | crashed (the start command never spawned, or exited on its own, before or after readiness)
  "startingForMs": null,       // while `starting`: whole ms since the start or restart was asked for (a restart's wait for its old process included), as of this answer; else null. An age, so the client's clock doesn't matter
  "port": 41051,               // when running
  "urls": ["http://localhost:41051", "..."],
  "startedSha": "48c5d4d…",    // git HEAD captured at start
  "currentSha": "6d89eda…",    // current git HEAD of the source dir
  "lastCommitAt": "2026-07-05T18:38:00+01:00", // ISO-8601 date of the source dir's last commit; null if non-git / no commits
  "outOfDate": true,           // startedSha !== currentSha
  "sourceMissing": false,      // running but source dir deleted
  "routes": [                  // manifest routes, else one implicit `/`; urls filled only when running
    { "name": "Main game", "path": "/", "urls": ["http://localhost:41051", "..."] },
    { "name": "Terrain editor", "path": "/terrain-editor.html", "urls": ["http://localhost:41051/terrain-editor.html", "..."] }
  ],
  "settings": { "username": "alice", "hasPassword": true, "autoStart": false, "autoShare": { "mode": "lan", "auth": true, "tls": true }, "port": null },  // this app's stored settings (exact id — never inherited by a worktree); always an object, all off/null with no entry. Never carries the password
  "manifestPort": 3000,        // the manifest/registration `port`, what a blank Settings port falls back to; null when it has none, for a worktree, and for a record with no manifest
  "autoShareStatus": null,     // the share made by the app's latest start or by a `reach`: an auto-share or the project's `openVia` (the always-on host conductor: after code-hub's boot): "pending" (running), "failed" (see autoShareError), or null (none, or it succeeded). In memory only
  "autoShareError": null,      // why it failed, e.g. "app did not become ready (crashed) — not shared" or a share refusal such as the tailscale 409 naming the holder and the Funnel port; cleared by the app's next start or stop, by the listing pruning its dead record, and by any successful share
  "autoStartError": null,      // why the boot auto-start of this app failed (e.g. its manifestError, a busy fixed port); kept until the app next starts successfully, or code-hub restarts — a failed start leaves nothing running to stop, so a broken manifest's failure stays until the manifest is fixed and the app is started. In memory only
  "tunnel": { "kind": "tunnel", "paused": false, "url": "https://x.trycloudflare.com", "urls": null, "auth": true, "tls": false, "links": [{ "name": "Main game", "path": "/", "urls": ["https://x.trycloudflare.com"], "openUrl": "https://x.trycloudflare.com?__hubauth=…", "qrSvg": "<svg…>" }], "username": "hub", "password": "…", "passwordIsDefault": false, "proxyPort": 51234, "funnelPort": null, "fixedPortFallback": false, "fixedPortHolder": null, "relay": null, "containerInternal": false },  // or null. paused: the app isn't serving, so the share forwards nothing (see "Paused shares" above). relay and containerInternal are LAN-only (null / false otherwise) — see "LAN share through the host relay" above; relay never carries the forward id. fixedPortFallback is LAN-only and true when a fixed-port app's gated share had to take a free port instead; fixedPortHolder then names the established cause ("app" = the app itself binds all interfaces and IS reachable ungated on the LAN, "other" = an unrelated process holds the LAN port and the app is not, "unknown" = not established) — see the mode:"lan" notes above. kind: "lan" → urls lists all LAN IPv4 URLs and tls indicates HTTPS (https:// URLs) vs plain HTTP; tunnel and tailscale are always tls:false on this hop (cloudflared / tailscaled terminate TLS upstream). kind: "tailscale" → url is the node's current MagicDNS name (with ":<funnelPort>" unless 443), urls is null, and funnelPort is the Funnel port it runs on (null for every other kind). The funnel child's pid is deliberately NOT exposed here — it lives only in state.json. password is the real live value (the UI's Copy reads it) even when passwordIsDefault is true — that flag (always false when auth:false) only tells the UI to mask it. auth:false → username/password are null (no gate exists) and the links are plain. links' token and username/password come from the live in-process proxy (never state.json), so they survive a UI reload and an app restart, and disappear once the share ends
  "here": { "direct": "yes", "link": "no", "linkUnsure": false, "linkError": null, "openVia": null, "ways": [{ "mode": "tailscale", "problem": null, "forOthers": false }] },  // what the app is to the device that asks; see "`here`" below. Not in MCP's list_apps
  "error": null,                // for a crashed app its first line is the reason (`exited with code <n>`, `stopped by <signal>`, or why it never spawned) and the rest, if any, the tail of its output (up to CRASH_TAIL_CHARS, src/runner.js); the reason for an unconfirmed one, else whatever `manifestError` says for a stopped bad-manifest one; display-only, not the Start-disable signal
  "manifestError": null,        // the manifest/registration that failed to parse or validate, as text (the Start-disable signal), or null. A project with NO manifest source is not listed at all, so this never reports one
  "alwaysOn": false,            // true only for the host code-conductor when code-hub runs embedded as its plugin
  "source": "manifest"          // "manifest" (has a .hub.json), "registry" (registrations.json), or "memory" (in-memory registration) — never null, since a project with no manifest source is not listed — for a worktree with none of its own, reflects where its PARENT's manifest came from (see "Worktree manifest inheritance" above)
}
```

**`here`** is worked out per request (`src/access.js`) from the host name in the `Host` header, which is where the page was opened:

| Field | Values |
|---|---|
| `direct` | whether the device reaches the app's own address: `"yes"`; `"check"`, only the page can tell; `"unknown"`, not before the app is up; `"no"`, not known to |
| `link` | the share's link: `"yes"`, it opens here; `"wait"`, being made or checked; `"paused"`, it will once the app is up; `"no"`, none that opens here |
| `linkUnsure` | `true` when `link` is `"yes"` for a `tunnel` link whose check ended without an answer |
| `linkError` | why there is no link, or `null` |
| `openVia` | the project's remembered way, or `null` |
| `ways` | the ways to share it with this device: `mode`, `problem` (why it can't be used now, worded to follow a "but", or `null`), `forOthers` (the problem is this page's alone, so the way can still be remembered for other devices) |

- `direct`, first match wins:

  | Page host | `direct` |
  |---|---|
  | any, for the `alwaysOn` app | `yes` |
  | one of code-hub's own IPv4s | app down: `unknown`; else `yes` when its port accepts a connection there and isn't held by its own LAN share, else `no` |
  | loopback | `yes` on a plain host or with the relay's mirror; `check` where the bridge address is offered (`no` without `bridgeCheckUrl`); `no` in a container with only bridge addresses and neither; else `yes` |
  | any other | `no` |

- A `tunnel` or `tailscale` link opens everywhere, a `lan` one where the page's host is one of its `urls`. Its `openUrl` carries the first of these, so a page puts its own host there.
- A `tunnel` link is `wait` until its address answers with the share proxy's `401` or `LIMIT_MS` (`src/linkCheck.js`) has passed, lookups included, and `yes` from then on. A link is checked once; the result is kept in memory for its URL.
- **Bridge check:** for `check` the page sends one `GET <bridgeCheckUrl>` (`mode: "no-cors"`) per load. Any answer means `yes`; a failure or a timeout means `no`. The listener (`src/bridgeCheck.js`) is bound on the bridge address alone and answers every request `204` with no body.

`urls` (top level) is the list of base URLs, primary first, then `http://<lan ip>:<port>` per LAN IP. The primary is decided in one place (`appUrls()` in `src/appUrls.js`, shared by HTTP and MCP), first match wins:

| Primary | When |
|---|---|
| `http://127.0.0.1:<host port>` | code-hub runs in a container or WSL 2 (NAT) and the app is **mirrored on the host's loopback** by the host relay (the host port may differ from `port` when that was busy on the host) |
| `http://<bridge ip>:<port>` | the **bridge-address fallback** holds for the app (below); the bridge IP is then dropped from the LAN entries that follow, so it is listed once |
| `http://localhost:<port>` | otherwise |

Each `routes[].urls` is those bases with the route `path` appended (`/` keeps the clean base form). Both are derived live on every listing (never persisted) and populated only while the app is running. An app is mirrored once it is `ready`, `unconfirmed` with its port listening, or adopted and alive, never while `starting`; the always-on host conductor never is. `start`/`restart` answer before readiness, so their `urls` start with `localhost` either way.

**Bridge-address fallback** (`src/bridgeForward.js`). An app gets a plain TCP forwarder — no TLS, no login — bound on the container's bridge IP (WSL 2 NAT: the VM's own address, the IPv4 of the default-route interface) at the app's own port, forwarding to `127.0.0.1:<port>`, while all of these hold: `hubSettings.bridgeFallback` is on; code-hub runs in a container whose local IPv4s are all in `172.16.0.0/12`, or in WSL 2 with NAT networking (`bridgeIPv4()` in `src/net.js`; the address is the first of them in a container, and in WSL 2 the first non-internal IPv4 of the default-route interface (`natInterfaceIPv4`); only it is bound, never `0.0.0.0`); the app is not the always-on host conductor; the app is `ready`, `unconfirmed` with its port listening, or adopted and alive; and no LAN share holds it (below). The forwarder doesn't depend on the host relay: it stays bound while the mirror is up, and only the primary URL moves. The bind's outcome, and the bridge URL it offers — the primary unless a mirror outranks it:

| Bind result | Bridge URL offered | Log (`console.error`) |
|---|---|---|
| listening | `http://<bridge ip>:<port>`, through the forwarder | — |
| `EADDRINUSE` — presumably the app itself holds the address (it bound `0.0.0.0` or the bridge IP); no forwarder | `http://<bridge ip>:<port>`, the app directly | `[bridgeForward] <id>: <ip>:<port> is already taken — presumably by the app itself; showing it directly` |
| any other error; no forwarder | none — the primary is the mirror's or `localhost` | `[bridgeForward] <id>: could not bind <ip>:<port> — <message>; no bridge URL for it` |

A failed bind never fails or delays a start, and is **never retried** while the app's record, port and bridge IP stand; a stop, restart, LAN share that starts or ends or a setting toggle re-evaluates it.

**A LAN share displaces the forwarder.** From the moment a LAN share of the app starts (before it binds anything) until it ends, the app has no forwarder and no bridge URL: its primary is the mirror URL when one is bound, else `localhost` (the share's own URLs are the reachable ones). The loopback mirror is never displaced. A fixed-port LAN share of a loopback-only app therefore binds `<bridge ip>:<port>` itself, gated. Stop sharing, re-sharing as `tunnel`/`tailscale` (whether that re-share succeeds or fails), or a LAN share that fails, is cancelled or is abandoned reopens it. `tunnel` and `tailscale` shares leave it up.

**`alwaysOn`.** When code-hub runs embedded as a code-conductor plugin (`CONDUCTOR_PLUGIN_ID` + `CONDUCTOR_URL` env vars present — see `docs/architecture.md`), the main `code-conductor` checkout is reported `alwaysOn: true, status: "running"` with no real pid to track, and `POST /api/apps/code-conductor/start`, `.../stop`, and `.../restart` all reply `409`. `POST .../share` still works — it targets the port parsed from `CONDUCTOR_URL` — and so does its `autoShare` setting, which shares it at every code-hub boot (`autoStart: true` is a `400`; see "App settings"). The checkout's `path` (and its git info) comes from the `CONDUCTOR_PROJECT_DIR` env var the conductor injects, which **may live outside the scanned `PROJECTS_ROOT`** — so the app surfaces even with a custom conductor root; older conductors that don't inject it fall back to discovering a `code-conductor/` dir under the root. This never applies to `code-conductor:<key>` worktrees (always ordinary apps) or when running standalone — though such a worktree may still surface via manifest inheritance from the parent whenever its worktrees are under the root, **including for an out-of-root checkout** (for a local-system project cc roots worktrees at `<projectsRoot>/.worktrees/` wherever the checkout lives; see "Worktree manifest inheritance").

### Errors

Non-2xx responses are `{ error: string }`; the `409` of `POST …/reach` that asks the user to choose adds `code: "ASK"`. Status codes: `403` (a write whose `Origin` isn't the hub's own, see the top of this section), `400` (the app cannot start — its manifest source failed to parse or validate, and the reason is the app's `manifestError`; a main checkout's stored Settings `port` is not a valid fixed port (start/restart); an invalid `share` `mode`/`auth`/`tls`/`funnelPort`; `auth:false` with `mode:"tunnel"` or `mode:"tailscale"`; a credentials-edit body that's empty/non-string, or targets a no-auth share; a settings `PUT` refused as described above; a non-boolean `enabled` on an auth-toggle, or one targeting a `mode:"tunnel"`/`mode:"tailscale"` share; pinning a worktree; a malformed pin-move body), `404` (unknown/not-running app), `409` (already running / a start or restart already under way, or stopped while one was / an old process group still alive after the stop wait / a declared fixed port already in use / not running for share, or between a restart's two processes / the requested Funnel port is already held by another app's tailscale share / a share of the same running app already in flight / an app stopped, restarted, or its share ended, while that was coming up, in any mode / no active share for a credentials edit or auth toggle / a pin move naming an unpinned id), `501` (`tunnel`-mode share when cloudflared is absent, `tailscale`-mode share when tailscale is unavailable — reported in preference to the tailscale `409` when both apply, since it is the more actionable of the two), `500` (unexpected, or a funnel tailscale refused — see `mode: "tailscale"`). **Exception: `POST /api/mcp`** replies `200` for every well-formed tool call, including tool-level failures — see below.

## Host relay protocol (`relay/protocol.json`)

The contract between code-hub (`src/hostRelay.js`, `src/relaySession.js`, `src/relayStore.js`, all reading it through `src/relayProtocol.js`) and the host relay (`relay/relay.py`). **`relay/protocol.json` is its single source**, read at load by both sides: the version, the rendezvous file names, the MAC labels, every frame type, role, scope and error code, the port range, and every cap and timing (`maxAddresses`, `maxRendezvousBytes`, `maxPorts`, `maxFrameBytes`, `maxPendingHandshakes`, `maxHubHandshakes`, `maxIncomingPerPort`, `maxIncomingTotal`, `nonceBytes`, `minSecretLength`, `handshakeTimeoutMs`, `pingIntervalMs`, `keepaliveTimeoutMs`). Tests fail if a source file restates a frame type, role, scope, MAC label, error code or file name inside a string literal (`tests/python/test_relay.py` for `relay.py`; `tests/relay.test.mjs` V17 for the code-hub relay modules); comments, docstrings, a frame's own key names and Node event names are not scanned. Operator guide: `docs/host-relay.md`.

### Rendezvous files — `$CONDUCTOR_PLUGIN_DATA_DIR/<rendezvous.dir>/`

| File (`rendezvous.*`) | Writer | Shape | Rules |
|---|---|---|---|
| `hubFile` (`relay.json`) | code-hub | `{ "protocolVersion", "secret" }` — `secret` base64url of 32 random bytes | On every code-hub boot: dir made and chmod'ed `0700`; file created (tmp + rename, `0600`) when missing or invalid (not an object, or `secret` not a string of at least `minSecretLength`), otherwise left untouched. The relay reads only `secret`, on every handshake, and refuses it with `no_secret` (the message naming the path and the reason) when the file can't be read, isn't a regular file within `maxRendezvousBytes`, isn't UTF-8 or valid JSON, or holds no `secret` string of at least `minSecretLength`. |
| *both* | — | — | Read only when a regular file of at most `maxRendezvousBytes`, opened non-blocking (a FIFO, device or oversize file is unusable: code-hub replaces such a hub file and reports such a relay file; the relay refuses connections with `no_secret` naming why). Each writer creates its tmp file exclusively after removing whatever is at its path, so a planted symlink is never written through. |
| `relayFile` (`host.json`) | the relay | `{ "protocolVersion", "listen": "<ipv4>:<port>", "pid" }` | Written atomically (tmp in the same dir + `os.replace`, `0600`) after the control socket is bound, with the bound port. Removed on a clean exit only while its `pid` is still the relay's. code-hub reads it on every connection attempt: missing → no relay; another `protocolVersion`, or invalid or unusable **content** → an error (naming both versions for a mismatch) and no dial until the file changes; a file that couldn't be *read* (an fs error) is retried with backoff instead (the `relay` table's `retrying` row). |

### Framing and handshake

- Raw TCP to the relay's control listener. Each frame is one UTF-8 JSON object plus `\n`, at most `maxFrameBytes`, with a string `t` (a value of `frames`). **Both sides validate strictly**: exactly the required keys, each of its type; anything else is `bad_frame` and the connection closes.
- Every connection, either role, starts with a handshake. Nonces are `nonceBytes` random bytes, base64url without padding; each side checks the peer's length and alphabet.

| Step | Direction | Frame |
|---|---|---|
| 1 | relay → hub, on accept | `{"t":"hello","v":<protocolVersion>,"nonce":Nr}` |
| 2 | hub → relay | control: `{"t":"auth","v","role":"control","nonce":Nh,"mac"}` · data: the same plus `"session":S,"conn":X` |
| 3 | relay → hub | control: `{"t":"welcome","mac","session":S,"addresses":[ipv4…]}` · data: `{"t":"welcome","mac"}`, after which the relay splices at once |
| 3′ | relay → hub | `{"t":"error","code","message"}`, then close |

- code-hub answers a `hello` of another version by closing, with `the relay at <addr> speaks protocol N, this code-hub speaks M — update the relay/ copy on the host`.
- **MAC** = hex HMAC-SHA256, key = the secret (UTF-8), message = `label + "\n" + role + "\n" + Nr + "\n" + Nh + "\n" + session + "\n" + conn` (`session`/`conn` empty for control); `label` is `macLabels.hub` for the hub's MAC, `macLabels.relay` for the relay's. Both sides compare in constant time. The distinct labels stop a relay reflecting the hub's MAC; each side's fresh nonce defeats replay. The secret itself never crosses the wire.
- **Relay checks, in order**: the hub file's secret (unreadable or invalid → `no_secret`, naming the path), the version (`version_mismatch`), the frame shape (`bad_frame`), the MAC (`auth_failed`); data role only: `session` ≠ the current session → `stale_session`; `conn` not pending in it → `unknown_conn` (a conn is consumed by its first claim).
- **code-hub verifies the relay's MAC before using anything from the welcome**, data bytes included; a mismatch closes with `the relay at <addr> could not prove the secret`.
- **Pre-auth caps (relay)**: at most `maxPendingHandshakes` connections pre-auth at once — one more is cut with no hello; no valid `auth` within `handshakeTimeoutMs` → closed; a line over `maxFrameBytes` → closed. code-hub keeps at most `maxHubHandshakes` (< `maxPendingHandshakes`) handshakes in flight, control and data together, from TCP connect until settled, and queues the rest — so code-hub alone never trips the relay's cap.

### Control session

| Frame | Direction | Meaning |
|---|---|---|
| `{"t":"ports","ports":[{"port":P,"scope":S}…]}` | hub → relay | The **full set** of exposures, sent after the welcome and on every change. `scope` is a value of `scopes`: `lan` = a LAN share's container proxy port, `loopback` = a running app's container port. Each entry has exactly `port` (integer in `port.min`–`port.max`) and `scope`; the `(port, scope)` pair is unique. Any violation is `bad_frame`. |
| `{"t":"status","addresses":[…],"ports":[…]}` | relay → hub | One per `ports` frame, in order, one entry per requested pair, scope echoed: `{"port","scope","hostPort","fallback"}` or `{"port","scope","code","message"}` — `no_lan_address` (lan only), `bind_failed`, or `too_many_ports` for entries beyond `maxPorts`, counted across both scopes in frame order. `addresses` = the advertised LAN addresses. |
| `{"t":"incoming","port":P,"scope":S,"conn":X}` | relay → hub | A client connected to the host listener of `(P, S)`; `X` is pending in this session. |
| `{"t":"ping"}` / `{"t":"pong"}` | both | Each side pings every `pingIntervalMs` and answers a ping with a pong. Any frame resets the peer-silence timer; silence past `keepaliveTimeoutMs` closes the session. |
| `{"t":"error","code","message"}` | relay → hub | Fatal (e.g. `bad_frame`), then close. |

- **Bind hosts are fixed by scope in the relay** (`hosts_for`), never taken from a frame: `lan` binds the advertised addresses only (never `127.0.0.1` unless it is itself advertised — tests only); `loopback` binds `127.0.0.1` only.
- **Reconcile on `ports`**: re-probe the addresses — a change closes and rebinds the lan listeners (a failed probe answers lan entries `no_lan_address`; loopback entries are unaffected); close the listeners of pairs no longer present, with their pending and spliced clients; keep unchanged pairs as they are; bind each new pair at `P` on every host of its scope, on `EADDRINUSE` at a free port with `fallback: true`.
- **One session at a time**: a newly authenticated control session replaces the current one, whose listeners all close first. Exposure therefore lasts exactly as long as one session.

### Data path (on demand)

1. A client connects to the host listener of `(P, S)`. Over `maxIncomingPerPort` pending for that listener, or `maxIncomingTotal` for the session, it is cut at once. Otherwise the relay records `conn X`, arms a `--accept-wait-ms` timer and sends `incoming`. Bytes the client sends meanwhile stay buffered (the relay doesn't consume them) and are delivered first once the client is spliced.
2. code-hub looks up its exposure for `(P, S)` — none (withdrawn meanwhile): it ignores the frame and the relay's timer drops the client — else opens one fresh connection to the control session's dial address and authenticates as `data` with `S` and `X`.
3. The relay consumes `X`, cancels its timer, writes the `welcome` and splices client ↔ data connection. code-hub verifies the welcome, then connects the exposure's target — `lan`: the share's auth proxy; `loopback`: `127.0.0.1:<app port>` in the container — writes any bytes that followed the welcome (the client's first bytes, e.g. a TLS ClientHello) and pipes both ways, half-close preserved. A failed target connect destroys the data connection, and the relay closes the client.
4. Unclaimed after `--accept-wait-ms`, a client is cut. A session close cuts every pending and spliced client.

**No frame carries a host or a target**: the relay's only outbound `connect()` is the packet-less UDP route probe, so it can't be made an open proxy.

## UI serving & headers

Owned by `src/webui.js`; mounted after `/api` (so the API answers first).

- **Every response** — the API's, the UI's, the 404, the 503 and error responses — carries `X-Content-Type-Options: nosniff` and exactly this `Content-Security-Policy` (`csp()` in `src/webui.js`), with `bridgeCheckUrl` after `connect-src 'self'` while there is one:

  ```
  default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; manifest-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'
  ```

  | Directive | Why |
  |---|---|
  | `script-src 'self'` | The bundle, `theme-init.js`, and the host's `/pluginBridge.js` (same origin as the page inside cc). No inline script exists |
  | `style-src 'self' 'unsafe-inline'` | `'self'`: the bundle's CSS and the host's `/pluginTheme.css`. `'unsafe-inline'`: the `<style>` element Radix Dialog's scroll lock injects (the QR dialog). Safe only because nothing emits a `style` attribute or element from content |
  | `font-src 'self'` | The Geist fonts the host sheet names (`/pluginTheme/fonts/…`); without it they are blocked silently |
  | `img-src 'self' data:` | `'self'`: the icon. `data:`: the share QR, an `<img>` of the server's SVG |
  | `manifest-src 'self'` | The PWA manifest; `default-src 'none'` blocks it otherwise |
  | `connect-src 'self'` | The relative `api/…` calls. `bridgeCheckUrl`, when there is one: the page's request to it ("`here`" above) |
  | `base-uri 'none'`, `form-action 'none'` | No `<base>`; no form ever submits natively (the Edit form's submit is handled in script) |
  | `frame-ancestors 'self'` | Framed only by code-conductor's page (same origin) |

- **Direct link**: `GET /?open=<app id>&route=<path>`, both URL-encoded. `route` is optional: it must equal a declared `routes[].path`, and defaults to the first route. The UI reads both; the server only looks at whether `open` is there.
  - The answer is `index.html` with `Cache-Control: no-store` and no validator, so it is never a `304`.
  - It carries `<meta name="code-hub-auto-start" content="yes">` only when the request says `Sec-Fetch-Dest: document` and `Sec-Fetch-Site: none` or `same-origin` (`mayStartByItself` in `src/requestOrigin.js`): a typed address, a bookmark, a link another program opened, or a link on a page of this origin. A link on another website or port, any frame, and a browser that sends no such headers (plain http to anything but loopback) get the page without it.
  - No `GET` starts an app. The page asks with `POST …/start` or `…/reach`, by itself only when it has the meta tag; see `docs/features.md` → Direct links.
- **Worktree menu link**: `GET /?ccProject=<project>&ccWorktree=<key>`, the address that code-conductor makes of the manifest's `menuItems` entry. The UI shows the page of the app `<project>:<key>`; with either one missing or empty it shows the list, and `open` and `app` win over both. It never starts the app, since a link on another website can lead there as well.

- **Static paths** (from `frontend/dist`, `Cache-Control: no-cache`; Vite hashes the bundle names):

  | Path | Content-Type |
  |---|---|
  | `/` (without `open`), `/index.html` | `text/html` |
  | `/assets/index-<hash>.js` | `application/javascript` |
  | `/assets/index-<hash>.css` | `text/css` |
  | `/theme-init.js` | `application/javascript` |
  | `/manifest.webmanifest` | `application/manifest+json` |
  | `/icon.svg` | `image/svg+xml` |

- **No SPA fallback.** Any other path is `404 text/plain` `Not found` — including `/pluginBridge.js` and `/pluginTheme.css` standalone (inside cc, cc serves those itself, before its proxy).
- **Not built.** While `frontend/dist/index.html` is missing, every non-`/api` path answers `503 text/plain` `UI not built — run npm install`; `/api/*` (and so `healthPath`) stays up. Checked **per request**: a build finished while the backend runs is served at once, no restart. The missing file is logged once at startup (`console.error`).
- **Errors outside the API's JSON convention** (an error Express raises before or after the router, e.g. an undecodable path parameter): `text/plain`, status `err.status ?? err.statusCode` when it is 400–599, else 500. A 500 answers `Internal error` and is logged; any other status answers its standard reason phrase (`Bad Request`, …). The error's message is never sent.

## MCP API (`POST /api/mcp`)

code-hub is a code-conductor plugin (see `conductor.plugin.json` at the repo root) and exposes its app-management operations as MCP tools over one endpoint, reusing the same `appManager` logic as the HTTP API above — no duplicated behavior.

**Request:** `{ tool: string, arguments: object, caller: { sessionId, project }, format?: "json" | "text" }`. `caller` is accepted but currently unused server-side — `appManager` has no per-project scoping, so `start_app`/`restart_app`/`stop_app` are not restricted to the caller's own project. A missing `format` is answered as text.

**Response — status-code contract:**

| Condition | Status | Body |
|---|---|---|
| Malformed JSON body | `400` | `{ error }` |
| Missing/non-string/empty `tool` field | `400` | `{ error, code: "REQUEST_INVALID" }` |
| `format` present but not `"json"`/`"text"` | `400` | `{ error, code: "FORMAT_INVALID", details: { format } }` |
| `format: "json"`, tool succeeds | `200` | `{ structured: <object> }` |
| `format: "text"` (or missing), tool succeeds | `200` | `{ text: <string> }` |
| Well-formed call, tool refuses (unknown tool, bad `arguments`, already-running, not-found, ...) | `200` | `{ error: string, code: string, details?: object }` — the same body in both formats |

The split is deliberate: only a malformed *request envelope* is a transport failure. An unknown tool name, invalid arguments, or a tool throwing (e.g. "already running") are normal MCP outcomes for the calling LLM, so they stay `200` — the conductor can treat any non-200 as a hard transport error without special-casing tool-level failures.

**Tools** (declared in `conductor.plugin.json`'s `mcp.tools`: shallow JSON-Schema `inputSchema`s — no `$ref`/`oneOf`/`anyOf`/nested objects — and an `outputSchema` each). The json result is the object the tool's `outputSchema` declares; the text result is a prose view (`src/mcpText.js`) of that same object.

| Tool | Arguments | json result (beyond its `outputSchema`) |
|---|---|---|
| `list_apps` | none | `GET /api/apps` without `pins`, plus, per app, `logFile`, `output` and `outputTruncated`; a crashed app's `error` is its reason line only (REST's `error` embeds a short output tail). Text omits each link's `qrSvg` and shows only the last `CRASH_TAIL_CHARS` (`src/runner.js`) of a crashed app's output, and says so in-line. |
| `start_app` | `{ id: string }` | the `POST /api/apps/:id/start` response; the reply is sent once the process is spawned, so the app may already have crashed — `list_apps` reports the settled status (`ready`, `unconfirmed` or `crashed`). A stored port that is a canonical integer string is read as that integer; see the settings `port` row for what is refused (main checkouts only: a worktree ignores the stored port). |
| `restart_app` | `{ id: string }` | the `POST /api/apps/:id/restart` response, otherwise as `start_app` |
| `stop_app` | `{ id: string }` | the `POST /api/apps/:id/stop` response |
| `register_app` | `{ id: string, start: string, name?, healthPath?, readyWhen?, port? }` | the registered app's discovery record `{ id, project, path, isWorktree, branch, manifest, manifestError, source }` (`source: "registry"`) — not a `list_apps` entry. An app's Settings `port` overrides the registration's. `routes` isn't in this tool's declared schema (array-of-object properties aren't expressible in the shallow-JSON-Schema `pluginApi` v1 constraint) but is still accepted/validated if passed in `arguments` — the schema simply doesn't advertise it; hand-edit `registrations.json` for multi-route registrations. |
| `unregister_app` | `{ id: string }` | `{ id, registered: false }`. No effect on a project with its own `.hub.json` (it was never in the registry). |

**Refusal codes.** Two homes: `src/mcp.js` sets `TOOL_UNKNOWN`, `INTERNAL` (any throw not tagged by `httpError`), `REQUEST_INVALID`, `FORMAT_INVALID`, and `ARGS_INVALID` for a missing `id` (`requireId`); `appManager` tags every other code at its throw site via `src/httpError.js`, including `ARGS_INVALID` from `register_app`'s id check. REST ignores the codes. Messages are unchanged from REST.

| Tool | Codes |
|---|---|
| any | `TOOL_UNKNOWN`, `INTERNAL`; envelope `400`s: `REQUEST_INVALID`, `FORMAT_INVALID` |
| `list_apps` | `INTERNAL` |
| `start_app` | `ARGS_INVALID`, `APP_ALWAYS_ON`, `SETTINGS_INVALID` (the app's stored port in `app-settings.json` is not an integer in the fixed-port range, nor a canonical integer string in it (main checkouts only: a worktree ignores the stored port); `details: { field: "port", value }`), `ALREADY_RUNNING`, `APP_UNKNOWN`, `MANIFEST_INVALID`, `PORT_IN_USE` (`details: { port, holder? }`), `LIFECYCLE_BUSY` (a start or restart of it is under way), `STOP_TIMEOUT` (its old process group outlived the stop wait), `STOPPED_MEANWHILE` (a stop landed during the call) |
| `restart_app` | as `start_app`, without `ALREADY_RUNNING` |
| `stop_app` | `ARGS_INVALID`, `APP_ALWAYS_ON`, `NOT_RUNNING` |
| `register_app` | `ARGS_INVALID`, `DIR_NOT_FOUND` (not an existing dir under the projects root), `MANIFEST_EXISTS` (the dir already has a `.hub.json`), `MANIFEST_INVALID` (schema violation, e.g. empty `start` or a `port` outside the fixed-port range, `isValidFixedPort` in `src/projects.js`) |
| `unregister_app` | `ARGS_INVALID`, `NOT_REGISTERED` |
