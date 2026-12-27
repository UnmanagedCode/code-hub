import { describe, expect, it } from 'vitest';
import { keyPlace, landings, MAX_SCROLL_SPEED, nearest, scrollSpeed, within } from './pinGrid';

const grid = (columns: number) => ({ columns, columnStep: 100, rowGap: 10 });

describe('landings', () => {
  // Invariant: a landing is where the grid puts that cell: its column, below the tallest card of every row above.
  it.each([
    { columns: 1, lead: [], want: [[0, 0], [0, 60], [0, 270], [0, 310]] },
    { columns: 1, lead: [90], want: [[0, 100], [0, 160], [0, 370], [0, 410]] },
    { columns: 2, lead: [], want: [[0, 0], [100, 0], [0, 210], [100, 210]] },
    { columns: 2, lead: [90], want: [[100, 0], [0, 100], [100, 100], [0, 310]] },
    { columns: 3, lead: [], want: [[0, 0], [100, 0], [200, 0], [0, 210]] },
    { columns: 3, lead: [90], want: [[100, 0], [200, 0], [0, 210], [100, 210]] },
  ])('$columns columns, lead $lead', ({ columns, lead, want }) => {
    expect(landings(grid(columns), lead, [50, 200, 30]).map((p) => [p.x, p.y])).toStrictEqual(want);
  });
});

describe('nearest', () => {
  // Invariant: a short card dragged steadily past a tall one changes place once on the way down and once back up.
  it('does not flip between places past a tall neighbour', () => {
    const places = landings(grid(1), [], [400]);
    const down = Array.from({ length: 411 }, (_, y) => nearest(places, { x: 0, y }));
    const changes = (seq: number[]) => seq.filter((p, i) => i > 0 && p !== seq[i - 1]).length;
    expect([down[0], down.at(-1), changes(down)]).toStrictEqual([0, 1, 1]);
    expect(changes([...down].reverse())).toBe(1);
  });

  // Invariant: halfway between two landings the earlier one wins.
  it('takes the first of two equally near', () => {
    expect(nearest([{ x: 0, y: 0 }, { x: 0, y: 100 }], { x: 0, y: 50 })).toBe(0);
  });
});

// Invariant: the card never leaves the area its places span, and moves freely inside it.
it('within holds a point to the landings', () => {
  const places = landings(grid(2), [90], [50, 200, 30]);
  expect(within(places, { x: -50, y: -50 })).toStrictEqual({ x: 0, y: 0 });
  expect(within(places, { x: 900, y: 900 })).toStrictEqual({ x: 100, y: 310 });
  expect(within(places, { x: 40, y: 70 })).toStrictEqual({ x: 40, y: 70 });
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

// Invariant: Left and Right follow reading order. Up and Down keep the column, take the last place in a row too short
// for it (or the first beside the lead card), and do nothing where there is no such row. Other keys are not ours.
it.each([
  // key, from place, places, lead cards, columns, place after
  ['ArrowLeft', 2, 5, 0, 3, 1],
  ['ArrowLeft', 0, 5, 0, 3, 0],
  ['ArrowRight', 2, 5, 0, 3, 3],
  ['ArrowRight', 4, 5, 0, 3, 4],
  ['ArrowDown', 1, 3, 0, 1, 2],
  ['ArrowDown', 2, 3, 0, 1, 2],
  ['ArrowUp', 1, 3, 1, 1, 0],
  ['ArrowUp', 0, 3, 1, 1, 0],
  ['ArrowDown', 1, 5, 0, 3, 4],
  ['ArrowDown', 2, 5, 0, 3, 4],
  ['ArrowDown', 3, 5, 0, 3, 3],
  ['ArrowUp', 4, 5, 0, 3, 1],
  ['ArrowUp', 1, 5, 0, 3, 1],
  ['ArrowUp', 1, 5, 1, 2, 0],
  ['ArrowUp', 2, 5, 1, 2, 0],
  ['ArrowUp', 0, 5, 1, 2, 0],
  ['Enter', 1, 5, 0, 3, null],
])('keyPlace %s from %i of %i, lead %i, %i columns', (key, at, count, lead, columns, want) => {
  expect(keyPlace(key, at, count, lead, columns)).toBe(want);
});
