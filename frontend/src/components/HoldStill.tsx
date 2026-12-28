import { Component, createRef, type MouseEvent, type ReactNode } from 'react';
import { hold, holding } from '@/lib/heldStyle';
import { HOLD_MS } from '@/lib/hold';
import { scrollerOf } from '@/lib/scroller';
import { DIALOG } from '@/lib/useDialogHold';

type Boxes = Map<Element, DOMRect>;
/** Where something was: an element of the page, and its top on screen. */
interface Spot { el: Element; top: number }
interface Before {
  scroll: number;
  /** On an app's page: the part in use, with the control last used in it and its heading. */
  part: { name: string; used: Spot; heading: Spot } | null;
  /** The row or heading that is to keep its place on screen, and its top; null when the page's scroll position is to stay. `inUse`: not merely the first on screen. */
  anchor: { key: string; top: number; inUse: boolean } | null;
  controls: Boxes;
  /** The focused element, and the app it belongs to. */
  focused: Element | null;
  app: string | undefined;
  /** Whether it was in a notice at the foot of the screen. */
  foot: boolean;
}

const CONTROL = 'a, button, input, select, label';
const STILL = '[data-still]';
const BAR = '[data-bar]';
const PART = 'section[data-part]';
const FOOT = '[data-foot]';
const STRIP = '[data-strip]';
const topOf = (el: Element) => el.getBoundingClientRect().top;
const keyOf = (el: Element | null | undefined) => el?.closest<HTMLElement>(STILL)?.dataset.still;
const contains = (b: DOMRect, x: number, y: number) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom;
const same = (a: Boxes, b: Boxes) => a.size === b.size && [...a].every(([el, was]) => {
  const now = b.get(el);
  return now && (['left', 'top', 'width', 'height'] as const).every((k) => Math.abs(was[k] - now[k]) < 1);
});
const height = (px: number) => ({ height: [`${px}px`, `${px}px`] });
const inList = (place: string) => place === 'list' || place === 'reorder';

/**
 * Keeps a tap from landing on something that has just moved under it. Whatever its content changes to, the row in use
 * keeps its place on screen (with none in use, the search and Refresh do, or once these are scrolled away the first row in
 * view; on an app's page, the part in use), a control that is new to its spot takes no tap for a moment, and a focus whose control went
 * away is handed on. `place` names what shows, `asked` the app that a dialog is about: its row is the one in use until the
 * page itself is pressed again. So is a row that the page couldn't scroll far enough for, as its place then has another
 * one. Its parent must hold all the state that can change the layout.
 */
// A class, since only `getSnapshotBeforeUpdate` sees the layout as it is right before a commit changes it.
export class HoldStill extends Component<{ place: string; asked?: string; children: ReactNode }> {
  private root = createRef<HTMLDivElement>();
  private end = createRef<HTMLDivElement>();
  private room: Animation | null = null;
  /** Where the pointer was last; null once a key was pressed or a touch became a scroll. */
  private pointer: { x: number; y: number } | null = null;
  /** The `data-still` of what stays in use wherever the pointer is: the app the last dialog was about, or what couldn't keep its place. */
  private staying: string | undefined;
  /** The control last pressed or focused. */
  private used: Element | null = null;
  /** What a click is being handled for. */
  private clicked: string | undefined;
  /** A label's click is on its way to the label's own control. */
  private byLabel = false;
  /** The controls as they were before each recent change. */
  private kept: { at: number; controls: Boxes }[] = [];

  private onPointer = (e: PointerEvent) => {
    if (document.querySelector(DIALOG)) return; // it is the dialog's
    if (e.type === 'pointerdown') this.staying = undefined;
    this.pointer = { x: e.clientX, y: e.clientY };
  };
  private forgetPointer = () => {
    this.pointer = null;
    if (!document.querySelector(DIALOG)) this.staying = undefined;
  };

  private onFocus = (e: FocusEvent) => {
    if (e.target instanceof Element && this.root.current!.contains(e.target)) this.used = e.target;
  };

  componentDidMount() {
    window.addEventListener('focusin', this.onFocus);
    window.addEventListener('pointerdown', this.onPointer, true);
    window.addEventListener('pointermove', this.onPointer, true);
    window.addEventListener('pointercancel', this.forgetPointer, true);
    window.addEventListener('keydown', this.forgetPointer, true);
    this.room = holding(this.end.current!, height(0));
  }

