import { useCallback, useRef } from 'react';
import { ExternalLinkIcon, LoaderCircleIcon } from 'lucide-react';
import { ExternalLink } from '@/components/ExternalLink';
import { Button } from '@/components/ui/button';
import { useHub } from '@/hub';
import { useHold } from '@/lib/hold';
import { mainAction } from '@/lib/mainAction';
import type { App } from '@/lib/types';

/** An app's main button: Start, a spinner, Open. It keeps its size, and the keyboard focus, as it changes. */
export function MainButton({ app }: { app: App }) {
  const hub = useHub();
  const action = mainAction(app, hub.busy[app.id]);
  const tooSoon = useHold(action.kind);

  // Open is a link and the rest a button, so the element is replaced: the new one takes the old one's focus.
  const hadFocus = useRef(false);
  const handOver = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    if (hadFocus.current) el.focus({ preventScroll: true });
    hadFocus.current = false;
    return () => { hadFocus.current = document.activeElement === el; };
  }, []);

  if (action.kind === 'open') {
    return (
      <Button asChild variant="outline" size="sm" className="w-22">
        <ExternalLink
          ref={handOver}
          url={action.url}
          fallback="none"
          aria-label={action.route === null ? undefined : `Open ${action.route}`}
          onClick={(e) => { if (tooSoon(e)) e.preventDefault(); }}
        >
          Open
          <ExternalLinkIcon aria-hidden />
        </ExternalLink>
      </Button>
    );
  }
  const waiting = action.kind === 'wait';
  return (
    <Button
      ref={handOver}
      size="sm"
      variant={action.kind === 'start' ? 'default' : 'outline'}
      className="w-22 aria-disabled:cursor-default"
      // Not `disabled` while waiting: that would drop the focus.
      disabled={action.kind === 'none' || (action.kind === 'start' && action.disabled)}
      aria-disabled={waiting || undefined}
      aria-label={waiting ? 'Starting' : undefined}
      onClick={(e) => { if (action.kind === 'start' && !tooSoon(e)) void hub.start(app.id); }}
    >
      {waiting ? <LoaderCircleIcon className="animate-spin" aria-hidden /> : action.kind === 'start' ? 'Start' : 'Open'}
    </Button>
  );
}
