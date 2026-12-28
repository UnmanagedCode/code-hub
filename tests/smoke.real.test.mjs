import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import dns from 'node:dns/promises';
import * as tunnel from '../src/tunnel.js';
import * as tailscale from '../src/tailscale.js';
import { startAuthProxy } from '../src/authproxy.js';
import { linkAnswers } from '../src/linkCheck.js';
import { waitFor, pidAlive } from './helpers.mjs';

// Gated real-dependency smoke test: exercises the ACTUAL cloudflared binary.
// Opt in with RUN_REAL_CLOUDFLARED=1 (needs network + cloudflared installed).
const run = process.env.RUN_REAL_CLOUDFLARED === '1';

// Waits until a new link answers, without the system resolver, which can keep a
// "no such name". Within the runner's own limit for a test (run.mjs), so that a
// failure still says why.
async function linkUp(url) {
  let why;
  const answers = await linkAnswers(url, { limitMs: 45_000, onFailure: (reason) => { why = reason; } });
  assert.equal(answers, true, why);
}

test('real cloudflared quick tunnel yields a trycloudflare URL', { skip: !run }, async () => {
  delete process.env.CODEHUB_CLOUDFLARED_BIN; // use the real binary in PATH
  assert.equal(await tunnel.available(), true);
  const { url, pid } = await tunnel.startTunnel(65535);
  try {
    assert.match(url, /trycloudflare\.com$/);
  } finally {
    // A failing assertion must not leave a public quick tunnel up.
    tunnel.stopTunnel(pid);
  }
  await waitFor(() => !pidAlive(pid), { timeout: 5000 });
});

// End-to-end: a real cloudflared tunnel in front of the Basic-Auth proxy must
// reject anonymous requests (401) and accept credentialed ones (200), proving
// the public URL is password-protected over the internet.
test('real tunnel through auth proxy: 401 without creds, 200 with', { skip: !run }, async () => {
  delete process.env.CODEHUB_CLOUDFLARED_BIN;
  // Minimal upstream app.
  const app = http.createServer((req, res) => { res.writeHead(200); res.end('ok'); });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const appPort = app.address().port;

  const proxy = await startAuthProxy(() => appPort);
  const { url, pid } = await tunnel.startTunnel(proxy.port);
  try {
    await linkUp(url);
    // Cloudflare can still answer 530 now and then just after the first answer.
    const get = async (options) => {
      let res;
      await waitFor(async () => { res = await fetch(url, options); return res.status !== 530; }, { timeout: 5000, interval: 500 });
      return res;
    };

    const anon = await get();
    assert.equal(anon.status, 401);

    const authed = await get({ headers: { authorization: 'Basic ' + Buffer.from(`${proxy.username}:${proxy.password}`).toString('base64') } });
    assert.equal(authed.status, 200);
    assert.equal(await authed.text(), 'ok');
  } finally {
    tunnel.stopTunnel(pid);
    proxy.close();
    app.close();
  }
});

// --- Real Tailscale Funnel (RUN_REAL_TAILSCALE=1) ---

const runTs = process.env.RUN_REAL_TAILSCALE === '1';

const funnelStatusJson = () => new Promise((resolve, reject) => {
  execFile('tailscale', ['funnel', 'status', '--json'], (err, stdout) => {
    if (err) return reject(err);
    try { resolve(JSON.parse(stdout)); } catch (e) { reject(e); }
  });
});

// PURPOSE: pin that SIGTERM to the foreground `tailscale funnel` process
// actually REMOVES the funnel config. code-hub's whole teardown model rests on
// that one assumption about someone else's binary, and no fake can prove it —
// if it ever stops holding, `unshare` reports success while a public URL stays
// live in front of a dead proxy and its Funnel port stays occupied.
//
// It deliberately makes NO network request. The end-to-end gate check lives in
// its own test below, because it additionally needs the node's MagicDNS name to
// resolve from THIS host — which it does not, for instance, in a container
// whose /etc/resolv.conf points at a Docker resolver while tailscaled runs in
// userspace-networking mode. Gating this assertion behind that precondition
// once meant the contract the whole design rests on went unverified whenever
// the network was the thing that was broken.
//
// The config check MUST read `funnel status --json`, not the text form: while
// a FOREGROUND funnel is live, `tailscale funnel status` prints "# Funnel on:"
// followed by "No serve config" — the handler lives under the JSON `Foreground`
// key and never enters the persistent serve config. Asserting on the text
// would therefore pass whether teardown worked or not. (Measured on 1.102.3.)
test('real tailscale funnel: SIGTERM removes the funnel config', { skip: !runTs }, async () => {
  delete process.env.CODEHUB_TAILSCALE_BIN; // use the real binary in PATH
  assert.equal(await tailscale.available(), true);

  const before = await funnelStatusJson();
  const app = http.createServer((req, res) => { res.writeHead(200); res.end('ok'); });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const proxy = await startAuthProxy(() => app.address().port);

  let pid = null;
  try {
    const started = await tailscale.startFunnel(proxy.port, 443);
    pid = started.pid;
    assert.match(started.url, /^https:\/\/[^/]+\.ts\.net$/);

    // Sanity: the check below can actually SEE a live funnel, so the
    // post-teardown assertion means something.
    assert.notDeepEqual(await funnelStatusJson(), before, 'funnel status --json reflects the live funnel');

    tailscale.stopFunnel(pid);
    await waitFor(() => !pidAlive(pid), { timeout: 5000 });
    pid = null;

    assert.deepEqual(await funnelStatusJson(), before,
      'SIGTERM to the foreground funnel restored the node config exactly — no funnel left registered');
  } finally {
    // A failure here could leave a PUBLIC funnel up: kill it whatever happened.
    tailscale.stopFunnel(pid);
    proxy.close();
    app.close();
  }
});

