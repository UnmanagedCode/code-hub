import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import crypto from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { allocatePort } from '../src/net.js';
import {
  mkRoot, rmRoot, mkProject, fakeAppCmd, fakeCloudflaredBin, fakeTailscaleBin, fakeTailscalePortDir,
  dataDirIn, waitFor, ALT_LOOPBACK, altLoopbackBindable, REPO_ROOT,
} from './helpers.mjs';

// Real `node server.js` subprocesses (tests/fixtures/hub-preload.mjs is
// --import-ed, so the direct-run branch and its process guards are what run).
const PRELOAD = pathToFileURL(path.join(import.meta.dirname, 'fixtures', 'hub-preload.mjs')).href;
const errorLog = (root) => path.join(dataDirIn(root), 'hub-errors.log');
const records = (root) => {
  const f = errorLog(root);
  return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const token = (p) => `${p}-${crypto.randomBytes(4).toString('hex')}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function spawnHub(t, root, { stdin = 'ignore', env = {} } = {}) {
  if (stdin === 'pipe') env = { FAKE_HUB_STDIN_COMMANDS: '1', ...env };
  const port = await allocatePort();
  const childEnv = {
    ...process.env, PROJECTS_ROOT: root, CONDUCTOR_PLUGIN_DATA_DIR: dataDirIn(root),
    CODEHUB_CLOUDFLARED_BIN: fakeCloudflaredBin, CODEHUB_TAILSCALE_BIN: fakeTailscaleBin,
    FAKE_TAILSCALE_PORT_DIR: fakeTailscalePortDir(root), HOST: '127.0.0.1', PORT: String(port), ...env,
  };
  for (const k of ['CONDUCTOR_URL', 'CONDUCTOR_PLUGIN_ID', 'CONDUCTOR_PROJECT_DIR']) delete childEnv[k];
  const proc = spawn(process.execPath, ['--import', PRELOAD, path.join(REPO_ROOT, 'server.js')],
    { env: childEnv, stdio: [stdin, 'pipe', 'pipe'] });
  const base = `http://127.0.0.1:${port}`;
  const exited = new Promise((r) => proc.once('exit', (code, signal) => r({ code, signal })));
  t.after(async () => {
    await fetch(`${base}/api/apps/app/stop`, { method: 'POST' }).catch(() => {});
    try {
      const st = JSON.parse(readFileSync(path.join(dataDirIn(root), 'state.json'), 'utf8'));
      for (const rec of Object.values(st.apps ?? {})) if (rec?.pgid > 1) { try { process.kill(-rec.pgid, 'SIGKILL'); } catch { /* gone */ } }
    } catch { /* no state */ }
    proc.kill('SIGKILL');
    await exited;
    await rmRoot(root);
  });
  await new Promise((resolve, reject) => {
    let buf = '';
    proc.stdout.on('data', (d) => { buf += d; if (buf.includes(`code-hub listening on ${base}`)) resolve(); });
    proc.once('exit', () => reject(new Error('hub exited before listening')));
  });
  return { proc, base, exited };
}

// Invariant: a hub whose stdout/stderr reader has gone survives an unhandled
// stream 'error' from a direct write (console.* swallows these; a direct write
// does not), and records the failure once per stream, action 'continue'.
for (const [stream, cmd] of [['stderr', 'write-stderr'], ['stdout', 'write-stdout']]) {
  test(`P1: a direct ${stream} write after the stdio peer closed does not kill the hub`, async (t) => {
    const root = await mkRoot();
    const { proc, base } = await spawnHub(t, root, { stdin: 'pipe' });
    proc.stdout.destroy();
    proc.stderr.destroy();
    const stdioRecs = () => records(root).filter((r) => r.kind === 'stdioError' && r.stream === stream);
    proc.stdin.write(`${cmd} one\n`);
    await waitFor(() => proc.exitCode !== null || stdioRecs().length > 0);
    assert.equal(proc.exitCode, null, `hub exited with ${proc.exitCode}`);
    assert.equal(proc.signalCode, null);
    assert.ok(stdioRecs().some((r) => r.code === 'EPIPE' && r.action === 'continue'), JSON.stringify(stdioRecs()));
    // A later direct write emits a second 'error' (the stream is not destroyed by the first).
    // The marker rejection, in the same chunk, is handled after that error event, so its
    // record shows the second error has already been dispatched, with nothing to wait out.
    const marker = token('after-second-write');
    proc.stdin.write(`${cmd} two\nreject ${marker}\n`);
    await waitFor(() => proc.exitCode !== null || records(root).some((r) => r.kind === 'unhandledRejection' && r.message === marker));
    assert.equal(proc.exitCode, null, `hub exited on the second stream error with ${proc.exitCode}`);
    assert.equal(stdioRecs().length, 1, 'only the first error per stream is recorded');
    assert.equal((await fetch(`${base}/api/health`)).status, 200);
  });
}

