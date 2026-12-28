import { HubSettingsDialog } from '@/components/HubSettingsDialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useHub } from '@/hub';
import { funnelOccupancy } from '@/lib/funnelPorts';
import type { FunnelPort } from '@/lib/types';

const Availability = ({ name, available }: { name: string; available: boolean }) => (
  <span title={`${name} availability`}>{available ? `${name} ✓` : `no ${name}`}</span>
);

/** Tailscale is available: how many Funnel ports are in use, listed per port on hover (`title`) and on tap/click. */
function FunnelBadge({ funnelPorts }: { funnelPorts: FunnelPort[] }) {
  const o = funnelOccupancy(funnelPorts);
  const rows = o.rows.map((r) => r.text);
  return (
    <Popover>
      <PopoverTrigger
        className="min-h-11 rounded-md px-1 underline decoration-dotted underline-offset-4 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring"
        title={rows.join('\n')}
      >
        tailscale ✓ {o.label}
      </PopoverTrigger>
      <PopoverContent align="center" className="w-auto p-3">
        <p className="mb-1 text-xs font-medium">Funnel ports</p>
        <ul className="flex flex-col gap-0.5 font-mono text-xs">
          {rows.map((text) => <li key={text}>{text}</li>)}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/** The quiet line under the list: hub settings, the share backends there are, and how old the listing is. */
export function ListFooter() {
  const { data, updatedAt } = useHub();
  return (
    <footer className="mt-4 flex flex-wrap items-center justify-center gap-x-3 text-xs text-muted-foreground">
      <HubSettingsDialog />
      {data && (
        <>
          <Availability name="cloudflared" available={data.cloudflaredAvailable} />
          {data.tailscaleAvailable ? <FunnelBadge funnelPorts={data.funnelPorts} /> : <Availability name="tailscale" available={false} />}
        </>
      )}
      {updatedAt && <span>updated {updatedAt.toLocaleTimeString()}</span>}
    </footer>
  );
}
