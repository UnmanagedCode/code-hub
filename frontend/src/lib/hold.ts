import { useCallback, useLayoutEffect, useRef } from 'react';

/** How long an action must have been in its spot before a tap on it counts. */
export const HOLD_MS = 600;
/** The same after a change that the user didn't make: a tap may be on its way by then, to what stood there before. */
export const CHANGED_HOLD_MS = 1000;

/**
 * For a control whose action changes in place: tells whether an event came too soon after `action` appeared to be
 * meant for it, as the second tap of a double tap does. The first appearance counts as a change.
 */
export function useHold(action: string): (e: { nativeEvent: { timeStamp: number } }) => boolean {
  const since = useRef(0);
  useLayoutEffect(() => { since.current = performance.now(); }, [action]);
  // The event's own time: one that waited behind a render was made before it.
  return useCallback((e: { nativeEvent: { timeStamp: number } }) => e.nativeEvent.timeStamp - since.current < HOLD_MS, []);
}

/**
 * For a dialog that can change while it is open: `watch` is the ref of an element in it, `tooSoon` tells whether an event
 * came too soon after the dialog appeared, or after anything in it changed or the window's size moved it.
 */
export function useDialogContentHold() {
  const until = useRef(0);
  const watch = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    until.current = performance.now() + HOLD_MS;
    const changed = () => { until.current = Math.max(until.current, performance.now() + CHANGED_HOLD_MS); };
    const dialog = el.closest('[role=dialog]')!;
    // Its own attributes show nothing; Radix sets some just after it appears.
    const changes = new MutationObserver((all) => { if (all.some((c) => c.type !== 'attributes' || c.target !== dialog)) changed(); });
    changes.observe(dialog, { subtree: true, childList: true, characterData: true, attributes: true });
    window.addEventListener('resize', changed);
    return () => {
      changes.disconnect();
      window.removeEventListener('resize', changed);
    };
  }, []);
  // The event's own time, as above.
  const tooSoon = useCallback((e: Event) => e.timeStamp < until.current, []);
  return { watch, tooSoon };
}
