import { describe, expect, it } from 'vitest';
import { pinControls, visiblePins } from './pins';
import { app } from '@/test/fixtures';

const apps = [
  app({ id: 'a' }),
  app({ id: 'b' }),
  app({ id: 'c' }),
  app({ id: 'a:wt', isWorktree: true }),
  app({ id: 'host', alwaysOn: true }),
];
const byId = (id: string) => apps.find((x) => x.id === id)!;

// Invariant: pin order wins; ids with no project card (missing, a worktree, the always-on host) are skipped.
it('visiblePins keeps pin order and skips ids with no card', () => {
  expect(visiblePins(apps, ['c', 'gone', 'a:wt', 'host', 'a'])).toStrictEqual(['c', 'a']);
});

describe('pinControls', () => {
  // Invariant: a worktree and the always-on host have no pin controls.
  it('is null for a worktree and the host', () => {
    expect(pinControls(byId('a:wt'), apps, [])).toBeNull();
    expect(pinControls(byId('host'), apps, ['host'])).toBeNull();
  });

  // Invariant: the ends have no move, and an unpinned card none at all.
  it('has no move past an end, or when unpinned', () => {
    expect(pinControls(byId('a'), apps, ['a', 'b'])).toStrictEqual({ pinned: true, up: null, down: { after: 'b' } });
    expect(pinControls(byId('b'), apps, ['a', 'b'])).toStrictEqual({ pinned: true, up: { before: 'a' }, down: null });
    expect(pinControls(byId('c'), apps, ['a', 'b'])).toStrictEqual({ pinned: false, up: null, down: null });
  });

  // Invariant: a move's anchor is the nearest pin with a card, past any dormant one.
  it('anchors on the nearest visible pin', () => {
    expect(pinControls(byId('b'), apps, ['a', 'gone', 'b', 'a:wt', 'c'])).toStrictEqual({ pinned: true, up: { before: 'a' }, down: { after: 'c' } });
  });
});
