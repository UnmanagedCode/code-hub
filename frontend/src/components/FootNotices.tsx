import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { RefreshCwIcon } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { useHub } from '@/hub';
import { hold, holding } from '@/lib/heldStyle';
import { scrollerOf } from '@/lib/scroller';
import { cn } from '@/lib/utils';

// Around the notices, in px: under them (`bottom-3`), and between them and what is scrolled clear of them.
const AROUND = 20;
const padding = (px: number) => ({ scrollPaddingBottom: [`${px}px`, `${px}px`] });

/** Has the pane scroll whatever takes the focus, or is scrolled to, clear of the notices, however high these are. */
function useClearance() {
  const ref = useRef<HTMLDivElement>(null);
  const room = useRef<Animation>(null);
  const on = useRef<HTMLElement>(null);
  const follow = () => {
    // Another one once the window's width puts the list beside a page, or back.
    const scroller = scrollerOf(ref.current!);
    if (on.current !== scroller) {
      room.current?.cancel();
      room.current = holding(scroller, padding(0));
      on.current = scroller;
    }
    hold(room.current!, padding(ref.current!.getBoundingClientRect().height + AROUND));
  };
  useLayoutEffect(() => {
    const resized = new ResizeObserver(() => {
      follow();
      // What a keyboard had focused before the notices came over it. Under a finger or a mouse nothing moves.
      const at = document.activeElement;
      const box = at?.getBoundingClientRect();
      const foot = ref.current!.getBoundingClientRect();
      if (at?.matches(':focus-visible') && box!.bottom > foot.top && box!.top < foot.bottom && !ref.current!.contains(at) && !at.contains(ref.current)) at.scrollIntoView({ block: 'nearest' });
    });
    resized.observe(ref.current!);
    return () => {
      resized.disconnect();
      room.current!.cancel();
      on.current = null;
    };
  }, []);
  // At once for a notice that takes another's place: Reorder scrolls to a refused row in the same commit.
  useLayoutEffect(follow);
  return ref;
}

/** The listing on screen is an old one, and another try. */
function Stale() {
  const { updatedAt, fetching, reload } = useHub();
  return (
    <Alert variant="warning" className="flex flex-wrap items-center justify-between gap-x-2 py-0 pr-1 pl-3">
      <AlertDescription className="min-w-0 flex-[1_1_7.5rem] py-0.5 leading-5 wrap-normal">Not updated since {updatedAt!.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</AlertDescription>
      {/* `aria-disabled`, never `disabled`, which would drop the focus. */}
      <Button
        variant="ghost"
        className="h-auto min-h-11 px-3 aria-disabled:cursor-default aria-disabled:opacity-50"
        aria-disabled={fetching || undefined}
        onClick={() => { if (!fetching) void reload(); }}
      >
        <RefreshCwIcon className={cn(fetching && 'animate-spin motion-reduce:animate-none')} aria-hidden />
        Retry
      </Button>
    </Alert>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return <div ref={useClearance()} data-foot="" className="pointer-events-auto rounded-lg bg-background shadow-lg">{children}</div>;
}

/**
 * What must be seen at any scroll position, one notice at a time: `children`, else that the page couldn't be brought up
 * to date. It is the last of a page's content and sticks to the foot of the screen. It keeps the room of a notice of one
 * line while it has none: the page's end, and with it all that is on screen there, would otherwise move when one comes
 * or goes. `HoldStill` gives it the focus of a notice that went.
 */
export function FootNotices({ children }: { children?: ReactNode }) {
  const { data, error } = useHub();
  const notice = children || (data && error && <Stale />);
  return (
    <div data-strip="" role="group" aria-label="Notices" tabIndex={-1} className="pointer-events-none sticky bottom-3 z-5 mt-3 flex min-h-[calc(2.75rem+2px)] flex-col justify-end outline-none">
      {notice && <Notice>{notice}</Notice>}
    </div>
  );
}
