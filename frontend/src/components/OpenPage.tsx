import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeftIcon } from 'lucide-react';
import { ExternalLink } from '@/components/ExternalLink';
import { LinkNote } from '@/components/LinkNote';
import { LogView } from '@/components/LogView';
import { MainButton } from '@/components/MainButton';
import { StopButton } from '@/components/StopButton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { useHub } from '@/hub';
import { appLabel, controlsFor, readinessNotice } from '@/lib/appView';
import { directLinkUrl, takeAutoStart, type DirectLink } from '@/lib/directLink';
import { useHold } from '@/lib/hold';
import { mainAction } from '@/lib/mainAction';
import { ARRIVAL, linkedApp, linkedRoute, nextPast, openView } from '@/lib/openView';
import { useElapsed } from '@/lib/useElapsed';
import type { Route } from '@/lib/types';

const TITLE = {
  loading: () => 'Loading…',
  offline: () => "Can't reach code-hub",
  unknownApp: () => 'No such app',
  unknownRoute: (name: string) => `${name} has no such page`,
  broken: (name: string) => `${name} can't be started`,
  stopped: (name: string) => `${name} is not running`,
  failed: (name: string) => `${name} did not start`,
  starting: (name: string) => `Starting ${name}`,
  linking: (name: string) => `Making the link for ${name}`,
  noLink: (name: string) => `${name} has no link yet`,
  slow: (name: string) => `${name} is taking a while`,
  running: (name: string) => `${name} is running`,
  go: (name: string) => `Opening ${name}`,
};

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

/** A direct link's page: starts or shares the app where it may, shows how that goes, and goes on to it. */
export function OpenPage({ link, goTo, onLeave }: { link: DirectLink; goTo: (url: string) => void; onLeave: () => void }) {
  const hub = useHub();
  const [mayStart] = useState(takeAutoStart);
  const [past, setPast] = useState(ARRIVAL);
  const apps = hub.data?.apps ?? null;
  const app = linkedApp(apps, link);
  const route = app && linkedRoute(app, link);
  const busy = hub.busy[link.app];
  const actionError = hub.actionError[link.app]?.text;
  const next = nextPast(past, app, busy);
  if (next !== past) setPast(next);

  const view = openView({
    link, apps, offline: !!hub.error, busy, actionError, past: next, mayStart, page: location, framed: window.self !== window.top,
  });
  const seconds = useElapsed(app?.startingForMs ?? null, hub.updatedAt);

  // On every render: a tab opened in the background starts it once it is looked at, by a listing loaded then.
  useLayoutEffect(() => {
    const act = (view.kind === 'stopped' && view.start) || (view.kind === 'running' && view.share);
    if (!act || hub.fetching || document.visibilityState !== 'visible') return;
    setPast({ ...next, arrival: false }); // it may only ask, which leaves no other trace
    void hub.press(link.app, null);
  });

  const gone = useRef(false);
  const target = view.kind === 'go' ? view.url : null;
  useEffect(() => {
    if (!target || gone.current) return;
    gone.current = true;
    goTo(target);
  }, [target, goTo]);

  // Stop loses the focus when it is disabled, and is gone once the app has stopped. Moved only when that is over: the
  // main button has just become Start then, so its hold drops a second Enter.
  const mainButton = useRef<HTMLElement>(null);
  const stopping = useRef(false);
  useEffect(() => {
    if (stopping.current && !busy && document.activeElement === document.body) mainButton.current?.focus({ preventScroll: true });
    stopping.current = busy === 'stop';
  }, [busy]);

  const name = app ? appLabel(app) : link.app;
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
            {view.log && <LogView log={view.log} />}
          </>
        );
      case 'starting':
        return (
          <>
            <p className="tabular-nums">{seconds === null ? 'Starting' : `Starting, ${seconds} s`}</p>
            <p className="text-muted-foreground">You can close this tab. The app keeps starting.</p>
          </>
        );
      case 'linking':
        return <p className="text-muted-foreground">You can close this tab. code-hub goes on.</p>;
      case 'noLink':
        return <Alert variant="destructive"><AlertDescription className="wrap-anywhere">No link: {view.reason}</AlertDescription></Alert>;
      case 'slow':
        return (
          <>
            <Alert variant="warning"><AlertDescription className="wrap-anywhere">{readinessNotice(app!)}</AlertDescription></Alert>
            {view.unreached && <p>This device can't reach the app yet.</p>}
          </>
        );
      case 'running':
        return view.unreached ? <p>This device can't reach the app yet.</p> : null;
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
      {controls && <LinkNote app={app} />}
      {controls && (
        <div className="flex flex-wrap gap-3">
          <MainButton
            app={app}
            action={mainAction(app, busy, route, location)}
            label={view.kind === 'failed' || view.kind === 'noLink' ? 'Try again' : view.kind === 'slow' && !view.unreached ? 'Open anyway' : undefined}
            className="h-11 w-36"
            current={mainButton}
          />
          {view.kind === 'noLink' && <Button variant="outline" className="h-11 px-4" onClick={() => hub.ask(link.app, 'now', null)}>Share another way</Button>}
          {stop && (view.kind === 'starting' || view.kind === 'slow') && <StopButton app={app} disabled={stop.disabled} className="h-11 px-4" />}
        </div>
      )}
    </section>
  );
}
