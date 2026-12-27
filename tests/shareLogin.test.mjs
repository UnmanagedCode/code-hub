import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { promises as fs, readFileSync } from 'node:fs';
import { createServer } from '../server.js';
import * as appManager from '../src/appManager.js';
import { loginKeyFile } from '../src/loginKey.js';
import { allocatePort, _setLocalIPv4sProbe } from '../src/net.js';
import {
  mkRoot, rmRoot, mkProject, mkWorktree, fakeAppCmd, fakeCloudflaredBin, fakeTailscaleBin, fakeTailscalePortDir,
  dataDirIn, nonEphemeralPort, FIXED_PORT_SKIP, ALT_LOOPBACK, altLoopbackBindable, REPO_ROOT,
} from './helpers.mjs';

// Logins across shares and across code-hub processes, over HTTP. Every share is
// reached at its proxy port, since the fake public hosts don't resolve.

const MODES = {
  lan: { mode: 'lan', tls: false },
  tunnel: { mode: 'tunnel' },
  tailscale: { mode: 'tailscale' },
};
const LOGIN = { username: 'ann', password: 'open sesame' };
const basic = (password = LOGIN.password) => ({ authorization: 'Basic ' + Buffer.from(`${LOGIN.username}:${password}`).toString('base64') });
const appPath = (id, rest = '') => `/api/apps/${encodeURIComponent(id)}${rest}`;

const j = async (base, method, p, body) => {
  const r = await fetch(base + p, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await r.json();
  assert.equal(r.status, 200, `${method} ${p}: ${JSON.stringify(json)}`);
  return json;
};

// One GET on a connection of its own: { status, set } (`set`: its cookies' name=value).
function get(port, headers = {}, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    http.get({ host, port, headers, agent: false }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, set: (res.headers['set-cookie'] ?? []).map((c) => c.split(';')[0]) }));
    }).on('error', reject);
  });
}
const status = async (port, cookie, host) => (await get(port, { cookie }, host)).status;

async function logIn(port, password, host) {
  const res = await get(port, basic(password), host);
  assert.equal(res.status, 200);
  assert.equal(res.set.length, 1);
  return res.set[0];
}

// `ids`: the apps to start, each with the same stored login; 'app:k' is a worktree of 'app'.
async function boot(t, { manifests = {}, ids = ['app'] } = {}) {
  process.env.CODEHUB_CLOUDFLARED_BIN = fakeCloudflaredBin;
  process.env.CODEHUB_TAILSCALE_BIN = fakeTailscaleBin;
  const root = await mkRoot();
  for (const id of ids) {
    const manifest = manifests[id] ?? { start: fakeAppCmd() };
    if (id === 'app:k') await mkWorktree(root, 'app', 'k', manifest, { git: true });
    else await mkProject(root, id, manifest, { git: true });
  }
  await appManager.init();
  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    for (const id of ids) await appManager.stop(id).catch(() => {});
    await new Promise((r) => server.close(r));
    await rmRoot(root);
  });
  for (const id of ids) {
    await j(base, 'PUT', appPath(id, '/settings'), LOGIN);
    await j(base, 'POST', appPath(id, '/start'));
    await j(base, 'GET', appPath(id, '/settled'));
  }
  return { root, base };
}

// Share `id` and return the port of its proxy.
async function share(base, id = 'app', mode = MODES.lan) {
  await j(base, 'POST', appPath(id, '/share'), mode);
  return appManager._record(id).tunnel.proxyPort;
}
const unshare = (base, id = 'app') => j(base, 'DELETE', appPath(id, '/share'));

// Two apps with one login, shared on `ports`: each refuses the other's cookie,
// also under its own cookie name, and one browser holds both.
async function assertApart(ports, cookies, host) {
  const [names, values] = [0, 1].map((i) => cookies.map((c) => c.split('=')[i]));
  assert.notEqual(names[0], names[1]);
  for (const [mine, theirs] of [[0, 1], [1, 0]]) {
    assert.equal(await status(ports[mine], cookies[theirs], host), 401);
    assert.equal(await status(ports[mine], `${names[mine]}=${values[theirs]}`, host), 401);
    assert.equal(await status(ports[mine], cookies.join('; '), host), 200);
  }
}

for (const [name, mode] of Object.entries(MODES)) {
  // Invariant: in every share mode, a login cookie from one share of an app holds on its next, and a project and its worktree with one stored login stay apart.
  test(`${name}: a login survives a re-share and stays with its app`, async (t) => {
    const { base } = await boot(t, { ids: ['app', 'app:k'] });
    // A Funnel port holds one tailscale share.
    const other = name === 'tailscale' ? { ...mode, funnelPort: 8443 } : mode;
    const ports = [await share(base, 'app', mode), await share(base, 'app:k', other)];
    const cookies = [await logIn(ports[0]), await logIn(ports[1])];
    await assertApart(ports, cookies);
    await unshare(base);
    assert.equal(await status(await share(base, 'app', mode), cookies[0]), 200);
  });
}

