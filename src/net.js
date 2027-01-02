import net from 'node:net';
import os from 'node:os';
import cp from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

// Allocate a free TCP port by binding to 0 and reading the assigned port,
// then closing. There is a small TOCTOU window between close and the child
// binding it: another process (a concurrently launching app, a health
// probe, cloudflared, etc.) can grab the same ephemeral port first, in
// which case the child's listen() fails with EADDRINUSE and it exits hard.
// runner.js retries on a freshly allocated port when it detects that.
export function allocatePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

// True when `port` can be bound right now on `host`, by default on every
// interface. Binding 0.0.0.0 is the strictest probe available: it fails if
// anything holds the port on any single address (measured on Linux — a listener on 127.0.0.1:P makes
// 0.0.0.0:P EADDRINUSE, since SO_REUSEADDR does not permit overlapping listen
// binds), which is exactly the question "is this fixed port free?". Same TOCTOU
// caveat as allocatePort — the child's own bind is the real backstop (see
// appManager's launch, which re-checks after the spawn settles). A specific
// `host` ignores a holder on any other address: for an app whose own LAN share
// holds the port there.
export function isPortFree(port, host = '0.0.0.0') {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.on('error', () => resolve(false));
    srv.listen(port, host, () => srv.close(() => resolve(true)));
  });
}

// Answers "is `port` held by a bind covering EVERY address?" — i.e. is the
// holder a wildcard (0.0.0.0) listener rather than an address-specific one.
// This is what separates "the app itself binds all interfaces, so it really is
// reachable on the LAN" from "some unrelated process holds one LAN address".
//
// It binds a loopback alias (127.0.0.2): any 127.0.0.0/8 address is a distinct
// bind target from 127.0.0.1 while still being purely local, so probing it
// never touches the network or any real interface. A wildcard bind covers it,
// so the outcome answers the question directly:
//   'held'         EADDRINUSE → something holds the port on all addresses
//   'free'         bound ok   → nothing does; any holder is address-specific
//   'inconclusive' any other error → nothing established. Covers both a
//                  one-off failure and the permanent case above, where the
//                  host has no loopback aliases at all.
// Tri-state on purpose: the caller must be able to report "unknown" rather than
// assert a cause it hasn't proved. Never throws.
//
// IMPORTANT: only Linux configures the whole 127.0.0.0/8 on loopback. macOS and
// Windows have 127.0.0.1 alone, so the alias bind fails EADDRNOTAVAIL there
// before the kernel ever considers the port — for every port, held or free.
// This probe is therefore permanently 'inconclusive' on those hosts, which is
// exactly why callers must fail safe on that answer instead of reading it as
// "nothing is wrong" (see appManager.share and frontend/src/lib/shareState.ts).
// CODEHUB_WILDCARD_PROBE_ADDR overrides the alias so tests can exercise that
// host class on Linux; nothing else should set it. Read per call (like
// projectsRoot's PROJECTS_ROOT) so it doesn't depend on module-load ordering.
export function probeWildcardHold(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.on('error', (e) => resolve(e.code === 'EADDRINUSE' ? 'held' : 'inconclusive'));
    srv.listen(port, probeAlias(), () => srv.close(() => resolve('free')));
  });
}

const DEFAULT_PROBE_ALIAS = '127.0.0.2';
const LOOPBACK_PROPER = '127.0.0.1';

