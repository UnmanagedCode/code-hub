// The DOM side of moving a pinned card by its grip, for the card grid: pointer, keyboard, floating and gliding.
// The hub holds the open move, and the grid renders the order it gives, so the browser's own layout makes the room.
import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { useHub } from '@/hub';
import { keyPlace, landings, nearest, scrollSpeed, within, type Point } from './pinGrid';

const GLIDE = 'pin-glide';
const GLIDE_MS = 150;
// The longest frame edge scrolling makes up for, so that a stalled page does not leap.
const MAX_FRAME_MS = 50;

interface Drag {
  id: string;
  pointerId: number;
  /** The pointer, in the viewport. */
  pointer: Point;
  /** The pointer's place within the card. */
  grab: Point;
  /** Holds the card at the pointer: a transform that is only ever replaced. */
  float: Animation;
  frame: number;
  lastFrame: number;
}

const holdAt = (float: Animation, transform: string) => (float.effect as KeyframeEffect).setKeyframes({ transform: [transform, transform] });
const translate = (x: number, y: number) => `translate(${x}px, ${y}px)`;

const cardsOf = (grid: HTMLElement) =>
  [...grid.children].filter((el): el is HTMLElement => el instanceof HTMLElement && el.dataset.card !== undefined);

/** The usable grip an event came from. */
const gripOf = (target: EventTarget) => {
  const grip = target instanceof Element ? target.closest<HTMLElement>('[data-pin-grip]') : null;
  return grip?.getAttribute('aria-disabled') === 'true' ? null : grip;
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
  const card = cards.find((c) => c.dataset.card === id)!;
  const isPin = (c: HTMLElement) => order.includes(c.dataset.card!);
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
  };
}

export function usePinDrag() {
  const hub = useHub();
  const latest = useRef(hub);
  latest.current = hub;
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  // Where every child of the grid was on screen, relative to the grid, just before a change made here.
  const before = useRef<Map<Element, Point> | null>(null);
  // The card to scroll to once the coming order is laid out.
  const [reveal, setReveal] = useState<string | null>(null);
  const phase = hub.pinMove?.phase;

  const positions = () => {
    const box = ref.current!.getBoundingClientRect();
    return new Map([...ref.current!.children].map((el) => {
      const r = el.getBoundingClientRect();
      return [el, { x: r.left - box.left, y: r.top - box.top }];
    }));
  };
  const remember = () => { before.current = positions(); };

  const wantedAt = (d: Drag, origin: Point) => ({ x: d.pointer.x - origin.x - d.grab.x, y: d.pointer.y - origin.y - d.grab.y });

  /** Puts the floating card at the pointer; returns the place it is nearest to. */
  const follow = (d: Drag) => {
    const { origin, places, slot } = measure(ref.current!, d.id, latest.current.pinOrder);
    const at = within(places, wantedAt(d, origin));
    holdAt(d.float, translate(at.x - slot.x, at.y - slot.y));
    return nearest(places, at);
  };

  const scrollAtEdge = (d: Drag, ms: number) => {
    const by = scrollSpeed(d.pointer.y, window.innerHeight) * ms;
    if (!by) return;
    const { origin, places } = measure(ref.current!, d.id, latest.current.pinOrder);
    // Only as far as the card still has to go: past the first and last place the page would scroll without end.
    const { y } = wantedAt(d, origin);
    const ys = places.map((p) => p.y);
    window.scrollBy(0, by < 0 ? Math.max(by, Math.min(0, Math.min(...ys) - y)) : Math.min(by, Math.max(0, Math.max(...ys) - y)));
  };

  const onFrame = (now: number) => {
    const d = drag.current;
    if (!d) return;
    scrollAtEdge(d, Math.min(Math.max(now - d.lastFrame, 0), MAX_FRAME_MS));
    d.lastFrame = now;
    const to = follow(d);
    if (to !== latest.current.pinOrder.indexOf(d.id)) {
      remember();
      latest.current.placePin(d.id, to, 'drag');
    }
    d.frame = requestAnimationFrame(onFrame);
  };

  const stop = () => {
    if (!drag.current) return;
    cancelAnimationFrame(drag.current.frame);
    drag.current.float.cancel();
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

  useEffect(() => stop, []);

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
      const card = cardsOf(grid).find((c) => c.dataset.card === reveal);
      // The card first, then its grip, for a card taller than the screen.
      card?.scrollIntoView({ block: 'nearest' });
      card?.querySelector('[data-pin-grip]')?.scrollIntoView({ block: 'nearest' });
      setReveal(null);
    }
    if (from && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      for (const [el, now] of positions()) {
        const was = from.get(el);
        const isHeld = held !== undefined && el instanceof HTMLElement && el.dataset.card === held;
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
      const id = gripOf(e.target)?.dataset.pinGrip;
      if (!id || !e.isPrimary || e.button !== 0 || hub.pinMove) return;
      const card = cardsOf(e.currentTarget).find((c) => c.dataset.card === id)!;
      const box = card.getBoundingClientRect();
      // On the grid, not the grip: a reorder can take the grip's card out of the DOM and back, which ends its capture.
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = {
        id,
        pointerId: e.pointerId,
        pointer: { x: e.clientX, y: e.clientY },
        grab: { x: e.clientX - box.left, y: e.clientY - box.top },
        float: card.animate({ transform: ['none', 'none'] }, { duration: 1, fill: 'both' }),
        frame: requestAnimationFrame(onFrame),
        lastFrame: performance.now(),
      };
      hub.placePin(id, hub.pinOrder.indexOf(id), 'drag');
    },
    onPointerMove: (e: PointerEvent) => {
      if (drag.current?.pointerId === e.pointerId) drag.current.pointer = { x: e.clientX, y: e.clientY };
    },
    onPointerUp: (e: PointerEvent) => {
      const d = drag.current;
      if (d?.pointerId !== e.pointerId) return;
      d.pointer = { x: e.clientX, y: e.clientY };
      drop(d.id, follow(d));
    },
    // Also after a pointercancel. A release has ended the drag by the time its capture goes.
    onLostPointerCapture: (e: PointerEvent) => {
      if (drag.current?.pointerId === e.pointerId) cancel();
    },
    // Enter and Space: a click by mouse or touch has a detail of 1 or more.
    onClick: (e: MouseEvent) => {
      const id = e.detail === 0 ? gripOf(e.target)?.dataset.pinGrip : undefined;
      if (!id) return;
      if (!hub.pinMove) hub.placePin(id, hub.pinOrder.indexOf(id), 'keys');
      else if (hub.pinMove.phase === 'keys') drop(id, hub.pinMove.to);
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
      const card = e.target.closest<HTMLElement>('[data-card]')!;
      if (card.contains(e.relatedTarget)) setReveal(card.dataset.card!);
    },
  };

  return { ref, handlers };
}
