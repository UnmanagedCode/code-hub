import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';

export const FEEDBACK_MS = 1500;

/** Copies `value` (never what is shown, which may be masked) and says whether it worked, to `onResult` too. `text`: what the button reads, above `hint`, which describes it. */
export function CopyButton({ value, label, text = 'Copy', hint, className, onResult }: {
  value: string; label: string; text?: string; hint?: string; className?: string; onResult?: (ok: boolean) => void;
}) {
  const hintId = useId();
  const [result, setResult] = useState<'Copied' | 'Copy failed' | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    let ok = false;
    try {
      await navigator.clipboard.writeText(value);
      ok = true;
    } catch {
      // No clipboard (an insecure context) or permission refused.
    }
    setResult(ok ? 'Copied' : 'Copy failed');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setResult(null), FEEDBACK_MS);
    onResult?.(ok);
  };

  return (
    <Button type="button" variant="outline" size="sm" aria-label={label} aria-describedby={hint ? hintId : undefined} className={className} onClick={copy}>
      <span aria-live="polite">{result ?? text}</span>
      {hint && <span id={hintId} className="text-xs font-normal text-muted-foreground">{hint}</span>}
    </Button>
  );
}
