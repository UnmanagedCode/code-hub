import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  discoverApps, projectsRoot, MANIFEST_FILENAME, appDir, listWorktreeDirs, isWorktreeId,
  WORKTREE_ID_QUALIFIER,
  validateManifestObject, MIN_FIXED_PORT, MAX_FIXED_PORT, isValidFixedPort, readRegistry, writeRegistry, registerInMemory,
} from './projects.js';
import * as state from './state.js';
import * as runner from './runner.js';
import * as appLog from './appLog.js';
import * as tunnel from './tunnel.js';
import * as tailscale from './tailscale.js';
import { allocatePort, isPortFree, probeWildcardHold, enumerateUrls, localIPv4s, environment, bridgeOnlyLan, bridgeIPv4, answersAt } from './net.js';
import * as hostRelay from './hostRelay.js';
import * as loopbackMirror from './loopbackMirror.js';
import * as bridgeForward from './bridgeForward.js';
import * as bridgeCheck from './bridgeCheck.js';
import * as linkCheck from './linkCheck.js';
import { directAccess, funnelPortOrder, isLoopbackHost, linkAccess, opensHere, shareWays } from './access.js';
import * as hubSettings from './hubSettings.js';
import { appUrls } from './appUrls.js';
import { shareLinks } from './shareLinks.js';
import { qrSvg } from './qr.js';
import { headSha, currentBranch, lastCommitAt } from './git.js';
import { startAuthProxy } from './authproxy.js';
import { loginKey } from './loginKey.js';
import { generateSelfSigned } from './selfsigned.js';
import { isEmbedded, isHostConductorId, hostConductorPort, hostConductorDir, HOST_CONDUCTOR_ID } from './hostConductor.js';
import * as conductorProjects from './conductorProjects.js';
import * as appSettings from './appSettings.js';
import * as autoRun from './autoRun.js';
import * as pins from './pins.js';
import { httpError } from './httpError.js';
import { validateShareOptions, FUNNEL_PORTS, SHARE_MODES } from './shareOptions.js';

// In-memory mirror of the persisted state, loaded once at init and kept in
// sync on every mutation. This module is the single source of truth for
// "what is running"; routes.js is a thin layer over it.
let store = { apps: {} };

// Live auth-proxy handles, keyed by app id. In-memory only: the password and
// the proxy server never survive a code-hub restart (see init teardown).
const proxies = new Map();
// proxy → the running record it belongs to: the one it was committed for, or
// the one a restart handed it to (see teardownShare, handOverShare).
const proxyOwner = new WeakMap();
// A LAN share's host-relay exposure, keyed by app id beside its proxy (and
// owner-checked with it): closed whenever the proxy is.
const relayHandles = new Map();

// Ids whose live proxy holds the app's stored default password: added when
// share() seeds from it; removed by a password edit or teardownShare. Drives
// the `passwordIsDefault` flag the UI masks on.
const defaultPasswordShares = new Set();

// startAuthProxy options for an app's stored default login: only the fields
// that are set, so an unset username stays 'hub' and an unset password stays
// random.
function credOpts(creds) {
  return {
    ...(creds.username ? { username: creds.username } : {}),
    ...(creds.password ? { password: creds.password } : {}),
  };
}

