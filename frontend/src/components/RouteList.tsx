import { LinkMenu } from '@/components/LinkMenu';
import { MainButton } from '@/components/MainButton';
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

/**
 * An app's links: each one's name and path, the main button and the menu with the addresses that can be copied. The address
 * that this device opens stands above several, which have it in common, and with a single one in the path's stead. Until they
 * can be opened, the app's one main button stands above them, if it has one.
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
          // The always-on app never needs starting, which is what a direct link is for.
          const direct = app.alwaysOn ? null : directLinkUrl(location.href, app.id, r.path);
          const main = !apart && hasButton(app);
          return (
            <li key={`${r.name}\u0000${r.path}`} className={ROW}>
              <div className="flex min-w-0 flex-[1_1_7rem] flex-col">
                <span className="text-sm leading-tight font-medium">{r.name}</span>
                <code className={MONO}>{(!several && address) || r.path}</code>
                {!apart && cant}
              </div>
              {(main || direct || shared) && (
                <div className="ml-auto flex items-center gap-1">
                  {main && <MainButton app={app} action={mainAction(app, busy, r, location)} name={several ? r.name : undefined} className={MAIN} />}
                  {(direct || shared) && <LinkMenu name={r.name} direct={direct} share={shared} />}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
