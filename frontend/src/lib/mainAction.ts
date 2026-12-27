// What an app's main button does: the one place that decides it, wherever the button is drawn.

import type { BusyAction } from '@/hub';
import { canStart, isUp } from './appView';
import { safeHref } from './safeHref';
import type { App } from './types';

export type MainAction =
  | { kind: 'start'; disabled: boolean }
  /** On its way up: nothing to press. */
  | { kind: 'wait' }
  /** `route`: the opened route's name, when the app has several. */
  | { kind: 'open'; url: string; route: string | null }
  /** Up, with no address to open. */
  | { kind: 'none' };

export function mainAction(app: Pick<App, 'status' | 'routes' | 'manifestError' | 'sourceMissing'>, busy: BusyAction | undefined): MainAction {
  if (app.status === 'starting' || busy === 'start' || busy === 'restart') return { kind: 'wait' };
  if (!isUp(app.status)) return { kind: 'start', disabled: !!busy || !canStart(app) };
  const [route] = app.routes;
  const url = route?.urls[0];
  if (!url || !safeHref(url)) return { kind: 'none' };
  return { kind: 'open', url, route: app.routes.length > 1 ? route.name : null };
}
