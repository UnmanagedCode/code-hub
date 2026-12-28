import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import * as runner from '../src/runner.js';
import { allocatePort } from '../src/net.js';
import os from 'node:os';
import path from 'node:path';
import { promises as fs, existsSync, readFileSync, writeFileSync, statSync, openSync, closeSync } from 'node:fs';
import { spawn } from 'node:child_process';
import * as appLog from '../src/appLog.js';
import { mkRoot, rmRoot, mkProject, waitFor, pidAlive, fakeAppCmd, openFdsOf, dataDirIn } from './helpers.mjs';

function get(port) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/' }, (res) => { res.resume(); resolve(res.statusCode); })
      .on('error', reject);
  });
}

test('start injects PORT, becomes ready (TCP), and serves; stop kills the process group', async (t) => {
  const root = await mkRoot();
  t.after(() => rmRoot(root));
  const dir = await mkProject(root, 'app', { start: fakeAppCmd() });
  const app = { id: 'app', path: dir, manifest: { start: fakeAppCmd(), healthPath: null, readyWhen: null } };

  const port = await allocatePort();
  const rec = await runner.start(app, port);
  assert.equal(rec.port, port);
  assert.equal(rec.pid, rec.pgid);

  await waitFor(() => runner.runtime('app')?.status === 'ready');
  assert.equal(await get(port), 200);

  runner.stop({ id: 'app', pgid: rec.pgid });
  await waitFor(() => !pidAlive(rec.pgid));
  assert.equal(pidAlive(rec.pgid), false);
});

test('readyWhen regex drives readiness from stdout', async (t) => {
  const root = await mkRoot();
  t.after(() => rmRoot(root));
  const dir = await mkProject(root, 'app', { start: fakeAppCmd() });
  const app = { id: 'rw', path: dir, manifest: { start: fakeAppCmd(), healthPath: null, readyWhen: 'listening on' } };

  const port = await allocatePort();
  const rec = await runner.start(app, port);
  await waitFor(() => runner.runtime('rw')?.status === 'ready');
  runner.stop({ id: 'rw', pgid: rec.pgid });
  await waitFor(() => !pidAlive(rec.pgid));
});

test('readyWhen matches a ready line split across two output chunks', async (t) => {
  const root = await mkRoot();
  t.after(() => rmRoot(root));
  const dir = await mkProject(root, 'app', { start: fakeAppCmd('split') });
  const app = { id: 'rwsplit', path: dir, manifest: { start: fakeAppCmd('split'), healthPath: null, readyWhen: 'listening on \\d+' } };

  const port = await allocatePort();
  const rec = await runner.start(app, port);
  t.after(() => runner.stop({ id: 'rwsplit', pgid: rec.pgid }));
  await waitFor(() => runner.runtime('rwsplit')?.status === 'ready');
  runner.stop({ id: 'rwsplit', pgid: rec.pgid });
  await waitFor(() => !pidAlive(rec.pgid));
});

// Pins: the runner advances the matcher's `total` with every chunk. A frozen
// total makes each scan cover only the overlap tail, so a ready line followed
// by at least READY_OVERLAP_CHARS more output in the same tick is never seen.
test('readyWhen still finds a ready line buried under more than READY_OVERLAP_CHARS of later output', async (t) => {
  const root = await mkRoot();
  t.after(() => rmRoot(root));
  const dir = await mkProject(root, 'app', { start: fakeAppCmd('flood') });
  const app = { id: 'rwflood', path: dir, manifest: { start: fakeAppCmd('flood'), healthPath: null, readyWhen: 'listening on \\d+' } };

  const port = await allocatePort();
  const rec = await runner.start(app, port);
  t.after(() => runner.stop({ id: 'rwflood', pgid: rec.pgid }));
  await waitFor(() => runner.runtime('rwflood')?.status === 'ready');
});

test('a start command that exits immediately is reported crashed with a tail', async (t) => {
  const root = await mkRoot();
  t.after(() => rmRoot(root));
  const dir = await mkProject(root, 'app', { start: fakeAppCmd('crash') });
  const app = { id: 'boom', path: dir, manifest: { start: fakeAppCmd('crash'), healthPath: null, readyWhen: null } };

  const port = await allocatePort();
  await runner.start(app, port);
  await waitFor(() => runner.runtime('boom')?.status === 'crashed');
  assert.match(runner.runtime('boom').error, /boom: could not start/);
});

