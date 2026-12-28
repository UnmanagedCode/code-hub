import { useCallback, useRef, type KeyboardEvent, type RefObject } from 'react';
import { ExternalLinkIcon, LoaderCircleIcon, PlayIcon } from 'lucide-react';
import { ExternalLink } from '@/components/ExternalLink';
import { Button } from '@/components/ui/button';
import { useHub } from '@/hub';
import { useHold } from '@/lib/hold';
import type { MainAction } from '@/lib/mainAction';
import type { App } from '@/lib/types';
import { cn } from '@/lib/utils';

/** A held Enter clicks over and over: past the hold, it would press whatever the button has become. */
const ignoreHeldEnter = (e: KeyboardEvent) => { if (e.repeat && e.key === 'Enter') e.preventDefault(); };

/**
 * An app's main button: Start, a spinner, Open. It keeps its size, and the keyboard focus, as it changes. `label`
 * replaces the words Start and Open, `name` follows the verb in its accessible name, `quiet` leaves Start unfilled and
 * `current` holds the element.
 */
export function MainButton({ app, action, name, label, quiet = false, className, current }: {
  app: App; action: MainAction; name?: string; label?: string; quiet?: boolean; className?: string; current?: RefObject<HTMLElement | null>;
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

  const text = label ?? (action.kind === 'start' ? 'Start' : 'Open');
  if (action.kind === 'open') {
    return (
      <Button asChild variant="outline" size="sm" className={cn('w-22', className)}>
        <ExternalLink
          ref={handOver}
          url={action.url}
          fallback="none"
          data-main=""
          aria-label={name && `${text} ${name}`}
          onKeyDown={ignoreHeldEnter}
          onClick={(e) => { if (tooSoon(e)) e.preventDefault(); }}
        >
          {text}
          <ExternalLinkIcon aria-hidden />
        </ExternalLink>
      </Button>
    );
  }
  const waiting = action.kind === 'wait';
  const off = action.kind === 'none' || (action.kind === 'start' && action.disabled);
  return (
    <Button
      ref={handOver}
      size="sm"
      variant={action.kind === 'start' && !quiet ? 'default' : 'outline'}
      className={cn('w-22 aria-disabled:cursor-default', off && 'opacity-50', className)}
      data-main=""
      // Never `disabled`: that would drop the focus, and refuse one handed to it while another action ends.
      aria-disabled={waiting || off || undefined}
      aria-label={waiting ? ['Starting', name].filter(Boolean).join(' ') : name && `${text} ${name}`}
      onKeyDown={ignoreHeldEnter}
      onClick={(e) => { if (action.kind === 'start' && !off && !tooSoon(e)) void hub.start(app.id); }}
    >
      {waiting ? <LoaderCircleIcon className="animate-spin" aria-hidden /> : (
        <>
          {action.kind === 'start' && <PlayIcon className="fill-current" aria-hidden />}
          {text}
        </>
      )}
    </Button>
  );
}
