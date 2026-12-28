import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import { createServer } from '../server.js';
import * as appManager from '../src/appManager.js';
import * as runner from '../src/runner.js';
import { appSettingsFile } from '../src/appSettings.js';
import { _setLocalIPv4sProbe } from '../src/net.js';
import { callTool } from './mcpClient.mjs';
import {
  mkRoot, rmRoot, mkProject, waitFor, pidAlive, fakeAppCmd, fakeCloudflaredBin, fakeTailscaleBin,
  holdShareAtSettingsRead, nonEphemeralPort, FIXED_PORT_SKIP, ALT_LOOPBACK, altLoopbackBindable,
} from './helpers.mjs';

// A share outlives the process it was made for: over HTTP, with the fake app,
// cloudflared and tailscale. Every share here is reached at its proxy port on
// loopback, since the fake public hosts don't resolve. The time between two
// processes is held open by holdGap(), not by a delay.

const MODES = {
  lan: { mode: 'lan', tls: false },
  tunnel: { mode: 'tunnel' },
  tailscale: { mode: 'tailscale' },
};

// What the holds below still keep back. `boot`'s cleanup lets it go before
// anything else, so a test that fails while holding ends with its own failure.
const releases = [];

async function boot(t, manifest = { start: fakeAppCmd() }) {
  process.env.CODEHUB_CLOUDFLARED_BIN = fakeCloudflaredBin;
  process.env.CODEHUB_TAILSCALE_BIN = fakeTailscaleBin;
  const root = await mkRoot();
  await mkProject(root, 'app', manifest, { git: true });
  await appManager.init();
  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    for (const release of releases.splice(0)) await release();
    await appManager.stop('app').catch(() => {});
    await new Promise((r) => server.close(r)); // a start still under way answers first
    await rmRoot(root);
  });
  return { root, base };
}

const j = async (base, method, p, body) => {
  const r = await fetch(base + p, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json() };
};
const getApp = async (base) => (await j(base, 'GET', '/api/apps')).body.apps.find((a) => a.id === 'app');
const settled = (base) => j(base, 'GET', '/api/apps/app/settled');
const restart = (base) => j(base, 'POST', '/api/apps/app/restart');
const setManifest = (root, manifest) => fs.writeFile(path.join(root, 'app', '.hub.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
const quiet = (t) => {
  const real = console.error;
  console.error = () => {};
  t.after(() => { console.error = real; });
};

async function startApp(base) {
  const res = await j(base, 'POST', '/api/apps/app/start');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  await settled(base);
  return res.body;
}

// One GET on a connection of its own: { status, headers, body }.
function get(port, { path: p = '/', headers = {}, host = '127.0.0.1' } = {}) {
  return new Promise((resolve, reject) => {
    http.get({ host, port, path: p, headers, agent: false }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
      res.on('error', reject);
    }).on('error', reject);
  });
}

// The cookie a visitor gets by opening the share's sign-in link.
async function signIn(tunnel) {
  const { pathname, search } = new URL(tunnel.links[0].openUrl);
  const res = await get(tunnel.proxyPort, { path: pathname + search });
  assert.equal(res.status, 302);
  return { Cookie: res.headers['set-cookie'][0].split(';')[0] };
}

// Start the app and share it, with a signed-in visitor.
async function shared(base, mode = MODES.lan) {
  const started = await startApp(base);
  const res = await j(base, 'POST', '/api/apps/app/share', mode);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const { tunnel } = await getApp(base);
  return { tunnel, port: started.port, child: appManager._record('app').tunnel.pid, visitor: await signIn(tunnel) };
}

// Hold every restart between its two processes: `reached` resolves once the old
// group is gone, and the new process is spawned only after `release()`.
function holdGap() {
  let release, arrive;
  const gate = new Promise((r) => { release = r; });
  const reached = new Promise((r) => { arrive = r; });
  runner._setWaitGone(async (pgid) => {
    await waitFor(() => !runner.groupAlive(pgid));
    arrive();
    await gate;
    return true;
  });
  releases.push(() => { release(); runner._setWaitGone(null); });
  return { reached, release };
}

// Keep the app's process alive through a restart or stop: its signals are
// swallowed until `release()` kills it, and a restart waits that long. `onSignal`
// runs, and `asked` resolves, at the end of the tick that sends a signal.
function holdOldProcess(onSignal = () => {}) {
  const { pgid } = appManager._record('app');
  const realKill = process.kill;
  let held = true, signalled;
  const asked = new Promise((r) => { signalled = r; });
  process.kill = (pid, signal) => {
    if (!held || pid !== -pgid || signal === 0) return realKill.call(process, pid, signal);
    queueMicrotask(() => { onSignal(); signalled(); });
    return true;
  };
  runner._setWaitGone(async (group) => {
    while (runner.groupAlive(group)) await new Promise((r) => { setTimeout(r, 10); });
    return true;
  });
  const release = () => {
    if (!held) return;
    held = false;
    process.kill = realKill;
    try { process.kill(-pgid, 'SIGKILL'); } catch { /* gone */ }
  };
  releases.push(() => { release(); runner._setWaitGone(null); });
  return { asked, release, alive: () => runner.groupAlive(pgid) };
}

// Hold a start between its spawn and its commit, where it runs `git`: `parked`
// resolves there, and `release()` lets it go on.
async function holdCommit(root) {
  const bin = path.join(root, '.bin');
  const [mark, gate] = [path.join(bin, 'parked'), path.join(bin, 'gate')];
  await fs.mkdir(bin);
  await fs.writeFile(path.join(bin, 'git'), `#!/bin/sh\necho x > '${mark}'\nwhile [ ! -e '${gate}' ]; do sleep 0.02; done\n`, { mode: 0o755 });
  const { PATH } = process.env;
  process.env.PATH = `${bin}${path.delimiter}${PATH}`;
  const release = () => fs.writeFile(gate, '').catch(() => {});
  releases.push(async () => { process.env.PATH = PATH; await release(); });
  return {
    async parked() {
      await waitFor(() => fs.access(mark).then(() => true, () => false));
      process.env.PATH = PATH; // for every later git call
    },
    release,
  };
}
const NEEDS_SH = { skip: process.platform === 'win32' && 'needs a shell script on PATH' };
// A start command that writes its process group's id to `pidFile`.
const recordingPid = (pidFile) => `echo $$ > '${pidFile}'; exec ${fakeAppCmd()}`;

// An unrelated process's server on a port the app gave up, and what it is sent.
async function squat(t, port, host = '127.0.0.1') {
  const seen = [];
  const server = http.createServer((req, res) => { seen.push(req.url); res.end('squatter'); });
  server.on('connection', () => seen.push('connection'));
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });
  const close = () => new Promise((r) => { server.close(r); server.closeAllConnections(); });
  t.after(close);
  return { seen, close };
}