// PURPOSE: pin the two facts per-port sharing rests on, on a live node:
// foreground funnels on different Funnel ports coexist (each holds its own
// session's entry in the node's config), and SIGTERM to one removes ONLY its
// own entry. If either stopped holding, a second app's share would knock out
// the first's, or an unshare would take the other port down with it.
// Reads `funnel status --json` for the same reason as the test above.
test('real tailscale funnels on 443 and 8443 coexist, and SIGTERM to one removes only its own config', { skip: !runTs }, async () => {
  delete process.env.CODEHUB_TAILSCALE_BIN;
  assert.equal(await tailscale.available(), true);

  const before = await funnelStatusJson();
  const apps = [];
  const pids = { 443: null, 8443: null };
  try {
    for (const funnelPort of [443, 8443]) {
      const app = http.createServer((req, res) => { res.writeHead(200); res.end('ok'); });
      await new Promise((r) => app.listen(0, '127.0.0.1', r));
      apps.push(app);
      const started = await tailscale.startFunnel(app.address().port, funnelPort);
      pids[funnelPort] = started.pid;
      if (funnelPort === 8443) assert.match(started.url, /^https:\/\/[^/]+\.ts\.net:8443$/);
    }
    const both = JSON.stringify(await funnelStatusJson());
    assert.match(both, /:443\b/, 'the 443 funnel is registered');
    assert.match(both, /:8443\b/, 'the 8443 funnel is registered alongside it');

    tailscale.stopFunnel(pids[8443]);
    await waitFor(() => !pidAlive(pids[8443]), { timeout: 5000 });
    pids[8443] = null;
    const one = JSON.stringify(await funnelStatusJson());
    assert.match(one, /:443\b/, 'the 443 funnel survived the other one\'s exit');
    assert.doesNotMatch(one, /:8443\b/, 'the 8443 funnel removed its own config');

    tailscale.stopFunnel(pids[443]);
    await waitFor(() => !pidAlive(pids[443]), { timeout: 5000 });
    pids[443] = null;
    assert.deepEqual(await funnelStatusJson(), before, 'with both gone the node config is exactly as it was');
  } finally {
    // This can leave PUBLIC state behind: kill whatever is still up.
    tailscale.stopFunnel(pids[443]);
    tailscale.stopFunnel(pids[8443]);
    for (const app of apps) app.close();
  }
});

// Whether this host can resolve its own MagicDNS name. Needed only by the
// end-to-end test below: a container using a non-Tailscale resolver (Docker's
// embedded 127.0.0.11) cannot, even though the funnel itself registers fine.
// Guarded the same way `altLoopbackBindable()` guards the alias-bind tests —
// a precondition that genuinely cannot hold here, not a swallowed failure.
async function magicDnsResolvable() {
  const name = await tailscale.magicDnsName();
  if (!name) return false;
  try { await dns.lookup(name); return true; } catch { return false; }
}

// Secondary: the public URL is gated end-to-end — 401 anonymous, 200 with
// credentials — proving the funnel fronts the auth proxy and not the app.
test('real tailscale funnel through auth proxy: 401 without creds, 200 with', { skip: !runTs }, async (t) => {
  delete process.env.CODEHUB_TAILSCALE_BIN;
  if (!(await magicDnsResolvable())) {
    t.skip('this host cannot resolve its own MagicDNS name (non-Tailscale resolver)');
    return;
  }

  const app = http.createServer((req, res) => { res.writeHead(200); res.end('ok'); });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const proxy = await startAuthProxy(() => app.address().port);

  let pid = null;
  try {
    const started = await tailscale.startFunnel(proxy.port, 443);
    pid = started.pid;
    await waitFor(async () => {
      try { const r = await fetch(started.url, { redirect: 'manual' }); return r.status === 401; }
      catch { return false; }
    }, { timeout: 30000, interval: 1000 });

    const anon = await fetch(started.url);
    assert.equal(anon.status, 401);

    const authed = await fetch(started.url, { headers: { authorization: 'Basic ' + Buffer.from(`${proxy.username}:${proxy.password}`).toString('base64') } });
    assert.equal(authed.status, 200);
    assert.equal(await authed.text(), 'ok');
  } finally {
    tailscale.stopFunnel(pid);
    proxy.close();
    app.close();
  }
});

// Invariant: the link check finds a real new link by its zone's own name servers
// and takes the share proxy's answer for it; once the tunnel is gone it doesn't.
test('the link check passes for a real quick tunnel, and not after it ended', { skip: !run }, async () => {
  delete process.env.CODEHUB_CLOUDFLARED_BIN;
  const proxy = await startAuthProxy(() => 1); // the check never gets past the sign-in
  const { url, pid } = await tunnel.startTunnel(proxy.port);
  try {
    await linkUp(url);
  } finally {
    tunnel.stopTunnel(pid);
    proxy.close();
  }
  await waitFor(() => !pidAlive(pid), { timeout: 5000 });
  assert.equal(await linkAnswers(url, { limitMs: 3000 }), false);
});
