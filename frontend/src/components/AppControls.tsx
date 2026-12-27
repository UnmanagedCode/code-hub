import { ExternalLinkIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ExternalLink } from '@/components/ExternalLink';
import { MainButton } from '@/components/MainButton';
import { PinControls } from '@/components/PinControls';
import { RestartButton } from '@/components/RestartButton';
import { SettingsDialog } from '@/components/SettingsDialog';
import { StopButton } from '@/components/StopButton';
import { useHub, type BusyAction } from '@/hub';
import { controlsFor, openActions } from '@/lib/appView';
import { mainAction } from '@/lib/mainAction';
import type { App } from '@/lib/types';

export function AppControls({ app }: { app: App }) {
  const hub = useHub();
  const busy: BusyAction | undefined = hub.busy[app.id];
  const c = controlsFor(app, !!busy);
  const action = mainAction(app, busy, app.routes[0], location.hostname);
  // The main button holds the left edge and Stop the right: a second tap on Start can't land on Stop, however the
  // card's height or the list's order changes meanwhile.
  return (
    <div className="flex flex-wrap items-start gap-2">
      <div className="flex flex-wrap gap-2">
        <MainButton app={app} action={action} name={action.kind === 'open' && app.routes.length > 1 ? app.routes[0].name : undefined} />
        {openActions(app).map((o) => (
          <Button key={o.key} asChild variant="outline" size="sm" className="h-auto min-h-8 max-w-full shrink py-1 text-left whitespace-normal">
            <ExternalLink url={o.url} fallback="none">
              {o.label}
              <ExternalLinkIcon aria-hidden />
            </ExternalLink>
          </Button>
        ))}
        {c.share && (
          <Button size="sm" variant={app.tunnel ? 'secondary' : 'outline'} disabled={c.share.disabled} onClick={() => hub.chooseShare(app.id)}>
            {c.share.label}
          </Button>
        )}
        <SettingsDialog app={app} />
      </div>
      <div className="ml-auto flex flex-wrap justify-end gap-2 empty:hidden">
        {c.restart && <RestartButton app={app} disabled={c.restart.disabled} />}
        {c.stop && <StopButton app={app} disabled={c.stop.disabled} />}
        <PinControls app={app} />
      </div>
    </div>
  );
}
