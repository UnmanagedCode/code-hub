import { describe, expect, it } from 'vitest';
import { canPin, dropMove, moveStatus, visiblePins, withMove, type PinMove } from './pins';
import { app } from '@/test/fixtures';

const apps = [
  app({ id: 'a' }),
  app({ id: 'b' }),
  app({ id: 'c' }),
  app({ id: 'a:wt', isWorktree: true }),
  app({ id: 'host', alwaysOn: true }),
];

// Invariant: only a project's main checkout can be pinned; a worktree and the always-on host never can.
it('canPin is false for a worktree and the host', () => {
  expect(apps.filter(canPin).map((a) => a.id)).toStrictEqual(['a', 'b', 'c']);
});

// Invariant: pin order wins; ids with no project card (missing, a worktree, the always-on host) are skipped.
it('visiblePins keeps pin order and skips ids with no card', () => {
  expect(visiblePins(apps, ['c', 'gone', 'a:wt', 'host', 'a'])).toStrictEqual(['c', 'a']);
});

describe('withMove', () => {
  // Invariant: the card gets its place and the others keep their relative order; past the end is the last place.
  it('moves only the named card', () => {
    const order = ['a', 'b', 'c', 'd'];
    expect(withMove(order, { id: 'b', to: 0 })).toStrictEqual(['b', 'a', 'c', 'd']);
    expect(withMove(order, { id: 'b', to: 2 })).toStrictEqual(['a', 'c', 'b', 'd']);
    expect(withMove(order, { id: 'b', to: 9 })).toStrictEqual(['a', 'c', 'd', 'b']);
  });

  // Invariant: a card that is not in the order changes nothing.
  it('leaves the order alone for a card not in it', () => {
    expect(withMove(['a', 'b'], { id: 'x', to: 0 })).toStrictEqual(['a', 'b']);
  });
});

describe('dropMove', () => {
  // The server's rule for a move request (`move` in src/pins.js).
  const serverMove = (ids: string[], id: string, move: PinMove) => {
    const next = ids.filter((x) => x !== id);
    next.splice('before' in move ? next.indexOf(move.before) : next.indexOf(move.after) + 1, 0, id);
    return next;
  };

  // Invariant: for every card and place, the server's answer to the request shows the order the user dropped, and the
  // pins that did not move, dormant ones included, keep their relative order.
  it('gives the order shown, for every from/to pair with dormant pins between', () => {
    const stored = ['x1', 'a', 'x2', 'b', 'c', 'x3', 'd', 'x4'];
    const order = stored.filter((id) => !id.startsWith('x'));
    for (const id of order) {
      for (let to = 0; to < order.length; to++) {
        const move = dropMove(order, { id, to });
        const after = move ? serverMove(stored, id, move) : stored;
        expect(after.filter((x) => order.includes(x)), `${id} to ${to}`).toStrictEqual(withMove(order, { id, to }));
        expect(after.filter((x) => x !== id), `${id} to ${to}`).toStrictEqual(stored.filter((x) => x !== id));
      }
    }
  });

  // Invariant: a drop on the card's own place is no move, also when that place is given as past the end.
  it('is null when nothing moves', () => {
    expect(dropMove(['a', 'b'], { id: 'a', to: 0 })).toBeNull();
    expect(dropMove(['a', 'b'], { id: 'b', to: 5 })).toBeNull();
    expect(dropMove(['a', 'b'], { id: 'x', to: 0 })).toBeNull();
  });
});

// Invariant: a screen reader hears the card and its place counted from 1, and that a drop is a drop.
it('moveStatus names the card and its place', () => {
  expect(moveStatus('web', 1, 5, false)).toBe('web: place 2 of 5');
  expect(moveStatus('web', 1, 5, true)).toBe('web dropped at place 2 of 5');
});
