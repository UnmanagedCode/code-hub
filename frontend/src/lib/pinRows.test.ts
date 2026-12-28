import { describe, expect, it } from 'vitest';
import { keyPlace, leftToShow, MAX_SCROLL_SPEED, nearest, scrollSpeed, within } from './pinRows';

// Invariant: a row dragged steadily down and back takes each place once each way, changing halfway between two, and none
// beyond the first and the last.
it('nearest: each place once, halfway', () => {
  const down = Array.from({ length: 301 }, (_, i) => nearest(i - 50, 60, 4));
  const steps = down.flatMap((p, i) => (i > 0 && p !== down[i - 1] ? [i - 50] : []));
  expect(down[0]).toBe(0);
  expect(steps).toStrictEqual([31, 91, 151]);
  expect(down.at(-1)).toBe(3);
});

// Invariant: the row never leaves the span of its places, and moves freely inside it.
it('within holds a row to its places', () => {
  expect([-50, 70, 900].map((y) => within(y, 60, 4))).toStrictEqual([0, 70, 180]);
});

// Invariant: no scroll in the middle; towards an edge it grows, up is negative, and it never passes the maximum, even
// for a pointer outside the viewport. A viewport of any height keeps a middle that does not scroll.
it.each([800, 120])('scrollSpeed in a viewport %i tall', (height) => {
  expect(scrollSpeed(height / 2, height)).toBe(0);
  expect(scrollSpeed(5, height)).toBeLessThan(scrollSpeed(20, height));
  expect(scrollSpeed(20, height)).toBeLessThan(0);
  expect(scrollSpeed(height - 5, height)).toBeGreaterThan(scrollSpeed(height - 20, height));
  expect(scrollSpeed(height - 20, height)).toBeGreaterThan(0);
  for (const y of [0, -500]) expect(scrollSpeed(y, height)).toBe(-MAX_SCROLL_SPEED);
  for (const y of [height, height + 500]) expect(scrollSpeed(y, height)).toBe(MAX_SCROLL_SPEED);
});

describe('leftToShow', () => {
  // Invariant: a row that sticks out on the side scrolled to needs just enough scrolling to show whole, and then no more.
  it.each([[true, 350], [true, 500], [false, -50], [false, -300]] as const)('down %s, a row at %i', (down, top) => {
    const by = leftToShow(down, top, 60, 400);
    const rest = down ? top - by : top + by;
    expect(rest).toBeGreaterThanOrEqual(0);
    expect(rest + 60).toBeLessThanOrEqual(400);
    expect(by).toBeLessThanOrEqual(down ? top + 60 - 400 + 10 : 10 - top);
    expect(leftToShow(down, rest, 60, 400)).toBe(0);
  });

  // Invariant: a row in view needs none, whichever way.
  it.each([true, false])('is 0 for a row in view (down %s)', (down) => {
    expect(leftToShow(down, 100, 60, 400)).toBe(0);
  });
});

// Invariant: Up and Down go one place, and nowhere from the ends. Other keys are not ours.
it.each([
  ['ArrowUp', 2, 1], ['ArrowUp', 0, 0], ['ArrowDown', 1, 2], ['ArrowDown', 2, 2], ['ArrowLeft', 1, null], ['ArrowRight', 1, null], ['Enter', 1, null],
])('keyPlace %s from %i of 3', (key, at, want) => {
  expect(keyPlace(key, at, 3)).toBe(want);
});
