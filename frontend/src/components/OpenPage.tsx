import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeftIcon } from 'lucide-react';
import { CopyButton } from '@/components/CopyButton';
import { ExternalLink } from '@/components/ExternalLink';
import { MainButton } from '@/components/MainButton';
import { StopButton } from '@/components/StopButton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { useHub } from '@/hub';
import { cardLabel, controlsFor, readinessNotice } from '@/lib/appView';
import { directLinkUrl, takeAutoStart, type DirectLink } from '@/lib/directLink';
import { ARRIVAL, linkedApp, linkedRoute, nextPast, openPageAction, openView } from '@/lib/openView';
import { useHold } from '@/lib/hold';
import { useElapsed } from '@/lib/useElapsed';
import type { App, Route } from '@/lib/types';

const TITLE = {
  loading: () => 'Loading…',
  offline: () => "Can't reach code-hub",
  unknownApp: () => 'No such app',
  unknownRoute: (name: string) => `${name} has no such page`,
  broken: (name: string) => `${name} can't be started`,
  stopped: (name: string) => `${name} is not running`,
  failed: (name: string) => `${name} did not start`,
  starting: (name: string) => `Starting ${name}`,
  slow: (name: string) => `${name} is taking a while`,
  running: (name: string) => `${name} is running`,
  go: (name: string) => `Opening ${name}`,
};

/** For a browser that the app's own address may not work in: its share, when it has one. */
function MayNotReach({ app, route }: { app: App; route: Route }) {
  const shared = app.tunnel && !app.tunnel.paused ? app.tunnel.links.find((l) => l.path === route.path) : undefined;
  return (
    <div className="flex flex-col gap-1">
      <p>This device may not reach it{shared ? ', except through its share:' : '.'}</p>
      {shared && <ExternalLink url={shared.openUrl} className="text-primary hover:underline">Open the shared link</ExternalLink>}
    </div>
  );
}

/** The routes an app has, for a link to one it hasn't. Held like the main button: each link can start the app. */
function RouteLinks({ id, routes }: { id: string; routes: Route[] }) {
  const tooSoon = useHold(JSON.stringify(routes.map((r) => r.path)));
  return (
    <ul className="flex flex-col gap-2">
      {routes.map((r) => (
        <li key={r.path}>
          <ExternalLink
            url={directLinkUrl(location.href, id, r.path)}
            className="text-primary hover:underline"
            onClick={(e) => { if (tooSoon(e)) e.preventDefault(); }}
          >
            {r.name}
          </ExternalLink>
        </li>
      ))}
    </ul>
  );
}

/** What went wrong is at a log's end. */
const showEnd = (el: HTMLElement | null) => { if (el) el.scrollTop = el.scrollHeight; };

