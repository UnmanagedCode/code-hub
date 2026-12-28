import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CheckIcon, XIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';

export const FEEDBACK_MS = 1500;

/** Copies `value` (never what is shown, which may be masked) and says whether it worked. `text`: what the button reads; `icon` stands in for it where there is little room. */
export function CopyButton({ value, label, text = 'Copy', icon, className }: { value: string; label: string; text?: string; icon?: ReactNode; className?: string }) {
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
  };

  return (
    <Button type="button" variant="outline" size="sm" aria-label={label} title={icon ? label : undefined} className={className} onClick={copy}>
      {icon && (result === 'Copied' ? <CheckIcon aria-hidden /> : result ? <XIcon aria-hidden /> : icon)}
      <span aria-live="polite" className={icon ? 'sr-only' : undefined}>{result ?? text}</span>
    </Button>
  );
}