test('EADDRINUSE on first bind triggers a retry on a new port', async (t) => {
  const root = await mkRoot();
  t.after(() => rmRoot(root));
  const dir = await mkProject(root, 'app', { start: fakeAppCmd() });
  const app = { id: 'race', path: dir, manifest: { start: fakeAppCmd(), healthPath: null, readyWhen: null } };

  const port = await allocatePort();
  // Occupy the allocated port ourselves to force a real EADDRINUSE in the child.
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(port, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => blocker.close(resolve)));

  const rec = await runner.start(app, port);
  assert.notEqual(rec.port, port);
  await waitFor(() => runner.runtime('race')?.status === 'ready');

  runner.stop({ id: 'race', pgid: rec.pgid });
  await waitFor(() => !pidAlive(rec.pgid));
});

test('EADDRINUSE that never clears still surfaces as crashed after the retry budget', async (t) => {
  const root = await mkRoot();
  t.after(() => rmRoot(root));
  const dir = await mkProject(root, 'app', { start: fakeAppCmd('addrinuse') });
  const app = { id: 'stuck', path: dir, manifest: { start: fakeAppCmd('addrinuse'), healthPath: null, readyWhen: null } };

  const port = await allocatePort();
  await runner.start(app, port);
  assert.equal(runner.runtime('stuck').status, 'crashed');
  assert.match(runner.runtime('stuck').error, /EADDRINUSE/);
});

test('a pinned port that is busy does NOT move — no retry, surfaces as crashed', async (t) => {
  const root = await mkRoot();
  t.after(() => rmRoot(root));
  const dir = await mkProject(root, 'app', { start: fakeAppCmd() });
  const app = { id: 'pinned', path: dir, manifest: { start: fakeAppCmd(), healthPath: null, readyWhen: null } };

  const port = await allocatePort();
  // Same deliberate-blocker setup as the retry test above — the only difference
  // is `{ fixed: true }`, so this pins exactly the behaviour that flag buys:
  // the retry path would have returned a DIFFERENT port here.
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(port, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => blocker.close(resolve)));

  const rec = await runner.start(app, port, { fixed: true });
  assert.equal(rec.port, port, 'a fixed port must never be silently reallocated');
  assert.equal(runner.runtime('pinned').status, 'crashed');
  assert.match(runner.runtime('pinned').error, /EADDRINUSE/);
});

test('a pinned port that is free starts normally', async (t) => {
  const root = await mkRoot();
  t.after(() => rmRoot(root));
  const dir = await mkProject(root, 'app', { start: fakeAppCmd() });
  const app = { id: 'pinned-ok', path: dir, manifest: { start: fakeAppCmd(), healthPath: null, readyWhen: null } };

  const port = await allocatePort();
  const rec = await runner.start(app, port, { fixed: true });
  assert.equal(rec.port, port);
  await waitFor(() => runner.runtime('pinned-ok')?.status === 'ready');
  assert.equal(await get(port), 200);

  runner.stop({ id: 'pinned-ok', pgid: rec.pgid });
  await waitFor(() => !pidAlive(rec.pgid));
});

// Invariant: the readiness outcome is observable as a promise on start()'s
// result — 'ready' once the app answers, 'crashed' for one that exits first.
test('start() returns a settled promise: ready for a healthy app, crashed for one that exits', async (t) => {
  const root = await mkRoot();
  t.after(() => rmRoot(root));
  const dir = await mkProject(root, 'app', { start: fakeAppCmd() });
  const ok = { id: 'settle-ok', path: dir, manifest: { start: fakeAppCmd(), healthPath: null, readyWhen: null } };
  const rec = await runner.start(ok, await allocatePort());
  t.after(() => runner.stop({ id: 'settle-ok', pgid: rec.pgid }));
  assert.equal(await rec.settled, 'ready');
  assert.equal(runner.runtime('settle-ok').status, 'ready');

  const bad = { id: 'settle-crash', path: dir, manifest: { start: fakeAppCmd('crash'), healthPath: null, readyWhen: null } };
  const crashed = await runner.start(bad, await allocatePort());
  assert.equal(await crashed.settled, 'crashed');
});

