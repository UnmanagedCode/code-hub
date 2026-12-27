import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import crypto from 'node:crypto';
import { startAuthProxy } from '../src/authproxy.js';
import { generateSelfSigned } from '../src/selfsigned.js';

// The share proxy's link and login cookies, over HTTP with a fake clock.

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const START = 1_800_000_000_000;
const LOGIN = { username: 'ann', password: 'open sesame' };
const KEY = crypto.randomBytes(32);
const cert = generateSelfSigned({ ipAddresses: ['127.0.0.1'], dnsNames: ['localhost'] });
const basic = (user = LOGIN.username, pass = LOGIN.password) => 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');

// An app answering every request with `headers()`.
async function upstream(t, headers = () => ({})) {
  const server = http.createServer((req, res) => { res.writeHead(200, headers(req)); res.end('ok'); });
  server.on('upgrade', (req, socket) => {
    socket.on('error', () => {});
    socket.end('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); server.closeAllConnections(); });
  return server.address().port;
}

// A proxy in front of `target` (a port or a function) whose clock is `clock.t`.
async function share(t, target, opts = {}, clock = { t: START }) {
  const proxy = await startAuthProxy(typeof target === 'function' ? target : () => target,
    { ...LOGIN, appId: 'app', loginKey: KEY, now: () => clock.t, ...opts });
  t.after(() => proxy.close());
  return { proxy, clock, secure: Boolean(opts.tls) };
}

function get({ proxy, secure }, { path = '/', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    (secure ? https : http).get({ host: '127.0.0.1', port: proxy.port, path, headers, agent: false, rejectUnauthorized: false }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, set: res.headers['set-cookie'] ?? [] }));
    }).on('error', reject);
  });
}

// The whole response head of a WebSocket-shaped upgrade over plain HTTP.
function upgrade({ proxy }, headers = {}) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(proxy.port, '127.0.0.1', () => {
      const extra = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('');
      socket.write(`GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n${extra}\r\n`);
    });
    let buf = '';
    socket.on('data', (d) => { buf += d; });
    socket.on('close', () => resolve(buf));
    socket.on('error', reject);
  });
}

const signIn = (s) => get(s, { path: `/?__hubauth=${s.proxy.token}` });
const logIn = (s, headers = {}) => get(s, { headers: { authorization: basic(), ...headers } });
const pair = (setCookie) => setCookie.split(';')[0];
const linkCookie = async (s) => pair((await signIn(s)).set[0]);
const loginCookie = async (s) => pair((await logIn(s)).set[0]);
const status = async (s, cookie) => (await get(s, { headers: { cookie } })).status;

// A browser's cookies for ONE host: keyed by name alone (ports don't count), a
// plain-HTTP origin can't overwrite a `Secure` cookie, which is sent over HTTPS only.
function jar() {
  const cookies = new Map();
  return {
    cookies,
    take(secure, setCookies) {
      for (const line of setCookies) {
        const [first, ...attrs] = line.split('; ');
        const eq = first.indexOf('=');
        const name = first.slice(0, eq);
        if (!secure && cookies.get(name)?.secure) continue;
        const maxAge = attrs.find((a) => a.startsWith('Max-Age='));
        cookies.set(name, { value: first.slice(eq + 1), secure: attrs.includes('Secure'), maxAge: maxAge && Number(maxAge.slice(8)) });
      }
    },
    header: (secure) => [...cookies].filter(([, c]) => secure || !c.secure).map(([n, c]) => `${n}=${c.value}`).join('; '),
    async get(s, { path, headers = {} } = {}) {
      const res = await get(s, { path, headers: { cookie: this.header(s.secure), ...headers } });
      this.take(s.secure, res.set);
      return res;
    },
    signIn(s) { return this.get(s, { path: `/?__hubauth=${s.proxy.token}` }); },
    logIn(s) { return this.get(s, { headers: { authorization: basic() } }); },
  };
}

// Invariant: the link cookie is kept for 30 days by the browser, holds for as long as its share whatever the clock or the login, and on no other share.
test('the link cookie outlives the browser and lasts as long as its share', async (t) => {
  const port = await upstream(t);
  const s = await share(t, port);
  const browser = jar();
  await browser.signIn(s);
  assert.deepEqual([...browser.cookies.values()].map((c) => c.maxAge), [30 * DAY / 1000]);
  s.clock.t += 31 * DAY;
  s.proxy.setCredentials({ username: 'bob', password: 'other' });
  assert.equal((await browser.get(s)).status, 200);
  assert.equal((await browser.get(await share(t, port))).status, 401);
});

