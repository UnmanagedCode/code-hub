import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { RELAY_POLL_MS } from '@/lib/useRelayStatus';
import { app, json, link, listing, passHold, says, shared, stopClock, stubFetch } from '@/test/fixtures';
import type { AppsResponse, HubEnvironment, RelaySetup, RelayStatus, Tunnel } from '@/lib/types';

beforeEach(() => { history.replaceState(null, '', '/'); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); Reflect.deleteProperty(document, 'visibilityState'); });

const OPEN = 'Set up the host relay';
const SETUP: RelaySetup = {
  python: '3.9', projectsRoot: '/p', checkout: '/p/code-hub', dataDir: '/p/d', expectedDataDir: '/p/d', problem: null, folder: '/p',
  commands: [{ platform: 'posix', command: "python3 'a b/relay.py'" }, { platform: 'windows', command: 'py -3 "a b\\relay.py"' }],
};
const relay = (over: Partial<RelayStatus> = {}): RelayStatus => ({ state: 'absent', error: null, addresses: [], setup: SETUP, ...over });
const UP = relay({ state: 'up', addresses: ['192.0.2.9'] });

const lan = (over: Partial<Tunnel> = {}): Tunnel => shared('https://172.17.0.5:5001', { kind: 'lan', tls: true, containerInternal: true, links: [link('https://172.17.0.5:5001')], ...over });
const web = (tunnel: Tunnel | null) => app({ id: 'web', status: 'running', port: 5000, tunnel });
const hubWith = (tunnel: Tunnel | null, environment: HubEnvironment = 'container'): AppsResponse => listing([web(tunnel)], { environment });

const tabReturn = () => act(async () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  document.dispatchEvent(new Event('visibilitychange'));
});

function start(first: AppsResponse, status: unknown = relay()) {
  const user = userEvent.setup();
  stopClock();
  const stub = stubFetch({ 'GET api/apps': first, 'GET api/relay': status });
  const asked = () => stub.calls.filter((c) => c.url === 'api/relay').length;
  const listed = () => stub.calls.filter((c) => c.url === 'api/apps').length;
  const view = render(<App />);
  return { ...stub, ...view, user, asked, listed };
}

/** From the app's page, where the reach warning is. */
async function fromShare(status?: unknown, tunnel: Tunnel = lan()) {
  history.replaceState(null, '', '/?app=web');
  const s = start(hubWith(tunnel), status);
  const page = await screen.findByRole('article', { name: 'web' });
  passHold();
  const opener = within(page).getByRole('button', { name: OPEN });
  await s.user.click(opener);
  const dialog = await screen.findByRole('dialog', { name: OPEN });
  passHold();
  return { ...s, page, opener, dialog };
}

/** From Hub settings, under the list. */
async function fromSettings(status?: RelayStatus, environment: HubEnvironment = 'container') {
  const s = start(hubWith(null, environment), status);
  await screen.findByRole('button', { name: says(/^web, /) });
  await s.user.click(screen.getByRole('button', { name: 'Hub settings' }));
  const settings = await screen.findByRole('dialog', { name: 'Hub settings' });
  const opener = within(settings).getByRole('button', { name: OPEN });
  passHold();
  return { ...s, settings, opener };
}
const openRelay = async (s: Awaited<ReturnType<typeof fromSettings>>) => {
  await s.user.click(s.opener);
  const dialog = await screen.findByRole('dialog', { name: OPEN });
  passHold();
  return dialog;
};
const close = async (user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) => {
  await user.click(within(dialog).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: OPEN })).toBeNull());
};

