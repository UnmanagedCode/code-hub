// Pins how a new cloudflared link is checked: whom its name is asked of, and
// what counts as an answer. Everything outside is injected; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import * as linkCheck from '../src/linkCheck.js';
import { linkAnswers } from '../src/linkCheck.js';
import { REALM } from '../src/authproxy.js';
import { _setLinkCheck } from '../src/linkCheck.js';

const URL_ = 'https://new-name.trycloudflare.com';
const OURS = { status: 401, authenticate: `Basic realm="${REALM}"` };
const fakes = (over = {}) => ({
  pauseMs: 1, limitMs: 200,
  servers: async () => ['192.0.2.53'],
  ask: async () => ['192.0.2.80'],
  request: async () => OURS,
  ...over,
});

// Invariant: only the zone is looked up the ordinary way; the new name goes to the zone's own servers and nowhere else.
test('the new name is asked only of its zone\'s servers', async (t) => {
  const system = [];
  for (const fn of ['lookup', 'resolve', 'resolve4', 'resolve6', 'resolveNs']) {
    t.mock.method(dns.promises, fn, async (name) => { system.push(name); return []; });
  }
  const zones = [];
  const asked = [];
  const requested = [];
  assert.equal(await linkAnswers(URL_, fakes({
    servers: async (zone) => { zones.push(zone); return ['192.0.2.53']; },
    ask: async (servers, name) => { asked.push([servers, name]); return ['192.0.2.80']; },
    request: async (address, name) => { requested.push([address, name]); return OURS; },
  })), true);
  assert.deepEqual(zones, ['trycloudflare.com']);
  assert.deepEqual(asked, [[['192.0.2.53'], 'new-name.trycloudflare.com']]);
  assert.deepEqual(requested, [['192.0.2.80', 'new-name.trycloudflare.com']]);
  assert.deepEqual(system, []);
});

// Invariant: without the injected lookups the system resolver hears the zone's name, never the link's.
test('the real lookups never give the new name to the system resolver', async (t) => {
  const system = [];
  t.mock.method(dns.promises, 'resolveNs', async (name) => { system.push(name); return ['ns.example']; });
  t.mock.method(dns.promises, 'resolve4', async (name) => { system.push(name); return ['127.0.0.1']; });
  const asked = [];
  t.mock.method(dns.promises.Resolver.prototype, 'setServers', function (servers) { asked.push(servers); });
  t.mock.method(dns.promises.Resolver.prototype, 'resolve4', async (name) => { asked.push(name); return ['192.0.2.80']; });
  assert.equal(await linkAnswers(URL_, { request: async () => OURS }), true);
  assert.deepEqual(system, ['trycloudflare.com', 'ns.example']);
  assert.deepEqual(asked, [['127.0.0.1'], 'new-name.trycloudflare.com']);
});

// Invariant: only a 401 with the share proxy's realm is the app's link; everything else, errors included, is tried again.
test('only our own sign-in request counts, however late it comes', async () => {
  const answers = [
    () => { throw new Error('ECONNREFUSED'); },
    () => ({ status: 530 }), () => ({ status: 200 }), () => ({ status: 401 }),
    () => ({ status: 401, authenticate: 'Basic realm="another"' }), () => ({ ...OURS, status: 403 }),
  ];
  let n = 0;
  assert.equal(await linkAnswers(URL_, fakes({ limitMs: 5000, request: async () => (answers[n++] ?? (() => OURS))() })), true);
  assert.equal(n, answers.length + 1);
  for (const answer of answers) assert.equal(await linkAnswers(URL_, fakes({ limitMs: 20, request: async () => answer() })), false);
});

// Invariant: a name that isn't there yet, or name servers that can't be found, is a "not yet", and the limit ends it.
test('failing lookups are tried again until the limit', async () => {
  let tries = 0;
  assert.equal(await linkAnswers(URL_, fakes({ limitMs: 5000, ask: async () => { if (++tries < 3) throw new Error('ENOTFOUND'); return ['192.0.2.80']; } })), true);
  assert.equal(await linkAnswers(URL_, fakes({ limitMs: 20, servers: async () => [] })), false);
});

// Invariant: a check belongs to its link: a forgotten one ends at once and leaves no state, and one begun anew starts over.
test('the state of a link, and its end', async (t) => {
  let answer;
  _setLinkCheck(() => new Promise((r) => { answer = r; }));
  t.after(() => _setLinkCheck(null));
  assert.equal(linkCheck.stateOf(URL_), null);
  let done = linkCheck.begin(URL_);
  assert.equal(linkCheck.stateOf(URL_), 'wait');
  linkCheck.forget(URL_);
  await done;
  assert.equal(linkCheck.stateOf(URL_), null);
  for (const [works, state] of [[false, 'failed'], [true, 'works']]) {
    done = linkCheck.begin(URL_);
    assert.equal(linkCheck.stateOf(URL_), 'wait');
    await new Promise((r) => setImmediate(r));
    answer(works);
    await done;
    assert.equal(linkCheck.stateOf(URL_), state);
  }
  linkCheck.forget(URL_);
});