// A WebSocket-shaped upgrade: { status line, socket }.
async function upgrade(port, headers = {}) {
  const socket = net.connect(port, '127.0.0.1');
  socket.on('error', () => {});
  await once(socket, 'connect');
  const extra = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('');
  socket.write(`GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n${extra}\r\n`);
  const [first] = await once(socket, 'data');
  return { status: Number(first.toString().split(' ')[1]), socket };
}

const crash = async (base) => {
  process.kill(-appManager._record('app').pgid, 'SIGKILL');
  await waitFor(async () => (await getApp(base)).status === 'crashed');
};

const assertSameShare = (now, before) => {
  for (const k of ['kind', 'url', 'proxyPort', 'username', 'password', 'auth']) assert.equal(now.tunnel[k], before.tunnel[k], k);
  assert.deepEqual(now.tunnel.links, before.tunnel.links);
  assert.equal(appManager._record('app').tunnel.pid, before.child);
  if (before.child) assert.ok(pidAlive(before.child));
};

for (const [name, mode] of Object.entries(MODES)) {
  // Invariant: a restart onto another port keeps the address, links, login, proxy
  // port and child, and a visitor's old cookie. While there is no process, whoever
  // takes the app's old port is sent nothing.
  test(`${name}: a restart keeps the share, and a squatter on the old port receives nothing`, async (t) => {
    const { base } = await boot(t);
    const before = await shared(base, mode);
    // The old port has been forwarded to once, so a proxy that kept it would show.
    assert.equal((await get(before.tunnel.proxyPort, { headers: before.visitor })).body, 'ok');
    const gap = holdGap();
    const restarting = restart(base);
    await gap.reached;
    const squatter = await squat(t, before.port);
    assert.equal((await get(before.tunnel.proxyPort, { headers: before.visitor })).status, 503);
    const listed = await getApp(base);
    assert.equal(listed.tunnel.paused, true);
    assertSameShare(listed, before);

    gap.release();
    const { status, body } = await restarting;
    assert.equal(status, 200);
    assert.deepEqual([body.tunnel.kind, body.tunnel.url], [before.tunnel.kind, before.tunnel.url]);
    await settled(base);
    const now = await getApp(base);
    assert.notEqual(now.port, before.port);
    assert.equal(now.tunnel.paused, false);
    assertSameShare(now, before);
    const served = await get(before.tunnel.proxyPort, { headers: before.visitor });
    assert.deepEqual([served.status, served.body], [200, 'ok']);
    assert.deepEqual(squatter.seen, []);
  });
}

