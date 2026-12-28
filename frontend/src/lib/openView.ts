// What a direct link's page shows, as a pure function of the listing and of what happened on the page before.

import type { BusyAction } from '@/hub';
import { canStart, failure, isUp, linkUnsure } from './appView';
import type { DirectLink } from './directLink';
import { mainAction, type PageAt } from './mainAction';
import type { App, Route } from './types';

/** What this page has seen and asked for. */
export interface Past {
  /** Nothing yet but one that this page would have to start or share: the only state in which it may do so by itself. */
  arrival: boolean;
  /** The app was seen up. */
  up: boolean;
  /** The last thing asked for here. */
  asked: 'start' | 'share' | 'stop' | null;
  /** A start, this page's or another's, that hasn't led to a ready app. */
  midway: boolean;
}
export const ARRIVAL: Past = { arrival: true, up: false, asked: null, midway: false };

/** `past` after a listing or an action; the same object when nothing changed. */
export function nextPast(past: Past, app: App | undefined, busy: BusyAction | undefined): Past {
  const next = { ...past };
  if (busy === 'start' || busy === 'share' || busy === 'stop') next.asked = busy;
  if (busy === 'start') next.midway = true;
  if (app?.status === 'starting' || app?.status === 'unconfirmed') next.midway = true;
  else if (app && isUp(app.status) && !busy) next.midway = false;
  if (app && isUp(app.status)) {
    next.up = true;
    // While `check` runs the page doesn't know yet.
    if (app.here.direct === 'yes' || (app.here.direct === 'no' && app.here.link !== 'no')) next.arrival = false;
  } else if (past.up) next.arrival = false;
  if (busy || app?.status === 'starting') next.arrival = false;
  return next.arrival === past.arrival && next.up === past.up && next.asked === past.asked && next.midway === past.midway ? past : next;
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
  | { kind: 'linking' }
  /** The app is up and its link isn't. */
  | { kind: 'noLink'; reason: string }
  /** `unreached`: this device needs a share to open it. */
  | { kind: 'slow'; reason: string; unreached: boolean }
  /** `share`: the page is to see to a share now. */
  | { kind: 'running'; unreached: boolean; share: boolean }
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
  /** This load may start or share the app without a tap (`takeAutoStart`). */
  mayStart: boolean;
  page: PageAt;
  /** The page is inside a frame, which must not turn into the app. */
  framed: boolean;
}

export const linkedApp = (apps: App[] | null, link: DirectLink): App | undefined => apps?.find((a) => a.id === link.app);
export const linkedRoute = (app: App, link: DirectLink): Route | undefined =>
  (link.route === null ? app.routes[0] : app.routes.find((r) => r.path === link.route));

export function openView({ link, apps, offline, busy, actionError, past, mayStart, page, framed }: OpenFacts): OpenView {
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
  const action = mainAction(app, busy, route, page);
  const unreached = action.kind === 'share';
  if (action.kind === 'wait' && action.for === 'link') return { kind: 'linking' };
  if (unreached && actionError && past.asked === 'share') return { kind: 'noLink', reason: actionError };
  if (unreached && app.here.linkError) return { kind: 'noLink', reason: app.here.linkError };
  if (app.status === 'unconfirmed') return { kind: 'slow', reason: app.error ?? 'no ready signal', unreached };
  // A link that wasn't seen to answer is left to a tap: its note is on this page.
  if (action.kind === 'open' && !framed && !busy && !linkUnsure(app)) return { kind: 'go', url: action.url };
  return { kind: 'running', unreached, share: unreached && mayStart && past.arrival && !busy };
}
