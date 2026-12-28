import type { ReactNode } from 'react';
import { ArrowLeftIcon, GitBranchIcon, PinIcon, XIcon } from 'lucide-react';
import { NoListing, ROWS } from '@/components/AppList';
import { AppStatus, StatusDot } from '@/components/AppStatus';
import { FootNotices } from '@/components/FootNotices';
import { LinkNote } from '@/components/LinkNote';
import { LogView } from '@/components/LogView';
import { RestartButton } from '@/components/RestartButton';
import { RouteList } from '@/components/RouteList';
import { SettingsDialog } from '@/components/SettingsDialog';
import { SharePanel } from '@/components/SharePanel';
import { StopButton } from '@/components/StopButton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useHub } from '@/hub';
import { rowTitle } from '@/lib/appList';
import { appLabel, controlsFor, failure, isUp, metaItems, readinessNotice, type MetaItem } from '@/lib/appView';
import { mainAction } from '@/lib/mainAction';
import { canPin } from '@/lib/pins';
import { WAY_NAME } from '@/lib/shareQuestion';
import { sharePanelView } from '@/lib/shareState';
import type { App } from '@/lib/types';

const BUTTON = 'h-11 px-4';

function Meta({ item }: { item: MetaItem }) {
  switch (item.kind) {
    case 'branch':
      return <Badge variant="info" className="max-w-full shrink rounded-md font-mono whitespace-normal [&>svg]:shrink-0"><GitBranchIcon aria-hidden />{item.text}</Badge>;
    case 'alwaysOn':
      return <Badge variant="secondary">{item.text}</Badge>;
    case 'sourceMissing':
      return <Badge variant="destructive">{item.text}</Badge>;
    case 'id':
    case 'sha':
      return <span className="font-mono">{item.text}</span>;
    case 'edited':
      return <span title={item.title}>{item.text}</span>;
  }
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

const Trouble = ({ children }: { children: ReactNode }) => <Alert variant="destructive"><AlertDescription>{children}</AlertDescription></Alert>;

/** What is wrong with the app, or worth knowing about it, and what can be done there and then. */
function Notices({ app }: { app: App }) {
  const hub = useHub();
  const failed = failure(app);
  const slow = readinessNotice(app);
  const error = hub.actionError[app.id];
  const gone = app.sourceMissing && !isUp(app.status) && app.status !== 'starting';
  const restart = controlsFor(app, !!hub.busy[app.id]).restart;
  return (
    <>
      {(gone || failed) && <Trouble>{gone && <p>Its source was removed.</p>}{failed && <p>{failed.reason}</p>}</Trouble>}
      {failed?.log && <LogView log={failed.log} />}
      {slow && <Alert variant="warning"><AlertDescription>{slow}</AlertDescription></Alert>}
      {app.manifestError && <Trouble>{app.manifestError}</Trouble>}
      {app.autoStartError && <Trouble>Auto-start failed: {app.autoStartError}</Trouble>}
      {error && (
        <Alert variant="destructive" className="pr-14">
          <AlertDescription>{error.text}</AlertDescription>
          <Button variant="ghost" className="absolute top-0.5 right-0.5 size-11 p-0" aria-label="Dismiss error" onClick={() => hub.dismissError(app.id)}>
            <XIcon aria-hidden />
          </Button>
        </Alert>
      )}
      {app.outOfDate && isUp(app.status) && (
        <Alert variant="warning">
          <AlertDescription>
            <p>Running an older commit</p>
            {restart && <RestartButton app={app} disabled={restart.disabled} label="Restart to update" className={BUTTON} />}
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}

/** The project's main checkout and its worktrees, each leading to its own page. */
function Versions({ app, onOpen }: { app: App; onOpen: (id: string) => void }) {
  const same = useHub().data!.apps.filter((a) => a.project === app.project);
  if (same.length < 2) return null;
  const versions = [...same.filter((a) => !a.isWorktree), ...same.filter((a) => a.isWorktree)];
  return (
    <Section title="Versions">
      <div className={ROWS}>
        {versions.map((v) => (
          <button
            key={v.id}
            type="button"
            aria-current={v.id === app.id ? 'page' : undefined}
            onClick={() => onOpen(v.id)}
            className="grid min-h-[58px] w-full grid-cols-[10px_minmax(0,1fr)] content-center items-center gap-x-2.5 border-t px-3.5 py-2 text-left outline-none first:border-t-0 hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:ring-inset aria-[current]:bg-accent"
          >
            <StatusDot app={v} />
            <span className="font-semibold">{v.isWorktree ? rowTitle(v) : 'Main checkout'}<span className="sr-only">, </span></span>
            <span className="col-start-2 text-[13px] text-muted-foreground tabular-nums"><AppStatus app={v} /></span>
          </button>
        ))}
      </div>
    </Section>
  );
}

/** The share, and how devices that can't reach the app open it. */
function Share({ app }: { app: App }) {
  const hub = useHub();
  const c = controlsFor(app, !!hub.busy[app.id]).share;
  const view = sharePanelView(hub.share[app.id], app, !!hub.credEdit[app.id], hub.data!.environment);
  const { direct, linkError, openVia } = app.here;
  const failed = isUp(app.status) && direct === 'no' && linkError;
  // The main button is a Share of its own then.
  const main = mainAction(app, hub.busy[app.id], app.routes[0], location);
  if (app.alwaysOn && !c && view.view === 'none') return null;
  return (
    <Section title="Share">
      {c && <Button variant="outline" className={`${BUTTON} w-fit`} disabled={c.disabled} onClick={() => hub.chooseShare(app.id)}>{main.kind === 'share' ? 'Share options' : 'Share'}</Button>}
      <SharePanel app={app} view={view} />
      {failed && (
        <>
          {view.view !== 'autoFailed' && <Trouble>No link: {linkError}</Trouble>}
          <Button variant="outline" className={`${BUTTON} w-fit`} onClick={() => hub.ask(app.id, 'now')}>Share another way</Button>
        </>
      )}
      {!app.alwaysOn && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 text-sm">
          <p className="min-w-0 flex-[1_1_12rem] text-muted-foreground">Devices that can't reach it: {openVia ? WAY_NAME[openVia.mode] : 'asks the first time'}, for the whole project</p>
          <Button variant="outline" className={BUTTON} aria-label="Change how other devices open it" onClick={() => hub.ask(app.id, 'project')}>Change</Button>
        </div>
      )}
    </Section>
  );
}

function Details({ app, onOpen }: { app: App; onOpen: (id: string) => void }) {
  const hub = useHub();
  const c = controlsFor(app, !!hub.busy[app.id]);
  return (
    <>
      <Notices app={app} />
      <Section title={app.routes.length > 1 ? 'Links' : 'Link'}><LinkNote app={app} /><RouteList app={app} /></Section>
      <Share app={app} />
      <Versions app={app} onOpen={onOpen} />
      <div className="flex flex-wrap items-center gap-2">
        {c.restart && <RestartButton app={app} disabled={c.restart.disabled} className={BUTTON} />}
        {c.stop && <StopButton app={app} disabled={c.stop.disabled} className={BUTTON} />}
        <SettingsDialog app={app} />
      </div>
    </>
  );
}

function PinButton({ app }: { app: App }) {
  const hub = useHub();
  const pinned = hub.data!.pins.includes(app.id);
  const busy = !!hub.busy[app.id];
  return (
    // `aria-disabled`, never `disabled`, which would drop the focus.
    <Button
      variant="ghost"
      className={`${BUTTON} aria-disabled:cursor-default aria-disabled:opacity-50`}
      aria-disabled={busy || undefined}
      onClick={() => { if (!busy) void (pinned ? hub.unpin : hub.pin)(app.id); }}
    >
      <PinIcon className={pinned ? 'fill-current' : undefined} aria-hidden />
      {pinned ? 'Unpin' : 'Pin'}
    </Button>
  );
}

/** An app's own page: everything there is to see and do about it. */
export function AppPage({ id, onOpen, onBack }: { id: string; onOpen: (id: string) => void; onBack: () => void }) {
  const hub = useHub();
  const app = hub.data?.apps.find((a) => a.id === id);
  return (
    // The scroll margin keeps the bar off a control that the focus scrolls to.
    <article data-still={`app:${id}`} aria-label={app && appLabel(app)} className="flex flex-col gap-4 wrap-anywhere [&_:is(a,button,input,select,pre)]:scroll-mt-16">
      <div className="sticky top-0 z-20 -mx-1 flex items-center justify-between gap-2 border-b bg-background py-1">
        <Button variant="ghost" className="h-11 px-2" onClick={onBack}>
          <ArrowLeftIcon aria-hidden />
          Back to list
        </Button>
        {app && canPin(app) && <PinButton app={app} />}
      </div>
      <div className="flex flex-col gap-1">
        <h1 tabIndex={-1} className="text-xl font-semibold outline-none">
          {app ? app.name : hub.data ? 'No such app' : id}
          {app?.isWorktree && <span className="sr-only">, {app.branch ?? app.id}</span>}
        </h1>
        {app && (
          <>
            <div className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground tabular-nums">
              <StatusDot app={app} />
              <span><AppStatus app={app} brief /></span>
              {app.port ? <span className="font-mono text-xs">:{app.port}</span> : null}
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {metaItems(app, Date.now()).map((item) => <Meta key={item.kind} item={item} />)}
            </div>
          </>
        )}
      </div>
      {!hub.data && <NoListing />}
      {hub.data && !app && <p>code-hub has no app <code className="font-mono text-sm">{id}</code>. It may have been renamed or removed.</p>}
      {app && <Details key={app.id} app={app} onOpen={onOpen} />}
      <FootNotices />
    </article>
  );
}
