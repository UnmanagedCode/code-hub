// Pins opening an app from another device: what the listing tells the device
// whose page asks, and what POST …/reach starts, shares, remembers or refuses
// for it. The page's address is the request's Host header.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { createServer } from '../server.js';
import * as appManager from '../src/appManager.js';
import * as appSettings from '../src/appSettings.js';
import * as runner from '../src/runner.js';
import { _setLinkCheck, linkAnswers } from '../src/linkCheck.js';
import { _setLocalIPv4sProbe } from '../src/net.js';
import { callTool } from './mcpClient.mjs';
import {
  mkRoot, rmRoot, mkProject, mkWorktree, waitFor, pidAlive, fakeAppCmd, fakeCloudflaredBin, fakeTailscaleBin,
  ALT_LOOPBACK, altLoopbackBindable, nonEphemeralPort, FIXED_PORT_SKIP, tailscaleEvents, funnelEvents,
} from './helpers.mjs';

const FAR = 'phone.example';

async function boot(t, projects = { app: {} }) {
  process.env.CODEHUB_CLOUDFLARED_BIN = fakeCloudflaredBin;
  process.env.CODEHUB_TAILSCALE_BIN = fakeTailscaleBin;
  const root = await mkRoot();
  for (const [name, manifest] of Object.entries(projects)) await mkProject(root, name, { start: fakeAppCmd(), ...manifest });
  await appManager.init();
  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  t.after(async () => {
    for (const { id } of (await appManager.list()).apps) await appManager.stop(id).catch(() => {});
    _setLinkCheck(async () => true);
    _setLocalIPv4sProbe(null);
    server.close();
    await rmRoot(root);
  });
  /** A request of a page opened at `host`. */
  const send = (method, p, body, host = FAR) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { host, ...(body ? { 'content-type': 'application/json' } : {}) }, agent: false }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });
  const url = (id, what) => `/api/apps/${encodeURIComponent(id)}/${what}`;
  const settled = (id = 'app') => send('GET', url(id, 'settled'));
  const h = {
    root, port, send, url, settled, base: `http://127.0.0.1:${port}`,
    app: async (id = 'app', host) => (await send('GET', '/api/apps', undefined, host)).body.apps.find((a) => a.id === id),
    reach: (body, id = 'app', host) => send('POST', url(id, 'reach'), body ?? {}, host),
    /** Reach, and wait for it to be over: the app as listed then. */
    reached: async (body, id = 'app', host) => {
      const r = await h.reach(body, id, host);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      await settled(id);
      return h.app(id, host);
    },
    started: async (id = 'app') => {
      assert.equal((await send('POST', url(id, 'start'))).status, 200);
      await settled(id);
    },
    remember: async (mode, id = 'app') => assert.equal((await send('PUT', url(id, 'open-via'), { mode })).status, 200),
    stored: async (project = 'app') => appSettings.openViaOf((await appSettings.readAll())[project]),
  };
  return h;
}
const quiet = (t) => t.mock.method(console, 'error', () => {});
const env = (t, vars) => {
  Object.assign(process.env, vars);
  t.after(() => { for (const k of Object.keys(vars)) delete process.env[k]; });
};
const asks = (r) => { assert.equal(r.status, 409, JSON.stringify(r.body)); assert.equal(r.body.code, 'ASK'); assert.ok(r.body.error); };

// Invariant: a page at one of code-hub's own addresses is told "unknown" until the app is up, then what a connection there says.
test('a page at an own IPv4: a wildcard app is direct, a localhost-only one is not', async (t) => {
  if (!(await altLoopbackBindable())) { t.skip(`${ALT_LOOPBACK} is not bindable here`); return; }
  const h = await boot(t, { wide: { start: fakeAppCmd('wildcard') }, narrow: {} });
  _setLocalIPv4sProbe(() => [ALT_LOOPBACK]);
  const direct = async (id) => (await h.app(id, `${ALT_LOOPBACK}:7000`)).here.direct;
  assert.deepEqual([await direct('wide'), await direct('narrow')], ['unknown', 'unknown']);
  await h.started('wide');
  await h.started('narrow');
  assert.deepEqual([await direct('wide'), await direct('narrow')], ['yes', 'no']);
  assert.equal((await h.app('narrow', 'localhost:7000')).here.direct, 'yes');
  assert.equal((await h.app('wide')).here.direct, 'no');
});

