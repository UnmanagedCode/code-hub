import crypto from 'node:crypto';

// The cookies of a share's auth proxy (authproxy.js): their names, values and
// lifetimes, and what a response carrying one must look like.
//
// - link cookie: set by the sign-in link; a secret of this proxy, so it ends
//   with the share.
// - login cookie: set for a Basic-Auth login; `<issuedAt ms>.<HMAC>` over the
//   app id, that time and the CURRENT login, so it holds on any proxy with the
//   same key, app and login.
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const RENEW_AFTER_MS = 24 * 60 * 60 * 1000;

// Constant-time credential comparison. Hashing both sides to a fixed length
// first avoids timingSafeEqual's throw on unequal lengths and any length
// side-channel.
export function credsMatch(provided, expected) {
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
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

export function shareCookies({ appId, loginKey, secure, now }) {
  // Browsers ignore the port for cookies, so the app is part of the name. A
  // digest is a valid cookie name whatever the id holds, and stays short.
  const app = crypto.createHash('sha256').update(appId).digest().subarray(0, 16).toString('base64url');
  const nameOf = (kind) => `hub_${kind}${secure ? '_tls' : ''}_${app}`;
  const linkSecret = crypto.randomBytes(18).toString('base64url');
  const setCookie = (kind, value) =>
    `${nameOf(kind)}=${value}; Path=/; Max-Age=${MAX_AGE_MS / 1000}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
  const sign = (issuedAt, { username, password }) => crypto.createHmac('sha256', loginKey)
    .update(JSON.stringify([appId, issuedAt, username, password])).digest('base64url');
  // The age of a login cookie's value while it holds for `login`, else null.
  const loginAge = (value, login) => {
    const m = /^(\d{1,16})\.([\w-]+)$/.exec(value ?? '');
    if (!m || !credsMatch(m[2], sign(m[1], login))) return null;
    const age = now() - Number(m[1]);
    return age < MAX_AGE_MS ? age : null;
  };
  return {
    link: () => setCookie('link', linkSecret),
    login: (login) => { const at = String(now()); return setCookie('login', `${at}.${sign(at, login)}`); },
    // What a request's Cookie header proves.
    check(header, login) {
      const got = parseCookies(header);
      const link = got[nameOf('link')];
      const age = loginAge(got[nameOf('login')], login);
      return { byLink: !!link && credsMatch(link, linkSecret), byLogin: age !== null, renew: age !== null && age >= RENEW_AFTER_MS };
    },
  };
}

// One Cache-Control directive; a quoted value keeps its commas.
const DIRECTIVE = /[^\s,="]+(?:=(?:"(?:[^"\\]|\\.)*"|[^\s,"]*))?/g;

// The response `headers` (lower-case names) with `setCookie` added, kept out of
// shared caches; `headers` itself when there is no cookie.
export function withHubCookie(headers, setCookie) {
  if (!setCookie) return headers;
  // A CDN follows these instead of Cache-Control.
  const { 'cdn-cache-control': _cdn, 'cloudflare-cdn-cache-control': _cf, 'surrogate-control': _surrogate, ...out } = headers;
  const kept = (out['cache-control']?.match(DIRECTIVE) ?? []).filter((d) => !/^(public|s-maxage|private)(=|$)/i.test(d));
  out['cache-control'] = [...kept, 'private'].join(', ');
  out['set-cookie'] = [...(out['set-cookie'] ?? []), setCookie];
  return out;
}
