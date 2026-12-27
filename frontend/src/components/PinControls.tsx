import { ArrowDownIcon, ArrowUpIcon, PinIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useHub } from '@/hub';
import { cardLabel } from '@/lib/appView';
import { pinControls, type PinMove } from '@/lib/pins';
import { cn } from '@/lib/utils';
import type { App } from '@/lib/types';

// The buttons are `aria-disabled`, never `disabled`: a disabled button loses focus, which would throw a keyboard
// user off the card after every move.
const OFF = 'aria-disabled:opacity-50';

/** A project card's pin toggle, with the move arrows while it is pinned. The group wraps as a whole. */
export function PinControls({ app }: { app: App }) {
  const hub = useHub();
  const c = pinControls(app, hub.data?.apps ?? [], hub.data?.pins ?? []);
  if (!c) return null;
  const busy = !!hub.busy[app.id];
  const label = cardLabel(app);
  const arrow = (word: 'up' | 'down', move: PinMove | null) => (
    <Button
      variant="ghost"
      size="icon-sm"
      className={OFF}
      aria-label={`Move ${label} ${word}`}
      aria-disabled={busy || !move}
      onClick={() => { if (!busy && move) void hub.movePin(app.id, move); }}
    >
      {word === 'up' ? <ArrowUpIcon aria-hidden /> : <ArrowDownIcon aria-hidden />}
    </Button>
  );
  return (
    <div className="ml-auto flex gap-2" role="group" aria-label="Pinning">
      {c.pinned && arrow('up', c.up)}
      {c.pinned && arrow('down', c.down)}
      <Button
        variant={c.pinned ? 'secondary' : 'ghost'}
        size="icon-sm"
        className={OFF}
        aria-label={`Pin ${label}`}
        aria-pressed={c.pinned}
        aria-disabled={busy}
        onClick={() => { if (!busy) void (c.pinned ? hub.unpin : hub.pin)(app.id); }}
      >
        <PinIcon className={cn(c.pinned && 'fill-current')} aria-hidden />
      </Button>
    </div>
  );
}
