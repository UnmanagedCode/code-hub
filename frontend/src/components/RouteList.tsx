import { CopyButton } from '@/components/CopyButton';
import { ExternalLink } from '@/components/ExternalLink';
import { MainButton } from '@/components/MainButton';
import { useHub } from '@/hub';
import { hasButton } from '@/lib/appList';
import { isUp } from '@/lib/appView';
import { directLinkUrl, shareLinkOf } from '@/lib/directLink';
import { linksReady, mainAction } from '@/lib/mainAction';
import type { App } from '@/lib/types';

const ROW = 'flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-muted/50 px-3 py-2';
const MAIN = 'h-11 rounded-lg';

/** An app's links, each with the address that this device opens, the share's link and a direct link. Until they can be opened, the app's one main button stands above them, if it has one. */
export function RouteList({ app }: { app: App }) {
  const busy = useHub().busy[app.id];
  const several = app.routes.length > 1;
  const action = mainAction(app, busy, app.routes[0], location);
  const apart = app.routes.length !== 1 && !(app.routes.length && linksReady(app, action));
  const cant = action.kind === 'share' && <span className="text-sm text-muted-foreground">This device can't reach the app yet.</span>;
  const waits = action.kind === 'wait' || action.kind === 'none';
  return (
    <ul className="flex flex-col gap-2" aria-label="Links">
      {apart && hasButton(app) && (
        <li className={ROW}>
          <span className="min-w-0 flex-[1_1_8rem] text-sm text-muted-foreground">
            {cant || (several && (waits ? 'The links can be opened in a moment.' : `Start makes all ${app.routes.length} links available.`))}
          </span>
          <MainButton app={app} action={action} className={MAIN} />
        </li>
      )}
      {app.routes.map((r) => {
        const own = mainAction(app, busy, r, location);
        // Only the address that opens here: the listing has every address of the machine, and none of the others is known to work.
        const address = app.here.direct === 'yes' && own.kind === 'open' ? own.url : null;
        const direct = directLinkUrl(location.href, app.id, r.path);
        const shared = isUp(app.status) || app.status === 'starting' ? shareLinkOf(app.tunnel, r) : null;
        const to = several ? ` to ${r.name}` : '';
        return (
          <li key={`${r.name}\u0000${r.path}`} className={ROW}>
            <div className="flex min-w-0 flex-[1_1_8rem] flex-col gap-0.5">
              <span className="text-sm font-medium">{r.name}</span>
              <code className="font-mono text-xs text-muted-foreground">{r.path}</code>
              {!apart && cant}
            </div>
            {!apart && hasButton(app) && <MainButton app={app} action={own} name={several ? r.name : undefined} className={MAIN} />}
            <div className="flex w-full flex-wrap items-center gap-x-3">
              {address && <ExternalLink url={address} className="font-mono text-sm text-primary hover:underline" />}
              <span className="ml-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
                {shared && <CopyButton value={shared} label={`Copy link${to}`} text="Copy link" />}
                <span className="flex items-center gap-2">
                  <ExternalLink url={direct} aria-label={`Direct link${to}`} title="Opens the app, and starts it first when it isn't running. Drag it to your bookmarks." className="text-sm text-primary hover:underline">Direct link</ExternalLink>
                  <CopyButton value={direct} label={`Copy direct link${to}`} />
                </span>
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
