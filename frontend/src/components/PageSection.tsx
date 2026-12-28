import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';

/** The size of a page's buttons; a long label wraps. */
export const BUTTON = 'h-auto min-h-11 shrink px-4 py-1.5 whitespace-normal';

/** A part of an app's page. `aside` stands at the right of its heading. `HoldStill` keeps the part in use where it is, and gives its heading a focus whose control went away. */
export function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section data-part={title} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 tabIndex={-1} className="text-sm font-semibold outline-none">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

export const Trouble = ({ children }: { children: ReactNode }) => <Alert variant="destructive"><AlertDescription>{children}</AlertDescription></Alert>;

/**
 * The focus where a button gives way to a form and comes back after it: to what `first` finds in the button's part when the
 * form opens, and back to the button, which takes the returned ref, when it closes. A layout effect, so that it comes
 * before `HoldStill` hands on a focus that was lost.
 */
export function useEditFocus(editing: boolean, first: (part: HTMLElement) => HTMLElement | null) {
  const button = useRef<HTMLButtonElement>(null);
  const part = useRef<HTMLElement>(null);
  const was = useRef(editing);
  useLayoutEffect(() => {
    if (was.current !== editing && document.activeElement === document.body) (editing ? part.current && first(part.current) : button.current)?.focus({ preventScroll: true });
    was.current = editing;
    if (button.current) part.current = button.current.closest('section[data-part]');
  });
  return button;
}
