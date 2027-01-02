# Host relay (code-hub in Docker or WSL 2)

A small Python program you run on the **Docker host** when code-hub runs in a **bridge-networked container**, or on the **Windows host** when code-hub runs in a **WSL 2 distro with NAT networking** (see "WSL 2" below). With no configuration (Docker), it:

- exposes every **LAN share** on the host's real LAN address, so other devices on your network can reach it — TLS and the share's login gate stay end to end inside code-hub;
- mirrors every **running app** onto the host's `127.0.0.1`, so a browser on the host opens it directly — and the app's Start URL points there.

Wire protocol and file formats: `docs/protocol.md` → "Host relay protocol". Internals: `docs/architecture.md`.

## When you need it

In a bridge-networked container (WSL 2 in NAT mode behaves the same way, with the VM's address in place of the bridge address):

- code-hub sees only the container's bridge address (e.g. `172.17.0.2`), so that is what a LAN share's URL and QR carry — no other device can reach it.
- Ports chosen at share or start time are published by no `docker run -p` mapping, so not even the host can open an app.

Without a relay, a LAN share from such a container is flagged container-internal: the share warns and hides the QR (see `docs/features.md`). cloudflared and Tailscale Funnel shares don't need the relay. A code-hub that is **not** in a container or a WSL 2 NAT VM never dials a relay.

**Without a relay: the bridge-address fallback.** Out of the box, code-hub forwards each ready app (or one not confirmed ready whose port is listening) from the container's bridge address (in WSL 2 NAT: the VM's own address, the IPv4 of the default-route interface, in any subnet) at the app's own port (a plain in-process forwarder: no TLS, no login) and makes that the Start URL, `http://<bridge ip>:<port>`. A browser on the Docker host can open it **only where the host routes to the bridge network — in practice a native-Linux Docker host** (a Windows browser can always route to a WSL 2 NAT VM's address); Docker Desktop (macOS, Windows) and remote Docker hosts can't reach it, so run the relay there. A code-hub page on `localhost` finds out which it is by one request to that address (`docs/protocol.md` → `here`): where it doesn't get through, the main button is **Share** instead of an Open that leads nowhere (`docs/features.md` → From another device). While the relay mirrors an app, the mirror's URL wins; the forwarder stays up underneath. A LAN share of the app closes its forwarder until it ends. Turn the fallback off in **Hub settings**, under the list (`PUT /api/hub-settings`, `docs/protocol.md` → "Hub settings"); details in `docs/protocol.md` → "Bridge-address fallback".

## Requirements

- Python **3.9 or newer**, standard library only — nothing to `pip install`. macOS's Command Line Tools `python3` (3.9) is enough.
- The `relay/` directory: `relay.py` plus `protocol.json`. **Keep the two files together**; the relay reads its protocol from `protocol.json` next to it. Run the copy from the code-hub checkout code-hub itself runs from, so the two speak the same protocol version.
- The relay must see code-hub's store, `$CONDUCTOR_PLUGIN_DATA_DIR/`, as a directory on the host — true when the projects root is a bind mount (the usual devcontainer setup).

## Running it

| Platform | Command |
|---|---|
| Linux / macOS | `python3 relay/relay.py` |
| Linux / macOS, with make | `make relay` (from the checkout root, or `make -C <checkout> relay` from anywhere) |
| Windows | `py -3 relay\relay.py` |
| Windows, code-hub in WSL 2 (NAT) | `py -3 "\\wsl.localhost\<distro>\<projectsRoot>\…\relay\relay.py" --wsl` (see "WSL 2") |

In a container or WSL 2 the page shows the command for this install, and whether the relay is connected (**Set up the host relay**; `docs/features.md`).

`make relay` runs the same script in the foreground. Two variables pass through:

- `ARGS` — appended verbatim to the script: `make relay ARGS="--advertise 192.168.1.10"`.
- `PYTHON` — the interpreter: `make relay PYTHON=python3.11` (default: the `PYTHON ?=` line in the root `Makefile`).