// Invariant: in the gap the gate still answers first; past it a page load gets a
// page that reloads itself without a script and anything else plain text, neither
// cacheable. A sign-in link opened in the gap signs the visitor in for afterwards.
test('the gap: 401 without a login, then a 503 page or plain text, and sign-in still works', async (t) => {
  const { base } = await boot(t);
  const { tunnel, visitor } = await shared(base);
  const gap = holdGap();
  const restarting = restart(base);
  await gap.reached;

  assert.equal((await get(tunnel.proxyPort)).status, 401);
  const page = await get(tunnel.proxyPort, { headers: { ...visitor, Accept: 'text/html,*/*' } });
  assert.equal(page.status, 503);
  assert.match(page.headers['content-type'], /^text\/html/);
  assert.match(page.body, /<meta http-equiv="refresh"/);
  assert.doesNotMatch(page.body, /<script/i);
  const plain = await get(tunnel.proxyPort, { headers: { ...visitor, Accept: 'application/json' } });
  assert.equal(plain.status, 503);
  assert.match(plain.headers['content-type'], /^text\/plain/);
  for (const { headers } of [page, plain]) {
    assert.equal(headers['cache-control'], 'no-store');
    assert.ok(Number(headers['retry-after']) > 0);
  }
  const late = await signIn(tunnel);

  gap.release();
  await restarting;
  await settled(base);
  assert.equal((await get(tunnel.proxyPort, { headers: late })).status, 200);
});

// Invariant: a restart closes a visitor's WebSocket and ends a response that was
// still streaming. New upgrades are gated, then refused, until the app is back.
test('the gap: an open WebSocket and a streaming response end, and new upgrades get 503', async (t) => {
  const { base } = await boot(t, { start: fakeAppCmd('live') });
  const { tunnel, visitor } = await shared(base);
  const ws = await upgrade(tunnel.proxyPort, visitor);
  assert.equal(ws.status, 101);
  const wsClosed = once(ws.socket, 'close');
  const [stream] = await once(http.get({ host: '127.0.0.1', port: tunnel.proxyPort, path: '/stream', headers: visitor, agent: false }), 'response');
  stream.on('error', () => {});
  assert.equal(String((await once(stream, 'data'))[0]), 'first');
  const streamClosed = new Promise((r) => { stream.once('close', r); });

  const gap = holdGap();
  const restarting = restart(base);
  await gap.reached;
  await wsClosed;
  await streamClosed;
  assert.equal(stream.complete, false);
  assert.equal((await upgrade(tunnel.proxyPort)).status, 401);
  assert.equal((await upgrade(tunnel.proxyPort, visitor)).status, 503);

  gap.release();
  await restarting;
  await settled(base);
  const again = await upgrade(tunnel.proxyPort, visitor);
  assert.equal(again.status, 101);
  again.socket.destroy();
});

// Invariant: a restart cuts what is in flight in the very tick it signals the app,
// not once the process is gone: an app slow to exit serves its visitors no longer.
test('a restart drops connections while the old process is still alive', async (t) => {
  const { base } = await boot(t, { start: fakeAppCmd('live') });
  const { tunnel, port, visitor } = await shared(base);
  // The proxy's connections to the app, as it opens them.
  const toApp = [];
  for (const [mod, name] of [[http, 'request'], [net, 'connect']]) {
    const real = mod[name];
    t.mock.method(mod, name, (...args) => {
      const up = real.apply(mod, args);
      if (args[0] === port || args[0]?.port === port) toApp.push(up);
      return up;
    });
  }
  const ws = await upgrade(tunnel.proxyPort, visitor);
  assert.equal(ws.status, 101);
  const [stream] = await once(http.get({ host: '127.0.0.1', port: tunnel.proxyPort, path: '/stream', headers: visitor, agent: false }), 'response');
  stream.on('error', () => {});
  await once(stream, 'data');
  assert.deepEqual(toApp.map((up) => up.destroyed), [false, false]);

  const closed = Promise.all([once(ws.socket, 'close'), new Promise((r) => { stream.once('close', r); })]);
  let atSignal;
  const old = holdOldProcess(() => { atSignal ??= toApp.map((up) => up.destroyed); });
  const restarting = restart(base);
  await old.asked;
  assert.deepEqual(atSignal, [true, true]);
  await closed;
  assert.ok(old.alive());
  assert.equal((await get(tunnel.proxyPort, { headers: visitor })).status, 503);
  old.release();
  assert.equal((await restarting).status, 200);
});

