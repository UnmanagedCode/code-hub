import { CopyButton } from '@/components/CopyButton';
import { ExternalLink } from '@/components/ExternalLink';
import { routeRows } from '@/lib/appView';
import { directLinkUrl } from '@/lib/directLink';
import type { App } from '@/lib/types';

export function RouteList({ app }: { app: App }) {
  const rows = routeRows(app);
  if (!rows) return null;
  return (
    <ul className="flex flex-col gap-2" aria-label="Routes">
      {rows.map((r) => {
        const link = directLinkUrl(location.href, app.id, r.path);
        const name = r.name === null ? 'Direct link' : `Direct link to ${r.name}`;
        return (
          <li key={`${r.name}\u0000${r.path}`} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-muted/50 px-3 py-2">
            <div className="flex min-w-0 flex-[1_1_12rem] flex-col gap-0.5">
              {r.name !== null && <span className="text-sm font-medium" title={r.path}>{r.name}</span>}
              {r.primary && <ExternalLink url={r.primary} className="truncate font-mono text-sm text-primary hover:underline" />}
              {r.rest.length > 0 && (
                <div className="flex flex-wrap gap-x-3 gap-y-0.5">
                  {r.rest.map((u) => (
                    <ExternalLink key={u} url={u} className="font-mono text-xs text-muted-foreground hover:underline" />
                  ))}
                </div>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <ExternalLink url={link} aria-label={name} title="Opens the app, and starts it first when it isn't running. Drag it to your bookmarks." className="text-sm text-primary hover:underline">Direct link</ExternalLink>
              <CopyButton value={link} label={`Copy ${name[0].toLowerCase()}${name.slice(1)}`} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
