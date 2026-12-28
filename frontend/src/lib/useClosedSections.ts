import { useCallback, useRef, useState } from 'react';
import { readSet, toggled, writeSet } from './storedSet';

/** Ids of the folded sections. Open is the default and is not stored. */
export const CLOSED_SECTIONS_KEY = 'code-hub:closedSections';

/** `window.localStorage`, or null (with a warning naming the key) when merely accessing it throws. */
function safeLocalStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch (e) {
    console.warn(`code-hub: cannot access localStorage for ${CLOSED_SECTIONS_KEY}: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/** Which sections of the list are folded, remembered on this device. */
export function useClosedSections() {
  // Resolved once per mount so writes reuse it; dev StrictMode runs the initializer twice.
  const storage = useRef<Storage | null>(null);
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => {
    storage.current = safeLocalStorage();
    return readSet(storage.current, CLOSED_SECTIONS_KEY, console.warn);
  });
  const current = useRef(closed);
  current.current = closed;
  const toggleSection = useCallback((id: string) => {
    const next = toggled(current.current, id);
    current.current = next;
    setClosed(next);
    writeSet(storage.current, CLOSED_SECTIONS_KEY, next, console.warn);
  }, []);
  return { closed, toggleSection };
}
