import { describe, expect, it } from 'vitest';
import type { ActionError, BusyAction } from '@/hub';
import { app, far, link, worktree } from '@/test/fixtures';
import { keepPlan, linkHits, linksShown, planList, rowNotes, rowStatus, rowTitle, sectionCounts, sectionTitle, type Plan } from './appList';
import type { App, Route } from './types';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-05-01T12:00:00Z');
const ago = (hours: number) => new Date(NOW - hours * HOUR).toISOString();
const wt = (project: string, key: string, over: Partial<App> = {}) => worktree(`${project}:${key}`, over);
const tunnel = { url: 'https://s.example', links: [link('https://s.example')] };
const refused = (text = 'port 3000 is busy', action: BusyAction = 'start'): ActionError => ({ action, text });
const show = (plan: Plan) => plan.map((s) => `${s.id}: ${s.ids.join(' ')}`);
const plan = (apps: App[], pins: string[] = [], find = '', errors: Record<string, ActionError> = {}, session: string | null = null) => show(planList(apps, pins, find, errors, session));
const named = (...names: string[]): Route[] => names.map((name) => ({ name, path: `/${name}`, urls: [`http://127.0.0.1:5000/${name}`] }));
const several = named('Main', 'Editor', 'Admin');

describe('planList', () => {
  // Invariant: pinned apps come first in pin order, whatever their state, and appear nowhere else.
  it('pinned: in pin order, running or not', () => {
    const apps = [app({ id: 'a', status: 'running' }), app({ id: 'b' }), app({ id: 'c', status: 'crashed', error: 'x' }), app({ id: 'd' })];
    expect(plan(apps, ['c', 'gone', 'a'])).toStrictEqual(['pinned: c a', 'rest: b d']);
  });

  // Invariant: a pinned always-on host is in Pinned and not repeated under Also running; unpinned, it is the last of the running.
  it('the always-on host: pinned, it is listed once; unpinned, last among the running', () => {
    const apps = [app({ id: 'host', alwaysOn: true, status: 'running' }), app({ id: 'up', status: 'running' }), app({ id: 'a' })];
    expect(plan(apps, ['host'])).toStrictEqual(['pinned: host', 'running: up', 'rest: a']);
    expect(plan(apps)).toStrictEqual(['running: up host', 'rest: a']);
  });

  // Invariant: whatever is up, on its way up, crashed, refused its start or failed its auto-start is listed before the rest.
  it('running: every app or worktree that is live or failed to start', () => {
    const live = [
      app({ id: 'crash', status: 'crashed', error: 'x' }), app({ id: 'auto', autoStartError: 'busy' }), app({ id: 'no' }),
      app({ id: 'slow', status: 'unconfirmed', error: 'x' }), app({ id: 'start', status: 'starting' }),
      app({ id: 'up', status: 'ready' }), wt('idle', 'k', { status: 'running' }),
    ];
    const [running, rest] = planList([app({ id: 'idle' }), ...live], [], '', { no: refused(), idle: refused('no such app', 'pin') });
    expect(new Set(running.ids)).toStrictEqual(new Set(live.map((a) => a.id)));
    expect(rest).toStrictEqual({ id: 'rest', ids: ['idle'] });
  });

  // Invariant: failed, slow, starting and running apps follow each other, each by last edit; the always-on app is last.
  it('running: the order', () => {
    const apps = [
      app({ id: 'host', alwaysOn: true, status: 'running', lastCommitAt: ago(0) }),
      app({ id: 'up-old', status: 'running', lastCommitAt: ago(9) }), app({ id: 'up-new', status: 'ready', lastCommitAt: ago(1) }),
      app({ id: 'starting', status: 'starting' }), app({ id: 'slow', status: 'unconfirmed', error: 'x' }),
      app({ id: 'crash-old', status: 'crashed', error: 'x', lastCommitAt: ago(5) }), app({ id: 'refused', lastCommitAt: ago(2) }),
    ];
    expect(plan(apps, [], '', { refused: refused() })).toStrictEqual(['running: refused crash-old slow starting up-new up-old host']);
  });

  // Invariant: the rest is by last edit, newest first; without a date last; the name breaks ties.
  it('rest: by last edit', () => {
    const apps = [app({ id: 'zed' }), app({ id: 'old', lastCommitAt: ago(9) }), app({ id: 'b', lastCommitAt: ago(1) }), app({ id: 'alpha' }), app({ id: 'a', lastCommitAt: ago(1) })];
    expect(plan(apps)).toStrictEqual(['rest: a b old alpha zed']);
  });

  // Invariant: a stopped worktree is left out, unless its project has no main checkout to lead to it.
  it('stopped worktrees: only the parentless ones', () => {
    expect(plan([app({ id: 'web' }), wt('web', 'k'), wt('lost', 'k', { lastCommitAt: ago(1) })])).toStrictEqual(['rest: lost:k web']);
  });

  // Invariant: an app that a refused restart left down stays among the running, as a failure; a refused pin puts none there.
  it('running: a refused restart', () => {
    const apps = [app({ id: 'a' }), app({ id: 'b', status: 'running' }), app({ id: 'c' })];
    expect(plan(apps, [], '', { a: refused('busy', 'restart'), c: refused('nope', 'pin') })).toStrictEqual(['running: a b', 'rest: c']);
  });

  // Invariant: a broken manifest is no reason to leave Other apps.
  it('a broken manifest stays in the rest', () => {
    expect(plan([app({ id: 'bad', manifestError: 'bad json' }), app({ id: 'up', status: 'running' })])).toStrictEqual(['running: up', 'rest: bad']);
  });

  // Invariant: a search looks in names, whole branch names and link names, ignoring case and surrounding space, and
  // gives one section in list order, the stopped worktrees after it.
  it('find: name, branch or link', () => {
    const apps = [
      app({ id: 'x', name: 'Field Notes', routes: named('Main', 'Editor') }), app({ id: 'y', name: 'Other', status: 'running' }),
      wt('x', 'fix-paste', { name: 'Field Notes' }), app({ id: 'z', name: 'field day' }),
    ];
    expect(plan(apps, ['z'], ' FIELD ')).toStrictEqual(['found: z x x:fix-paste']);
    expect(plan(apps, [], 'edit')).toStrictEqual(['found: x']);
    expect(plan(apps, [], 'conductor/fix')).toStrictEqual(['found: x:fix-paste']);
    expect(plan(apps, [], 'nothing')).toStrictEqual([]);
    expect(plan(apps, [], '  ')).toStrictEqual(['running: y', 'rest: z x']);
  });
});

