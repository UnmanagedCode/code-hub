import { describe, expect, it } from 'vitest';
import { controlsFor, failure, isMoot, isUp, listView, metaItems, readinessNotice, relativeTime, shortSha, stopWarning } from './appView';
import { app, far, here } from '@/test/fixtures';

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
        stop: { disabled: false }, restart: { disabled: false }, share: { disabled: true },
      });
    }
    expect(controlsFor(app({ status: 'running', autoShareStatus: 'failed' }), false).share).toStrictEqual({ disabled: false });
  });
  // Invariant: a running app offers Stop, Restart and Share; Restart is off with the source gone; busy disables all.
  it('running: Stop, Restart, Share', () => {
    for (const status of ['ready', 'running', 'unconfirmed'] as const) {
      expect(controlsFor(app({ status }), false)).toStrictEqual({
        stop: { disabled: false }, restart: { disabled: false }, share: { disabled: false },
      });
    }
    expect(controlsFor(app({ status: 'running', sourceMissing: true }), false).restart).toStrictEqual({ disabled: true });
    expect(controlsFor(app({ status: 'running' }), true)).toStrictEqual({
      stop: { disabled: true }, restart: { disabled: true }, share: { disabled: true },
    });
  });
  // Invariant: an always-on app (the host conductor) can't be stopped or restarted from here, only shared.
  it('alwaysOn: Share only', () => {
    expect(controlsFor(app({ status: 'running', alwaysOn: true }), false)).toStrictEqual({
      stop: null, restart: null, share: { disabled: false },
    });
  });
  // Invariant: a shared app has no Share to press.
  it('shared: no Share control', () => {
    expect(controlsFor(app({ status: 'running', tunnel: { url: 'https://x', links: [] } }), false).share).toBe(null);
  });
});

describe('metaItems', () => {
  const now = Date.parse('2026-05-01T12:00:00Z');
  // Invariant: the meta row lists, in order, branch (worktrees), always on, id (when it differs from the name),
  // short sha, the edited label with its absolute date, and source removed.
  it('every item, in order', () => {
    const items = metaItems(app({
      id: 'web:k', name: 'Web', isWorktree: true, branch: 'feat', alwaysOn: true, currentSha: '0123456789abcdef',
      outOfDate: true, lastCommitAt: '2026-05-01T11:00:00Z', sourceMissing: true,
    }), now);
    expect(items.map((i) => [i.kind, i.text])).toStrictEqual([
      ['branch', 'feat'], ['alwaysOn', 'always on'], ['id', 'web:k'], ['sha', '0123456'],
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

// Invariant: up means a live process past starting.
it('isUp: ready, running and unconfirmed only', () => {
  for (const s of ['ready', 'running', 'unconfirmed'] as const) expect(isUp(s)).toBe(true);
  for (const s of ['stopped', 'starting', 'crashed'] as const) expect(isUp(s)).toBe(false);
});

// Invariant: only an unconfirmed app is told about as slow, with its reason.
it('readinessNotice', () => {
  const unsure = app({ status: 'unconfirmed', error: 'nothing is listening on port 5000 after 30s' });
  expect(readinessNotice(unsure)).toContain('nothing is listening on port 5000 after 30s');
  const crashed = app({ status: 'crashed', error: 'exited' });
  expect(readinessNotice(crashed)).toBe(null);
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
it('isMoot: a start\'s refusal, once the app is not down', () => {
  const start = { action: 'start', text: 'port busy' } as const;
  const pin = { action: 'pin', text: 'no such app' } as const;
  for (const status of ['stopped', 'crashed'] as const) expect(isMoot(app({ status }), start)).toBe(false);
  for (const status of ['starting', 'ready', 'running', 'unconfirmed'] as const) {
    expect(isMoot(app({ status }), start)).toBe(true);
    expect(isMoot(app({ status }), pin)).toBe(false);
  }
});

// Invariant: a refused share stops mattering once this device can open the app, or a link is on its way; until then it stays.
it('isMoot: a share\'s refusal, once the app opens here or is about to', () => {
  const share = { action: 'share', text: 'refused' } as const;
  for (const h of [here(), far({ link: 'yes' }), far({ link: 'wait' })]) expect(isMoot(app({ status: 'running', here: h }), share)).toBe(true);
  for (const h of [far(), far({ link: 'unanswered' }), far({ link: 'paused' })]) expect(isMoot(app({ status: 'running', here: h }), share)).toBe(false);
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

// Invariant: before any load the list is loading, or failed at the first; after a load it shows the data, whatever a
// later load does.
it('listView: loading, error, empty and list', () => {
  expect(listView({ loaded: false, error: null, apps: [] })).toBe('loading');
  expect(listView({ loaded: false, error: 'down', apps: [] })).toBe('error');
  for (const error of [null, 'down']) {
    expect(listView({ loaded: true, error, apps: [] })).toBe('empty');
    expect(listView({ loaded: true, error, apps: [app()] })).toBe('list');
  }
});