// Invariant: the app gets code-hub's environment plus its injected PORT.
test('apps are spawned with code-hub\'s environment and PORT', async (t) => {
  const root = await mkRoot();
  t.after(() => rmRoot(root));
  process.env.CODEHUB_TEST_INHERITED = 'inherited-value';
  t.after(() => { delete process.env.CODEHUB_TEST_INHERITED; });
  const marker = path.join(root, 'env.json');
  const cmd = fakeAppCmd('envdump', marker);
  const dir = await mkProject(root, 'app', { start: cmd });
  const port = await allocatePort();
  const rec = await runner.start({ id: 'envdump', path: dir, manifest: { start: cmd, healthPath: null, readyWhen: null } }, port);
  t.after(() => runner.stop({ id: 'envdump', pgid: rec.pgid }));
  await waitFor(() => runner.runtime('envdump')?.status === 'ready');
  const env = JSON.parse(await fs.readFile(marker, 'utf8'));
  assert.equal(env.PORT, String(port));
  assert.equal(env.CODEHUB_TEST_INHERITED, 'inherited-value');
});

// Invariant (S10): every exit of a spawned child — a crash before readiness,
// the app exiting on its own after it, a stop — calls the onChange listeners
// with its id, so the loopback mirror set can follow it without a persist.
test('onChange listeners hear every child exit with the app id: crash, self-exit and stop', async (t) => {
  const root = await mkRoot();
  t.after(() => rmRoot(root));
  const heard = [];
  runner.onChange((id) => heard.push(id));
  const dir = await mkProject(root, 'app', { start: fakeAppCmd() });

  const crash = await runner.start({ id: 'exit-crash', path: dir, manifest: { start: fakeAppCmd('crash'), healthPath: null, readyWhen: null } }, await allocatePort());
  assert.equal(await crash.settled, 'crashed');
  await waitFor(() => heard.includes('exit-crash'));

  // Ready first, then the app exits on its own: SIGTERM to the app process
  // only (not the group), which the fake app answers by exiting 0.
  const self = await runner.start({ id: 'exit-self', path: dir, manifest: { start: `exec ${fakeAppCmd()}`, healthPath: null, readyWhen: null } }, await allocatePort());
  t.after(() => runner.stop({ id: 'exit-self', pgid: self.pgid }));
  assert.equal(await self.settled, 'ready');
  assert.ok(!heard.includes('exit-self'));
  process.kill(self.pid, 'SIGTERM');
  await waitFor(() => heard.includes('exit-self'));
  const rt = runner.runtime('exit-self');
  assert.equal(rt.status, 'exited');
  assert.equal(rt.reason, 'exited with code 0');
  assert.ok(rt.error.startsWith(`${rt.reason}\n`), rt.error);

  const stopped = await runner.start({ id: 'exit-stop', path: dir, manifest: { start: fakeAppCmd(), healthPath: null, readyWhen: null } }, await allocatePort());
  assert.equal(await stopped.settled, 'ready');
  runner.stop({ id: 'exit-stop', pgid: stopped.pgid });
  await waitFor(() => heard.includes('exit-stop'));
});

// Invariant: an app that dies after it was ready reports its last output, not what it printed while starting.
test('a child that exits after readiness carries the end of its log', async (t) => {
  const root = await mkRoot();
  t.after(() => rmRoot(root));
  const dir = await mkProject(root, 'app', null);
  const gate = path.join(root, 'gate');
  const die = `while [ ! -e '${gate}' ]; do sleep 0.02; done; head -c ${runner.OUTPUT_CAP} /dev/zero | tr '\\0' x; echo LAST-WORDS; exit 7`;
  const rec = await runner.start({ id: 'later', path: dir, manifest: { start: `echo up; ${die}`, healthPath: null, readyWhen: '^up' } }, await allocatePort());
  t.after(() => runner.stop({ id: 'later', pgid: rec.pgid }));
  assert.equal(await rec.settled, 'ready');
  assert.equal(runner.runtime('later').error, null);
  await fs.writeFile(gate, '');
  await waitFor(() => runner.runtime('later').status === 'exited');
  const rt = runner.runtime('later');
  assert.equal(rt.reason, 'exited with code 7');
  assert.equal(rt.error, `${rt.reason}\n${rt.output.slice(-runner.CRASH_TAIL_CHARS)}`);
  assert.ok(rt.output.endsWith('LAST-WORDS\n'));
  assert.equal(rt.outputTruncated, true);
});

