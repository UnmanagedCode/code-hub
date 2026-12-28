import { AppStatus, StatusDot } from '@/components/AppStatus';
import { MainButton } from '@/components/MainButton';
import { Button } from '@/components/ui/button';
import { useHub } from '@/hub';
import { hasButton, linksShown, rowNotes, rowTitle } from '@/lib/appList';
import { appLabel } from '@/lib/appView';
import { linksReady, mainAction } from '@/lib/mainAction';
import { cn } from '@/lib/utils';
import type { App } from '@/lib/types';

const MAIN = 'h-11 rounded-lg';
/** The fill of a row under the pointer, and of the one whose app is open, which wins. For the element that is, or holds, the `aria-current` one. */
export const ROW_FILL = 'hover:bg-foreground/5 [&:is([aria-current],:has([aria-current]))]:bg-primary/10';
/** The main button at the right of the name, or under it where there is little room. */
const WITH_BUTTON = 'grid-cols-[minmax(0,1fr)] gap-y-1 @min-[14rem]:grid-cols-[minmax(0,1fr)_auto]';

/**
 * An app in the list: a button that leads to its page, with its main button beside it. An app with several links
 * unfolds once they can be opened, into its own row and one per link.
 */
export function AppRow({ app, current, find, allLinks, onToggleLinks, onOpen }: {
  app: App; current: boolean; find: string; allLinks: boolean; onToggleLinks: () => void; onOpen: () => void;
}) {
  const hub = useHub();
  const busy = hub.busy[app.id];
  const label = appLabel(app);
  const action = mainAction(app, busy, app.routes[0], location);
  const unfolded = app.routes.length > 1 && linksReady(app, action);
  const { before, after } = rowNotes(app, { error: hub.actionError[app.id], busy, now: Date.now() }, find, unfolded);
  const button = !unfolded && hasButton(app);
  const row = (
    <div className={cn('grid min-h-[58px] items-center gap-x-2 py-1.5', ROW_FILL, button ? `${WITH_BUTTON} pr-2` : 'grid-cols-[minmax(0,1fr)]')}>
      <button
        type="button"
        data-row={app.id}
        aria-current={current ? 'page' : undefined}
        onClick={onOpen}
        className={cn(
          'group grid min-h-[46px] w-full min-w-0 grid-cols-[10px_minmax(0,1fr)] content-center items-center gap-x-2.5 rounded-lg py-1 pl-3.5 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:ring-inset',
          !button && 'pr-3.5',
        )}
      >
        <StatusDot app={app} />
        <span className="relative truncate font-semibold underline decoration-muted-foreground/55 decoration-1 underline-offset-4 group-hover:decoration-current">{rowTitle(app)}<span className="sr-only">, </span></span>
        <span className="col-start-2 truncate text-[0.8125rem] text-muted-foreground tabular-nums"><AppStatus app={app} before={before} after={after} /></span>
      </button>
      {button && <MainButton app={app} action={action} name={label} quiet className={`${MAIN} ml-[calc(1.5rem+10px)] @min-[14rem]:ml-0`} />}
    </div>
  );
  const shell = 'border-t first:border-t-0';
  if (!unfolded) return <div data-still={`app:${app.id}`} className={shell}>{row}</div>;
  const { links, more } = linksShown(app, find, allLinks);
  return (
    <div data-still={`app:${app.id}`} role="group" aria-label={`${label}, ${app.routes.length} links`} className={cn(shell, 'bg-muted/45')}>
      {row}
      <div className="-mt-1 ml-[18px] border-l-2 pb-1.5">
        {links.map((route) => (
          <div key={`${route.name}\u0000${route.path}`} className={`grid min-h-12 items-center gap-x-2 py-0.5 pr-2 pl-3 ${WITH_BUTTON}`}>
            <span className="text-sm leading-tight wrap-anywhere">{route.name}</span>
            <MainButton app={app} action={mainAction(app, busy, route, location)} name={`${route.name}, ${label}`} quiet className={MAIN} />
          </div>
        ))}
        {more > 0 && (
          <div className="min-h-12 py-0.5 pr-2 pl-3">
            <Button
              variant="link"
              className="h-11 px-0 text-foreground underline"
              aria-expanded={allLinks}
              aria-label={allLinks ? `Show fewer links of ${label}` : `Show ${more} more links of ${label}`}
              onClick={onToggleLinks}
            >
              {allLinks ? 'Show fewer' : `Show ${more} more links`}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
