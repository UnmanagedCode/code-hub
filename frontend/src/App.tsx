import { useRef } from 'react';
import { Announcer } from '@/components/Announcer';
import { AppList } from '@/components/AppList';
import { AppPage } from '@/components/AppPage';
import { HoldStill } from '@/components/HoldStill';
import { OpenPage } from '@/components/OpenPage';
import { ShareQuestion } from '@/components/ShareQuestion';
import { ReorderPins } from '@/components/ReorderPins';
import { HubProvider, useHub } from '@/hub';
import { useAppList } from '@/lib/useAppList';
import { useClosedSections } from '@/lib/useClosedSections';
import { useDialogHold } from '@/lib/useDialogHold';
import { usePlace, type Places } from '@/lib/usePlace';

const replacePage = (url: string) => location.replace(url);

/** The page for the place, and the list's state, which outlives a visit to any other place. */
function Shown({ places: { place, openApp, openReorder, toList }, goTo }: { places: Places; goTo: (url: string) => void }) {
  const { data, question } = useHub();
  const { closed, toggleSection, openSection } = useClosedSections();
  const list = useAppList(place.kind === 'reorder', openSection);
  if (place.kind === 'link') return <OpenPage key={JSON.stringify(place.link)} link={place.link} goTo={goTo} onLeave={toList} />;
  const reorder = place.kind === 'reorder' && data;
  return (
    <HoldStill asked={question?.id} place={place.kind === 'app' ? `app:${place.id}` : reorder ? 'reorder' : 'list'}>
      {place.kind === 'app' ? <AppPage id={place.id} onOpen={openApp} onBack={toList} />
        : reorder ? <ReorderPins list={list} onDone={toList} />
        : <AppList list={list} closed={closed} onToggleSection={toggleSection} onOpen={openApp} onReorder={openReorder} />}
    </HoldStill>
  );
}

/** `goTo` leaves the page for an app, keeping it out of the tab's history. */
export function App({ goTo = replacePage }: { goTo?: (url: string) => void }) {
  const places = usePlace();
  const page = useRef<HTMLElement>(null);
  useDialogHold(page);
  const { place, toList } = places;
  const link = place.kind === 'link' ? place.link.app : null;
  return (
    <HubProvider watched={link}>
      <main ref={page} className="mx-auto min-h-full max-w-[var(--cc-session-width,42rem)] p-3 [overflow-anchor:none] sm:p-4">
        {/* A session width of `none` would pull a row's name and button apart. */}
        <div className="@container mx-auto max-w-[45rem]">
          <Shown places={places} goTo={goTo} />
        </div>
        <ShareQuestion linked={link} onCancel={toList} />
        <Announcer only={place.kind === 'app' ? place.id : link} />
      </main>
    </HubProvider>
  );
}