// Pins: the app's output path depends on no code-hub process staying alive —
// after the launcher is SIGKILLed the app neither hits EPIPE nor stops serving,
// and its post-launcher output is readable at appLog.logFile for a new hub.
test('an app keeps running, writing and serving after the code-hub that launched it is killed', async (t) => {
  const root = await mkRoot();
  t.after(() => rmRoot(root));
  const marker = path.join(root, 'marker');
  const start = fakeAppCmd('chatty', marker);
  const dir = await mkProject(root, 'app', { start });
  const port = await allocatePort();

  const launcher = spawn(process.execPath,
    [new URL('./fixtures/launch-app.mjs', import.meta.url).pathname, 'chat', dir, start, String(port)],
    { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, PROJECTS_ROOT: root, CONDUCTOR_PLUGIN_DATA_DIR: dataDirIn(root) } });
  t.after(() => launcher.kill('SIGKILL'));
  let out = '';
  launcher.stdout.on('data', (d) => { out += d; });
  await waitFor(() => out.includes('\n'));
  const { status, pid, pgid } = JSON.parse(out);
  t.after(() => { try { process.kill(-pgid, 'SIGKILL'); } catch { /* gone */ } });
  assert.equal(status, 'ready');

  const exited = new Promise((r) => launcher.on('exit', r));
  launcher.kill('SIGKILL');
  await exited;

  const maxTick = () => Math.max(0, ...[...readFileSync(appLog.logFile('chat'), 'utf8').matchAll(/tick (\d+)/g)].map((m) => Number(m[1])));
  const before = maxTick();
  await waitFor(() => maxTick() >= before + 5);

  assert.equal(pidAlive(pid), true);
  assert.equal(existsSync(marker), false, existsSync(marker) ? readFileSync(marker, 'utf8') : '');
  assert.equal(await get(port), 200);
});

// Pins: settle() releases the start's claim and closes its tail on the ready
// path — without it the sweep would never rotate a running app's log.
test('a ready app\'s log grows past the cap and the sweep rotates it', async (t) => {
  const root = await mkRoot();
  t.after(() => rmRoot(root));
  const start = fakeAppCmd('chatty', path.join(root, 'marker'));
  const dir = await mkProject(root, 'app', { start });
  const app = { id: 'rot', path: dir, manifest: { start, healthPath: null, readyWhen: null } };
  const rec = await runner.start(app, await allocatePort());
  t.after(() => runner.stop({ id: 'rot', pgid: rec.pgid }));
  await waitFor(() => runner.runtime('rot')?.status === 'ready');
  const file = appLog.logFile('rot');
  await waitFor(() => readFileSync(file, 'utf8').length > 100);
  appLog.sweep({ running: ['rot'], capBytes: 100 });
  assert.equal(readFileSync(file + '.1', 'utf8').length, 100);
});

// Pins: a crashed start also releases its claim (the exit/settle path), so its
// log is swept — and stays inspectable until then.
test('a crashed start\'s log is no longer claimed and is rotated by the sweep', { skip: process.platform !== 'linux' && '/proc/self/fd is Linux-only' }, async (t) => {
  const root = await mkRoot();
  t.after(() => rmRoot(root));
  const start = fakeAppCmd('crash');
  const dir = await mkProject(root, 'app', { start });
  const app = { id: 'crashlog', path: dir, manifest: { start, healthPath: null, readyWhen: null } };
  await runner.start(app, await allocatePort());
  await waitFor(() => runner.runtime('crashlog')?.status === 'crashed');
  appLog.sweep({ running: [], capBytes: 10 });
  assert.match(readFileSync(appLog.logFile('crashlog') + '.1', 'utf8'), /^not start\n$/);
  assert.deepEqual(openFdsOf(appLog.logFile('crashlog')), []);
});

