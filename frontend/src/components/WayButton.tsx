import { useId, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** A way to share, as wide as its place: who can open it, and one line about it or, in its stead, why it can't be used. Off, it is `aria-disabled`, never `disabled`, which would drop the focus. */
export function WayButton({ title, text, problem, off = !!problem, mark, onPick, ...aria }: {
  title: string; text: string; problem: string | null; off?: boolean; mark?: ReactNode; onPick: () => void; 'aria-pressed'?: boolean; 'aria-expanded'?: boolean;
}) {
  const id = useId();
  return (
    <Button
      {...aria}
      variant="outline"
      className="h-auto min-h-11 w-full shrink flex-col items-start gap-0.5 px-3.5 py-2.5 text-left whitespace-normal aria-disabled:cursor-default aria-disabled:opacity-60 aria-pressed:border-2 aria-pressed:border-foreground"
      aria-disabled={off || undefined}
      aria-labelledby={id}
      aria-describedby={`${id}-about`}
      onClick={() => { if (!off) onPick(); }}
    >
      {mark}
      <span id={id} className="font-semibold">{title}</span>
      <span id={`${id}-about`} className={cn('text-[0.8125rem] font-normal text-muted-foreground', problem && 'text-foreground')}>{problem ?? text}</span>
    </Button>
  );
}
