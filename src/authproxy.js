import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream';

// A local HTTP reverse proxy that fronts a shared app and forwards
// authenticated traffic (including WebSocket upgrades) to the app's port on
// localhost, asked for on every request. It sits between cloudflared/tailscaled/LAN clients and the app.
// In-process (not a child): a single localhost upstream is a tiny
// surface, and the WS-upgrade → raw-socket pipe is a well-known pattern —
// this keeps deps at express+qrcode. The proxy does NOT survive a code-hub
// restart (by design; the caller tears down the orphaned child and the user
// re-shares).
//
// Per-request auth resolves in order: a valid `?__hubauth=` token (query)
// sets an httpOnly session cookie and 302-redirects to the token-stripped
// URL; else a valid `hub_auth` cookie forwards the request; else valid HTTP
// Basic Auth forwards it (curl/API-client fallback); else 401. This keeps
// credentials out of the document URL entirely — a credentialed URL breaks
// any shared app's relative `fetch()` calls in Chromium. WS upgrades accept
// a valid `?__hubauth=` token, cookie or Basic Auth (a non-browser WS client
// can't follow the redirect or keep a cookie). No cookie is set on an upgrade,
// and every `__hubauth` param is removed from the request line forwarded
// upstream.
//
// `auth: false` (LAN shares only) skips all of the above: requests and
// upgrades forward with no gate (`__hubauth` is still removed from upgrade
// request lines), no creds/token exist.
//
// `tls: { key, cert }` (LAN shares only) makes the proxy serve HTTPS instead of
// plain HTTP, so the token/cookie/Basic-Auth are encrypted on the LAN hop; the
// session cookie then also gets the `Secure` attribute. Tunnel AND tailscale
// shares never pass `tls` — cloudflared (off-machine) and tailscaled (on this
// machine) each terminate TLS upstream and forward plain HTTP to this proxy,
// so a `Secure` cookie would be silently dropped there. Same reasoning, two
// causes.
//
// While the app isn't serving there is no target: past the gate, requests and
// upgrades get 503 and nothing is connected to.

const REALM = 'code-hub share';
const COOKIE_NAME = 'hub_auth';

// Constant-time credential comparison. Hashing both sides to a fixed length
// first avoids timingSafeEqual's throw on unequal lengths and any length
// side-channel.
function credsMatch(provided, expected) {
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function isAuthed(req, expected) {
  const h = req.headers['authorization'] || '';
  const m = /^Basic\s+(.+)$/i.exec(h);
  if (!m) return false;
  let decoded;
  try { decoded = Buffer.from(m[1], 'base64').toString('utf8'); }
  catch { return false; }
  return credsMatch(decoded, expected);
}

// Hand-rolled Cookie header parse (no dependency): `k1=v1; k2=v2`.
function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    if (k) out[k] = part.slice(eq + 1).trim();
  }
  return out;
}

function isCookieAuthed(req, cookieSecret) {
  const val = parseCookies(req.headers['cookie'])[COOKIE_NAME];
  return !!val && credsMatch(val, cookieSecret);
}

// Reconstruct the raw header block from req.rawHeaders (name/value pairs),
// preserving order and casing (matters for Sec-WebSocket-* on upgrades).
function rawHeaderLines(rawHeaders) {
  let out = '';
  for (let i = 0; i < rawHeaders.length; i += 2) {
    out += `${rawHeaders[i]}: ${rawHeaders[i + 1]}\r\n`;
  }
  return out;
}

// The proxy relays no trailers, and Node's `http.request`/`writeHead` throw on a
// `Trailer` header whose message is not chunked.
function withoutTrailer({ trailer, ...headers }) {
  return headers;
}

