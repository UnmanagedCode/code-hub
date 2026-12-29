import type * as React from 'react';

/** The box that rows of links stand in. */
export const LINKS = 'flex flex-col divide-y rounded-md bg-muted/50 px-3';
export const ROW = 'flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5';
/** The size and shape of a row's button. */
export const MAIN = 'h-11 rounded-lg';
export const MONO = 'font-mono text-xs text-muted-foreground';

/** A link's row: what it says on the left, what can be done with it on the right. */
export function LinkRow({ children, actions }: { children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <li className={ROW}>
      <div className="flex min-w-0 flex-[1_1_7rem] flex-col">{children}</div>
      {actions && <div className="ml-auto flex items-center gap-1">{actions}</div>}
    </li>
  );
}
