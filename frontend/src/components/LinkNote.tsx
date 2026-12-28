import { linkUnsure } from '@/lib/appView';
import type { App } from '@/lib/types';

/** Beside Open, when it leads to a new link that code-hub didn't see answer. */
export function LinkNote({ app }: { app: App }) {
  if (!linkUnsure(app)) return null;
  return <p className="text-sm text-muted-foreground">This link is new and may not work yet. If it doesn't open, try again in a minute.</p>;
}
