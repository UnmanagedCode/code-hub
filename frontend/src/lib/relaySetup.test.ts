import { describe, expect, it } from 'vitest';
import { offersRelaySetup, relayStatusText } from './relaySetup';
import type { RelayStatus } from './types';

const at = (state: RelayStatus['state'], error: string | null = null, addresses: string[] = []): RelayStatus => ({ state, error, addresses, setup: null });

// Invariant: the setup is offered where code-hub runs behind a relay: a container or WSL 2.
it.each([['container', true], ['wsl', true], ['host', false]] as const)('%s offers it: %s', (environment, offers) => {
  expect(offersRelaySetup(environment)).toBe(offers);
});

describe('the status', () => {
  // Invariant: each state, and a failed request, says what is wrong and what happens next.
  it.each([
    ['no answer yet', null, null, 'Checking the connection…'],
    ['up', at('up', null, ['192.0.2.1', '192.0.2.2']), null, 'Connected. LAN shares are on 192.0.2.1, 192.0.2.2.'],
    ['up, no address', at('up'), null, "Connected, but the relay found no LAN address, so other devices still can't open LAN shares."],
    ['absent', at('absent'), null, 'Not connected: no relay is running.'],
    ['connecting', at('connecting'), null, 'Connecting…'],
    ['connecting after an error', at('connecting', 'refused'), null, 'Not connected: refused. code-hub keeps trying.'],
    ['retrying', at('retrying', 'refused'), null, 'Not connected: refused. code-hub keeps trying.'],
    ['waiting', at('waiting', 'bad file'), null, 'Not connected: bad file. code-hub tries again once the relay is restarted.'],
    ['off', at('off', 'no secret'), null, 'Not connected: no secret. Fix this, then restart code-hub.'],
    ['off, no reason', at('off'), null, 'Not connected.'],
    ['request failed', at('up'), 'HTTP 502', "Can't tell: code-hub doesn't answer (HTTP 502)."],
  ])('%s', (_, status, failure, text) => {
    expect(relayStatusText(status, failure)).toBe(text);
  });
});
