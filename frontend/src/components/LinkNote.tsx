import { linkUnsure } from '@/lib/appView';
import type { App } from '@/lib/types';

/** Beside Open, when it leads to a link that code-hub didn't see answer. */
export function LinkNote({ app }: { app: App }) {
  if (!linkUnsure(app)) return null;
  return <p className="text-sm text-muted-foreground">code-hub couldn't confirm that this link works. If it doesn't open, try again in a minute.</p>;
}
