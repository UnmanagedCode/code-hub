import { describe, expect, it } from 'vitest';
import type { BusyAction } from '@/hub';
import { linksReady, mainAction as decide } from './mainAction';
import { app, far, here, shared } from '@/test/fixtures';
import type { App, Route } from './types';

const route = (name: string, ...urls: string[]) => ({ name, path: `/${name}`, urls });
const URL_A = 'http://127.0.0.1:5000/';
const routes = [route('Main', URL_A)];
const DOWN = ['stopped', 'crashed'] as const;
const UP = ['ready', 'running', 'unconfirmed'] as const;

const mainAction = (a: App, busy: BusyAction | undefined, r?: Route, hostname = 'localhost') =>
  decide(a, busy, r, { hostname, origin: `http://${hostname}:7000` });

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
      expect(mainAction(app({ status: 'starting' }), busy), busy).toStrictEqual({ kind: 'wait', for: 'start' });
    }
    for (const status of [...DOWN, ...UP]) {
      for (const busy of ['start', 'restart'] as const) expect(mainAction(app({ status, routes }), busy), `${status} ${busy}`).toStrictEqual({ kind: 'wait', for: 'start' });
    }
  });
  // Invariant: an app that is up, slow included, opens its first route's first address, and stays open under other actions.
  it.each(UP)('%s: open', (status) => {
    const open = { kind: 'open', url: URL_A };
    expect(mainAction(app({ status, routes: [route('Main', URL_A, 'http://192.0.2.1:5000/')] }), undefined)).toStrictEqual(open);
    for (const busy of ['stop', 'unshare', 'save', 'pin'] as const) expect(mainAction(app({ status, routes }), busy), busy).toStrictEqual(open);
  });
  // Invariant: with several routes it is the first one's, or the one asked for.
  it('several routes: the first, or the given one', () => {
    const several = [route('Main', URL_A), route('Editor', 'http://127.0.0.1:5000/editor')];
    expect(mainAction(app({ status: 'running', routes: several }), undefined)).toStrictEqual({ kind: 'open', url: URL_A });
    expect(mainAction(app({ status: 'running', routes: several }), undefined, several[1])).toStrictEqual({ kind: 'open', url: several[1].urls[0] });
  });
  // Invariant: on a device that reaches the app it opens the address with the page's own host name, and none that may not work.
  it('the address with the page\'s host name, or none', () => {
    const lan = route('Main', URL_A, 'http://192.0.2.1:5000/');
    const url = (host: string) => mainAction(app({ status: 'running', routes: [lan] }), undefined, lan, host);
    expect(url('192.0.2.1')).toStrictEqual({ kind: 'open', url: lan.urls[1] });
    expect(url('cc.example')).toStrictEqual({ kind: 'none' });
  });
  // Invariant: code-conductor, which the page came through, opens at the page's own origin where none of its addresses do.
  it('always-on: at the origin of the page', () => {
    const a = app({ status: 'running', alwaysOn: true, routes: [route('board', URL_A)] });
    expect(mainAction(a, undefined, a.routes[0], 'cc.example')).toStrictEqual({ kind: 'open', url: 'http://cc.example:7000/board' });
    expect(mainAction(a, undefined)).toStrictEqual({ kind: 'open', url: URL_A });
  });
  // Invariant: an app that is up with nothing openable has no action, whatever its other routes are.
  it('no openable address: none', () => {
    for (const r of [[], [route('Main')], [route('Main', 'javascript:alert(1)')], [route('Main', '/relative'), route('Editor', URL_A)]]) {
      expect(mainAction(app({ status: 'running', routes: r }), undefined)).toStrictEqual({ kind: 'none' });
    }
  });
  // Invariant: while the page finds out whether it reaches the app, there is nothing to press.
  it('reach not known yet: wait', () => {
    expect(mainAction(app({ status: 'running', routes, here: here({ direct: 'check' }) }), undefined)).toStrictEqual({ kind: 'wait', for: 'check' });
  });
});

describe('mainAction on a device that can\'t reach the app', () => {
  const S = 'https://s.example';
  const up = (over: Partial<App>) => app({ status: 'running', routes, tunnel: shared(S, {}, '/Main'), ...over });
  // Invariant: Open leads to the share's link for the route, signed in, once its check is over, whether or not it was seen to answer.
  it.each([false, true])('link there, unsure %s: opens it', (linkUnsure) => {
    expect(mainAction(up({ here: far({ link: 'yes', linkUnsure }) }), undefined)).toStrictEqual({ kind: 'open', url: `${S}/Main?__hubauth=t` });
  });
  // Invariant: a link that is being made or checked, or a share just asked for, has nothing to press.
  it('link on its way: wait', () => {
    expect(mainAction(up({ here: far({ link: 'wait' }) }), undefined)).toStrictEqual({ kind: 'wait', for: 'link' });
    expect(mainAction(up({ here: far() }), 'share')).toStrictEqual({ kind: 'wait', for: 'link' });
  });
  // Invariant: with no link that opens here the button is Share, never an Open that would lead nowhere.
  it('no usable link: share', () => {
    expect(mainAction(up({ here: far() }), undefined)).toStrictEqual({ kind: 'share' });
  });
  // Invariant: a link that waits for a slow app leaves nothing to press.
  it('link paused: none', () => {
    expect(mainAction(up({ status: 'unconfirmed', here: far({ link: 'paused' }) }), undefined)).toStrictEqual({ kind: 'none' });
  });
  // Invariant: the app's links are offered one by one only when they open here.
  it('linksReady', () => {
    const ready = (a: App) => linksReady(a, mainAction(a, undefined));
    expect(ready(up({ here: here() }))).toBe(true);
    expect(ready(up({ here: far({ link: 'yes' }) }))).toBe(true);
    for (const link of ['no', 'wait', 'paused'] as const) expect(ready(up({ here: far({ link }) })), link).toBe(false);
  });
});
