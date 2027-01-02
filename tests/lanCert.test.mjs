import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import tls from 'node:tls';
import { formatWithOptions } from 'node:util';
import { promises as fs } from 'node:fs';
import { createServer } from '../server.js';
import * as appManager from '../src/appManager.js';
import { lanCertFile } from '../src/lanCert.js';
import { storeRoot } from '../src/projects.js';
import { generateSelfSigned } from '../src/selfsigned.js';
import { callTool } from './mcpClient.mjs';
import {
  mkRoot, rmRoot, mkProject, mkWorktree, fakeAppCmd, fakeCloudflaredBin, fakeTailscaleBin, hubs, waitFor,
} from './helpers.mjs';

// The certificate of an app's LAN shares, read from a TLS connection to the
// share's own proxy port.

const LAN = { mode: 'lan' };
const appPath = (id, rest = '') => `/api/apps/${encodeURIComponent(id)}${rest}`;

async function call(base, method, p, body) {
  const r = await fetch(base + p, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json() };
}

async function ok(...args) {
  const r = await call(...args);
  assert.equal(r.status, 200, `${args[1]} ${args[2]}: ${JSON.stringify(r.body)}`);
  return r.body;
}

function fingerprint(port) {
  return new Promise((resolve, reject) => {
    const sock = tls.connect({ host: '127.0.0.1', port, rejectUnauthorized: false }, () => {
      resolve(sock.getPeerCertificate().fingerprint256);
      sock.destroy();
    });
    sock.on('error', reject);
  });
}

async function start(base, id = 'app') {
  await ok(base, 'POST', appPath(id, '/start'));
  await ok(base, 'GET', appPath(id, '/settled'));
}
const share = (base, id = 'app') => ok(base, 'POST', appPath(id, '/share'), LAN);
const unshare = (base, id = 'app') => ok(base, 'DELETE', appPath(id, '/share'));
const sharedFingerprint = async (base, id) => fingerprint((await share(base, id)).proxyPort);
const tunnelOf = async (base, id = 'app') => (await ok(base, 'GET', '/api/apps')).apps.find((a) => a.id === id)?.tunnel;

// An in-process code-hub with the apps `ids` running; 'app:k' is a worktree of 'app'.
async function boot(t, ids = ['app']) {
  process.env.CODEHUB_CLOUDFLARED_BIN = fakeCloudflaredBin;
  process.env.CODEHUB_TAILSCALE_BIN = fakeTailscaleBin;
  const root = await mkRoot();
  for (const id of ids) {
    if (id === 'app:k') await mkWorktree(root, 'app', 'k', { start: fakeAppCmd() });
    else await mkProject(root, id, { start: fakeAppCmd() });
  }
  await appManager.init();
  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(async () => {
    for (const id of ids) await appManager.stop(id).catch(() => {});
    await new Promise((r) => server.close(r));
    await rmRoot(root);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const id of ids) await start(base, id);
  return base;
}

// What the console prints through `methods`, with nothing inside an object cut off.
const WHOLE = { depth: Infinity, maxArrayLength: Infinity, maxStringLength: Infinity };
function capture(t, methods) {
  const lines = [];
  for (const m of methods) t.mock.method(console, m, (...a) => { lines.push(formatWithOptions(WHOLE, ...a)); });
  return lines;
}

// Whether `text` holds any FRAGMENT characters in a row of the base64 in `pem`.
const FRAGMENT = 12;
function quotes(text, pem) {
  const body = pem.replace(/-----[^-]+-----/g, '').replace(/\s/g, '');
  for (let i = 0; i + FRAGMENT <= body.length; i++) if (text.includes(body.slice(i, i + FRAGMENT))) return true;
  return false;
}

async function store(pem) {
  const file = lanCertFile('app');
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, pem);
  return file;
}

// Invariant: a new code-hub process that auto-shares an app over LAN at boot serves the certificate the previous process served.
test('a real code-hub restart auto-shares with the same certificate', async (t) => {
  const { root, spawnHub } = await hubs(t);
  await mkProject(root, 'app', { start: fakeAppCmd() });
  const first = await spawnHub();
  await ok(first.base, 'PUT', appPath('app', '/settings'), { autoStart: true, autoShare: LAN });
  await start(first.base);
  const before = await fingerprint((await tunnelOf(first.base)).proxyPort);
  await ok(first.base, 'POST', appPath('app', '/stop'));
  await first.kill();

  const second = await spawnHub();
  let tunnel;
  await waitFor(async () => (tunnel = await tunnelOf(second.base)));
  assert.equal(await fingerprint(tunnel.proxyPort), before);
});

