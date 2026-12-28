import { useState } from 'react';
import { LoaderCircleIcon } from 'lucide-react';
import { BUTTON } from '@/components/PageSection';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useHub } from '@/hub';
import { appLabel, stopWarning } from '@/lib/appView';
import { useDialogContentHold } from '@/lib/hold';
import type { App } from '@/lib/types';
import { cn } from '@/lib/utils';

/** Asks before a share ends. The second tap of the double tap on Stop neither confirms nor closes it, wherever Stop sits. */
function Confirm({ app, warning, onClose }: { app: App; warning: string; onClose: () => void }) {
  const hub = useHub();
  const { watch, tooSoon } = useDialogContentHold();
  return (
    <DialogContent
      className="grid-cols-[minmax(0,1fr)]"
      onClickCapture={(e) => { if (tooSoon(e.nativeEvent)) { e.preventDefault(); e.stopPropagation(); } }}
      onPointerDownOutside={(e) => { if (tooSoon(e.detail.originalEvent)) e.preventDefault(); }}
    >
      <DialogHeader>
        <DialogTitle ref={watch} className="wrap-anywhere">Stop {appLabel(app)}?</DialogTitle>
        <DialogDescription className="wrap-anywhere">{warning}</DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button variant="outline" className={BUTTON} onClick={onClose}>Cancel</Button>
        <Button variant="destructive" className={BUTTON} onClick={() => { onClose(); void hub.stop(app.id); }}>Stop and end share</Button>
      </DialogFooter>
    </DialogContent>
  );
}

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
        {asking && warning && <Confirm app={app} warning={warning} onClose={() => setAsking(false)} />}
      </Dialog>
    </>
  );
}