// Invariant: a new process that is ready before its record is in the store doesn't
// make the old record's port reachable: whoever holds that port receives nothing.
test('a new process that is not committed yet leaves the old port closed to visitors', NEEDS_SH, async (t) => {
  const { root, base } = await boot(t);
  const before = await shared(base);
  const gap = holdGap();
  const restarting = restart(base);
  await gap.reached;
  const squatter = await squat(t, before.port);
  const commit = await holdCommit(root);
  gap.release();
  await commit.parked();
  await waitFor(() => runner.runtime('app')?.status === 'ready');
  assert.equal((await get(before.tunnel.proxyPort, { headers: before.visitor })).status, 503);
  await commit.release();
  assert.equal((await restarting).status, 200);
  assert.equal((await get(before.tunnel.proxyPort, { headers: before.visitor })).body, 'ok');
  assert.deepEqual(squatter.seen, []);
});

// Invariant: a crash with no restart pauses the share, so a squatter on the old
// port is sent nothing; Start brings the same link back on a new port.
test('a crash pauses the share, and Start resumes the same link', async (t) => {
  const { base } = await boot(t);
  const before = await shared(base, MODES.tunnel);
  await crash(base);
  const squatter = await squat(t, before.port);
  assert.equal((await get(before.tunnel.proxyPort, { headers: before.visitor })).status, 503);
  const down = await getApp(base);
  assert.equal(down.tunnel.paused, true);
  assertSameShare(down, before);

  const started = await startApp(base);
  assert.notEqual(started.port, before.port);
  const now = await getApp(base);
  assert.equal(now.tunnel.paused, false);
  assertSameShare(now, before);
  assert.equal((await get(before.tunnel.proxyPort, { headers: before.visitor })).body, 'ok');
  assert.deepEqual(squatter.seen, []);
});

// Invariant: a restart refused for a broken manifest leaves the start under way as it was: still waited for, still
// aging from its own request.
test('a refused restart does not end the wait for a start under way', { skip: FIXED_PORT_SKIP }, async (t) => {
  const port = await nonEphemeralPort(t); // nothing else may listen on it before the gate opens
  const { root, base } = await boot(t, { start: 'true' });
  const marker = path.join(root, '.gate');
  await setManifest(root, { start: fakeAppCmd('gated', marker), port });
  assert.equal((await j(base, 'POST', '/api/apps/app/start')).status, 200);
  await setManifest(root, '{');
  const { startingForMs } = await getApp(base);
  assert.equal((await restart(base)).status, 400);
  const now = await getApp(base);
  assert.equal(now.status, 'starting');
  assert.ok(now.startingForMs >= startingForMs, `${now.startingForMs} after ${startingForMs}`);

  const order = [];
  const wait = j(base, 'GET', '/api/apps/app/settled?until=started').then(() => order.push('answered'));
  await getApp(base); // a round trip: an answer at once would be in by now
  order.push('ready');
  await fs.writeFile(marker, 'go');
  await wait;
  assert.deepEqual(order, ['ready', 'answered']);
  assert.equal((await getApp(base)).status, 'ready');
});

for (const [name, end] of Object.entries({
  'Stop sharing': (base) => j(base, 'DELETE', '/api/apps/app/share'),
  Stop: (base) => j(base, 'POST', '/api/apps/app/stop'),
})) {
  // Invariant: a paused share can be ended without starting the app: its child, its proxy and its Funnel port go.
  test(`${name} ends the paused share of a crashed app`, async (t) => {
    const { base } = await boot(t);
    const { tunnel, child } = await shared(base, MODES.tailscale);
    await crash(base);
    assert.equal((await end(base)).status, 200);
    await waitFor(() => !pidAlive(child));
    await assert.rejects(get(tunnel.proxyPort), { code: 'ECONNREFUSED' });
    const { body } = await j(base, 'GET', '/api/apps');
    assert.equal(body.apps.find((a) => a.id === 'app').tunnel, null);
    assert.ok(body.funnelPorts.every((f) => f.holder === null));
  });
}

// Invariant: the share a restart kept is still the app's to end: Stop sharing closes its proxy and kills its child.
test('Stop sharing after a restart closes the proxy and ends the child', async (t) => {
  const { base } = await boot(t);
  const { tunnel, child } = await shared(base, MODES.tunnel);
  assert.equal((await restart(base)).status, 200);
  await settled(base);
  assert.equal((await j(base, 'DELETE', '/api/apps/app/share')).status, 200);
  await assert.rejects(get(tunnel.proxyPort), { code: 'ECONNREFUSED' });
  await waitFor(() => !pidAlive(child));
});

