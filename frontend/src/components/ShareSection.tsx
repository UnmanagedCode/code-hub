import { useId, useState, type ReactNode } from 'react';
import { LoaderCircleIcon } from 'lucide-react';
import { CopyButton } from '@/components/CopyButton';
import { CredEditForm } from '@/components/CredEditForm';
import { ExternalLink } from '@/components/ExternalLink';
import { LinkMenu } from '@/components/LinkMenu';
import { LinkRow, LINKS, MAIN, MONO } from '@/components/LinkRow';
import { OpenLink } from '@/components/MainButton';
import { BUTTON, Section, useEditFocus, Trouble } from '@/components/PageSection';
import { QrDialog } from '@/components/QrDialog';
import { WayButton } from '@/components/WayButton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { useHub } from '@/hub';
import { appLabel, canStart, isUp } from '@/lib/appView';
import { funnelPortChoices } from '@/lib/funnelPorts';
import { offersRelaySetup } from '@/lib/relaySetup';
import { shareFacts, WAY_NAME, wayText } from '@/lib/shareQuestion';
import { credRowValues, pickLink, qrImageSrc, shareChooserModes, sharePanelView, type PanelLink, type SharePanelView } from '@/lib/shareState';
import type { App, ShareKind } from '@/lib/types';

const NOTE = 'text-[0.8125rem] text-muted-foreground';
/** In the order of the question that a device's first Start or Share asks. */
const WAYS: ShareKind[] = ['tailscale', 'tunnel', 'lan'];