describe('planList with a session open', () => {
  const up = { status: 'running' } as const;
  const others = [app({ id: 'pin' }), app({ id: 'web', ...up }), wt('web', 'other', up), app({ id: 'x' })];

  // Invariant: the session's worktree is first and in no other section, whatever its state and whether or not its project is
  // listed; everything else is where it is without a session.
  it.each<[string, Partial<App>, Record<string, ActionError>?]>([
    ['stopped', {}], ['starting', { status: 'starting' }], ['running', up], ['slow', { status: 'unconfirmed', error: 'x' }],
    ['crashed', { status: 'crashed', error: 'x' }], ['refused', {}, { 'web:k': refused(), 'lost:k': refused() }], ['outdated', { ...up, outOfDate: true }],
  ])('%s: on top, once', (_, over, errors = {}) => {
    for (const project of ['web', 'lost']) {
      const apps = [...others, wt(project, 'k', over)];
      const rest = plan(others, ['pin'], '', errors);
      expect(rest).toStrictEqual(['pinned: pin', 'running: web web:other', 'rest: x']);
      expect(plan(apps, ['pin'], '', errors, `${project}:k`)).toStrictEqual([`session: ${project}:k`, ...rest]);
    }
  });

  // Invariant: a main checkout and an app that isn't listed are never on top, and change nothing.
  it.each(['pin', 'web', 'x', 'web:gone'])('%s: nothing on top', (id) => {
    expect(plan(others, ['pin'], '', {}, id)).toStrictEqual(plan(others, ['pin']));
  });

  // Invariant: a search has no section but its own: the session's worktree is found once, first, and only when it matches.
  it('find', () => {
    const apps = [...others, wt('web', 'k')];
    expect(plan(apps, ['web'], 'web', {}, 'web:k')).toStrictEqual(['found: web:k web web:other']);
    expect(plan(apps, ['web'], 'other', {}, 'web:k')).toStrictEqual(['found: web:other']);
  });
});

