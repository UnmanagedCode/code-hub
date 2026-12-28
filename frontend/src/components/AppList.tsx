import { ArrowDownUpIcon, RefreshCwIcon } from 'lucide-react';
import { AppRow } from '@/components/AppRow';
import { FootNotices } from '@/components/FootNotices';
import { ListFooter } from '@/components/ListFooter';
import { SectionHeading } from '@/components/SectionHeading';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useHub } from '@/hub';
import { sectionCounts, sectionTitle, type Section } from '@/lib/appList';
import { listView } from '@/lib/appView';
import type { App } from '@/lib/types';
import type { AppListState } from '@/lib/useAppList';
import { cn } from '@/lib/utils';

/** The frame around a section's rows. A container: what stands side by side in a row depends on its width in rem, so on the text size too. */
export const ROWS = '@container overflow-hidden rounded-xl border bg-card';
/** The box of the control at the right of the Pinned heading, whichever it is. */
export const HEADING_ACTION = 'h-[46px] w-12 rounded-lg p-0';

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

/** The search and Refresh. `off` while the pins are reordered. */
export function ListTop({ find, setFind, off = false }: Pick<AppListState, 'find' | 'setFind'> & { off?: boolean }) {
  const hub = useHub();
  return (
    <div data-bar="" inert={off} className={cn('flex gap-2', off && 'opacity-45')}>
      <Input type="search" aria-label="Find an app" placeholder="Find an app" value={find} onChange={(e) => setFind(e.target.value)} className="h-11 rounded-lg bg-card text-base md:text-base" />
      <Button variant="outline" className="size-11 rounded-lg p-0" aria-label="Refresh" onClick={() => void hub.reload()}>
        <RefreshCwIcon className={cn(hub.fetching && 'animate-spin motion-reduce:animate-none')} aria-hidden />
      </Button>
    </div>
  );
}

/** What every row of the list needs. `current`: the app whose page shows beside it. */
interface RowProps {
  list: AppListState;
  current: string | null;
  onOpen: (id: string) => void;
}

const Row = ({ app, list, current, onOpen }: RowProps & { app: App }) => (
  <AppRow
    app={app}
    current={app.id === current}
    find={list.find}
    allLinks={list.allLinks.has(app.id)}
    onToggleLinks={() => list.toggleLinks(app.id)}
    onOpen={() => onOpen(app.id)}
  />
);

/** The worktree of the session open in code-conductor, over the sections. `off` while the pins are reordered. */
export function SessionRow({ list, current, onOpen, off = false }: RowProps & { off?: boolean }) {
  const apps = useHub().data?.apps;
  const plan = list.plan ?? [];
  const section = plan.find((s) => s.id === 'session');
  const app = section && apps?.find((a) => a.id === section.ids[0]);
  if (!app) return null;
  return (
    <section inert={off} className={cn(off && 'opacity-45')}>
      {/* On this tint a filled row's small text is too faint in the muted colour. */}
      <div data-still="section:session" className={cn(ROWS, 'mt-2.5 bg-accent [&_[role=group]]:bg-transparent [&_:is(:hover,:has(>[aria-current]))>[data-row]>.text-muted-foreground]:text-foreground')}>
        <h2 className="px-3.5 pt-2 text-[0.8125rem] text-accent-foreground">{sectionTitle(plan, section, 0)}</h2>
        {/* Of its own, so that the row is the first in it and has no line above. */}
        <div><Row key={app.id} app={app} list={list} current={current} onOpen={onOpen} /></div>
      </div>
    </section>
  );
}

/** The apps, in sections, with the search over them. */
export function AppList({ closed, onToggleSection, onReorder, ...row }: RowProps & {
  closed: ReadonlySet<string>; onToggleSection: (id: string) => void; onReorder: () => void;
}) {
  const { list } = row;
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
            {inIt.map((app) => <Row key={app.id} app={app} {...row} />)}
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
      {state === 'list' && (plan.length ? plan.map((s) => (s.id === 'session' ? <SessionRow key={s.id} {...row} /> : section(s)))
        : <p className="py-8 text-center text-sm text-muted-foreground">No app has that in its name, branch or links.</p>)}
      <ListFooter />
      <FootNotices />
    </>
  );
}
