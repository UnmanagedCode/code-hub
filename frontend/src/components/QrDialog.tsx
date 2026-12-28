import { ExternalLinkIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { BUTTON } from '@/components/PageSection';
import { ExternalLink } from '@/components/ExternalLink';

/** The enlarged QR, and under it what it opens. `src` is a `data:` image from qrImageSrc; `route` names the link where the app has several, `openUrl` is what Open opens. */
export function QrDialog({ open, onOpenChange, src, app, route, url, openUrl }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  src: string;
  app: string;
  route: string | null;
  url: string;
  openUrl: string;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-3 p-4 pt-13 sm:max-w-sm">
        {/* Whole on any screen: what the dialog keeps free around it, and the room of its close button, are left out of the height. */}
        <img src={src} alt={`QR code for ${url}`} className="mx-auto aspect-square w-full max-w-[min(18rem,calc(100dvh-6.75rem))] rounded-md" />
        <DialogHeader>
          <DialogTitle className="pr-0! text-sm leading-snug">Scan to open {app}</DialogTitle>
          <DialogDescription>
            {route && <span className="block font-medium text-foreground">{route}</span>}
            <span className="font-mono text-xs break-all">{url}</span>
          </DialogDescription>
        </DialogHeader>
        <Button asChild variant="outline" className={BUTTON}>
          <ExternalLink url={openUrl} fallback="none">
            Open
            <ExternalLinkIcon aria-hidden />
          </ExternalLink>
        </Button>
      </DialogContent>
    </Dialog>
  );
}