// Pins: while a start is in progress its log is claimed — a sweep far past
// retention, with the id not yet in the running set, leaves it alone — and the
// parent closes its write fd after spawn (no fd of this process can write the
// log; once settled, none refers to it at all).
test('a starting app\'s log is protected, and the parent holds no write fd to it', { skip: process.platform !== 'linux' && '/proc/self/fd is Linux-only' }, async (t) => {
  const root = await mkRoot();
  t.after(() => rmRoot(root));
  const marker = path.join(root, 'gate');
  const start = fakeAppCmd('gated', marker);
  const dir = await mkProject(root, 'app', { start });
  const app = { id: 'gate', path: dir, manifest: { start, healthPath: null, readyWhen: null } };
  const rec = await runner.start(app, await allocatePort());
  t.after(() => runner.stop({ id: 'gate', pgid: rec.pgid }));
  assert.equal(runner.runtime('gate').status, 'starting');
  const file = appLog.logFile('gate');

  appLog.sweep({ running: [], now: Date.now() + 2 * appLog.LOG_RETENTION_MS });
  assert.equal(existsSync(file), true);

  assert.deepEqual(openFdsOf(file, { writable: true }), []);

  writeFileSync(marker, 'go');
  await waitFor(() => runner.runtime('gate')?.status === 'ready');
  assert.deepEqual(openFdsOf(file), []);
});

const sweepable = (file) => { // true once the file's claim is gone: an over-cap sweep empties it
  appLog.sweep({ running: [], capBytes: 1 });
  return statSync(file).size === 0;
};

// Pins: a spawn that throws synchronously (invalid cwd type) still releases
// the claim and closes the tail — nothing leaks and the log is sweepable.
test('a synchronous spawn failure rejects start and releases the log claim and fds', { skip: process.platform !== 'linux' && '/proc/self/fd is Linux-only' }, async (t) => {
  const root = await mkRoot();
  t.after(() => rmRoot(root));
  const app = { id: 'syncfail', path: 123, manifest: { start: 'true', healthPath: null, readyWhen: null } };
  await assert.rejects(async () => runner.start(app, await allocatePort()), { code: 'ERR_INVALID_ARG_TYPE' });
  const file = appLog.logFile('syncfail');
  writeFileSync(file, 'junk');
  assert.deepEqual(openFdsOf(file), []);
  assert.equal(sweepable(file), true);
});

// Pins: an asynchronous spawn failure (ENOENT cwd, via proc 'error') settles
// crashed and releases the claim and tail.
test('an asynchronous spawn failure settles crashed and releases the log claim and fds', { skip: process.platform !== 'linux' && '/proc/self/fd is Linux-only' }, async (t) => {
  const root = await mkRoot();
  t.after(() => rmRoot(root));
  const app = { id: 'asyncfail', path: '/no/such/dir', manifest: { start: 'true', healthPath: null, readyWhen: null } };
  const rec = await runner.start(app, await allocatePort());
  assert.equal(await rec.settled, 'crashed');
  const file = appLog.logFile('asyncfail');
  writeFileSync(file, 'junk');
  assert.deepEqual(openFdsOf(file), []);
  assert.equal(sweepable(file), true);
});

// Pins: readiness setup that throws synchronously (an invalid readyWhen handed
// straight to the runner) leaves the live app unconfirmed with that message,
// releases the claim, and keeps the tail only until the app exits.
test('a synchronous readiness setup throw settles unconfirmed and releases the log claim', { skip: process.platform !== 'linux' && '/proc/self/fd is Linux-only' }, async (t) => {
  const root = await mkRoot();
  t.after(() => rmRoot(root));
  const start = fakeAppCmd();
  const dir = await mkProject(root, 'app', { start });
  const app = { id: 'badre', path: dir, manifest: { start, healthPath: null, readyWhen: '(' } };
  const rec = await runner.start(app, await allocatePort());
  t.after(() => runner.stop({ id: 'badre', pgid: rec.pgid }));
  assert.equal(await rec.settled, 'unconfirmed');
  assert.match(runner.runtime('badre').error, /regular expression/i);
  assert.equal(pidAlive(rec.pid), true);
  const file = appLog.logFile('badre');
  await waitFor(() => readFileSync(file, 'utf8').includes('listening'));
  assert.equal(sweepable(file), true);
  process.kill(-rec.pgid, 'SIGTERM');
  await waitFor(() => openFdsOf(file).length === 0);
});

