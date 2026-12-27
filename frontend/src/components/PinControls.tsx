import { GripVerticalIcon, PinIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useHub } from '@/hub';
import { cardLabel } from '@/lib/appView';
import { canPin } from '@/lib/pins';
import { cn } from '@/lib/utils';
import type { App } from '@/lib/types';

// The buttons are `aria-disabled`, never `disabled`: a disabled button loses focus, which would throw a keyboard
// user off the card after every move. Only the icon dims, so the focus ring keeps its strength.
const OFF = 'aria-disabled:[&_svg]:opacity-50';

/** A project card's pin toggle, with the grip that moves the card while it is pinned. The group wraps as a whole. */
export function PinControls({ app }: { app: App }) {
  const hub = useHub();
  if (!canPin(app)) return null;
  const pinned = hub.pinOrder.includes(app.id);
  const busy = !!hub.busy[app.id];
  const saving = hub.pinMove?.phase === 'saving';
  const label = cardLabel(app);
  return (
    <div className="ml-auto flex gap-2" role="group" aria-label="Pinning">
      {pinned && (
        // The card grid handles its events (lib/usePinDrag.ts).
        <Button
          variant="ghost"
          size="icon-sm"
          className={cn(OFF, 'touch-none cursor-grab scroll-my-1 aria-disabled:cursor-default')} // room for the focus ring at the edge scrolled to
          data-pin-grip={app.id}
          aria-label={`Move ${label}`}
          aria-pressed={hub.pinMove?.id === app.id && !saving}
          aria-disabled={busy || saving || hub.pinOrder.length < 2}
          title="Drag to move. Or press Space, use the arrow keys, and press Space again; Escape cancels."
        >
          <GripVerticalIcon aria-hidden />
        </Button>
      )}
      <Button
        variant={pinned ? 'secondary' : 'ghost'}
        size="icon-sm"
        className={OFF}
        aria-label={`Pin ${label}`}
        aria-pressed={pinned}
        aria-disabled={busy}
        onClick={() => { if (!busy) void (pinned ? hub.unpin : hub.pin)(app.id); }}
      >
        <PinIcon className={cn(pinned && 'fill-current')} aria-hidden />
      </Button>
    </div>
  );
}