describe('keepPlan', () => {
  const at = (...apps: App[]) => ({ apps, fresh: planList(apps, [], '', {}) });
  const first = at(app({ id: 'a' }), app({ id: 'b' }), app({ id: 'c', status: 'running' }));

  // Invariant: an app that changes state keeps its place, and an unchanged plan stays the same object.
  it('a state change moves nothing', () => {
    const next = at(app({ id: 'a' }), app({ id: 'b', status: 'running' }), app({ id: 'c' }));
    expect(show(next.fresh)).not.toStrictEqual(show(first.fresh));
    expect(keepPlan(first.fresh, next.fresh, next.apps)).toBe(first.fresh);
  });
  // Invariant: an app gone from the listing goes, with its section when that is empty then.
  it('a gone app goes', () => {
    const next = at(app({ id: 'b' }));
    expect(show(keepPlan(first.fresh, next.fresh, next.apps))).toStrictEqual(['rest: b']);
  });
  // Invariant: a newcomer goes to the end of its section, which is added in its place when it wasn't there.
  it('a newcomer goes last in its section', () => {
    const next = at(app({ id: '0' }), app({ id: 'a' }), app({ id: 'b' }), app({ id: 'c', status: 'running' }), wt('a', 'k', { status: 'crashed', error: 'x' }));
    expect(show(keepPlan(first.fresh, next.fresh, next.apps))).toStrictEqual(['running: c a:k', 'rest: a b 0']);
    const only = at(app({ id: 'a' }));
    expect(show(keepPlan(only.fresh, next.fresh, next.apps))).toStrictEqual(['running: a:k c', 'rest: a 0 b']);
  });

  const on = (day: number) => ({ lastCommitAt: `2026-05-0${day}T00:00:00Z` });
  const up = { status: 'running' } as const;
  // Invariant: a moved app goes to the end of its new section, which is added when it wasn't there; another app that is out of place stays.
  it('a moved app goes last in the running section, alone', () => {
    const was = at(app({ id: 'a', ...on(4) }), app({ id: 'b', ...on(3) }), app({ id: 'c', ...on(2) }), app({ id: 'r', ...on(1), ...up }));
    const next = at(app({ id: 'a', ...on(4), ...up }), app({ id: 'b', ...on(3), status: 'crashed', error: 'x' }), app({ id: 'c', ...on(2) }), app({ id: 'r', ...on(1), ...up }));
    expect(show(keepPlan(was.fresh, next.fresh, next.apps, ['a']))).toStrictEqual(['running: r a', 'rest: b c']);
    const none = at(app({ id: 'a' }), app({ id: 'b' }));
    const one = at(app({ id: 'a' }), app({ id: 'b', ...up }));
    expect(show(keepPlan(none.fresh, one.fresh, one.apps, ['b']))).toStrictEqual(['running: b', 'rest: a']);
  });
  // Invariant: a moved app whose section is the same leaves the plan the same object: a pinned one, one that a search found, a running one.
  it.each<[string, string[], string]>([['pinned', ['b'], ''], ['found', [], 'b'], ['running', [], '']])('a moved app that is %s stays', (_, pins, find) => {
    const was = planList([app({ id: 'a', ...up }), app({ id: 'b', status: find || pins.length ? 'stopped' : 'crashed' })], pins, find, {});
    const apps = [app({ id: 'a', ...up }), app({ id: 'b', status: 'starting' })];
    expect(keepPlan(was, planList(apps, pins, find, {}), apps, ['b'])).toBe(was);
  });
  // Invariant: one that goes to the rest goes to its place by last edit, whatever stands there out of place.
  it('a moved app goes to its place among the rest', () => {
    const list = (over: Record<string, Partial<App>>) => at(...['a', 'b', 'c', 'd'].map((id, i) => app({ id, ...on(9 - i), ...over[id] })));
    const was = list({ c: up });
    expect(show(was.fresh)).toStrictEqual(['running: c', 'rest: a b d']);
    const stopped = list({});
    expect(show(keepPlan(was.fresh, stopped.fresh, stopped.apps, ['c']))).toStrictEqual(['rest: a b c d']);
    // `a` and `d` run by now, and stand among the rest until a Refresh.
    const others = list({ a: up, d: up });
    expect(show(keepPlan(was.fresh, others.fresh, others.apps, ['c']))).toStrictEqual(['rest: a b d c']);
    const last = list({ d: up });
    const kept = keepPlan(last.fresh, list({ d: up, b: up }).fresh, last.apps);
    expect(show(keepPlan(kept, list({ b: up }).fresh, last.apps, ['d']))).toStrictEqual(['rest: a b c d']);
  });
  // Invariant: a stopped worktree of a listed project has no section and goes.
  it('a moved worktree goes', () => {
    const was = at(app({ id: 'a' }), wt('a', 'k', up));
    const next = at(app({ id: 'a' }), wt('a', 'k'));
    expect(show(keepPlan(was.fresh, next.fresh, next.apps, ['a:k']))).toStrictEqual(['rest: a']);
    expect(show(keepPlan(was.fresh, next.fresh, next.apps))).toStrictEqual(['running: a:k', 'rest: a']);
  });
});