No flags are needed for Docker (the optional ones are under Configuration); for WSL 2 (NAT) pass `--wsl`. No environment variables are needed. Start the relay and code-hub in either order; they find each other.

- Windows: if `python3` opens the Microsoft Store, that is the App Execution Alias stub — install Python from python.org and use `py`.
- macOS: the first `python3` may prompt to install the Command Line Tools; accept, they provide 3.9.
- On start it prints `code-hub-relay listening on <ip>:<port>` (stdout), then logs (stderr) the store it found, the advertised LAN address(es) and, if code-hub hasn't run yet, `waiting for code-hub to create <path>`. It never logs the secret.
- Stop it with Ctrl-C or `SIGTERM` (exit code 0): every host listener closes and it withdraws its relay file. If the process is killed hard, its listeners die with it.

### Discovery

The relay finds code-hub's store by walking **up from its own script's directory** (never the working directory) to the first ancestor holding `.code-conductor/plugins/data/code-hub` (the data dir under code-conductor; see "Data dir" in `docs/protocol.md`). Running the copy inside the projects root — e.g. `<projectsRoot>/.plugins/code-hub/relay/relay.py` or `<projectsRoot>/code-hub/relay/relay.py` — finds `<projectsRoot>/.code-conductor/plugins/data/code-hub`.

- `--projects-root <dir>` overrides the walk: the store is `<dir>/.code-conductor/plugins/data/code-hub`, which must exist.
- Finding none exits non-zero: `code-hub-relay: no .code-conductor/plugins/data/code-hub found in any parent of <script dir> (searched: <dirs…>) — start code-hub under code-conductor (or with CONDUCTOR_PLUGIN_DATA_DIR=<projectsRoot>/.code-conductor/plugins/data/code-hub) so it creates it, or pass --projects-root <dir>`.
- A rendezvous dir or file the relay can't create, write or read exits (at startup) or refuses connections (the secret) with `cannot <create|write|read> <path>: <cause>`; for a permission failure it adds `— run the relay as the user that owns <dir>`. A secret file whose content can't be used is reported with the reason, naming the path — e.g. `<path> is not a regular file`, `<path> is larger than <maxRendezvousBytes> bytes`, or invalid JSON or no secret long enough (every refusal: `docs/protocol.md` → Rendezvous files, `hubFile` row). Only a failed control bind is reported as `cannot listen on <listen>: <cause>`.

### Rendezvous files

Both live in `$CONDUCTOR_PLUGIN_DATA_DIR/relay/` (names from `rendezvous` in `protocol.json`; shapes in `docs/protocol.md`):

| File | Written by | Holds |
|---|---|---|
| `relay.json` | code-hub, on every boot when missing or invalid (dir `0700`, file `0600`) | The shared secret. Delete it to rotate: code-hub writes a new one on its next boot, and the relay reads it on every connection. |
| `host.json` | the relay, at startup (atomically, `0600`) | Where the relay listens, and its pid. Removed on a clean exit. |

code-hub watches `host.json` (filesystem events plus a content poll every `HOST_POLL_MS` in `src/relayStore.js`, since Docker Desktop bind mounts often drop host-side events) and connects whenever it appears or changes.

Either side reads a rendezvous file only when it is a regular file of at most `maxRendezvousBytes` (`protocol.json`), opened non-blocking, so a FIFO can't block a read; anything else is unusable and never read — code-hub replaces an unusable hub file, and reports an unusable relay file (details: `docs/protocol.md` → Rendezvous files). Both write through a tmp file created exclusively in the same dir and renamed into place, so a symlink planted at the tmp path is removed, never written through.

## Per-platform setup

