import { describe, expect, it } from 'vitest';
import { autoStartNotice, controlsFor, errorText, failure, groupApps, isUp, listView, metaItems, openActions, readinessNotice, refusal, relativeTime, routeRows, shortSha, sortApps, statusTone, statusWord, stopWarning } from './appView';
import { app } from '@/test/fixtures';

const ids = (list: { id: string }[]) => list.map((a) => a.id);

// Invariant: a failed boot auto-start is announced on the card with its reason; otherwise nothing is.
it('autoStartNotice: the failure text, or null', () => {
  expect(autoStartNotice(app({ autoStartError: 'port 3000 is busy' }))).toBe('Auto-start failed: port 3000 is busy');
  expect(autoStartNotice(app())).toBe(null);
});

describe('sortApps', () => {
  const a = app({ id: 'a', name: 'Zed', status: 'stopped', lastCommitAt: '2026-01-01T00:00:00Z' });
  const b = app({ id: 'b', name: 'alpha', status: 'crashed', lastCommitAt: null });
  const c = app({ id: 'c', name: 'Mid', status: 'ready', lastCommitAt: '2026-03-01T00:00:00Z' });
  const d = app({ id: 'd', name: 'beta', status: 'starting', lastCommitAt: '2026-03-01T00:00:00Z' });
  const e = app({ id: 'e', name: 'Able', status: 'running', lastCommitAt: null });

  // Invariant: Last edited is newest first, ties and missing dates by name, missing dates last.
  it('edited: newest first, nulls last, name breaks ties', () => {
    expect(ids(sortApps([a, b, c, d, e], 'edited'))).toStrictEqual(['d', 'c', 'a', 'e', 'b']);
  });
  // Invariant: Name sorts by display name.
  it('name: by display name', () => {
    expect(ids(sortApps([a, b, c, d, e], 'name'))).toStrictEqual(['e', 'b', 'd', 'c', 'a']);
  });
  // Invariant: Status ranks running/ready, starting, crashed, stopped; name within a rank.
  it('status: running/ready, starting, crashed, stopped; name within a rank', () => {
    expect(ids(sortApps([a, b, c, d, e], 'status'))).toStrictEqual(['e', 'c', 'd', 'b', 'a']);
  });
  // Invariant: an unconfirmed app is live, so Status ranks it with the running ones.
  it('status: unconfirmed ranks with running', () => {
    const u = app({ id: 'u', name: 'Zz', status: 'unconfirmed' });
    expect(ids(sortApps([b, d, u], 'status'))).toStrictEqual(['u', 'd', 'b']);
  });
  // Invariant: sorting never reorders the caller's array.
  it('does not mutate its input', () => {
    const list = [a, b, c];
    sortApps(list, 'name');
    expect(ids(list)).toStrictEqual(['a', 'b', 'c']);
  });
});