// Splits every `__hubauth` param out of a raw request-target. Returns
// { url, token }: `url` without those params (other params, path and fragment
// byte-for-byte; a `?` the removal empties is dropped) and `token` = the first
// such value, or null. Names are decoded like URLSearchParams so an encoded
// spelling can neither authenticate nor survive upstream.
function splitHubauth(rawUrl) {
  const hash = rawUrl.indexOf('#');
  const fragment = hash === -1 ? '' : rawUrl.slice(hash);
  const beforeHash = hash === -1 ? rawUrl : rawUrl.slice(0, hash);
  const q = beforeHash.indexOf('?');
  if (q === -1) return { url: rawUrl, token: null };
  const path = beforeHash.slice(0, q);
  let token = null;
  let found = false;
  const kept = [];
  for (const segment of beforeHash.slice(q + 1).split('&')) {
    // The leading '&' stops URLSearchParams from stripping a '?' that opens
    // the segment, which the URL parser (given the whole query) keeps.
    const [[name, value] = []] = new URLSearchParams(`&${segment}`);
    if (name === '__hubauth') {
      found = true;
      if (token === null) token = value;
    } else kept.push(segment);
  }
  if (!found) return { url: rawUrl, token: null };
  return { url: path + (kept.length ? `?${kept.join('&')}` : '') + fragment, token };
}

// The `?…` of a request-target, or '' when it has none.
function queryOf(target) {
  const [beforeHash] = target.split('#', 1);
  const q = beforeHash.indexOf('?');
  return q === -1 ? '' : beforeHash.slice(q);
}