// Invariant: one request starts the app, remembers the choice and shares it; the device that asked needn't stay.
test('one reach starts, remembers and shares, also when its connection drops at once', async (t) => {
  const h = await boot(t);
  const before = await h.app();
  assert.deepEqual([before.here.direct, before.here.link, before.here.openVia], ['no', 'no', null]);
  await new Promise((resolve) => {
    const body = JSON.stringify({ mode: 'tunnel' });
    const req = http.request({ host: '127.0.0.1', port: h.port, method: 'POST', path: h.url('app', 'reach'), headers: { host: FAR, 'content-type': 'application/json', 'content-length': body.length }, agent: false });
    req.on('error', () => {});
    req.on('close', resolve);
    req.end(body, () => req.destroy());
  });
  await waitFor(async () => (await h.app()).here.link === 'yes');
  const app = await h.app();
  assert.equal(app.tunnel.kind, 'tunnel');
  assert.deepEqual(app.here.openVia, { mode: 'tunnel' });
});

// Invariant: the first listing that shows the app up already says that its link is on its way, and a repeated tap changes nothing.
test('the link is "wait" from the start until it is made', async (t) => {
  const h = await boot(t);
  const gate = path.join(h.root, 'gate');
  env(t, { FAKE_CLOUDFLARED_GATE: gate });
  await h.remember('tunnel');
  assert.equal((await h.reach()).status, 200);
  await h.send('GET', `${h.url('app', 'settled')}?until=started`);
  assert.deepEqual([(await h.app()).status, (await h.app()).here.link], ['ready', 'wait']);
  assert.equal((await h.reach()).status, 200);
  await fs.writeFile(gate, '');
  await h.settled();
  assert.equal((await h.app()).here.link, 'yes');
});

// Invariant: an app that the device turns out to reach by itself is not shared; one it doesn't is.
test('an app that is reachable once it is up gets no share', async (t) => {
  if (!(await altLoopbackBindable())) { t.skip(`${ALT_LOOPBACK} is not bindable here`); return; }
  const h = await boot(t, { wide: { start: fakeAppCmd('wildcard') }, narrow: {} });
  _setLocalIPv4sProbe(() => [ALT_LOOPBACK]);
  assert.equal((await h.reached({ mode: 'tunnel' }, 'wide', ALT_LOOPBACK)).tunnel, null);
  assert.equal((await h.reached({ mode: 'tunnel' }, 'narrow', ALT_LOOPBACK)).tunnel?.kind, 'tunnel');
});

// Invariant: a worktree goes by its project's answer, a public one too, and answers for it, main checkout listed or not.
test('a worktree uses and changes its project\'s answer', async (t) => {
  const h = await boot(t);
  await mkWorktree(h.root, 'app', 'wt', { start: fakeAppCmd() });
  await mkWorktree(h.root, 'gone', 'wt', { start: fakeAppCmd() });
  await h.remember('tunnel');
  assert.equal((await h.reached({}, 'app:wt')).tunnel?.kind, 'tunnel');
  asks(await h.reach({}, 'gone:wt'));
  assert.equal((await h.reached({ mode: 'tunnel' }, 'gone:wt')).tunnel?.kind, 'tunnel');
  assert.deepEqual(await h.stored('gone'), { mode: 'tunnel' });
  await h.remember(null, 'gone:wt');
  assert.equal(await h.stored('gone'), null);
});

// Invariant: a remembered way is used without naming it, also by a worktree whose main checkout isn't listed.
test('a worktree of an unlisted project uses the remembered way', async (t) => {
  const h = await boot(t);
  await mkWorktree(h.root, 'gone', 'wt', { start: fakeAppCmd() });
  await h.remember('tunnel', 'gone:wt');
  assert.equal((await h.reached({}, 'gone:wt')).tunnel?.kind, 'tunnel');
});

// Invariant: the answer is used only for a device that needs it: no other way to start an app shares it.
test('a plain start, an MCP start and an auto-start don\'t use the answer', async (t) => {
  const h = await boot(t);
  await h.remember('tunnel');
  const unshared = async () => {
    await h.settled();
    assert.equal((await h.app()).tunnel, null);
    await h.send('POST', h.url('app', 'stop'));
  };
  await h.started();
  await unshared();
  assert.equal((await callTool(h.base, 'start_app', { id: 'app' })).body.error, undefined);
  await unshared();
  await h.send('PUT', h.url('app', 'settings'), { autoStart: true });
  assert.deepEqual((await appManager.autoStartAll()).started, ['app']);
  await unshared();
});