  componentWillUnmount() {
    window.removeEventListener('focusin', this.onFocus);
    window.removeEventListener('pointerdown', this.onPointer, true);
    window.removeEventListener('pointermove', this.onPointer, true);
    window.removeEventListener('pointercancel', this.forgetPointer, true);
    window.removeEventListener('keydown', this.forgetPointer, true);
  }

  getSnapshotBeforeUpdate(): Before {
    const focused = this.root.current!.contains(document.activeElement) ? document.activeElement : null;
    return { scroll: this.scroller().scrollTop, part: this.part(), anchor: this.anchor(focused), controls: this.controls(), focused, app: keyOf(focused), foot: !!focused?.closest(FOOT) };
  }

  componentDidUpdate({ place: was }: { place: string }, _: unknown, before: Before) {
    const { place, asked } = this.props;
    if (asked) this.staying = `app:${asked}`;
    // Within Reorder its own drag code scrolls.
    if (was !== place && !(inList(was) && inList(place))) hold(this.room!, height(0));
    else if (inList(place) && !(was === 'reorder' && place === 'reorder')) this.keepPlace(before);
    const lost = was === place && before.focused && !before.focused.isConnected && document.activeElement === document.body;
    if (lost) this.handOn(before);
    if (was === place && !inList(place)) {
      this.keepPart(before);
      // Whoever uses a keyboard is to see where the focus went.
      if (lost && !this.pointer) document.activeElement!.scrollIntoView({ block: 'nearest' });
    }
    const now = performance.now();
    this.kept = this.kept.filter((k) => now - k.at < HOLD_MS);
    if (!same(before.controls, this.controls())) this.kept.push({ at: now, controls: before.controls });
  }

  private scroller() {
    return scrollerOf(this.root.current!);
  }

  private still(key: string | undefined) {
    return key === undefined ? null : this.root.current!.querySelector(`[data-still="${CSS.escape(key)}"]`);
  }

  private anchor(focused: Element | null): Before['anchor'] {
    const root = this.root.current!;
    const top = (el: Element) => el.getBoundingClientRect().top;
    const under = this.pointer && document.elementFromPoint(this.pointer.x, this.pointer.y);
    const inView = (el: Element | null) => (el && top(el) >= 0 && top(el) < window.innerHeight ? el : null);
    const inUse = this.still(this.clicked)
      ?? inView(this.still(this.staying))
      ?? (under && root.contains(under) ? under.closest(STILL) : null)
      ?? inView(this.still(keyOf(focused)));
    const bar = root.querySelector(BAR);
    if (!inUse && bar && bar.getBoundingClientRect().bottom > 0) return null;
    const el = inUse ?? [...root.querySelectorAll(STILL)].find((e) => top(e) >= 0);
    return el ? { key: keyOf(el)!, top: top(el), inUse: !!inUse } : null;
  }

  private controls(): Boxes {
    return new Map([...this.root.current!.querySelectorAll(CONTROL)]
      .map((el) => [el, el.getBoundingClientRect()] as const)
      .filter(([, b]) => b.width > 0 && b.bottom > 0 && b.top < window.innerHeight));
  }

  /** Scrolls the anchor back to where it was, with room under the content when the page has become too short for that. */
  private keepPlace({ anchor, scroll }: Before) {
    this.scrollTo(() => {
      const el = this.still(anchor?.key);
      return el ? topOf(el) + this.scroller().scrollTop - anchor!.top : scroll;
    });
    const el = anchor?.inUse && this.still(anchor.key);
    if (el && Math.abs(topOf(el) - anchor.top) >= 1) this.staying = anchor.key;
  }

  /** The part of an app's page that is in use, if any of it is on screen. */
  private part(): Before['part'] {
    const part = this.used?.isConnected ? this.used.closest<HTMLElement>(PART) : null;
    const heading = part?.querySelector('h2');
    const box = part?.getBoundingClientRect();
    if (!heading || !box || box.bottom <= 0 || box.top >= window.innerHeight) return null;
    return { name: part!.dataset.part!, used: { el: this.used!, top: topOf(this.used!) }, heading: { el: heading, top: topOf(heading) } };
  }

  private partOf(was: Before['part']) {
    return was && this.root.current!.querySelector<HTMLElement>(`[data-part="${CSS.escape(was.name)}"]`);
  }