// Invariant: fixed-port LAN shares, which bind the app's port on the LAN address, keep logins across shares and apart between apps.
test('fixed-port LAN shares keep logins too', { skip: FIXED_PORT_SKIP }, async (t) => {
  if (!(await altLoopbackBindable())) return t.skip(`${ALT_LOOPBACK} is not bindable on this host`);
  _setLocalIPv4sProbe(() => [ALT_LOOPBACK]); // the LAN address, distinct from the app's 127.0.0.1
  t.after(() => _setLocalIPv4sProbe(null));
  const ids = ['app', 'other'];
  const ports = [await nonEphemeralPort(t), await nonEphemeralPort(t)];
  const manifests = Object.fromEntries(ids.map((id, i) => [id, { start: fakeAppCmd(), port: ports[i] }]));
  const { base } = await boot(t, { ids, manifests });
  const cookies = [];
  for (const [i, id] of ids.entries()) {
    assert.equal(await share(base, id), ports[i]);
    cookies.push(await logIn(ports[i], undefined, ALT_LOOPBACK));
  }
  await assertApart(ports, cookies, ALT_LOOPBACK);
  await unshare(base);
  assert.equal(await share(base), ports[0]);
  assert.equal(await status(ports[0], cookies[0], ALT_LOOPBACK), 200);
});

// Invariant: editing a live share's login refuses its login cookies from the next request.
test("editing a live share's login ends its login cookies", async (t) => {
  const { base } = await boot(t);
  const port = await share(base);
  const cookie = await logIn(port);
  assert.equal(await status(port, cookie), 200);
  await j(base, 'PATCH', appPath('app', '/share/credentials'), { password: 'changed' });
  assert.equal(await status(port, cookie), 401);
});

// Invariant: a changed default login refuses older cookies from the next share on.
test('a changed default login ends them at the next share', async (t) => {
  const { base } = await boot(t);
  const cookie = await logIn(await share(base));
  await j(base, 'PUT', appPath('app', '/settings'), { password: 'changed' });
  await unshare(base);
  assert.equal(await status(await share(base), cookie), 401);
});

// Invariant: with the key lost, old cookies are refused and a new login works as before.
test('losing the key only means logging in again', async (t) => {
  const { base } = await boot(t);
  const old = await logIn(await share(base));
  await unshare(base);
  await fs.rm(loginKeyFile());
  const port = await share(base);
  assert.equal(await status(port, old), 401);
  assert.equal(await status(port, await logIn(port)), 200);
});

async function upgradeStatus(port, cookie) {
  const socket = net.connect(port, '127.0.0.1');
  socket.on('error', () => {});
  await once(socket, 'connect');
  socket.write(`GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nCookie: ${cookie}\r\n\r\n`);
  const [first] = await once(socket, 'data');
  socket.destroy();
  return Number(first.toString().split(' ')[1]);
}

// Real `node server.js` processes on one data dir, all gone after `t`, with the app.
async function hubs(t) {
  const root = await mkRoot();
  const running = [];
  let live = null;
  t.after(async () => {
    if (live) await fetch(`${live}${appPath('app', '/stop')}`, { method: 'POST' }).catch(() => {});
    try {
      const st = JSON.parse(readFileSync(path.join(dataDirIn(root), 'state.json'), 'utf8'));
      for (const rec of Object.values(st.apps ?? {})) if (rec?.pgid > 1) { try { process.kill(-rec.pgid, 'SIGKILL'); } catch { /* gone */ } }
    } catch { /* no state */ }
    for (const hub of running) await hub.kill();
    await rmRoot(root);
  });
  const spawnHub = async () => {
    const port = await allocatePort();
    const env = {
      ...process.env, PROJECTS_ROOT: root, CONDUCTOR_PLUGIN_DATA_DIR: dataDirIn(root),
      CODEHUB_CLOUDFLARED_BIN: fakeCloudflaredBin, CODEHUB_TAILSCALE_BIN: fakeTailscaleBin,
      FAKE_TAILSCALE_PORT_DIR: fakeTailscalePortDir(root), HOST: '127.0.0.1', PORT: String(port),
    };
    for (const k of ['CONDUCTOR_URL', 'CONDUCTOR_PLUGIN_ID', 'CONDUCTOR_PROJECT_DIR']) delete env[k];
    const proc = spawn(process.execPath, [path.join(REPO_ROOT, 'server.js')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
    const exited = new Promise((r) => proc.once('exit', r));
    const kill = async () => { proc.kill('SIGKILL'); await exited; };
    running.push({ kill });
    const base = `http://127.0.0.1:${port}`;
    await new Promise((resolve, reject) => {
      let buf = '';
      proc.stdout.on('data', (d) => { buf += d; if (buf.includes(`code-hub listening on ${base}`)) resolve(); });
      proc.once('exit', () => reject(new Error('hub exited before listening')));
    });
    live = base;
    return { base, kill: async () => { live = null; await kill(); } };
  };
  return { root, spawnHub };
}

const sharedPort = async (base) => (await j(base, 'POST', appPath('app', '/share'), MODES.lan)).proxyPort;

// Invariant: after code-hub is killed and started again, sharing the adopted app honours a login cookie from before, by HTTP and upgrade, with the stored key unchanged.
test('a login survives a real code-hub restart', async (t) => {
  const { root, spawnHub } = await hubs(t);
  await mkProject(root, 'app', { start: fakeAppCmd('live') }, { git: true });
  const first = await spawnHub();
  await j(first.base, 'PUT', appPath('app', '/settings'), LOGIN);
  await j(first.base, 'POST', appPath('app', '/start'));
  await j(first.base, 'GET', appPath('app', '/settled'));
  const cookie = await logIn(await sharedPort(first.base));
  const keyFile = loginKeyFile();
  const key = await fs.readFile(keyFile, 'utf8');
  await first.kill();

  const second = await spawnHub();
  const port = await sharedPort(second.base);
  assert.equal(await status(port, cookie), 200);
  assert.equal(await upgradeStatus(port, cookie), 101);
  assert.equal((await get(port)).status, 401);
  assert.equal((await fs.stat(keyFile)).mode & 0o777, 0o600);
  assert.equal(await fs.readFile(keyFile, 'utf8'), key);
});
