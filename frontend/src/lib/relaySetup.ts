// What the host relay's setup dialog is offered for and says about the connection.
import type { HubEnvironment, RelayStatus } from './types';

export const offersRelaySetup = (environment: HubEnvironment): boolean => environment === 'container' || environment === 'wsl';

/** `status`: the latest answer of `GET api/relay`; `failure`: why the latest request got none. */
export function relayStatusText(status: RelayStatus | null, failure: string | null): string {
  if (failure !== null) return `Can't tell: code-hub doesn't answer (${failure}).`;
  if (!status) return 'Checking the connection…';
  const { state, error, addresses } = status;
  switch (state) {
    case 'up':
      return addresses.length
        ? `Connected. LAN shares are on ${addresses.join(', ')}.`
        : "Connected, but the relay found no LAN address, so other devices still can't open LAN shares.";
    case 'absent':
      return 'Not connected: no relay is running.';
    // One text for both: the state alternates during retries, and mustn't be read out each time.
    case 'connecting':
    case 'retrying':
      return error ? `Not connected: ${error}. code-hub keeps trying.` : 'Connecting…';
    case 'waiting':
      return `Not connected: ${error}. code-hub tries again once the relay is restarted.`;
    case 'off':
      return error ? `Not connected: ${error}. Fix this, then restart code-hub.` : 'Not connected.';
  }
}