describe('keepPlan when the session changes', () => {
  const day = (n: number) => ({ lastCommitAt: `2026-05-0${n}T00:00:00Z` });
  const up = { status: 'running' } as const;
  // `b` runs and `r` is down by now, and both stand where they were until a Refresh.
  const apps = [app({ id: 'a', ...day(9) }), app({ id: 'b', ...day(7), ...up }), app({ id: 'c', ...day(3) }), app({ id: 'r' }),
    wt('a', 'live', up), wt('a', 'bad', { status: 'crashed', error: 'x' }), wt('a', 'down'), wt('lost', 'k', day(5)), wt('a', 'next', { ...up, ...day(8) })];
  const on = (session: string): Plan => [{ id: 'session', ids: [session] }, { id: 'running', ids: ['r', ...['a:next', 'a:live', 'a:bad'].filter((id) => id !== session)] }, { id: 'rest', ids: ['a', 'b', ...(session === 'lost:k' ? [] : ['lost:k']), 'c'] }];
  const to = (was: Plan, session: string | null, find = '') => keepPlan(was, planList(apps, [], find, {}, session), apps);

  // Invariant: the old one goes to the end of the running, to its place among the rest or out of the list, the new one leaves
  // its section for the top, and no other app changes its section or place.
  it.each([
    ['a:live', ['session: a:next', 'running: r a:bad a:live', 'rest: a b lost:k c']],
    ['a:bad', ['session: a:next', 'running: r a:live a:bad', 'rest: a b lost:k c']],
    ['lost:k', ['session: a:next', 'running: r a:live a:bad', 'rest: a b lost:k c']],
    ['a:down', ['session: a:next', 'running: r a:live a:bad', 'rest: a b lost:k c']],
  ])('from %s', (from, then) => {
    expect(show(to(on(from), 'a:next'))).toStrictEqual(then);
  });
  // Invariant: with no worktree's session open any more there is no top row, and the old one is where it belongs.
  it('to none', () => {
    expect(show(to(on('a:next'), null))).toStrictEqual(['running: r a:live a:bad a:next', 'rest: a b lost:k c']);
  });
  // Invariant: the same session leaves the plan the same object, whatever became of its app; so does a change during a search.
  it('the same session, and a search', () => {
    const was = to([], 'a:live');
    expect(to(was, 'a:live')).toBe(was);
    const stopped = apps.map((a) => (a.id === 'a:live' ? wt('a', 'live') : a));
    expect(keepPlan(was, planList(stopped, [], '', {}, 'a:live'), stopped, ['a:live'])).toBe(was);
    const found = planList(apps, [], 'a', {}, 'a:live');
    expect(to(found, 'a:next', 'a')).toBe(found);
  });
});