// Invariant: with no answer, or a way that can't work now, nothing is started or remembered, and the reply says why.
test('no usable way: ASK, nothing started, the answer unchanged', async (t) => {
  const h = await boot(t);
  asks(await h.reach());
  asks(await h.reach({ mode: 'lan' })); // this page isn't on the network
  assert.equal(await h.stored(), null);
  await h.remember('tailscale');
  env(t, { FAKE_TAILSCALE_MODE: 'logged-out' });
  const refused = await h.reach();
  asks(refused);
  assert.equal(refused.body.error, (await h.app()).here.ways.find((w) => w.mode === 'tailscale').problem);
  assert.deepEqual(await h.stored(), { mode: 'tailscale' });
  assert.equal((await h.app()).status, 'stopped');
  assert.equal((await h.reach({ mode: 'pigeon' })).status, 400);
  assert.equal((await h.reach({ mode: 'tunnel' }, 'nope')).status, 404);
});

// Invariant: of two choices at once one is used and the other is asked about again, whether the app is up or down: one
// start, one link, and the way that made it remembered.
for (const up of [true, false]) {
  test(`two choices at once, the app ${up ? 'up' : 'down'}: one is used`, async (t) => {
    const h = await boot(t);
    if (up) await h.started();
    const modes = ['tunnel', 'tailscale'];
    const results = await Promise.allSettled(modes.map((mode) => appManager.reach('app', { mode }, { pageHost: FAR })));
    const used = results.findIndex((r) => r.status === 'fulfilled');
    const other = results[1 - used];
    assert.equal(other?.reason?.code, 'ASK');
    await h.settled();
    assert.equal((await h.app()).tunnel.kind, modes[used]);
    assert.equal((await h.stored()).mode, modes[used]);
  });
}

// Invariant: a choice whose start is refused is not remembered, so the next tap asks again.
test('a refused start remembers nothing', async (t) => {
  const h = await boot(t);
  const manifest = path.join(h.root, 'app', '.hub.json');
  const holder = net.createServer();
  await new Promise((r) => holder.listen(0, '0.0.0.0', r));
  t.after(() => holder.close());
  for (const [body, status] of [
    ['not json', 400],
    [JSON.stringify({ start: fakeAppCmd(), port: holder.address().port }), 409],
  ]) {
    await fs.writeFile(manifest, body);
    const refused = await h.reach({ mode: 'tunnel' });
    assert.equal(refused.status, status, JSON.stringify(refused.body));
    assert.notEqual(refused.body.code, 'ASK');
    assert.equal(await h.stored(), null);
    assert.equal((await h.app()).status, 'stopped');
  }
});

// Invariant: a start for a choice waits for it to be stored: where it can't be, nothing is started.
test('a choice that can\'t be stored starts nothing', async (t) => {
  const h = await boot(t);
  quiet(t);
  const { rename } = fs;
  t.mock.method(fs, 'rename', async (from, to) => {
    if (path.basename(to) === 'app-settings.json') throw new Error('disk full');
    return rename(from, to);
  });
  const refused = await h.reach({ mode: 'tunnel' });
  assert.equal(refused.status, 500);
  assert.equal(appManager._record('app'), undefined);
  assert.equal((await h.app()).status, 'stopped');
});

// Invariant: only a choice made just now ends a link that others may be using.
test('a remembered answer never ends an existing link; an explicit choice does', async (t) => {
  const h = await boot(t);
  await h.started();
  const lan = (await h.send('POST', h.url('app', 'share'), { mode: 'lan', tls: false })).body;
  await h.remember('tunnel');
  assert.equal((await h.app()).here.link, 'no');
  asks(await h.reach());
  assert.equal((await h.app()).tunnel.url, lan.url);
  assert.equal((await h.reached({ mode: 'tunnel', ends: lan.url })).tunnel.kind, 'tunnel');
});

// Invariant: a choice ends only the link that its question named; any other makes the server ask, and changes nothing.
test('a choice that would end a link it didn\'t name: ASK', async (t) => {
  const h = await boot(t);
  const first = (await h.reached({ mode: 'tunnel' })).tunnel.url;
  for (const ends of [undefined, null, 'https://older.trycloudflare.com']) {
    const refused = await h.reach({ mode: 'tailscale', ends });
    asks(refused);
    assert.ok(refused.body.error.includes(first));
  }
  assert.equal((await h.app()).tunnel.url, first);
  assert.deepEqual(await h.stored(), { mode: 'tunnel' });
  assert.equal((await h.reached({ mode: 'tailscale', ends: first })).tunnel.kind, 'tailscale');
  assert.equal((await h.reach({ mode: 'tunnel', ends: 7 })).status, 400);
});

