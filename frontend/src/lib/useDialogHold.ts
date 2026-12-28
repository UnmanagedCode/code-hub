import { useEffect, type RefObject } from 'react';
import { HOLD_MS } from './hold';

// Not a popover's: that covers nothing, and the tap that closes it is meant for the page.
export const DIALOG = '[data-slot=dialog-content]';

/**
 * The tap guard's rule for dialogs: while one is there, and for the hold after it is gone, by whatever closed it, `page`
 * takes no pointer's press or click. Nothing on the page has moved then, so comparing its layout before and after can't tell.
 */
export function useDialogHold(page: RefObject<HTMLElement | null>) {
  useEffect(() => {
    let closed = -Infinity;
    // A dialog lies in a portal of its own in the body.
    const portals = new MutationObserver((changes) => {
      const gone = changes.flatMap((c) => [...c.removedNodes]);
      if (gone.some((n) => n instanceof Element && (n.matches(DIALOG) || n.querySelector(DIALOG)))) closed = performance.now();
    });
    portals.observe(document.body, { childList: true });
    const guard = (e: MouseEvent) => {
      // A keyboard's click has a detail of 0.
      if (e.detail === 0 || !(e.target instanceof Node && page.current?.contains(e.target))) return;
      // A closed dialog can outlast its backdrop, by the time their fades differ. After it the event's own time counts: one
      // that waited behind a render was made before it.
      if (!document.querySelector(DIALOG) && e.timeStamp - closed >= HOLD_MS) return;
      e.preventDefault();
      e.stopPropagation();
    };
    // On the window, before React's own listeners. A press moves the focus, which on a phone can bring up the keyboard.
    window.addEventListener('mousedown', guard, true);
    window.addEventListener('click', guard, true);
    return () => {
      portals.disconnect();
      window.removeEventListener('mousedown', guard, true);
      window.removeEventListener('click', guard, true);
    };
  }, [page]);
}
