import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { liesOverList, OVER_LIST, placeUrl, readPlace, REORDER, type Place } from './place';
import { paneSelector, type PaneName } from './pane';
import { scrollerOf } from './scroller';
import { isTextEntry } from './textEntry';
import { useWide } from './useWide';

export interface Places {
  place: Place;
  /** Whether an app's page shows beside the list, not in its place. */
  wide: boolean;
  openApp: (id: string) => void;
  openReorder: () => void;
  /** Back to the list, from anywhere. */
  toList: () => void;
}

const framed = () => window.self !== window.top;
const find = (selector: string) => document.querySelector<HTMLElement>(selector);
const paneOf = (name: PaneName) => find(paneSelector(name));
/** Scrolls what the pane scrolls: itself, or the window. */
const scrollPane = (name: PaneName, to: number) => { const pane = paneOf(name); if (pane) scrollerOf(pane).scrollTop = to; };
const rowOf = (id: string) => find(`[data-row="${CSS.escape(id)}"]`);

/**
 * Which page shows, and the way between them. In a tab of its own an app's page and Reorder are one history entry over
 * the list's, so the browser's Back returns to the list too. In a frame the entries are the host's, which allows a
 * plugin only one: there every move replaces it, and going back in history would leave code-hub. On a wide screen an app's
 * page stands beside the list, and all of this holds as well.
 */
export function usePlace(): Places {
  const [place, setPlace] = useState(() => readPlace(location.search, history.state));
  const current = useRef(place);
  /** The place just left, until the new one is on screen. */
  const left = useRef<Place | null>(null);
  const listScroll = useRef(0);
  const keepListScroll = useCallback(() => {
    const list = paneOf('list');
    if (list) listScroll.current = scrollerOf(list).scrollTop;
  }, []);
  const wide = useWide(keepListScroll);
  const wideNow = useRef(wide);
  wideNow.current = wide;
  /** The app whose row led away from the list. */
  const ledBy = useRef<string | null>(null);
  /** A `history.back()` is on its way: another one would go past the list. */
  const goingBack = useRef(false);

  /** Shows what the address and the history entry say. */
  const show = useCallback(() => {
    const next = readPlace(location.search, history.state);
    const from = current.current;
    if (JSON.stringify(next) === JSON.stringify(from)) return;
    if (from.kind === 'list') {
      keepListScroll();
      ledBy.current = next.kind === 'app' ? next.id : null;
    }
    left.current = from;
    current.current = next;
    setPlace(next);
  }, [keepListScroll]);

  useEffect(() => {
    history.scrollRestoration = 'manual';
    // The browser's Back and Forward, and code-conductor taking an open frame to another address.
    const onPop = () => {
      goingBack.current = false;
      show();
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [show]);

  const open = useCallback((next: Extract<Place, { kind: 'app' | 'reorder' }>) => {
    if (goingBack.current) return;
    const url = placeUrl(location.pathname, next);
    const mark = next.kind === 'reorder' ? REORDER : {};
    if (framed()) history.replaceState(mark, '', url);
    else if (current.current.kind === 'list') history.pushState({ ...OVER_LIST, ...mark }, '', url);
    else history.replaceState({ ...(liesOverList(history.state) ? OVER_LIST : {}), ...mark }, '', url);
    show();
  }, [show]);
  const openApp = useCallback((id: string) => open({ kind: 'app', id }), [open]);
  const openReorder = useCallback(() => open({ kind: 'reorder' }), [open]);

  const toList = useCallback(() => {
    if (goingBack.current) return;
    if (!framed() && liesOverList(history.state)) {
      goingBack.current = true;
      history.back();
      return;
    }
    // A direct link's page stays in a tab's history, as one more place to go back to.
    const move = !framed() && current.current.kind === 'link' ? 'pushState' : 'replaceState';
    history[move](null, '', placeUrl(location.pathname, { kind: 'list' }));
    show();
  }, [show]);

  useEffect(() => {
    if (place.kind !== 'app') return;
    const onEscape = (e: KeyboardEvent) => {
      // A dialog that closes on it has prevented its default.
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (!isTextEntry(e.target instanceof Element ? e.target : null)) toList();
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, [place, toList]);

  // Scroll and focus, once the new place is on screen.
  useLayoutEffect(() => {
    const from = left.current;
    left.current = null;
    if (!from || place.kind === 'link') return;
    const focus = (el: HTMLElement | null, pane: PaneName = 'list') => (el ?? find(`${paneSelector(pane)} h1`))?.focus({ preventScroll: true });
    if (place.kind === 'reorder') focus(find('[data-pin-grip]'));
    else if (place.kind === 'app') {
      scrollPane('page', 0);
      focus(null, 'page');
    } else if (from.kind === 'reorder') focus(find('[data-reorder]'));
    else if (from.kind === 'link') focus(null);
    else if (wideNow.current) {
      // The list has been there all along, at the place where it is wanted.
      focus((from.kind === 'app' ? rowOf(from.id) : null) ?? rowOf(ledBy.current ?? ''));
    } else {
      scrollPane('list', listScroll.current);
      const row = rowOf(ledBy.current ?? (from.kind === 'app' ? from.id : ''));
      focus(row);
      const box = row?.getBoundingClientRect();
      if (box && (box.top < 0 || box.bottom > window.innerHeight)) row!.scrollIntoView({ block: 'center' });
    }
  }, [place]);

  // The list comes to stand beside a page that had its place.
  useLayoutEffect(() => {
    if (wide && current.current.kind === 'app') scrollPane('list', listScroll.current);
  }, [wide]);

  return { place, wide, openApp, openReorder, toList };
}
