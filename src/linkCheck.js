// Whether a new cloudflared link answers yet. Its host name is new each time, so
// a lookup made too early gets a "no such name" that the network's shared
// resolver keeps for a while, for every device behind it. The name is therefore
// asked for at its zone's own name servers, never through the system resolver.
import dns from 'node:dns';
import https from 'node:https';
import { setTimeout as sleep } from 'node:timers/promises';
import { REALM } from './authproxy.js';

const LIMIT_MS = 30_000;
const PAUSE_MS = 1000;
const TRY_MS = 5000;

// Name servers' addresses. These names exist, so looking them up leaves nothing
// negative behind.
async function zoneServers(zone) {
  const names = await dns.promises.resolveNs(zone);
  const found = await Promise.allSettled(names.map((n) => dns.promises.resolve4(n)));
  return found.flatMap((f) => (f.status === 'fulfilled' ? f.value : []));
}

function askServers(servers, name) {
  const resolver = new dns.promises.Resolver({ timeout: TRY_MS / 2, tries: 1 });
  resolver.setServers(servers);
  return resolver.resolve4(name);
}

// GET https://<name>/ at `address`: { status, authenticate }.
function requestAt(address, name, signal) {
  return new Promise((resolve, reject) => {
    const req = https.get({ host: address, servername: name, headers: { host: name }, path: '/', agent: false, signal: AbortSignal.any([signal, AbortSignal.timeout(TRY_MS)]) }, (res) => {
      res.resume();
      resolve({ status: res.statusCode, authenticate: res.headers['www-authenticate'] });
    });
    req.on('error', reject);
  });
}

// Tries once a second until the link answers with the share proxy's own sign-in
// request, `signal` ends it or the limit passes. A cloudflared share is always
// gated, so nothing else is the app's link.
export async function linkAnswers(url, { signal, servers = zoneServers, ask = askServers, request = requestAt, pauseMs = PAUSE_MS, limitMs = LIMIT_MS } = {}) {
  const name = new URL(url).hostname;
  const zone = name.slice(name.indexOf('.') + 1);
  const until = AbortSignal.any([signal ?? new AbortController().signal, AbortSignal.timeout(limitMs)]);
  let zoneAt = [];
  while (!until.aborted) {
    try {
      if (!zoneAt.length) zoneAt = await servers(zone);
      if (zoneAt.length) {
        const [address] = await ask(zoneAt, name);
        const { status, authenticate } = await request(address, name, until);
        if (status === 401 && authenticate === `Basic realm="${REALM}"`) return true;
      }
    } catch { /* not yet */ }
    await sleep(pauseMs, null, { signal: until }).catch(() => {});
  }
  return false;
}

let check = linkAnswers;

// Test seam: replace the check itself (`fn(url, { signal })` → whether the link
// answers; null restores the real one).
export function _setLinkCheck(fn) { check = fn ?? linkAnswers; }

const links = new Map(); // url → { state: 'wait' | 'works' | 'failed', stop: AbortController }

// Begin checking `url`, again when it was checked before. Resolves once it is
// over, never rejects.
export async function begin(url) {
  forget(url);
  const link = { state: 'wait', stop: new AbortController() };
  links.set(url, link);
  const { signal } = link.stop;
  const ended = new Promise((resolve) => { signal.addEventListener('abort', () => resolve(false)); });
  const works = await Promise.race([ended, Promise.resolve().then(() => check(url, { signal }))]).catch((e) => {
    console.error(`[linkCheck] ${url}: ${e.message}`);
    return false;
  });
  link.state = works ? 'works' : 'failed';
}

// 'wait', 'works', 'failed', or null for a link never checked.
export const stateOf = (url) => links.get(url)?.state ?? null;

// The link is gone: end its check.
export function forget(url) {
  links.get(url)?.stop.abort();
  links.delete(url);
}