// Invariant: Start on a shared app whose leader died waits for the rest of the old group before it spawns a new process.
test('Start on a crashed shared app waits for its old process group', async (t) => {
  const { base } = await boot(t, { start: fakeAppCmd('groupchild') });
  const before = await shared(base);
  const { pid, pgid } = appManager._record('app');
  process.kill(pid, 'SIGKILL'); // the leader alone
  await waitFor(async () => (await getApp(base)).status === 'crashed');
  assert.ok(runner.groupAlive(pgid), 'the old listener is still up');
  const gap = holdGap();
  const starting = j(base, 'POST', '/api/apps/app/start');
  assert.equal(await Promise.race([gap.reached.then(() => 'waited'), starting.then(() => 'started')]), 'waited');
  assert.equal(runner.runtime('app'), null);
  gap.release();
  assert.equal((await starting).status, 200);
  await settled(base);
  assertSameShare(await getApp(base), before);
});

// Invariant: a share whose own tunnel child has died is not resumed: Start leaves the app unshared.
test('Start after the tunnel child died too leaves the app unshared', async (t) => {
  const { base } = await boot(t);
  const { child } = await shared(base, MODES.tunnel);
  await crash(base);
  process.kill(-child, 'SIGKILL');
  await waitFor(() => !pidAlive(child));
  const started = await startApp(base);
  assert.equal(started.tunnel, null);
  assert.equal((await getApp(base)).tunnel, null);
});

// --- auto-share ---

async function autoShared(t) {
  const { root, base } = await boot(t);
  const log = path.join(root, '.cloudflared-pids');
  process.env.FAKE_CLOUDFLARED_PID_LOG = log;
  t.after(() => { delete process.env.FAKE_CLOUDFLARED_PID_LOG; });
  await j(base, 'PUT', '/api/apps/app/settings', { autoShare: { mode: 'tunnel' } });
  await startApp(base);
  const children = async () => (await fs.readFile(log, 'utf8')).split('\n').filter(Boolean).map(Number);
  assert.equal((await children()).length, 1);
  return { base, children, tunnel: (await getApp(base)).tunnel };
}

// Invariant: a restart of an auto-shared app starts no second tunnel, so the address stays.
test('an auto-shared app keeps its one tunnel through a restart', async (t) => {
  const { base, children, tunnel } = await autoShared(t);
  assert.equal((await restart(base)).status, 200);
  await settled(base);
  assert.equal((await getApp(base)).tunnel.url, tunnel.url);
  assert.equal((await children()).length, 1);
});

// Invariant: Stop sharing between the two processes ends the share while the restart
// goes on, and no auto-share undoes it.
test('Stop sharing in the gap of an auto-shared app stays unshared', async (t) => {
  const { base, children } = await autoShared(t);
  const gap = holdGap();
  const restarting = restart(base);
  await gap.reached;
  assert.equal((await j(base, 'DELETE', '/api/apps/app/share')).status, 200);
  gap.release();
  assert.equal((await restarting).status, 200);
  await settled(base);
  const app = await getApp(base);
  assert.ok(['ready', 'running'].includes(app.status));
  assert.equal(app.tunnel, null);
  assert.equal(app.autoShareStatus, null);
  const [only, ...more] = await children();
  assert.deepEqual(more, []);
  await waitFor(() => !pidAlive(only));
});

// --- a restart that fails ---

// Invariant: a manifest or settings a start would refuse is refused before anything
// is stopped: the same process keeps running and its share stays live.
test('a restart refused for its manifest or settings leaves the app running and shared', async (t) => {
  const { root, base } = await boot(t);
  const before = await shared(base);
  const { pid } = appManager._record('app');
  const stillLive = async () => {
    assert.equal(appManager._record('app').pid, pid);
    assert.equal((await getApp(base)).tunnel.paused, false);
    assert.equal((await get(before.tunnel.proxyPort, { headers: before.visitor })).status, 200);
  };
  await setManifest(root, '{ not json');
  assert.equal((await restart(base)).status, 400);
  await stillLive();
  await setManifest(root, { start: fakeAppCmd() });
  await fs.writeFile(appSettingsFile(), JSON.stringify({ app: { port: 'abc' } }));
  assert.equal((await restart(base)).status, 400);
  await stillLive();
});