// Invariant: a choice made while the app is being started, or its link made, for someone else is refused as a question and not remembered.
test('a choice while another start or share runs: ASK, not remembered', async (t) => {
  const h = await boot(t);
  await h.started();
  let release, arrive;
  const gap = new Promise((r) => { arrive = r; });
  const held = new Promise((r) => { release = r; });
  runner._setWaitGone(async (pgid) => { await waitFor(() => !runner.groupAlive(pgid)); arrive(); await held; return true; });
  const restarting = h.send('POST', h.url('app', 'restart'));
  try {
    await gap;
    asks(await h.reach({ mode: 'tailscale' }));
    assert.equal(await h.stored(), null);
  } finally {
    release();
    runner._setWaitGone(null);
  }
  assert.equal((await restarting).status, 200);
  await h.settled();
  assert.equal((await h.app()).tunnel, null);

  const gate = path.join(h.root, 'gate');
  env(t, { FAKE_CLOUDFLARED_GATE: gate });
  await h.reach({ mode: 'tunnel' });
  assert.equal((await h.app()).here.link, 'wait');
  asks(await h.reach({ mode: 'tailscale' }));
  assert.deepEqual(await h.stored(), { mode: 'tunnel' });
  await fs.writeFile(gate, '');
  await h.settled();
  assert.equal((await h.app()).tunnel.kind, 'tunnel');
});

// Invariant: a stopped app's kept link is taken over by an explicit choice in the start itself.
test('a choice replaces the kept link of an app that is down', async (t) => {
  const h = await boot(t);
  await h.started();
  await h.send('POST', h.url('app', 'share'), { mode: 'lan', tls: false });
  process.kill(-(appManager._record('app').pgid), 'SIGKILL');
  await waitFor(async () => (await h.app()).status === 'crashed');
  asks(await h.reach());
  const app = await h.reached({ mode: 'tunnel', ends: (await h.app()).tunnel.url });
  assert.deepEqual([app.status, app.tunnel.kind, app.here.link], ['ready', 'tunnel', 'yes']);
});

// Invariant: a main checkout gets its own Funnel port back when it is free, else a free one; with none free it asks.
test('Tailscale: the own port first, else a free one, ASK when there is none', async (t) => {
  const h = await boot(t, { app: {}, b: {}, c: {}, d: {} });
  const share = async (id, funnelPort) => { await h.started(id); assert.equal((await h.send('POST', h.url(id, 'share'), { mode: 'tailscale', funnelPort })).status, 200); };
  await share('b', 443);
  assert.equal((await h.reached({ mode: 'tailscale' })).tunnel.funnelPort, 8443);
  assert.deepEqual(await h.stored(), { mode: 'tailscale', funnelPort: 8443 });
  await h.send('POST', h.url('app', 'stop'));
  await h.send('POST', h.url('b', 'stop'));
  assert.equal((await h.reached()).tunnel.funnelPort, 8443);
  await h.send('POST', h.url('app', 'stop'));
  await share('c', 8443);
  assert.equal((await h.reached()).tunnel.funnelPort, 443);
  assert.deepEqual(await h.stored(), { mode: 'tailscale', funnelPort: 8443 });
  await h.send('POST', h.url('app', 'stop'));
  await share('b', 443);
  await share('d', 10000);
  asks(await h.reach());
  assert.equal((await h.app()).status, 'stopped');
});

// Invariant: choosing the way that is remembered already keeps the project's Funnel port.
test('Tailscale chosen again keeps the stored port', async (t) => {
  const h = await boot(t);
  await h.reached({ mode: 'tailscale' });
  const own = await h.stored();
  assert.equal(own.funnelPort, 443);
  await h.remember('tailscale');
  assert.deepEqual(await h.stored(), own);
  await h.send('POST', h.url('app', 'stop'));
  await h.reached({ mode: 'tailscale' });
  assert.deepEqual(await h.stored(), own);
});

// Invariant: apps shared at the same moment each get a port of their own while there are free ones.
test('Tailscale: apps shared at once take different ports', async (t) => {
  const h = await boot(t, { a: {}, b: {}, c: {} });
  const ids = ['a', 'b', 'c'];
  await Promise.all(ids.map((id) => h.started(id)));
  const apps = await Promise.all(ids.map((id) => h.reached({ mode: 'tailscale' }, id)));
  assert.deepEqual(apps.map((a) => a.tunnel?.funnelPort).sort((x, y) => x - y), [443, 8443, 10000]);
});

