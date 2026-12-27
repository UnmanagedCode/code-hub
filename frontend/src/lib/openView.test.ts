import { describe, expect, it } from 'vitest';
import type { BusyAction } from '@/hub';
import { ARRIVAL, nextPast, openPageAction, openView, type OpenFacts, type Past } from './openView';
import { app } from '@/test/fixtures';
import type { App } from './types';

const routes = [
  { name: 'Main', path: '/', urls: ['http://127.0.0.1:5000/', 'http://192.0.2.1:5000/'] },
  { name: 'Editor', path: '/edit', urls: ['http://127.0.0.1:5000/edit', 'http://192.0.2.1:5000/edit'] },
];
const web = (over: Partial<App> = {}) => app({ id: 'web', routes, ...over });
const view = (a: App | null, over: Partial<OpenFacts> = {}) => openView({
  link: { app: 'web', route: null }, apps: a ? [a] : [], offline: false, busy: undefined, actionError: undefined,
  past: ARRIVAL, mayStart: false, pageHost: 'localhost', framed: false, ...over,
});
/** The past after these listings and actions, in order. */
const after = (...steps: [Partial<App>, BusyAction?][]): Past => steps.reduce((p, [over, busy]) => nextPast(p, web(over), busy), ARRIVAL);
const CRASH = { status: 'crashed', error: 'exited (code=1)\nline 1' } as const;

describe('on arrival', () => {
  // Invariant: an app that is down, crashed before included, is started only when this load may.
  it.each([{ status: 'stopped' }, CRASH] as const)('%o: starts, or shows Start', (over) => {
    expect(view(web(over), { mayStart: true })).toStrictEqual({ kind: 'stopped', midway: false, start: true });
    expect(view(web(over))).toStrictEqual({ kind: 'stopped', midway: false, start: false });
  });
  // Invariant: an app already on its way is followed, not started again.
  it('starting: follows', () => {
    expect(view(web({ status: 'starting' }), { mayStart: true })).toStrictEqual({ kind: 'starting' });
  });
  // Invariant: an app that is up is opened at the linked route.
  it('ready or running: goes on, to the linked route', () => {
    for (const status of ['ready', 'running'] as const) expect(view(web({ status }))).toStrictEqual({ kind: 'go', url: routes[0].urls[0] });
    expect(view(web({ status: 'running' }), { link: { app: 'web', route: '/edit' } })).toStrictEqual({ kind: 'go', url: routes[1].urls[0] });
  });
  // Invariant: an app that can't be started says why, a broken manifest's undeclared routes notwithstanding.
  it('source removed or manifest broken: says why, starts nothing', () => {
    expect(view(web({ manifestError: 'bad json', routes: [] }), { mayStart: true })).toStrictEqual({ kind: 'broken', reason: 'bad json' });
    expect(view(web({ sourceMissing: true }), { mayStart: true })).toMatchObject({ kind: 'broken' });
    expect(view(web({ status: 'running', sourceMissing: true })).kind).toBe('go');
  });
  // Invariant: an unknown app or route never starts or opens anything.
  it('unknown app or route', () => {
    expect(view(null, { mayStart: true })).toStrictEqual({ kind: 'unknownApp' });
    for (const status of ['stopped', 'starting', 'running'] as const) {
      expect(view(web({ status }), { mayStart: true, link: { app: 'web', route: '/nope' } })).toStrictEqual({ kind: 'unknownRoute', routes });
    }
  });
  // Invariant: before the first listing the page waits; while code-hub can't be reached it says so, last listing or not.
  it('loading and offline', () => {
    expect(view(null, { apps: null })).toStrictEqual({ kind: 'loading' });
    expect(view(null, { apps: null, offline: true })).toStrictEqual({ kind: 'offline' });
    expect(view(web(), { offline: true, mayStart: true })).toStrictEqual({ kind: 'offline' });
  });
});

