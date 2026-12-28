import { ChevronDownIcon, LinkIcon } from 'lucide-react';
import { CopyButton } from '@/components/CopyButton';
import { ExternalLink } from '@/components/ExternalLink';
import { MainButton } from '@/components/MainButton';
import { Button } from '@/components/ui/button';
import { BUTTON } from '@/components/PageSection';
import { useHub } from '@/hub';
import { hasButton } from '@/lib/appList';
import { isUp } from '@/lib/appView';
import { directLinkUrl, shareLinkOf } from '@/lib/directLink';
import { linksReady, mainAction } from '@/lib/mainAction';
import { safeHref } from '@/lib/safeHref';
import type { App } from '@/lib/types';

const LIST = 'flex flex-col divide-y rounded-md bg-muted/50 px-3';
const ROW = 'flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5';
const MAIN = 'h-11 rounded-lg';
const NOTE = 'text-[0.8125rem] text-muted-foreground';
const MONO = 'font-mono text-xs text-muted-foreground';

const linkOf = (app: App, route: App['routes'][number]) => (isUp(app.status) || app.status === 'starting' ? shareLinkOf(app.tunnel, route) : null);

/** Beside the heading of several links: what the chain icon in their rows does. The icon's own name tells a screen reader. */
export function ChainLegend({ app }: { app: App }) {
  if (app.routes.length < 2 || !linkOf(app, app.routes[0])) return null;
  return <span aria-hidden className={`flex items-baseline gap-1.5 ${NOTE}`}><LinkIcon className="size-4 self-center" />copies the share link</span>;
}

/**
 * An app's links: each one's name and path, the main button and, while it is shared, a copy of the share's link. The address
 * that this device opens stands above several, which have it in common, and with a single one in the path's stead. The direct
 * links of several are folded away, so that the rows stay low. Until they can be opened, the app's one main button stands
 * above them, if it has one.
 */
export function RouteList({ app }: { app: App }) {
  const hub = useHub();
  const busy = hub.busy[app.id];
  const several = app.routes.length > 1;
  const action = mainAction(app, busy, app.routes[0], location);
  const apart = app.routes.length !== 1 && !(app.routes.length && linksReady(app, action));
  const cant = action.kind === 'share' && <span className={NOTE}>This device can't reach the app yet.</span>;
  const waits = action.kind === 'wait' || action.kind === 'none';
  // Only the address that opens here: the listing has every address of the machine, and none of the others is known to work.
  const address = app.here.direct === 'yes' && action.kind === 'open' ? safeHref(action.url) : null;
  const direct = !several || !!hub.directLinks[app.id];
  return (
    <>
      {several && address && <p className={MONO}>{new URL(address).origin}</p>}
      <ul className={LIST} aria-label="Links">
        {apart && hasButton(app) && (
          <li className={ROW}>
            <span className={`min-w-0 flex-[1_1_8rem] ${NOTE}`}>
              {cant || (several && (waits ? 'The links can be opened in a moment.' : `Start makes all ${app.routes.length} links available.`))}
            </span>
            <MainButton app={app} action={action} className={MAIN} />
          </li>
        )}
        {app.routes.map((r) => {
          const shared = linkOf(app, r);
          const to = several ? ` to ${r.name}` : '';
          return (
            <li key={`${r.name}\u0000${r.path}`} className={ROW}>
              <div className="flex min-w-0 flex-[1_1_7rem] flex-col">
                <span className="text-sm leading-tight font-medium">{r.name}</span>
                <code className={MONO}>{(!several && address) || r.path}</code>
                {!apart && cant}
              </div>
              {(shared || (!apart && hasButton(app))) && (
                <div className="flex flex-wrap items-center gap-2">
                  {!apart && hasButton(app) && <MainButton app={app} action={mainAction(app, busy, r, location)} name={several ? r.name : undefined} className={MAIN} />}
                  {several && shared && <CopyButton value={shared} label={`Copy share link${to}`} text="Copy share link" icon={<LinkIcon aria-hidden />} className="w-[44px] min-w-0 p-0" />}
                </div>
              )}
              {direct && (
                <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-1">
                  {!several && shared && <CopyButton value={shared} label="Copy share link" text="Copy share link" className={`${BUTTON} px-3`} />}
                  <ExternalLink url={directLinkUrl(location.href, app.id, r.path)} aria-label={`Direct link${to}`} title="Opens the app, and starts it first when it isn't running. Drag it to your bookmarks." className="text-sm text-primary hover:underline">Direct link</ExternalLink>
                  <CopyButton value={directLinkUrl(location.href, app.id, r.path)} label={`Copy direct link${to}`} text="Copy direct link" className={`${BUTTON} px-3`} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {several && (
        <Button variant="ghost" className={`${BUTTON} -ml-2 self-start px-2`} aria-expanded={direct} onClick={() => hub.toggleDirectLinks(app.id)}>
          Direct links
          <ChevronDownIcon className={direct ? 'rotate-180' : undefined} aria-hidden />
        </Button>
      )}
    </>
  );
}