// True when `dir` is `root` itself or a descendant of it. Used to decide
// whether the injected host-conductor dir is reachable by discoverApps()'s
// root scan at all.
function isUnderRoot(root, dir) {
  const rel = path.relative(root, dir);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export async function init() {
  await appSettings.migrateLegacyFile();
  // The ONE awaited conductor call: it lands the project overlay before the
  // first listing, off the request path and bounded by the overlay's own
  // timeout. No-op when standalone; every later refresh is fired lazily by
  // discovery and never awaited.
  await conductorProjects.refresh();
  // Every record is about to be replaced by a fresh object, so no in-process
  // share state may outlive this point: kill the share children of the
  // records being discarded (one still inside its post-commit persist isn't
  // on disk yet, so the sweep below would never see it) — which also releases
  // its committed funnel slot — and close every proxy (teardownShare is
  // record-scoped and would skip one committed for a record that no longer
  // exists). A share still in flight is left to abandon itself: its record no
  // longer exists, so it can't commit, and it keeps its `sharing` entry and
  // any pending slot claim until it has closed what it started, so a later
  // share of the app waits for it instead of racing it. Nothing of this
  // exists on a real boot; only a re-run init() in one process finds any.
  //
  // The store is emptied FIRST, before any await: an in-flight share checks
  // `store.apps[id] === rec` right before committing, so for as long as the
  // old store were still in place (the load below awaits) it could commit a
  // live, unlisted share after the sweep had already run.
  const discarded = store;
  store = { apps: {} };
  for (const op of lifecycles.values()) op.stopped = true;
  for (const [id, rec] of Object.entries(discarded.apps)) if (rec.tunnel) killShareChild(id, rec.tunnel);
  for (const proxy of proxies.values()) proxy.close();
  proxies.clear();
  for (const handle of relayHandles.values()) handle.close();
  relayHandles.clear();
  defaultPasswordShares.clear();
  qrCache.clear();
  store = await state.load();
  // reconcile drops records whose app pid is dead — which, for an app that
  // died in the same window code-hub did, would delete the only record of a
  // still-running share child. It hands those back instead of stranding them
  // (see state.reconcile) and they are killed here, BEFORE the sweep below,
  // because their records no longer hold them to be swept.
  const { strandedShares } = await state.reconcile(store);
  for (const { id, tunnel: t } of strandedShares) killShareChild(id, t, { verify: true });
  appLog.startSweep(() => Object.keys(store.apps));
  // A persisted share from before a restart points at an auth proxy that no
  // longer exists (in-process, gone with the old code-hub). Tear the orphaned
  // child down so it can't serve a broken URL — the share simply needs
  // re-creating (the UI's Share button reappears). Routed through
  // teardownShare so the per-kind kill lives in one place; at init the
  // proxies/qrCache maps are empty, so it does exactly the same thing.
  let mutated = false;
  for (const [id, rec] of Object.entries(store.apps)) {
    // `verify`: these pids come off disk, so they may have been recycled since
    // the process that wrote them died — every other teardown site signals a
    // child this process spawned and needs no check.
    if (rec.tunnel) { teardownShare(id, rec, { verify: true }); mutated = true; }
  }
  // Embedded as a code-conductor plugin: the host conductor is already
  // running (started by something else), so synthesize a record for it with
  // no pid/pgid to track — list()/start()/stop()/share() special-case this
  // id to treat it as always-on instead of an ordinary app. It has no real
  // pid, so state.reconcile() prunes it again on the next boot; we simply
  // re-synthesize it here every time, same as any other share not
  // surviving a restart.
  if (isEmbedded()) {
    const port = hostConductorPort();
    const injectedDir = hostConductorDir();
    let appPath = null;
    if (injectedDir) {
      // Modern conductor: it injected its own checkout dir, which may live
      // OUTSIDE the scanned projects root. Use it directly — no under-root
      // discovery needed. list()'s second loop surfaces this store.apps
      // record even though discoverApps() never returns it.
      appPath = injectedDir;
      // Register in-memory only when the id actually resolves to something
      // under the root: the checkout itself, or — since a worktree need not
      // be a sibling of its checkout, cc rooting a local-system project's
      // worktrees at `<root>/.worktrees/<project>/` wherever its tree lives —
      // at least one worktree of it, which needs the registration to inherit
      // a manifest at all. Registering
      // when neither exists would make discoverApps() warn about an orphaned
      // key on every call, and could shadow the injected dir with a same-named
      // but unrelated sibling under the root (wrong path/git info).
      const hasInRootWorktree = (await listWorktreeDirs()).worktrees.some((w) => w.project === HOST_CONDUCTOR_ID);
      if (isUnderRoot(projectsRoot(), injectedDir) || hasInRootWorktree) {
        registerInMemory(HOST_CONDUCTOR_ID, { start: 'npm start', name: 'code-conductor', healthPath: '/' });
      }
    } else {
      // Older conductor (no CONDUCTOR_PROJECT_DIR): fall back to discovering a
      // `code-conductor/` dir under the root. The conductor carries no
      // `.hub.json` of its own, so register it in-memory (never persisted)
      // before discovering — this is what makes discoverApps() find it at
      // all, and lets a `code-conductor:<key>` worktree with no manifest of
      // its own inherit one via projects.js's worktree-parent-fallback.
      registerInMemory(HOST_CONDUCTOR_ID, { start: 'npm start', name: 'code-conductor', healthPath: '/' });
      const discovered = await discoverApps();
      const app = discovered.find((a) => a.id === HOST_CONDUCTOR_ID && !a.isWorktree);
      appPath = app ? app.path : null;
    }
    if (appPath && port) {
      store.apps[HOST_CONDUCTOR_ID] = {
        id: HOST_CONDUCTOR_ID, project: HOST_CONDUCTOR_ID, path: appPath,
        isWorktree: false, branch: null,
        pid: null, pgid: null, port,
        startedSha: null, startedAt: null, tunnel: null,
      };
      mutated = true;
    }
  }
  if (mutated) await persist();
  else syncExposures();
}

// THE authority for "which app holds which Tailscale Funnel port". Funnel
// serves a fixed set of public ports (shareOptions.FUNNEL_PORTS), and tailscaled
// lets exactly one funnel hold each, so there is one slot per port and every
// per-port 409 is derived from this — nothing scans the app records for a
// holder. Two sources of truth is precisely what went wrong before: any site
// that dropped a record without telling the slot left it naming a share that
// no longer existed, wedging that port until a restart.
//
//   Funnel port → { id, pid, pending }
//     pending — the share is still coming up: no pid yet, no record yet.
//               share() claims its port SYNCHRONOUSLY before its first await,
//               because rec.tunnel isn't written until the funnel is up (up to
//               the full readiness backstop), so two concurrent requests for
//               one port would otherwise both pass any records-based check. A
//               pending slot blocks its OWN app too — a second concurrent share
//               of A would orphan the first one's proxy and funnel child.
//     pid     — the funnel child this slot names, once it is up.
//
// Released precisely when the child it NAMES is killed (see killShareChild),
// never on an id or port match: share() claims a slot and then tears down that
// same app's previous funnel — on this port or another — so an id-keyed
// release would drop the claim it just made. Keying on pid makes teardownShare
// the single release point, which is what lets "route every record-dropping
// site through teardownShare" close the whole class rather than three
// instances of it.
const funnelSlots = new Map();

// pids of SIGTERMed tailscale funnels that may still be exiting. Until one is
// gone, tailscaled still holds its Funnel port and refuses a new funnel there,
// so the next tailscale share waits all of them out (see share()) — bounded by
// waitForExit's timeout, and with no need to know which port each one held.
// Covers re-sharing one app, moving it to another port, and unsharing A then
// sharing B.
const expiringFunnelPids = new Set();

// SIGTERM the child publishing a share, dispatching on its kind (a LAN share
// has none). Split out of teardownShare so init() can also kill a child whose
// record reconcile already dropped — at that point there is no record left to
// tear down, only a pid.
//
// `verify` guards the ONLY case where the pid did not come from a child we
// spawned in this process: pids read back from state.json can have been
// recycled across a reboot, and signalling a recycled pid would SIGTERM (and,
// on an unresponsive one, SIGKILL) an unrelated process group on the user's
// machine. See tailscale.looksLikeFunnel.
function killShareChild(id, t, { verify = false } = {}) {
  if (!t || t.kind === 'lan') return;
  linkCheck.forget(t.url);
  if (t.kind === 'tailscale') {
    if (verify && !tailscale.looksLikeFunnel(t.pid)) {
      console.error(`[appManager] ${id}: persisted funnel pid ${t.pid} is not a tailscale funnel (recycled?) — not signalling it`);
    } else {
      tailscale.stopFunnel(t.pid);
      if (t.pid) expiringFunnelPids.add(t.pid);
    }
    for (const [port, slot] of funnelSlots) {
      if (!slot.pending && slot.pid === t.pid) funnelSlots.delete(port);
    }
  } else {
    tunnel.stopTunnel(t.pid);
  }
}

// Tear down a share: close the auth proxy (if any) and its host-relay exposure,
// and kill the child that publishes it. Leaves rec.tunnel null. Safe to call when nothing is shared.
// A tailscale funnel runs in the foreground, so SIGTERM is the whole teardown
// — the CLI removes its own funnel config on exit (see src/tailscale.js).
//
// EVERY site that drops or replaces a record carrying a share must come
// through here — init's sweep, list()'s reap, stop(), unshare(), a launch that
// finds the share's child dead — or, for a launch replacing a record, move the
// share to the new one (handOverShare). That is the single-authority rule that
// keeps funnelSlots from ever naming a share that no longer exists.
//
// Synchronous, so the in-memory maps are consistent the instant it returns.
// The SIGTERM it sends is NOT awaited, though, so the killed child may still
// be exiting afterwards — which matters only for tailscale, where a lingering
// funnel still holds its Funnel port: `expiringFunnelPids` records it and the
// next tailscale share waits for it.
//
// Record-scoped: the live proxy (and the id-keyed state that describes it) is
// touched only when it belongs to `rec`, so a caller holding a stopped or
// replaced record can never close the share of the record that replaced it.
// `rec` undefined means "no record left": whatever proxy remains is an orphan.
function teardownShare(id, rec, opts) {
  const proxy = proxies.get(id);
  if (!proxy || !rec || proxyOwner.get(proxy) === rec) {
    if (proxy) { proxy.close(); proxies.delete(id); }
    relayHandles.get(id)?.close();
    relayHandles.delete(id);
    defaultPasswordShares.delete(id);
    qrCache.delete(id);
  }
  if (rec?.tunnel) killShareChild(id, rec.tunnel, opts);
  if (rec) rec.tunnel = null;
}

// Free every slot whose funnel has died on its own (an OOM kill, a stray
// kill) — refusing every other app on behalf of a funnel that no longer exists
// would wedge that port until a restart. A pending claim is never stale: its
// share() call is still running. Returns whether it tore a share down (the
// caller persists).
function reapFunnelSlots() {
  let toreDown = false;
  for (const [port, slot] of funnelSlots) {
    if (slot.pending || state.pidAlive(slot.pid)) continue;
    const rec = store.apps[slot.id];
    if (rec?.tunnel?.pid === slot.pid) { teardownShare(slot.id, rec); toreDown = true; } // drops the stale URL/creds/QR too
    funnelSlots.delete(port);
  }
  return toreDown;
}

function tailscaleUnavailable() {
  const e = new Error('tailscale is not available — start tailscaled and log in to share via a Tailscale Funnel URL');
  e.statusCode = 501;
  return e;
}

// Which app blocks a tailscale share of `id` on `funnelPort`, or null when
// nothing does. Reads funnelSlots ONLY. A slot held by this same app does not
// block — that is a re-share, which replaces it.
function funnelBlockedBy(id, funnelPort) {
  reapFunnelSlots();
  const slot = funnelSlots.get(funnelPort);
  if (!slot) return null;
  if (slot.pending) return slot.id; // blocks everyone (its own app can't get here: share() serialises an app's shares)
  return slot.id === id ? null : slot.id;
}

// Every Funnel port and the app holding it (a pending claim included), or null
// when free — the listing's `funnelPorts`. Reaps dead holders first, so a
// funnel that died on its own reads as free; `toreDown` tells list() to persist.
function funnelOccupancy() {
  const toreDown = reapFunnelSlots();
  return { toreDown, ports: FUNNEL_PORTS.map((port) => ({ port, holder: funnelSlots.get(port)?.id ?? null })) };
}

// Give `from`'s share to the record that replaces it, in the same synchronous
// step that puts `to` in the store: same proxy, child, link and login. A share
// whose child died meanwhile is ended instead.
function handOverShare(id, from, to) {
  if (!from?.tunnel) return;
  if (shareChildDead(from.tunnel)) { teardownShare(id, from); return; }
  to.tunnel = from.tunnel;
  from.tunnel = null;
  const proxy = proxies.get(id);
  if (proxy) proxyOwner.set(proxy, to);
}

// The tunnel or funnel child has died on its own, so the link is gone for good.
const shareChildDead = (t) => t.kind !== 'lan' && !state.pidAlive(t.pid);

// The loopback mirror set and the bridge forwarder set are derived from the
// store each mutation persists: every app appServing() accepts but the
// always-on host conductor (code-hub never started it). The shares of apps that
// aren't serving drop their connections. Also run when a start's readiness
// settles (see start()), on a runner change (see runner.onChange below: a child
// exiting, so a crash drops its exposures without waiting for a persist, or an
// unconfirmed one turning ready or starting to listen), when a host client
// finds a mirrored port refusing, when a LAN share starts, when any share ends
// (see shareNow), and when the hub settings change. An ADOPTED app
// (no child of ours to exit) that dies is noticed by either that refusal or a
// listing (list() prunes its record, unless a share keeps it, and re-syncs).
async function persist() {
  syncExposures();
  await state.save(store);
}

// Whether requests may reach the app's port: what its share forwards to, and what
// the mirrors and forwarders expose. Only once ready, or unconfirmed with its
// port listening, never before: another process may hold the port until then, and
// where the host's loopback is the app's own (a host-network container), a relay
// listener bound first would take the app's port before the app could — and a
// bridge forwarder bound first would take the bridge address from an app about
// to bind 0.0.0.0.
function appServing(rec) {
  if (isHostConductorId(rec.id)) return true;
  if (rec.pid === null) return false; // ended by code-hub; a runtime is the replacement's
  const rt = runner.runtime(rec.id);
  if (rt) return rt.status === 'ready' || (rt.status === 'unconfirmed' && rt.listening);
  return state.pidAlive(rec.pid); // adopted after a restart: no runtime, already listening
}

// A share proxy's target (see authproxy.js): the port of the app as it is now.
const shareTarget = (id) => () => {
  const rec = store.apps[id];
  return rec && appServing(rec) ? rec.port : null;
};

// A LAN share holds the app's bridge address — committed, or in flight for
// this very record — so its forwarder stands aside: a fixed-port LAN share
// binds that address itself, gated. Tunnel and tailscale shares bind nothing
// there and leave the forwarder up.
function lanShared(rec) {
  const op = sharing.get(rec.id);
  return rec.tunnel?.kind === 'lan' || (!!op?.lan && op.rec === rec);
}

function syncExposures() {
  const exposed = Object.values(store.apps).filter((rec) => !isHostConductorId(rec.id) && appServing(rec));
  loopbackMirror.sync(exposed.map((rec) => ({ id: rec.id, port: rec.port })), syncExposures);
  // The forwarders don't depend on the relay: with a mirror up, only the
  // Start URL moves to it (see appUrls).
  const host = hubSettings.get().bridgeFallback ? bridgeIPv4() : null;
  bridgeForward.sync(exposed.filter((rec) => !lanShared(rec)).map((rec) => ({ id: rec.id, port: rec.port })), host);
  for (const [id, proxy] of proxies) if (shareTarget(id)() === null) proxy.dropConnections();
}

runner.onChange(() => syncExposures());

// The URLs of a running app's route: through the host loopback mirror first
// while there is one, else the bridge address while the app is reachable
// there (see appUrls).
function urlsFor(id, port, routePath = '/') {
  return appUrls({ port, routePath, lanIps: localIPv4s(), hostLoopbackPort: loopbackMirror.hostPort(id), bridgeHost: bridgeForward.urlHost(id) });
}

// The routes an app is opened at: the manifest's, else a single implicit one at `/`.
function routeDefsOf(id, manifest) {
  return manifest?.routes ?? [{ name: manifest?.name ?? id, path: '/' }];
}

// A share's `links` (see shareLinks.js), each with the QR of its `openUrl`. The
// token in `openUrl` is exchanged for a cookie server-side (see authproxy.js) —
// no credentials ever appear in a URL or QR.
//
// The set is cached per app and reused until one of the `openUrl`s changes, so a
// listing renders no QR. Lives in memory like the `proxies` map and is cleared
// in teardownShare. Used by share() and list(), so every client is served the
// QRs from one place.
const qrCache = new Map(); // id → { key, svgs }

async function linksFor(id, { bases, token, routes }) {
  const links = shareLinks({ bases, token, routes });
  const key = JSON.stringify(links.map((l) => l.openUrl));
  let hit = qrCache.get(id);
  if (hit?.key !== key) {
    hit = { key, svgs: await Promise.all(links.map((l) => qrSvg(l.openUrl))) };
    qrCache.set(id, hit);
  }
  return links.map((l, i) => ({ ...l, qrSvg: hit.svgs[i] }));
}

// The base addresses a share's links are built on, primary first: a LAN share's
// every address, else its one public URL.
const shareBases = (t) => (t.urls?.length ? t.urls : [t.url]);

// The app's own kept LAN share holds its fixed port on the LAN addresses, which
// leaves loopback for the app.
const ownShareOnPort = (rec, fixedPort) => rec?.tunnel?.kind === 'lan' && rec.tunnel.proxyPort === fixedPort;
// Only a possibility: an EADDRINUSE in the output can be about another port.
const ownShareNote = (port) => `If the app could not bind port ${port}, its own LAN share may be what holds it: Stop sharing frees it`;
const hitBusyPort = (rt) => rt?.status === 'crashed' && /EADDRINUSE/.test(rt.output);

// What a dead app's run left to show: its `reason`, and `error`, the reason with
// the output tail.
function crashText(rec, rt) {
  if (!hitBusyPort(rt) || !ownShareOnPort(rec, rec?.fixedPort)) return { reason: rt.reason, error: rt.error };
  const reason = `${rt.reason}. ${ownShareNote(rec.fixedPort)}`;
  return { reason, error: reason + rt.error.slice(rt.reason.length) };
}

// An app's status as of now, with its `error` where the status sets one.
// `down`: there is no process to show a port for.
function statusOf(id, rec) {
  if (rec && isHostConductorId(id)) return { status: 'running' }; // always on, no pid/runtime to track
  const rt = runner.runtime(id);
  const ended = rt?.status === 'crashed' || rt?.status === 'exited';
  if (rec && !ended && state.pidAlive(rec.pid)) {
    // No runtime ⇒ adopted after a restart.
    return { status: rt ? rt.status : 'running', ...(rt?.status === 'unconfirmed' ? { error: rt.error } : {}) };
  }
  const op = lifecycles.get(id);
  if (op && !op.stopped) return { status: 'starting', down: true };
  if (rec && rec.pid !== null && ended) return { status: 'crashed', error: crashText(rec, rt).error };
  return { status: 'stopped', down: true };
}

// Merge discoverable apps (main checkouts + worktrees with a `.hub.json`)
// with running records. A running app whose source dir has since been removed
// still appears, flagged sourceMissing, so it can be stopped. `pageHost`: the
// host of the page that asks, for what each app is to that device (`here`).
export async function list({ pageHost } = {}) {
  const discovered = await discoverApps();
  const byId = new Map(discovered.map((a) => [a.id, a]));
  const settings = await appSettings.readAll();
  const entries = [];
  let mutated = false;

  const links = new Map(); // id → linkFor(), read together with the listed `tunnel`

  // `rec`: the app's record as the store has it in this very step.
  const build = async (base, rec) => {
    // The always-on host conductor may live at an injected dir OUTSIDE the
    // scanned projects root, so discoverApps() never returns it (byId misses
    // it) even though its checkout is present. Don't flag it sourceMissing —
    // the git-info lines below then read from base.path (the injected dir) as
    // usual. Under-root (discovered) and standalone cases are unaffected.
    const sourceMissing = !byId.has(base.id) && !isHostConductorId(base.id);
    const manifestError = base.manifestError ?? null;
    const routeDefs = routeDefsOf(base.id, base.manifest);

    // A funnel or cloudflared that died on its own (OOM kill, a stray kill)
    // leaves a record advertising a public URL that answers nothing, and a
    // funnel's keeps refusing every other app's tailscale share on its Funnel
    // port. Reap it on the listing that notices, before anything is built from it.
    if (rec?.tunnel && shareChildDead(rec.tunnel)) {
      teardownShare(base.id, rec); mutated = true;
    }
    // Everything read off the live state is read here, before the first await:
    // the record can be replaced or dropped during any of those below.
    const { status, error = manifestError, down } = statusOf(base.id, rec);
    const requestedAt = down ? lifecycles.get(base.id)?.requestedAt : startRequestedAt.get(base.id);
    const startingForMs = status === 'starting' ? Math.round(performance.now() - requestedAt) : null;
    if (rec && status === 'stopped') {
      if (!rec.tunnel) {
        autoRun.forget(base.id);
        delete store.apps[base.id]; mutated = true;
      } else if (rec.pid !== null) {
        rec.pid = null; mutated = true; // kept for its share, which the next start resumes
      }
    }
    // A dead app's group id can be reused once the group is gone, and a record
    // kept for its share can outlive that: a later start or stop must not signal it.
    if (rec && !state.pidAlive(rec.pid) && !runner.groupAlive(rec.pgid)) rec.pgid = null;
    const { port, startedSha } = rec && !down ? rec : {};
    const urls = port ? urlsFor(base.id, port) : undefined;
    const t = rec?.tunnel ?? null;
    const automation = autoRun.view(base.id);
    if (pageHost !== undefined) links.set(base.id, linkFor(base.id, pageHost));
    let tunnelInfo = null;
    if (t) {
      // username/password come from the live proxy (proxies map), never
      // from rec.tunnel — that's how the password persists across a page
      // reload (in-memory, for the share's lifetime) without ever touching
      // state.json. rec.tunnel itself holds only non-secret fields. `links`
      // likewise recover from the live proxy's token (see linksFor), so they
      // survive a full UI refresh, which wipes the client's in-memory share
      // response. Plain links for a gone proxy.
      const proxy = proxies.get(base.id);
      const auth = t.auth !== false;
      tunnelInfo = {
        url: t.url, kind: t.kind, paused: !appServing(rec), urls: t.urls ?? null,
        proxyPort: t.proxyPort ?? null,
        funnelPort: t.funnelPort ?? null,
        fixedPortFallback: t.fixedPortFallback === true,
        fixedPortHolder: t.fixedPortHolder ?? null,
        relay: t.relay ?? null,
        containerInternal: t.containerInternal === true,
        auth, tls: t.tls === true,
        // `password` is the real value (the UI's Copy needs it); this flag
        // only tells the UI to mask it on screen.
        username: proxy ? proxy.username : null,
        password: proxy ? proxy.password : null,
        passwordIsDefault: auth && defaultPasswordShares.has(base.id),
      };
      tunnelInfo.links = await linksFor(base.id, { bases: shareBases(t), token: proxy && auth ? proxy.token : null, routes: routeDefs });
    }

    const currentSha = sourceMissing ? null : await headSha(base.path);
    const branch = base.isWorktree ? (sourceMissing ? (rec?.branch ?? null) : await currentBranch(base.path)) : null;
    const commitAt = sourceMissing ? null : await lastCommitAt(base.path);

    // Route URLs are derived live from the running port and the loopback mirror.
    const routes = routeDefs.map((r) => ({
      name: r.name, path: r.path,
      urls: port ? urlsFor(base.id, port, r.path) : [],
    }));

    return {
      id: base.id,
      project: base.project,
      name: base.manifest?.name ?? base.id,
      path: base.path,
      isWorktree: base.isWorktree,
      branch,
      status,
      startingForMs,
      port, urls, startedSha,
      currentSha,
      lastCommitAt: commitAt,
      outOfDate: !!(startedSha && currentSha && startedSha !== currentSha),
      sourceMissing,
      routes,
      settings: appSettings.describe(settings[base.id]),
      manifestPort: base.manifest?.port ?? null,
      ...automation,
      tunnel: tunnelInfo,
      error,
      manifestError,
      alwaysOn: isHostConductorId(base.id) && !!rec,
      source: base.source,
    };
  };

  // An app that has only just come up is mirrored a moment later. Awaited before
  // its record is read: the app can be restarted or stopped meanwhile.
  const mirrored = async (id) => { if (pageHost && isLoopbackHost(pageHost)) await loopbackMirror.ready(id); };
  for (const app of discovered) {
    await mirrored(app.id);
    entries.push(await build(app, recordOf(app.id)));
  }
  for (const id of Object.keys(store.apps)) {
    if (byId.has(id)) continue; // already built above
    await mirrored(id);
    const rec = recordOf(id);
    if (!rec) continue; // stopped since
    entries.push(await build({ ...rec, manifest: null, manifestError: null }, rec));
  }
  // After the build loop (which reaps its own records' dead funnels) and before
  // the persist, so a reap here is saved too.
  const occupancy = funnelOccupancy();
  if (occupancy.toreDown) mutated = true;
  if (mutated) await persist();

  entries.sort((a, b) => a.id.localeCompare(b.id));
  const [cloudflared, tailscaleUp] = await Promise.all([tunnel.available(), tailscale.available()]);
  if (pageHost !== undefined) {
    await Promise.all(entries.map(async (app) => {
      app.here = await hereFor(app, { pageHost, link: links.get(app.id), cloudflared, tailscaleUp, openVia: appSettings.openViaOf(settings[app.project]) });
    }));
  }
  return {
    cloudflaredAvailable: cloudflared, tailscaleAvailable: tailscaleUp, funnelPorts: occupancy.ports, hubSettings: hubSettings.get(), environment: environment(), pins: await pins.list(),
    ...(pageHost !== undefined && { bridgeCheckUrl: bridgeCheck.url() }),
    apps: entries,
  };
}

// hasOwn: an app id is a directory name, so `__proto__`/`constructor` must not
// read Object.prototype members as a running record.
const recordOf = (id) => (Object.hasOwn(store.apps, id) ? store.apps[id] : undefined);

const CONNECT_WAIT_MS = 500;

// directAccess for `app` ({ id, up, port, alwaysOn }) as things are now.
function directFor({ id, up, port, alwaysOn }, pageHost) {
  const ownIps = localIPv4s();
  const env = environment();
  const rec = store.apps[id];
  return directAccess({
    pageHost, alwaysOn, up, ownIps, env,
    ownShare: rec?.tunnel?.kind === 'lan' && rec.tunnel.proxyPort === port,
    mirrored: up ? loopbackMirror.hostPort(id) !== null : hostRelay.status().state === 'up',
    bridged: up ? bridgeForward.urlHost(id) !== null : hubSettings.get().bridgeFallback && bridgeIPv4() !== null,
    canCheck: bridgeCheck.url() !== null,
    bridgeOnly: bridgeOnlyLan(ownIps, env),
    connects: (ip) => answersAt(ip, port, CONNECT_WAIT_MS),
  });
}

// The Funnel ports `id` could take now: the free ones and its own.
const funnelPortsFor = (id) => funnelOccupancy().ports.filter((p) => p.holder === null || p.holder === id).map((p) => p.port);

function waysFor(id, { pageHost, cloudflared, tailscaleUp }) {
  const env = environment();
  const relayed = hostRelay.addresses();
  const own = localIPv4s({ lanFallback: true });
  return shareWays({
    pageHost, env, cloudflared, tailscale: tailscaleUp, freePorts: funnelPortsFor(id),
    lanIps: relayed.length ? relayed : own,
    lanInternal: !relayed.length && bridgeOnlyLan(own, env),
  });
}

// A share of `rec` is being made, or follows its start.
const linkComing = (id, rec) => (!!rec && sharing.get(id)?.rec === rec) || autoRun.view(id).autoShareStatus === 'pending';

function linkFor(id, pageHost) {
  const rec = store.apps[id];
  const t = rec?.tunnel ?? null;
  return linkAccess({
    tunnel: t, pageHost, serving: !!rec && appServing(rec),
    making: linkComing(id, rec),
    checked: t && linkCheck.stateOf(t.url),
  });
}

// What the listed `app` is to the device whose page was opened at `pageHost`
// (see access.js).
async function hereFor(app, { pageHost, link, cloudflared, tailscaleUp, openVia }) {
  const direct = await directFor({ id: app.id, up: isUp(app.status), port: app.port, alwaysOn: app.alwaysOn }, pageHost);
  return {
    direct, link,
    linkUnsure: link === 'yes' && linkCheck.stateOf(app.tunnel?.url) === 'failed',
    linkError: link === 'no' ? app.autoShareError : null,
    openVia, ways: waysFor(app.id, { pageHost, cloudflared, tailscaleUp }),
  };
}

const isUp = (status) => status === 'ready' || status === 'running' || status === 'unconfirmed';

async function findDiscovered(id) {
  const app = (await discoverApps()).find((a) => a.id === id);
  if (!app) throw httpError(404, 'APP_UNKNOWN', `unknown app '${id}'`);
  if (!app.manifest) throw httpError(400, 'MANIFEST_INVALID', app.manifestError || 'no valid .hub.json');
  return app;
}

// The start or restart in progress per app: id → { verb, stopped, hadShare, requestedAt }.
// `stopped`: a stop() landed meanwhile, so it must not commit. `hadShare`: the
// app was shared when it began, so no auto-share follows, whatever happens to
// that share meanwhile. `reach`: the share to follow instead, for the device that
// asked for the start (see reach()). `requestedAt`: performance.now() when it was asked for. While one is held the record in the store, if any, is
// the old process's.
const lifecycles = new Map();
// id → the `requestedAt` of the start its process came from. Outlives the
// lifecycle, since the app reads `starting` until readiness settles; only read
// while it does.
const startRequestedAt = new Map();

// Run `launch` as the one start or restart of `id`: claimed synchronously, so a
// second call is refused rather than spawning a second process.
async function withLifecycle(id, verb, reach = null) {
  const busy = lifecycles.get(id);
  if (busy) throw httpError(409, 'LIFECYCLE_BUSY', `'${id}' is already ${busy.verb} — wait for it to finish`);
  const rec = store.apps[id];
  if (rec?.tunnel && shareChildDead(rec.tunnel)) teardownShare(id, rec);
  const op = { verb, stopped: false, hadShare: !!rec?.tunnel, reach, requestedAt: performance.now() };
  lifecycles.set(id, op);
  const run = launch(id, op).finally(() => { lifecycles.delete(id); });
  autoRun.track(id, run); // a settle wait covers the gap before the new process
  try {
    return await run;
  } catch (e) {
    const left = store.apps[id];
    if (left?.tunnel && !state.pidAlive(left.pid)) {
      // No promise about Start while the share may be what keeps the app from starting.
      const mayBlock = e.code === 'PORT_IN_USE' && ownShareOnPort(left, e.details.port);
      e.message += `. Its share is paused: ${mayBlock ? '' : 'starting the app resumes the same link, '}Stop sharing or Stop ends it`;
    }
    throw e;
  }
}

export const start = (id) => startFor(id, null);

async function startFor(id, reach) {
  if (isHostConductorId(id)) {
    throw httpError(409, 'APP_ALWAYS_ON', `'${id}' is the host code-conductor and cannot be started`);
  }
  const existing = store.apps[id];
  if (existing && state.pidAlive(existing.pid)) {
    throw httpError(409, 'ALREADY_RUNNING', `'${id}' is already running`);
  }
  return withLifecycle(id, 'starting', reach);
}

// Ends the running process, waits for its group to be gone (so a fixed port it
// held is free again), then starts. An app that isn't running is started.
export async function restart(id) {
  if (isHostConductorId(id)) {
    throw httpError(409, 'APP_ALWAYS_ON', `'${id}' is managed by the host code-conductor and cannot be restarted`);
  }
  return withLifecycle(id, 'restarting');
}

// What a start of `id` runs on: { app, settings, fixedPort }, or a refusal.
async function resolveLaunch(id) {
  const app = await findDiscovered(id);
  // A read error other than a missing file propagates and refuses the start:
  // without the store the app's fixed port is unknown, and starting anyway could
  // silently move it. A missing, corrupt or non-object file reads as empty
  // (readAll()).
  const settings = await appSettings.get(id);
  if (!app.isWorktree && settings.port != null && !isValidFixedPort(settings.port)) {
    throw httpError(400, 'SETTINGS_INVALID',
      `'${id}' has an invalid stored port ${JSON.stringify(settings.port)} in app-settings.json — it must be an integer between ${MIN_FIXED_PORT} and ${MAX_FIXED_PORT}`,
      { field: 'port', value: settings.port });
  }
  // The app's Settings port beats its manifest's; a worktree never has one (its
  // manifest port is stripped in discovery, and a hand-written settings port is ignored).
  return { app, settings, fixedPort: app.isWorktree ? null : (settings.port ?? app.manifest.port ?? null) };
}

// End the process of `rec` and wait for its group, keeping the record and its
// share. `pid: null` marks it ended by code-hub, and is set in the same tick as
// the kill, so no request is forwarded to a port the app is giving up. A share
// still coming up is abandoned.
async function endProcess(id, rec) {
  const inFlight = sharing.get(id);
  if (inFlight?.rec === rec) inFlight.replaced = true;
  rec.pid = null;
  autoRun.forget(id);
  runner.stop({ id, pgid: rec.pgid });
  await persist();
  if (!(await runner.waitGone(rec.pgid, runner.STOP_WAIT_MS))) {
    throw httpError(409, 'STOP_TIMEOUT', `'${id}' is now stopped, but its old process group ${rec.pgid} is still alive after ${runner.STOP_WAIT_MS}ms, so it was not started again`);
  }
}

async function launch(id, op) {
  const refuseIfStopped = () => {
    if (op.stopped) throw httpError(409, 'STOPPED_MEANWHILE', `'${id}' was stopped while ${op.verb}`);
  };
  // Before anything is stopped: a refusal here leaves a running app running.
  const { app, settings, fixedPort } = await resolveLaunch(id);
  refuseIfStopped();
  const old = store.apps[id];
  if (old?.tunnel) op.hadShare = true; // a share that was coming up has landed since
  if (old && (old.tunnel || op.verb === 'restarting')) {
    await endProcess(id, old);
    refuseIfStopped();
  }
  const portBusy = ({ holder, note } = {}) => httpError(409, 'PORT_IN_USE',
    `port ${fixedPort} is already in use — '${id}' declares a fixed port and will not fall back to a free one${holder ? ` (held by '${holder}')` : ''}`
      + (note ? `. ${note}` : ''),
    { port: fixedPort, ...(holder ? { holder } : {}) });
  if (fixedPort !== null) {
    const holder = Object.values(store.apps).find((r) => r.port === fixedPort && state.pidAlive(r.pid));
    if (holder) throw portBusy({ holder: holder.id });
    if (!(await isPortFree(fixedPort, ownShareOnPort(old, fixedPort) ? '127.0.0.1' : undefined))) throw portBusy();
  }
  // Not before the last refusal ahead of the spawn: a refused start remembers nothing.
  if (op.reach) {
    await op.reach.remember();
    refuseIfStopped();
  }
  let port = fixedPort ?? await allocatePort();
  refuseIfStopped();
  if (old) old.pid = null; // from here `id`'s runtime is the new process's
  const proc = await runner.start(app, port, { fixed: fixedPort !== null });
  port = proc.port; // runner.start() may have retried onto a different port (dynamic only)
  if (fixedPort !== null) {
    // Closes the TOCTOU window between the probe above and the child's own
    // bind — and catches a child that failed to bind for a reason isPortFree
    // can't see. This is what makes "a fixed port never silently moves" true
    // rather than merely likely: refuse loudly instead of leaving a dead record.
    // A child that fails later than this stays listed as crashed (see crashText).
    if (hitBusyPort(runner.runtime(id))) {
      runner.stop({ id, pgid: proc.pgid });
      throw portBusy({ note: ownShareOnPort(old, fixedPort) && ownShareNote(fixedPort) });
    }
  }
  // The run re-reads its config once ready, and reports a failed read on the card.
  const readAutoShare = autoShareConfigFor(id, app.isWorktree);
  const wantsAutoShare = !app.isWorktree && !!settings.autoShare && !op.hadShare;
  const rec = {
    id, project: app.project, path: app.path,
    isWorktree: app.isWorktree, branch: app.isWorktree ? await currentBranch(app.path) : null,
    pid: proc.pid, pgid: proc.pgid, port, fixedPort,
    startedSha: await headSha(app.path),
    startedAt: proc.startedAt,
    tunnel: null,
  };
  // The last await is behind: a stop() that landed since the spawn could not
  // reach this process, so it ends here.
  if (op.stopped) runner.stop({ id, pgid: proc.pgid });
  refuseIfStopped();
  // Every start is tracked, auto-shared or not: a client's settle wait follows
  // readiness. Tracked in the same synchronous step that makes the record
  // visible, so no listing can show it `starting` with nothing to wait on.
  store.apps[id] = rec;
  startRequestedAt.set(id, op.requestedAt);
  settledOf.set(rec, proc.settled);
  handOverShare(id, old, rec);
  trackTransition(id, rec, {
    settled: proc.settled, wantsAutoShare: wantsAutoShare || !!op.reach,
    ...(op.reach ? reachShare(id, rec, op.reach, async () => (wantsAutoShare ? readAutoShare() : null)) : { readConfig: readAutoShare }),
  });
  proc.settled.then(() => syncExposures())
    .catch((e) => console.error(`[code-hub] ${id}: syncing exposures after the start settled failed:`, e));
  await persist();
  const kept = rec.tunnel && { kind: rec.tunnel.kind, url: rec.tunnel.url, paused: !appServing(rec) };
  return { ...rec, tunnel: kept, urls: urlsFor(id, port) };
}

// The stored auto-share config of `id` as autoRun reads it: applies to a main
// checkout only, whatever the file says.
function autoShareConfigFor(id, isWorktree) {
  return async () => (!isWorktree && (await appSettings.get(id)).autoShare) || null;
}

// Begin and track `rec`'s transition: `settled` (the status readiness settled
// to), followed by its auto-share when one is wanted. Synchronous, so a caller
// can make it in the same step that makes `rec` visible. The auto-share is
// never awaited by the caller, so it can neither slow down nor fail it.
// `replaces`: the share it may take the place of, else an app that has one keeps it.
function trackTransition(id, rec, { settled, wantsAutoShare, readConfig, replaces = null, shared = () => {} }) {
  const gen = autoRun.begin(id, { autoShare: wantsAutoShare });
  autoRun.track(id, wantsAutoShare
    ? autoRun.run({
      id, gen, settled,
      isCurrent: () => store.apps[id] === rec && (!rec.tunnel || rec.tunnel === replaces),
      readConfig,
      share: async ({ pickPort, ...cfg }) => shared(await share(id, cfg, { pickPort })),
    })
    : settled, settled);
}

// The share made for a device that can't reach the app, as trackTransition takes
// it. Read once the app is up: a device that turns out to reach the app itself
// gets no share, only the auto-share the start has anyway. `replaces`: the
// app's link that this one is to take the place of.
function reachShare(id, rec, { mode, project, pageHost, replaces, remember }, otherwise) {
  return {
    replaces,
    readConfig: async () => {
      await remember();
      if (await directFor({ id, up: true, port: rec.port, alwaysOn: false }, pageHost) === 'yes') return otherwise();
      if (mode !== 'tailscale') return { mode };
      const own = appSettings.openViaOf((await appSettings.readAll())[project])?.funnelPort;
      return { mode, pickPort: () => funnelPortOrder(funnelPortsFor(id), own, rec.isWorktree)[0] };
    },
    shared: async ({ kind, funnelPort }) => {
      if (kind !== 'tailscale' || rec.isWorktree) return;
      await appSettings.keepFunnelPort(project, funnelPort).catch((e) => console.error(`[appManager] ${id}: couldn't store its Funnel port — ${e.message}`));
    },
  };
}

// The question is the user's to answer: nothing was started, shared or changed.
export const ASK = 'ASK';
const ask = (reason) => httpError(409, ASK, reason);

// The project whose answer app `id` uses, and whether the app is a worktree.
async function projectOf(id) {
  const app = (await discoverApps()).find((a) => a.id === id) ?? (Object.hasOwn(store.apps, id) ? store.apps[id] : null);
  if (!app) throw httpError(404, 'APP_UNKNOWN', `unknown app '${id}'`);
  return app.project;
}

function checkMode(mode) {
  if (!SHARE_MODES.includes(mode)) throw httpError(400, 'ARGS_INVALID', `'mode' must be one of ${SHARE_MODES.join(', ')}`);
}

// Make app `id` openable for the device whose page was opened at `pageHost`:
// start it if it is down, and share it unless that device reaches it anyway. By
// `mode`, which the project then remembers, else by the way it remembers.
// `ends`: the URL of the app's link that the user was told `mode` would end; it
// ends no other. Answers once that is under way, so a device that is gone by
// then changes nothing; the listing tells how it goes.
export async function reach(id, { mode, ends = null } = {}, { pageHost }) {
  if (mode !== undefined) checkMode(mode);
  if (ends !== null && typeof ends !== 'string') throw httpError(400, 'ARGS_INVALID', "'ends' must be a link's URL or null");
  const project = await projectOf(id);
  const remembered = appSettings.openViaOf((await appSettings.readAll())[project]);
  const [cloudflared, tailscaleUp] = await Promise.all([tunnel.available(), tailscale.available()]);
  const way = mode ?? remembered?.mode ?? null;
  const problem = way && waysFor(id, { pageHost, cloudflared, tailscaleUp }).find((w) => w.mode === way).problem;

  // The last await is behind: from here to the claim of the start or the share
  // everything is one step, so what is decided on is what is acted on.
  const rec = recordOf(id);
  if (rec?.tunnel && shareChildDead(rec.tunnel)) teardownShare(id, rec);
  const alwaysOn = isHostConductorId(id);
  const up = !!rec && (alwaysOn || state.pidAlive(rec.pid));
  const link = linkFor(id, pageHost);
  const busy = lifecycles.get(id);
  if (mode === undefined) {
    if (link === 'yes' || (up && link === 'wait')) return { id };
    if (link === 'paused') { if (!up) await start(id); return { id }; }
    if (rec?.tunnel) throw ask(`'${id}' already has a link, which this device can't use: ${rec.tunnel.url}`);
    if (!way) throw ask('No way to share it has been chosen yet.');
    if (busy) throw httpError(409, 'LIFECYCLE_BUSY', `'${id}' is already ${busy.verb} — wait for it to finish`);
  } else if (busy || linkComing(id, rec)) {
    throw ask(`${busy ? `It is already ${busy.verb}` : 'A link for it is already being made'}, so your choice was not used. Wait a moment, then choose again if you still need to.`);
  } else if (rec?.tunnel && rec.tunnel.url !== ends) {
    throw ask(`It already has a link: ${rec.tunnel.url}`);
  }
  if (problem) throw ask(problem);

  // Stored only once the start or the share is claimed, and before the share
  // reads what is stored.
  let saved = null;
  const remember = () => (saved ??= mode === undefined ? Promise.resolve() : appSettings.setOpenVia(project, mode));
  const plan = { mode: way, project, pageHost, replaces: rec?.tunnel ?? null, remember };
  if (!up) {
    await startFor(id, plan);
    return { id };
  }
  if (!alwaysOn) {
    const starting = runner.runtime(id)?.status === 'starting';
    trackTransition(id, rec, {
      settled: starting ? settledOf.get(rec) : Promise.resolve('ready'), wantsAutoShare: true,
      ...reachShare(id, rec, plan, async () => null),
    });
  }
  await remember();
  return { id };
}

// How devices that can't reach the project's apps open them: `mode`, or null to
// ask the next time.
export async function setOpenVia(id, { mode } = {}) {
  if (mode !== null) checkMode(mode);
  return { id, openVia: await appSettings.setOpenVia(await projectOf(id), mode) };
}

// Check the app's cloudflared link, as part of its transition: a settle wait
// follows it. Its start is long over.
function checkLink(id, rec) {
  autoRun.track(id, linkCheck.begin(rec.tunnel.url, id), Promise.resolve());
}

// record → the promise of the status its start settled to.
const settledOf = new WeakMap();

// Boot auto-share of the always-on host conductor, a rule of its own: a normal
// app is auto-shared only after a start code-hub made, so an adopted one never
// is; code-hub never starts the always-on app, and the one lifecycle event it
// owns for it is its own boot, when init() builds the record afresh with no
// share. So it is auto-shared then, when ticked. It is always running and a
// share needs only its port, so nothing waits on readiness. Returns whether an
// auto-share began. Called once code-hub is listening, after init().
export async function autoShareAlwaysOn() {
  const id = HOST_CONDUCTOR_ID;
  const rec = store.apps[id];
  if (!isHostConductorId(id) || !rec || rec.tunnel) return false;
  const readConfig = autoShareConfigFor(id, false);
  const wants = await readConfig().then(Boolean, () => true);
  if (!wants || store.apps[id] !== rec || rec.tunnel) return false;
  trackTransition(id, rec, { settled: Promise.resolve('ready'), wantsAutoShare: true, readConfig });
  return true;
}

export async function stop(id) {
  if (isHostConductorId(id)) {
    throw httpError(409, 'APP_ALWAYS_ON', `'${id}' is managed by the host code-conductor and cannot be stopped`);
  }
  const rec = store.apps[id];
  const op = lifecycles.get(id);
  if (!rec && !op) throw httpError(404, 'NOT_RUNNING', `'${id}' is not running`);
  if (op) op.stopped = true; // it kills what it has spawned
  if (rec) {
    teardownShare(id, rec);
    runner.stop({ id, pgid: rec.pgid });
  }
  autoRun.forget(id);
  delete store.apps[id];
  await persist();
  return { id, status: 'stopped' };
}

// Share a running app behind a local auth proxy. Three modes:
// - 'tunnel' (default): cloudflared points at the auth proxy (not the app),
//   so the public *.trycloudflare.com URL goes through it. Always gated.
// - 'lan': the auth proxy itself binds 0.0.0.0 instead of loopback, so other
//   devices on the local network can reach it directly — no cloudflared.
//   `auth: false` (LAN only) drops the gate entirely: no token/cookie/Basic,
//   the proxy forwards every request/upgrade unconditionally and the share
//   URL is the plain proxy URL. `tls` (LAN only, default on — see
//   validateShareOptions) wraps the proxy in HTTPS with a per-share self-signed cert
//   so the LAN hop is encrypted; set it false for plain HTTP.
// - 'tailscale': a Tailscale Funnel points at the auth proxy, publishing the
//   node's MagicDNS name (https://<machine>.<tailnet>.ts.net) — public, and
//   unlike cloudflared's random hostname it is stable across restarts. Always
//   gated. Each runs on one public Funnel port (`funnelPort`, one of
//   FUNNEL_PORTS, default 443; any port but 443 appears in the URL), and a port
//   holds ONE tailscale share at a time (409 naming the holder and the port).
// For a gated share, a fresh token is generated per share; the username and
// password are the app's stored default share login where set (see
// appSettings.js — each field falls back independently to 'hub' / a random
// password), all kept in memory only for the share (see the `proxies` map).
// A share's links and their QRs carry the token
// (opening one exchanges the token for an httpOnly cookie server-side
// — no credentials ever appear in the URL); username/password remain
// available as a Basic-Auth fallback for curl/API clients, and persist
// (in-memory) for the lifetime of the share — see `list()`. A Basic-Auth login
// gets a cookie that outlives the share (see shareCookies.js).
//
// ONE share operation per app at a time, whoever the callers are (the UI,
// another tab, an auto-share after a start — there is no MCP share tool), since two in flight would each
// start a proxy and a child and the loser would be held by nothing
// unshare/stop/the sweep can reach:
// - a second share of the same running record while one is in flight is
//   refused with 409, not queued;
// - a share of an app that is between two processes (a restart's gap) is refused;
// - a share for a NEW record (the app was restarted) waits for an in-flight
//   share of the stopped or replaced record to finish — that one can no longer
//   commit — so the new record's share, an auto-share included, isn't refused
//   on behalf of a share that is about to be abandoned.
// A share that is stopped, replaced, or unshared (see unshare) while in flight
// tears down what it started and 409s instead of committing.
//
// Any successful share, manual or automatic, clears the app's auto-share
// outcome (a stale "auto-share failed" once the app is shared after all).
//
// `pickPort`: chooses a tailscale share's Funnel port in the step that claims it,
// in place of `funnelPort`; undefined when none is free.
export async function share(id, opts, { pickPort } = {}) {
  const result = await shareNow(id, opts, pickPort);
  autoRun.clearShareOutcome(id);
  return result;
}

// id → the share in flight: { rec, lan, cancelled, replaced, done } (see
// share()); `lan` keeps the app's bridge forwarder closed while it runs (see
// lanShared); `replaced`: the process it was for has been ended by a restart.
const sharing = new Map();

function abandoned(id, op) {
  const e = new Error(op.cancelled
    ? `the share of '${id}' was cancelled by Stop sharing while it was starting`
    : `'${id}' was stopped or replaced while its share was starting — share it again`);
  e.statusCode = 409;
  // A deliberate Stop sharing is not a failure: autoRun records nothing for it.
  if (op.cancelled) e.unshared = true;
  return e;
}

async function shareNow(id, { mode = 'tunnel', auth, tls, funnelPort } = {}, pickPort) {
  ({ mode, auth, tls, funnelPort } = validateShareOptions({ mode, auth, tls, funnelPort }));
  for (;;) {
    const rec = store.apps[id];
    const alwaysOn = isHostConductorId(id);
    if (!rec || (!alwaysOn && !state.pidAlive(rec.pid))) {
      const op = lifecycles.get(id);
      const e = new Error(op ? `'${id}' is ${op.verb} — share it once it is running` : `'${id}' is not running`); e.statusCode = 409; throw e;
    }
    const inFlight = sharing.get(id);
    if (inFlight?.rec === rec) {
      const e = new Error(`'${id}' already has a share starting — wait for it to finish before sharing again`); e.statusCode = 409; throw e;
    }
    if (inFlight) {
      await inFlight.done.catch(() => {}); // a stopped/replaced record's share, being abandoned
      continue;
    }
    const op = { rec, lan: mode === 'lan', cancelled: false, replaced: false, done: null };
    sharing.set(id, op); // before shareRecord's first await
    // A LAN share closes the app's bridge forwarder before it binds anything:
    // a fixed-port share binds that very address. server.close() releases the
    // listening socket synchronously, so it is free by the share's first bind.
    if (op.lan) syncExposures();
    op.done = shareRecord(id, op, { mode, auth, tls, funnelPort, pickPort });
    try {
      return await op.done;
    } finally {
      if (sharing.get(id) === op) sharing.delete(id);
      // A share that didn't commit hands the address back to the forwarder —
      // in any mode, since a tunnel or tailscale re-share may have already torn
      // the previous LAN share down before failing.
      syncExposures();
    }
  }
}

// The body of a share of `op.rec`. Each commit (proxies.set, rec.tunnel)
// follows a `committable()` check with no await in between, and that check
// comes after the last await that can have created a listener or a child — so
// a share abandoned meanwhile closes what it started instead of committing.
// The same check guards the teardown of a previous share: an abandoned re-share
// must leave alone the share a restart is keeping.
async function shareRecord(id, op, { mode, auth, tls, funnelPort, pickPort }) {
  const { rec } = op;
  const committable = () => store.apps[id] === rec && !op.cancelled && !op.replaced;
  const replacePrevious = () => {
    if (!committable()) throw abandoned(id, op);
    teardownShare(id, rec);
  };
  // Read BEFORE the mode branches: the tailscale branch's slot claim must have
  // no await between its check and the claim.
  const creds = await appSettings.get(id);
  const proxyOpts = { ...credOpts(creds), appId: id, loginKey: await loginKey() };
  // The manifest as discovery reads it now, else (the host conductor at an
  // injected dir, a removed source) none, as list() sees it.
  const routes = routeDefsOf(id, (await discoverApps()).find((a) => a.id === id)?.manifest);
  // Called right after each branch's proxies.set.
  const markDefault = () => { if (creds.password) defaultPasswordShares.add(id); };

  if (mode === 'lan') {
    replacePrevious();
    const useTls = tls; // validateShareOptions defaults it to on; the UI/API `tls` flag overrides
    const scheme = useTls ? 'https' : 'http';
    const lanIps = localIPv4s({ lanFallback: true }); // one list for the cert SAN and the bind hosts
    // In a container or WSL 2 (NAT), the share is also exposed on the host's LAN address
    // through the host relay (see hostRelay.js), whenever a relay session is
    // up — now or later. A relay problem is reported on the share and never
    // fails it: the share goes on as an ordinary LAN share.
    const env = environment();
    const relayed = env !== 'host';
    const bridgeOnly = bridgeOnlyLan(lanIps, env);
    let handle = null;
    let onRelayChange = () => {}; // set once the share commits
    let proxy = null;
    let fixedPortFallback = false;
    let fixedPortHolder = null;
    let tunnelRec; // the share's `tunnel`, which a restart moves to the new record
    try {
      // Self-signed cert covering the LAN IPs, the relay's advertised host IPs
      // and loopback, generated per share and held in memory only (via the
      // proxy) — nothing on disk; regenerated when the relay advertises an
      // address it lacks. Browsers show a one-time "not private" warning
      // (self-signed); documented as a limitation.
      let tlsOpt = null;
      const sanIps = new Set([...lanIps, ...hostRelay.addresses(), '127.0.0.1']);
      const makeCert = () => generateSelfSigned({ ipAddresses: [...sanIps], dnsNames: ['localhost'] });
      if (useTls) tlsOpt = makeCert();
      // Same-port LAN share: measured on Linux, a proxy CAN bind
      // <lanIp>:<fixedPort> while the app holds 127.0.0.1:<fixedPort>, but NOT
      // while the app holds the wildcard (SO_REUSEADDR doesn't permit
      // overlapping listen binds). code-hub injects only PORT and can't know
      // which host the child chose, so attempt the bind and let EADDRINUSE
      // answer — never guess.
      if (rec.fixedPort && lanIps.length) {
        try {
          proxy = await startAuthProxy(shareTarget(id), { ...proxyOpts, host: lanIps, port: rec.fixedPort, auth, tls: tlsOpt });
        } catch (e) {
          if (e.code !== 'EADDRINUSE') throw e;
          fixedPortFallback = true;
          // EADDRINUSE alone does not say WHO holds the port, and the two possible
          // causes mean opposite things to the user: either the app itself bound
          // every interface (it really is answering on the LAN, ungated), or an
          // unrelated process holds a LAN address at that port (the app is not
          // LAN-reachable at all). Never assert the first without establishing it —
          // telling someone their app is already exposed when it isn't invites
          // them to conclude the gate is pointless.
          //
          // A wildcard hold is STRONGLY indicative of the app's own bind, not
          // proof of it: start() proved this port free on every address before
          // spawning, so the app was its first holder and anything arriving later
          // could only take addresses the app left free. That premise is
          // spawn-time, though, and this is a share-time conclusion — share()'s
          // liveness gate only establishes that the start command's wrapper
          // process is alive (rec.pid is the `bash -lc` wrapper, see
          // runner.spawnChild), not that the app's own listener is still up. A
          // reloader restarting the server frees the port machine-wide for a
          // moment, during which something else could take the wildcard. So 'app' means "almost
          // certainly the app", and every message built from it is phrased to
          // match (see frontend/src/lib/shareState.ts).
          //
          // 'inconclusive' maps to 'unknown', which callers must treat as
          // possible exposure rather than as an all-clear: on a host with no
          // loopback aliases the probe can never run at all.
          const hold = await probeWildcardHold(rec.fixedPort);
          fixedPortHolder = hold === 'held' ? 'app' : hold === 'free' ? 'other' : 'unknown';
          const why = fixedPortHolder === 'app'
            ? 'held on every interface, almost certainly by the app itself — if so it is already reachable there ungated'
            : fixedPortHolder === 'other'
              ? 'another process holds a LAN address at that port — not the app, which is not LAN-reachable there'
              : 'code-hub could not identify what holds it; if the app binds all interfaces it is already reachable there ungated';
          console.error(`[appManager] ${id}: fixed port ${rec.fixedPort} is not bindable on the LAN interfaces — ${why}; gated share falling back to a free port`);
        }
      }
      if (!proxy) proxy = await startAuthProxy(shareTarget(id), { ...proxyOpts, host: '0.0.0.0', auth, tls: tlsOpt });
      if (relayed) {
        const target = { host: proxy.hosts[0] === '0.0.0.0' ? '127.0.0.1' : proxy.hosts[0], port: proxy.port };
        handle = hostRelay.expose(proxy.port, hostRelay.SCOPES.lan, target, () => onRelayChange());
        await handle.ready;
      }
      if (!committable()) throw abandoned(id, op);
      // Drop the loopback entry — it's not reachable from another device, and in
      // the fixed-port case that's load-bearing rather than cosmetic: the proxy
      // isn't bound on loopback at all there, so `<scheme>://localhost:<fixedPort>`
      // would reach the app DIRECTLY, ungated.
      const loopbackPrefix = `${scheme}://localhost:`;
      const containerUrls = enumerateUrls(proxy.port, { lanFallback: true, scheme }).filter((u) => !u.startsWith(loopbackPrefix));
      // Where the share is reachable right now: the host's addresses while the
      // relay has its port bound, else the container's own.
      const reach = () => {
        const relay = handle?.info() ?? null;
        const urls = relay?.state === 'up' ? hostRelay.addresses().map((ip) => `${scheme}://${ip}:${relay.port}`) : containerUrls;
        const url = urls[0] ?? `${scheme}://localhost:${proxy.port}`; // no LAN interface found
        return { url, urls, relay, containerInternal: relay?.state !== 'up' && bridgeOnly };
      };
      tunnelRec = { kind: 'lan', ...reach(), pid: null, proxyPort: proxy.port, auth, tls: useTls, fixedPortFallback, fixedPortHolder };
      // The commit: plain assignments only, so nothing can throw past this point
      // and leave a committed share behind the catch below.
      proxies.set(id, proxy);
      proxyOwner.set(proxy, rec);
      if (handle) relayHandles.set(id, handle);
      markDefault();
      rec.tunnel = tunnelRec;
      // A relay change (session up or lost, port bound, addresses changed)
      // re-points the share's URLs — only while the app still holds this
      // share, whichever record a restart has moved it to. The links and QRs follow them through linksFor's key; a new
      // advertised address joins the certificate's SAN.
      onRelayChange = () => {
        if (store.apps[id]?.tunnel !== tunnelRec) return;
        const missing = hostRelay.addresses().filter((ip) => !sanIps.has(ip));
        if (useTls && missing.length) {
          for (const ip of missing) sanIps.add(ip);
          proxy.setTls(makeCert());
        }
        Object.assign(tunnelRec, reach());
        persist().catch((e) => console.error(`[appManager] ${id}: persisting a relay change failed — ${e.message}`));
      };
    } catch (e) {
      // Any throw before the commit — the abandon path included — closes what
      // this share started: its proxy and its host-relay exposure.
      proxy?.close();
      handle?.close();
      throw e;
    }
    await persist();
    const { url, urls, relay, containerInternal } = tunnelRec;
    const common = { kind: 'lan', url, urls, tls: useTls, proxyPort: proxy.port, fixedPortFallback, fixedPortHolder, relay, containerInternal };
    const links = await linksFor(id, { bases: shareBases(common), token: auth ? proxy.token : null, routes });
    if (!auth) return { ...common, auth: false, links };
    return { ...common, auth: true, links, username: proxy.username, password: proxy.password, passwordIsDefault: defaultPasswordShares.has(id) };
  }

  if (mode === 'tailscale') {
    if (pickPort) {
      funnelPort = pickPort();
      if (!funnelPort) throw httpError(409, 'FUNNEL_PORTS_BUSY', 'all Tailscale addresses are in use by other apps');
    }
    const blocker = funnelBlockedBy(id, funnelPort);
    if (blocker) {
      // No claim is made on this path, so this await races nothing — and
      // "tailscale isn't available" is the more actionable message when both
      // are true, so it is reported in preference to the 409.
      if (!(await tailscale.available())) throw tailscaleUnavailable();
      // Always another app's: shares of one app run one at a time (share()).
      const e = new Error(`'${blocker}' already has a tailscale share on Funnel port ${funnelPort} — stop sharing that app, or share on another port`);
      e.statusCode = 409; throw e;
    }
    // Claim the port's slot SYNCHRONOUSLY — no await between the check above
    // and this line, so two concurrent requests for it cannot both get here.
    const prior = funnelSlots.get(funnelPort) ?? null; // null, or this app's own held slot (a re-share)
    funnelSlots.set(funnelPort, { id, pid: null, pending: true });
    let committed = false;
    try {
      if (!(await tailscale.available())) throw tailscaleUnavailable();
      // Replace any existing share. Its funnel, on this port or another, frees
      // its slot by pid as it is killed (see killShareChild).
      replacePrevious();

      // A funnel still shutting down holds its Funnel port until it is gone,
      // and tailscaled refuses a new funnel there meanwhile. Wait every such
      // funnel out rather than racing it.
      const expiring = [...expiringFunnelPids];
      await Promise.all(expiring.map((pid) => tailscale.waitForExit(pid)));
      for (const pid of expiring) expiringFunnelPids.delete(pid);

      // No `tls` option: tailscaled terminates TLS on-machine and forwards plain
      // HTTP here, exactly as cloudflared does (see authproxy.js).
      const proxy = await startAuthProxy(shareTarget(id), proxyOpts);
      let url, pid;
      try {
        ({ url, pid } = await tailscale.startFunnel(proxy.port, funnelPort));
      } catch (e) {
        proxy.close(); // don't leak the proxy if the funnel failed to come up
        throw e;
      }
      // This flight has been in the air for as long as the readiness backstop
      // allows, and `rec` is the record object captured before any of it. While
      // the slot was `pending` it carried NO pid, so killShareChild's pid match
      // could not protect it — meanwhile stop(), list()'s prune and start() are
      // all free to drop or replace store.apps[id]. Writing on regardless would
      // attach a LIVE public funnel to an object the store no longer holds:
      // referenced by nothing, so unshare/stop cannot reach it, never persisted
      // so a restart loses it entirely, and — being alive — never reaped by
      // funnelBlockedBy, which would 409 every future share on its port.
      if (!committable()) {
        tailscale.stopFunnel(pid);
        expiringFunnelPids.add(pid);
        proxy.close();
        throw abandoned(id, op);
      }
      proxies.set(id, proxy);
      proxyOwner.set(proxy, rec);
      markDefault();
      rec.tunnel = { kind: 'tailscale', url, pid, proxyPort: proxy.port, auth: true, funnelPort };
      funnelSlots.set(funnelPort, { id, pid, pending: false });
      // Past this point the funnel is up and recorded, so the slot names
      // reality: a later failure (persist, QR render) must NOT hand it back.
      committed = true;
      await persist();

      const links = await linksFor(id, { bases: [url], token: proxy.token, routes });
      return { kind: 'tailscale', url, funnelPort, auth: true, links, username: proxy.username, password: proxy.password, passwordIsDefault: defaultPasswordShares.has(id) };
    } catch (e) {
      // Hand the slot back to whoever held it, if their funnel survived this
      // attempt: a refusal thrown BEFORE teardownShare (an unavailable daemon)
      // leaves the previous share fully intact, and freeing the slot there
      // would let another app start a competing funnel in front of it. If the
      // old funnel is gone — torn down above, or it was never there — free it.
      // Once `committed`, neither applies: THIS flight's funnel is live and
      // recorded, so the slot already names reality and must be left alone.
      // Only this port's slot is touched: a slot this app holds on another
      // port is released by its own funnel's teardown, or not at all.
      if (!committed) {
        if (prior && !prior.pending && state.pidAlive(prior.pid)) funnelSlots.set(funnelPort, prior);
        else funnelSlots.delete(funnelPort);
      }
      throw e;
    }
  }

  if (!(await tunnel.available())) {
    const e = new Error('cloudflared is not installed — install it to share via a public URL');
    e.statusCode = 501; throw e;
  }
  replacePrevious();

  const proxy = await startAuthProxy(shareTarget(id), proxyOpts);
  let url, pid;
  try {
    ({ url, pid } = await tunnel.startTunnel(proxy.port));
  } catch (e) {
    proxy.close(); // don't leak the proxy if the tunnel failed to come up
    throw e;
  }
  if (!committable()) {
    tunnel.stopTunnel(pid);
    proxy.close();
    throw abandoned(id, op);
  }
  proxies.set(id, proxy);
  proxyOwner.set(proxy, rec);
  markDefault();
  rec.tunnel = { kind: 'tunnel', url, pid, proxyPort: proxy.port, auth: true };
  checkLink(id, rec); // before any listing can show the link
  await persist();

  const links = await linksFor(id, { bases: [url], token: proxy.token, routes });
  return { kind: 'tunnel', url, auth: true, links, username: proxy.username, password: proxy.password, passwordIsDefault: defaultPasswordShares.has(id) };
}

// Edit the active share's Basic-Auth credentials in place — mutates the live
// proxy (see authproxy.js's setCredentials), so the share URL/token/proxy
// port never change. Custom creds are per-share-instance only and never touch
// the app's stored default login (app-settings.json): share() always tears
// down and recreates the proxy, so the next share starts again from the app's
// default login if one is set, else 'hub' + an auto-generated password. A
// password edit ends `passwordIsDefault` for this share.
export async function updateShareCredentials(id, { username, password } = {}) {
  const proxy = proxies.get(id);
  if (!proxy) { const e = new Error(`'${id}' has no active share`); e.statusCode = 409; throw e; }
  if (!proxy.auth) {
    const e = new Error(`share for '${id}' has authentication disabled — nothing to edit`); e.statusCode = 400; throw e;
  }
  const hasUsername = username !== undefined;
  const hasPassword = password !== undefined;
  if (!hasUsername && !hasPassword) {
    const e = new Error('provide username and/or password to update'); e.statusCode = 400; throw e;
  }
  if (hasUsername && (typeof username !== 'string' || !username.trim())) {
    const e = new Error('username must be a non-empty string'); e.statusCode = 400; throw e;
  }
  if (hasPassword && (typeof password !== 'string' || !password.trim())) {
    const e = new Error('password must be a non-empty string'); e.statusCode = 400; throw e;
  }
  proxy.setCredentials({ username: hasUsername ? username.trim() : undefined, password: hasPassword ? password.trim() : undefined });
  if (hasPassword) defaultPasswordShares.delete(id);
  return {
    id, username: proxy.username, password: proxy.password,
    passwordIsDefault: defaultPasswordShares.has(id),
  };
}

// Flip a live LAN share's auth gate in place — mutates the proxy (see
// authproxy.js's setAuth), so the share URL/token/proxy port never change.
// Tunnel and tailscale shares are always gated and reject this (mirrors the
// same guard in share()); a token link handed out earlier stays valid either way
// since the proxy never regenerates its token on a toggle.
export async function setShareAuth(id, enabled) {
  if (typeof enabled !== 'boolean') { const e = new Error("'enabled' must be a boolean"); e.statusCode = 400; throw e; }
  const rec = store.apps[id];
  const proxy = proxies.get(id);
  if (!rec?.tunnel || !proxy) { const e = new Error(`'${id}' has no active share`); e.statusCode = 409; throw e; }
  if (rec.tunnel.kind !== 'lan') {
    const e = new Error(`authentication cannot be toggled for '${rec.tunnel.kind}' shares — they are always gated`); e.statusCode = 400; throw e;
  }
  proxy.setAuth(enabled);
  rec.tunnel.auth = enabled;
  await persist();
  return { id, auth: enabled };
}

// Also cancels a share of the current record still in flight: it would
// otherwise commit right after this answered, leaving the app shared.
export async function unshare(id) {
  const rec = store.apps[id];
  const inFlight = sharing.get(id);
  if (rec && inFlight?.rec === rec) inFlight.cancelled = true;
  if (rec?.tunnel || proxies.has(id)) { teardownShare(id, rec); await persist(); }
  return { id, tunnel: null };
}

// An app's stored settings (see appSettings.js). Get/set 404 an id code-hub
// doesn't know; clear never does, so an entry orphaned by a removed app can
// still be deleted. Whether an id is a worktree comes from discovery (else its
// running record, for a source-removed app) — never from the id's shape.
async function appKind(id) {
  if (isHostConductorId(id)) return { hostConductor: true, isWorktree: false };
  const app = (await discoverApps()).find((a) => a.id === id);
  if (app) return { hostConductor: false, isWorktree: app.isWorktree };
  if (Object.hasOwn(store.apps, id)) return { hostConductor: false, isWorktree: !!store.apps[id].isWorktree };
  const e = new Error(`unknown app '${id}'`); e.statusCode = 404; throw e;
}

export async function getAppSettings(id) {
  await appKind(id);
  return { id, ...appSettings.describe((await appSettings.readAll())[id]) };
}

// Auto-start, auto-share and a fixed port act on a project's main checkout
// only: enabling any of them for a worktree is refused, and so is enabling
// auto-start or a port for the host conductor (always on, code-hub never starts
// it; its auto-share applies, see autoShareAlwaysOn). A refused body writes
// nothing. Clearing them is always allowed, so a hand-edited entry can be
// cleaned up.
export async function setAppSettings(id, body) {
  const kind = await appKind(id);
  const isObject = !!body && typeof body === 'object';
  const enablesAutoStart = isObject && body.autoStart === true;
  const enablesAutoShare = isObject && body.autoShare !== undefined && body.autoShare !== null;
  const enablesPort = isObject && body.port !== undefined && body.port !== null;
  if (kind.isWorktree && (enablesAutoStart || enablesAutoShare || enablesPort)) {
    const e = new Error(`auto-start, auto-share and a fixed port apply only to a project's main checkout — '${id}' is a worktree`);
    e.statusCode = 400; throw e;
  }
  if (kind.hostConductor && (enablesAutoStart || enablesPort)) {
    const e = new Error(`auto-start and a fixed port don't apply to '${id}' — it is the host code-conductor, which is always on (auto-share does apply)`);
    e.statusCode = 400; throw e;
  }
  return { id, ...(await appSettings.update(id, body)) };
}

// Pinned project cards (see pins.js). Only a project's main checkout can be
// pinned, the always-on host conductor included; unpinning never 404s, so a
// pin orphaned by a removed app can be removed.
export async function pinApp(id) {
  const kind = await appKind(id);
  if (kind.isWorktree) {
    throw httpError(400, 'NOT_PINNABLE', `only a project's main checkout can be pinned — '${id}' is a worktree`);
  }
  return { pins: await pins.add(id) };
}

export async function unpinApp(id) {
  return { pins: await pins.remove(id) };
}

export async function movePin(id, body) {
  return { pins: await pins.move(id, body) };
}

// The hub-wide settings (see hubSettings.js), applied to the forwarders at once.
export async function setHubSettings(body) {
  await hubSettings.update(body);
  syncExposures();
  return hubSettings.get();
}

export async function clearAppSettings(id) {
  await appSettings.clear(id);
  return { id, ...appSettings.describe(undefined) };
}

// Test seams: teardownShare itself, for its record-scoping, and the stored
// record it scopes to (start() answers with a view of it, not the record).
export { teardownShare as _teardownShare };
export function _record(id) { return store.apps[id]; }

// Long-poll for a client: resolves when `id`'s start transition (readiness,
// plus its auto-share) has finished, with `until: 'started'` when readiness alone
// has settled, or at autoRun's cap.
export async function awaitSettled(id, { until } = {}) {
  if (until !== undefined && until !== 'started') throw httpError(400, 'ARGS_INVALID', "'until' must be 'started' or left out");
  return autoRun.awaitSettled(id, { until });
}

// Boot auto-start: every discovered main checkout ticked for it that isn't
// already running (an adopted app is left alone). Called once code-hub is
// listening, after init(). An app whose manifest is broken stays a candidate,
// so its refusal is recorded and shows on its card.
export async function autoStartAll() {
  const settings = await appSettings.readAll();
  const ids = (await discoverApps())
    .filter((a) => !a.isWorktree && !isHostConductorId(a.id) && settings[a.id]?.autoStart === true)
    .filter((a) => !(Object.hasOwn(store.apps, a.id) && state.pidAlive(store.apps[a.id].pid)))
    .map((a) => a.id);
  return autoRun.bootAutoStart(ids, start);
}

async function hasManifestFile(dir) {
  try {
    await fs.access(path.join(dir, MANIFEST_FILENAME));
    return true;
  } catch {
    return false;
  }
}

// Register a project dir or worktree checkout that has no `.hub.json` of its
// own as a startable app, by writing an entry into registrations.json (see
// projects.js). A dir that already has a `.hub.json` — even a broken one —
// needs no registration and is rejected outright; it always wins over any
// registry entry.
export async function registerApp({ id, start, name, healthPath, readyWhen, port, routes } = {}) {
  if (typeof id !== 'string' || id.length === 0 || id.startsWith('.') || path.basename(id) !== id) {
    throw httpError(400, 'ARGS_INVALID', 'id is required and must be a plain, non-dot-prefixed directory basename (no path separators)');
  }
  const dir = await appDir(id);
  if (!dir) {
    // A qualified id can only ever name a worktree — `:` is reserved, so it
    // is never resolved against the projects root even when a directory of
    // that exact name sits there. Saying "not an existing directory" would be
    // false in that case, so name the rule instead; deciding it from the id's
    // shape alone also keeps a `:`-bearing id off every filesystem path.
    throw httpError(400, 'DIR_NOT_FOUND', isWorktreeId(id)
      ? `'${id}' matches no worktree under the projects root — '${WORKTREE_ID_QUALIFIER}' is reserved for worktree ids (<project>:<key>), so an id containing one never names a project directory`
      : `'${id}' is not an existing directory under the projects root`);
  }
  if (await hasManifestFile(dir)) {
    throw httpError(409, 'MANIFEST_EXISTS', `'${id}' already has a .hub.json — no registration needed`);
  }
  let manifest;
  try { manifest = validateManifestObject({ start, name, healthPath, readyWhen, port, routes }, `register_app:${id}`); }
  catch (e) { throw httpError(400, 'MANIFEST_INVALID', e.message); }
  const registry = await readRegistry();
  registry[id] = manifest;
  await writeRegistry(registry);
  const found = (await discoverApps()).find((a) => a.id === id);
  if (!found) throw new Error(`'${id}' was written to registrations.json but discovery does not list it`);
  return found;
}

export async function unregisterApp(id) {
  const registry = await readRegistry();
  if (!(id in registry)) throw httpError(404, 'NOT_REGISTERED', `'${id}' is not registered`);
  delete registry[id];
  await writeRegistry(registry);
  return { id, registered: false };
}

// The end of an app's log, for its page. An app with a broken manifest, or whose source is gone while it runs, has one too.
export async function readLog(id) {
  await projectOf(id); // 404 for an id that is no app's
  return appLog.readEnd(id, runner.OUTPUT_CAP);
}

// What the MCP list_apps adds for an app: where its output goes, and (from this
// process's runtime, when it has one) the crash reason and retained output.
export function runDetail(id) {
  const rt = runner.runtime(id);
  return {
    logFile: appLog.logFile(id),
    reason: rt ? crashText(store.apps[id], rt).reason : null,
    output: rt ? rt.output : null,
    outputTruncated: rt ? rt.outputTruncated : null,
  };
}
