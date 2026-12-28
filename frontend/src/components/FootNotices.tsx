import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { useHub } from '@/hub';
import { hold, holding } from '@/lib/heldStyle';

// Around the notices, in px: under them (`bottom-3`), and between them and what is scrolled clear of them.
const AROUND = 20;
const padding = (px: number) => ({ scrollPaddingBottom: [`${px}px`, `${px}px`] });

/** Has the page scroll whatever takes the focus, or is scrolled to, clear of the notices, however high these are. */
function useClearance() {
  const ref = useRef<HTMLDivElement>(null);
  const room = useRef<Animation>(null);
  const follow = () => hold(room.current!, padding(ref.current!.getBoundingClientRect().height + AROUND));
  useLayoutEffect(() => {
    room.current = holding(document.documentElement, padding(0));
    const resized = new ResizeObserver(() => {
      follow();
      // What a keyboard had focused before the notices came over it. Under a finger or a mouse nothing moves.
      const at = document.activeElement;
      const box = at?.getBoundingClientRect();
      const foot = ref.current!.getBoundingClientRect();
      if (at?.matches(':focus-visible') && box!.bottom > foot.top && box!.top < foot.bottom && !ref.current!.contains(at)) at.scrollIntoView({ block: 'nearest' });
    });
    resized.observe(ref.current!);
    return () => {
      resized.disconnect();
      room.current!.cancel();
    };
  }, []);
  // At once for a notice that joins another: Reorder scrolls to a refused row in the same commit.
  useLayoutEffect(follow);
  return ref;
}

/**
 * What must be seen at any scroll position: that the page couldn't be brought up to date, and `children`. It is the last
 * of a page's content and sticks to the foot of the screen, so nothing moves when it comes or goes.
 */
export function FootNotices({ children }: { children?: ReactNode }) {
  const { data, error } = useHub();
  const stale = data && error;
  return stale || children ? <Strip stale={!!stale}>{children}</Strip> : null;
}

function Strip({ stale, children }: { stale: boolean; children?: ReactNode }) {
  const { updatedAt } = useHub();
  return (
    <div ref={useClearance()} data-foot="" className="sticky bottom-3 z-5 mt-3 flex flex-col gap-2 rounded-lg bg-background shadow-lg">
      {children}
      {stale && (
        <Alert variant="warning">
          <AlertDescription>Can't reach code-hub — showing data from {updatedAt?.toLocaleTimeString()}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