  /**
   * Keeps the control in use, else the heading of its part, where it was on screen. When the control has gone and the part no
   * longer reaches to its place, or its heading has the focus instead, the part shows from its start.
   */
  private keepPart({ part: was, scroll, focused }: Before) {
    const section = this.partOf(was);
    const heading = section?.querySelector('h2');
    const inView = (top: number) => top >= 0 && top < window.innerHeight;
    const focus = document.activeElement;
    const moved = !!section && focus !== focused && section.contains(focus) && !focus!.matches('[data-main]');
    this.scrollTo(() => {
      const from = this.scroller().scrollTop;
      // As in the list: with the page's start on screen it stays, so that a notice there is not scrolled away.
      const start = this.root.current!.querySelector('h1');
      if (!heading || (start && topOf(start) + from - scroll >= 0)) return scroll;
      if (was!.used.el.isConnected && inView(was!.used.top)) return topOf(was!.used.el) + from - was!.used.top;
      if (inView(was!.heading.top)) return topOf(heading) + from - was!.heading.top;
      const gone = !was!.used.el.isConnected && !was!.used.el.matches('[data-main]');
      const reaches = section!.getBoundingClientRect().bottom + from - scroll > was!.used.top;
      if (!gone || (moved && focus !== heading && reaches)) return scroll;
      return topOf(heading) + from - (parseFloat(getComputedStyle(heading).scrollMarginTop) || 0);
    });
    if (section && !was!.used.el.isConnected) this.used = moved ? focus : heading!;
    if (moved) focus!.scrollIntoView({ block: 'nearest' });
  }

  /** Scrolls to where `target` says, with room under the content when the page has become too short for that. */
  private scrollTo(where: () => number) {
    const plenty = 2 * window.innerHeight;
    hold(this.room!, height(plenty));
    const target = Math.max(0, where());
    const scroller = this.scroller();
    const spare = scroller.scrollHeight - window.innerHeight - target;
    if (Math.abs(target - scroller.scrollTop) >= 1) scroller.scrollTop = target;
    hold(this.room!, height(target > 0 ? Math.max(0, Math.ceil(plenty - spare)) : 0));
  }

  /**
   * The focus stays near where it was: the strip that a notice at the foot was in, the part of an app's page, the app. That
   * strip is no control: the notice goes by itself, while Enter may be pressed again, and what is above it can be any app's.
   */
  private handOn({ app, part, foot }: Before) {
    const root = this.root.current!;
    const own = this.still(app);
    const near = this.partOf(part);
    const to = (foot ? root.querySelector<HTMLElement>(STRIP) : null) ?? near?.querySelector<HTMLElement>('[data-main]') ?? near?.querySelector('h2') ?? own?.querySelector<HTMLElement>('[data-main]') ?? own?.querySelector<HTMLElement>('[data-row]')
      ?? root.querySelector<HTMLElement>('h1');
    to?.focus({ preventScroll: true });
  }

  /** The control of its own that a mouse event is for. */
  private controlOf(e: MouseEvent) {
    const target = e.target instanceof Element && this.root.current!.contains(e.target) ? e.target : null;
    return target?.closest(CONTROL) ?? null;
  }

  /** Whether a control has only just come to where the pointer is. */
  private justCame(control: Element, e: MouseEvent) {
    // A keyboard's click has no place, and `useHold` looks after it. Nor has one on a control without a box.
    if (e.detail === 0 || control.getBoundingClientRect().width === 0) return false;
    return this.kept.filter((k) => e.nativeEvent.timeStamp - k.at < HOLD_MS).some(({ controls }) => {
      const box = controls.get(control);
      return !box || !contains(box, e.clientX, e.clientY);
    });
  }

  private onMouseDown = (e: MouseEvent) => {
    const control = this.controlOf(e);
    // Its default is to move the focus, which on a phone can bring up the keyboard.
    if (control && this.justCame(control, e)) e.preventDefault();
  };

  private onClick = (e: MouseEvent) => {
    const control = this.controlOf(e);
    // A click that a label hands on has the label's place, and the label has been judged by then.
    if (!control || this.byLabel) return;
    if (this.justCame(control, e)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    this.clicked = keyOf(control);
    this.used = control;
    this.byLabel = control instanceof HTMLLabelElement;
    setTimeout(() => {
      this.clicked = undefined;
      this.byLabel = false;
    });
  };

  render() {
    return (
      <div ref={this.root} onMouseDownCapture={this.onMouseDown} onClickCapture={this.onClick}>
        {this.props.children}
        <div ref={this.end} aria-hidden />
      </div>
    );
  }
}