// Both of the probe's decisive answers rest on one biconditional: binding the
// alias must fail EADDRINUSE *if and only if* a wildcard holder exists. 'free'
// (⇒ no wildcard holder) is the only verdict downstream may stay quiet on, and
// 'held' (⇒ almost certainly the app) is the one that shouts — so an alias that
// breaks the biconditional in either direction is dangerous, and the two
// directions fail in opposite ways.
//
// An alias qualifies only if it is (a) IPv4 — an IPv4 wildcard bind cannot
// cover another address family — and (b) a *specific* address that no listener
// here is expected to bind on its own account. Measured on this host, against a
// port held only on 127.0.0.1 (i.e. no wildcard holder at all):
//   ::1 / localhost   bind OK  → false 'free'  → silent on a real exposure
//   0.0.0.0           EADDRINUSE → false 'held' → 0.0.0.0 IS the wildcard, so it
//                     collides with a holder on ANY single address; 'held' would
//                     mean "somebody, somewhere", not "a wildcard holder"
//   127.0.0.1         EADDRINUSE → false 'held' → it is exactly what a
//                     loopback-only app binds, so it collides with the very app
//                     being probed
// The rest of the IPv4 space is safe: an unconfigured address (0.0.0.0/8,
// 192.0.2.1) only ever yields EADDRNOTAVAIL ⇒ the fail-safe 'inconclusive', and
// broadcast/multicast literals were measured to satisfy the biconditional.
//
// A rejected value falls back to the default rather than disabling the probe:
// the default provably supports the inference, so production keeps giving
// correct verdicts (including the quiet one, when it is genuinely earned)
// whatever ends up in the environment. Logged, never silent.
function probeAlias() {
  const override = process.env.CODEHUB_WILDCARD_PROBE_ADDR;
  if (!override) return DEFAULT_PROBE_ALIAS;
  const why = !net.isIPv4(override)
    ? 'not an IPv4 literal (it could not be covered by a 0.0.0.0 bind, so a wildcard hold would read as free)'
    : Number(override.split('.')[0]) === 0
      ? 'in 0.0.0.0/8 — the unspecified address is itself the wildcard, so it collides with a holder on any single address'
      : override === LOOPBACK_PROPER
        ? 'the loopback address a loopback-only app binds itself, so it collides with the app being probed'
        : null;
  if (why) {
    console.warn(`[code-hub] CODEHUB_WILDCARD_PROBE_ADDR='${override}' is ${why} — ignoring it and probing ${DEFAULT_PROBE_ALIAS}. The alias must be a specific IPv4 address nothing else is expected to bind.`);
    return DEFAULT_PROBE_ALIAS;
  }
  return override;
}

// Pure text parser: extracts LAN-reachable IPv4 addresses from `ip -4 addr`
// or `ifconfig -a` output (either GNU/net-tools or busybox/toybox style).
// Excludes loopback (127.0.0.0/8) and point-to-point addresses (a /32
// prefix or a 255.255.255.255 netmask — how VPN/tunnel interfaces like
// `tun0` show up), since those aren't reachable from another LAN device.
// Exported so tests can feed it canned text without touching child_process.
export function parseLanIPv4s(text) {
  const found = [];
  const isLan = (ip, pointToPoint) => { if (!ip.startsWith('127.') && !pointToPoint) found.push(ip); };

  // `ip -4 addr`: "inet 192.168.2.8/24 brd ... scope global wlan0"
  for (const m of text.matchAll(/inet\s+(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})\b/g)) {
    isLan(m[1], Number(m[2]) === 32);
  }
  // `ifconfig` (busybox/toybox): "inet 192.168.2.8  netmask 255.255.255.0"
  // and legacy net-tools: "inet addr:192.168.2.8  Bcast:...  Mask:255.255.255.0"
  for (const m of text.matchAll(/inet\s+(?:addr:)?(\d{1,3}(?:\.\d{1,3}){3})[^\n]*?(?:netmask|Mask:)\s*(\d{1,3}(?:\.\d{1,3}){3})/gi)) {
    isLan(m[1], m[2] === '255.255.255.255');
  }
  return [...new Set(found)];
}

// Fallback for hosts where os.networkInterfaces() can't see any interface
// beyond loopback (observed on Termux/Android: the app sandbox blocks the
// netlink-based enumeration libuv uses, even though the LAN address is
// still visible to ioctl-based tools). Tries `ip` then `ifconfig`, whichever
// is present; silently yields [] if neither works. Cached briefly in case a
// share is created/refreshed in quick succession — irrelevant on a normal
// host, where os.networkInterfaces() already finds real interfaces and this
// is never called. Only invoked via enumerateUrls(port, { lanFallback: true }),
// i.e. only from the LAN share path — never for general URL enumeration.
let fallbackCache = null; // { ips, at }
const FALLBACK_CACHE_MS = 5000;

function fallbackLanIPv4s() {
  const now = Date.now();
  if (fallbackCache && now - fallbackCache.at < FALLBACK_CACHE_MS) return fallbackCache.ips;
  let ips = [];
  for (const [cmd, args] of [['ip', ['-4', 'addr']], ['ifconfig', ['-a']]]) {
    try {
      const out = cp.execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      ips = parseLanIPv4s(out);
      if (ips.length) break;
    } catch { /* binary missing / not permitted — try the next one */ }
  }
  fallbackCache = { ips, at: now };
  return ips;
}

function interfaceIPv4s() {
  const ips = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.family === 'IPv4' && !ni.internal) ips.push(ni.address);
    }
  }
  return ips;
}
let interfaceIPv4sProbe = interfaceIPv4s;

// Test seam: replace the os.networkInterfaces()-derived list localIPv4s()
// starts from (`null` restores the real one), so app URLs, share binds and the
// names of a new LAN certificate all see the same addresses.
export function _setLocalIPv4sProbe(fn) { interfaceIPv4sProbe = fn ?? interfaceIPv4s; }