// Invariant: a Basic-Auth login yields a cookie that authenticates requests and upgrades without it; a wrong login yields none.
test('a Basic Auth request gets a login cookie that works alone', async (t) => {
  const s = await share(t, await upstream(t));
  const cookie = await loginCookie(s);
  assert.equal(await status(s, cookie), 200);
  assert.match(await upgrade(s, { Cookie: cookie }), /^HTTP\/1\.1 101/);
  const wrong = await get(s, { headers: { authorization: basic('ann', 'nope') } });
  assert.deepEqual([wrong.status, wrong.set], [401, []]);
});

// Invariant: no upgrade response carries a cookie.
test('an upgrade never sets a cookie', async (t) => {
  const s = await share(t, await upstream(t));
  const cookie = await loginCookie(s);
  const fresh = await upgrade(s, { Authorization: basic() });
  s.clock.t += 2 * DAY;
  const due = await upgrade(s, { Cookie: cookie });
  for (const raw of [fresh, due]) {
    assert.match(raw, /^HTTP\/1\.1 101/);
    assert.doesNotMatch(raw, /set-cookie/i);
  }
});

// Invariant: a login made while the app isn't serving still gets its cookie, on the 503.
test('a login made while the app is down is kept', async (t) => {
  const app = await upstream(t);
  let port = null;
  const s = await share(t, () => port);
  const down = await logIn(s);
  assert.deepEqual([down.status, down.set.length], [503, 1]);
  port = app;
  assert.equal(await status(s, pair(down.set[0])), 200);
});

