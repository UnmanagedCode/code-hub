import { spawn } from 'node:child_process';
import { closeSync } from 'node:fs';
import http from 'node:http';
import { isListening, allocatePort } from './net.js';
import { createReadyMatcher } from './readyWhen.js';
import * as appLog from './appLog.js';

const GRACE_MS = 3000;       // SIGTERM → SIGKILL grace period
// How long a caller waits for a stopped group to be gone: stop() escalates to
// SIGKILL after GRACE_MS if any member is still alive, so this adds time for the
// kernel to deliver it and the group to be reaped.
const STOP_WAIT_MARGIN_MS = 1000;
export const STOP_WAIT_MS = GRACE_MS + STOP_WAIT_MARGIN_MS;
const GONE_POLL_MS = 20;
const READY_LIMIT_MS = 30000; // past it a live app is 'unconfirmed', and is still watched
const READY_POLL_MS = 200;
const LATE_POLL_MS = 2000; // the poll once the limit has passed
export const OUTPUT_CAP = 16 * 1024; // per-app crash-tail ring, fed from the log file; also caps each read
// Chars of a crashed app's output kept in `error` (the REST/UI crash message).
export const CRASH_TAIL_CHARS = 2000;
const EADDRINUSE_RETRIES = 3;
const SPAWN_SETTLE_MS = 400; // window to catch a fast EADDRINUSE crash before committing to this attempt's port

// In-memory runtime for children spawned by THIS code-hub process. Apps
// adopted after a restart have no entry here and are treated as already-ready
// by the app manager; their output is still in appLog.logFile(id).
// status: 'starting' → 'ready' | 'unconfirmed' (alive, readiness not confirmed)
// | 'crashed'; 'unconfirmed' → 'ready' | 'crashed'; 'ready' → 'exited'.
const children = new Map(); // id → { proc, pgid, status, error, listening, output, total, tail }

// Called with the app id when something changes that `settled` doesn't report:
// a child this process spawned exits (a crash, the app stopping on its own, or
// a kill), an unconfirmed one becomes ready, or its port starts listening.
const changeListeners = new Set();
export function onChange(listener) {
  changeListeners.add(listener);
}

function changed(id) {
  for (const listener of changeListeners) {
    try { listener(id); } catch (e) { console.error(`[runner] change listener failed: ${e.message}`); }
  }
}

const READY_TIMING = { limitMs: READY_LIMIT_MS, lateMs: LATE_POLL_MS, spawnSettleMs: SPAWN_SETTLE_MS };
let readyTiming = READY_TIMING;
// Test seam: change the readiness limit, the poll after it, or the window for a
// fast crash, for starts made from now on; no argument restores them.
export function _setReadyTiming(timing) {
  readyTiming = { ...READY_TIMING, ...timing };
}

export function runtime(id) {
  const c = children.get(id);
  if (!c) return null;
  return { status: c.status, error: c.error, reason: c.reason, listening: c.listening, output: c.output, outputTruncated: c.total > c.output.length };
}

function appendOutput(c, chunk, skipped = 0) {
  c.output += chunk;
  c.total += chunk.length + skipped;
  if (c.output.length > OUTPUT_CAP) c.output = c.output.slice(-OUTPUT_CAP);
}

// Pull the bytes the app has written to its log since the last pump into the ring.
function pump(c) {
  const { text, skipped } = c.tail.read();
  appendOutput(c, text, skipped);
}

const watching = (c) => c.status === 'starting' || c.status === 'unconfirmed';

// Every move out of 'starting' or 'unconfirmed'. The first one resolves the
// child's `settled` promise, whichever path (readiness, the limit, an early
// exit, a spawn error) got there first, and releases the log claim so the
// sweep may rotate it. The tail stays open while unconfirmed, so a later crash
// still has its output.
// `reason` is `error` without any output tail.
function settle(c, status, error = null, reason = error) {
  if (!watching(c)) return;
  c.status = status;
  c.error = error;
  c.reason = reason;
  c.resolveSettled(status);
  try { if (status !== 'unconfirmed') c.tail.close(); } finally { c.release(); }
}

// A crash's `error`: its reason line, then what the app wrote last.
const withTail = (c, reason) => `${reason}\n${c.output.slice(-CRASH_TAIL_CHARS)}`;

// Once ready the log is no longer followed, so the ring still holds the startup
// output. Refill it with the log's end.
function refill(c, file) {
  const tail = appLog.tail(file, OUTPUT_CAP);
  try {
    const { text, skipped } = tail.read();
    c.output = '';
    c.total = 0;
    appendOutput(c, text, skipped);
  } finally {
    tail.close();
  }
}

