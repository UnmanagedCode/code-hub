import type { ReactNode, Ref } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';

/** The size of a page's buttons; a long label wraps. */
export const BUTTON = 'h-auto min-h-11 shrink px-4 py-1.5 whitespace-normal';

/** A part of an app's page. `aside` stands at the right of its heading, and with a ref the heading can take the focus. */
export function Section({ title, aside, heading, children }: { title: string; aside?: ReactNode; heading?: Ref<HTMLHeadingElement>; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 ref={heading} tabIndex={heading ? -1 : undefined} className="text-sm font-semibold outline-none">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

export const Trouble = ({ children }: { children: ReactNode }) => <Alert variant="destructive"><AlertDescription>{children}</AlertDescription></Alert>;
