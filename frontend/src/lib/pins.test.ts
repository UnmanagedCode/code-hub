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

// Invariant: a main checkout can be pinned, the always-on host conductor included; a worktree never can.
it('canPin is true for a main checkout and the host, false for a worktree', () => {
  expect(apps.filter(canPin).map((a) => a.id)).toStrictEqual(['a', 'b', 'c', 'host']);
});

// Invariant: pin order wins; ids with no listed pinnable app (missing, or a worktree) are skipped.
it('visiblePins keeps pin order and skips ids with no such app', () => {
  expect(visiblePins(apps, ['c', 'gone', 'a:wt', 'host', 'a'])).toStrictEqual(['c', 'host', 'a']);
});

describe('withMove', () => {
  // Invariant: the app gets its place and the others keep their relative order; past the end is the last place.
  it('moves only the named app', () => {
    const order = ['a', 'b', 'c', 'd'];
    expect(withMove(order, { id: 'b', to: 0 })).toStrictEqual(['b', 'a', 'c', 'd']);
    expect(withMove(order, { id: 'b', to: 2 })).toStrictEqual(['a', 'c', 'b', 'd']);
    expect(withMove(order, { id: 'b', to: 9 })).toStrictEqual(['a', 'c', 'd', 'b']);
  });

  // Invariant: an app that is not in the order changes nothing.
  it('leaves the order alone for an app not in it', () => {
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

  // Invariant: for every app and place, the server's answer to the request shows the order the user dropped, and the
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

  // Invariant: a drop on the app's own place is no move, also when that place is given as past the end.
  it('is null when nothing moves', () => {
    expect(dropMove(['a', 'b'], { id: 'a', to: 0 })).toBeNull();
    expect(dropMove(['a', 'b'], { id: 'b', to: 5 })).toBeNull();
    expect(dropMove(['a', 'b'], { id: 'x', to: 0 })).toBeNull();
  });
});

// Invariant: a screen reader hears the app and its place counted from 1, and that a drop is a drop.
it('moveStatus names the app and its place', () => {
  expect(moveStatus('web', 1, 5, false)).toBe('web: place 2 of 5');
  expect(moveStatus('web', 1, 5, true)).toBe('web dropped at place 2 of 5');
});
