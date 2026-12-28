import { describe, expect, it } from 'vitest';
import type { BusyAction } from '@/hub';
import { ARRIVAL, nextPast, openView, type OpenFacts, type Past } from './openView';
import { app, far, here, shared } from '@/test/fixtures';
import type { App } from './types';

const routes = [
  { name: 'Main', path: '/', urls: ['http://127.0.0.1:5000/', 'http://192.0.2.1:5000/'] },
  { name: 'Editor', path: '/edit', urls: ['http://127.0.0.1:5000/edit', 'http://192.0.2.1:5000/edit'] },
];
const at = (hostname: string) => ({ hostname, origin: `http://${hostname}:7000` });
const web = (over: Partial<App> = {}) => app({ id: 'web', routes, ...over });
const view = (a: App | null, over: Partial<OpenFacts> = {}) => openView({
  link: { app: 'web', route: null }, apps: a ? [a] : [], offline: false, busy: undefined, actionError: undefined,
  past: ARRIVAL, mayStart: false, page: at('localhost'), framed: false, ...over,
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
    expect(view(web({ status: 'unconfirmed', error: 'no answer' }), { past: after([{}, 'start']) })).toStrictEqual({ kind: 'slow', reason: 'no answer', unreached: false });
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
    expect(view(web({ status: 'running' }), { framed: true })).toStrictEqual({ kind: 'running', unreached: false, share: false });
  });
  // Invariant: a page on the app's host goes to the address with that name; one no address has the name of stays.
  it('on another host: by the host name', () => {
    expect(view(web({ status: 'running' }), { page: at('192.0.2.1') })).toStrictEqual({ kind: 'go', url: routes[0].urls[1] });
    expect(view(web({ status: 'running' }), { page: at('cc.example') }).kind).toBe('running');
  });
});

describe('on a device that can\'t reach the app', () => {
  const S = 'https://s.example';
  const up = (over: Partial<App['here']> = {}, more: Partial<App> = {}) => web({ status: 'running', here: far(over), ...more });
  // Invariant: it goes on to the share's link for the linked route once that works, and follows one on its way.
  it('goes on to the link', () => {
    const tunnel = shared(S, {}, '/', '/edit');
    expect(view(up({ link: 'wait' }, { tunnel }))).toStrictEqual({ kind: 'linking' });
    expect(view(up({ link: 'yes' }, { tunnel }), { link: { app: 'web', route: '/edit' } })).toStrictEqual({ kind: 'go', url: `${S}/edit?__hubauth=t` });
  });
  // Invariant: a link that wasn't seen to answer is never followed by itself, nor called missing, and nothing is shared; where the device doesn't need it, the page goes on.
  it('link there, not seen to answer: waits for a tap', () => {
    const tunnel = shared(S, {}, '/', '/edit');
    const unsure = { link: 'yes', linkUnsure: true } as const;
    expect(view(up(unsure, { tunnel }), { mayStart: true })).toStrictEqual({ kind: 'running', unreached: false, share: false });
    expect(view(up({ ...unsure, direct: 'yes' }, { tunnel }))).toMatchObject({ kind: 'go' });
  });
  // Invariant: an app that is already up is shared without a tap only on arrival, and only when this load may.
  it('up, no link: shares by itself once, where it may', () => {
    const running = (share: boolean) => ({ kind: 'running', unreached: true, share });
    expect(view(up(), { mayStart: true })).toStrictEqual(running(true));
    expect(view(up())).toStrictEqual(running(false));
    expect(view(up(), { mayStart: true, busy: 'share' })).toStrictEqual({ kind: 'linking' });
    const seen = (...heres: App['here'][]) => heres.reduce((p, h) => nextPast(p, web({ status: 'running', here: h }), undefined), ARRIVAL);
    expect(view(up(), { mayStart: true, past: seen(here({ direct: 'check' })) })).toStrictEqual(running(true));
    for (const before of [far({ link: 'yes' }), far({ link: 'wait' }), here()]) expect(view(up(), { mayStart: true, past: seen(before) })).toStrictEqual(running(false));
  });
  // Invariant: a link that failed says why, a refusal of this page's own request before an older reason.
  it('no link: the reason', () => {
    expect(view(up({ linkError: 'cloudflared is gone' }), { mayStart: true })).toStrictEqual({ kind: 'noLink', reason: 'cloudflared is gone' });
    const past = nextPast(ARRIVAL, up(), 'share');
    expect(view(up({ linkError: 'old' }), { past, actionError: 'refused' })).toStrictEqual({ kind: 'noLink', reason: 'refused' });
  });
  // Invariant: a slow app says so, and that this device doesn't reach it.
  it('slow', () => {
    expect(view(up({}, { status: 'unconfirmed', error: 'x' }))).toStrictEqual({ kind: 'slow', reason: 'x', unreached: true });
  });
  // Invariant: an app that was up under the page and went down is not started by it, though nothing was asked for.
  it('up without a link, then down: starts nothing', () => {
    const past = [up(), web({ here: far() })].reduce((p, a) => nextPast(p, a, undefined), ARRIVAL);
    expect(view(web({ here: far() }), { mayStart: true, past })).toMatchObject({ kind: 'stopped', start: false });
  });
});

// Invariant: an unchanged past is the same object, so a render can compare it.
it('nextPast keeps its object when nothing changed', () => {
  expect(nextPast(ARRIVAL, web(), undefined)).toBe(ARRIVAL);
  expect(nextPast(ARRIVAL, undefined, undefined)).toBe(ARRIVAL);
  const past = after([{ status: 'starting' }]);
  expect(nextPast(past, web({ status: 'starting' }), undefined)).toBe(past);
});
