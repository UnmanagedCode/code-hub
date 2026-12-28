import { ArrowDownUpIcon, RefreshCwIcon } from 'lucide-react';
import { AppRow } from '@/components/AppRow';
import { ListFooter } from '@/components/ListFooter';
import { SectionHeading } from '@/components/SectionHeading';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useHub } from '@/hub';
import { sectionCounts, sectionTitle, type Section } from '@/lib/appList';
import { listView } from '@/lib/appView';
import type { AppListState } from '@/lib/useAppList';
import { cn } from '@/lib/utils';

/** The frame around a section's rows. */
export const ROWS = 'overflow-hidden rounded-xl border bg-card';
/** The box of the control at the right of the Pinned heading, whichever it is. */
export const HEADING_ACTION = 'h-[46px] w-12 rounded-lg p-0';

/** The page couldn't be brought up to date: what shows is older. */
export function StaleNotice() {
  const { data, error, updatedAt } = useHub();
  if (!data || !error) return null;
  return (
    <Alert variant="warning" className="mt-2">
      <AlertDescription>Can't reach code-hub — showing data from {updatedAt?.toLocaleTimeString()}</AlertDescription>
    </Alert>
  );
}

/** What shows until there is a listing: that it is on its way, or why it isn't there. */
export function NoListing() {
  const hub = useHub();
  if (!hub.error) {
    return (
      <div className="mt-3 flex flex-col gap-3" role="status" aria-label="Loading apps…">
        {[0, 1, 2].map((i) => <Skeleton key={i} className="h-[58px] rounded-xl" />)}
      </div>
    );
  }
  return (
    <Alert variant="destructive" className="mt-3">
      <AlertDescription>
        <p>Failed to load: {hub.error}</p>
        <Button variant="outline" size="sm" className="h-11" onClick={() => void hub.reload()}>
          <RefreshCwIcon aria-hidden />
          Retry
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/** The search and Refresh, and the notice under them. `off` while the pins are reordered. */
export function ListTop({ find, setFind, off = false }: Pick<AppListState, 'find' | 'setFind'> & { off?: boolean }) {
  const hub = useHub();
  return (
    <>
      <div inert={off} className={cn('flex gap-2', off && 'opacity-45')}>
        <Input type="search" aria-label="Find an app" placeholder="Find an app" value={find} onChange={(e) => setFind(e.target.value)} className="h-11 rounded-lg bg-card text-base md:text-base" />
        <Button variant="outline" className="size-11 rounded-lg p-0" aria-label="Refresh" onClick={() => void hub.reload()}>
          <RefreshCwIcon className={cn(hub.fetching && 'animate-spin motion-reduce:animate-none')} aria-hidden />
        </Button>
      </div>
      <StaleNotice />
    </>
  );
}

/** The apps, in sections, with the search over them. */
export function AppList({ list, closed, onToggleSection, onOpen, onReorder }: {
  list: AppListState; closed: ReadonlySet<string>; onToggleSection: (id: string) => void; onOpen: (id: string) => void; onReorder: () => void;
}) {
  const hub = useHub();
  const apps = hub.data?.apps ?? [];
  const state = listView({ loaded: !!hub.data, error: hub.error, apps });
  const plan = list.plan ?? [];
  const section = (s: Section) => {
    const inIt = s.ids.flatMap((id) => apps.find((a) => a.id === id) ?? []);
    const counts = sectionCounts(inIt, hub.actionError);
    const folds = s.id !== 'found';
    const open = !folds || !closed.has(s.id);
    return (
      <section key={s.id}>
        <SectionHeading
          id={s.id}
          title={sectionTitle(plan, s, counts.failed)}
          count={inIt.length}
          counts={counts}
          open={open}
          onToggle={folds ? () => onToggleSection(s.id) : undefined}
          action={s.id === 'pinned' && s.ids.length > 1 && (
            <Button variant="ghost" className={HEADING_ACTION} data-reorder="" aria-label="Reorder pinned apps" title="Reorder pinned apps" onClick={onReorder}>
              <ArrowDownUpIcon className="size-5" aria-hidden />
            </Button>
          )}
        />
        {open && (
          <div className={ROWS}>
            {inIt.map((app) => (
              <AppRow
                key={app.id}
                app={app}
                find={list.find}
                allLinks={list.allLinks.has(app.id)}
                onToggleLinks={() => list.toggleLinks(app.id)}
                onOpen={() => onOpen(app.id)}
              />
            ))}
          </div>
        )}
      </section>
    );
  };
  return (
    <>
      <h1 tabIndex={-1} className="sr-only">Apps</h1>
      <ListTop find={list.find} setFind={list.setFind} />
      {(state === 'loading' || state === 'error') && <NoListing />}
      {state === 'empty' && <p className="py-8 text-center text-sm text-muted-foreground">No apps found. Add a .hub.json to a sibling project.</p>}
      {state === 'list' && (plan.length ? plan.map(section)
        : <p className="py-8 text-center text-sm text-muted-foreground">No app has that in its name, branch or links.</p>)}
      <ListFooter />
    </>
  );
}
