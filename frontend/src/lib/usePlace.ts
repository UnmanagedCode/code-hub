import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { liesOverList, OVER_LIST, placeUrl, readPlace, REORDER, type Place } from './place';
import { isTextEntry } from './textEntry';

export interface Places {
  place: Place;
  openApp: (id: string) => void;
  openReorder: () => void;
  /** Back to the list, from anywhere. */
  toList: () => void;
}

const framed = () => window.self !== window.top;
const find = (selector: string) => document.querySelector<HTMLElement>(selector);
const rowOf = (id: string) => find(`[data-row="${CSS.escape(id)}"]`);

/**
 * Which page shows, and the way between them. In a tab of its own an app's page and Reorder are one history entry over
 * the list's, so the browser's Back returns to the list too. In a frame the entries are the host's, which allows a
 * plugin only one: there every move replaces it, and going back in history would leave code-hub.
 */
export function usePlace(): Places {
  const [place, setPlace] = useState(() => readPlace(location.search, history.state));
  const current = useRef(place);
  /** The place just left, until the new one is on screen. */
  const left = useRef<Place | null>(null);
  const listScroll = useRef(0);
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
      listScroll.current = document.documentElement.scrollTop;
      ledBy.current = next.kind === 'app' ? next.id : null;
    }
    left.current = from;
    current.current = next;
    setPlace(next);
  }, []);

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
    const focus = (el: HTMLElement | null) => (el ?? find('h1'))?.focus({ preventScroll: true });
    if (place.kind === 'reorder') focus(find('[data-pin-grip]'));
    else if (place.kind === 'app') {
      document.documentElement.scrollTop = 0;
      focus(null);
    } else if (from.kind === 'reorder') focus(find('[data-reorder]'));
    else if (from.kind === 'link') focus(null);
    else {
      document.documentElement.scrollTop = listScroll.current;
      const row = rowOf(ledBy.current ?? (from.kind === 'app' ? from.id : ''));
      focus(row);
      const box = row?.getBoundingClientRect();
      if (box && (box.top < 0 || box.bottom > window.innerHeight)) row!.scrollIntoView({ block: 'center' });
    }
  }, [place]);

  return { place, openApp, openReorder, toList };
}
