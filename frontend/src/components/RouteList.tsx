import { CopyButton } from '@/components/CopyButton';
import { ExternalLink } from '@/components/ExternalLink';
import { MainButton } from '@/components/MainButton';
import { useHub } from '@/hub';
import { hasButton } from '@/lib/appList';
import { isUp } from '@/lib/appView';
import { directLinkUrl } from '@/lib/directLink';
import { linksReady, mainAction } from '@/lib/mainAction';
import type { App } from '@/lib/types';

const ROW = 'flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-muted/50 px-3 py-2';
const MAIN = 'h-11 rounded-lg';

/** An app's links, each with its addresses. Until they can be opened, the app's one main button stands above them, if it has one. */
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
        const link = directLinkUrl(location.href, app.id, r.path);
        const name = several ? `Direct link to ${r.name}` : 'Direct link';
        const [primary, ...rest] = isUp(app.status) ? r.urls : [];
        return (
          <li key={`${r.name}\u0000${r.path}`} className={ROW}>
            <div className="flex min-w-0 flex-[1_1_8rem] flex-col gap-0.5">
              <span className="text-sm font-medium">{r.name}</span>
              <code className="font-mono text-xs text-muted-foreground">{r.path}</code>
              {!apart && cant}
            </div>
            {!apart && hasButton(app) && <MainButton app={app} action={mainAction(app, busy, r, location)} name={several ? r.name : undefined} className={MAIN} />}
            <div className="flex w-full flex-wrap items-center gap-x-3">
              {primary && <ExternalLink url={primary} className="font-mono text-sm text-primary hover:underline" />}
              {rest.map((u) => <ExternalLink key={u} url={u} className="font-mono text-xs text-muted-foreground hover:underline" />)}
              <span className="ml-auto flex items-center gap-2">
                <ExternalLink url={link} aria-label={name} title="Opens the app, and starts it first when it isn't running. Drag it to your bookmarks." className="text-sm text-primary hover:underline">Direct link</ExternalLink>
                <CopyButton value={link} label={`Copy ${name[0].toLowerCase()}${name.slice(1)}`} />
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
