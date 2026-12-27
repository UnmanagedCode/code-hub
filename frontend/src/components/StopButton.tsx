import { useState } from 'react';
import { LoaderCircleIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useHub } from '@/hub';
import { cardLabel, stopWarning } from '@/lib/appView';
import type { App } from '@/lib/types';

/** Stop. An unshared app stops at once; a shared one asks first, naming the link that will stop working. */
export function StopButton({ app, disabled, className }: { app: App; disabled: boolean; className?: string }) {
  const hub = useHub();
  const [asking, setAsking] = useState(false);
  const warning = stopWarning(app);
  // The share went away while the dialog was open: nothing left to ask.
  if (asking && !warning) setAsking(false);
  return (
    <>
      <Button size="sm" variant="destructive" className={className} disabled={disabled} onClick={() => (warning ? setAsking(true) : void hub.stop(app.id))}>
        {hub.busy[app.id] === 'stop' && <LoaderCircleIcon className="animate-spin" aria-hidden />}
        Stop
      </Button>
      <Dialog open={asking} onOpenChange={setAsking}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="wrap-anywhere">Stop {cardLabel(app)}?</DialogTitle>
            <DialogDescription className="wrap-anywhere">{warning}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAsking(false)}>Cancel</Button>
            <Button variant="destructive" onClick={() => { setAsking(false); void hub.stop(app.id); }}>Stop and end share</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
