// What a direct link's page shows, as a pure function of the listing and of what happened on the page before.

import type { BusyAction } from '@/hub';
import { canStart, failure, isUp } from './appView';
import { openTarget, type DirectLink } from './directLink';
import { mainAction, type MainAction } from './mainAction';
import type { App, Route } from './types';

/** What this page has seen and asked for. */
export interface Past {
  /** Nothing yet but an app that is down: the only state in which the page may start it by itself. */
  arrival: boolean;
  /** The last thing asked for here. */
  asked: 'start' | 'stop' | null;
  /** A start, this page's or another's, that hasn't led to a ready app. */
  midway: boolean;
}
export const ARRIVAL: Past = { arrival: true, asked: null, midway: false };

/** `past` after a listing or an action; the same object when nothing changed. */
export function nextPast(past: Past, app: App | undefined, busy: BusyAction | undefined): Past {
  const next = { ...past };
  if (busy === 'start' || busy === 'stop') next.asked = busy;
  if (busy === 'start') next.midway = true;
  if (app?.status === 'starting' || app?.status === 'unconfirmed') next.midway = true;
  else if (app && isUp(app.status) && !busy) next.midway = false;
  if (busy || (app && (app.status === 'starting' || isUp(app.status)))) next.arrival = false;
  return next.arrival === past.arrival && next.asked === past.asked && next.midway === past.midway ? past : next;
}

export type OpenView =
  | { kind: 'loading' }
  | { kind: 'offline' }
  | { kind: 'unknownApp' }
  | { kind: 'unknownRoute'; routes: Route[] }
  /** It can't be started. */
  | { kind: 'broken'; reason: string }
  /** `midway`: it was on its way up. `start`: the page is to start it now. */
  | { kind: 'stopped'; midway: boolean; start: boolean }
  | { kind: 'failed'; reason: string; log: string | null }
  | { kind: 'starting' }
  /** `reachable`: this browser can open the route's address. */
  | { kind: 'slow'; reason: string; reachable: boolean }
  | { kind: 'running'; reachable: boolean }
  /** On to the app. */
  | { kind: 'go'; url: string };

export interface OpenFacts {
  link: DirectLink;
  apps: App[] | null;
  /** The latest load failed. */
  offline: boolean;
  busy: BusyAction | undefined;
  actionError: string | undefined;
  past: Past;
  /** This load may start the app without a tap (`takeAutoStart`). */
  mayStart: boolean;
  pageHost: string;
  /** The page is inside a frame, which must not turn into the app. */
  framed: boolean;
}

export const linkedApp = (apps: App[] | null, link: DirectLink): App | undefined => apps?.find((a) => a.id === link.app);
export const linkedRoute = (app: App, link: DirectLink): Route | undefined =>
  (link.route === null ? app.routes[0] : app.routes.find((r) => r.path === link.route));

export function openView({ link, apps, offline, busy, actionError, past, mayStart, pageHost, framed }: OpenFacts): OpenView {
  if (offline) return { kind: 'offline' };
  if (!apps) return { kind: 'loading' };
  const app = linkedApp(apps, link);
  if (!app) return { kind: 'unknownApp' };
  const down = app.status === 'stopped' || app.status === 'crashed';
  // First: a broken manifest declares no routes.
  if (down && !canStart(app)) return { kind: 'broken', reason: app.manifestError ?? 'Its source was removed.' };
  const route = linkedRoute(app, link);
  if (!route) return { kind: 'unknownRoute', routes: app.routes };
  if (app.status === 'starting' || busy === 'start') return { kind: 'starting' };
  if (down) {
    if (actionError && past.asked === 'start') return { kind: 'failed', reason: actionError, log: null };
    const failed = past.midway ? failure(app) : null;
    if (failed) return { kind: 'failed', ...failed };
    return { kind: 'stopped', midway: past.midway, start: mayStart && past.arrival && !busy };
  }
  const url = openTarget(route, pageHost);
  if (app.status === 'unconfirmed') return { kind: 'slow', reason: app.error ?? 'no ready signal', reachable: !!url };
  if (url && !framed && !busy) return { kind: 'go', url };
  return { kind: 'running', reachable: !!url };
}

/** The page's main button: the app's, for the linked route and the address this browser reaches when one is known to be. */
export function openPageAction(app: App, route: Route, busy: BusyAction | undefined, pageHost: string): MainAction {
  const url = openTarget(route, pageHost);
  return mainAction({ ...app, routes: [url ? { ...route, urls: [url] } : route] }, busy);
}
