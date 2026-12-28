import { Component, createRef, type MouseEvent, type ReactNode } from 'react';
import { hold, holding } from '@/lib/heldStyle';
import { HOLD_MS } from '@/lib/hold';
import { DIALOG } from '@/lib/useDialogHold';

type Boxes = Map<Element, DOMRect>;
interface Before {
  scroll: number;
  /** The row or heading that is to keep its place on screen, and its top; null when the page's scroll position is to stay. */
  anchor: { key: string; top: number } | null;
  controls: Boxes;
  /** The focused element, and the app it belongs to. */
  focused: Element | null;
  app: string | undefined;
}

const CONTROL = 'a, button, input, select, label';
const STILL = '[data-still]';
const BAR = '[data-bar]';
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
 * view), a control that is new to its spot takes no tap for a moment, and a focus whose control went
 * away is handed on. `place` names what shows, `asked` the app that a dialog is about: its row is the one in use until the
 * page itself is pressed again. Its parent must hold all the state that can change the layout.
 */
// A class, since only `getSnapshotBeforeUpdate` sees the layout as it is right before a commit changes it.
export class HoldStill extends Component<{ place: string; asked?: string; children: ReactNode }> {
  private root = createRef<HTMLDivElement>();
  private end = createRef<HTMLDivElement>();
  private room: Animation | null = null;
  /** Where the pointer was last; null once a key was pressed or a touch became a scroll. */
  private pointer: { x: number; y: number } | null = null;
  /** The app the last dialog was about. */
  private asked: string | undefined;
  /** What a click is being handled for. */
  private clicked: string | undefined;
  /** A label's click is on its way to the label's own control. */
  private byLabel = false;
  /** The controls as they were before each recent change. */
  private kept: { at: number; controls: Boxes }[] = [];

  private onPointer = (e: PointerEvent) => {
    if (document.querySelector(DIALOG)) return; // it is the dialog's
    if (e.type === 'pointerdown') this.asked = undefined;
    this.pointer = { x: e.clientX, y: e.clientY };
  };
  private forgetPointer = () => {
    this.pointer = null;
    if (!document.querySelector(DIALOG)) this.asked = undefined;
  };

  componentDidMount() {
    window.addEventListener('pointerdown', this.onPointer, true);
    window.addEventListener('pointermove', this.onPointer, true);
    window.addEventListener('pointercancel', this.forgetPointer, true);
    window.addEventListener('keydown', this.forgetPointer, true);
    this.room = holding(this.end.current!, height(0));
  }

  componentWillUnmount() {
    window.removeEventListener('pointerdown', this.onPointer, true);
    window.removeEventListener('pointermove', this.onPointer, true);
    window.removeEventListener('pointercancel', this.forgetPointer, true);
    window.removeEventListener('keydown', this.forgetPointer, true);
  }

  getSnapshotBeforeUpdate(): Before {
    const focused = this.root.current!.contains(document.activeElement) ? document.activeElement : null;
    return { scroll: window.scrollY, anchor: this.anchor(focused), controls: this.controls(), focused, app: keyOf(focused) };
  }

  componentDidUpdate({ place: was }: { place: string }, _: unknown, before: Before) {
    const { place, asked } = this.props;
    if (asked) this.asked = asked;
    // Within Reorder its own drag code scrolls.
    if (!inList(was) || !inList(place)) hold(this.room!, height(0));
    else if (!(was === 'reorder' && place === 'reorder')) this.keepPlace(before);
    if (was === place && before.focused && !before.focused.isConnected && document.activeElement === document.body) this.handOn(before.app);
    const now = performance.now();
    this.kept = this.kept.filter((k) => now - k.at < HOLD_MS);
    if (!same(before.controls, this.controls())) this.kept.push({ at: now, controls: before.controls });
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
      ?? inView(this.still(this.asked && `app:${this.asked}`))
      ?? (under && root.contains(under) ? under.closest(STILL) : null)
      ?? inView(this.still(keyOf(focused)));
    const bar = root.querySelector(BAR);
    if (!inUse && bar && bar.getBoundingClientRect().bottom > 0) return null;
    const el = inUse ?? [...root.querySelectorAll(STILL)].find((e) => top(e) >= 0);
    return el ? { key: keyOf(el)!, top: top(el) } : null;
  }

  private controls(): Boxes {
    return new Map([...this.root.current!.querySelectorAll(CONTROL)]
      .map((el) => [el, el.getBoundingClientRect()] as const)
      .filter(([, b]) => b.width > 0 && b.bottom > 0 && b.top < window.innerHeight));
  }

  /** Scrolls the anchor back to where it was, with room under the content when the page has become too short for that. */
  private keepPlace({ anchor, scroll }: Before) {
    const plenty = 2 * window.innerHeight;
    hold(this.room!, height(plenty));
    const el = this.still(anchor?.key);
    const target = Math.max(0, el ? el.getBoundingClientRect().top + window.scrollY - anchor!.top : scroll);
    const spare = document.documentElement.scrollHeight - window.innerHeight - target;
    if (Math.abs(target - window.scrollY) >= 1) window.scrollTo(0, target);
    hold(this.room!, height(target > 0 ? Math.max(0, Math.ceil(plenty - spare)) : 0));
  }

  private handOn(app: string | undefined) {
    const own = this.still(app);
    const to = own?.querySelector<HTMLElement>('[data-main]') ?? own?.querySelector<HTMLElement>('[data-row]')
      ?? this.root.current!.querySelector<HTMLElement>('h1');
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