describe('sections', () => {
  const apps = [
    app({ id: 'a', status: 'running', tunnel }), app({ id: 'b', status: 'unconfirmed', error: 'x' }), app({ id: 'c', tunnel }),
    app({ id: 'd', status: 'crashed', error: 'x' }), app({ id: 'e', manifestError: 'bad' }), app({ id: 'f' }), app({ id: 'g' }), app({ id: 'h', status: 'starting' }),
  ];
  // Invariant: every app that is up, every share, a paused one too, and every failure is counted, a broken manifest included.
  it('sectionCounts', () => {
    expect(sectionCounts(apps, { f: refused() })).toStrictEqual({ running: 2, shared: 2, failed: 3 });
  });
  // Invariant: the second section says whether a pinned one is above it and whether anything in it failed.
  it('sectionTitle', () => {
    const [p, r, o] = [{ id: 'pinned', ids: ['a'] }, { id: 'running', ids: ['b'] }, { id: 'rest', ids: ['c'] }] as const as unknown as Plan;
    expect([p, r, o].map((s) => sectionTitle([p, r, o], s, 0))).toStrictEqual(['Pinned', 'Also running', 'Other apps']);
    expect(sectionTitle([p, r], r, 1)).toBe('Also running or failed');
    expect(sectionTitle([r, o], r, 0)).toBe('Running now');
    expect(sectionTitle([r, o], r, 2)).toBe('Running now or failed');
    expect(sectionTitle([r, o], o, 2)).toBe('Other apps');
  });
  // Invariant: under a top row the running section says "also", as it does under pins.
  it('sectionTitle under a top row', () => {
    const [s, r] = [{ id: 'session', ids: ['a:k'] }, { id: 'running', ids: ['b'] }] as const as unknown as Plan;
    expect(sectionTitle([s, r], r, 0)).toBe('Also running');
  });
});

// Invariant: a worktree is titled by its branch without cc's own prefix, a detached one by its key.
it('rowTitle', () => {
  expect(rowTitle(app({ id: 'web', name: 'Web' }))).toBe('Web');
  expect(rowTitle(wt('web', 'fix'))).toBe('fix');
  expect(rowTitle(wt('web', 'k', { branch: 'feat/x' }))).toBe('feat/x');
  expect(rowTitle(wt('web', 'k', { branch: null }))).toBe('k');
});

