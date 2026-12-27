// The addresses a share hands out, one set per route of the shared app. Pure:
// appManager supplies the live share's base addresses and token, and adds each
// link's QR.

import { joinRoute } from './appUrls.js';

// The sign-in token goes in the query, before any fragment: a browser never
// sends what follows `#` to the server (see authproxy.js).
function withToken(url, token) {
  const hash = url.indexOf('#');
  const head = hash === -1 ? url : url.slice(0, hash);
  const sep = head.includes('?') ? '&' : '?';
  return `${head}${sep}__hubauth=${encodeURIComponent(token)}${url.slice(head.length)}`;
}

// `bases`: the share's base addresses, primary first. `token`: null when the
// share is not gated. Each entry's `urls` are the clean addresses; `openUrl` is
// the one to hand out.
export function shareLinks({ bases, token, routes }) {
  return routes.map(({ name, path }) => {
    const urls = bases.map((base) => joinRoute(base, path));
    return { name, path, urls, openUrl: token === null ? urls[0] : withToken(urls[0], token) };
  });
}