// Spawn the manifest's blocking start command in its OWN process group
// (detached ⇒ child is group leader ⇒ pgid === pid), with PORT injected.
function spawnChild(app, port) {
  // stdout and stderr share one O_APPEND fd, so they stay interleaved in write
  // order and no code-hub process is in the output path.
  const { fd, file, release } = appLog.openForChild(app.id);
  let proc, tail;
  try {
    tail = appLog.tail(file, OUTPUT_CAP);
    proc = spawn('bash', ['-lc', app.manifest.start], {
      cwd: app.path,
      env: { ...process.env, PORT: String(port) },
      detached: true,
      stdio: ['ignore', fd, fd],
    });
  } catch (e) {
    try { tail?.close(); } finally { release(); }
    throw e;
  } finally {
    closeSync(fd);
  }
  const c = { proc, pgid: proc.pid, status: 'starting', error: null, reason: null, listening: false, output: '', total: 0, tail, release };
  c.settled = new Promise((resolve) => { c.resolveSettled = resolve; });

  proc.on('exit', (code, signal) => {
    const reason = signal ? `stopped by ${signal}` : `exited with code ${code}`;
    // Exit before readiness = crash; after = the app stopped on its own.
    if (watching(c)) {
      pump(c); // drain the log first so the tail (and raceSettle's EADDRINUSE check) sees the app's last output
      settle(c, 'crashed', withTail(c, reason), reason);
    } else if (c.status === 'ready') {
      try { refill(c, file); } catch (e) { console.error(`[runner] ${app.id}: reading its last output failed: ${e.message}`); }
      c.status = 'exited';
      c.error = withTail(c, reason);
      c.reason = reason;
    }
    changed(app.id);
  });
  proc.on('error', (e) => settle(c, 'crashed', e.message));

  return c;
}

// Resolve once the child settles (crashes) or `ms` elapses, whichever first.
// Only used to decide whether an early failure was an EADDRINUSE race worth
// retrying on a new port — full readiness detection (below) is unaffected.
function raceSettle(c, ms) {
  const deadline = Date.now() + ms;
  return new Promise((resolve) => {
    const tick = () => {
      if (c.status !== 'starting' || Date.now() >= deadline) return resolve();
      setTimeout(tick, 20);
    };
    tick();
  });
}

// Returns the record fields to persist, plus `settled` (never persisted): a
// promise of the status the child leaves 'starting' with — 'ready',
// 'unconfirmed' once the readiness limit passes (or the check itself fails)
// with the child alive, or 'crashed' for an exit before readiness.
// Readiness runs in the background and updates the in-memory runtime status.
// If the freshly spawned child dies almost immediately with EADDRINUSE — the free port `allocatePort()` handed
// out got claimed by something else before this bind — retry on a new port
// a bounded number of times before giving up.
//
// `fixed: true` means the caller pinned this port (a manifest `port`), so
// moving to a free one would silently defeat the whole point: the retry is
// skipped and the EADDRINUSE surfaces as a crash on the requested port, which
// appManager.start turns into a 409.
export async function start(app, port, { fixed = false } = {}) {
  for (let attempt = 1; ; attempt++) {
    const c = spawnChild(app, port);
    children.set(app.id, c);

    await raceSettle(c, readyTiming.spawnSettleMs);

    const isPortRace = c.status === 'crashed' && /EADDRINUSE/.test(c.error ?? '');
    if (isPortRace && fixed) {
      console.error(`[runner] ${app.id}: fixed port ${port} is already in use — not retrying on another port`);
    } else if (isPortRace && attempt <= EADDRINUSE_RETRIES) {
      console.error(`[runner] ${app.id}: port ${port} was claimed before bind (attempt ${attempt}/${EADDRINUSE_RETRIES}) — retrying on a new port`);
      port = await allocatePort();
      continue;
    }
    if (isPortRace && !fixed) {
      console.error(`[runner] ${app.id}: still hitting EADDRINUSE after ${EADDRINUSE_RETRIES} retries — giving up`);
    }

    if (c.status === 'starting') watchReady(app, port, c);
    return { pid: c.proc.pid, pgid: c.proc.pid, port, startedAt: new Date().toISOString(), settled: c.settled };
  }
}