describe('rowStatus', () => {
  type Case = [string, Partial<App>, string, string, { error?: ActionError; busy?: BusyAction }?];
  // Invariant: what each state reads as, and the dot it has.
  it.each<Case>([
    ['stopped', { lastCommitAt: ago(9) }, 'stopped', 'Edited 9h ago'],
    ['stopped, no commit', {}, 'stopped', 'Not running'],
    ['stopped, share kept', { lastCommitAt: ago(9), tunnel }, 'stopped', 'Not running, shared'],
    ['start asked', {}, 'starting', 'Starting', { busy: 'start' }],
    ['restart asked', { status: 'running' }, 'starting', 'Starting', { busy: 'restart' }],
    ['asked again after a crash', { status: 'crashed', error: 'x' }, 'starting', 'Starting', { busy: 'start' }],
    ['starting', { status: 'starting', startingForMs: 4000 }, 'starting', 'Starting'],
    ['ready', { status: 'ready' }, 'running', 'Running'],
    ['running, shared', { status: 'running', tunnel }, 'running', 'Shared, running'],
    ['outdated', { status: 'running', outOfDate: true }, 'running', 'Older commit, running'],
    ['outdated, shared', { status: 'running', outOfDate: true, tunnel }, 'running', 'Older commit, running'],
    ['auto-share pending', { status: 'running', autoShareStatus: 'pending' }, 'running', 'Making link'],
    ['auto-share failed', { status: 'running', autoShareStatus: 'failed', autoShareError: 'no answer' }, 'running', '[No link]'],
    ['slow', { status: 'unconfirmed', error: 'no answer from /up after 30s' }, 'slow', '[Slow]: no answer from /up after 30s'],
    ['crashed', { status: 'crashed', error: 'exited with code 1\nthe log' }, 'failed', '[Failed]: exited with code 1'],
    ['crashed, no reason', { status: 'crashed' }, 'failed', '[Failed]'],
    ['start refused', { lastCommitAt: ago(1) }, 'failed', '[Failed]: port 3000 is busy', { error: refused('port 3000 is busy\nmore') }],
    ['another refusal', { lastCommitAt: ago(1) }, 'stopped', 'Edited 1h ago', { error: refused('nope', 'pin') }],
    ['auto-start failed', { autoStartError: 'port busy' }, 'failed', '[Failed]: port busy'],
    ['broken manifest', { manifestError: 'bad json', error: 'bad json' }, 'failed', '[Failed]: bad json'],
    ['broken manifest, named by its path', { path: '/p/web', manifestError: '/p/web/.hub.json: invalid JSON' }, 'failed', '[Failed]: .hub.json: invalid JSON'],
    ['source gone, up', { status: 'running', sourceMissing: true }, 'running', 'Running, source removed'],
    ['source gone, down', { status: 'crashed', error: 'x', sourceMissing: true }, 'failed', '[Failed]: its source was removed'],
  ])('%s', (_, over, state, text, { error, busy } = {}) => {
    const s = rowStatus(app(over), { error, busy, now: NOW });
    expect([s.state, [s.mark && `[${s.mark}]`, s.text].filter(Boolean).join(': ')]).toStrictEqual([state, text]);
  });
  // Invariant: that an app is outdated comes first, however it is shared and whichever device asks.
  it.each<[string, Partial<App>, { error?: ActionError }?]>([
    ['link made', { here: far({ link: 'wait' }) }],
    ['link failed', { here: far({ linkError: 'no cloudflared' }) }],
    ['link refused', { here: far() }, { error: { action: 'share', text: 'refused' } }],
    ['not shared', { here: far() }],
    ['network only', { here: far(), tunnel: { ...tunnel, kind: 'lan' } }],
    ['shared', { here: far({ link: 'yes' }), tunnel }],
    ['auto-share pending', { autoShareStatus: 'pending' }],
  ])('outdated, %s', (_, over, { error } = {}) => {
    expect(rowStatus(app({ status: 'running', outOfDate: true, ...over }), { error, now: NOW })).toMatchObject({ mark: null, text: 'Older commit, running' });
  });
  // Invariant: on a device that needs a link, a running app's row says whether there is one that opens here, the word that matters first.
  it.each<[string, Partial<App['here']>, Partial<App>, string, { error?: ActionError; busy?: BusyAction }?]>([
    ['being made', { link: 'wait' }, {}, 'Making link'],
    ['just asked for', {}, {}, 'Making link', { busy: 'share' }],
    ['failed', { linkError: 'no cloudflared\nlog' }, {}, '[No link]'],
    ['refused', {}, {}, '[No link]', { error: { action: 'share', text: 'refused' } }],
    ['none', {}, {}, 'Not shared, running'],
    ['of no use here', {}, { tunnel: { ...tunnel, kind: 'lan' } }, 'Network only, running'],
    ['ending', {}, { tunnel }, 'Not shared, running'],
    ['works', { link: 'yes' }, { tunnel }, 'Shared, running'],
    ['not seen to answer', { link: 'yes', linkUnsure: true }, { tunnel }, 'Link not confirmed'],
    ['not seen to answer, not needed here', { direct: 'yes', link: 'yes', linkUnsure: true }, { tunnel }, 'Shared, running'],
  ])('link %s', (_, h, over, text, { error, busy } = {}) => {
    const s = rowStatus(app({ status: 'running', here: far(h), ...over }), { error, busy, now: NOW });
    expect([s.mark && `[${s.mark}]`, s.text].filter(Boolean).join(': ')).toBe(text);
  });
});

