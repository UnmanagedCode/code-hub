import { useCallback, useEffect, useState } from 'react';
import { Announcer } from '@/components/Announcer';
import { AppList } from '@/components/AppList';
import { Header } from '@/components/Header';
import { OpenPage } from '@/components/OpenPage';
import { Toolbar } from '@/components/Toolbar';
import { HubProvider, useHub } from '@/hub';
import { parseDirectLink } from '@/lib/directLink';
import type { SortKey } from '@/lib/types';

function Footer() {
  const { updatedAt } = useHub();
  return <footer className="pb-2 text-center text-xs text-muted-foreground">{updatedAt && `updated ${updatedAt.toLocaleTimeString()}`}</footer>;
}

const replacePage = (url: string) => location.replace(url);

/** `goTo` leaves the page for an app, keeping it out of the tab's history. */
export function App({ goTo = replacePage }: { goTo?: (url: string) => void }) {
  const [link, setLink] = useState(() => parseDirectLink(location.search));
  // Back, and code-conductor taking an open frame to another link.
  useEffect(() => {
    const onPop = () => setLink(parseDirectLink(location.search));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const toList = useCallback(() => {
    history.pushState(null, '', location.pathname);
    setLink(null);
  }, []);
  const [sort, setSort] = useState<SortKey>('edited');
  return (
    <HubProvider watched={link?.app}>
      {/* While a pinned card is moved, scroll anchoring would shift the page at every reorder. */}
      <main className="has-[[data-moving]]:[overflow-anchor:none] mx-auto flex min-h-full max-w-[var(--cc-session-width,42rem)] flex-col gap-3 p-3 sm:p-4">
        {link ? (
          <OpenPage key={JSON.stringify(link)} link={link} goTo={goTo} onLeave={toList} />
        ) : (
          <>
            <Header />
            <Toolbar sort={sort} onSort={setSort} />
            <div className="flex-1">
              <AppList sort={sort} />
            </div>
            <Footer />
          </>
        )}
        <Announcer key={link?.app ?? null} only={link?.app} />
      </main>
    </HubProvider>
  );
}
