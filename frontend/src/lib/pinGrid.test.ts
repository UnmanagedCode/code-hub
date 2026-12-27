import { describe, expect, it } from 'vitest';
import { keyPlace, landings, leftToShow, MAX_SCROLL_SPEED, nearest, scrollSpeed, within } from './pinGrid';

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

describe('leftToShow', () => {
  // What is left once the page has scrolled `by` that way, for a card 'top' to 'bottom' with its grip 40 px under its top.
  const after = (down: boolean, [top, bottom]: [number, number], by = 0) => {
    const d = down ? -by : by;
    return leftToShow(down, { top: top + d, bottom: bottom + d }, { top: top + 40 + d, bottom: top + 70 + d }, 400);
  };

  // Invariant: a card that sticks out on the side scrolled to needs just enough scrolling to show whole, and then no more.
  it.each([[true, 350, 450], [true, 500, 600], [false, -50, 50], [false, -300, -200]] as const)('down %s, a card from %i to %i', (down, top, bottom) => {
    const by = after(down, [top, bottom]);
    const [t, b] = down ? [top - by, bottom - by] : [top + by, bottom + by];
    expect(t).toBeGreaterThanOrEqual(0);
    expect(b).toBeLessThanOrEqual(400);
    expect(by).toBeLessThanOrEqual(down ? bottom - 400 + 10 : 10 - top);
    expect(after(down, [top, bottom], by)).toBe(0);
  });

  // Invariant: a card in view needs none, whichever way.
  it.each([true, false])('is 0 for a card in view (down %s)', (down) => {
    expect(after(down, [100, 200])).toBe(0);
  });

  // Invariant: a card taller than the viewport comes to rest with its top and its grip in view, from either side.
  it.each([[true, 300], [false, -500]] as const)('down %s, a card taller than the viewport', (down, top) => {
    const by = after(down, [top, top + 900]);
    const rest = down ? top - by : top + by;
    expect(rest).toBeGreaterThanOrEqual(0);
    expect(rest).toBeLessThan(20);
  });

  // Invariant: a grip further down than the viewport is tall wins over the card's top.
  it('shows a grip far down a tall card', () => {
    const by = leftToShow(true, { top: 300, bottom: 1200 }, { top: 900, bottom: 930 }, 400);
    expect(930 - by).toBeLessThanOrEqual(400);
    expect(900 - by).toBeGreaterThanOrEqual(0);
    expect(leftToShow(false, { top: 300 - by, bottom: 1200 - by }, { top: 900 - by, bottom: 930 - by }, 400)).toBe(0);
  });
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