// Invariant: a worktree leaves the project's own Funnel port free while another one is, and isn't remembered for it.
test('Tailscale: a worktree takes the project\'s port last', async (t) => {
  const h = await boot(t);
  await mkWorktree(h.root, 'app', 'wt', { start: fakeAppCmd() });
  await h.reached({ mode: 'tailscale' });
  await h.send('POST', h.url('app', 'stop'));
  assert.equal((await h.reached({}, 'app:wt')).tunnel.funnelPort, 8443);
  assert.deepEqual(await h.stored(), { mode: 'tailscale', funnelPort: 443 });
});

// Invariant: a Stop while the app starts or its link is made leaves neither a share nor a child process behind.
test('Stop during the start or the share leaves nothing', async (t) => {
  quiet(t);
  const h = await boot(t, { app: {}, slow: { start: fakeAppCmd('gated', '/nonexistent/marker') } });
  const log = path.join(h.root, 'funnels.log');
  env(t, { FAKE_TAILSCALE_GATE: path.join(h.root, 'never'), FAKE_TAILSCALE_ARGV_LOG: log });
  const funnels = async () => funnelEvents(await tailscaleEvents(log), 'invoke');

  await h.reach({ mode: 'tailscale' }, 'slow');
  await h.send('POST', h.url('slow', 'stop'));
  await h.settled('slow');
  assert.deepEqual(await funnels(), []);

  await h.reach({ mode: 'tailscale' });
  await waitFor(async () => (await funnels()).length === 1);
  await h.send('POST', h.url('app', 'stop'));
  await fs.writeFile(process.env.FAKE_TAILSCALE_GATE, '');
  const [{ pid }] = await funnels();
  await waitFor(() => !pidAlive(pid));
  for (const id of ['app', 'slow']) {
    const app = await h.app(id);
    assert.deepEqual([app.status, app.tunnel, app.here.link], ['stopped', null, 'no'], id);
  }
  assert.ok((await h.send('GET', '/api/apps')).body.funnelPorts.every((p) => p.holder === null));
});

// Invariant: a cloudflared link is "wait" while it is checked and opens here afterwards, whatever the check found; one that wasn't seen to
// answer is marked, and neither a tap nor a restart checks or replaces it.
for (const answers of [true, false]) {
  test(`a cloudflared link once its check is over, ${answers ? 'answered' : 'not answered'}`, async (t) => {
    const h = await boot(t);
    const checks = [];
    _setLinkCheck((url) => new Promise((answer) => { checks.push({ url, answer }); }));
    const is = async () => { const { here, tunnel } = await h.app(); return [here.link, here.linkUnsure, here.linkError, tunnel.url]; };
    await h.reach({ mode: 'tunnel' });
    await waitFor(() => checks.length === 1);
    const { url, answer } = checks[0];
    assert.deepEqual(await is(), ['wait', false, null, url]);
    answer(answers);
    await h.settled();
    const over = ['yes', !answers, null, url];
    assert.deepEqual(await is(), over);
    await h.reach();
    assert.deepEqual(await is(), over);
    await h.send('POST', h.url('app', 'restart'));
    await h.settled();
    assert.deepEqual(await is(), over);
    assert.equal(checks.length, 1);
  });
}

// Invariant: with the real check, a name that never appears, or one that Cloudflare answers without a tunnel, only delays the link; the hub's
// log says once why, without the link's address or login.
for (const [what, outside, why] of [
  ['a name that never appears', { ask: async (_, name) => { throw Object.assign(new Error(`queryA ENOTFOUND ${name}`), { code: 'ENOTFOUND' }); } }, /ENOTFOUND/],
  ['a name that answers 530', { ask: async () => ['192.0.2.80'], request: async () => ({ status: 530 }) }, /\b530\b/],
]) {
  test(`${what}: the link is offered all the same`, async (t) => {
    const h = await boot(t);
    const errors = t.mock.method(console, 'error', () => {});
    _setLinkCheck((url, o) => linkAnswers(url, { ...o, pauseMs: 1, limitMs: 100, servers: async () => ['192.0.2.53'], ...outside }));
    const { here, tunnel } = await h.reached({ mode: 'tunnel' });
    assert.deepEqual([here.link, here.linkUnsure], ['yes', true]);
    const logged = errors.mock.calls.map((c) => c.arguments.join(' ')).filter((l) => l.startsWith('[linkCheck]'));
    assert.equal(logged.length, 1);
    assert.match(logged[0], why);
    const { hostname } = new URL(tunnel.url);
    for (const secret of [hostname, tunnel.password, new URL(tunnel.links[0].openUrl).searchParams.get('__hubauth')]) assert.ok(secret && !logged[0].includes(secret));
  });
}

