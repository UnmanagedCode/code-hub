import { useEffect, useRef, useState } from 'react';
import { EllipsisVerticalIcon } from 'lucide-react';
import { CopyButton, FEEDBACK_MS } from '@/components/CopyButton';
import { ExternalLink } from '@/components/ExternalLink';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

const ITEM = 'h-auto min-h-11 w-full flex-col items-start justify-center gap-0 border-0 bg-transparent px-3 py-1.5 text-left whitespace-normal shadow-none dark:bg-transparent';

/**
 * The three-dot button of a link, and the addresses of it that can be copied. A copy closes the menu once its button has
 * said so. Where nothing can be copied, the menu stays and shows the address.
 */
export function LinkMenu({ name, direct, share }: { name: string; direct: string | null; share: string | null }) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState<'direct' | 'share' | null>(null);
  const closing = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Counts the openings and closings: a copy that ends after the next one is none of this menu's business.
  const turn = useRef(0);
  const content = useRef<HTMLDivElement>(null);

  const change = (next: boolean) => {
    turn.current++;
    clearTimeout(closing.current);
    setFailed(null);
    setOpen(next);
  };
  useEffect(() => () => { turn.current++; clearTimeout(closing.current); }, []);

  const mine = turn.current;
  const copied = (which: 'direct' | 'share') => (ok: boolean) => {
    if (mine !== turn.current) return;
    // The latest copy decides.
    clearTimeout(closing.current);
    if (ok) closing.current = setTimeout(() => change(false), FEEDBACK_MS);
    else setFailed(which);
  };
  const address = failed === 'direct' ? direct : failed === 'share' ? share : null;

  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger asChild>
        <Button variant="ghost" className="size-11 p-0" aria-label={`More for ${name}`}>
          <EllipsisVerticalIcon aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        ref={content}
        align="end"
        collisionPadding={8}
        aria-label={`More for ${name}`}
        className="flex w-64 flex-col p-1"
        // The focus returns to the button only from the menu, or from nowhere.
        onCloseAutoFocus={(e) => { if (document.activeElement !== document.body && !content.current?.contains(document.activeElement)) e.preventDefault(); }}
      >
        {direct && <CopyButton value={direct} label="Copy direct link" text="Copy direct link" hint="For a bookmark: opens the app, starting it first if needed" className={ITEM} onResult={copied('direct')} />}
        {share && <CopyButton value={share} label="Copy share link" text="Copy share link" className={ITEM} onResult={copied('share')} />}
        {address && <ExternalLink url={address} className="px-3 py-2 font-mono text-xs break-all text-primary underline select-all" />}
      </PopoverContent>
    </Popover>
  );
}