describe('where it is offered', () => {
  // Invariant: the reach warning and Hub settings offer the setup in a container and in WSL 2, and nowhere on a host.
  it.each(['container', 'wsl', 'host'] as const)('%s', async (environment) => {
    history.replaceState(null, '', '/?app=web');
    const s = start(hubWith(lan(), environment));
    const page = await screen.findByRole('article', { name: 'web' });
    expect(within(page).queryByRole('button', { name: OPEN }) !== null).toBe(environment !== 'host');
    s.unmount();
    history.replaceState(null, '', '/');
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('button', { name: says(/^web, /) });
    expect(screen.queryByRole('button', { name: OPEN })).toBeNull();
    passHold();
    await user.click(screen.getByRole('button', { name: 'Hub settings' }));
    const settings = await screen.findByRole('dialog', { name: 'Hub settings' });
    expect(within(settings).queryByRole('button', { name: OPEN }) !== null).toBe(environment !== 'host');
  });

  // Invariant: a share that the relay exposes has a note and no button.
  it('not in the note of an exposed share', async () => {
    history.replaceState(null, '', '/?app=web');
    start(hubWith(lan({ containerInternal: false, relay: { state: 'up', error: null, port: 5001, requestedPort: 5001, portFallback: false } })));
    const page = await screen.findByRole('article', { name: 'web' });
    expect(within(page).getByText(/Exposed on the host's LAN/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: OPEN })).toBeNull();
  });
});

describe('asking', () => {
  // Invariant: the relay is asked about only while the dialog is open.
  it('nothing before opening or after closing', async () => {
    history.replaceState(null, '', '/?app=web');
    const s = start(hubWith(lan()));
    const opener = await screen.findByRole('button', { name: OPEN });
    // Only the timers: the clock of events stays the tests' own.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    passHold();
    await pass(5 * RELAY_POLL_MS);
    expect(s.asked()).toBe(0);
    fireEvent.click(opener);
    await pass(RELAY_POLL_MS);
    expect(s.asked()).toBe(2);
    passHold();
    fireEvent.click(within(screen.getByRole('dialog', { name: OPEN })).getByRole('button', { name: 'Close' }));
    await pass(5 * RELAY_POLL_MS);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(s.asked()).toBe(2);
  });
  it('none before it is opened', async () => {
    const s = await fromSettings();
    expect(s.asked()).toBe(0);
  });
});

describe('the dialog', () => {
  // Invariant: it takes the focus on its title, and each Copy writes exactly the response's command.
  it('copies each command', async () => {
    const s = await fromShare();
    expect(document.activeElement).toBe(within(s.dialog).getByRole('heading', { name: OPEN }));
    const written = vi.spyOn(navigator.clipboard, 'writeText');
    for (const name of ['Copy the macOS and Linux command', 'Copy the Windows command']) await s.user.click(within(s.dialog).getByRole('button', { name }));
    expect(written.mock.calls.map((c) => c[0])).toStrictEqual(SETUP.commands.map((c) => c.command));
  });

  // Invariant: with a problem it explains and offers nothing to copy.
  it.each([
    ['outside', /outside the projects folder/],
    ['data-dir', /CONDUCTOR_PLUGIN_DATA_DIR/],
  ] as const)('%s: an explanation, no Copy', async (problem, says_) => {
    const { dialog } = await fromShare(relay({ setup: { ...SETUP, problem, folder: null, commands: [] } }));
    expect(await within(dialog).findByText(says_)).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: /Copy/ })).toBeNull();
  });

  // Invariant: the status changes while the dialog is open, in the one live region that was there from the start.
  it('the status changes in place', async () => {
    let answer!: () => void;
    const s = await fromShare(() => new Promise<Response>((r) => { answer = () => r(json(relay())); }));
    const status = within(s.dialog).getByRole('status');
    expect(status.textContent).toBe('Checking the connection…');
    await act(async () => answer());
    await waitFor(() => expect(status.textContent).toBe('Not connected: no relay is running.'));
    s.routes['GET api/relay'] = UP;
    await tabReturn();
    await waitFor(() => expect(status.textContent).toBe('Connected. LAN shares are on 192.0.2.9.'));
    expect(status.isConnected).toBe(true);
  });
});

describe('from Hub settings', () => {
  // Invariant: opening and closing it leaves the draft of Hub settings as it was, sends nothing, and gives the focus
  // back to its button.
  it('the draft survives', async () => {
    const s = await fromSettings();
    const checkbox = within(s.settings).getByRole('checkbox', { name: 'Bridge-address fallback' });
    await s.user.click(checkbox);
    const changed = checkbox.getAttribute('aria-checked');
    const dialog = await openRelay(s);
    await close(s.user, dialog);
    expect(checkbox.getAttribute('aria-checked')).toBe(changed);
    expect(s.calls.filter((c) => c.method !== 'GET')).toStrictEqual([]);
    await waitFor(() => expect(document.activeElement).toBe(s.opener));
  });

  // Invariant: Escape closes the relay dialog alone.
  it('Escape closes only the relay dialog', async () => {
    const s = await fromSettings();
    await openRelay(s);
    await s.user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: OPEN })).toBeNull());
    expect(screen.getByRole('dialog', { name: 'Hub settings' })).toBe(s.settings);
  });

  // Invariant: the second tap of a double tap on Close does nothing in Hub settings; a later one does.
  it('a click right after closing does nothing', async () => {
    const s = await fromSettings();
    await s.user.click(within(s.settings).getByRole('checkbox', { name: 'Bridge-address fallback' }));
    const dialog = await openRelay(s);
    await close(s.user, dialog);
    await s.user.click(within(s.settings).getByRole('button', { name: 'Save' }));
    await s.user.click(within(s.settings).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('dialog', { name: 'Hub settings' })).toBe(s.settings);
    expect(s.calls.filter((c) => c.method !== 'GET')).toStrictEqual([]);
    passHold();
    await s.user.click(within(s.settings).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('from a share', () => {
  // Invariant: closing gives the focus back to the button.
  it('focus returns to the button', async () => {
    const s = await fromShare();
    await close(s.user, s.dialog);
    await waitFor(() => expect(document.activeElement).toBe(s.opener));
  });

  // Invariant: when a listing removed the button meanwhile, the dialog stays and the focus goes to its section's
  // heading.
  it('the button gone: focus to the heading', async () => {
    const s = await fromShare();
    s.routes['GET api/apps'] = hubWith(lan({ containerInternal: false }));
    await tabReturn();
    await waitFor(() => expect(s.opener.isConnected).toBe(false));
    expect(screen.getByRole('dialog', { name: OPEN })).toBe(s.dialog);
    await close(s.user, s.dialog);
    await waitFor(() => expect(document.activeElement).toBe(within(s.page).getByRole('heading', { name: 'On other devices' })));
  });

  // Invariant: the listing is loaded once on close when the relay connected while the dialog was open, else not.
  it.each([['connected', 1, UP], ['no change', 0, relay()]] as const)('%s: %i reload', async (_, reloads, then) => {
    const s = await fromShare();
    s.routes['GET api/relay'] = then;
    await tabReturn();
    await waitFor(() => expect(s.asked()).toBeGreaterThan(1));
    const before = s.listed();
    await close(s.user, s.dialog);
    await act(async () => {});
    expect(s.listed() - before).toBe(reloads);
  });

  // Invariant: a request that fails says so.
  it('a failed request shows in the status', async () => {
    const s = await fromShare();
    s.routes['GET api/relay'] = () => json({ error: 'gone' }, 502);
    await tabReturn();
    expect(await within(s.dialog).findByText("Can't tell: code-hub doesn't answer (gone).")).toBeTruthy();
  });
});
