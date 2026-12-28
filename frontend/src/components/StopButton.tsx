import { useState } from 'react';
import { LoaderCircleIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useHub } from '@/hub';
import { appLabel, stopWarning } from '@/lib/appView';
import type { App } from '@/lib/types';
import { cn } from '@/lib/utils';

/** Stop. An unshared app stops at once; a shared one asks first, naming the link that will stop working. Off, it is `aria-disabled`, never `disabled`, which would drop the focus. */
export function StopButton({ app, disabled, className }: { app: App; disabled: boolean; className?: string }) {
  const hub = useHub();
  const [asking, setAsking] = useState(false);
  const warning = stopWarning(app);
  // The share went away while the dialog was open: nothing left to ask.
  if (asking && !warning) setAsking(false);
  return (
    <>
      <Button
        size="sm"
        variant="destructive"
        className={cn('aria-disabled:cursor-default aria-disabled:opacity-50', className)}
        aria-disabled={disabled || undefined}
        onClick={() => {
          if (disabled) return;
          if (warning) setAsking(true);
          else void hub.stop(app.id);
        }}
      >
        {hub.busy[app.id] === 'stop' && <LoaderCircleIcon className="animate-spin" aria-hidden />}
        Stop
      </Button>
      <Dialog open={asking} onOpenChange={setAsking}>
        {/* Gone at once, with no fade: a listing without Stop can come during it, and the focus would have nowhere to go back to. */}
        {asking && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle className="wrap-anywhere">Stop {appLabel(app)}?</DialogTitle>
              <DialogDescription className="wrap-anywhere">{warning}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setAsking(false)}>Cancel</Button>
              <Button variant="destructive" onClick={() => { setAsking(false); void hub.stop(app.id); }}>Stop and end share</Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}