// The one readiness check an app's manifest asks for, and what to say when the
// limit passes without it succeeding.
function readyCheck(app, port, c, within) {
  const { readyWhen, healthPath } = app.manifest;
  if (readyWhen) {
    const m = createReadyMatcher(readyWhen);
    return {
      check: () => { pump(c); return m.scan(c.output, c.total); },
      missed: `no output matched readyWhen /${readyWhen}/ within ${within}`,
    };
  }
  if (healthPath) {
    return { check: () => httpOk(port, healthPath), missed: `no answer from ${healthPath} after ${within}` };
  }
  return { check: () => isListening(port), missed: `nothing is listening on port ${port} after ${within}` };
}

// Poll the check until the child is ready or gone. Past the limit a live child
// is 'unconfirmed' and the poll slows down; `listening` follows whether its
// port accepts a connection meanwhile. A check that throws ends the watch.
async function watchReady(app, port, c) {
  const { limitMs, lateMs } = readyTiming;
  const deadline = Date.now() + limitMs;
  let check, missed;
  const tick = async () => {
    if (!watching(c)) return;
    try {
      const ok = await check();
      if (!watching(c)) return;
      if (ok) {
        const late = c.status === 'unconfirmed';
        settle(c, 'ready');
        if (late) changed(app.id);
        return;
      }
      const late = c.status === 'unconfirmed';
      if (!late && Date.now() < deadline) return void setTimeout(tick, READY_POLL_MS);
      const listening = c.listening || await isListening(port);
      if (!watching(c)) return;
      const opened = listening && !c.listening;
      c.listening = listening;
      if (!late) settle(c, 'unconfirmed', missed);
      else if (opened) changed(app.id);
      setTimeout(tick, lateMs).unref();
    } catch (e) {
      const listening = c.listening || await isListening(port);
      if (!watching(c)) return;
      const opened = listening && !c.listening && c.status === 'unconfirmed';
      c.listening = listening;
      settle(c, 'unconfirmed', e.message);
      c.error = c.reason = e.message; // also when the check only failed past the limit
      if (opened) changed(app.id);
    }
  };
  try {
    ({ check, missed } = readyCheck(app, port, c, `${limitMs / 1000}s`));
  } catch (e) {
    check = () => { throw e; }; // an invalid readyWhen fails like a failing check
  }
  await tick();
}

function httpOk(port, path) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path, timeout: 1500 }, (res) => {
      res.resume();
      resolve(res.statusCode != null); // any HTTP response = the server answered
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

// Kill the process group: SIGTERM, then SIGKILL after a grace period if the
// leader is still alive. Works even when the source dir is gone, since we
// only need the pgid. Safe to call on an already-dead group.
export function stop({ id, pgid }) {
  children.delete(id);
  // A missing/zero pgid would make kill(-pgid) target this process's own group.
  if (!validPgid(pgid)) return;
  try { process.kill(-pgid, 'SIGTERM'); } catch { /* already gone */ }
  const t = setTimeout(() => {
    // Gate on the group, not the leader: a member can outlive an exited leader.
    // A live group is the same group the record named; that is not proof the
    // record's processes are the ones in it, only that the pgid is not free.
    try {
      if (groupAlive(pgid)) process.kill(-pgid, 'SIGKILL');
    } catch { /* gone, or not ours to signal */ }
  }, GRACE_MS);
  t.unref();
}

// A pgid worth signalling as `-pgid`. kill(-1, sig) signals every process the
// hub may signal, kill(-0, 0) probes the hub's own group, and group 1 is init's,
// never ours. Persisted pids come off a hand-editable state.json, so callers
// that kill by a stored pid check this first.
export function validPgid(pgid) { return Number.isInteger(pgid) && pgid > 1; }

// True while any member of process group `pgid` exists (the leader alone is not
// enough: a wrapper can exit while its child keeps holding the port).
export function groupAlive(pgid) {
  if (!validPgid(pgid)) return false;
  try { process.kill(-pgid, 0); return true; } catch (e) {
    if (e.code === 'ESRCH') return false;
    if (e.code === 'EPERM') return true; // exists, not ours to signal
    throw e;
  }
}

let waitGoneOverride = null;
// Test seam: replace waitGone (`null` restores it), so a test can hold a restart
// in its gap or reach the timeout without waiting it out.
export function _setWaitGone(fn) { waitGoneOverride = fn; }

// Resolves true once no member of the group is left, false if some still live
// after `timeoutMs`. It signals nothing — pair it with stop().
export async function waitGone(pgid, timeoutMs) {
  if (waitGoneOverride) return waitGoneOverride(pgid, timeoutMs);
  const deadline = Date.now() + timeoutMs;
  while (groupAlive(pgid)) {
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, GONE_POLL_MS));
  }
  return true;
}
