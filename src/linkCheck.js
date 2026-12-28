// Whether a new cloudflared link answers yet. Its host name is new each time, so
// a lookup made too early gets a "no such name" that the network's shared
// resolver keeps for a while, for every device behind it. The name is therefore
// asked for at its zone's own name servers, never through the system resolver.
import dns from 'node:dns';
import https from 'node:https';
import { setTimeout as sleep } from 'node:timers/promises';
import { REALM } from './authproxy.js';

// Cloudflare can take over half a minute after cloudflared prints the address to
// publish its name; the real-tunnel test in tests/smoke.real.test.mjs shows it.
export const LIMIT_MS = 60_000;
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

// An error in a word: its message can hold the link's address.
const codeOf = (e) => (e.name === 'AbortError' ? 'timed out' : e.code ?? e.name);

// Tries once a second until the link answers with the share proxy's own sign-in
// request, `signal` ends it or the limit passes. A cloudflared share is always
// gated, so nothing else is the app's link. When the limit passes, `onFailure`
// is told why the last finished try failed, without the link's address.
export async function linkAnswers(url, { signal, onFailure = () => {}, servers = zoneServers, ask = askServers, request = requestAt, pauseMs = PAUSE_MS, limitMs = LIMIT_MS } = {}) {
  const name = new URL(url).hostname;
  const zone = name.slice(name.indexOf('.') + 1);
  const end = new AbortController();
  const stop = () => end.abort();
  const timer = setTimeout(stop, limitMs);
  timer.unref();
  signal?.addEventListener('abort', stop);
  if (signal?.aborted) stop();
  const ended = new Promise((_, reject) => { end.signal.addEventListener('abort', () => reject(end.signal.reason)); });
  ended.catch(() => {});
  // A lookup can't be cancelled, so the end doesn't wait for one.
  const orEnd = (step) => Promise.race([step, ended]);
  let zoneAt = [];
  let why = null;
  try {
    while (!end.signal.aborted) {
      let step = 'name server lookup';
      try {
        if (!zoneAt.length) zoneAt = await orEnd(servers(zone));
        if (zoneAt.length) {
          step = 'name lookup';
          const [address] = await orEnd(ask(zoneAt, name));
          step = 'connection';
          const { status, authenticate } = await orEnd(request(address, name, end.signal));
          if (status === 401 && authenticate === `Basic realm="${REALM}"`) return true;
          why = `status ${status}${status === 401 ? " without the share's sign-in" : ''}`;
        } else why = `${step}: none found`;
      } catch (e) { // not yet
        if (!end.signal.aborted) why = `${step}: ${codeOf(e)}`;
        else why ??= `${step}: no answer in time`;
      }
      await sleep(pauseMs, null, { signal: end.signal }).catch(() => {});
    }
    if (!signal?.aborted) onFailure(why);
    return false;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

let check = linkAnswers;

// Test seam: replace the check itself (`fn(url, { signal, onFailure })` →
// whether the link answers; null restores the real one).
export function _setLinkCheck(fn) { check = fn ?? linkAnswers; }

const links = new Map(); // url → { state: 'wait' | 'works' | 'failed', stop: AbortController }

// Begin checking `url`, the link of the app `id`. Resolves once it is over, never
// rejects. A link that didn't answer is logged once, without its address.
export async function begin(url, id) {
  forget(url);
  const link = { state: 'wait', stop: new AbortController() };
  links.set(url, link);
  const { signal } = link.stop;
  const log = (why) => console.error(`[linkCheck] ${id}: its new link didn't answer: ${why}`);
  const ended = new Promise((resolve) => { signal.addEventListener('abort', () => resolve(false)); });
  const works = await Promise.race([ended, Promise.resolve().then(() => check(url, { signal, onFailure: log }))]).catch((e) => {
    log(codeOf(e));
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
