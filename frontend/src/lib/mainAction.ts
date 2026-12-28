// What an app's main button does: the one place that decides it, wherever the button is drawn.

import type { BusyAction } from '@/hub';
import { canStart, isUp } from './appView';
import { openTarget } from './directLink';
import { safeHref } from './safeHref';
import type { App, Route } from './types';

export type MainAction =
  | { kind: 'start'; disabled: boolean }
  /** On its way up: nothing to press. */
  | { kind: 'wait' }
  | { kind: 'open'; url: string }
  /** Up, with no address to open. */
  | { kind: 'none' };

/** Open leads to `route`, at the address a page on `pageHost` can reach when one is known to be, else at its first. */
export function mainAction(
  app: Pick<App, 'status' | 'routes' | 'manifestError' | 'sourceMissing'>,
  busy: BusyAction | undefined,
  route: Route | undefined = app.routes[0],
  pageHost: string,
): MainAction {
  if (app.status === 'starting' || busy === 'start' || busy === 'restart') return { kind: 'wait' };
  if (!isUp(app.status)) return { kind: 'start', disabled: !!busy || !canStart(app) };
  const url = route && (openTarget(route, pageHost) ?? route.urls[0]);
  return url && safeHref(url) ? { kind: 'open', url } : { kind: 'none' };
}
