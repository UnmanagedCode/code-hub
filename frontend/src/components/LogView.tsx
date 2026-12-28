import { CopyButton } from '@/components/CopyButton';

/** What went wrong is at a log's end. */
const showEnd = (el: HTMLElement | null) => { if (el) el.scrollTop = el.scrollHeight; };

/** The output a failed app left, open at its end, with a button that copies it. */
export function LogView({ log }: { log: string }) {
  return (
    <div className="flex flex-col items-start gap-2">
      <pre
        key={log}
        ref={showEnd}
        role="region"
        aria-label="Log"
        tabIndex={0}
        className="max-h-80 w-full overflow-auto rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap outline-none wrap-anywhere focus-visible:ring-[3px] focus-visible:ring-ring"
      >
        {log}
      </pre>
      <CopyButton value={log} label="Copy log" text="Copy log" className="h-11 px-4" />
    </div>
  );
}