// Invariant: when the old process group won't go, the restart is refused, the app
// is down and its share paused; the refusal says so, and Start resumes the link.
test('a restart whose old group outlives the wait leaves the share paused', async (t) => {
  const { base } = await boot(t);
  const before = await shared(base);
  t.after(() => runner._setWaitGone(null));
  runner._setWaitGone(async () => false);
  const refused = (await callTool(base, 'restart_app', { id: 'app' })).body;
  assert.equal(refused.code, 'STOP_TIMEOUT');
  assert.match(refused.error, /still alive.*share is paused/);
  const down = await getApp(base);
  assert.equal(down.status, 'stopped');
  assert.equal(down.tunnel.paused, true);
  assert.equal((await get(before.tunnel.proxyPort, { headers: before.visitor })).status, 503);
  runner._setWaitGone(null);
  await startApp(base);
  assertSameShare(await getApp(base), before);
  assert.equal((await get(before.tunnel.proxyPort, { headers: before.visitor })).status, 200);
});

// Invariant: a fixed port taken during the gap refuses the restart and pauses the
// share, whose visitors never reach the process that took it; Start resumes once it is free.
test('a restart whose fixed port was taken meanwhile leaves the share paused', { skip: FIXED_PORT_SKIP }, async (t) => {
  const port = await nonEphemeralPort(t);
  const { base } = await boot(t, { start: fakeAppCmd(), port });
  const before = await shared(base, MODES.tunnel);
  const gap = holdGap();
  const restarting = callTool(base, 'restart_app', { id: 'app' });
  await gap.reached;
  const squatter = await squat(t, port, '0.0.0.0');
  gap.release();
  const refused = (await restarting).body;
  assert.equal(refused.code, 'PORT_IN_USE');
  assert.match(refused.error, /starting the app resumes the same link/);
  const down = await getApp(base);
  assert.equal(down.status, 'stopped');
  assert.equal(down.tunnel.paused, true);
  assert.equal((await get(before.tunnel.proxyPort, { headers: before.visitor })).status, 503);
  assert.deepEqual(squatter.seen, []);
  await squatter.close();
  await startApp(base);
  assertSameShare(await getApp(base), before);
});

// Invariant: a new process that dies at once leaves the app crashed with its share paused.
test('a restart into a crash leaves the share paused', async (t) => {
  const { root, base } = await boot(t);
  const before = await shared(base);
  await setManifest(root, { start: fakeAppCmd('crash') });
  assert.equal((await restart(base)).status, 200);
  await settled(base);
  const down = await getApp(base);
  assert.equal(down.status, 'crashed');
  assert.equal(down.tunnel.paused, true);
  assertSameShare(down, before);
  assert.equal((await get(before.tunnel.proxyPort, { headers: before.visitor })).status, 503);
});

// Invariant: an app past its readiness limit that isn't listening has a paused
// share, which goes live by itself once the app listens.
test('an unconfirmed app that listens late resumes its share', async (t) => {
  const { root, base } = await boot(t);
  const before = await shared(base);
  const marker = path.join(root, '.gate');
  await setManifest(root, { start: fakeAppCmd('gated', marker) });
  t.after(() => runner._setReadyTiming());
  runner._setReadyTiming({ limitMs: 50, lateMs: 20 });
  assert.equal((await restart(base)).status, 200);
  await settled(base);
  const waiting = await getApp(base);
  assert.equal(waiting.status, 'unconfirmed');
  assert.equal(waiting.tunnel.paused, true);
  assert.equal((await get(before.tunnel.proxyPort, { headers: before.visitor })).status, 503);
  await fs.writeFile(marker, '');
  await waitFor(async () => (await get(before.tunnel.proxyPort, { headers: before.visitor })).status === 200);
  const now = await getApp(base);
  assert.equal(now.tunnel.paused, false);
  assertSameShare(now, before);
});

// --- calls during the gap ---

// Invariant: while an app restarts, a second Start or Restart and a Share are
// refused, the listing shows it starting with no port, and the settle wait lasts
// until the new process is ready.
test('calls in the gap: Start, Restart and Share are refused, and settled waits for the new process', async (t) => {
  const { base } = await boot(t);
  await shared(base);
  const gap = holdGap();
  const restarting = restart(base);
  await gap.reached;
  for (const tool of ['start_app', 'restart_app']) {
    const { body } = await callTool(base, tool, { id: 'app' });
    assert.equal(body.code, 'LIFECYCLE_BUSY', tool);
  }
  const share = await j(base, 'POST', '/api/apps/app/share', MODES.lan);
  assert.equal(share.status, 409);
  assert.match(share.body.error, /restarting/);
  const listed = await getApp(base);
  assert.equal(listed.status, 'starting');
  assert.equal(listed.port, undefined);
  assert.equal(listed.urls, undefined);
  assert.ok(Number.isInteger(listed.startingForMs) && listed.startingForMs >= 0, String(listed.startingForMs));

  const order = [];
  const ready = () => order.push(runner.runtime('app')?.status);
  const waited = Promise.all([settled(base).then(ready), j(base, 'GET', '/api/apps/app/settled?until=started').then(ready)]);
  await getApp(base); // a round trip later the wait is still open
  assert.deepEqual(order, []);
  gap.release();
  assert.equal((await restarting).status, 200);
  await waited;
  assert.deepEqual(order, ['ready', 'ready']);
  assert.equal((await getApp(base)).startingForMs, null);
});