// Invariant: the app's error statuses, the 502 and the 503 of an app that goes down mid-request all carry the login cookie.
test('whatever answers a request past the gate carries the login', async (t) => {
  let cut = false; // whether the app drops the connection instead of answering
  const app = http.createServer((req, res) => {
    if (cut) return req.socket.destroy();
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  t.after(() => { app.close(); app.closeAllConnections(); });
  const { port } = app.address();
  let targets = [];
  const s = await share(t, () => (targets.length > 1 ? targets.shift() : targets[0]));
  const answer = async (...ports) => {
    targets = ports;
    const res = await logIn(s);
    return [res.status, res.set.length];
  };
  assert.deepEqual(await answer(port), [404, 1]);
  cut = true;
  assert.deepEqual(await answer(port), [502, 1]);
  assert.deepEqual(await answer(port, null), [503, 1]);
});

// Invariant: a login cookie holds on another proxy with the same key, app and login.
test('a login cookie works on a new proxy with the same key, app and login', async (t) => {
  const port = await upstream(t);
  const cookie = await loginCookie(await share(t, port));
  assert.equal(await status(await share(t, port), cookie), 200);
});

// Invariant: any change of the login, one that keeps the joined text of its halves included, refuses the cookie from the next request; a Basic Auth login sent along with that stale cookie gets a working one.
test('changing the username, or the password, ends a login cookie at once', async (t) => {
  const port = await upstream(t);
  for (const change of [{ username: 'bob' }, { password: 'other' }, { username: 'anno', password: 'pen sesame' }]) {
    const s = await share(t, port);
    const cookie = await loginCookie(s);
    assert.equal(await status(s, cookie), 200);
    s.proxy.setCredentials(change);
    assert.equal(await status(s, cookie), 401, JSON.stringify(change));
    const now = { ...LOGIN, ...change };
    const again = await get(s, { headers: { cookie, authorization: basic(now.username, now.password) } });
    assert.equal(again.set.length, 1, JSON.stringify(change));
    assert.equal(await status(s, pair(again.set[0])), 200);
  }
});

// Invariant: a login cookie is refused from 30 days after it was issued, by the server's clock, and its timestamp can't be edited.
test('a login cookie ends 30 days after its last renewal', async (t) => {
  const s = await share(t, await upstream(t));
  const cookie = await loginCookie(s);
  s.clock.t = START + 30 * DAY - 1;
  assert.equal(await status(s, cookie), 200);
  s.clock.t = START + 30 * DAY;
  assert.equal(await status(s, cookie), 401);
  const forged = cookie.replace(`=${START}.`, `=${s.clock.t}.`);
  assert.notEqual(forged, cookie);
  assert.equal(await status(s, forged), 401);
});

// Invariant: a login cookie is renewed once it is a day old and not before, whatever other credentials come with it; a link cookie alone gets none.
test('regular use renews, but not on every response', async (t) => {
  const s = await share(t, await upstream(t));
  const link = await linkCookie(s);
  const cookie = await loginCookie(s);
  s.clock.t = START + 23 * HOUR;
  assert.deepEqual((await get(s, { headers: { cookie } })).set, []);
  assert.deepEqual((await logIn(s, { cookie })).set, []);
  s.clock.t = START + DAY;
  assert.deepEqual((await get(s, { headers: { cookie: link } })).set, []);
  assert.equal((await logIn(s, { cookie })).set.length, 1);
  const { set } = await get(s, { headers: { cookie: `${link}; ${cookie}` } });
  assert.equal(set.length, 1);
  assert.notEqual(pair(set[0]), cookie);
  s.clock.t = START + 30 * DAY;
  assert.equal(await status(s, cookie), 401);
  assert.equal(await status(s, pair(set[0])), 200);
});

// Invariant: one app's login cookie is refused by another app, even under that app's cookie name.
test('a login cookie works only for its own app', async (t) => {
  const port = await upstream(t);
  const a = await share(t, port, { appId: 'a' });
  const b = await share(t, port, { appId: 'b' });
  const [, valueA] = (await loginCookie(a)).split('=');
  const [nameB] = (await loginCookie(b)).split('=');
  assert.equal(await status(b, `${nameB}=${valueA}`), 401);
});

// Invariant: an app id that is no valid cookie name still gives cookies with valid names that work.
test('any app id makes a valid cookie name', async (t) => {
  const s = await share(t, await upstream(t), { appId: 'prøj ☃:k' });
  for (const cookie of [await linkCookie(s), await loginCookie(s)]) {
    assert.match(cookie, /^[A-Za-z0-9_-]+=/);
    assert.equal(await status(s, cookie), 200);
  }
});

// Invariant: a login cookie's value depends on the key, and doesn't carry the password.
test('the login cookie depends on the key', async (t) => {
  const port = await upstream(t);
  const s = await share(t, port);
  const mine = await loginCookie(s);
  const other = await loginCookie(await share(t, port, { loginKey: crypto.randomBytes(32) }));
  assert.notEqual(other, mine);
  assert.equal(await status(s, other), 401);
  assert.ok(!mine.includes(LOGIN.password));
});

// Invariant: two apps shared on one host don't replace each other's cookies.
test('two apps on one host keep both logins', async (t) => {
  const port = await upstream(t);
  const a = await share(t, port, { appId: 'a' });
  const b = await share(t, port, { appId: 'b' });
  const browser = jar();
  for (const s of [a, b]) { await browser.signIn(s); await browser.logIn(s); }
  assert.equal(browser.cookies.size, 4);
  for (const s of [a, b]) {
    const accepted = [];
    for (const [n, c] of browser.cookies) if (await status(s, `${n}=${c.value}`) === 200) accepted.push(n.split('_')[1]);
    assert.deepEqual(accepted.sort(), ['link', 'login']);
  }
});

// Invariant: cookies left by an HTTPS share don't stop a later HTTP share of the app from signing a browser in, nor the reverse.
test('switching between HTTPS and HTTP does not block login', async (t) => {
  const port = await upstream(t);
  const browser = jar();
  // Status with only the browser's cookie of `kind` for this scheme.
  const only = (s, kind) => status(s, [...browser.cookies]
    .filter(([n, c]) => n.startsWith(`hub_${kind}`) && c.secure === s.secure)
    .map(([n, c]) => `${n}=${c.value}`).join('; '));
  for (const tls of [cert, null, cert]) {
    const s = await share(t, port, { tls });
    await browser.signIn(s);
    assert.equal(await only(s, 'link'), 200, `link, tls ${Boolean(tls)}`);
    await browser.logIn(s);
    assert.equal(await only(s, 'login'), 200, `login, tls ${Boolean(tls)}`);
  }
});

// Invariant: a browser holds a link and a login cookie side by side, whichever came first.
test('link and login cookies do not replace each other', async (t) => {
  const s = await share(t, await upstream(t));
  for (const order of [['signIn', 'logIn'], ['logIn', 'signIn']]) {
    const browser = jar();
    for (const step of order) await browser[step](s);
    assert.equal(browser.cookies.size, 2, order.join());
    for (const [n, c] of browser.cookies) assert.equal(await status(s, `${n}=${c.value}`), 200, `${order.join()}: ${n}`);
  }
});

// Invariant: a response carrying a hub cookie keeps the app's cookies, other headers and browser caching but is closed to shared caches; any other response is the app's own.
test("the app's own cookies and caching survive", async (t) => {
  const cases = [
    { sent: { 'set-cookie': ['a=1; Path=/', 'b=2'] }, cache: 'private' },
    { sent: { 'cache-control': 'public, max-age=600, s-maxage=900' }, cache: 'max-age=600, private' },
    { sent: { 'cache-control': 'no-store' }, cache: 'no-store, private' },
    { sent: { 'cache-control': 'Public, S-MaxAge=9, Private, Max-Age=5' }, cache: 'Max-Age=5, private' },
    { sent: { 'cache-control': 'private="a, b", immutable' }, cache: 'immutable, private' },
    { sent: { 'cdn-cache-control': 'max-age=9', 'cloudflare-cdn-cache-control': 'max-age=9', 'surrogate-control': 'max-age=9' }, cache: 'private' },
  ];
  const date = new Date(START).toUTCString();
  const port = await upstream(t, (req) => ({ date, 'content-length': '2', 'x-app': 'yes', ...cases[Number(req.url.slice(1))].sent }));
  const s = await share(t, port);
  const own = (headers) => { const { connection, 'keep-alive': keepAlive, ...rest } = headers; return rest; };
  for (const [i, { sent, cache }] of cases.entries()) {
    const first = await get(s, { path: `/${i}`, headers: { authorization: basic() } });
    assert.equal(first.headers['cache-control'], cache, `case ${i}`);
    assert.equal(first.headers['x-app'], 'yes', `case ${i}`);
    assert.deepEqual(first.set.slice(0, -1), sent['set-cookie'] ?? [], `case ${i}`);
    for (const k of ['cdn-cache-control', 'cloudflare-cdn-cache-control', 'surrogate-control']) assert.equal(first.headers[k], undefined, k);
    const next = await get(s, { path: `/${i}`, headers: { cookie: pair(first.set.at(-1)) } });
    const direct = await get({ proxy: { port } }, { path: `/${i}` });
    assert.deepEqual(own(next.headers), own(direct.headers), `case ${i}`);
  }
});

// Invariant: the redirect that sets the link cookie is never stored by a cache.
test("the sign-in redirect can't be stored", async (t) => {
  const s = await share(t, await upstream(t));
  const res = await signIn(s);
  assert.deepEqual([res.status, res.headers['cache-control']], [302, 'no-store']);
});

// Invariant: both cookies are kept 30 days for every path, HttpOnly and SameSite=Lax, and Secure exactly when the proxy serves HTTPS.
test('cookie attributes', async (t) => {
  const port = await upstream(t);
  for (const tls of [cert, null]) {
    const s = await share(t, port, { tls });
    const lines = [(await signIn(s)).set[0], (await logIn(s)).set[0]];
    for (const line of lines) {
      const attrs = line.split('; ');
      for (const want of ['Path=/', 'Max-Age=2592000', 'HttpOnly', 'SameSite=Lax']) assert.ok(attrs.includes(want), line);
      assert.equal(attrs.includes('Secure'), Boolean(tls), line);
    }
  }
});

// Invariant: with the gate off no response sets a cookie.
test('a share with auth off sets no cookies', async (t) => {
  const port = await upstream(t);
  const old = await loginCookie(await share(t, port));
  const s = await share(t, port, { auth: false }, { t: START + 2 * DAY });
  for (const res of [await logIn(s), await signIn(s), await get(s, { headers: { cookie: old } })]) {
    assert.deepEqual([res.status, res.set], [200, []]);
  }
});
