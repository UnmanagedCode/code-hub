import { LoaderCircleIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useHub } from '@/hub';
import type { App } from '@/lib/types';
import { cn } from '@/lib/utils';

/** Restart. Off, it is `aria-disabled`, never `disabled`, which would drop the focus. */
export function RestartButton({ app, disabled, label = 'Restart', className }: { app: App; disabled: boolean; label?: string; className?: string }) {
  const hub = useHub();
  return (
    <Button
      size="sm"
      variant="outline"
      className={cn('aria-disabled:cursor-default aria-disabled:opacity-50', className)}
      aria-disabled={disabled || undefined}
      onClick={() => { if (!disabled) void hub.restart(app.id); }}
    >
      {hub.busy[app.id] === 'restart' && <LoaderCircleIcon className="animate-spin" aria-hidden />}
      {label}
    </Button>
  );
}
