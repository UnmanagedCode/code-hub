// The geometry of moving a pinned card in the card grid, as pure functions. Positions are px from the top left of the
// grid's first card. Columns are equally wide, and a card sits at the top of its row (`items-start`).

export interface Point {
  x: number;
  y: number;
}

export interface Grid {
  columns: number;
  /** A column's width plus the gap beside it. */
  columnStep: number;
  rowGap: number;
}

/**
 * Where the moved card's top left lands at each place it can have. `lead` holds the heights of the cards before the
 * first pin, `others` those of the other pinned cards in order. Neither the moved card's own height nor the place it
 * has now matters, so a choice made from these cannot depend on itself.
 */
export function landings({ columns, columnStep, rowGap }: Grid, lead: number[], others: number[]): Point[] {
  const heights = [...lead, ...others];
  return Array.from({ length: others.length + 1 }, (_, place) => {
    const cell = lead.length + place;
    const row = Math.floor(cell / columns);
    let y = 0;
    for (let r = 0; r < row; r++) y += Math.max(...heights.slice(r * columns, (r + 1) * columns)) + rowGap;
    return { x: (cell % columns) * columnStep, y };
  });
}

/** The index of the landing closest to `at`; the lowest on a tie. */
export function nearest(places: Point[], at: Point): number {
  const distance = places.map((p) => Math.hypot(p.x - at.x, p.y - at.y));
  return distance.indexOf(Math.min(...distance));
}

const limit = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max);

/** `at`, held inside the landings' bounding box. */
export function within(places: Point[], at: Point): Point {
  const xs = places.map((p) => p.x);
  const ys = places.map((p) => p.y);
  return { x: limit(at.x, Math.min(...xs), Math.max(...xs)), y: limit(at.y, Math.min(...ys), Math.max(...ys)) };
}

const EDGE_ZONE = 64;
export const MAX_SCROLL_SPEED = 1; // px/ms

/** How fast the page scrolls with the pointer at `y` in a viewport `height` tall, in px/ms; negative is up. */
export function scrollSpeed(y: number, height: number): number {
  const zone = Math.min(EDGE_ZONE, height / 4);
  if (y < zone) return -MAX_SCROLL_SPEED * Math.min(1, (zone - y) / zone);
  if (y > height - zone) return MAX_SCROLL_SPEED * Math.min(1, (y - height + zone) / zone);
  return 0;
}

/** A vertical stretch of the viewport. */
export interface Span {
  top: number;
  bottom: number;
}

const SHOW_MARGIN = 8;

/**
 * How far the page still has to scroll, down or up, before the whole card shows with a little room beside it. For a card
 * taller than the viewport: until its top shows, and its grip with it.
 */
export function leftToShow(down: boolean, card: Span, grip: Span, height: number): number {
  const hidden = (s: Span) => (down ? s.bottom + SHOW_MARGIN - height : SHOW_MARGIN - s.top);
  // What may scroll before the card's top, or its grip, leaves the viewport on the other side.
  const room = down ? card.top - SHOW_MARGIN : height - grip.bottom - SHOW_MARGIN;
  return Math.max(Math.min(hidden(card), room), hidden(grip), 0);
}

/**
 * The place an arrow key takes the card to from place `at` of `count`, with `lead` cards before the first pin; `at`
 * when there is nowhere to go, null for any other key. Up and Down keep the column, or take the nearest place in a row
 * that has none in it.
 */
export function keyPlace(key: string, at: number, count: number, lead: number, columns: number): number | null {
  const last = count - 1;
  if (key === 'ArrowLeft') return Math.max(at - 1, 0);
  if (key === 'ArrowRight') return Math.min(at + 1, last);
  if (key !== 'ArrowUp' && key !== 'ArrowDown') return null;
  const row = (place: number) => Math.floor((lead + place) / columns);
  const to = limit(at + (key === 'ArrowUp' ? -columns : columns), 0, last);
  return row(to) === row(at) ? at : to;
}
