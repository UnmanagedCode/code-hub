import { describe, expect, it } from 'vitest';
import type { BusyAction } from '@/hub';
import { mainAction } from './mainAction';
import { app } from '@/test/fixtures';

const route = (name: string, ...urls: string[]) => ({ name, path: `/${name}`, urls });
const URL_A = 'http://127.0.0.1:5000/';
const routes = [route('Main', URL_A)];
const DOWN = ['stopped', 'crashed'] as const;
const UP = ['ready', 'running', 'unconfirmed'] as const;

describe('mainAction', () => {
  // Invariant: an app that is not running offers Start, disabled when it can't be started or another action is running.
  it.each(DOWN)('%s: start', (status) => {
    expect(mainAction(app({ status, routes }), undefined)).toStrictEqual({ kind: 'start', disabled: false });
    expect(mainAction(app({ status, sourceMissing: true }), undefined)).toStrictEqual({ kind: 'start', disabled: true });
    expect(mainAction(app({ status, manifestError: 'bad json' }), undefined)).toStrictEqual({ kind: 'start', disabled: true });
    for (const busy of ['stop', 'unshare', 'save', 'pin'] as const) {
      expect(mainAction(app({ status }), busy), busy).toStrictEqual({ kind: 'start', disabled: true });
    }
  });
  // Invariant: an app on its way up, by its status or by a start or restart just asked for, has nothing to press.
  it('starting, or a start or restart in flight: wait', () => {
    for (const busy of [undefined, 'start', 'stop', 'restart', 'unshare', 'save', 'pin'] as (BusyAction | undefined)[]) {
      expect(mainAction(app({ status: 'starting' }), busy), busy).toStrictEqual({ kind: 'wait' });
    }
    for (const status of [...DOWN, ...UP]) {
      for (const busy of ['start', 'restart'] as const) expect(mainAction(app({ status, routes }), busy), `${status} ${busy}`).toStrictEqual({ kind: 'wait' });
    }
  });
  // Invariant: an app that is up, slow included, opens its first route's first address, and stays open under other actions.
  it.each(UP)('%s: open', (status) => {
    const open = { kind: 'open', url: URL_A, route: null };
    expect(mainAction(app({ status, routes: [route('Main', URL_A, 'http://192.0.2.1:5000/')] }), undefined)).toStrictEqual(open);
    for (const busy of ['stop', 'unshare', 'save', 'pin'] as const) expect(mainAction(app({ status, routes }), busy), busy).toStrictEqual(open);
  });
  // Invariant: with several routes it is the first one's, and says which.
  it('several routes: the first, named', () => {
    const several = [route('Main', URL_A), route('Editor', 'http://127.0.0.1:5000/editor')];
    expect(mainAction(app({ status: 'running', routes: several }), undefined)).toStrictEqual({ kind: 'open', url: URL_A, route: 'Main' });
  });
  // Invariant: an app that is up with nothing openable has no action, whatever its other routes are.
  it('no openable address: none', () => {
    for (const r of [[], [route('Main')], [route('Main', 'javascript:alert(1)')], [route('Main', '/relative'), route('Editor', URL_A)]]) {
      expect(mainAction(app({ status: 'running', routes: r }), undefined)).toStrictEqual({ kind: 'none' });
    }
  });
});
