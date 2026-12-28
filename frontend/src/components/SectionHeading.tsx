import { Fragment, type ReactNode } from 'react';
import { ChevronDownIcon } from 'lucide-react';
import { FAILED_TEXT } from '@/components/AppStatus';
import type { SectionCounts, SectionId } from '@/lib/appList';
import { cn } from '@/lib/utils';

const LINE = 'grid min-h-[46px] w-full content-center items-center gap-x-2 rounded-lg py-0.5 text-left text-sm font-semibold';

/** `3 running, 2 shared, 1 failed`, without the zeroes. */
function Counts({ counts: { running, shared, failed } }: { counts: SectionCounts }) {
  const parts: ReactNode[] = [];
  if (running) parts.push(`${running} running`);
  if (shared) parts.push(`${shared} shared`);
  if (failed) parts.push(<span className={FAILED_TEXT}>{failed} failed</span>);
  return parts.map((part, i) => <Fragment key={i}>{i > 0 && ' '}<span className="whitespace-nowrap">{part}{i < parts.length - 1 && ','}</span></Fragment>);
}

/**
 * A section's heading. With `onToggle` the whole of it folds the section, and it says what is inside either way.
 * `action` is a control of its own beside it.
 */
export function SectionHeading({ id, title, count, counts, note, open = true, onToggle, action }: {
  id: SectionId; title: string; count: number; counts?: SectionCounts; note?: string; open?: boolean; onToggle?: () => void; action?: ReactNode;
}) {
  const says = counts && (counts.running || counts.shared || counts.failed) ? <Counts counts={counts} /> : note;
  const text = (
    <>
      <span className={cn(onToggle && 'col-start-2')}>
        {title}{' '}
        <span className="text-[0.8125rem] font-normal text-muted-foreground">
          {count}<span className="sr-only"> app{count === 1 ? '' : 's'}{says && ', '}</span>
        </span>
      </span>
      {says && <span className={cn('text-[0.8125rem] font-normal text-muted-foreground', onToggle && 'col-start-2')}>{says}</span>}
    </>
  );
  return (
    <div data-still={`section:${id}`} className="mt-2.5 mb-1 grid grid-cols-[minmax(0,1fr)_auto] items-start gap-1">
      <h2>
        {onToggle ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={onToggle}
            className={cn(LINE, 'grid-cols-[18px_minmax(0,1fr)] pl-2 outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring')}
          >
            <ChevronDownIcon aria-hidden className={cn('row-span-2 size-[18px]', !says && 'row-span-1', !open && '-rotate-90')} />
            {text}
          </button>
        ) : <span className={cn(LINE, note ? 'pl-[34px]' : 'pl-1')}>{text}</span>}
      </h2>
      {action}
    </div>
  );
}
