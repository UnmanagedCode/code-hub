import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CheckIcon } from 'lucide-react';
import { CopyButton } from '@/components/CopyButton';
import { BUTTON } from '@/components/PageSection';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useHub } from '@/hub';
import { useHold } from '@/lib/hold';
import { relayStatusText } from '@/lib/relaySetup';
import type { RelayCommand, RelaySetup } from '@/lib/types';
import { useRelayStatus } from '@/lib/useRelayStatus';

const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="flex flex-col gap-2 text-sm">
    <h3 className="font-semibold">{title}</h3>
    {children}
  </div>
);

function Command({ command: { platform, command }, wsl }: { command: RelayCommand; wsl: boolean }) {
  const system = platform === 'windows' ? 'Windows' : 'macOS and Linux';
  return (
    <div className="flex flex-col items-start gap-1.5">
      <span className="text-muted-foreground">{wsl ? 'Windows' : system}</span>
      <code className="w-full rounded-md border bg-muted/40 p-2 font-mono text-[0.8125rem] break-all select-all">{command}</code>
      <CopyButton value={command} label={`Copy the ${system} command`} className="h-11 px-4" />
    </div>
  );
}

function RunIt({ setup, wsl }: { setup: RelaySetup; wsl: boolean }) {
  const { problem, folder } = setup;
  return (
    <Part title="Run it">
      {problem === 'outside' && (
        <p>
          code-hub runs from {setup.checkout}, outside the projects folder {setup.projectsRoot}, so this page can't give you a command. {wsl ? 'On Windows' : 'On that computer'}, find that code-hub folder and start relay.py in its relay folder with {wsl && '--wsl and '}--projects-root, followed by the projects folder's path there.
        </p>
      )}
      {problem === 'data-dir' && (
        <p>
          The relay can't find this code-hub's data, which is in {setup.dataDir}. To use the relay, start code-hub with CONDUCTOR_PLUGIN_DATA_DIR set to {setup.expectedDataDir}.
        </p>
      )}
      {!problem && (
        <p>
          {!wsl ? `Open a terminal on that computer, go to the projects folder and run the command for its system. The container sees that folder as ${folder}.`
            : folder === null ? 'Run this in PowerShell or Command Prompt on Windows.'
              : `Open PowerShell on Windows, go to the projects folder and run this. WSL sees that folder as ${folder}. Command Prompt can't work in WSL folders.`}
        </p>
      )}
      {setup.commands.map((c) => <Command key={c.platform} command={c} wsl={wsl} />)}
      {problem !== 'data-dir' && <p>Keep the window it runs in open: closing it stops the relay.{wsl && ' If Windows Firewall asks, allow Python.'}</p>}
    </Part>
  );
}

function Setup() {
  const hub = useHub();
  const wsl = hub.data!.environment === 'wsl';
  const { status, failure } = useRelayStatus();
  const setup = status?.setup ?? null;
  const title = useRef<HTMLHeadingElement>(null);
  const [opener] = useState(() => document.activeElement);
  const [section] = useState(() => opener?.closest('section[data-part]') ?? null);
  const tooSoon = useHold('open');

  // The listing behind this dialog tells of the relay too: it is loaded again if that changed meanwhile.
  const up = status ? status.state === 'up' : null;
  const first = useRef<boolean | null>(null);
  const last = useRef<boolean | null>(null);
  useEffect(() => {
    first.current ??= up;
    last.current = up;
  }, [up]);
  const { refresh } = hub;
  useEffect(() => () => { if (first.current !== last.current) void refresh(); }, [refresh]);

  return (
    <DialogContent
      // Anchored at the top, so that a longer status doesn't move Copy.
      className="top-4 translate-y-0 grid-cols-[minmax(0,1fr)] max-sm:p-4"
      showCloseButton={false}
      onOpenAutoFocus={(e) => { e.preventDefault(); title.current!.focus(); }}
      // A listing can take the opener away meanwhile: its section's heading stands for it.
      onCloseAutoFocus={(e) => {
        if (opener?.isConnected || document.activeElement !== document.body) return;
        const heading = section?.querySelector('h2');
        if (!heading) return;
        e.preventDefault();
        heading.focus({ preventScroll: true });
      }}
      // The second tap of the double tap that opened this.
      onClickCapture={(e) => { if (tooSoon(e)) { e.preventDefault(); e.stopPropagation(); } }}
      onPointerDownOutside={(e) => { if (tooSoon({ nativeEvent: e.detail.originalEvent })) e.preventDefault(); }}
    >
      <DialogHeader>
        <DialogTitle ref={title} tabIndex={-1} className="leading-snug outline-none">Set up the host relay</DialogTitle>
        <DialogDescription>
          {wsl
            ? "A small program that you run on Windows, outside WSL. You need it when other devices can't open your LAN shares, or when Windows can't open your apps."
            : "A small program that you run on the computer that hosts this container. You need it when other devices can't open your LAN shares, or when that computer can't open your apps."}
        </DialogDescription>
      </DialogHeader>
      <Part title="Get it">
        <p>There is nothing to download. The relay is part of code-hub and must run from this copy, so that both speak the same version and it finds code-hub's data.</p>
        <ul className="list-disc pl-5">
          {setup && <li>Python {setup.python} or newer on {wsl ? 'Windows' : 'that computer'}. Nothing else to install.</li>}
          <li>Keep relay.py and protocol.json together in the relay folder.</li>
          {!wsl && <li>The projects folder must be a folder on that computer that is mounted into the container, not a Docker volume.</li>}
        </ul>
      </Part>
      {setup && <RunIt setup={setup} wsl={wsl} />}
      {/* Below the commands, so that a longer reason doesn't push Copy away. */}
      <p role="status" className="flex items-start gap-2 text-sm font-medium">
        {!failure && status?.state === 'up' && <CheckIcon className="mt-0.5 size-4 shrink-0" aria-hidden />}
        <span className="min-w-0">{relayStatusText(status, failure)}</span>
      </p>
      {setup && (
        <>
          <Part title="Addresses">
            <p>While the relay runs, LAN shares use {wsl ? "Windows' network address" : "that computer's network address"}, and running apps open {wsl ? 'in Windows' : 'on it'} at localhost. Each keeps its port if that is free there; otherwise the app's page shows the new one.</p>
            <p>The relay picks the network address itself. If it picks the wrong one, for example on a VPN, stop it and run the command again with --advertise and the right address at the end.</p>
          </Part>
          <Part title="Limits">
            <p>Apps at localhost have no login: anyone using that computer can open them. LAN shares keep their own login setting.</p>
            <p>{wsl ? 'Start the relay again after Windows restarts or after wsl --shutdown.' : 'Start the relay again after that computer restarts.'}</p>
            {!wsl && <p>On a Linux host a firewall can keep the container from reaching the relay. Allow connections from Docker's network.</p>}
          </Part>
        </>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" className={BUTTON} onClick={hub.closeRelaySetup}>Close</Button>
      </DialogFooter>
    </DialogContent>
  );
}

/** How to run the host relay, and whether it is connected. */
export function RelayDialog() {
  const hub = useHub();
  return (
    <Dialog open={hub.relaySetup} onOpenChange={(open) => { if (!open) hub.closeRelaySetup(); }}>
      {/* Gone at once, with no fade: the button it came from may be gone. */}
      {hub.relaySetup && <Setup />}
    </Dialog>
  );
}
