// The DOM side of moving a pinned app by its grip, in the grid of their rows: pointer, keyboard, floating and gliding.
// The hub holds the open move, and the grid renders the order it gives, so the browser's own layout makes the room.
import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type FocusEvent, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { useHub } from '@/hub';
import { keyPlace, landings, leftToShow, nearest, scrollSpeed, within, type Point } from './pinGrid';

const GLIDE = 'pin-glide';
const GLIDE_MS = 150;
// The longest frame edge scrolling makes up for, so that a stalled page does not leap.
const MAX_FRAME_MS = 50;
// How far the pointer goes before a press is a drag, in px. A finger held still wanders a little.
const SLOP = 8;

interface Drag {
  id: string;
  pointerId: number;
  /** The pointer, in the viewport: now, and at the press. */
  pointer: Point;
  start: Point;
  /** Whether the press has become a drag. Until then it changes no order and scrolls nothing. */
  moved: boolean;
  /** The edges that scroll the page: a press inside an edge zone is no wish to go there, until the pointer moves that way. */
  scrolls: { up: boolean; down: boolean };
  /** The pointer's place within the card. */
  grab: Point;
  /** Holds the card at the pointer: a transform that is only ever replaced. */
  float: Animation;
  /** Keeps the grid from getting shorter during the drag: `height` is its least height. */
  floor: Animation;
  height: number;
  frame: number;
  lastFrame: number;
}

// An animation that only holds a value, for what a stylesheet cannot know.
const holding = (el: HTMLElement, keyframes: PropertyIndexedKeyframes) => el.animate(keyframes, { duration: 1, fill: 'both' });
const hold = (animation: Animation, keyframes: PropertyIndexedKeyframes) => (animation.effect as KeyframeEffect).setKeyframes(keyframes);
const holdAt = (float: Animation, transform: string) => hold(float, { transform: [transform, transform] });
const heightOf = (px: number) => ({ minHeight: [`${px}px`, `${px}px`] });
const translate = (x: number, y: number) => `translate(${x}px, ${y}px)`;

const cardsOf = (grid: HTMLElement) =>
  [...grid.children].filter((el): el is HTMLElement => el instanceof HTMLElement && el.dataset.pin !== undefined);

/** The grip an event came from. */
const gripOf = (target: EventTarget) => (target instanceof Element ? target.closest<HTMLElement>('[data-pin-grip]') : null);

/** The card a grip can start a move of. An open move does not ask: its grip may go off while it runs. */
const startOf = (target: EventTarget) => {
  const grip = gripOf(target);
  return grip?.getAttribute('aria-disabled') === 'true' ? undefined : grip?.dataset.pinGrip;
};

/**
 * The grid as laid out now. Measured afresh each time, since a refresh, a resize or a card opening can change it at any
 * moment. The offsets ignore transforms, so running glides do not disturb them.
 */
function measure(grid: HTMLElement, id: string, order: string[]) {
  const css = getComputedStyle(grid);
  const columns = css.gridTemplateColumns.split(' ').map(parseFloat);
  const cards = cardsOf(grid);
  const [first] = cards;
  const card = cards.find((c) => c.dataset.pin === id)!;
  const isPin = (c: HTMLElement) => order.includes(c.dataset.pin!);
  const lead = cards.slice(0, cards.findIndex(isPin));
  const box = grid.getBoundingClientRect();
  return {
    card,
    lead: lead.length,
    columns: columns.length,
    places: landings(
      { columns: columns.length, columnStep: columns[0] + parseFloat(css.columnGap), rowGap: parseFloat(css.rowGap) },
      lead.map((c) => c.offsetHeight),
      cards.filter((c) => c !== card && isPin(c)).map((c) => c.offsetHeight),
    ),
    /** The first card's top left in the viewport: what the places are relative to. */
    origin: { x: box.left + first.offsetLeft - grid.offsetLeft, y: box.top + first.offsetTop - grid.offsetTop },
    /** Where the layout has the card. */
    slot: { x: card.offsetLeft - first.offsetLeft, y: card.offsetTop - first.offsetTop },
    /** The grid's height, and the first card's top within it. */
    height: box.height,
    top: first.offsetTop - grid.offsetTop,
  };
}