describe('groupApps', () => {
  // Invariant: worktrees nest under their project's main card, ordered by branch (else id); the sort applies to
  // mains only; a project with worktrees but no main gets an orphan group after every main.
  it('nests worktrees, sorts mains only, appends orphans', () => {
    const apps = [
      app({ id: 'web', project: 'web', name: 'web', lastCommitAt: '2026-01-01T00:00:00Z' }),
      app({ id: 'api', project: 'api', name: 'api', lastCommitAt: '2026-02-01T00:00:00Z' }),
      app({ id: 'web:z', project: 'web', isWorktree: true, branch: 'zeta', lastCommitAt: '2026-09-01T00:00:00Z' }),
      app({ id: 'web:a', project: 'web', isWorktree: true, branch: 'alpha' }),
      app({ id: 'lost:k2', project: 'lost', isWorktree: true, branch: null }),
      app({ id: 'lost:k1', project: 'lost', isWorktree: true, branch: null }),
    ];
    const groups = groupApps(apps, 'edited', []);
    expect(groups.map((g) => (g.kind === 'app' ? g.app.id : `orphan:${g.project}`))).toStrictEqual(['api', 'web', 'orphan:lost']);
    expect(groups[0].worktrees).toStrictEqual([]);
    expect(ids(groups[1].worktrees)).toStrictEqual(['web:a', 'web:z']);
    expect(ids(groups[2].worktrees)).toStrictEqual(['lost:k1', 'lost:k2']);
    expect(groupApps(apps, 'name', []).map((g) => (g.kind === 'app' ? g.app.id : g.project))).toStrictEqual(['api', 'web', 'lost']);
  });
  it('an empty listing has no groups', () => {
    expect(groupApps([], 'edited', [])).toStrictEqual([]);
  });

  const label = (g: ReturnType<typeof groupApps>[number]) => (g.kind === 'app' ? g.app.id : `orphan:${g.project}`);

  // Invariant: under every sort the always-on host's group comes first, with its worktrees nested under it; the
  // other groups keep exactly the order they would have without the host.
  it('the always-on host leads under every sort; the rest keep their sorted order', () => {
    // Without the pin the host sorts behind alpha under every key: oldest commit, name after alpha, running like alpha.
    const host = app({ id: 'code-conductor', alwaysOn: true, status: 'running', lastCommitAt: '2026-01-01T00:00:00Z' });
    const hostWorktree = app({ id: 'code-conductor:feat', isWorktree: true, branch: 'feat' });
    const others = [
      app({ id: 'alpha', status: 'running', lastCommitAt: '2026-05-01T00:00:00Z' }),
      app({ id: 'beta', status: 'starting', lastCommitAt: '2026-03-01T00:00:00Z' }),
      app({ id: 'zed', status: 'stopped', lastCommitAt: '2026-04-01T00:00:00Z' }),
      app({ id: 'lost:k', isWorktree: true, branch: 'k' }),
    ];
    for (const sort of ['edited', 'name', 'status'] as const) {
      const groups = groupApps([...others, hostWorktree, host], sort, []);
      expect(label(groups[0])).toBe('code-conductor');
      expect(ids(groups[0].worktrees)).toStrictEqual(['code-conductor:feat']);
      expect(groups.slice(1).map(label)).toStrictEqual(groupApps(others, sort, []).map(label));
      expect(label(groups[groups.length - 1])).toBe('orphan:lost');
    }
  });

  // Invariant: the pin keys on alwaysOn, not on the code-conductor id — a standalone code-conductor sorts like any app.
  it('a code-conductor app that is not always-on sorts like any other', () => {
    const apps = [app({ id: 'code-conductor', alwaysOn: false }), app({ id: 'alpha' })];
    expect(groupApps(apps, 'name', []).map(label)).toStrictEqual(['alpha', 'code-conductor']);
  });
});

describe('groupApps with pins', () => {
  const label = (g: ReturnType<typeof groupApps>[number]) => (g.kind === 'app' ? g.app.id : `orphan:${g.project}`);
  const host = app({ id: 'code-conductor', alwaysOn: true, status: 'running' });
  const apps = [
    app({ id: 'alpha', status: 'running', lastCommitAt: '2026-05-01T00:00:00Z' }),
    app({ id: 'beta', status: 'starting', lastCommitAt: '2026-03-01T00:00:00Z' }),
    app({ id: 'mid', status: 'stopped', lastCommitAt: '2026-04-01T00:00:00Z' }),
    app({ id: 'zed', status: 'stopped', lastCommitAt: '2026-01-01T00:00:00Z' }),
    app({ id: 'zed:k', isWorktree: true, branch: 'k' }),
    app({ id: 'lost:k', isWorktree: true, branch: 'k' }),
    host,
  ];

  // Invariant: under every sort the order is host, pins in pin order, then the rest exactly as sorted without
  // pins; a pinned project keeps its worktrees.
  it('host, then pins, then the rest, under every sort', () => {
    for (const sort of ['edited', 'name', 'status'] as const) {
      const groups = groupApps(apps, sort, ['zed', 'beta']);
      const unpinned = groupApps(apps, sort, []).map(label).filter((id) => id !== 'zed' && id !== 'beta' && id !== 'code-conductor');
      expect(groups.map(label), sort).toStrictEqual(['code-conductor', 'zed', 'beta', ...unpinned]);
      expect(ids(groups[1].worktrees), sort).toStrictEqual(['zed:k']);
    }
  });
});