// Invariant: an app's certificate outlives both its share and its process.
test('sharing again serves the same certificate', async (t) => {
  const base = await boot(t);
  const first = await sharedFingerprint(base);
  await unshare(base);
  assert.equal(await sharedFingerprint(base), first);
  await ok(base, 'POST', appPath('app', '/stop'));
  await start(base);
  assert.equal(await sharedFingerprint(base), first);
});

// Invariant: no two app ids share a certificate, a project and its worktree included.
test('another app and a worktree each have their own', async (t) => {
  const ids = ['app', 'two', 'app:k'];
  const base = await boot(t, ids);
  const seen = new Set();
  for (const id of ids) seen.add(await sharedFingerprint(base, id));
  assert.equal(seen.size, ids.length);
});

// Invariant: the certificate a worktree's share serves is the one in the file that docs/protocol.md tells the user to delete.
test('a worktree keeps its certificate at the documented path', async (t) => {
  const base = await boot(t, ['app:k']);
  const served = await sharedFingerprint(base, 'app:k');
  const pem = await fs.readFile(path.join(storeRoot(), 'lan-certs', 'app%3Ak.pem'), 'utf8');
  assert.equal(new crypto.X509Certificate(pem).fingerprint256, served);
});

// Invariant: the stored key is readable by its owner only, whatever the umask.
test('the key file is 0600', async (t) => {
  const base = await boot(t);
  const umask = process.umask(0);
  t.after(() => process.umask(umask));
  await share(base);
  assert.equal((await fs.stat(lanCertFile('app'))).mode & 0o777, 0o600);
});

// Invariant: the private key of a live share leaves its file by no HTTP or MCP answer, state.json or console line.
test('the private key is in no answer, state file or log', async (t) => {
  const logged = capture(t, ['log', 'info', 'warn', 'error', 'debug']);
  const base = await boot(t);
  const shared = await share(base);
  const places = {
    'the share answer': JSON.stringify(shared),
    'GET /api/apps': JSON.stringify(await ok(base, 'GET', '/api/apps')),
    'list_apps text': JSON.stringify((await callTool(base, 'list_apps', {})).body),
    'list_apps json': JSON.stringify((await callTool(base, 'list_apps', {}, { format: 'json' })).body),
    'state.json': await fs.readFile(path.join(storeRoot(), 'state.json'), 'utf8'),
    'the console': logged.join('\n'),
  };
  const pem = await fs.readFile(lanCertFile('app'), 'utf8');
  const [, key] = /-----BEGIN PRIVATE KEY-----\n([^-]+)\n-----END/.exec(pem);
  // Booleans, so that a failure doesn't print the key.
  for (const [where, text] of Object.entries(places)) {
    assert.ok(!key.split('\n').some((line) => text.includes(line)), `the private key is in ${where}`);
  }
});

// Invariant: a stored file without a usable key and certificate is replaced for good at the next share, with one warning that names it and quotes none of it.
test('an unusable file is replaced once', async (t) => {
  const base = await boot(t);
  const { key, cert } = generateSelfSigned({ dnsNames: ['localhost'] });
  const warnings = capture(t, ['warn']);
  for (const [name, content] of [['empty', ''], ['truncated', (key + cert).slice(0, key.length + 200)]]) {
    warnings.length = 0;
    const file = await store(content);
    const replaced = await sharedFingerprint(base);
    await unshare(base);
    assert.equal(await sharedFingerprint(base), replaced, name);
    await unshare(base);
    assert.equal(warnings.length, 1, name);
    assert.ok(warnings[0].includes(file), name);
    assert.ok(!quotes(warnings[0], content), `${name}: the warning quotes the file`);
  }
});

// Invariant: when the stored file can't be read, sharing again fails and touches neither the file nor the live share.
test("a file that can't be read fails the share and keeps the running one", async (t) => {
  const base = await boot(t);
  const { proxyPort } = await share(base);
  const before = await fingerprint(proxyPort);
  const file = lanCertFile('app');
  await fs.rm(file);
  await fs.symlink(file, file);
  assert.notEqual((await call(base, 'POST', appPath('app', '/share'), LAN)).status, 200);
  assert.equal(await fs.readlink(file), file);
  assert.equal((await tunnelOf(base)).proxyPort, proxyPort);
  assert.equal(await fingerprint(proxyPort), before);
});

// Invariant: expiry doesn't replace a stored certificate.
test('an expired certificate is still served', async (t) => {
  const base = await boot(t);
  const { key, cert } = generateSelfSigned({ dnsNames: ['localhost'], validityDays: -1 });
  await store(key + cert);
  assert.equal(await sharedFingerprint(base), new crypto.X509Certificate(cert).fingerprint256);
});