export function usePinDrag() {
  const hub = useHub();
  const latest = useRef(hub);
  latest.current = hub;
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  // Where every child of the grid was just before a change made here: `inView` as seen on screen, else within the grid.
  const before = useRef<{ at: Map<Element, Point>; inView: boolean } | null>(null);
  // The card to scroll to once the coming order is laid out.
  const [reveal, setReveal] = useState<string | null>(null);
  const phase = hub.pinMove?.phase;

  const positions = (inView: boolean) => {
    const box = inView ? { left: 0, top: 0 } : ref.current!.getBoundingClientRect();
    return new Map([...ref.current!.children].map((el) => {
      const r = el.getBoundingClientRect();
      return [el, { x: r.left - box.left, y: r.top - box.top }];
    }));
  };
  // By pointer the page scrolls only when a drag ends near its end and it gets shorter, and the cards glide through that
  // too. By keyboard it scrolls to the card, at once.
  const remember = () => {
    const inView = drag.current !== null;
    before.current = { at: positions(inView), inView };
  };

  const track = (d: Drag, e: PointerEvent) => {
    d.pointer = { x: e.clientX, y: e.clientY };
    d.moved ||= Math.hypot(d.pointer.x - d.start.x, d.pointer.y - d.start.y) >= SLOP;
  };

  const wantedAt = (d: Drag, origin: Point) => ({ x: d.pointer.x - origin.x - d.grab.x, y: d.pointer.y - origin.y - d.grab.y });

  /** Puts the floating card at the pointer; returns the place it is nearest to. */
  const follow = (d: Drag) => {
    const { card, height, origin, places, slot, top } = measure(ref.current!, d.id, latest.current.pinOrder);
    const at = within(places, wantedAt(d, origin));
    // The place comes from where the grid is on screen, so the page must not move because the place changed. A page that
    // got shorter would, near its end; so the grid keeps the tallest height it has had, the floating card included.
    const least = Math.max(height, top + at.y + card.offsetHeight);
    if (least > d.height) {
      d.height = least;
      hold(d.floor, heightOf(least));
    }
    holdAt(d.float, translate(at.x - slot.x, at.y - slot.y));
    return nearest(places, at);
  };

  const scrollAtEdge = (d: Drag, ms: number) => {
    const speed = scrollSpeed(d.pointer.y, window.innerHeight);
    d.scrolls.up ||= speed >= 0 || d.pointer.y <= d.start.y - SLOP;
    d.scrolls.down ||= speed <= 0 || d.pointer.y >= d.start.y + SLOP;
    const down = speed > 0;
    if (!speed || !(down ? d.scrolls.down : d.scrolls.up)) return;
    const { card, origin, places } = measure(ref.current!, d.id, latest.current.pinOrder);
    // Only as far as the card has to go to its first or last place, and to show whole there: without a limit the page
    // would scroll on past it.
    const ys = places.map((p) => p.y);
    const end = down ? Math.max(...ys) : Math.min(...ys);
    const { y } = wantedAt(d, origin);
    const box = card.getBoundingClientRect();
    const gripBox = card.querySelector('[data-pin-grip]')!.getBoundingClientRect();
    const atEnd = (r: DOMRect) => ({ top: r.top - box.top + origin.y + end, bottom: r.bottom - box.top + origin.y + end });
    const left = Math.max(down ? end - y : y - end, leftToShow(down, atEnd(box), atEnd(gripBox), window.innerHeight));
    window.scrollBy(0, Math.sign(speed) * Math.min(Math.abs(speed) * ms, left));
  };

  const onFrame = (now: number) => {
    const d = drag.current;
    if (!d) return;
    if (d.moved) scrollAtEdge(d, Math.min(Math.max(now - d.lastFrame, 0), MAX_FRAME_MS));
    d.lastFrame = now;
    const to = follow(d);
    if (d.moved && to !== latest.current.pinOrder.indexOf(d.id)) {
      remember();
      latest.current.placePin(d.id, to, 'drag');
    }
    d.frame = requestAnimationFrame(onFrame);
  };

  const stop = () => {
    if (!drag.current) return;
    cancelAnimationFrame(drag.current.frame);
    drag.current.float.cancel();
    drag.current.floor.cancel();
    drag.current = null;
  };

  const drop = (id: string, to: number) => {
    remember();
    void latest.current.movePin(id, to).then((made) => { if (!made) setReveal(id); });
  };
  const cancel = () => {
    remember();
    latest.current.cancelPin();
  };

  // Leaving Reorder in the middle of a move, as the browser's Back can, ends it.
  useEffect(() => () => {
    stop();
    const move = latest.current.pinMove;
    if (move && move.phase !== 'saving') latest.current.cancelPin();
  }, []);

  // Runs on every render: a refresh too can move the slot of a floating card.
  useLayoutEffect(() => {
    const grid = ref.current;
    const from = before.current;
    before.current = null;
    if (!grid) return;
    const move = hub.pinMove;
    const held = drag.current?.id;
    if (drag.current && !(move?.phase === 'drag' && move.id === held)) stop();
    // Before anything reads the layout: with the transform for its old slot, the card in its new one can stick out of
    // the page, and a mobile browser zooms out to fit it.
    if (drag.current) holdAt(drag.current.float, 'none');
    if (from) {
      for (const el of grid.children) for (const a of el.getAnimations()) if (a.id === GLIDE) a.cancel();
    }
    if (reveal !== null) {
      const card = cardsOf(grid).find((c) => c.dataset.pin === reveal);
      // The card first, then its grip, for a card taller than the screen.
      card?.scrollIntoView({ block: 'nearest' });
      card?.querySelector('[data-pin-grip]')?.scrollIntoView({ block: 'nearest' });
      setReveal(null);
    }
    if (from && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      for (const [el, now] of positions(from.inView)) {
        const was = from.at.get(el);
        const isHeld = held !== undefined && el instanceof HTMLElement && el.dataset.pin === held;
        if (!was || (isHeld && drag.current) || (was.x === now.x && was.y === now.y)) continue;
        const transform = [translate(was.x - now.x, was.y - now.y), 'none'];
        // A card just let go stays above the ones it passes.
        el.animate(isHeld ? { transform, zIndex: [10, 10] } : { transform }, { id: GLIDE, duration: GLIDE_MS, easing: 'ease-out' });
      }
    }
    if (drag.current) follow(drag.current);
  });

  useEffect(() => {
    if (phase !== 'drag' && phase !== 'keys') return;
    const onEscape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const move = latest.current.pinMove;
      cancel();
      if (move?.phase === 'keys') setReveal(move.id);
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, [phase]);

  const handlers = {
    onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
      const id = startOf(e.target);
      if (!id || !e.isPrimary || e.button !== 0 || hub.pinMove) return;
      const card = cardsOf(e.currentTarget).find((c) => c.dataset.pin === id)!;
      const box = card.getBoundingClientRect();
      const { height } = e.currentTarget.getBoundingClientRect();
      const pointer = { x: e.clientX, y: e.clientY };
      // On the grid, not the grip: a reorder can take the grip's card out of the DOM and back, which ends its capture.
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = {
        id,
        pointerId: e.pointerId,
        pointer,
        start: pointer,
        moved: false,
        scrolls: { up: false, down: false },
        grab: { x: e.clientX - box.left, y: e.clientY - box.top },
        float: holding(card, { transform: ['none', 'none'] }),
        floor: holding(e.currentTarget, heightOf(height)),
        height,
        frame: requestAnimationFrame(onFrame),
        lastFrame: performance.now(),
      };
      hub.placePin(id, hub.pinOrder.indexOf(id), 'drag');
    },
    onPointerMove: (e: PointerEvent) => {
      if (drag.current?.pointerId === e.pointerId) track(drag.current, e);
    },
    onPointerUp: (e: PointerEvent) => {
      const d = drag.current;
      if (d?.pointerId !== e.pointerId) return;
      track(d, e);
      if (d.moved) drop(d.id, follow(d));
      else cancel();
    },
    // Also after a pointercancel. A release has ended the drag by the time its capture goes.
    onLostPointerCapture: (e: PointerEvent) => {
      if (drag.current?.pointerId === e.pointerId) cancel();
    },
    // Selected text under the grip would start the browser's own drag, which takes the pointer away.
    onDragStart: (e: DragEvent) => { if (drag.current) e.preventDefault(); },
    // Enter and Space: a click by mouse or touch has a detail of 1 or more.
    onClick: (e: MouseEvent) => {
      if (e.detail !== 0) return;
      const move = hub.pinMove;
      if (move) {
        if (move.phase === 'keys' && gripOf(e.target)?.dataset.pinGrip === move.id) drop(move.id, move.to);
        return;
      }
      const id = startOf(e.target);
      if (id) hub.placePin(id, hub.pinOrder.indexOf(id), 'keys');
    },
    onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
      const id = gripOf(e.target)?.dataset.pinGrip;
      if (!id) return;
      // A held Enter clicks again and again, which would drop the card it has just picked up.
      if (e.key === 'Enter' && e.repeat) e.preventDefault();
      if (phase !== 'keys') return;
      const { lead, columns } = measure(e.currentTarget, id, hub.pinOrder);
      const at = hub.pinOrder.indexOf(id);
      const to = keyPlace(e.key, at, hub.pinOrder.length, lead, columns);
      if (to === null) return;
      e.preventDefault();
      if (to === at) return;
      remember();
      hub.placePin(id, to, 'keys');
      setReveal(id);
    },
    // React holds blur events back while it reorders the cards and then restores the focus, so only the user gets here.
    onBlur: (e: FocusEvent) => {
      if (phase !== 'keys' || !gripOf(e.target)) return;
      cancel();
      // Focus that stays in the card goes back with it; anywhere else, the page stays where the user went.
      const card = e.target.closest<HTMLElement>('[data-pin]')!;
      if (card.contains(e.relatedTarget)) setReveal(card.dataset.pin!);
    },
  };

  return { ref, handlers };
}