// Non-internal IPv4 addresses the machine exposes (LAN access from a phone).
// The `ip`/`ifconfig` shell-out fallback only runs when `lanFallback` is true —
// it's for the LAN-share path (appManager.js), which needs a real LAN IP to
// hand to another device (and to name in a LAN certificate made now); plain
// app-card URLs should reflect only what Node's os.networkInterfaces() sees.
// Single source of truth for local IPs — used by both URL enumeration and a new
// LAN certificate's names (src/lanCert.js).
export function localIPv4s({ lanFallback = false } = {}) {
  const ips = new Set(interfaceIPv4sProbe());
  if (ips.size === 0 && lanFallback) {
    for (const ip of fallbackLanIPv4s()) ips.add(ip);
  }
  return [...ips];
}

// Kernel `osrelease` text → 'wsl1' | 'wsl2' | null. WSL 1 reports
// `4.4.0-19041-Microsoft`; WSL 2 reports `<ver>-microsoft-standard-WSL2` (or a
// custom kernel's own string). The kernel is the signal because WSL_DISTRO_NAME
// and WSL_INTEROP are missing under systemd services.
export function parseWslKernel(osrelease) {
  const text = String(osrelease ?? '');
  if (!/microsoft/i.test(text)) return null;
  return /^\d+\.\d+\.\d+-\d+-Microsoft$/.test(text.trim()) ? 'wsl1' : 'wsl2';
}

// `wslinfo --networking-mode` output → the mode, lowercased and trimmed.
export function parseNetworkingMode(stdout) {
  return String(stdout ?? '').trim().toLowerCase();
}

// Pure environment decision → { env, reason }. env is 'container' (Docker /
// Podman), 'wsl' (WSL 2 with NAT networking — the VM's addresses never reach
// the LAN, like a container's bridge) or 'host' (everything else, including
// WSL 1 and mirrored WSL 2, which share Windows' addresses). A container wins
// over a WSL kernel (Docker Desktop containers report one). Only a positive
// `nat` answer from wslinfo gives 'wsl'; anything unclear — including a
// missing wslinfo (WSL < 2.0.4, or a distro without /usr/bin) — fails safe to
// 'host', because mirrored mode (WSL ≥ 2.0.0) makes the default-route
// interface a real LAN adapter, where a forwarder would be ungated LAN
// exposure. A misclassification then means "no fallback", never that.
export function classifyEnvironment({ container, kernel, networkingMode = null, networkingError = null }) {
  if (container) return { env: 'container', reason: 'container marker file present' };
  if (!kernel) return { env: 'host', reason: 'not a WSL kernel' };
  if (kernel === 'wsl1') return { env: 'host', reason: 'WSL 1 uses the Windows network stack directly: nothing to bridge' };
  if (networkingError) return { env: 'host', reason: `wslinfo failed: ${networkingError}` };
  if (networkingMode === null) return { env: 'host', reason: 'wslinfo not found: networking mode unknown (needs WSL ≥ 2.0.4)' };
  if (networkingMode === 'nat') return { env: 'wsl', reason: 'WSL 2 with NAT networking' };
  return { env: 'host', reason: `WSL 2 with ${networkingMode} networking: shares Windows' addresses` };
}