// Invariant: console.* output into a closed stdio peer — here the bridge
// forwarder's EADDRINUSE log once a wildcard-bound app is ready — never takes
// the hub down. (console swallows stream errors, so this already holds without
// the guards; it is a regression pin, not a guard test.)
test('P1b: the bridge EADDRINUSE console.error into a closed stdio peer leaves the hub serving', async (t) => {
  if (process.platform !== 'linux' || !(await altLoopbackBindable())) return t.skip(`${ALT_LOOPBACK} is not a bindable loopback alias here`);
  const root = await mkRoot({ bridgeFallback: true });
  await mkProject(root, 'app', { start: fakeAppCmd('wildcard') });
  const { proc, base } = await spawnHub(t, root, { env: { FAKE_HUB_BRIDGE_IP: ALT_LOOPBACK } });
  proc.stdout.destroy();
  proc.stderr.destroy();
  const started = await fetch(`${base}/api/apps/app/start`, { method: 'POST' });
  assert.equal(started.status, 200);
  const port = (await started.json()).port;
  await fetch(`${base}/api/apps/app/settled`);
  const listed = async () => (await (await fetch(`${base}/api/apps`)).json()).apps.find((a) => a.id === 'app');
  // `direct` is set synchronously right before the console.error.
  await waitFor(async () => (await listed())?.urls?.[0] === `http://${ALT_LOOPBACK}:${port}`);
  await sleep(200);
  assert.equal(proc.exitCode, null);
  assert.equal(proc.signalCode, null);
  assert.equal((await fetch(`${base}/api/health`)).status, 200);
  assert.equal((await listed()).status, 'ready');
});


// Invariant: an unhandled rejection is written to the error log with
// action 'continue' and never terminates the hub.
test('P2: an unhandled rejection is recorded and the hub keeps running', async (t) => {
  const root = await mkRoot();
  const { proc, base } = await spawnHub(t, root, { stdin: 'pipe' });
  const tok = token('probe-rejection');
  proc.stdin.write(`reject ${tok}\n`);
  await waitFor(() => records(root).some((r) => r.kind === 'unhandledRejection' && r.message === tok));
  const rec = records(root).find((r) => r.kind === 'unhandledRejection' && r.message === tok);
  assert.equal(rec.action, 'continue');
  assert.ok(rec.stack);
  assert.equal(proc.exitCode, null);
  assert.equal((await fetch(`${base}/api/health`)).status, 200);
});

// Invariant: an uncaught exception is durably recorded (action 'exit') before
// the hub exits with code 1.
test('P3: an uncaught exception is recorded, then the hub exits 1', async (t) => {
  const root = await mkRoot();
  const { proc, exited } = await spawnHub(t, root, { stdin: 'pipe' });
  const tok = token('probe-throw');
  proc.stdin.write(`throw ${tok}\n`);
  const { code } = await exited;
  assert.equal(code, 1);
  const rec = records(root).find((r) => r.kind === 'uncaughtException' && r.message === tok);
  assert.ok(rec, JSON.stringify(records(root)));
  assert.equal(rec.action, 'exit');
});
