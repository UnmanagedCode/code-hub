// Which browser requests may change something, from the headers a page cannot set.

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