const NOT_SERVING_RETRY_S = 3;
const NOT_SERVING_TEXT = 'This app is not running right now.';
const NOT_SERVING_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="${NOT_SERVING_RETRY_S}">
<title>App not running</title>
<style>
:root { color-scheme: light dark; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; font-family: system-ui, sans-serif; }
p { max-width: 24rem; padding: 1.5rem; line-height: 1.5; text-align: center; }
</style>
</head>
<body><p>${NOT_SERVING_TEXT} It may be restarting; this page tries again by itself.</p></body>
</html>
`;

// The answer while there is no target. The page reloads itself without a script.
function answerNotServing(req, res) {
  const page = /\btext\/html\b/i.test(req.headers.accept || '');
  res.writeHead(503, {
    'Content-Type': page ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'Retry-After': String(NOT_SERVING_RETRY_S),
  });
  res.end(page ? NOT_SERVING_PAGE : `${NOT_SERVING_TEXT}\n`);
}

// Start an auth proxy in front of the port `target()` returns, called on every
// request and upgrade so that no port is kept past the app that held it; null
// means the app isn't serving. Resolves once it is listening. Returns { port,
// hosts, auth, username, password, token, setCredentials(), setAuth(), setTls(),
// dropConnections(), close() }.
// The password is the caller's `password` (an app's default share login — see
// appManager.share) or, when none is given, CSPRNG-generated; the token and
// cookie secret are always CSPRNG-generated per call. All are held in memory
// only (never logged/persisted; the cookie secret is never even returned —
// only its cookie form matters). `host` defaults to loopback-only (cloudflared and
// tailscale shares); a LAN share passes '0.0.0.0' so other devices can
// reach the proxy directly, or an ARRAY of specific LAN IPs when it needs to
// leave a particular port free on the other addresses (the fixed-port LAN
// share — see appManager.share). Every address in the array gets its own
// server sharing one handler/credentials/token, all listening on the SAME
// port: `port` defaults to 0 (kernel-assigned, resolved from the first bind
// and reused for the rest), or pins a specific port. A bind that fails
// rejects with Node's error (`code: 'EADDRINUSE'`) after closing any servers
// already bound, so a partial bind is never leaked.
//
// Secrets (password/token/cookie secret) ALWAYS exist, even when
// starting with `auth: false` — this is what lets `setAuth(true)` gate the
// proxy later with no restart and no new token, so a URL/QR handed out while
// unauthed (or before an off→on toggle) stays valid for the proxy's whole
// lifetime. `auth: false` only skips the gate itself: HTTP requests and
// WS upgrades forward with no gate (`__hubauth` is still removed from upgrade
// request lines), and `username`/`password` read as
// `null` (they're hidden, not absent) until auth is turned on.
export async function startAuthProxy(target, { username = 'hub', password = null, host = '127.0.0.1', port = 0, auth = true, tls = null } = {}) {
  let currentUsername = username;
  let currentPassword = password ?? crypto.randomBytes(18).toString('base64url');
  let currentAuth = auth;
  const token = crypto.randomBytes(18).toString('base64url');
  const cookieSecret = crypto.randomBytes(18).toString('base64url');
  const secureCookie = Boolean(tls); // add `Secure` only when this hop is HTTPS
  const sockets = new Set();
  const upstreams = new Set(); // the open requests and upgrade sockets to the app
  const trackUpstream = (up) => {
    upstreams.add(up);
    up.on('close', () => upstreams.delete(up));
  };

  // Recomputed per call (not cached) so an in-place credential edit
  // (setCredentials) takes effect on the very next request.
  const isGateAuthed = (req) => isCookieAuthed(req, cookieSecret) || isAuthed(req, `${currentUsername}:${currentPassword}`);

  const handler = (req, res) => {
    const forward = () => {
      const port = target();
      if (port === null) { answerNotServing(req, res); return; }
      const up = http.request(
        { host: '127.0.0.1', port, method: req.method, path: req.url, headers: withoutTrailer(req.headers) },
        (upRes) => {
          res.writeHead(upRes.statusCode || 502, withoutTrailer(upRes.headers));
          pipeline(upRes, res, () => {}); // a response the app cuts off ends for the client too
        },
      );
      trackUpstream(up);
      up.on('error', () => {
        req.resume(); // the rest of a body nothing reads any more
        if (res.destroyed) return;
        if (res.headersSent) res.destroy();
        else if (target() === null) answerNotServing(req, res);
        else { res.writeHead(502); res.end(); }
      });
      // The client gave up: so does its request to the app.
      res.on('close', () => { if (!res.writableFinished) up.destroy(); });
      req.pipe(up);
    };

    if (!currentAuth) { forward(); return; }

    // Any target parses as a path under a fixed host; `new URL(req.url, base)`
    // throws on some (`//`) and reads `//host/p` as another host.
    const reqUrl = new URL(`http://placeholder/${req.url.replace(/^[/\\]+/, '')}`);
    const providedToken = reqUrl.searchParams.get('__hubauth');

    // Token beats an existing cookie on purpose: it's how the first,
    // unauthenticated load of the share link becomes authenticated, and a
    // stale/foreign cookie must never shadow a fresh, valid token.
    if (providedToken !== null && credsMatch(providedToken, token)) {
      // `Secure` is added only for an HTTPS proxy (LAN TLS): the browser talks
      // https directly, so the cookie rides an encrypted hop. Plain-LAN,
      // tunnel and tailscale shares serve http on this hop (cloudflared and
      // tailscaled both terminate TLS upstream and forward http here), where
      // `Secure` would make the browser silently drop the cookie.
      const cookie = `${COOKIE_NAME}=${cookieSecret}; Path=/; HttpOnly; SameSite=Lax${secureCookie ? '; Secure' : ''}`;
      res.writeHead(302, {
        'Set-Cookie': cookie,
        // The query is the request's own, byte for byte less the token.
        // One leading slash: removing dot segments can leave `//host`, which a
        // browser follows off the share.
        Location: reqUrl.pathname.replace(/^\/+/, '/') + queryOf(splitHubauth(req.url).url),
      });
      res.end();
      return;
    }

    if (!isGateAuthed(req)) {
      res.writeHead(401, {
        'WWW-Authenticate': `Basic realm="${REALM}"`,
        'Content-Type': 'text/plain',
      });
      res.end('Authentication required\n');
      return;
    }
    forward();
  };

  // HTTPS when a cert is supplied (LAN TLS), else plain HTTP. The upgrade
  // handler and raw-socket upstream pipe below are identical either way — an
  // https server transparently hands the `upgrade` handler a TLS-wrapped
  // inbound socket, and the upstream leg is always a plain net.connect to
  // localhost.
  //
  // One server per bind address, all sharing the single `handler`, the
  // credentials/token/cookie secret closed over above, and the `sockets` set —
  // one proxy identity, N listeners.
  const makeServer = () => {
    const server = tls ? https.createServer(tls, handler) : http.createServer(handler);

    // WebSocket / other upgrades: gate (token, cookie or Basic; no cookie is
    // set), then pipe raw sockets to the upstream with `__hubauth` removed
    // from the request line whether or not the gate is on.
    server.on('upgrade', (req, socket, head) => {
      socket.on('error', () => socket.destroy()); // Node leaves an upgraded socket without a handler
      const { url: upstreamUrl, token: providedToken } = splitHubauth(req.url);
      const tokenOk = providedToken !== null && credsMatch(providedToken, token);
      if (currentAuth && !tokenOk && !isGateAuthed(req)) {
        socket.write(`HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Basic realm="${REALM}"\r\nConnection: close\r\n\r\n`);
        socket.destroy();
        return;
      }
      const port = target();
      if (port === null) {
        socket.write(`HTTP/1.1 503 Service Unavailable\r\nCache-Control: no-store\r\nRetry-After: ${NOT_SERVING_RETRY_S}\r\nConnection: close\r\n\r\n`);
        socket.destroy();
        return;
      }
      const up = net.connect(port, '127.0.0.1', () => {
        up.write(`${req.method} ${upstreamUrl} HTTP/1.1\r\n${rawHeaderLines(req.rawHeaders)}\r\n`);
        if (head && head.length) up.write(head);
        up.pipe(socket);
        socket.pipe(up);
      });
      trackUpstream(up);
      // Tear the pair down together so neither side lingers (and close() drops both).
      up.on('error', () => socket.destroy());
      up.on('close', () => socket.destroy());
      socket.on('close', () => up.destroy());
    });

    // Track connections so close() can drop lingering (e.g. WS) sockets promptly.
    server.on('connection', (s) => {
      sockets.add(s);
      s.on('close', () => sockets.delete(s));
    });
    return server;
  };

  const listenOn = (server, h, p) => new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(p, h, () => {
      server.removeListener('error', reject);
      resolve(server.address().port);
    });
  });

  const hosts = Array.isArray(host) ? host : [host];
  const servers = [];
  // `bound` starts as the requested port and becomes the kernel-assigned one
  // after the first listen, so every subsequent address reuses that same port.
  let bound = port;
  try {
    for (const h of hosts) {
      const s = makeServer();
      servers.push(s);
      bound = await listenOn(s, h, bound);
    }
  } catch (e) {
    for (const s of servers) s.close(); // never leak a partial bind
    throw e;
  }

  return {
    port: bound,
    hosts,
    get auth() { return currentAuth; },
    get username() { return currentAuth ? currentUsername : null; },
    get password() { return currentAuth ? currentPassword : null; },
    token,
    // Mutates the expected Basic-Auth creds in place — no restart, so
    // the share URL/token/proxy port never change. Only meaningful when
    // `auth` is true; the caller (appManager) guards against calling
    // this on a no-auth share.
    setCredentials({ username: u, password: p } = {}) {
      if (u) currentUsername = u;
      if (p) currentPassword = p;
    },
    // Flips the gate itself in place — no restart, no new token/creds.
    // The token is never regenerated on a toggle, so a token URL (and its
    // QR) issued while gated keeps working after the gate turns off; a
    // plain URL/QR issued while ungated does NOT work after re-gating (no
    // token → 401), so the listing's share links follow `auth`. The caller
    // (appManager) persists the new state and only allows this for LAN shares
    // (every other kind is always gated).
    setAuth(enabled) { currentAuth = !!enabled; },
    // Swaps the certificate for new TLS connections — no restart, so the
    // share URL/token/proxy port never change. A no-op for a plain-HTTP proxy.
    setTls({ key, cert }) {
      if (!tls) return;
      for (const s of servers) s.setSecureContext({ key, cert });
    },
    // Ends every request and upgrade in flight to the app: one not yet answered
    // gets what `target()` calls for now, any other connection is cut.
    dropConnections() {
      for (const up of upstreams) up.destroy();
    },
    close() {
      for (const s of servers) s.close();
      for (const s of sockets) { try { s.destroy(); } catch { /* gone */ } }
      sockets.clear();
    },
  };
}