describe('controlsFor', () => {
  // Invariant: a stopped (or crashed) app has nothing beside the main button.
  it('stopped or crashed: none', () => {
    for (const status of ['stopped', 'crashed'] as const) {
      expect(controlsFor(app({ status }), false)).toStrictEqual({ stop: null, restart: null, share: null });
    }
  });
  // Invariant: Share waits out a start and an auto-share in flight (one share per app at a time), while Stop and
  // Restart stay available.
  it('starting or auto-share pending: Share disabled, Stop and Restart enabled', () => {
    for (const over of [{ status: 'starting' as const }, { status: 'running' as const, autoShareStatus: 'pending' as const }]) {
      expect(controlsFor(app(over), false)).toStrictEqual({
        stop: { disabled: false }, restart: { disabled: false }, share: { label: 'Share', disabled: true },
      });
    }
    expect(controlsFor(app({ status: 'running', autoShareStatus: 'failed' }), false).share).toStrictEqual({ label: 'Share', disabled: false });
  });
  // Invariant: a running app offers Stop, Restart and Share; Restart is off with the source gone; busy disables all.
  it('running: Stop, Restart, Share', () => {
    for (const status of ['ready', 'running', 'unconfirmed'] as const) {
      expect(controlsFor(app({ status }), false)).toStrictEqual({
        stop: { disabled: false }, restart: { disabled: false }, share: { label: 'Share', disabled: false },
      });
    }
    expect(controlsFor(app({ status: 'running', sourceMissing: true }), false).restart).toStrictEqual({ disabled: true });
    expect(controlsFor(app({ status: 'running' }), true)).toStrictEqual({
      stop: { disabled: true }, restart: { disabled: true }, share: { label: 'Share', disabled: true },
    });
  });
  // Invariant: an always-on app (the host conductor) can't be stopped or restarted from here, only shared.
  it('alwaysOn: Share only', () => {
    expect(controlsFor(app({ status: 'running', alwaysOn: true }), false)).toStrictEqual({
      stop: null, restart: null, share: { label: 'Share', disabled: false },
    });
  });
  // Invariant: a shared app's Share reads "Shared" and is disabled.
  it('shared: the Share control reads Shared and is disabled', () => {
    expect(controlsFor(app({ status: 'running', tunnel: { url: 'https://x', links: [] } }), false).share).toStrictEqual({ label: 'Shared', disabled: true });
  });
});

describe('routeRows', () => {
  const routes = [
    { name: 'Main', path: '/', urls: ['http://127.0.0.1:5000/', 'http://192.0.2.1:5000/'] },
    { name: 'Editor', path: '/editor.html', urls: ['http://127.0.0.1:5000/editor.html'] },
  ];
  // Invariant: routes show only while the app is ready or running.
  it('null unless ready or running', () => {
    for (const status of ['stopped', 'starting', 'crashed'] as const) expect(routeRows(app({ status, routes }))).toBe(null);
    expect(routeRows(app({ status: 'running', routes: [] }))).toBe(null);
    expect(routeRows(app({ status: 'unconfirmed', routes }))).toStrictEqual(routeRows(app({ status: 'ready', routes })));
  });
  // Invariant: each route splits into its primary URL and the rest; names show only when there are several.
  it('primary/rest split; a single route has no name', () => {
    expect(routeRows(app({ status: 'ready', routes }))).toStrictEqual([
      { name: 'Main', path: '/', primary: 'http://127.0.0.1:5000/', rest: ['http://192.0.2.1:5000/'] },
      { name: 'Editor', path: '/editor.html', primary: 'http://127.0.0.1:5000/editor.html', rest: [] },
    ]);
    expect(routeRows(app({ status: 'running', routes: [routes[0]] }))).toStrictEqual([
      { name: null, path: '/', primary: 'http://127.0.0.1:5000/', rest: ['http://192.0.2.1:5000/'] },
    ]);
    expect(routeRows(app({ status: 'running', routes: [{ name: 'x', path: '/', urls: [] }] }))).toStrictEqual([
      { name: null, path: '/', primary: null, rest: [] },
    ]);
  });
});