// Invariant: of two simultaneous starts exactly one runs.
test('two simultaneous starts: one runs, the other is refused', async (t) => {
  const { base } = await boot(t);
  const answers = await Promise.all([0, 1].map(() => j(base, 'POST', '/api/apps/app/start')));
  assert.deepEqual(answers.map((a) => a.status).sort(), [200, 409]);
});

// Invariant: Stop between the two processes ends the app and its share, and the restart answers that it was stopped.
test('Stop in the gap ends the app and the share', async (t) => {
  const { base } = await boot(t);
  const { child } = await shared(base, MODES.tunnel);
  const gap = holdGap();
  const restarting = callTool(base, 'restart_app', { id: 'app' });
  await gap.reached;
  assert.equal((await j(base, 'POST', '/api/apps/app/stop')).status, 200);
  gap.release();
  assert.equal((await restarting).body.code, 'STOPPED_MEANWHILE');
  await waitFor(() => !pidAlive(child));
  const app = await getApp(base);
  assert.deepEqual([app.status, app.tunnel], ['stopped', null]);
  assert.equal(runner.runtime('app'), null);
});

// Invariant: a Stop that lands once the new process is spawned, before its record
// is in the store, ends that process too. `git`, run in between, is held.
test('Stop after the new process is spawned kills it', NEEDS_SH, async (t) => {
  const { root, base } = await boot(t);
  await shared(base);
  const pidFile = path.join(root, '.app-pid');
  await setManifest(root, { start: recordingPid(pidFile) });
  const gap = holdGap();
  const restarting = callTool(base, 'restart_app', { id: 'app' });
  await gap.reached;
  const commit = await holdCommit(root);
  gap.release();
  await commit.parked();
  const group = Number(await fs.readFile(pidFile, 'utf8'));
  assert.ok(runner.groupAlive(group), 'the new process is up');
  assert.equal((await j(base, 'POST', '/api/apps/app/stop')).status, 200);
  await commit.release();
  assert.equal((await restarting).body.code, 'STOPPED_MEANWHILE');
  assert.equal(runner.runtime('app'), null);
  assert.equal(appManager._record('app'), undefined);
  await waitFor(() => !runner.groupAlive(group));
});

// Invariant: Stop cancels a first Start that has no record yet: the Start answers that it was stopped and its process ends.
test('Stop during a first Start cancels it', NEEDS_SH, async (t) => {
  const { root, base } = await boot(t);
  const pidFile = path.join(root, '.app-pid');
  await setManifest(root, { start: recordingPid(pidFile) });
  const commit = await holdCommit(root);
  const starting = callTool(base, 'start_app', { id: 'app' });
  await commit.parked();
  const group = Number(await fs.readFile(pidFile, 'utf8'));
  assert.ok(runner.groupAlive(group), 'the process is up');
  assert.equal(appManager._record('app'), undefined);
  assert.equal((await j(base, 'POST', '/api/apps/app/stop')).status, 200);
  await commit.release();
  assert.equal((await starting).body.code, 'STOPPED_MEANWHILE');
  await waitFor(() => !runner.groupAlive(group));
  assert.equal((await getApp(base)).status, 'stopped');
});

// --- LAN shares on the app's own port, and re-shares ---

async function fixedLanApp(t) {
  if (!(await altLoopbackBindable())) { t.skip(`${ALT_LOOPBACK} is not bindable on this host`); return null; }
  _setLocalIPv4sProbe(() => [ALT_LOOPBACK]); // the LAN address, distinct from the app's 127.0.0.1
  t.after(() => _setLocalIPv4sProbe(null));
  const port = await nonEphemeralPort(t);
  const booted = await boot(t, { start: fakeAppCmd(), port });
  await startApp(booted.base);
  assert.equal((await j(booted.base, 'POST', '/api/apps/app/share', MODES.lan)).status, 200);
  assert.equal((await getApp(booted.base)).tunnel.proxyPort, port);
  return { ...booted, port };
}

