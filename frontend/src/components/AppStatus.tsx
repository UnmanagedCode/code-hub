import { useHub } from '@/hub';
import { rowStatus, type RowState } from '@/lib/appList';
import { useElapsed } from '@/lib/useElapsed';
import { cn } from '@/lib/utils';
import type { App } from '@/lib/types';

const DOT: Record<RowState, string> = {
  stopped: 'rounded-full border-muted-foreground',
  running: 'rounded-full border-success bg-success',
  starting: 'rounded-full border-warning bg-warning',
  slow: 'rounded-full border-warning bg-warning',
  failed: 'rounded-[2px] border-destructive bg-destructive',
};

const useStatus = (app: App) => {
  const hub = useHub();
  return rowStatus(app, { error: hub.actionError[app.id], busy: hub.busy[app.id], now: Date.now() });
};

/** The state at a glance. The words beside it carry the meaning. */
export function StatusDot({ app, className }: { app: App; className?: string }) {
  return <span aria-hidden className={cn('size-2.5 shrink-0 border-[1.5px]', DOT[useStatus(app).state], className)} />;
}

/** The word for a failure, in a line of other text. */
export const FAILED_TEXT = 'font-semibold text-destructive';

/**
 * The status line, with a start's seconds. On its own, so a tick draws nothing else. `brief` leaves out the reason of a
 * marked state and that the app is outdated, for a place that gives them elsewhere.
 */
export function AppStatus({ app, before, after, brief = false }: { app: App; before?: string; after?: string; brief?: boolean }) {
  const status = useStatus(brief ? { ...app, outOfDate: false } : app);
  const { state, mark } = status;
  const text = brief && mark ? '' : status.text;
  const seconds = useElapsed(app.startingForMs, useHub().updatedAt);
  return (
    <>
      {before && `${before} · `}
      {mark && <b className={mark === 'Slow' ? 'font-semibold' : FAILED_TEXT}>{mark}</b>}
      {mark && text && ': '}
      {text}
      {state === 'starting' && seconds !== null && `, ${seconds} s`}
      {after && ` · ${after}`}
    </>
  );
}