describe('metaItems', () => {
  const now = Date.parse('2026-05-01T12:00:00Z');
  // Invariant: the meta row lists, in order, branch (worktrees), always on, id (when it differs from the name),
  // short sha, outdated, the edited label with its absolute date, and source removed.
  it('every item, in order', () => {
    const items = metaItems(app({
      id: 'web:k', name: 'Web', isWorktree: true, branch: 'feat', alwaysOn: true, currentSha: '0123456789abcdef',
      outOfDate: true, lastCommitAt: '2026-05-01T11:00:00Z', sourceMissing: true,
    }), now);
    expect(items.map((i) => [i.kind, i.text])).toStrictEqual([
      ['branch', 'feat'], ['alwaysOn', 'always on'], ['id', 'web:k'], ['sha', '0123456'], ['outdated', 'outdated'],
      ['edited', 'edited 1h ago'], ['sourceMissing', 'source removed'],
    ]);
    expect(items.find((i) => i.kind === 'edited')?.title).toBe(new Date('2026-05-01T11:00:00Z').toLocaleString());
  });
  // Invariant: nothing is listed that the app does not carry; a main checkout shows no branch.
  it('omits what is absent', () => {
    expect(metaItems(app({ id: 'web', name: 'web', branch: 'main', isWorktree: false }), now)).toStrictEqual([]);
  });
});

// Invariant: the relative label rounds into s, m, h, d, mo and y at each unit's boundary, clamps the future to 0s,
// and is empty for a missing or unparseable date.
it('relativeTime: each unit boundary', () => {
  const now = Date.parse('2026-05-01T00:00:00Z');
  const ago = (sec: number) => relativeTime(new Date(now - sec * 1000).toISOString(), now);
  expect(ago(0)).toBe('0s ago');
  expect(ago(59)).toBe('59s ago');
  expect(ago(60)).toBe('1m ago');
  expect(ago(59 * 60)).toBe('59m ago');
  expect(ago(60 * 60)).toBe('1h ago');
  expect(ago(23 * 3600)).toBe('23h ago');
  expect(ago(24 * 3600)).toBe('1d ago');
  expect(ago(29 * 86400)).toBe('29d ago');
  expect(ago(30 * 86400)).toBe('1mo ago');
  expect(ago(11 * 30 * 86400)).toBe('11mo ago');
  expect(ago(12 * 30 * 86400)).toBe('1y ago');
  expect(ago(-60)).toBe('0s ago');
  expect(relativeTime(null, now)).toBe('');
  expect(relativeTime('not a date', now)).toBe('');
});

// Invariant: ready reads as running and unconfirmed as slow; every status maps to its tone.
it('statusWord and statusTone', () => {
  expect(statusWord('ready')).toBe('running');
  for (const s of ['running', 'starting', 'stopped', 'crashed'] as const) expect(statusWord(s)).toBe(s);
  expect(statusTone('ready')).toBe('success');
  expect(statusTone('running')).toBe('success');
  expect(statusTone('starting')).toBe('warning');
  expect(statusTone('crashed')).toBe('destructive');
  expect(statusTone('stopped')).toBe('muted');
  expect(statusWord('unconfirmed')).toBe('slow');
  expect(statusTone('unconfirmed')).toBe('warning');
});

// Invariant: up means a live process past starting.
it('isUp: ready, running and unconfirmed only', () => {
  for (const s of ['ready', 'running', 'unconfirmed'] as const) expect(isUp(s)).toBe(true);
  for (const s of ['stopped', 'starting', 'crashed'] as const) expect(isUp(s)).toBe(false);
});

// Invariant: an unconfirmed app's reason is said once, in its notice; its error text keeps only a manifest error.
it('readinessNotice and errorText', () => {
  const unsure = app({ status: 'unconfirmed', error: 'nothing is listening on port 5000 after 30s' });
  expect(readinessNotice(unsure)).toContain('nothing is listening on port 5000 after 30s');
  expect(errorText(unsure)).toBe(null);
  expect(errorText({ ...unsure, manifestError: 'bad json' })).toBe('bad json');
  const crashed = app({ status: 'crashed', error: 'exited' });
  expect(readinessNotice(crashed)).toBe(null);
  expect(errorText(crashed)).toBe('exited');
});