// Pins: a readiness check that fails (the readyWhen match deadline) leaves the
// live app unconfirmed, naming the failure, and releases the claim.
test('a failing readiness check settles unconfirmed and releases the log claim', { skip: process.platform !== 'linux' && '/proc/self/fd is Linux-only' }, async (t) => {
  const root = await mkRoot();
  t.after(() => rmRoot(root));
  const start = fakeAppCmd('backtrack');
  const dir = await mkProject(root, 'app', { start });
  const app = { id: 'rdyfail', path: dir, manifest: { start, healthPath: null, readyWhen: '(a|a)+$' } };
  const rec = await runner.start(app, await allocatePort());
  t.after(() => runner.stop({ id: 'rdyfail', pgid: rec.pgid }));
  assert.equal(await rec.settled, 'unconfirmed');
  assert.match(runner.runtime('rdyfail').error, /deadline/);
  assert.equal(pidAlive(rec.pid), true);
  const file = appLog.logFile('rdyfail');
  assert.equal(sweepable(file), true);
  process.kill(-rec.pgid, 'SIGTERM');
  await waitFor(() => openFdsOf(file).length === 0);
});

// A short readiness limit and late poll for starts made in this test.
function shortReadiness(t) {
  runner._setReadyTiming({ limitMs: 300, lateMs: 30 });
  t.after(() => runner._setReadyTiming());
}

// Start a fake app as `id` in a fresh project; stopped at test end.
async function startShort(t, id, start, manifest = {}) {
  const root = await mkRoot();
  const dir = await mkProject(root, 'app', { start });
  const port = await allocatePort();
  const rec = await runner.start({ id, path: dir, manifest: { start, healthPath: null, readyWhen: null, ...manifest } }, port);
  t.after(async () => {
    runner.stop({ id, pgid: rec.pgid });
    await runner.waitGone(rec.pgid, runner.STOP_WAIT_MS);
    await rmRoot(root);
  });
  return { root, rec, port };
}

// Pins: a live app past the readiness limit is unconfirmed, never crashed, with
// a reason naming the check that did not pass; its log may then be rotated.
test('the readiness limit leaves a live app unconfirmed, naming what was waited for', async (t) => {
  shortReadiness(t);
  const gate = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'codehub-gate-')), 'never');
  t.after(() => rmRoot(path.dirname(gate)));
  const cases = [
    ['lim-tcp', {}, (port) => `nothing is listening on port ${port} after 0.3s`],
    ['lim-http', { healthPath: '/up' }, () => 'no answer from /up after 0.3s'],
    ['lim-re', { readyWhen: 'NEVER' }, () => 'no output matched readyWhen /NEVER/ within 0.3s'],
  ];
  for (const [id, manifest, reason] of cases) {
    const { rec, port } = await startShort(t, id, fakeAppCmd('gated', gate), manifest);
    assert.equal(await rec.settled, 'unconfirmed');
    assert.equal(runner.runtime(id).status, 'unconfirmed');
    assert.equal(runner.runtime(id).error, reason(port));
    assert.equal(pidAlive(rec.pid), true);
    assert.equal(sweepable(appLog.logFile(id)), true);
  }
});

// Pins: an unconfirmed app that answers later turns ready, its reason cleared,
// and tells the onChange listeners; `settled` keeps its first answer.
test('readiness after the limit promotes an unconfirmed app to ready', async (t) => {
  shortReadiness(t);
  const heard = [];
  runner.onChange((id) => heard.push(id));
  const gate = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'codehub-gate-')), 'go');
  t.after(() => rmRoot(path.dirname(gate)));
  const { rec } = await startShort(t, 'late', fakeAppCmd('gated', gate));
  assert.equal(await rec.settled, 'unconfirmed');
  assert.ok(!heard.includes('late'));
  writeFileSync(gate, 'go');
  await waitFor(() => runner.runtime('late').status === 'ready');
  assert.equal(runner.runtime('late').error, null);
  assert.ok(heard.includes('late'));
  assert.equal(await rec.settled, 'unconfirmed');
});

