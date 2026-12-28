// The DOM side of moving a pinned app by its grip, among their rows: pointer, keyboard, floating and gliding.
// The hub holds the open move, and Reorder renders the order it gives, so the browser's own layout makes the room.
import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type FocusEvent, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { useHub } from '@/hub';
import { hold, holding } from './heldStyle';
import { keyPlace, leftToShow, nearest, scrollSpeed, within } from './pinRows';

const GLIDE = 'pin-glide';
const GLIDE_MS = 150;
// The longest frame edge scrolling makes up for, so that a stalled page does not leap.
const MAX_FRAME_MS = 50;
// How far the pointer goes before a press is a drag, in px. A finger held still wanders a little.
const SLOP = 8;
// Between a row and the notices at the foot of the screen, in px.
const CLEAR = 8;

interface Point {
  x: number;
  y: number;
}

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
  /** How far down the row the pointer has it. */
  grab: number;
  /** Holds the row at the pointer: a transform that is only ever replaced. */
  float: Animation;
  frame: number;
  lastFrame: number;
}

const holdAt = (float: Animation, transform: string) => hold(float, { transform: [transform, transform] });
const translate = (y: number) => `translateY(${y}px)`;

const rowsOf = (list: HTMLElement) =>
  [...list.children].filter((el): el is HTMLElement => el instanceof HTMLElement && el.dataset.pin !== undefined);

/** The grip an event came from. */
const gripOf = (target: EventTarget) => (target instanceof Element ? target.closest<HTMLElement>('[data-pin-grip]') : null);

/** The app a grip can start a move of. An open move does not ask: its grip may go off while it runs. */
const startOf = (target: EventTarget) => {
  const grip = gripOf(target);
  return grip?.getAttribute('aria-disabled') === 'true' ? undefined : grip?.dataset.pinGrip;
};

/**
 * The rows as laid out now. Measured afresh each time, since a refresh or a resize can change them at any moment. The
 * offsets ignore transforms, so running glides do not disturb them.
 */
function measure(list: HTMLElement, id: string) {
  const rows = rowsOf(list);
  const [first] = rows;
  const row = rows.find((r) => r.dataset.pin === id)!;
  return {
    row,
    count: rows.length,
    step: first.offsetHeight,
    /** The first row's top in the viewport: what the places are relative to. */
    origin: list.getBoundingClientRect().top + first.offsetTop - list.offsetTop,
    /** Where the layout has the row. */
    slot: row.offsetTop - first.offsetTop,
  };
}

/** Scrolls to a row, as little as it takes to show it whole and clear of the notices at the foot of the screen. */
function show(row: HTMLElement) {
  row.scrollIntoView({ block: 'nearest' });
  const foot = document.querySelector('[data-foot]')?.getBoundingClientRect();
  const under = foot ? row.getBoundingClientRect().bottom + CLEAR - foot.top : 0;
  if (under > 0) window.scrollBy(0, under);
}