// Invariant: a crash splits into its reason and the output after it; other statuses have no failure.
it('failure: the reason, and the log when there is one', () => {
  expect(failure(app({ status: 'crashed', error: 'exited (code=1)\nline 1\n\nline 2\n' }))).toStrictEqual({ reason: 'exited (code=1)', log: 'line 1\n\nline 2' });
  expect(failure(app({ status: 'crashed', error: 'exited (code=1)\n' }))).toStrictEqual({ reason: 'exited (code=1)', log: null });
  expect(failure(app({ status: 'crashed', error: 'spawn failed' }))).toStrictEqual({ reason: 'spawn failed', log: null });
  expect(failure(app({ status: 'unconfirmed', error: 'no answer' }))).toBe(null);
  expect(failure(app({ status: 'stopped' }))).toBe(null);
});

// Invariant: a refused start stops mattering once the app is on its way or up; any other refusal stays.
it('refusal: a start\'s only while the app is down', () => {
  const start = { action: 'start', text: 'port busy' } as const;
  const pin = { action: 'pin', text: 'no such app' } as const;
  for (const status of ['stopped', 'crashed'] as const) expect(refusal(app({ status }), start)).toBe(start);
  for (const status of ['starting', 'ready', 'running', 'unconfirmed'] as const) {
    expect(refusal(app({ status }), start)).toBe(null);
    expect(refusal(app({ status }), pin)).toBe(pin);
  }
  expect(refusal(app(), undefined)).toBe(null);
});

// Invariant: only a shared app's Stop carries a warning, and it names the link.
it('stopWarning: null when unshared, else the share URL', () => {
  expect(stopWarning(app({ status: 'running' }))).toBe(null);
  expect(stopWarning(app({ tunnel: { url: 'https://x.trycloudflare.com', links: [] } }))).toContain('https://x.trycloudflare.com');
});

it('shortSha: seven characters, empty for none', () => {
  expect(shortSha('0123456789')).toBe('0123456');
  expect(shortSha(null)).toBe('');
});

// Invariant: before any load the list is loading (or the first failure); after a load it shows the data, and a
// later failure marks it stale instead of hiding it.
it('listView: loading, error, empty, list and stale', () => {
  expect(listView({ loaded: false, error: null, apps: [] })).toStrictEqual({ state: 'loading', stale: false });
  expect(listView({ loaded: false, error: 'down', apps: [] })).toStrictEqual({ state: 'error', stale: false });
  expect(listView({ loaded: true, error: null, apps: [] })).toStrictEqual({ state: 'empty', stale: false });
  expect(listView({ loaded: true, error: null, apps: [app()] })).toStrictEqual({ state: 'list', stale: false });
  expect(listView({ loaded: true, error: 'down', apps: [app()] })).toStrictEqual({ state: 'list', stale: true });
  expect(listView({ loaded: true, error: 'down', apps: [] })).toStrictEqual({ state: 'empty', stale: true });
});

describe('openActions', () => {
  const route = (name: string, ...urls: string[]) => ({ name, path: `/${name}`, urls });
  const routes = [route('Main', 'http://127.0.0.1:5000/'), route('Editor', 'http://127.0.0.1:5000/editor'), route('Admin', 'http://127.0.0.1:5000/admin')];
  // Invariant: an app that is not serving offers no Open.
  it('is empty unless the app is running', () => {
    for (const status of ['stopped', 'starting', 'crashed'] as const) expect(openActions(app({ status, routes }))).toStrictEqual([]);
  });
  // Invariant: the first route is the main button's; each other one is named, with a distinct key.
  it('the routes after the first are named, with distinct keys', () => {
    expect(openActions(app({ status: 'ready', routes: routes.slice(0, 1) }))).toStrictEqual([]);
    const acts = openActions(app({ status: 'running', routes }));
    expect(acts.map((a) => a.label)).toStrictEqual(['Open Editor', 'Open Admin']);
    expect(acts.map((a) => a.url)).toStrictEqual(['http://127.0.0.1:5000/editor', 'http://127.0.0.1:5000/admin']);
    expect(new Set(acts.map((a) => a.key)).size).toBe(2);
  });
  // Invariant: a route with no URL has no Open, and a first route without one doesn't move the others up.
  it('skips a route with no URLs', () => {
    expect(openActions(app({ status: 'running', routes: [routes[0], route('Editor'), routes[2]] })).map((a) => a.label)).toStrictEqual(['Open Admin']);
    expect(openActions(app({ status: 'running', routes: [route('Main'), routes[1]] })).map((a) => a.label)).toStrictEqual(['Open Editor']);
  });
});