/** The ways to share an app that is up. Each shares at once, but Tailscale, which unfolds its Funnel ports to choose from. */
function Ways({ app, busy }: { app: App; busy: boolean }) {
  const hub = useHub();
  const ids = useId();
  const { cloudflaredAvailable, tailscaleAvailable, funnelPorts } = hub.data!;
  const modes = shareChooserModes(cloudflaredAvailable, tailscaleAvailable, funnelPorts, app.id);
  const state = hub.share[app.id];
  const unfolded = typeof state === 'object' && 'funnel' in state;
  return (
    <div className="flex flex-col gap-2" role="group" aria-label="Share with">
      {WAYS.map((mode) => {
        const problem = modes.find((m) => m.mode === mode)!.disabledReason;
        const ports = mode === 'tailscale' && unfolded && !problem ? funnelPortChoices(funnelPorts, app.id) : null;
        return (
          <div key={mode} className="flex flex-col gap-2">
            <WayButton
              {...wayText(mode)}
              problem={problem}
              off={busy || !!problem}
              aria-expanded={mode === 'tailscale' && !problem ? !!ports : undefined}
              onPick={() => (mode === 'tailscale' ? hub.toggleFunnelPorts(app.id) : void hub.doShare(app.id, mode))}
            />
            {ports && (
              <div className="flex flex-col gap-1.5 pl-3.5">
                <p id={`${ids}-ports`} className={NOTE}>Share on which Funnel port?</p>
                <div className="flex flex-wrap gap-2" role="group" aria-labelledby={`${ids}-ports`}>
                  {ports.map((p) => {
                    const off = busy || !!p.disabledReason;
                    return (
                      <Button
                        key={p.port}
                        variant="outline"
                        className={`${BUTTON} aria-disabled:cursor-default aria-disabled:opacity-50`}
                        aria-disabled={off || undefined}
                        aria-describedby={p.disabledReason ? `${ids}-port-${p.port}` : undefined}
                        onClick={() => { if (!off) void hub.doShare(app.id, 'tailscale', p.port); }}
                      >
                        {p.label}
                      </Button>
                    );
                  })}
                </div>
                {ports.filter((p) => p.disabledReason).map((p) => (
                  <p key={p.port} id={`${ids}-port-${p.port}`} className={NOTE}>{p.label} {p.disabledReason}</p>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

const Waiting = ({ children }: { children: string }) => (
  <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
    <LoaderCircleIcon className="size-4 animate-spin" aria-hidden />
    {children}
  </p>
);

function StopSharing({ app }: { app: App }) {
  const hub = useHub();
  const busy = !!hub.busy[app.id];
  return (
    <Button
      variant="destructive"
      className={`${BUTTON} aria-disabled:cursor-default aria-disabled:opacity-50`}
      aria-disabled={busy || undefined}
      onClick={() => { if (!busy) void hub.unshare(app.id); }}
    >
      {hub.busy[app.id] === 'unshare' && <LoaderCircleIcon className="animate-spin" aria-hidden />}
      Stop sharing
    </Button>
  );
}

/** Which route's link the share shows, each name in full. */
function RouteChoice({ links, chosen, onChoose }: { links: PanelLink[]; chosen: string; onChoose: (key: string) => void }) {
  const ids = useId();
  return (
    <div role="radiogroup" aria-labelledby={ids} className="flex flex-col">
      <span id={ids} className={NOTE}>The link and the QR code open</span>
      {links.map((l) => (
        <label key={l.key} className="flex cursor-pointer items-center gap-2.5 py-1.5 text-sm">
          <input type="radio" name={ids} checked={l.key === chosen} onChange={() => onChoose(l.key)} className="size-4 shrink-0 accent-primary" />
          <span className="flex min-w-0 flex-col">
            <span className="font-medium">{l.name}</span>{' '}
            <code className="font-mono text-xs text-muted-foreground">{l.path}</code>
          </span>
        </label>
      ))}
    </div>
  );
}

function Notice({ notice, children }: { notice: { level: 'warn' | 'note'; text: string }; children?: ReactNode }) {
  return notice.level === 'warn'
    ? <Alert variant="warning"><AlertDescription>{notice.text}{children}</AlertDescription></Alert>
    : <p className={NOTE}>{notice.text}</p>;
}

function CredRow({ label, value, display }: { label: string; value: string; display: string }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="min-w-10 shrink-0 text-xs text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-[1_1_4rem] font-mono text-sm">{display}</span>
      <CopyButton value={value} label={`Copy ${label}`} />
    </div>
  );
}

const PANEL = 'flex flex-col gap-3 rounded-md border bg-muted/30 p-3';

function LiveShare({ app, view: v }: { app: App; view: Extract<SharePanelView, { view: 'active' }> }) {
  const hub = useHub();
  const [qrOpen, setQrOpen] = useState(false);
  const draft = hub.credEdit[app.id];
  const { shared, kind, links } = v;
  const edit = useEditFocus(!!draft, (part) => part.querySelector('form :is(input, [role=checkbox])'));
  const link = pickLink(links, hub.shareRoute[app.id]);
  const qrSrc = qrImageSrc(link.qrSvg);
  const pass = credRowValues(shared);
  const facts = shareFacts(app, shared);
  return (
    <section className={PANEL} aria-label="Share">
      <div className="flex flex-col gap-0.5">
        <p className="text-sm font-semibold">{facts.who}</p>
        <p className={NOTE}>{facts.address}{facts.link && ` ${facts.link}`}</p>
      </div>
      {links.length > 1 && <RouteChoice links={links} chosen={link.key} onChoose={(key) => hub.chooseShareRoute(app.id, key)} />}
      {qrSrc && (
        <>
          <button
            type="button"
            aria-label="Enlarge QR code"
            className="w-fit rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
            onClick={() => setQrOpen(true)}
          >
            <img src={qrSrc} alt="" className="size-28 rounded-md" />
          </button>
          <QrDialog open={qrOpen} onOpenChange={setQrOpen} src={qrSrc} app={appLabel(app)} route={links.length > 1 ? link.name : null} url={link.url} openUrl={link.openUrl} />
        </>
      )}
      <ul className={LINKS}>
        <LinkRow
          actions={(
            <>
              <OpenLink url={link.openUrl} className={MAIN} />
              <LinkMenu name={`${link.name} share link`} direct={null} share={link.openUrl} />
            </>
          )}
        >
          <code className={`${MONO} break-all`}>{link.url}</code>
        </LinkRow>
      </ul>
      <p className={NOTE}>{v.credNote}</p>
      {v.pausedNotice && <p className={NOTE}>{v.pausedNotice}</p>}
      {v.fixedPortNotice && <Notice notice={v.fixedPortNotice} />}
      {v.reachNotice && (
        <Notice notice={v.reachNotice}>
          {v.reachNotice.level === 'warn' && offersRelaySetup(hub.data!.environment) && (
            <Button type="button" variant="outline" className={`${BUTTON} mt-1 text-foreground`} onClick={hub.openRelaySetup}>Set up the host relay</Button>
          )}
        </Notice>
      )}
      {link.extraUrls.length > 0 && (
        <div className="flex flex-wrap gap-x-3 gap-y-0.5">
          {link.extraUrls.map((u) => (
            <ExternalLink key={u} url={u} className="font-mono text-xs text-muted-foreground hover:underline" />
          ))}
        </div>
      )}
      {v.showCreds && (draft ? (
        <CredEditForm app={app} shared={shared} kind={kind} draft={draft} />
      ) : (
        <div className="flex flex-col gap-1.5">
          <CredRow label="user" value={shared.username ?? ''} display={shared.username ?? ''} />
          <CredRow label="pass" value={pass.copy ?? ''} display={pass.display ?? ''} />
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        {v.canEdit && !draft && (
          <Button ref={edit} variant="outline" className={BUTTON} onClick={() => hub.beginEdit(app.id, shared, kind)}>Edit</Button>
        )}
        <StopSharing app={app} />
      </div>
    </section>
  );
}

/** The share, or the ways to make one. */
function Shown({ app, view: v }: { app: App; view: SharePanelView }) {
  const hub = useHub();
  switch (v.view) {
    case 'loading':
      return <Waiting>Sharing…</Waiting>;
    case 'autoPending':
      return <Waiting>Making the link…</Waiting>;
    case 'paused':
      return (
        <section className={PANEL} aria-label="Share">
          <span className="font-mono text-sm break-all">{v.url}</span>
          <p className={NOTE}>
            Not running, so visitors see a 'not running' page.{v.startResumes && ' Start brings the same link back.'}
          </p>
          <div><StopSharing app={app} /></div>
        </section>
      );
    case 'active':
      return <LiveShare app={app} view={v} />;
    case 'none':
    case 'error':
    case 'autoFailed':
      if (isUp(app.status)) return <Ways app={app} busy={!!hub.busy[app.id]} />;
      if (app.status === 'starting') return <p className={NOTE}>You can share it once it is up.</p>;
      return canStart(app) ? <p className={NOTE}>Start it to share it.</p> : null;
  }
}

/** Who else can open the app: its share or the ways to make one, and how devices that can't reach it open it. */
export function ShareSection({ app }: { app: App }) {
  const hub = useHub();
  const viewOf = (state: typeof hub.share[string] | undefined) => sharePanelView(state, app, !!hub.credEdit[app.id], hub.data!.environment);
  const view = viewOf(hub.share[app.id]);
  const { direct, linkError, openVia } = app.here;
  const failed = isUp(app.status) && direct === 'no' && linkError;
  return (
    <Section title="On other devices">
      {view.view === 'error' && <Trouble>{view.error}</Trouble>}
      {view.view === 'autoFailed' && <Trouble>Sharing failed: {view.error}</Trouble>}
      {/* A share that failed while the app has another one: that one stays at hand, and no way to replace it unasked. */}
      <Shown app={app} view={view.view === 'error' && app.tunnel ? viewOf(undefined) : view} />
      {failed && (
        <>
          {view.view !== 'autoFailed' && <Trouble>No link: {linkError}</Trouble>}
          <Button variant="outline" className={`${BUTTON} w-fit`} onClick={() => hub.ask(app.id, 'now', 'page')}>Share another way</Button>
        </>
      )}
      {!app.alwaysOn && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 text-sm">
          <p className="min-w-0 flex-[1_1_12rem] text-muted-foreground">Devices that can't reach it: {openVia ? WAY_NAME[openVia.mode] : 'asks the first time'}, for the whole project</p>
          <Button variant="outline" className={BUTTON} aria-label="Change how other devices open it" onClick={() => hub.ask(app.id, 'project', 'page')}>Change</Button>
        </div>
      )}
    </Section>
  );
}
