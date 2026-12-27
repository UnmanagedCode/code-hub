import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { existsSync, promises as fs } from 'node:fs';
import { spawn } from 'node:child_process';
import { createServer } from '../server.js';
import * as appManager from '../src/appManager.js';
import * as runner from '../src/runner.js';
import * as bridgeForward from '../src/bridgeForward.js';
import { _setEnvironmentProbe, _setLocalIPv4sProbe, _setBridgeProbe } from '../src/net.js';
import { storeRoot } from '../src/projects.js';
import {
  mkRoot, rmRoot, mkProject, fakeAppCmd, fakeCloudflaredBin, fakeTailscaleBin, waitFor, pidAlive,
  ALT_LOOPBACK, altLoopbackBindable, listeningAddrs, nonEphemeralPort, FIXED_PORT_SKIP,
} from './helpers.mjs';

// An app that is alive but not confirmed ready, through an in-process code-hub
// with a short readiness limit. `gate` is the file a gated fake app waits for.
// With `container`, ALT_LOOPBACK stands in for the bridge address, as in
// bridgeFallback.test.mjs.
async function boot(t, projects, { container = false, beforeInit } = {}) {
  process.env.CODEHUB_CLOUDFLARED_BIN = fakeCloudflaredBin;
  process.env.CODEHUB_TAILSCALE_BIN = fakeTailscaleBin;
  if (container) {
    _setEnvironmentProbe(() => 'container');
    _setLocalIPv4sProbe(() => [ALT_LOOPBACK]);
    _setBridgeProbe((ips) => ips[0] ?? null);
  }
  runner._setReadyTiming({ limitMs: 300, lateMs: 30 });
  const root = await mkRoot({ bridgeFallback: container });
  const gate = path.join(root, '.gate');
  const made = projects(gate);
  for (const [id, manifest] of Object.entries(made)) await mkProject(root, id, manifest);
  await beforeInit?.(root);
  await appManager.init();
  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(async () => {
    for (const id of Object.keys(made)) await appManager.stop(id).catch(() => {});
    bridgeForward.reset();
    runner._setReadyTiming();
    _setEnvironmentProbe(null);
    _setLocalIPv4sProbe(null);
    _setBridgeProbe(null);
    server.close();
    await rmRoot(root);
  });
  return { root, gate, base: `http://127.0.0.1:${server.address().port}` };
}

const j = async (base, method, p, body) => {
  const r = await fetch(base + p, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json() };
};
const listed = async (base, id = 'app') => (await j(base, 'GET', '/api/apps')).body.apps.find((a) => a.id === id);

