// Direct links: `<hub base>/?open=<app id>&route=<path>`.

import { safeHref } from './safeHref';
import type { Route, Tunnel } from './types';

export interface DirectLink {
  app: string;
  /** A declared route's path; null: the app's first route. */
  route: string | null;
}

export function parseDirectLink(search: string): DirectLink | null {
  const q = new URLSearchParams(search);
  const app = q.get('open');
  return app ? { app, route: q.get('route') } : null;
}

/** The direct link of an app's route, on the hub that serves `pageUrl`. */
export function directLinkUrl(pageUrl: string, id: string, path: string): string {
  const url = new URL('./', pageUrl);
  url.search = new URLSearchParams({ open: id, route: path }).toString();
  return url.href;
}

const isLoopback = (host: string) => host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127(\.\d{1,3}){3}$/.test(host);

/**
 * The route's address that a browser showing this page on `pageHost` can reach, or null when none is known to be.
 * On loopback the browser runs on the hub's own machine, or on one that forwards to it.
 */
export function openTarget(route: Route, pageHost: string): string | null {
  const reaches = (u: string) => !!safeHref(u) && (isLoopback(pageHost) || new URL(u).hostname === pageHost);
  const candidates = isLoopback(pageHost) ? route.urls.slice(0, 1) : route.urls;
  return candidates.find(reaches) ?? null;
}

/** The link that a share has for a route, already signed in; null when there is none to hand out. */
export function shareLinkOf(tunnel: Tunnel | null, route: Route): string | null {
  const link = tunnel?.links.find((l) => l.path === route.path && l.name === route.name) ?? tunnel?.links.find((l) => l.path === route.path);
  return link && safeHref(link.openUrl) ? link.openUrl : null;
}

/** The link of an app's share for a route, at the page's own host for a network share: its `openUrl` is built on its first address only. */
export function sharedTarget(tunnel: Tunnel | null, route: Route, pageHost: string): string | null {
  const link = shareLinkOf(tunnel, route);
  if (!link || tunnel!.kind !== 'lan') return link;
  const url = new URL(link);
  url.hostname = pageHost;
  return url.href;
}

/**
 * Whether this page load may start its app without a tap: the server said so (src/webui.js), and it is a fresh
 * navigation. A reload, Back or a restored tab could revive an app the owner has stopped. True at most once.
 */
export function takeAutoStart(): boolean {
  const meta = document.querySelector<HTMLMetaElement>('meta[name=code-hub-auto-start]');
  meta?.remove();
  const [load] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  return meta?.content === 'yes' && load?.type === 'navigate';
}
