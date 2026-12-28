import { useId } from 'react';
import { GripVerticalIcon, XIcon } from 'lucide-react';
import { HEADING_ACTION, ListTop, SessionRow } from '@/components/AppList';
import { AppStatus, StatusDot } from '@/components/AppStatus';
import { FootNotices } from '@/components/FootNotices';
import { SectionHeading } from '@/components/SectionHeading';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { useHub } from '@/hub';
import { appLabel } from '@/lib/appView';
import { moveStatus } from '@/lib/pins';
import type { AppListState } from '@/lib/useAppList';
import { usePinDrag } from '@/lib/usePinDrag';
import { cn } from '@/lib/utils';
import type { App } from '@/lib/types';

function PinRow({ app, hint }: { app: App; hint: string }) {
  const hub = useHub();
  const saving = hub.pinMove?.phase === 'saving';
  const moving = hub.pinMove?.id === app.id && !saving;
  return (
    <div
      data-pin={app.id}
      className={cn(
        'relative grid h-[58px] scroll-my-2 grid-cols-[10px_minmax(0,1fr)_auto_auto] items-center gap-x-2.5 border-t pr-2 pl-3.5 first:border-t-0',
        moving && 'z-10 rounded-lg bg-accent shadow-xl ring-2 ring-primary ring-inset',
      )}
    >
      <StatusDot app={app} />
      <div className="grid min-w-0">
        <span className="truncate font-semibold">{app.name}</span>
        <span className="truncate text-[0.8125rem] text-muted-foreground tabular-nums"><AppStatus app={app} /></span>
      </div>
      <span className="text-sm whitespace-nowrap text-muted-foreground">{app.routes.length > 1 && `${app.routes.length} links`}</span>
      {/* The rows' container handles its events (lib/usePinDrag.ts). `aria-disabled`, never `disabled`, which would drop the focus after every move. */}
      <Button
        variant={moving ? 'default' : 'ghost'}
        className="size-11 cursor-grab touch-none scroll-my-2 rounded-lg p-0 aria-disabled:cursor-default aria-disabled:[&_svg]:opacity-50"
        data-pin-grip={app.id}
        aria-label={`Move ${appLabel(app)}`}
        aria-pressed={moving}
        aria-disabled={!!hub.busy[app.id] || saving || hub.pinOrder.length < 2}
        aria-describedby={hint}
      >
        <GripVerticalIcon aria-hidden />
      </Button>
    </div>
  );
}

/** The list while its pins are moved: the Pinned section alone, in the place it has there, each app one row. */
export function ReorderPins({ list, onDone }: { list: AppListState; onDone: () => void }) {
  const hub = useHub();
  const hint = useId();
  const { ref, handlers, refused } = usePinDrag();
  const pins = hub.pinOrder.flatMap((id) => hub.data?.apps.find((a) => a.id === id) ?? []);
  const move = hub.pinMove;
  const moved = pins.find((a) => a.id === move?.id);
  const back = pins.find((a) => a.id === refused);
  const error = back && hub.actionError[back.id];
  return (
    <>
      <h1 tabIndex={-1} className="sr-only">Reorder pinned apps</h1>
      <ListTop find={list.find} setFind={list.setFind} off />
      <SessionRow list={list} current={null} onOpen={() => {}} off />
      <section>
        <SectionHeading
          id="pinned"
          title="Pinned"
          count={pins.length}
          note="Drag to reorder"
          action={<Button key="done" className={HEADING_ACTION} aria-label="Done reordering" onClick={onDone}>Done</Button>}
        />
        <div
          ref={ref}
          {...handlers}
          // It has the pointer's capture, so its cursor shows.
          className={cn('rounded-xl border bg-card', move?.phase === 'drag' && 'cursor-grabbing')}
        >
          {pins.map((app) => <PinRow key={app.id} app={app} hint={hint} />)}
        </div>
      </section>
      <p id={hint} className="mx-1 mt-2.5 text-[0.8125rem] text-muted-foreground">
        Drag the dots. With a keyboard: Space picks up, the arrow keys move, Space drops, Escape cancels.
      </p>
      <p role="status" className="sr-only">
        {move && moved && moveStatus(appLabel(moved), hub.pinOrder.indexOf(move.id), hub.pinOrder.length, move.phase === 'saving')}
      </p>
      <FootNotices>
        {error && (
          <Alert variant="destructive" className="pr-14">
            <AlertDescription className="wrap-anywhere">{appLabel(back)} was not moved: {error.text}</AlertDescription>
            <Button variant="ghost" className="absolute top-0.5 right-0.5 size-11 p-0" aria-label="Dismiss error" onClick={() => hub.dismissError(back.id)}>
              <XIcon aria-hidden />
            </Button>
          </Alert>
        )}
      </FootNotices>
    </>
  );
}