// Invariant: a worktree's line names its app, before the status, or after a failure's reason and what is said of a link; a stopped app says how many
// links it has, unless it has one, is shared or a search matched some, which then come first; unfolded links are not told.
it.each<[string, Partial<App>, string, boolean, string, string]>([
  ['one link', {}, '', false, '', ''],
  ['several links', { routes: several }, '', false, '', '3 links'],
  ['several links, shared', { routes: several, tunnel }, '', false, '', ''],
  ['several links, starting', { routes: several, status: 'starting' }, '', false, '', ''],
  ['a worktree', { id: 'web:k', name: 'Web', isWorktree: true, routes: several }, '', false, 'Web', '3 links'],
  ['a failed worktree', { id: 'web:k', name: 'Web', isWorktree: true, status: 'crashed', error: 'exited' }, '', false, '', 'Web'],
  ['a shared worktree', { id: 'web:k', name: 'Web', isWorktree: true, status: 'running', tunnel }, '', false, '', 'Web'],
  ['a matched link', { routes: several }, several[1].name, false, several[1].name, ''],
  ['a matched link of a worktree', { id: 'web:k', name: 'Web', isWorktree: true, routes: several }, several[1].name, false, `${several[1].name} · Web`, ''],
  ['a matched link with a row of its own', { routes: several, status: 'running' }, several[1].name, true, '', ''],
])('rowNotes: %s', (_, over, find, unfolded, before, after) => {
  expect(rowNotes(app(over), { now: NOW }, find, unfolded)).toStrictEqual({ before, after });
});

describe('links', () => {
  const shown = (n: number, find = '', all = false) => {
    const { links, more } = linksShown(app({ routes: named('One', 'Two', 'Three', 'Four', 'Five', 'Six').slice(0, n) }), find, all);
    return [links.map((r) => r.name).join(' '), more];
  };
  // Invariant: up to four links all show; of more, the first three until the rest is asked for.
  it('four show, of five three do', () => {
    expect(shown(4)).toStrictEqual(['One Two Three Four', 0]);
    expect(shown(5)).toStrictEqual(['One Two Three', 2]);
    expect(shown(5, '', true)).toStrictEqual(['One Two Three Four Five', 2]);
  });
  // Invariant: a search shows the links it matched instead, and never hides just one.
  it('a search shows its matches', () => {
    expect(shown(6, 'fi')).toStrictEqual(['Five', 5]);
    expect(shown(6, 'none')).toStrictEqual(['One Two Three', 3]);
    expect(shown(5, 'o')).toStrictEqual(['One Two Four', 2]);
    expect(shown(6, 'e')).toStrictEqual(['One Three Five', 3]);
    expect(shown(4, 'one')).toStrictEqual(['One Two Three Four', 0]);
  });
  it('one link left over shows too', () => {
    const a = app({ routes: named('ax', 'bx', 'cx', 'dx', 'e') });
    expect(linksShown(a, 'x', false)).toStrictEqual({ links: a.routes, more: 0 });
  });
  // Invariant: the names a search matched are those of links only, and none without a search.
  it('linkHits', () => {
    const a = app({ name: 'Editor', routes: named('Main', 'Editor') });
    expect(linkHits(a, ' edit').map((r) => r.name)).toStrictEqual(['Editor']);
    expect(linkHits(a, '')).toStrictEqual([]);
  });
});