| Setup | Relay listens on (default) | code-hub dials |
|---|---|---|
| Docker Desktop (macOS / Windows / Linux) | `127.0.0.1:7077` (no `docker0` on the host) | `host.docker.internal:7077` — Desktop forwards it to the host's loopback |
| Native Linux Docker | the `docker0` address, e.g. `172.17.0.1:7077` | that address as written, then the container's default gateway |
| WSL 2 (NAT) | with `--wsl`: the Windows side of the WSL switch (the distro's default gateway), port `7077` | that address as written, then the VM's default gateway — never loopback |

- Docker needs no `--listen` and no `--add-host`; WSL 2 needs `--wsl`.
- **Native Linux firewalls** (ufw, firewalld) may drop `docker0` → host port 7077; allow it.
- **A host running both Docker Engine and Docker Desktop**: the default picks `docker0`; pass `--listen 127.0.0.1:7077` for containers under Desktop.

## WSL 2

code-hub detects its environment once per process (`environment()` in `src/net.js`) and logs `[code-hub] environment: <env> — <reason>` when the kernel is WSL.

| Setup | Detected as | Behaviour |
|---|---|---|
| Docker / Podman container (including one under Docker Desktop's WSL 2 backend, or Docker Engine inside a WSL distro) | `container` (checked first) | as above |
| WSL 2, NAT networking (the default) | `wsl` | the Docker path: code-hub dials the relay, the bridge fallback forwards on the VM's address, LAN shares go through the relay and are flagged internal |
| WSL 2, mirrored networking | `host` | nothing changes: WSL already shares Windows' localhost and LAN addresses. Hyper-V firewall inbound rules for LAN shares are yours to set |
| WSL 2, any other `wslinfo` mode, or `wslinfo` missing (needs WSL ≥ 2.0.4) or failing | `host` | fails safe: no fallback rather than ungated LAN exposure |
| WSL 1 | `host` | it uses the Windows network stack directly: nothing to bridge |

- **Detection**: the kernel's `/proc/sys/kernel/osrelease` tells WSL 1 (`…-Microsoft`) from WSL 2 (`…-microsoft-standard-WSL2`); for WSL 2, `wslinfo --networking-mode` must answer `nat`. **Only a positive `nat` counts**: a missing or failing `wslinfo` is `host`, so WSL 2 NAT detection needs **WSL ≥ 2.0.4 with `wslinfo` present** (mirrored mode shipped in 2.0.0 and its default-route interface is a real LAN adapter, where a forwarder would be ungated LAN exposure; distros without `/usr/bin/wslinfo`, such as NixOS or an Alpine minirootfs, stay `host`).
- **Run the relay on Windows with `--wsl`**: `py -3 "\\wsl.localhost\<distro>\<projectsRoot>\…\relay\relay.py" --wsl`. WSL 2 can't reach Windows' `127.0.0.1`, so the relay reads the distro's default gateway (`wsl.exe [-d <distro>] -e cat /proc/net/route`) and listens there, on the Windows side of the WSL NAT switch, port `7077`. `--wsl <distro>` names the distro; without it, the distro comes from the store's `\\wsl.localhost\<distro>\…` (or `\\wsl$\<distro>\…`) path, else WSL's default distro.
- **`--wsl` is opt-in** because a store on a `\\wsl.localhost` path is also the normal setup for Docker Desktop containers bind-mounting from a WSL distro, which keep the `127.0.0.1` + `host.docker.internal` default. Under `wsl`, a relay listening on loopback is reported unusable (`the relay listens on <ip>, which WSL 2 can't reach — restart it on Windows with --wsl`) and code-hub waits for `host.json` to change.
- **Windows Firewall**: allow `python.exe` when prompted. The prompt appears for the WSL vEthernet interface (Windows classes it Public) and again for the LAN listeners.
- **Restart the relay after `wsl --shutdown` or a reboot**: the switch address changes.
- WSL's own localhost forwarding often holds an app's port on Windows already, so loopback mirrors commonly use a fallback port.
- The Windows side reads and writes the rendezvous files over `\\wsl.localhost` as the distro's default user, so code-hub must run as that user.

## What gets exposed

| Scope | What | Bound on the host | Gate |
|---|---|---|---|
| `lan` | every LAN share's auth proxy | the advertised LAN address(es) only | the share's own (token / cookie / Basic Auth), TLS end to end |
| `loopback` | every running app's own port | `127.0.0.1` only | **none** — the same trust as an ordinary local dev server |

- **Same port where free.** Each is bound at its container port when that is free on the host, else at a free one; the app's page ("Port N was busy on the host, so it is on port M there") and the app's Start URL show the port actually used. A devcontainer port-forward (VS Code's, for one) often holds the same host port already, so a fallback for mirrors is common and expected.
- **Loopback mirrors** appear once the app is **ready** (its readiness check passed — `readyWhen`, `healthPath` or the default TCP probe; or it is `unconfirmed` and its port is listening; or, for an app adopted after a code-hub restart, its process is alive), never while it is still starting or before its port listens: where the host's loopback is the app's own (a host-network container), a relay listener bound first would take the app's port. The always-on host code-conductor is never mirrored.
- **A mirror closes** at once when its app is stopped or restarted, or when an app code-hub started crashes or exits. An **adopted** app (running from before a code-hub restart, so no child of code-hub's exits when it dies) that dies keeps its mirror until whichever comes first: a host client connecting to it (that client's connection to the app's port is refused, and code-hub re-checks the app and drops the mirror), or a listing (`GET /api/apps` prunes the dead record, which drops the mirror).
- While an app is mirrored, its **Start URL** is `http://127.0.0.1:<host port>` — the app's first URL — and each route's first URL is that base plus the route's path (`http://127.0.0.1:<host port><path>`; `/` adds nothing); otherwise `http://localhost:<port>` likewise.
- **No periodic refresh**: a relay connecting or dropping changes share URLs and Start URLs server-side, and `GET /api/apps` reflects it within seconds; the page shows it on **Refresh** or when you return to the tab.

## Advertised address and `--advertise`

With no `--advertise`, the relay advertises the host's **default-route IPv4**: it asks the kernel which source address a UDP socket "connected" to `192.0.2.1:9` (a documentation address) would use. No packet is sent. It re-checks on every `ports` frame, so a DHCP change rebinds the LAN listeners.

It refuses an address that can't be the LAN — unspecified (`0.0.0.0/8`), loopback, link-local, multicast/reserved, CGNAT `100.64.0.0/10` (typical of a VPN such as a Tailscale exit node), Docker's default bridge `172.17.0.0/16`, or the `--listen` address. At startup that is logged, not fatal (mirrors still work); LAN shares then fail with `no_lan_address` until there is one.

Pass `--advertise <ip>[,<ip>…]` when:

- a **VPN owns the default route** — the probe would pick the VPN address, or refuse it as CGNAT;
- the host is **multi-homed** (Ethernet plus Wi-Fi) — the probe advertises only the default-route interface;
- the host has **no default route** (offline, no DHCP);
- your LAN genuinely uses CGNAT space.

`--advertise` values must be IPv4 literals and not a wildcard (at most `maxAddresses` in `protocol.json`); a repeated address counts once (order kept), and they are otherwise taken as given.

## Configuration

| Name | Default | Meaning |
|---|---|---|
| `--listen <ip:port>` | the `docker0` address if the host has one, else `127.0.0.1`; port `7077` | Control listener code-hub dials (`:0` = any free port; `host.json` carries the real one). Refused when a wildcard, or a non-loopback address that is advertised or is the default-route address. |
| `--wsl [DISTRO]` | off | Listen on the Windows side of DISTRO's WSL 2 NAT network (default distro: the one the store is in, else WSL's default). Windows only; excludes `--listen`. |
| `--advertise <ip,…>` | the default-route probe | Host LAN address(es) the `lan` scope binds and share URLs carry. |
| `--projects-root <dir>` | the nearest parent of the script's directory holding `.code-conductor/plugins/data/code-hub` | Where code-hub's store is. |
| `--accept-wait-ms <n>` | `10000` | How long a host client waits for code-hub to claim it. |
| `CODEHUB_RELAY_PROBE_DEST` (env, tests only) | `192.0.2.1:9` | Route-probe destination (`<ipv4>:<port>`). |

Timings and caps (`pingIntervalMs`, `keepaliveTimeoutMs`, `handshakeTimeoutMs`, `maxPorts`, the pre-auth and incoming caps) are in `protocol.json`, read by both sides.

## Lifecycle

- **Any start order.** code-hub provisions `relay.json` on every boot; the relay publishes `host.json` once listening. A relay started first waits for the secret (it re-reads it on every connection); a code-hub started first connects as soon as `host.json` appears.
- **One session.** code-hub holds one authenticated control session and sends the full set of exposures over it on connect and on every change. A failed attempt retries with doubling backoff (`BACKOFF_BASE_MS` up to `BACKOFF_CAP_MS` in `src/hostRelay.js`); a `host.json` change retries at once. A `host.json` whose content can't be used — another protocol version (`update the relay/ copy on the host`), invalid, not a regular file within `maxRendezvousBytes` — is reported and **not retried**: code-hub waits for the file to change, and the app's page says so instead of promising a retry. A `host.json` that couldn't be *read* (a filesystem error, which may pass) is retried with the same backoff.
- **Session-scoped exposure.** Every host listener belongs to the session: it closes when the session ends — code-hub exits or is killed (the socket closes), freezes (both sides ping every `pingIntervalMs`; silence past `keepaliveTimeoutMs` ends the session), or a newer code-hub session replaces it — and comes back when code-hub reconnects.
- **A relay restart** ends the session: shares fall back to their container URLs and Start URLs to `localhost`, then return once code-hub reconnects to the new relay — no action in code-hub.

## Running it as a service (Linux)

A sample systemd **system** unit (a user unit can't order itself after `docker.service`); replace the placeholders. No `--listen` is needed when `docker0` exists by the time the relay starts — hence the ordering after Docker.

```ini
[Unit]
Description=code-hub host relay
After=network-online.target docker.service
Wants=network-online.target docker.service

[Service]
User=<the user that owns <projectsRoot>/.code-conductor/plugins/data/code-hub>
ExecStart=/usr/bin/python3 <projectsRoot>/<path-to>/relay/relay.py
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

- `Restart=on-failure` covers code-hub's store not being there yet at boot (the relay exits until code-hub has created `<projectsRoot>/.code-conductor/plugins/data/code-hub`).
- It does **not** cover a missing `docker0`: without one the relay listens on `127.0.0.1:7077` and stays up — healthy to systemd, unreachable from a native-Linux container. The `After=`/`Wants=docker.service` ordering is what makes `docker0` exist first; if Docker can start later than the relay on your host, pass `--listen <docker0 address>:7077` instead, so a missing `docker0` fails the start and is retried.

## Security model

- **Mutual challenge-response, secret never on the wire.** Every connection — control and data — starts with the relay's random nonce; code-hub answers with its own nonce and an HMAC-SHA256 over both under the shared secret, and the relay answers with an HMAC under a different label. Each side checks the other's in constant time; the labels stop a reflected MAC, the fresh nonces stop a replay. code-hub uses nothing the relay sends — data bytes included — before the relay has proven the secret.
- **Pre-auth caps.** At most `maxPendingHandshakes` unauthenticated connections at once (one more is cut with no hello), `handshakeTimeoutMs` to authenticate, `maxFrameBytes` per line. code-hub never has more than `maxHubHandshakes` (below the cap) handshakes in flight and queues the rest, so a burst of clients can't make code-hub trip the cap itself.
- **Scope confinement.** Bind hosts are chosen in the relay from the scope alone (`hosts_for`), never from a frame: `loopback` only ever on `127.0.0.1`, `lan` only on the advertised addresses.
- **On-demand data path.** Each host client is claimed by exactly one fresh, authenticated data connection bound to the current session (`stale_session`, `unknown_conn` otherwise; a claim is consumed). Clients nobody claims are cut after `--accept-wait-ms`; pending clients are capped per port (`maxIncomingPerPort`) and per session (`maxIncomingTotal`).
- **No target in the protocol.** No frame carries a host or a target; the relay has no outbound TCP connect at all (its one `connect()` is the packet-less UDP route probe). It cannot be used as an open proxy.
- **TLS end to end** for LAN shares: the relay never imports `ssl`; LAN devices talk TLS straight to code-hub, which serves the app's own self-signed certificate, the same one with or without the relay. It isn't reissued for the relay's address (`docs/protocol.md` → LAN certificates).
- **Control listener off the LAN.** `--listen` is refused when it is a wildcard, or a non-loopback address equal to an advertised address or to the host's default-route address (probed even when `--advertise` is given). Every address is canonicalised once at startup, and that canonical form is both what is checked and what is bound; the check runs before any listening socket is bound. A loopback `--listen` is always allowed.
- **What the secret grants**: holding a session — listening on the advertised addresses and on `127.0.0.1` at ports from `port.min` to `port.max`, and carrying whatever the holder pipes into them — never reaching into the LAN.
- **Out of scope**: anything that can reach the control listener — a process on the host; for a `--wsl` listen, anything in any WSL 2 distro; for a native-Linux `docker0` listen, containers on a bridge network (default or user-defined); on Docker Desktop, every container, through `host.docker.internal` — can hold every pre-auth slot and so delay code-hub's handshakes by up to `handshakeTimeoutMs` per slot: a denial of service from co-located containers or processes, not a bypass of the challenge-response.

## Limitations

- **Standalone code-hub with a data dir outside `<projectsRoot>/.code-conductor/plugins/data/code-hub` is not found by the relay.** There is no flag for an arbitrary data dir; use that layout (or `--projects-root` on a copy of it).
- **The relay must see the same data dir.** A named volume or remote Docker needs `--projects-root` pointing at a directory that holds the nested `.code-conductor/plugins/data/code-hub` layout with a copy of the data dir in it — and a copied `relay.json` goes stale when code-hub regenerates it.
- **Native Linux: run the relay as the user that owns `<projectsRoot>/.code-conductor/plugins/data/code-hub/relay/`** (`0700`); otherwise it exits at startup with `cannot write …/host.json: Permission denied — run the relay as the user that owns …` (see Discovery).
- **The secret lives in the container's store**, readable by code-hub's user and anything running as it.
- **A `docker0` `--listen` is reachable from a LAN neighbour that adds a route** to it (the weak host model); there the challenge-response is the gate.
- **Loopback mirrors have no login**: any local process or user on the host can reach a mirrored app, like any local dev server.
- **The no-relay bridge-address fallback has no login either**, and it is reachable by anything that can route to the container's bridge network — the host and its other containers. The exposure stays while a relay is up: a mirror only moves the Start URL, the forwarder stays bound. It covers every ready app, every one not confirmed ready whose port is listening, and every live one adopted after a code-hub restart, except the always-on host code-conductor and an app while it has a LAN share. In a container it works only on a native-Linux Docker host in practice. Under WSL 2 (NAT) it is reachable from the Windows host and from other WSL 2 distros, which share the NAT network. Turn it off in **Hub settings** where that matters.
- **The page's share addresses update on Refresh**, not live; the status in the relay setup dialog is live.
- **Untested in CI**: Docker Desktop's `host.docker.internal` → host loopback path on macOS/Windows, the `docker0` default and gateway fallback on a real native-Linux Docker host, a second real LAN device, and Ctrl-C on Windows.
- **Python 3.9 compatibility is checked statically** (the tests parse the source for 3.7 syntax and scan for 3.10+ APIs); run the relay tests with `CODEHUB_PYTHON=python3.9` to check it for real.
- **Windows**: the `0600`/`0700` modes don't apply on NTFS — the user-profile ACL protects the files. The relay binds with `SO_EXCLUSIVEADDRUSE`, so it can't take a port another process holds non-exclusively.
- **Container and WSL detection are heuristics** (`/.dockerenv` or `/run/.containerenv`; the WSL kernel string and `wslinfo`). WSL 1 and mirrored WSL 2 get no relay or fallback; mirrored mode needs Hyper-V firewall inbound rules for LAN shares. CI does not test WSL. For containers,  the container-internal flag also needs every LAN IPv4 in `172.16.0.0/12` (in WSL 2 NAT every LAN address counts), so it misses Docker's `192.168.0.0/16` pools and Podman pasta, and can misfire on a host-network container on an all-`172.16.0.0/12` LAN.
- **IPv4 only.**