// Invariant: a fixed-port app whose own LAN share holds that port on the LAN address restarts, and the address stays gated.
test('a fixed-port app shared on the LAN at that port restarts', { skip: FIXED_PORT_SKIP }, async (t) => {
  const booted = await fixedLanApp(t);
  if (!booted) return;
  const { base, port } = booted;
  assert.equal((await restart(base)).status, 200);
  await settled(base);
  const app = await getApp(base);
  assert.deepEqual([app.port, app.tunnel.proxyPort, app.tunnel.paused], [port, port, false]);
  assert.equal((await get(port, { host: ALT_LOOPBACK })).status, 401);
});

// The note about the app's own LAN share on `port`: a possibility, with Stop sharing as the way out.
const namesOwnShare = (text, port) => {
  assert.match(text, new RegExp(`port ${port}, its own LAN share may be .*Stop sharing frees it`));
  assert.doesNotMatch(text, /resumes the same link/);
};

// Invariant: when the app now binds every interface and fails at once, the refusal names its own LAN share and Stop sharing.
test('a fixed-port app that now binds every interface is refused, naming its own LAN share', { skip: FIXED_PORT_SKIP }, async (t) => {
  quiet(t);
  const booted = await fixedLanApp(t);
  if (!booted) return;
  const { root, base, port } = booted;
  await setManifest(root, { start: fakeAppCmd('wildcard'), port });
  t.after(() => runner._setReadyTiming());
  runner._setReadyTiming({ spawnSettleMs: 60_000 }); // ends at the crash, however slow the machine
  const refused = await restart(base);
  assert.equal(refused.status, 409);
  namesOwnShare(refused.body.error, port);
  assert.equal((await getApp(base)).tunnel.paused, true);
});

// Invariant: an app slow to boot fails after its start has answered; its crash then names its own
// LAN share and Stop sharing, over REST and MCP, and Stop sharing does let it start.
test('a slow fixed-port app that fails on its own LAN share says so once crashed', { skip: FIXED_PORT_SKIP }, async (t) => {
  quiet(t);
  const booted = await fixedLanApp(t);
  if (!booted) return;
  const { root, base, port } = booted;
  const marker = path.join(root, '.gate');
  await setManifest(root, { start: fakeAppCmd('gatedwildcard', marker), port });
  assert.equal((await restart(base)).status, 200);
  await fs.writeFile(marker, '');
  await settled(base);
  const down = await getApp(base);
  assert.equal(down.status, 'crashed');
  namesOwnShare(down.error, port);
  assert.match(down.error, /EADDRINUSE/); // the output tail is still there
  const { structured } = (await callTool(base, 'list_apps', {}, { format: 'json' })).body;
  namesOwnShare(structured.apps.find((a) => a.id === 'app').error, port);

  assert.equal((await j(base, 'DELETE', '/api/apps/app/share')).status, 200);
  await startApp(base);
  assert.equal((await getApp(base)).status, 'ready');
});

for (const [name, mode] of Object.entries(MODES)) {
  // Invariant: a re-share that goes on while the old process is still stopping, its record still
  // in the store, is abandoned without touching the share the restart keeps.
  test(`a ${name} re-share released while the app is stopping leaves the old share alive`, async (t) => {
    const { base } = await boot(t);
    const before = await shared(base, MODES.tunnel);
    const hold = holdShareAtSettingsRead(t);
    releases.push(hold.release);
    const reshare = j(base, 'POST', '/api/apps/app/share', mode);
    await hold.parked;
    const old = holdOldProcess();
    const restarting = restart(base);
    await old.asked;
    hold.release();
    assert.equal((await reshare).status, 409);
    assertSameShare(await getApp(base), before);
    old.release();
    assert.equal((await restarting).status, 200);
    await settled(base);
    assertSameShare(await getApp(base), before);
    assert.equal((await get(before.tunnel.proxyPort, { headers: before.visitor })).status, 200);
  });
}

// Invariant: a re-share still coming up when the app restarts is abandoned without ending the share it was to replace.
test('a re-share abandoned by a restart leaves the old share alive', async (t) => {
  const { base } = await boot(t);
  const before = await shared(base, MODES.tunnel);
  const hold = holdShareAtSettingsRead(t);
  releases.push(hold.release);
  const reshare = j(base, 'POST', '/api/apps/app/share', MODES.lan);
  await hold.parked;
  assert.equal((await restart(base)).status, 200);
  await settled(base);
  hold.release();
  assert.equal((await reshare).status, 409);
  assertSameShare(await getApp(base), before);
  assert.equal((await get(before.tunnel.proxyPort, { headers: before.visitor })).status, 200);
});
