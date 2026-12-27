import { useCallback, useLayoutEffect, useRef, type SyntheticEvent } from 'react';

/** How long an action must have been in its spot before a tap on it counts. */
export const HOLD_MS = 600;

/**
 * For a control whose action changes in place: tells whether an event came too soon after `action` appeared to be
 * meant for it, as the second tap of a double tap does. The first appearance counts as a change.
 */
export function useHold(action: string): (e: SyntheticEvent) => boolean {
  const since = useRef(0);
  useLayoutEffect(() => { since.current = performance.now(); }, [action]);
  // The event's own time: one that waited behind a render was made before it.
  return useCallback((e) => e.nativeEvent.timeStamp - since.current < HOLD_MS, []);
}
