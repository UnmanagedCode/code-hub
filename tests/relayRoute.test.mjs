import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../server.js';
import * as hostRelay from '../src/hostRelay.js';
import * as relayStore from '../src/relayStore.js';
import { _setEnvironmentProbe, _setBridgeProbe } from '../src/net.js';
import { startFakeRelay } from './fixtures/fake-relay.mjs';
import { mkRoot, rmRoot, waitFor, relaySecret } from './helpers.mjs';

// GET /api/relay: the relay's state and how to start it.

async function boot(t) {
  _setEnvironmentProbe(() => 'container');
  _setBridgeProbe(() => null);
  hostRelay._setLoopbackDialHost('127.0.0.1');
  relayStore._setHostPollMs(50);
  const root = await mkRoot();
  await hostRelay.init();
  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(async () => {
    hostRelay.stop();
    _setEnvironmentProbe(null);
    _setBridgeProbe(null);
    hostRelay._setLoopbackDialHost(null);
    server.close();
    await rmRoot(root);
  });
  const get = async () => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/relay`);
    assert.equal(r.status, 200);
    return r.text();
  };
  return { root, get, read: async () => JSON.parse(await get()) };
}

async function fakeFor(t, root, opts) {
  const fake = await startFakeRelay({ root, ...opts });
  t.after(() => fake.close());
  return fake;
}

// Invariant: the route follows the relay from absent to up, with its addresses and the setup, and never carries
// the secret.
test('absent, then up', async (t) => {
  const { root, get, read } = await boot(t);
  const secret = await relaySecret(root);
  const before = await get();
  assert.equal(JSON.parse(before).state, 'absent');
  assert.equal(before.includes(secret), false);
  await fakeFor(t, root);
  await waitFor(async () => (await read()).state === 'up');
  const after = await get();
  assert.deepEqual(JSON.parse(after).addresses, ['127.0.0.1']);
  assert.ok(Array.isArray(JSON.parse(after).setup.commands));
  assert.equal(after.includes(secret), false);
});

// Invariant: a relay that can't be connected to gives a reason, without the secret.
test('a failing relay carries a reason', async (t) => {
  const { root, get, read } = await boot(t);
  const secret = await relaySecret(root);
  await fakeFor(t, root, { impostor: true });
  await waitFor(async () => (await read()).error);
  const body = await get();
  assert.notEqual(JSON.parse(body).state, 'up');
  assert.equal(body.includes(secret), false);
});
