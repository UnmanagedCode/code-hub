import type { ReactNode } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';

/** The size of a page's buttons; a long label wraps. */
export const BUTTON = 'h-auto min-h-11 shrink px-4 py-1.5 whitespace-normal';

/** A part of an app's page. `aside` stands at the right of its heading. */
export function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 className="text-sm font-semibold">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

export const Trouble = ({ children }: { children: ReactNode }) => <Alert variant="destructive"><AlertDescription>{children}</AlertDescription></Alert>;