describe('after a start', () => {
  // Invariant: the start just asked for shows as starting before the listing has it.
  it('asked for: starting', () => {
    expect(view(web(), { busy: 'start', past: after([{}, 'start']) })).toStrictEqual({ kind: 'starting' });
  });
  // Invariant: a start just asked for uses up the arrival, even while the listing still says stopped.
  it('asked for, still listed as stopped: not started again', () => {
    expect(view(web(), { mayStart: true, past: after([{}, 'start'], [{}]) })).toMatchObject({ kind: 'stopped', start: false });
  });
  // Invariant: a start that crashed, one never listed as starting included, shows its reason and log.
  it('crashed: did not start, with the log', () => {
    const failed = { kind: 'failed', reason: 'exited (code=1)', log: 'line 1' };
    expect(view(web(CRASH), { past: after([{}, 'start']) })).toStrictEqual(failed);
    expect(view(web(CRASH), { past: after([{ status: 'starting' }]) })).toStrictEqual(failed);
    expect(view(web(CRASH), { past: after([{ status: 'unconfirmed' }]) })).toStrictEqual(failed);
  });
  // Invariant: a refused start shows the refusal, not an older crash's log.
  it('refused: did not start, with the refusal', () => {
    for (const over of [{}, CRASH]) {
      expect(view(web(over), { past: after([{}, 'start']), actionError: 'port busy' })).toStrictEqual({ kind: 'failed', reason: 'port busy', log: null });
    }
  });
  // Invariant: a refused start is judged by the listing: an app on its way or up is followed.
  it('refused, but another tab was first: follows', () => {
    const refused = { past: after([{}, 'start']), actionError: 'already running' };
    expect(view(web({ status: 'starting' }), refused).kind).toBe('starting');
    expect(view(web({ status: 'running' }), refused).kind).toBe('go');
  });
  // Invariant: slow says why, and goes on once the app is ready.
  it('slow: the reason; ready: goes on', () => {
    expect(view(web({ status: 'unconfirmed', error: 'no answer' }), { past: after([{}, 'start']) })).toStrictEqual({ kind: 'slow', reason: 'no answer', reachable: true });
    expect(view(web({ status: 'ready' }), { past: after([{ status: 'unconfirmed' }]) }).kind).toBe('go');
  });
  // Invariant: an app stopped on its way up is not started again by the page.
  it('stopped midway: says so, starts nothing', () => {
    for (const past of [after([{ status: 'starting' }]), after([{ status: 'starting' }], [{ status: 'starting' }, 'stop'])]) {
      expect(view(web(), { mayStart: true, past })).toStrictEqual({ kind: 'stopped', midway: true, start: false });
    }
  });
  // Invariant: a failed Stop is not taken for a failed start.
  it('a failed Stop: stopped, not failed', () => {
    const past = after([{ status: 'starting' }], [{ status: 'starting' }, 'stop']);
    expect(view(web(), { past, actionError: 'not running' }).kind).toBe('stopped');
  });
  // Invariant: once the app was up, the page neither starts it again nor calls its end a failed start.
  it('up, then down: not running', () => {
    const past = after([{ status: 'starting' }], [{ status: 'running' }]);
    for (const over of [{}, CRASH]) expect(view(web(over), { mayStart: true, past })).toStrictEqual({ kind: 'stopped', midway: false, start: false });
  });
});

describe('where the page is', () => {
  // Invariant: a frame never turns into the app.
  it('in a frame: shows it running', () => {
    expect(view(web({ status: 'running' }), { framed: true })).toStrictEqual({ kind: 'running', reachable: true });
  });
  // Invariant: a browser that no address is known to reach stays on the page; one on the app's host goes on.
  it('on another host: by the host name', () => {
    expect(view(web({ status: 'running' }), { pageHost: 'cc.example' })).toStrictEqual({ kind: 'running', reachable: false });
    expect(view(web({ status: 'unconfirmed', error: 'x' }), { pageHost: 'cc.example' })).toMatchObject({ kind: 'slow', reachable: false });
    expect(view(web({ status: 'running' }), { pageHost: '192.0.2.1' })).toStrictEqual({ kind: 'go', url: routes[0].urls[1] });
  });
  // Invariant: the button opens the linked route, at the address this browser reaches, else at the first.
  it('the button\'s address', () => {
    const up = web({ status: 'running' });
    const url = (host: string) => openPageAction(up, routes[1], undefined, host);
    expect(url('192.0.2.1')).toStrictEqual({ kind: 'open', url: routes[1].urls[1], route: null });
    expect(url('cc.example')).toStrictEqual({ kind: 'open', url: routes[1].urls[0], route: null });
  });
});

// Invariant: an unchanged past is the same object, so a render can compare it.
it('nextPast keeps its object when nothing changed', () => {
  expect(nextPast(ARRIVAL, web(), undefined)).toBe(ARRIVAL);
  expect(nextPast(ARRIVAL, undefined, undefined)).toBe(ARRIVAL);
  const past = after([{ status: 'starting' }]);
  expect(nextPast(past, web({ status: 'starting' }), undefined)).toBe(past);
});
