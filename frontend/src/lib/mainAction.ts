// What an app's main button does: the one place that decides it, wherever the button is drawn.

import type { BusyAction } from '@/hub';
import { canStart, isUp } from './appView';
import { openTarget, sharedTarget } from './directLink';
import { safeHref } from './safeHref';
import type { App, Route } from './types';

export type MainAction =
  | { kind: 'start'; disabled: boolean }
  /** Nothing to press yet: the app is on its way up, its link is, or this page is finding out whether it reaches the app. */
  | { kind: 'wait'; for: 'start' | 'link' | 'check' }
  | { kind: 'open'; url: string }
  /** Up, and this device can't open it: it takes a share. */
  | { kind: 'share' }
  /** Up, with no address to open, or none yet. */
  | { kind: 'none' };

/** Where this page is. */
export type PageAt = Pick<Location, 'hostname' | 'origin'>;

/** Open leads to `route`, at an address that works on this device: the app's own, else its share's. */
export function mainAction(
  app: Pick<App, 'status' | 'routes' | 'manifestError' | 'sourceMissing' | 'alwaysOn' | 'here' | 'tunnel'>,
  busy: BusyAction | undefined,
  route: Route | undefined = app.routes[0],
  page: PageAt,
): MainAction {
  if (app.status === 'starting' || busy === 'start' || busy === 'restart') return { kind: 'wait', for: 'start' };
  if (!isUp(app.status)) return { kind: 'start', disabled: !!busy || !canStart(app) };
  if (busy === 'share') return { kind: 'wait', for: 'link' };
  const open = (url: string | null | undefined): MainAction => (url && safeHref(url) ? { kind: 'open', url } : { kind: 'none' });
  const { direct, link } = app.here;
  // The page came through code-conductor, so that is where it is too.
  if (direct === 'yes') return open(route && (openTarget(route, page.hostname) ?? (app.alwaysOn ? page.origin + route.path : null)));
  if (direct === 'check') return { kind: 'wait', for: 'check' };
  if (link === 'yes') return open(route && sharedTarget(app.tunnel, route, page.hostname));
  if (link === 'wait') return { kind: 'wait', for: 'link' };
  return { kind: link === 'paused' ? 'none' : 'share' };
}

/** Whether an app's links can be opened one by one: until then it has one button. */
export const linksReady = (app: Pick<App, 'here'>, action: MainAction): boolean =>
  action.kind === 'open' || (action.kind === 'none' && app.here.direct === 'yes');
