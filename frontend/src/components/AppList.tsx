import { RefreshCwIcon } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { AppCard, OrphanCard } from '@/components/AppCard';
import { useHub } from '@/hub';
import { cardLabel, groupApps, listView } from '@/lib/appView';
import { moveStatus } from '@/lib/pins';
import { usePinDrag } from '@/lib/usePinDrag';
import { cn } from '@/lib/utils';
import type { SortKey } from '@/lib/types';

export function AppList({ sort }: { sort: SortKey }) {
  const hub = useHub();
  const { ref, handlers } = usePinDrag();
  const apps = hub.data?.apps ?? [];
  const { state, stale } = listView({ loaded: !!hub.data, error: hub.error, apps });

  if (state === 'loading') {
    return (
      <div className="flex flex-col gap-3" role="status" aria-label="Loading apps…">
        {[0, 1, 2].map((i) => <Skeleton key={i} className="h-24 rounded-xl" />)}
      </div>
    );
  }
  if (state === 'error') {
    return (
      <Alert variant="destructive">
        <AlertDescription>
          <p>Failed to load: {hub.error}</p>
          <Button variant="outline" size="sm" onClick={() => void hub.refresh()}>
            <RefreshCwIcon aria-hidden />
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  const move = hub.pinMove;
  const moved = apps.find((a) => a.id === move?.id);
  return (
    <>
      <div
        ref={ref}
        {...handlers}
        // The page turns scroll anchoring off by this (App.tsx).
        data-moving={move ? '' : undefined}
        className={cn(
          'grid grid-cols-[repeat(auto-fill,minmax(min(22rem,100%),1fr))] content-start items-start gap-3 [&>*]:min-w-0',
          // The grid has the pointer's capture, so its cursor shows.
          move?.phase === 'drag' && 'cursor-grabbing',
        )}
      >
        {stale && (
          <Alert variant="warning" className="col-span-full">
            <AlertDescription>
              Can't reach code-hub — showing data from {hub.updatedAt?.toLocaleTimeString()}
            </AlertDescription>
          </Alert>
        )}
        {state === 'empty' ? (
          <p className="col-span-full py-8 text-center text-sm text-muted-foreground">No apps found. Add a .hub.json to a sibling project.</p>
        ) : (
          groupApps(apps, sort, hub.pinOrder).map((g) => (g.kind === 'app'
            ? <AppCard key={g.app.id} app={g.app} worktrees={g.worktrees} />
            : <OrphanCard key={`orphan:${g.project}`} project={g.project} worktrees={g.worktrees} />))
        )}
      </div>
      <p role="status" className="sr-only">
        {move && moved && moveStatus(cardLabel(moved), hub.pinOrder.indexOf(move.id), hub.pinOrder.length, move.phase === 'saving')}
      </p>
    </>
  );
}
