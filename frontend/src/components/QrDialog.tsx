import { ExternalLinkIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ExternalLink } from '@/components/ExternalLink';

/** The enlarged QR. `src` is a `data:` image from qrImageSrc; `route` names the link where the app has several, `openUrl` is what Open opens. */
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
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="leading-snug">Scan to open {app}</DialogTitle>
          <DialogDescription>
            {route && <span className="block font-medium text-foreground">{route}</span>}
            <span className="font-mono break-all">{url}</span>
          </DialogDescription>
        </DialogHeader>
        <img src={src} alt={`QR code for ${url}`} className="mx-auto aspect-square w-full max-w-72 rounded-md" />
        <Button asChild variant="outline">
          <ExternalLink url={openUrl} fallback="none">
            Open
            <ExternalLinkIcon aria-hidden />
          </ExternalLink>
        </Button>
      </DialogContent>
    </Dialog>
  );
}