/** A direct link's page: starts the app where it may, shows how that goes, and goes on to it. */
export function OpenPage({ link, goTo, onLeave }: { link: DirectLink; goTo: (url: string) => void; onLeave: () => void }) {
  const hub = useHub();
  const [mayStart] = useState(takeAutoStart);
  const [past, setPast] = useState(ARRIVAL);
  const apps = hub.data?.apps ?? null;
  const app = linkedApp(apps, link);
  const route = app && linkedRoute(app, link);
  const busy = hub.busy[link.app];
  const actionError = hub.actionError[link.app];
  const next = nextPast(past, app, busy);
  if (next !== past) setPast(next);

  const pageHost = location.hostname;
  const view = openView({
    link, apps, offline: !!hub.error, busy, actionError, past: next, mayStart, pageHost, framed: window.self !== window.top,
  });
  const seconds = useElapsed(app?.startingForMs ?? null, hub.updatedAt);

  // On every render: a tab opened in the background starts it once it is looked at, by a listing loaded then.
  useLayoutEffect(() => {
    if (view.kind === 'stopped' && view.start && !hub.fetching && document.visibilityState === 'visible') void hub.start(link.app);
  });

  const gone = useRef(false);
  const target = view.kind === 'go' ? view.url : null;
  useEffect(() => {
    if (!target || gone.current) return;
    gone.current = true;
    goTo(target);
  }, [target, goTo]);

  // A refused start of an app that is on its way or up after all: another tab was first.
  const moot = !!actionError && !busy && next.asked === 'start' && (view.kind === 'starting' || view.kind === 'slow' || view.kind === 'running' || view.kind === 'go');
  const { dismissError } = hub;
  useEffect(() => { if (moot) dismissError(link.app); }, [moot, dismissError, link.app]);

  // Stop loses the focus when it is disabled, and is gone once the app has stopped. Moved only when that is over: the
  // main button has just become Start then, so its hold drops a second Enter.
  const mainButton = useRef<HTMLElement>(null);
  const stopping = useRef(false);
  useEffect(() => {
    if (stopping.current && !busy && document.activeElement === document.body) mainButton.current?.focus({ preventScroll: true });
    stopping.current = busy === 'stop';
  }, [busy]);

  const name = app ? cardLabel(app) : link.app;
  const stop = app && controlsFor(app, !!busy).stop;
  const body = (): ReactNode => {
    switch (view.kind) {
      case 'loading':
        return null;
      case 'offline':
        return <p>This page keeps trying.</p>;
      case 'unknownApp':
        return <p>code-hub has no app <code className="font-mono text-sm">{link.app}</code>. It may have been renamed or removed.</p>;
      case 'unknownRoute':
        return (
          <>
            <p>It declares no route <code className="font-mono text-sm">{link.route}</code>. Its routes:</p>
            <RouteLinks id={link.app} routes={view.routes} />
          </>
        );
      case 'broken':
        return <Alert variant="destructive"><AlertDescription className="wrap-anywhere">{view.reason}</AlertDescription></Alert>;
      case 'stopped':
        return view.midway ? <p>It was stopped before it was ready.</p> : null;
      case 'failed':
        return (
          <>
            <Alert variant="destructive"><AlertDescription className="wrap-anywhere">{view.reason}</AlertDescription></Alert>
            {view.log && <pre key={view.log} ref={showEnd} aria-label="Log" className="max-h-80 overflow-auto rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap">{view.log}</pre>}
          </>
        );
      case 'starting':
        return (
          <>
            <p className="tabular-nums">{seconds === null ? 'Starting' : `Starting, ${seconds} s`}</p>
            <p className="text-muted-foreground">You can close this tab. The app keeps starting.</p>
          </>
        );
      case 'slow':
        return (
          <>
            <Alert variant="warning"><AlertDescription className="wrap-anywhere">{readinessNotice(app!)}</AlertDescription></Alert>
            {!view.reachable && <MayNotReach app={app!} route={route!} />}
          </>
        );
      case 'running':
        return view.reachable ? null : <MayNotReach app={app!} route={route!} />;
      case 'go':
        return null;
    }
  };
  const controls = view.kind !== 'offline' && view.kind !== 'broken' && app && route;
  return (
    <section aria-labelledby="open-title" className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-4 pt-4 wrap-anywhere">
      <Button variant="ghost" size="sm" className="-ml-2.5 w-fit" onClick={onLeave}>
        <ArrowLeftIcon aria-hidden />
        All apps
      </Button>
      <h1 id="open-title" className="text-xl font-semibold">{TITLE[view.kind](name)}</h1>
      {app && route && app.routes.length > 1 && <p className="text-muted-foreground">{route.name}</p>}
      {body()}
      {actionError && next.asked === 'stop' && (
        <Alert variant="destructive"><AlertDescription className="wrap-anywhere">{actionError}</AlertDescription></Alert>
      )}
      {controls && (
        <div className="flex flex-wrap gap-3">
          <MainButton
            app={app}
            action={openPageAction(app, route, busy, pageHost)}
            label={view.kind === 'failed' ? 'Try again' : view.kind === 'slow' ? 'Open anyway' : undefined}
            className="h-11 w-36"
            current={mainButton}
          />
          {stop && (view.kind === 'starting' || view.kind === 'slow') && <StopButton app={app} disabled={stop.disabled} className="h-11 px-4" />}
          {view.kind === 'failed' && view.log && <CopyButton value={view.log} label="Copy log" text="Copy log" className="h-11 px-4" />}
        </div>
      )}
    </section>
  );
}