// Invariant: a settle wait covers the check of a link, one shared by hand too; Stop ends the check, and with it the wait.
for (const [how, share] of [['a reach', (h) => h.reach({ mode: 'tunnel' })], ['a manual share', (h) => h.send('POST', h.url('app', 'share'), { mode: 'tunnel' })]]) {
  test(`/settled waits for the link check after ${how}, and Stop aborts it`, async (t) => {
    const h = await boot(t);
    let signal;
    _setLinkCheck((_, o) => { signal = o.signal; return new Promise(() => {}); });
    await h.started();
    await share(h);
    await waitFor(() => signal);
    let over = false;
    const wait = h.settled().then((r) => { over = true; return r; });
    await h.app();
    await h.app();
    assert.deepEqual([over, signal.aborted, (await h.app()).here.link], [false, false, 'wait']);
    await h.send('POST', h.url('app', 'stop'));
    assert.equal(signal.aborted, true);
    assert.equal((await wait).body.settled, true);
  });
}

// Invariant: a link whose cloudflared died is gone from the next listing, and a tap then makes a new one; without a listing between, the tap itself notices.
test('a cloudflared that died: no link, and a new one on demand', async (t) => {
  const h = await boot(t);
  let link = (await h.reached({ mode: 'tunnel' })).tunnel.url;
  for (const listed of [true, false]) {
    const { pid } = appManager._record('app').tunnel;
    process.kill(-pid, 'SIGKILL');
    await waitFor(() => !pidAlive(pid));
    if (listed) {
      const app = await h.app();
      assert.deepEqual([app.status, app.tunnel, app.here.link], ['ready', null, 'no']);
    }
    const app = await h.reached();
    assert.equal(app.here.link, 'yes');
    assert.notEqual(app.tunnel.url, link);
    link = app.tunnel.url;
  }
});

// Invariant: at an own address where the app's own LAN share holds the app's port, the share answers and not the app: the link counts.
test('the app\'s port held by its own LAN share is no direct address', async (t) => {
  if (!(await altLoopbackBindable())) { t.skip(`${ALT_LOOPBACK} is not bindable here`); return; }
  const fixed = await nonEphemeralPort(t);
  if (!fixed) { t.skip(FIXED_PORT_SKIP); return; }
  const h = await boot(t, { app: { port: fixed } });
  _setLocalIPv4sProbe(() => [ALT_LOOPBACK]);
  await h.started();
  await h.send('POST', h.url('app', 'share'), { mode: 'lan', tls: false });
  const app = await h.app('app', ALT_LOOPBACK);
  assert.equal(app.tunnel.proxyPort, fixed);
  assert.deepEqual([app.here.direct, app.here.link], ['no', 'yes']);
});

// Invariant: a share that fails is told with its reason, the app stays up, and the next tap tries again.
test('a failed link has a reason and can be tried again', async (t) => {
  quiet(t);
  const h = await boot(t);
  process.env.FAKE_CLOUDFLARED_MODE = 'fail';
  t.after(() => { delete process.env.FAKE_CLOUDFLARED_MODE; });
  const failed = await h.reached({ mode: 'tunnel' });
  assert.deepEqual([failed.status, failed.here.link], ['ready', 'no']);
  assert.ok(failed.here.linkError);
  delete process.env.FAKE_CLOUDFLARED_MODE;
  const again = await h.reached();
  assert.deepEqual([again.here.link, again.here.linkError], ['yes', null]);
});

// Invariant: a main checkout's own auto-share still follows a start whose device turns out to reach the app.
test('auto-share still applies when the device needed no link', async (t) => {
  if (!(await altLoopbackBindable())) { t.skip(`${ALT_LOOPBACK} is not bindable here`); return; }
  const h = await boot(t, { app: { start: fakeAppCmd('wildcard') } });
  _setLocalIPv4sProbe(() => [ALT_LOOPBACK]);
  await h.send('PUT', h.url('app', 'settings'), { autoShare: { mode: 'tailscale', funnelPort: 10000 } });
  assert.equal((await h.reached({ mode: 'tunnel' }, 'app', ALT_LOOPBACK)).tunnel?.funnelPort, 10000);
});
