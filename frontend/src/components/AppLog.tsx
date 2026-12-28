import { LoaderCircleIcon } from 'lucide-react';
import { LogView } from '@/components/LogView';
import { BUTTON, Section, Trouble } from '@/components/PageSection';
import { Button } from '@/components/ui/button';
import { useHub } from '@/hub';
import { failure } from '@/lib/appView';
import type { App } from '@/lib/types';

const NOTE = 'text-[0.8125rem] text-muted-foreground';

/** The end of the app's output, loaded when asked for. None for an app whose failure shows its log already, nor for the always-on one, which code-hub doesn't run. */
export function AppLog({ app }: { app: App }) {
  const hub = useHub();
  if (app.alwaysOn || failure(app)?.log) return null;
  const { loading, log, error } = hub.logs[app.id] ?? { loading: false, log: null, error: null };
  return (
    <Section title="Log">
      <Button
        variant="outline"
        className={`${BUTTON} w-fit aria-disabled:cursor-default aria-disabled:opacity-50`}
        aria-disabled={loading || undefined}
        onClick={() => { if (!loading) void hub.loadLog(app.id); }}
      >
        {loading && <LoaderCircleIcon className="animate-spin" aria-hidden />}
        {error ? 'Retry' : log ? 'Refresh log' : 'Show log'}
      </Button>
      {error && <Trouble>The log could not be loaded: {error}</Trouble>}
      {log?.cut && <p className={NOTE}>Only the end of the log is shown.</p>}
      {log && (log.text ? <LogView log={log.text} /> : <p className={NOTE}>No output yet.</p>)}
    </Section>
  );
}