// Pins: an app exiting while unconfirmed is crashed, with the exit reason and
// its output, the part written past the limit included, and no fd left open.
test('an exit while unconfirmed is a crash with its output', { skip: process.platform !== 'linux' && '/proc/self/fd is Linux-only' }, async (t) => {
  shortReadiness(t);
  const gate = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'codehub-gate-')), 'go');
  t.after(() => rmRoot(path.dirname(gate)));
  const { rec } = await startShort(t, 'lateexit', `echo before-limit; while [ ! -e '${gate}' ]; do sleep 0.02; done; echo after-limit; exit 3`);
  assert.equal(await rec.settled, 'unconfirmed');
  writeFileSync(gate, 'go');
  await waitFor(() => runner.runtime('lateexit').status === 'crashed');
  const rt = runner.runtime('lateexit');
  assert.equal(rt.reason, 'exited with code 3');
  assert.match(rt.error, /before-limit\nafter-limit/);
  assert.deepEqual(openFdsOf(appLog.logFile('lateexit')), []);
});

// Pins: `listening` says whether an unconfirmed app's port accepts a
// connection — false while nothing is bound, true (and announced) once it is,
// whether that happens before or after the limit.
test('listening follows an unconfirmed app\'s port', async (t) => {
  shortReadiness(t);
  const heard = [];
  runner.onChange((id) => heard.push(id));
  const gate = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'codehub-gate-')), 'go');
  t.after(() => rmRoot(path.dirname(gate)));

  const bound = await startShort(t, 'bound', fakeAppCmd(), { readyWhen: 'NEVER' });
  assert.equal(await bound.rec.settled, 'unconfirmed');
  assert.equal(runner.runtime('bound').listening, true);

  const gated = await startShort(t, 'unbound', fakeAppCmd('gated', gate), { readyWhen: 'NEVER' });
  assert.equal(await gated.rec.settled, 'unconfirmed');
  assert.equal(runner.runtime('unbound').listening, false);
  writeFileSync(gate, 'go');
  await waitFor(() => runner.runtime('unbound').listening === true);
  assert.ok(heard.includes('unbound'));
  assert.equal(runner.runtime('unbound').status, 'unconfirmed');
});

