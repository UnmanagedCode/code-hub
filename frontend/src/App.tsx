import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Announcer } from '@/components/Announcer';
import { AppList } from '@/components/AppList';
import { AppPage } from '@/components/AppPage';
import { HoldStill } from '@/components/HoldStill';
import { OpenPage } from '@/components/OpenPage';
import { RelayDialog } from '@/components/RelayDialog';
import { ShareQuestion } from '@/components/ShareQuestion';
import { ReorderPins } from '@/components/ReorderPins';
import { HubProvider, useHub } from '@/hub';
import { PaneContext, type PaneName } from '@/lib/pane';
import { useAppList } from '@/lib/useAppList';
import { useClosedSections } from '@/lib/useClosedSections';
import { useDialogHold } from '@/lib/useDialogHold';
import { usePlace, type Places } from '@/lib/usePlace';
import { useSessionWorktree } from '@/lib/useSession';
import { cn } from '@/lib/utils';

const replacePage = (url: string) => location.replace(url);

/** The column that content stands in; `capped` by code-conductor's session width, as anything is that shows alone. */
function Column({ capped, children }: { capped: boolean; children: ReactNode }) {
  return (
    <div className={cn('mx-auto p-3 sm:p-4', capped && 'max-w-[var(--cc-session-width,42rem)]')}>
      {/* A session width of `none` would pull a row's name and button apart. */}
      <div className="@container mx-auto max-w-[45rem]">{children}</div>
    </div>
  );
}

/** The list or an app's page. With `wide` it scrolls by itself, else with the window. Positioned, so that what is hidden for screen readers only scrolls along. `top`: the app on top of the list for the open session. */
function Pane({ name, wide, place, alone, top, children }: { name: PaneName; wide: boolean; place: string; alone: boolean; top?: string; children: ReactNode }) {
  const { question } = useHub();
  // The page's least width is what the list leaves at the narrowest wide window: a window that gets narrower mustn't squeeze it
  // before the layout changes, as `HoldStill` reads by then what is where.
  const beside = name === 'list' ? 'w-[clamp(21.25rem,36%,26.25rem)] shrink-0 border-r' : 'min-w-[35rem] flex-1';
  return (
    <div data-pane={name} data-scroll={wide ? '' : undefined} className={wide ? cn('relative h-dvh overflow-y-auto [overflow-anchor:none]', alone ? 'w-full' : beside) : undefined}>
      <Column capped={!wide || alone}>
        <PaneContext value={name}>
          <HoldStill asked={question?.pane === name ? question.id : undefined} place={place} wide={wide} top={top}>{children}</HoldStill>
        </PaneContext>
      </Column>
    </div>
  );
}

/** Loads the listing, once, when `id` becomes an app that it lacks: a worktree can be newer than the listing. */
function useListed(id: string | null) {
  const { data, refresh } = useHub();
  // A layout effect, so that nobody sees the app missing before the load has begun.
  useLayoutEffect(() => {
    if (id !== null && data && !data.apps.some((a) => a.id === id)) void refresh();
  }, [id]);
}

/** What the place shows, and the list's state, which outlives a visit to any other place. */
function Shown({ places: { place, wide, openApp, openReorder, toList }, goTo }: { places: Places; goTo: (url: string) => void }) {
  const { data } = useHub();
  const { closed, toggleSection, openSection } = useClosedSections();
  const session = useSessionWorktree();
  const list = useAppList(place.kind === 'reorder', openSection, session);
  const open = place.kind === 'app' ? place.id : null;
  useListed(session);
  useListed(open);
  if (place.kind === 'link') return <Column capped><OpenPage key={JSON.stringify(place.link)} link={place.link} goTo={goTo} onLeave={toList} /></Column>;
  const reorder = place.kind === 'reorder' && data;
  // Keyed, so that a pane which stays keeps its content when the other one comes or goes.
  return (
    <>
      {(wide || open === null) && (
        <Pane key="list" name="list" wide={wide} place={reorder ? 'reorder' : 'list'} alone={open === null} top={list.plan?.find((s) => s.id === 'session')?.ids[0]}>
          {reorder ? <ReorderPins list={list} onDone={toList} />
            : <AppList list={list} closed={closed} current={open} onToggleSection={toggleSection} onOpen={openApp} onReorder={openReorder} />}
        </Pane>
      )}
      {open !== null && (
        <Pane key="page" name="page" wide={wide} place={`app:${open}`} alone={false}>
          <AppPage id={open} beside={wide} onOpen={openApp} onBack={toList} />
        </Pane>
      )}
    </>
  );
}

/** `goTo` leaves the page for an app, keeping it out of the tab's history. */
export function App({ goTo = replacePage }: { goTo?: (url: string) => void }) {
  const places = usePlace();
  const page = useRef<HTMLElement>(null);
  useDialogHold(page);
  const { place, wide, toList } = places;
  const link = place.kind === 'link' ? place.link.app : null;
  const open = place.kind === 'app' ? place.id : null;
  return (
    <HubProvider watched={link}>
      <main ref={page} className={cn('min-h-full [overflow-anchor:none]', wide && !link && 'flex')}>
        <Shown places={places} goTo={goTo} />
        <ShareQuestion linked={link} onCancel={toList} />
        <RelayDialog />
        <Announcer only={wide && open ? null : open ?? link} open={open} />
      </main>
    </HubProvider>
  );
}