async function startAndSettle(base, id = 'app') {
  const res = await j(base, 'POST', `/api/apps/${id}/start`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const settled = await j(base, 'GET', `/api/apps/${id}/settled`);
  assert.equal(settled.body.settled, true);
  return res.body;
}

// Invariant: a slow app is listed as unconfirmed with its reason, port and
// URLs, never as crashed; Start refuses it as running, and Stop ends it.
test('an unconfirmed app is listed as live: reason, port and URLs; Start refused; Stop ends it', async (t) => {
  const { base } = await boot(t, (gate) => ({ app: { start: fakeAppCmd('gated', gate) } }));
  const started = await startAndSettle(base);
  const app = await listed(base);
  assert.equal(app.status, 'unconfirmed');
  assert.equal(app.startingForMs, null);
  assert.equal(app.error, `nothing is listening on port ${started.port} after 0.3s`);
  assert.equal(app.port, started.port);
  assert.ok(app.urls.includes(`http://localhost:${started.port}`));
  assert.deepEqual(app.routes[0].urls, app.urls);

  const again = await j(base, 'POST', '/api/apps/app/start');
  assert.equal(again.status, 409);
  assert.match(again.body.error, /already running/);

  assert.equal((await j(base, 'POST', '/api/apps/app/stop')).status, 200);
  await waitFor(() => !pidAlive(started.pid));
  assert.equal((await listed(base)).status, 'stopped');
});

// Invariant: startingForMs is the start's age in whole ms, growing while the app reads `starting`, and null in
// every other status.
test('startingForMs grows while starting and is null before and after', { skip: FIXED_PORT_SKIP }, async (t) => {
  const port = await nonEphemeralPort(t);
  const { base, gate } = await boot(t, (g) => ({ app: { start: fakeAppCmd('gated', g), port } }));
  runner._setReadyTiming(); // the gate, not the limit, ends this start
  assert.equal((await listed(base)).startingForMs, null);
  assert.equal((await j(base, 'POST', '/api/apps/app/start')).status, 200);
  const first = await listed(base);
  assert.equal(first.status, 'starting');
  assert.ok(Number.isInteger(first.startingForMs) && first.startingForMs > 0, String(first.startingForMs));
  await waitFor(async () => (await listed(base)).startingForMs > first.startingForMs);
  await fs.writeFile(gate, 'go');
  await j(base, 'GET', '/api/apps/app/settled?until=started');
  const up = await listed(base);
  assert.equal(up.status, 'ready');
  assert.equal(up.startingForMs, null);
  await j(base, 'POST', '/api/apps/app/stop');
  assert.equal((await listed(base)).startingForMs, null);
});

// Invariant: each start is aged from its own request, not from an earlier one's.
test('startingForMs starts over with the next start', { skip: FIXED_PORT_SKIP }, async (t) => {
  const port = await nonEphemeralPort(t);
  const { base } = await boot(t, (g) => ({ app: { start: fakeAppCmd('gated', g), port } }));
  runner._setReadyTiming();
  const first = (await j(base, 'POST', '/api/apps/app/start')).body;
  assert.equal((await listed(base)).status, 'starting');
  await j(base, 'POST', '/api/apps/app/stop');
  await waitFor(() => !pidAlive(first.pid));
  const asked = performance.now();
  assert.equal((await j(base, 'POST', '/api/apps/app/start')).status, 200);
  const { status, startingForMs } = await listed(base);
  assert.equal(status, 'starting');
  assert.ok(startingForMs <= Math.ceil(performance.now() - asked), String(startingForMs));
});

// Invariant: an unconfirmed app can be shared by hand.
test('a manual share of an unconfirmed app works', async (t) => {
  const { base } = await boot(t, () => ({ app: { start: fakeAppCmd(), readyWhen: 'NEVER' } }));
  await startAndSettle(base);
  const res = await j(base, 'POST', '/api/apps/app/share', { mode: 'tunnel' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal((await listed(base)).tunnel.kind, 'tunnel');
});

// Invariant: an app left unconfirmed is not auto-shared, then or when it turns
// ready later: no public link opens long after the start.
test('auto-share records the failure and starts no tunnel, after late readiness too', async (t) => {
  const { base, gate } = await boot(t, (g) => ({ app: { start: fakeAppCmd('gated', g) } }));
  assert.equal((await j(base, 'PUT', '/api/apps/app/settings', { autoShare: { mode: 'tunnel' } })).status, 200);
  await startAndSettle(base);
  const before = await listed(base);
  assert.equal(before.autoShareError, 'app was not confirmed ready — not shared');
  assert.equal(before.tunnel, null);

  await fs.writeFile(gate, 'go');
  await waitFor(async () => (await listed(base)).status === 'ready');
  const after = await listed(base);
  assert.equal(after.error, null);
  assert.equal(after.tunnel, null);
  assert.equal(after.autoShareStatus, 'failed');
});

const holdsBridge = async (port) => (await listeningAddrs(process.pid)).has(`${ALT_LOOPBACK}:${port}`);
const canForward = async () => process.platform === 'linux' && existsSync(`/proc/${process.pid}/net/tcp`) && altLoopbackBindable();

// Invariant: no forwarder takes the bridge address while nothing listens, so a
// slow app binding every address still can, and becomes ready.
test('a slow 0.0.0.0 app is not forwarded while unbound, then binds and turns ready', { skip: FIXED_PORT_SKIP }, async (t) => {
  if (!(await canForward())) return t.skip('no bindable loopback alias, or /proc is unavailable');
  const fixed = await nonEphemeralPort(t); // nothing else may listen on it before the gate opens
  const { base, gate } = await boot(t, (g) => ({ app: { start: fakeAppCmd('gatedwildcard', g), port: fixed } }), { container: true });
  const { port } = await startAndSettle(base);
  assert.equal((await listed(base)).status, 'unconfirmed');
  assert.equal(await holdsBridge(port), false);
  await fs.writeFile(gate, 'go');
  await waitFor(async () => (await listed(base)).status === 'ready');
});

// Invariant: an unconfirmed app whose port answers is reachable at the bridge
// address, so Open works from outside the container.
test('a listening unconfirmed app gets its forwarder', async (t) => {
  if (!(await canForward())) return t.skip('no bindable loopback alias, or /proc is unavailable');
  const { base } = await boot(t, () => ({ app: { start: fakeAppCmd(), readyWhen: 'NEVER' } }), { container: true });
  const { port } = await startAndSettle(base);
  const app = await listed(base);
  assert.equal(app.status, 'unconfirmed');
  assert.equal(app.urls[0], `http://${ALT_LOOPBACK}:${port}`);
  assert.equal(await holdsBridge(port), true);
  const status = await new Promise((resolve, reject) => {
    http.get({ host: ALT_LOOPBACK, port, path: '/', agent: false }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  assert.equal(status, 200);
});

// Invariant: an app that binds only after the limit becomes reachable from
// outside the container: the forwarder opens without a further action.
test('a slow loopback app gets its forwarder once it binds after the limit', async (t) => {
  if (!(await canForward())) return t.skip('no bindable loopback alias, or /proc is unavailable');
  const { base, gate } = await boot(t, (g) => ({ app: { start: fakeAppCmd('gated', g) } }), { container: true });
  const { port } = await startAndSettle(base);
  assert.equal((await listed(base)).status, 'unconfirmed');
  assert.equal(await holdsBridge(port), false);
  await fs.writeFile(gate, 'go');
  await waitFor(async () => (await listed(base)).status === 'ready');
  await waitFor(() => holdsBridge(port));
});

// Invariant: a readiness check that fails does not hide a listening app: it is
// still forwarded.
test('an app whose readiness check failed is forwarded when its port is open', async (t) => {
  if (!(await canForward())) return t.skip('no bindable loopback alias, or /proc is unavailable');
  const { base } = await boot(t, () => ({ app: { start: fakeAppCmd('backtrack'), readyWhen: '(a|a)+$' } }), { container: true });
  runner._setReadyTiming(); // the check fails long before the real limit
  const { port } = await startAndSettle(base);
  const app = await listed(base);
  assert.equal(app.status, 'unconfirmed');
  assert.match(app.error, /deadline/);
  await waitFor(() => holdsBridge(port));
});

// Invariant: an app adopted after a restart reads running: the new hub has no
// handle to check it with.
test('an app adopted at init reads running', async (t) => {
  const child = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
  t.after(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } });
  const { base } = await boot(t, () => ({ adopted: { start: fakeAppCmd() } }), {
    beforeInit: async (root) => {
      await fs.mkdir(storeRoot(), { recursive: true });
      await fs.writeFile(path.join(storeRoot(), 'state.json'), JSON.stringify({ apps: { adopted: {
        id: 'adopted', project: 'adopted', path: path.join(root, 'adopted'), isWorktree: false, branch: null,
        pid: child.pid, pgid: child.pid, port: 39123, startedSha: null, startedAt: new Date().toISOString(), tunnel: null,
      } } }));
    },
  });
  const app = await listed(base, 'adopted');
  assert.equal(app.status, 'running');
  assert.equal(app.error, null);
});
