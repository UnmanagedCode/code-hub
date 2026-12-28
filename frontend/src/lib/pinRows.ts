// The geometry of moving a pinned app among its rows, as pure functions. The rows are all as tall, `step`, and touch.
// Positions are px from the top of the first row.

const limit = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max);

/** `y`, held between the first place and the last of `count`. */
export const within = (y: number, step: number, count: number): number => limit(y, 0, (count - 1) * step);

/** The place nearest to a row at `y`; the upper one on a tie. */
export const nearest = (y: number, step: number, count: number): number => limit(Math.ceil(y / step - 0.5), 0, count - 1);

const EDGE_ZONE = 64;
export const MAX_SCROLL_SPEED = 1; // px/ms

/** How fast the page scrolls with the pointer at `y` in a viewport `height` tall, in px/ms; negative is up. */
export function scrollSpeed(y: number, height: number): number {
  const zone = Math.min(EDGE_ZONE, height / 4);
  if (y < zone) return -MAX_SCROLL_SPEED * Math.min(1, (zone - y) / zone);
  if (y > height - zone) return MAX_SCROLL_SPEED * Math.min(1, (y - height + zone) / zone);
  return 0;
}

const SHOW_MARGIN = 8;

/** How far the page still has to scroll, down or up, before a row at `top` shows whole with a little room beside it. */
export const leftToShow = (down: boolean, top: number, step: number, height: number): number =>
  Math.max(down ? top + step + SHOW_MARGIN - height : SHOW_MARGIN - top, 0);

/** The place an arrow key takes the row to from place `at` of `count`; `at` when there is nowhere to go, null for any other key. */
export function keyPlace(key: string, at: number, count: number): number | null {
  if (key === 'ArrowUp') return Math.max(at - 1, 0);
  if (key === 'ArrowDown') return Math.min(at + 1, count - 1);
  return null;
}
