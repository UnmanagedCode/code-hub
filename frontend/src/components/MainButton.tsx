import { useCallback, useRef, type KeyboardEvent, type RefObject } from 'react';
import { ExternalLinkIcon, LoaderCircleIcon } from 'lucide-react';
import { ExternalLink } from '@/components/ExternalLink';
import { Button } from '@/components/ui/button';
import { useHub } from '@/hub';
import { useHold } from '@/lib/hold';
import type { MainAction } from '@/lib/mainAction';
import type { App } from '@/lib/types';
import { cn } from '@/lib/utils';

/** A held Enter clicks over and over: past the hold, it would press whatever the button has become. */
const ignoreHeldEnter = (e: KeyboardEvent) => { if (e.repeat && e.key === 'Enter') e.preventDefault(); };

/** An app's main button: Start, a spinner, Open. It keeps its size, and the keyboard focus, as it changes. `label` replaces the words Start and Open, `current` holds the element. */
export function MainButton({ app, action, label, className, current }: {
  app: App; action: MainAction; label?: string; className?: string; current?: RefObject<HTMLElement | null>;
}) {
  const hub = useHub();
  const tooSoon = useHold(action.kind);

  // Open is a link and the rest a button, so the element is replaced: the new one takes the old one's focus.
  const hadFocus = useRef(false);
  const handOver = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    if (hadFocus.current) el.focus({ preventScroll: true });
    hadFocus.current = false;
    if (current) current.current = el;
    return () => {
      hadFocus.current = document.activeElement === el;
      if (current) current.current = null;
    };
  }, [current]);

  if (action.kind === 'open') {
    return (
      <Button asChild variant="outline" size="sm" className={cn('w-22', className)}>
        <ExternalLink
          ref={handOver}
          url={action.url}
          fallback="none"
          aria-label={action.route === null ? undefined : `Open ${action.route}`}
          onKeyDown={ignoreHeldEnter}
          onClick={(e) => { if (tooSoon(e)) e.preventDefault(); }}
        >
          {label ?? 'Open'}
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
      className={cn('w-22 aria-disabled:cursor-default', className)}
      // Not `disabled` while waiting: that would drop the focus.
      disabled={action.kind === 'none' || (action.kind === 'start' && action.disabled)}
      aria-disabled={waiting || undefined}
      aria-label={waiting ? 'Starting' : undefined}
      onKeyDown={ignoreHeldEnter}
      onClick={(e) => { if (action.kind === 'start' && !tooSoon(e)) void hub.start(app.id); }}
    >
      {waiting ? <LoaderCircleIcon className="animate-spin" aria-hidden /> : label ?? (action.kind === 'start' ? 'Start' : 'Open')}
    </Button>
  );
}
