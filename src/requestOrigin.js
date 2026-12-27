// Which browser requests may change something, or start an app without a tap, from
// the headers a page cannot set.

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function parse(url) {
  try { return new URL(url); } catch { return null; }
}

// No Origin (not a browser) passes. Else Origin must be an exactly serialized
// http(s) origin whose host and port equal Host's, read under Origin's scheme.
function originMatchesHost({ origin, host }) {
  if (origin === undefined) return true;
  const o = parse(origin);
  if (!o || (o.protocol !== 'http:' && o.protocol !== 'https:') || o.origin !== origin || !host) return false;
  const h = parse(`${o.protocol}//${host}`);
  if (!h || h.username || h.password || h.pathname !== '/' || h.search || h.hash) return false;
  return h.host === o.host;
}

// Refuses a write sent by another website's page. A browser puts Origin on every
// cross-origin POST, over plain http too.
export function refuseForeignWrites(req, res, next) {
  if (SAFE_METHODS.has(req.method) || originMatchesHost(req.headers)) return next();
  res.status(403).json({ error: 'refused: this request comes from another website (its Origin does not match Host)' });
}

// Whether the page this request loads may start an app without a tap: a top-level
// load the owner made (typed, a bookmark) or that came from this origin. Another
// website's link says cross-site or same-site, a frame says iframe, and a browser
// that sends neither header (plain http to a name or address, or an old one) is
// not trusted. A frame is never enough: another website can make code-conductor
// load one.
export function mayStartByItself(headers) {
  const site = headers['sec-fetch-site'];
  return headers['sec-fetch-dest'] === 'document' && (site === 'none' || site === 'same-origin');
}
