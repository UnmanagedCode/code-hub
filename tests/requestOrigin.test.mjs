// Pins which writes the API takes from a browser: another website's page gets a
// 403 before anything runs, directly and through a share's auth proxy.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { createServer } from '../server.js';
import * as appManager from '../src/appManager.js';
import { startAuthProxy } from '../src/authproxy.js';
import { mkRoot, rmRoot, mkProject, fakeAppCmd, fakeCloudflaredBin, fakeTailscaleBin, resetConductorOverlay } from './helpers.mjs';

process.env.CODEHUB_CLOUDFLARED_BIN = fakeCloudflaredBin;
process.env.CODEHUB_TAILSCALE_BIN = fakeTailscaleBin;
// Standalone unless a test embeds itself, whatever environment the run inherits.
resetConductorOverlay();

// `dump` is a file the app writes as soon as it is spawned.
async function boot(t) {
  const root = await mkRoot();
  const dump = path.join(root, '.spawned');
  await mkProject(root, 'app', { start: fakeAppCmd('envdump', dump) });
  await appManager.init();
  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(async () => {
    await appManager.stop('app').catch(() => {});
    server.close();
    await rmRoot(root);
  });
  const spawned = () => fs.access(dump).then(() => true, () => false);
  return { port: server.address().port, spawned };
}

// fetch() sets neither Host nor Origin freely, so the request is sent raw.
function send(port, method, p, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, agent: false }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: res.headers['content-type']?.includes('json') ? JSON.parse(text) : text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

const WRITES = [
  ['POST', '/api/apps/app/start'], ['POST', '/api/apps/app/stop'], ['POST', '/api/apps/app/restart'],
  ['POST', '/api/apps/app/reach'], ['PUT', '/api/apps/app/open-via'],
  ['POST', '/api/apps/app/share'], ['DELETE', '/api/apps/app/share'],
  ['PATCH', '/api/apps/app/share/credentials'], ['PATCH', '/api/apps/app/share/auth'],
  ['PUT', '/api/apps/app/settings'], ['DELETE', '/api/apps/app/settings'],
  ['PUT', '/api/apps/app/pin'], ['DELETE', '/api/apps/app/pin'], ['POST', '/api/apps/app/pin/move'],
  ['PUT', '/api/hub-settings'], ['POST', '/api/mcp'],
];

// Invariant: every write route refuses a page of another origin with 403 {error}, and nothing is spawned.
test('a foreign Origin gets 403 on every write route, and nothing starts', async (t) => {
  const { port, spawned } = await boot(t);
  for (const [method, p] of WRITES) {
    const r = await send(port, method, p, { origin: 'https://evil.example' });
    assert.equal(r.status, 403, `${method} ${p}`);
    assert.equal(typeof r.body.error, 'string', `${method} ${p}`);
  }
  const { apps, pins } = await appManager.list();
  assert.equal(apps[0].status, 'stopped');
  assert.deepEqual(pins, []);
  assert.equal(await spawned(), false);
});

// Invariant: the write routes above are all of them, so a new one can't miss the check above.
test('the write routes tested are every write route there is', async () => {
  const { buildRoutes } = await import('../src/routes.js');
  const found = buildRoutes().stack.filter((l) => l.route).flatMap((l) => Object.keys(l.route.methods).map((m) => `${m.toUpperCase()} /api${l.route.path.replace(':id', 'app')}`));
  assert.deepEqual(found.filter((r) => !r.startsWith('GET ')).sort(), WRITES.map((w) => w.join(' ')).sort());
});

// Invariant: Origin counts only when it is an exact http(s) origin with Host's own host and port.
test('null, malformed and near-miss Origins are refused; the hub\'s own and none pass', async (t) => {
  const { port } = await boot(t);
  const own = `127.0.0.1:${port}`;
  const status = async (headers) => (await send(port, 'PUT', '/api/apps/app/pin', headers)).status;
  for (const origin of ['null', '', 'nonsense', `http://${own}/`, `http://${own}/x`, `http://u@${own}`, `ftp://${own}`, `file://${own}`,
    'http://127.0.0.1', `http://127.0.0.1:${port + 1}`, `http://localhost:${port}`, `http://${own}.evil.example`, `http://${own}, http://${own}`]) {
    assert.equal(await status({ origin }), 403, JSON.stringify(origin));
  }
  assert.equal(await status({}), 200);
  assert.equal(await status({ origin: `http://${own}` }), 200);
  // A TLS terminator in front of the hub leaves Host without a port.
  assert.equal(await status({ host: 'hub.example', origin: 'https://hub.example' }), 200);
  assert.equal(await status({ host: 'hub.example:443', origin: 'https://hub.example' }), 200);
  assert.equal(await status({ host: 'hub.example:80', origin: 'http://hub.example' }), 200);
  assert.equal(await status({ host: 'HUB.example', origin: 'https://hub.example' }), 200);
  assert.equal(await status({ host: 'hub.example:80', origin: 'https://hub.example' }), 403);
  assert.equal(await status({ host: 'hub.example/x', origin: 'https://hub.example' }), 403);
});

// Invariant: reading is open to any origin: the browser itself keeps the answer from a foreign page.
test('a GET with a foreign Origin is answered', async (t) => {
  const { port } = await boot(t);
  assert.equal((await send(port, 'GET', '/api/apps', { origin: 'https://evil.example' })).status, 200);
});

// Invariant: without an Origin (a worker, MCP, curl) a start works.
test('a start without an Origin runs the app', async (t) => {
  const { port, spawned } = await boot(t);
  assert.equal((await send(port, 'POST', '/api/apps/app/start')).status, 200);
  assert.equal(await spawned(), true);
});

// Invariant: through a share of the hub, the share's own page can write and another website's page can not.
test('through the auth proxy the share\'s own page passes and a foreign one is refused', async (t) => {
  const { port } = await boot(t);
  const proxy = await startAuthProxy(() => port, { username: 'u', password: 'p' });
  t.after(() => proxy.close());
  const authorization = `Basic ${Buffer.from('u:p').toString('base64')}`;
  const via = (origin, host) => send(proxy.port, 'PUT', '/api/apps/app/pin', { authorization, origin, host });
  assert.equal((await via('https://x.trycloudflare.com', 'x.trycloudflare.com')).status, 200);
  assert.equal((await via(`http://127.0.0.1:${proxy.port}`, `127.0.0.1:${proxy.port}`)).status, 200);
  assert.equal((await via('https://evil.example', 'x.trycloudflare.com')).status, 403);
});