export function usePinDrag() {
  const hub = useHub();
  const latest = useRef(hub);
  latest.current = hub;
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  // Where every row was just before a change made here: `inView` as seen on screen, else within their box.
  const before = useRef<{ at: Map<Element, number>; inView: boolean } | null>(null);
  // The row to scroll to once the coming order is laid out.
  const [reveal, setReveal] = useState<string | null>(null);
  // The app whose drop the server refused, until the next drop.
  const [refused, setRefused] = useState<string | null>(null);
  const phase = hub.pinMove?.phase;

  const positions = (inView: boolean) => {
    const top = inView ? 0 : ref.current!.getBoundingClientRect().top;
    return new Map(rowsOf(ref.current!).map((el) => [el, el.getBoundingClientRect().top - top]));
  };
  // By pointer the page scrolls only when a drag ends near its end and it gets shorter, and the rows glide through that
  // too. By keyboard it scrolls to the row, at once.
  const remember = () => {
    const inView = drag.current !== null;
    before.current = { at: positions(inView), inView };
  };

  const track = (d: Drag, e: PointerEvent) => {
    d.pointer = { x: e.clientX, y: e.clientY };
    d.moved ||= Math.hypot(d.pointer.x - d.start.x, d.pointer.y - d.start.y) >= SLOP;
  };

  /** Puts the floating row at the pointer; returns the place it is nearest to. */
  const follow = (d: Drag) => {
    const { count, origin, slot, step } = measure(ref.current!, d.id);
    const at = within(d.pointer.y - origin - d.grab, step, count);
    holdAt(d.float, translate(at - slot));
    return nearest(at, step, count);
  };

  const scrollAtEdge = (d: Drag, ms: number) => {
    const speed = scrollSpeed(d.pointer.y, window.innerHeight);
    d.scrolls.up ||= speed >= 0 || d.pointer.y <= d.start.y - SLOP;
    d.scrolls.down ||= speed <= 0 || d.pointer.y >= d.start.y + SLOP;
    const down = speed > 0;
    if (!speed || !(down ? d.scrolls.down : d.scrolls.up)) return;
    const { count, origin, step } = measure(ref.current!, d.id);
    // Only as far as the row has to go to its first or last place, and to show whole there: without a limit the page
    // would scroll on past it.
    const end = down ? (count - 1) * step : 0;
    const y = d.pointer.y - origin - d.grab;
    const left = Math.max(down ? end - y : y - end, leftToShow(down, origin + end, step, window.innerHeight));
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
    drag.current = null;
  };

  const drop = (id: string, to: number) => {
    remember();
    setRefused(null);
    void latest.current.movePin(id, to).then((made) => {
      if (made) return;
      setRefused(id);
      setReveal(id);
    });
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

  // Runs on every render: a refresh too can move the slot of a floating row.
  useLayoutEffect(() => {
    const list = ref.current;
    const from = before.current;
    before.current = null;
    if (!list) return;
    const move = hub.pinMove;
    const held = drag.current?.id;
    if (drag.current && !(move?.phase === 'drag' && move.id === held)) stop();
    // Before anything reads the layout: with the transform for its old slot, the row in its new one can stick out of
    // the page, and a mobile browser zooms out to fit it.
    if (drag.current) holdAt(drag.current.float, 'none');
    if (from) {
      for (const el of list.children) for (const a of el.getAnimations()) if (a.id === GLIDE) a.cancel();
    }
    if (reveal !== null) {
      const row = rowsOf(list).find((r) => r.dataset.pin === reveal);
      if (row) show(row);
      setReveal(null);
    }
    if (from && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      for (const [el, now] of positions(from.inView)) {
        const was = from.at.get(el);
        const isHeld = held !== undefined && el.dataset.pin === held;
        if (was === undefined || was === now || (isHeld && drag.current)) continue;
        const transform = [translate(was - now), 'none'];
        // A row just let go stays above the ones it passes.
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
      const { row } = measure(e.currentTarget, id);
      const pointer = { x: e.clientX, y: e.clientY };
      // On the rows' box, not the grip: a reorder can take the grip's row out of the DOM and back, which ends its capture.
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = {
        id,
        pointerId: e.pointerId,
        pointer,
        start: pointer,
        moved: false,
        scrolls: { up: false, down: false },
        grab: e.clientY - row.getBoundingClientRect().top,
        float: holding(row, { transform: ['none', 'none'] }),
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
      // A held Enter clicks again and again, which would drop the row it has just picked up.
      if (e.key === 'Enter' && e.repeat) e.preventDefault();
      if (phase !== 'keys') return;
      const at = hub.pinOrder.indexOf(id);
      const to = keyPlace(e.key, at, hub.pinOrder.length);
      if (to === null) return;
      e.preventDefault();
      if (to === at) return;
      remember();
      hub.placePin(id, to, 'keys');
      setReveal(id);
    },
    // React holds blur events back while it reorders the rows and then restores the focus, so only the user gets here.
    onBlur: (e: FocusEvent) => { if (phase === 'keys' && gripOf(e.target)) cancel(); },
  };

  return { ref, handlers, refused };
}