// Pins: openFdsOf finds a writable fd on a known file, so narrowing the helper
// (or breaking its flags parse) fails here instead of silently passing the fd tests.
test('openFdsOf reports a writable fd on an open file', { skip: process.platform !== 'linux' && '/proc/self/fd is Linux-only' }, async (t) => {
  const root = await mkRoot();
  t.after(() => rmRoot(root));
  const file = path.join(root, 'probe');
  const fd = openSync(file, 'w');
  try {
    assert.deepEqual(openFdsOf(file, { writable: true }), [String(fd)]);
    assert.deepEqual(openFdsOf(file), [String(fd)]);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual(openFdsOf(file), []);
});

// A live detached group of one `sleep`; killed with the group at test end.
function spawnGroup(t) {
  const c = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
  t.after(() => { try { process.kill(-c.pid, 'SIGKILL'); } catch { /* gone */ } });
  return c;
}

// Pins: a live group is reported not-gone once the bound passes (the caller can
// then refuse), rather than waiting forever or claiming it is gone.
test('waitGone reports a live process group as not gone when the timeout passes', async (t) => {
  const c = spawnGroup(t);
  assert.equal(await runner.waitGone(c.pid, 50), false);
});

// Pins: waitGone resolves true once the group has exited, so restart proceeds.
test('waitGone resolves true once the process group has exited', async (t) => {
  const c = spawnGroup(t);
  process.kill(-c.pid, 'SIGTERM');
  assert.equal(await runner.waitGone(c.pid, runner.STOP_WAIT_MS), true);
});

// Pins: the group is probed, not just the leader — a group whose leader has
// exited but whose member lives on is not gone.
test('waitGone stays false while only a non-leader member of the group lives', async (t) => {
  const leader = spawn('sh', ['-c', 'sleep 30 & echo $!; exit 0'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const member = Number(await new Promise((r) => leader.stdout.once('data', (d) => r(String(d).trim()))));
  t.after(() => { try { process.kill(-leader.pid, 'SIGKILL'); } catch { /* gone */ } });
  await new Promise((r) => leader.once('exit', r));
  assert.ok(pidAlive(member));
  assert.equal(await runner.waitGone(leader.pid, 50), false);
});

// Invariant: a child that a signal ended is said to be stopped by that signal, not to have exited with a code.
test('a child killed by a signal names the signal as its reason', async (t) => {
  const root = await mkRoot();
  t.after(() => rmRoot(root));
  const dir = await mkProject(root, 'app', null);
  const rec = await runner.start({ id: 'killed', path: dir, manifest: { start: 'exec sleep 60', healthPath: null, readyWhen: 'never-printed' } }, await allocatePort());
  t.after(() => runner.stop({ id: 'killed', pgid: rec.pgid }));
  process.kill(rec.pid, 'SIGKILL');
  assert.equal(await rec.settled, 'crashed');
  assert.equal(runner.runtime('killed').reason, 'stopped by SIGKILL');
});

// Pins: stop() SIGKILLs the group on the group's liveness, not the leader's — a
// member that ignores SIGTERM outlives an already-exited leader unless it is
// escalated, so the group is gone within the stop wait.
test('stop escalates to SIGKILL for a group whose leader is gone but a member ignores SIGTERM', async (t) => {
  const root = await mkRoot();
  t.after(() => rmRoot(root));
  const dir = await mkProject(root, 'app', { start: fakeAppCmd('groupstubborn') });
  const app = { id: 'app', path: dir, manifest: { start: fakeAppCmd('groupstubborn'), healthPath: null, readyWhen: null } };
  const rec = await runner.start(app, await allocatePort());
  t.after(() => { try { process.kill(-rec.pgid, 'SIGKILL'); } catch { /* gone */ } });
  await rec.settled;
  runner.stop({ id: 'app', pgid: rec.pgid });
  // Not killed at once: the escalation waits out the grace for the member.
  assert.equal(runner.groupAlive(rec.pgid), true);
  assert.equal(await runner.waitGone(rec.pgid, runner.STOP_WAIT_MS), true);
});

// Pins: a missing or non-positive pgid is never a group (kill(-0, 0) would probe
// this process's own group), so it can neither be reported alive nor escalated.
test('groupAlive is false for a missing or non-positive pgid', () => {
  for (const pgid of [0, null, undefined, -1, NaN, '123']) assert.equal(runner.groupAlive(pgid), false, String(pgid));
});

// Pins: stop() with no pgid signals and schedules nothing instead of throwing.
test('stop with an undefined pgid does not throw', () => {
  assert.doesNotThrow(() => runner.stop({ id: 'ghost', pgid: undefined }));
});

// Invariant: the runner reports a crash's reason line apart from its output
// tail, and marks when the retained ring dropped older bytes, without changing
// the `error` string REST and the UI read.
test('a crashed child reports reason and outputTruncated; error keeps reason + tail', async (t) => {
  const root = await mkRoot();
  t.after(() => rmRoot(root));
  const dir = await mkProject(root, 'app', null);
  const crash = async (id, bytes) => {
    const cmd = `FAKE_APP_CRASH_BYTES=${bytes} ${fakeAppCmd('crashloud')}`;
    await runner.start({ id, path: dir, manifest: { start: cmd, healthPath: null, readyWhen: null } }, await allocatePort());
    await waitFor(() => runner.runtime(id)?.status === 'crashed');
    return runner.runtime(id);
  };

  const small = await crash('small', 5000);
  assert.equal(small.reason, 'exited with code 1');
  assert.equal(small.error, `${small.reason}\n${small.output.slice(-runner.CRASH_TAIL_CHARS)}`);
  assert.equal(small.outputTruncated, false);

  const big = await crash('big', runner.OUTPUT_CAP + 4096);
  assert.equal(big.outputTruncated, true);
  assert.ok(big.output.length <= runner.OUTPUT_CAP);
});

// Invariant: a pgid that is not a real group (0, 1 = init's, junk) is never
// signalled or probed; kill(-1, sig) would reach every process the hub may signal.
test('stop and groupAlive ignore pgid 0, 1 and non-integers', (t) => {
  const kill = t.mock.method(process, 'kill', () => true);
  for (const bad of [0, 1, -5, 1.5, NaN, '123', null, undefined]) {
    runner.stop({ id: 'x', pgid: bad });
    assert.equal(runner.groupAlive(bad), false);
  }
  assert.equal(kill.mock.callCount(), 0);
});
