// Pins how a new cloudflared link is checked: whom its name is asked of, and
// what counts as an answer. Everything outside is injected; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import * as linkCheck from '../src/linkCheck.js';
import { linkAnswers } from '../src/linkCheck.js';
import { REALM, startAuthProxy } from '../src/authproxy.js';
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

// Invariant: a check that runs out tells once why its last finished try failed, in words that don't hold the name, though the errors do; one that passes,
// or that ends with its link, tells nothing.
test('why the last try failed', async (t) => {
  const alive = setInterval(() => {}, 1000); // the check's own timer keeps no process alive
  t.after(() => clearInterval(alive));
  const fail = (code) => async () => { throw Object.assign(new Error(`${code} new-name.trycloudflare.com`), { code }); };
  const never = () => new Promise(() => {});
  const first = (answer) => { let n = 0; return () => (n++ ? never() : answer()); };
  const told = async (over) => {
    const said = [];
    await linkAnswers(URL_, fakes({ limitMs: 50, onFailure: (why) => said.push(why), ...over }));
    return said;
  };
  for (const [over, want] of [
    [{ servers: fail('ESERVFAIL') }, /server.*ESERVFAIL/],
    [{ servers: async () => [] }, /server/],
    [{ ask: fail('ENOTFOUND') }, /name.*ENOTFOUND/],
    [{ request: fail('ECONNREFUSED') }, /connection.*ECONNREFUSED/],
    [{ request: async () => ({ status: 530 }) }, /530/],
    [{ request: async () => ({ status: 401 }) }, /401/],
    [{ request: first(async () => ({ status: 530 })) }, /530/],
    [{ ask: never }, /name/],
  ]) {
    const said = await told(over);
    assert.equal(said.length, 1, String(want));
    assert.match(said[0], want);
    assert.doesNotMatch(said[0], /new-name/);
  }
  assert.deepEqual(await told({}), []);
  assert.deepEqual(await told({ ask: never, signal: AbortSignal.abort() }), []);
  const gone = new AbortController();
  const ended = told({ limitMs: 600_000, ask: never, signal: gone.signal });
  gone.abort();
  assert.deepEqual(await ended, []);
});

// Invariant: the request goes to the address the zone's servers gave, so nothing looks the name up, and names the link for TLS
// and HTTP; what the share proxy itself answers is what counts.
test('the real request: to the address, in the link\'s name, for our proxy\'s own answer', async (t) => {
  const proxy = await startAuthProxy(() => 1);
  t.after(() => proxy.close());
  const answer = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: proxy.port, agent: false }, (res) => { res.resume(); resolve({ statusCode: res.statusCode, headers: res.headers }); }).on('error', reject);
  });
  assert.equal(answer.statusCode, 401);
  const sent = [];
  let reply = answer;
  t.mock.method(https, 'get', (options, onResponse) => {
    sent.push(options);
    queueMicrotask(() => onResponse({ ...reply, resume() {} }));
    return new EventEmitter();
  });
  const { request, ...injected } = fakes();
  assert.equal(await linkAnswers(URL_, injected), true);
  assert.equal(sent.length, 1);
  const { host, hostname, servername, headers, lookup, port = 443 } = sent[0];
  assert.deepEqual({ host, hostname, servername, header: headers.host, lookup, port },
    { host: '192.0.2.80', hostname: undefined, servername: 'new-name.trycloudflare.com', header: 'new-name.trycloudflare.com', lookup: undefined, port: 443 });
  reply = { statusCode: 401, headers: {} };
  assert.equal(await linkAnswers(URL_, { ...injected, limitMs: 20 }), false);
});

// Invariant: the limit, and the end of the link, hold for every step: one that never answers doesn't outlast them.
test('a step that hangs ends with the check', async (t) => {
  const alive = setInterval(() => {}, 1000); // the check's own timer keeps no process alive
  t.after(() => clearInterval(alive));
  const never = () => new Promise(() => {});
  for (const step of ['servers', 'ask', 'request']) {
    assert.equal(await linkAnswers(URL_, fakes({ limitMs: 20, [step]: never })), false, step);
    const gone = new AbortController();
    const check = linkAnswers(URL_, fakes({ limitMs: 600_000, signal: gone.signal, [step]: never }));
    gone.abort();
    assert.equal(await check, false, step);
  }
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