function realEnvironmentProbe() {
  const container = existsSync('/.dockerenv') || existsSync('/run/.containerenv');
  let kernel = null;
  try { kernel = parseWslKernel(readFileSync('/proc/sys/kernel/osrelease', 'utf8')); } catch { /* not Linux */ }
  let networkingMode = null;
  let networkingError = null;
  if (kernel === 'wsl2') {
    try {
      networkingMode = parseNetworkingMode(cp.execFileSync('wslinfo', ['--networking-mode'], { timeout: 2000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
    } catch (e) {
      if (e?.code !== 'ENOENT') networkingError = e?.message ?? String(e);
    }
  }
  const { env, reason } = classifyEnvironment({ container, kernel, networkingMode, networkingError });
  if (kernel) console.log(`[code-hub] environment: ${env} — ${reason}`);
  return env;
}

let environmentProbe = null; // null = the real probe, memoized below
let environmentCache = null;

// 'container' | 'wsl' | 'host'. The real probe runs once per process.
export function environment() {
  if (environmentProbe) return environmentProbe();
  environmentCache ??= realEnvironmentProbe();
  return environmentCache;
}

// Test seam: replace the environment (`fn` returns 'container' | 'wsl' |
// 'host'; `null` restores the real probe).
export function _setEnvironmentProbe(fn) { environmentProbe = fn ?? null; }

// A heuristic: true when a LAN share's addresses are internal to code-hub's
// container or WSL 2 VM, so unreachable from the LAN. 'container': every one of
// `ips` inside 172.16.0.0/12 (Docker's default bridge pools) — it misses other
// pools and can misfire on a host-network container; see "Limitations" in
// docs/host-relay.md. 'wsl': any address (a NAT VM's never reach the LAN,
// whatever the subnet). 'host': never. An empty list claims nothing.
export function bridgeOnlyLan(ips, env) {
  if (!ips.length) return false;
  if (env === 'wsl') return true;
  if (env !== 'container') return false;
  return ips.every((ip) => {
    const [a, b] = ip.split('.').map(Number);
    return a === 172 && b >= 16 && b <= 31;
  });
}

// The address the no-relay fallback forwards apps on (bridgeForward.js), by
// environment: a container's bridge address (first local IPv4, only when the
// addresses look bridge-only); WSL 2 (NAT): the VM's own address, which the
// Windows host can route to (`natAddress` is a thunk); a plain host: none.
export function bridgeAddressFor(env, ips, natAddress) {
  if (env === 'container') return bridgeOnlyLan(ips, env) ? (ips[0] ?? null) : null;
  if (env === 'wsl') return natAddress();
  return null;
}

// First non-internal IPv4 of the default-route interface (`interfaces` has the
// os.networkInterfaces() shape), or null. Keeps docker0 / br-* interfaces of a
// Docker Engine inside WSL from being picked.
export function natInterfaceIPv4(routeText, interfaces) {
  const route = parseDefaultRoute(routeText);
  if (!route) return null;
  const hit = (interfaces[route.iface] ?? []).find((ni) => ni.family === 'IPv4' && !ni.internal);
  return hit?.address ?? null;
}

let natAddressProbe = () => {
  try { return natInterfaceIPv4(readFileSync('/proc/net/route', 'utf8'), os.networkInterfaces()); } catch { return null; }
};
const realNatAddressProbe = natAddressProbe;

// Test seam: replace the WSL VM address source (`null` restores the real one).
export function _setNatAddressProbe(fn) { natAddressProbe = fn ?? realNatAddressProbe; }

const realBridgeProbe = (ips) => bridgeAddressFor(environment(), ips, () => natAddressProbe());
let bridgeProbe = realBridgeProbe;

// The address the no-relay fallback forwards apps on in a container or WSL 2
// (NAT), or null (see bridgeAddressFor).
export function bridgeIPv4() {
  return bridgeProbe(localIPv4s()) ?? null;
}

// Test seam: replace the decision bridgeIPv4() makes over the local addresses
// (`fn` maps the addresses to an address or null; `null` restores the real one).
export function _setBridgeProbe(fn) { bridgeProbe = fn ?? realBridgeProbe; }

// Every URL that serves an app bound to `port`: the `localhost` loopback name
// plus each non-internal IPv4 (see localIPv4s). Only one loopback URL is
// emitted (localhost) — the 127.0.0.1 form is an equivalent duplicate. `scheme`
// is 'http' by default; the LAN-share path passes 'https' when TLS-wrapped.
export function enumerateUrls(port, { lanFallback = false, scheme = 'http' } = {}) {
  const urls = [`${scheme}://localhost:${port}`];
  for (const ip of localIPv4s({ lanFallback })) urls.push(`${scheme}://${ip}:${port}`);
  return urls;
}

// The first default route in `/proc/net/route` text (Linux): { iface, gateway }
// or null. Fields are hex in host byte order, so this reads them as a
// little-endian host does.
export function parseDefaultRoute(text) {
  for (const line of text.split('\n').slice(1)) {
    const [iface, dest, gateway, flags] = line.trim().split(/\s+/);
    if (dest !== '00000000' || !/^[0-9A-Fa-f]{8}$/.test(gateway ?? '') || !(parseInt(flags, 16) & 0x2)) continue;
    const n = parseInt(gateway, 16);
    return { iface, gateway: [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24].join('.') };
  }
  return null;
}

// This machine's default gateway (from inside a bridge container: the Docker
// host; from WSL 2 NAT: the Windows host), or null where /proc/net/route can't
// be read.
export function defaultGatewayIPv4() {
  try { return parseDefaultRoute(readFileSync('/proc/net/route', 'utf8'))?.gateway ?? null; } catch { return null; }
}

// True when a TCP connection to host:port is accepted right now, within
// `timeoutMs` when one is given.
export function answersAt(host, port, timeoutMs = 0) {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port, timeout: timeoutMs });
    const done = (answer) => { sock.destroy(); resolve(answer); };
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
    sock.once('timeout', () => done(false));
  });
}

// True when a TCP connection to localhost:port is accepted right now.
export const isListening = (port) => answersAt('127.0.0.1', port);
