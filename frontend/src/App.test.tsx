import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { App as AppT, Tunnel } from '@/lib/types';
import { app, far, here, isOff, json, link, listing, passHold, says, setWidth, shared, stopClock, stubFetch } from '@/test/fixtures';

// The app's own page, which nearly all of these are about.
beforeEach(() => { history.replaceState(null, '', '/?app=web'); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); Reflect.deleteProperty(document, 'visibilityState'); });

// A tab-return refresh, as the browser signals it.
const tabReturn = () => act(async () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  document.dispatchEvent(new Event('visibilitychange'));
});
const gets = (calls: { method: string; url: string }[]) => calls.filter((c) => c.method === 'GET' && c.url === 'api/apps').length;
const writes = (calls: { method: string; url: string; body: unknown }[]) => calls.filter((c) => c.method !== 'GET');

const TUNNEL: Tunnel = { kind: 'tunnel', url: 'https://x.trycloudflare.com', auth: true, username: 'hub', password: 'pw', links: [link('https://x.trycloudflare.com', { openUrl: 'https://x.trycloudflare.com/?__hubauth=T', qrSvg: '<svg xmlns="http://www.w3.org/2000/svg"/>' })] };
const LAN: Tunnel = { kind: 'lan', url: 'https://192.0.2.1:5001', urls: ['https://192.0.2.1:5001'], auth: true, tls: true, username: 'hub', password: 'pw', links: [link('https://192.0.2.1:5001', { openUrl: 'https://192.0.2.1:5001/?__hubauth=T' })] };
const PORTS = /Funnel port/;
/** The ways to share, by the names of their buttons. */
const BY = { tailscale: /same address each time/, tunnel: /new address each time/, lan: /^Devices on this network/ };
const LAN_OPEN: Partial<Tunnel> = { auth: false, links: [link('https://192.0.2.1:5001')] };
const running = (over: Partial<AppT> = {}) => app({ id: 'web', status: 'running', port: 5000, routes: [{ name: 'web', path: '/', urls: ['http://127.0.0.1:5000/'] }], ...over });

describe('actions', () => {
  // Invariant: a failed action shows inline on its page (no browser alert), and the next action clears it.
  it('a failed Start shows an inline alert, never window.alert', async () => {
    const user = userEvent.setup();
    const alertSpy = vi.fn();
    vi.stubGlobal('alert', alertSpy);
    const { routes, calls } = stubFetch({
      'GET api/apps': listing([app({ id: 'web' })]),
      'POST api/apps/web/start': () => json({ error: 'port 3000 is busy' }, 409),
    });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    passHold();
    await user.click(within(page).getByRole('button', { name: 'Start' }));
    expect((await within(page).findByRole('alert')).textContent).toContain('port 3000 is busy');
    expect(alertSpy).not.toHaveBeenCalled();
    expect(writes(calls)).toStrictEqual([{ method: 'POST', url: 'api/apps/web/start', body: undefined }]);

    routes['POST api/apps/web/start'] = { id: 'web', status: 'starting' };
    passHold();
    await user.click(within(page).getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(within(page).queryByRole('alert')).toBeNull());
  });

  // Invariant: the inline error can be dismissed.
  it('the inline error dismisses', async () => {
    const user = userEvent.setup();
    stubFetch({ 'GET api/apps': listing([app({ id: 'web' })]), 'POST api/apps/web/start': () => json({ error: 'nope' }, 400) });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    passHold();
    await user.click(within(page).getByRole('button', { name: 'Start' }));
    await user.click(await within(page).findByRole('button', { name: 'Dismiss error' }));
    expect(within(page).queryByRole('alert')).toBeNull();
  });

  // Invariant: a tap on the network posts the mode for the id as one encoded path segment, then shows the share; an
  // unavailable mode is disabled and says why.
  it('the network posts {mode:"lan"} and shows the share', async () => {
    const user = userEvent.setup();
    history.replaceState(null, '', '/?app=web:k');
    const wt = running({ id: 'web:k', project: 'web', name: 'web', isWorktree: true, branch: 'feat' });
    const shareResponse: Tunnel = { ...LAN, ...LAN_OPEN, username: null, password: null };
    const { calls } = stubFetch({
      'GET api/apps': listing([app({ id: 'web' }), wt], { tailscaleAvailable: false }),
      'POST api/apps/web%3Ak/share': shareResponse,
    });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web — feat' });
    const tailscale = within(page).getByRole('button', { name: BY.tailscale });
    expect(isOff(tailscale)).toBe(true);
    expect(document.getElementById(tailscale.getAttribute('aria-describedby')!)?.textContent).toBe('tailscale not available');
    await user.click(within(page).getByRole('button', { name: BY.lan }));
    expect(await within(page).findByText('https://192.0.2.1:5001')).toBeTruthy();
    expect(within(page).getByRole('region', { name: 'Share' })).toBeTruthy();
    expect(writes(calls)).toStrictEqual([{ method: 'POST', url: 'api/apps/web%3Ak/share', body: { mode: 'lan' } }]);
  });

  // Invariant: tailscale asks for a Funnel port before sharing; a port another app holds is disabled saying who
  // holds it, and the chosen port is posted and shown on the share.
  it('Tailscale unfolds the Funnel ports; a port held by another app is disabled with "used by <app>"; :8443 posts {mode:"tailscale",funnelPort:8443} and the panel shows the :8443 URL and "port 8443"', async () => {
    const user = userEvent.setup();
    const share: Tunnel = { kind: 'tailscale', url: 'https://node.tailnet.ts.net:8443', funnelPort: 8443, auth: true, username: 'hub', password: 'pw', links: [link('https://node.tailnet.ts.net:8443', { openUrl: 'https://node.tailnet.ts.net:8443?__hubauth=T' })] };
    const { calls } = stubFetch({
      'GET api/apps': listing([running()], { tailscaleAvailable: true, funnelPorts: [{ port: 443, holder: 'api' }, { port: 8443, holder: null }, { port: 10000, holder: null }] }),
      'POST api/apps/web/share': share,
    });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    expect(within(page).queryByRole('group', { name: PORTS })).toBeNull();
    await user.click(within(page).getByRole('button', { name: BY.tailscale }));
    expect(writes(calls)).toStrictEqual([]);
    const row = within(page).getByRole('group', { name: PORTS });
    const held = within(row).getByRole('button', { name: ':443' });
    expect(isOff(held)).toBe(true);
    expect(document.getElementById(held.getAttribute('aria-describedby')!)?.textContent).toContain('used by api');
    expect(isOff(within(row).getByRole('button', { name: ':10000' }))).toBe(false);
    await user.click(within(row).getByRole('button', { name: ':8443' }));
    expect(await within(page).findByText('https://node.tailnet.ts.net:8443')).toBeTruthy();
    expect(within(page).getByText(/port 8443/)).toBeTruthy();
    expect(writes(calls)).toStrictEqual([{ method: 'POST', url: 'api/apps/web/share', body: { mode: 'tailscale', funnelPort: 8443 } }]);
  });

  // Invariant: with every Funnel port held by other apps, tailscale can't be picked, and says why.
  it('every Funnel port held by other apps disables tailscale with "all Funnel ports in use"', async () => {
    const user = userEvent.setup();
    stubFetch({ 'GET api/apps': listing([running()], { tailscaleAvailable: true, funnelPorts: [443, 8443, 10000].map((port) => ({ port, holder: 'api' })) }) });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    const tailscale = within(page).getByRole('button', { name: BY.tailscale });
    expect(isOff(tailscale)).toBe(true);
    expect(document.getElementById(tailscale.getAttribute('aria-describedby')!)?.textContent).toBe('all Funnel ports in use');
  });

  // Invariant: a refused share — a 409 for a held Funnel port included — shows the server's message on the page.
  it('a share 409 renders in the share panel\'s alert', async () => {
    const user = userEvent.setup();
    const error = "'other' already has a tailscale share on Funnel port 443 — stop sharing that app, or share on another port";
    stubFetch({ 'GET api/apps': listing([running()], { tailscaleAvailable: true }), 'POST api/apps/web/share': () => json({ error }, 409) });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    await user.click(within(page).getByRole('button', { name: BY.tailscale }));
    await user.click(within(page).getByRole('button', { name: ':443' }));
    expect((await within(page).findByRole('alert')).textContent).toBe(error);
  });

  // Invariant: a failed share shows its error in place of the panel.
  it('a failed share shows its error', async () => {
    const user = userEvent.setup();
    stubFetch({ 'GET api/apps': listing([running()]), 'POST api/apps/web/share': () => json({ error: 'cloudflared exited' }, 502) });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    await user.click(within(page).getByRole('button', { name: BY.tunnel }));
    expect((await within(page).findByRole('alert')).textContent).toBe('cloudflared exited');
  });

  // Invariant: Stop posts and clears the app's share state, so no defunct share lingers.
  it('Stop clears the share panel', async () => {
    const user = userEvent.setup();
    const { routes } = stubFetch({ 'GET api/apps': listing([running()]), 'POST api/apps/web/share': TUNNEL });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    routes['GET api/apps'] = listing([running({ tunnel: TUNNEL })]); // the listing after the share
    await user.click(within(page).getByRole('button', { name: BY.tunnel }));
    await within(page).findByText('https://x.trycloudflare.com');
    routes['POST api/apps/web/stop'] = { id: 'web', status: 'stopped' };
    routes['GET api/apps'] = listing([app({ id: 'web' })]);
    await user.click(within(page).getByRole('button', { name: 'Stop' }));
    const dialog = await screen.findByRole('dialog');
    passHold();
    await user.click(within(dialog).getByRole('button', { name: 'Stop and end share' }));
    await waitFor(() => expect(within(page).queryByText('https://x.trycloudflare.com')).toBeNull());
    expect(within(page).getByRole('button', { name: 'Start' })).toBeTruthy();
  });
});

describe('edit form', () => {
  // Invariant: a refresh does not disturb an open Edit form: the typed value and the focus survive it.
  it('typing in the Edit form keeps its value and focus across a tab-return refresh', async () => {
    const user = userEvent.setup();
    const { calls } = stubFetch({ 'GET api/apps': listing([running({ tunnel: TUNNEL })]) });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    await user.click(within(page).getByRole('button', { name: 'Edit' }));
    const userInput = within(page).getByLabelText('user') as HTMLInputElement;
    await user.clear(userInput);
    await user.type(userInput, 'alice');
    const before = gets(calls);
    await tabReturn();
    await waitFor(() => expect(gets(calls)).toBe(before + 1));
    const after = within(page).getByLabelText('user') as HTMLInputElement;
    expect(after).toBe(userInput);
    expect(after.value).toBe('alice');
    expect(document.activeElement).toBe(after);
  });

  // Invariant: Enter in the form saves: only the changed field is PATCHed, and the form closes.
  it('Enter saves the changed field and closes the form', async () => {
    const user = userEvent.setup();
    const { calls } = stubFetch({
      'GET api/apps': listing([running({ tunnel: TUNNEL })]),
      'PATCH api/apps/web/share/credentials': { id: 'web', username: 'hub', password: 'newpass', passwordIsDefault: false },
    });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    await user.click(within(page).getByRole('button', { name: 'Edit' }));
    const pass = within(page).getByLabelText('pass');
    await user.clear(pass);
    await user.type(pass, 'newpass{Enter}');
    await waitFor(() => expect(within(page).queryByRole('form', { name: 'Edit share login' })).toBeNull());
    expect(writes(calls)).toStrictEqual([{ method: 'PATCH', url: 'api/apps/web/share/credentials', body: { password: 'newpass' } }]);
  });

  // Invariant: turning LAN auth off PATCHes the gate only — no credentials PATCH — and the panel drops the creds.
  it('LAN: unticking Authentication PATCHes share/auth only', async () => {
    const user = userEvent.setup();
    const { routes, calls } = stubFetch({
      'GET api/apps': listing([running({ tunnel: LAN })]),
      'PATCH api/apps/web/share/auth': { id: 'web', auth: false },
    });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    await user.click(within(page).getByRole('button', { name: 'Edit' }));
    await user.click(within(page).getByRole('checkbox', { name: 'Authentication' }));
    expect(within(page).queryByLabelText('user')).toBeNull();
    routes['GET api/apps'] = listing([running({ tunnel: { ...LAN, ...LAN_OPEN } })]);
    await user.click(within(page).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(page).queryByRole('form', { name: 'Edit share login' })).toBeNull());
    expect(writes(calls)).toStrictEqual([{ method: 'PATCH', url: 'api/apps/web/share/auth', body: { enabled: false } }]);
    expect(within(page).queryByRole('button', { name: 'Copy pass' })).toBeNull();
    expect(within(within(page).getByRole('region', { name: 'Share' })).getByRole('link', { name: /open/i }).getAttribute('href')).toBe('https://192.0.2.1:5001/');
  });

  // Invariant: flipping TLS warns that Save re-shares, and Save re-shares with the auth and TLS choice.
  it('LAN: a TLS flip shows the re-share note and Save re-shares', async () => {
    const user = userEvent.setup();
    const reshared: Tunnel = { ...LAN, url: 'http://192.0.2.1:5002', urls: ['http://192.0.2.1:5002'], tls: false, links: [link('http://192.0.2.1:5002', { openUrl: 'http://192.0.2.1:5002/?__hubauth=N' })] };
    const { routes, calls } = stubFetch({
      'GET api/apps': listing([running({ tunnel: LAN })]),
      'POST api/apps/web/share': reshared,
      'PATCH api/apps/web/share/credentials': { id: 'web', username: 'hub', password: 'pw', passwordIsDefault: false },
    });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    await user.click(within(page).getByRole('button', { name: 'Edit' }));
    expect(within(page).queryByText(/Changing TLS re-shares/)).toBeNull();
    await user.click(within(page).getByRole('checkbox', { name: 'TLS (HTTPS)' }));
    expect(within(page).getByText(/^Changing TLS re-shares the app/)).toBeTruthy();
    routes['GET api/apps'] = listing([running({ tunnel: reshared })]);
    await user.click(within(page).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(page).queryByRole('form', { name: 'Edit share login' })).toBeNull());
    expect(writes(calls)).toStrictEqual([
      { method: 'POST', url: 'api/apps/web/share', body: { mode: 'lan', auth: true, tls: false } },
      { method: 'PATCH', url: 'api/apps/web/share/credentials', body: { username: 'hub', password: 'pw' } },
    ]);
    expect(within(within(page).getByRole('region', { name: 'Share' })).getByRole('link', { name: /open/i }).getAttribute('href')).toBe('http://192.0.2.1:5002/?__hubauth=N');
  });

  // Invariant: Cancel closes the form without a request.
  it('Cancel closes the form and sends nothing', async () => {
    const user = userEvent.setup();
    const { calls } = stubFetch({ 'GET api/apps': listing([running({ tunnel: TUNNEL })]) });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    await user.click(within(page).getByRole('button', { name: 'Edit' }));
    await user.click(within(page).getByRole('button', { name: 'Cancel' }));
    expect(within(page).queryByRole('form', { name: 'Edit share login' })).toBeNull();
    expect(writes(calls)).toStrictEqual([]);
  });
});

// A response held open until released, for observing the UI while a request is in flight.
function held<T>(reply: T) {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  return { release, reply: async () => { await gate; return json(reply); } };
}

describe('Stop', () => {
  // Invariant: a second tap where Start was can never stop or restart the app: the same spot holds
  // the main button in every phase.
  it('a second click where Start was sends no stop or restart in any phase', async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const stopped = app({ id: 'web', routes: [{ name: 'web', path: '/', urls: [] }] });
    const { routes, calls } = stubFetch({
      'GET api/apps': listing([stopped]),
      'POST api/apps/web/start': { id: 'web' },
      'GET api/apps/web/settled?until=started': async () => { await gate; return json({ id: 'web', settled: true }); },
    });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    const first = () => page.querySelector<HTMLElement>('[data-main]')!;
    const after = held(listing([app({ id: 'web', status: 'starting' })]));
    routes['GET api/apps'] = after.reply;
    const press = async () => { passHold(); await user.click(first()); };
    await press();
    await press(); // the start is in flight
    after.release();
    await within(page).findByText(/^Starting/);
    await press(); // starting
    routes['GET api/apps'] = listing([running()]);
    release();
    await within(page).findByText('Running');
    expect(first().textContent).toBe('Open');
    first().addEventListener('click', (e) => e.preventDefault()); // happy-dom would really fetch the app
    await press(); // up
    expect(writes(calls)).toStrictEqual([{ method: 'POST', url: 'api/apps/web/start', body: undefined }]);
  });

  // Invariant: an unshared app stops in one tap.
  it('Stop on an unshared app posts at once', async () => {
    const user = userEvent.setup();
    const { calls } = stubFetch({ 'GET api/apps': listing([running()]), 'POST api/apps/web/stop': { id: 'web', status: 'stopped' } });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    await user.click(within(page).getByRole('button', { name: 'Stop' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(writes(calls)).toStrictEqual([{ method: 'POST', url: 'api/apps/web/stop', body: undefined }]);
  });

  // Invariant: stopping a shared app first names the link that will die; nothing is sent until confirmed, and
  // Cancel sends nothing.
  it('Stop on a shared app posts only once confirmed', async () => {
    const user = userEvent.setup();
    const { calls } = stubFetch({ 'GET api/apps': listing([running({ tunnel: TUNNEL })]), 'POST api/apps/web/stop': { id: 'web', status: 'stopped' } });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    await user.click(within(page).getByRole('button', { name: 'Stop' }));
    let dialog = await screen.findByRole('dialog', { name: 'Stop web?' });
    passHold();
    expect(dialog.textContent).toContain(TUNNEL.url);
    expect(writes(calls)).toStrictEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    passHold();
    expect(writes(calls)).toStrictEqual([]);

    await user.click(within(page).getByRole('button', { name: 'Stop' }));
    dialog = await screen.findByRole('dialog', { name: 'Stop web?' });
    passHold();
    await user.click(within(dialog).getByRole('button', { name: 'Stop and end share' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes(calls)).toStrictEqual([{ method: 'POST', url: 'api/apps/web/stop', body: undefined }]);
  });
});

describe('Stop dialog', () => {
  // Invariant: the second tap of a double tap on Stop ends no share and closes nothing, on whichever control of the
  // dialog or beside it it lands; once the dialog has been there for the hold, the same tap counts.
  it.each(['Stop and end share', 'Cancel', 'Close', 'beside'])('a second tap at once on %s does nothing', async (where) => {
    const user = userEvent.setup();
    const { calls } = stubFetch({ 'GET api/apps': listing([running({ tunnel: TUNNEL })]), 'POST api/apps/web/stop': { id: 'web', status: 'stopped' } });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    passHold();
    stopClock();
    await user.click(within(page).getByRole('button', { name: 'Stop' }));
    const dialog = await screen.findByRole('dialog', { name: 'Stop web?' });
    await act(async () => { await new Promise((r) => { setTimeout(r); }); }); // from here the dialog hears presses beside it
    const tap = async () => {
      if (where !== 'beside') return user.click(within(dialog).getByRole('button', { name: where }));
      fireEvent.pointerDown(document.body, { pointerType: 'mouse' });
      fireEvent.click(document.body);
    };
    await tap();
    expect(screen.queryByRole('dialog')).toBe(dialog);
    expect(writes(calls)).toStrictEqual([]);
    passHold();
    await tap();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes(calls).map((c) => c.url)).toStrictEqual(where === 'Stop and end share' ? ['api/apps/web/stop'] : []);
  });

  // Invariant: the dialog asks about a share; once a listing shows that share gone, it closes and sends nothing.
  it('closes by itself when the share ends while it is open', async () => {
    const user = userEvent.setup();
    const { routes, calls } = stubFetch({ 'GET api/apps': listing([running({ tunnel: TUNNEL })]) });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    await user.click(within(page).getByRole('button', { name: 'Stop' }));
    await screen.findByRole('dialog', { name: 'Stop web?' });
    routes['GET api/apps'] = listing([running()]);
    await tabReturn();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes(calls)).toStrictEqual([]);
  });
});

describe('busy state', () => {
  // Invariant: after an action, its controls stay disabled until the refreshed listing has landed, so a second
  // click cannot repeat the action against the pre-action listing.
  it('Stop stays disabled until the post-action listing arrives', async () => {
    const user = userEvent.setup();
    const { routes, calls } = stubFetch({ 'GET api/apps': listing([running()]), 'POST api/apps/web/stop': { id: 'web', status: 'stopped' } });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    const after = held(listing([app({ id: 'web' })]));
    routes['GET api/apps'] = after.reply;
    const before = gets(calls);
    await user.click(within(page).getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(gets(calls)).toBe(before + 1));
    await act(async () => {});
    const stop = within(page).getByRole('button', { name: 'Stop' }) as HTMLButtonElement;
    expect(isOff(stop)).toBe(true);
    await user.click(stop);
    expect(writes(calls)).toStrictEqual([{ method: 'POST', url: 'api/apps/web/stop', body: undefined }]);
    after.release();
    expect(await within(page).findByRole('button', { name: 'Start' })).toBeTruthy();
    expect(isOff(within(page).getByRole('button', { name: 'Start' }))).toBe(false);
  });

  // Invariant: while an action is in flight every control of that app is disabled.
  it('an in-flight Restart disables Stop, Restart and the ways to share', async () => {
    const user = userEvent.setup();
    const post = held({ id: 'web', status: 'starting' });
    const { calls } = stubFetch({ 'GET api/apps': listing([running()]), 'POST api/apps/web/restart': post.reply });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    await user.click(within(page).getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    for (const name of ['Stop', 'Restart', BY.tailscale, BY.tunnel, BY.lan]) {
      expect(isOff(within(page).getByRole('button', { name })), String(name)).toBe(true);
    }
    post.release();
    await waitFor(() => expect(isOff(within(page).getByRole('button', { name: 'Restart' }))).toBe(false));
  });
});

describe('share lifecycle', () => {
  // Shares the app in-session over LAN and opens the Edit form, so the app has both share state and a draft.
  async function sharedAndEditing(extra: Record<string, unknown> = {}) {
    const user = userEvent.setup();
    const stub = stubFetch({ 'GET api/apps': listing([running()]), 'POST api/apps/web/share': LAN, ...extra });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    await user.click(within(page).getByRole('button', { name: BY.lan }));
    await user.click(await within(page).findByRole('button', { name: 'Edit' }));
    within(page).getByRole('form', { name: 'Edit share login' });
    return { user, page, ...stub };
  }
  const reshareOpensNoForm = async (user: ReturnType<typeof userEvent.setup>, page: HTMLElement) => {
    await user.click(within(page).getByRole('button', { name: BY.lan }));
    await within(page).findByRole('region', { name: 'Share' });
    expect(within(page).queryByRole('form', { name: 'Edit share login' })).toBeNull();
  };

  // Invariant: Restart posts `restart` and keeps the share panel and an open Edit form with what was typed.
  it('Restart posts restart and keeps the share panel and the draft', async () => {
    const { user, page, calls, routes } = await sharedAndEditing({ 'POST api/apps/web/restart': { id: 'web', status: 'starting' } });
    routes['GET api/apps'] = listing([running({ tunnel: LAN })]);
    const username = () => within(within(page).getByRole('form', { name: 'Edit share login' })).getByRole('textbox', { name: /user/i }) as HTMLInputElement;
    await user.clear(username());
    await user.type(username(), 'typed');
    await user.click(within(page).getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(isOff(within(page).getByRole('button', { name: 'Restart' }))).toBe(false));
    expect(writes(calls).map((c) => `${c.method} ${c.url}`)).toStrictEqual(['POST api/apps/web/share', 'POST api/apps/web/restart']);
    expect(username().value).toBe('typed');
  });

  // Invariant: a share the restart ended is not brought back by the reply still held from sharing it.
  it('Restart drops the held share reply, so a listing without the share shows none', async () => {
    const { user, page } = await sharedAndEditing({ 'POST api/apps/web/restart': { id: 'web', status: 'starting' } });
    await user.click(within(page).getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(within(page).queryByRole('region', { name: 'Share' })).toBeNull());
  });

  // Invariant: Stop sharing sends DELETE and drops the app's share state and draft.
  it('Stop sharing deletes the share and clears the share and the draft', async () => {
    const { user, page, calls } = await sharedAndEditing({ 'DELETE api/apps/web/share': { id: 'web', tunnel: null } });
    await user.click(within(page).getByRole('button', { name: 'Stop sharing' }));
    await waitFor(() => expect(within(page).queryByRole('region', { name: 'Share' })).toBeNull());
    expect(writes(calls).map((c) => `${c.method} ${c.url}`)).toStrictEqual(['POST api/apps/web/share', 'DELETE api/apps/web/share']);
    await reshareOpensNoForm(user, page);
  });

  // Invariant: Tailscale unfolds its ports and folds them again, sending nothing, and an unfolded row outlives a refresh.
  it('the Funnel ports unfold and fold, and stay through a refresh', async () => {
    const user = userEvent.setup();
    const { calls } = stubFetch({ 'GET api/apps': listing([running()], { tailscaleAvailable: true }) });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    const tailscale = within(page).getByRole('button', { name: BY.tailscale });
    expect(tailscale.getAttribute('aria-expanded')).toBe('false');
    await user.click(tailscale);
    expect(tailscale.getAttribute('aria-expanded')).toBe('true');
    await tabReturn();
    within(page).getByRole('group', { name: PORTS });
    await user.click(tailscale);
    expect(within(page).queryByRole('group', { name: PORTS })).toBeNull();
    expect(writes(calls)).toStrictEqual([]);
  });

  // Invariant: a share that failed says so and leaves the ways there to try again; but over a share that the app has by
  // then, that share shows, and nothing that would end it unasked.
  it('after a failure: the ways again, or the share there is', async () => {
    const user = userEvent.setup();
    const { routes } = stubFetch({ 'GET api/apps': listing([running()]), 'POST api/apps/web/share': () => json({ error: 'boom' }, 502) });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    await user.click(within(page).getByRole('button', { name: BY.tunnel }));
    expect((await within(page).findByRole('alert')).textContent).toBe('boom');
    expect(isOff(within(page).getByRole('button', { name: BY.tunnel }))).toBe(false);
    routes['GET api/apps'] = listing([running({ tunnel: LAN })]);
    await tabReturn();
    expect(await within(page).findByRole('region', { name: 'Share' })).toBeTruthy();
    expect(within(page).getByRole('alert').textContent).toBe('boom');
    expect(within(page).queryByRole('button', { name: BY.tunnel })).toBeNull();
  });

  // Invariant: after an in-session share, Save leaves the panel showing the listing's links — not the share
  // response's — and the new login.
  it('Save after an in-session share shows the listed links and the new login', async () => {
    const linked = (mark: string): Tunnel => ({ ...TUNNEL, links: [link(TUNNEL.url, { openUrl: `${TUNNEL.url}/?__hubauth=${mark}`, qrSvg: `<svg xmlns="http://www.w3.org/2000/svg"><desc>${mark}</desc></svg>` })] });
    const patched = { id: 'web', username: 'alice', password: 'pw', passwordIsDefault: false };
    const user = userEvent.setup();
    const { routes } = stubFetch({ 'GET api/apps': listing([running()]), 'POST api/apps/web/share': linked('from-share'), 'PATCH api/apps/web/share/credentials': patched });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    routes['GET api/apps'] = listing([running({ tunnel: linked('from-list') })]);
    await user.click(within(page).getByRole('button', { name: BY.tunnel }));
    await user.click(await within(page).findByRole('button', { name: 'Edit' }));
    const userInput = within(page).getByLabelText('user');
    await user.clear(userInput);
    routes['GET api/apps'] = listing([running({ tunnel: { ...linked('from-list'), username: 'alice' } })]);
    await user.type(userInput, 'alice{Enter}');
    await waitFor(() => expect(within(page).queryByRole('form', { name: 'Edit share login' })).toBeNull());
    const share = within(page).getByRole('region', { name: 'Share' });
    const qr = within(share).getByRole('button', { name: 'Enlarge QR code' }).querySelector('img')!;
    expect(decodeURIComponent(qr.getAttribute('src')!)).toContain('from-list');
    expect(within(share).getByRole('link', { name: /open/i }).getAttribute('href')).toBe(`${TUNNEL.url}/?__hubauth=from-list`);
    expect(within(share).getByText('alice')).toBeTruthy();
  });

  // Invariant: once the listing has had a share, the in-session share response no longer stands in for it: a share
  // gone from a later listing (unshared elsewhere, a hub restart) leaves nothing on offer.
  it('a share made here and gone from a later listing is not offered again', async () => {
    const user = userEvent.setup();
    const { routes } = stubFetch({ 'GET api/apps': listing([running()]), 'POST api/apps/web/share': TUNNEL });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    // Held until the panel shows the reply, so the listing with the share arrives in a later render.
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    routes['GET api/apps'] = async () => { await gate; return json(listing([running({ tunnel: TUNNEL })])); };
    await user.click(within(page).getByRole('button', { name: BY.tunnel }));
    await within(page).findByRole('region', { name: 'Share' });
    await act(async () => release());
    routes['GET api/apps'] = listing([running()]);
    await tabReturn();
    await waitFor(() => expect(within(page).queryByRole('region', { name: 'Share' })).toBeNull());
    expect(within(page).getByRole('button', { name: BY.tunnel })).toBeTruthy();
  });

  // Invariant: the same holds for a re-share's response whose own reload failed, the listing having had the app's share.
  it('a re-share whose reload failed is not offered once a later listing lacks the share', async () => {
    const user = userEvent.setup();
    const { routes } = stubFetch({
      'GET api/apps': listing([running({ tunnel: LAN })]),
      'POST api/apps/web/share': { ...LAN, tls: false },
      'PATCH api/apps/web/share/credentials': { id: 'web', username: 'hub', password: 'pw', passwordIsDefault: false },
    });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    await user.click(within(page).getByRole('button', { name: 'Edit' }));
    await user.click(within(page).getByRole('checkbox', { name: 'TLS (HTTPS)' }));
    routes['GET api/apps'] = () => json({ error: 'down' }, 502);
    await user.click(within(page).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(page).queryByRole('form', { name: 'Edit share login' })).toBeNull());
    routes['GET api/apps'] = listing([running()]);
    await tabReturn();
    await waitFor(() => expect(within(page).queryByRole('region', { name: 'Share' })).toBeNull());
  });

  // Invariant: the chosen route is the user's, not the listing's: a reload keeps it.
  it('the chosen route survives a list reload', async () => {
    const tunnel: Tunnel = { ...TUNNEL, links: [link(TUNNEL.url), link(`${TUNNEL.url}/edit`, { name: 'Editor', path: '/edit' })] };
    const user = userEvent.setup();
    const { calls } = stubFetch({ 'GET api/apps': listing([running({ tunnel })]) });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    await user.click(within(page).getByRole('radio', { name: /^Editor/ }));
    const before = gets(calls);
    await tabReturn();
    await waitFor(() => expect(gets(calls)).toBe(before + 1));
    const share = within(page).getByRole('region', { name: 'Share' });
    expect(within(share).getByRole('link', { name: /open/i }).getAttribute('href')).toBe(`${TUNNEL.url}/edit`);
  });

  // Invariant: it outlives a visit to the list too.
  it('the chosen route survives a visit to the list', async () => {
    const user = userEvent.setup();
    stubFetch({ 'GET api/apps': listing([running({ tunnel: { ...TUNNEL, links: [link(TUNNEL.url), link(`${TUNNEL.url}/edit`, { name: 'Editor', path: '/edit' })] } })]) });
    render(<App />);
    await user.click(await screen.findByRole('radio', { name: /^Editor/ }));
    await user.click(screen.getByRole('button', { name: 'Back to list' }));
    await user.click(await screen.findByRole('button', { name: says(/^web, /) }));
    expect((screen.getByRole('radio', { name: /^Editor/ }) as HTMLInputElement).checked).toBe(true);
  });
});

describe('edit form details', () => {
  // Invariant: Cancel discards typed changes without submitting the form.
  it('Cancel after typing sends nothing and closes the form', async () => {
    const user = userEvent.setup();
    const { calls } = stubFetch({ 'GET api/apps': listing([running({ tunnel: TUNNEL })]) });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    await user.click(within(page).getByRole('button', { name: 'Edit' }));
    const pass = within(page).getByLabelText('pass');
    await user.clear(pass);
    await user.type(pass, 'typed-but-cancelled');
    await user.click(within(page).getByRole('button', { name: 'Cancel' }));
    expect(within(page).queryByRole('form', { name: 'Edit share login' })).toBeNull();
    await act(async () => {});
    expect(writes(calls)).toStrictEqual([]);
    await user.click(within(page).getByRole('button', { name: 'Edit' }));
    expect((within(page).getByLabelText('pass') as HTMLInputElement).value).toBe('pw');
  });

  // Invariant: the Edit form's submit — by Enter in a field or by Save — is handled in script and never
  // submits natively (the CSP's form-action 'none' would block a native submit anyway).
  it('submitting the Edit form, by Enter or by Save, prevents the native submit', async () => {
    const user = userEvent.setup();
    const submits: boolean[] = [];
    // Registered on document, so it runs after React's root listener has handled the event.
    const onSubmit = (e: Event) => submits.push(e.defaultPrevented);
    document.addEventListener('submit', onSubmit);
    try {
      stubFetch({
        'GET api/apps': listing([running({ tunnel: TUNNEL })]),
        'PATCH api/apps/web/share/credentials': { id: 'web', username: 'hub', password: 'x', passwordIsDefault: false },
      });
      render(<App />);
      const page = await screen.findByRole('article', { name: 'web' });
      await user.click(within(page).getByRole('button', { name: 'Edit' }));
      await user.type(within(page).getByLabelText('pass'), '{Enter}');
      await waitFor(() => expect(within(page).queryByRole('form', { name: 'Edit share login' })).toBeNull());
      await user.click(within(page).getByRole('button', { name: 'Edit' }));
      await user.click(within(page).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(within(page).queryByRole('form', { name: 'Edit share login' })).toBeNull());
      expect(submits).toStrictEqual([true, true]);
    } finally {
      document.removeEventListener('submit', onSubmit);
    }
  });

  // Invariant: the live share's Edit form no longer offers saving its login as the default (Settings owns it).
  it('the Edit form has no save-as-default checkbox', async () => {
    const user = userEvent.setup();
    stubFetch({ 'GET api/apps': listing([running({ tunnel: LAN })]) });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    await user.click(within(page).getByRole('button', { name: 'Edit' }));
    const form = within(page).getByRole('form', { name: 'Edit share login' });
    expect(within(form).getAllByRole('checkbox').map((c) => c.getAttribute('aria-label') ?? form.querySelector(`label[for="${c.id}"]`)?.textContent)).toStrictEqual(['Authentication', 'TLS (HTTPS)']);
    expect(within(form).queryByText(/default login/)).toBeNull();
  });

  // Invariant: a draft whose app left the listing is dropped, so it does not reopen when the app comes back.
  it('a draft of an app that left the listing does not come back with it', async () => {
    const user = userEvent.setup();
    const { routes, calls } = stubFetch({ 'GET api/apps': listing([running({ tunnel: TUNNEL })]) });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    await user.click(within(page).getByRole('button', { name: 'Edit' }));
    const poll = async (apps: AppT[]) => {
      routes['GET api/apps'] = listing(apps);
      const before = gets(calls);
      await tabReturn();
      await waitFor(() => expect(gets(calls)).toBe(before + 1));
      await act(async () => {});
    };
    await poll([]);
    expect(screen.queryByRole('article', { name: 'web' })).toBeNull();
    await poll([running({ tunnel: TUNNEL })]);
    const back = await screen.findByRole('article', { name: 'web' });
    expect(within(back).queryByRole('form', { name: 'Edit share login' })).toBeNull();
    expect(within(back).getByRole('button', { name: 'Edit' })).toBeTruthy();
  });

  // Invariant: so are the settings draft, the log and the chosen route.
  it('nor do its settings draft, log and chosen route', async () => {
    const user = userEvent.setup();
    const there = running({ tunnel: { ...TUNNEL, links: [link(TUNNEL.url), link(`${TUNNEL.url}/edit`, { name: 'Editor', path: '/edit' })] } });
    const { routes } = stubFetch({ 'GET api/apps': listing([there]), 'GET api/apps/web/log': { text: 'line 1', cut: false } });
    render(<App />);
    await user.click(await screen.findByRole('radio', { name: /^Editor/ }));
    await user.click(screen.getByRole('button', { name: 'Show log' }));
    await screen.findByText('line 1');
    await user.click(screen.getByRole('button', { name: 'Edit settings' }));
    routes['GET api/apps'] = listing([]);
    await tabReturn();
    await screen.findByRole('heading', { name: 'No such app' });
    routes['GET api/apps'] = listing([there]);
    await tabReturn();
    expect(((await screen.findByRole('radio', { name: /^Editor/ })) as HTMLInputElement).checked).toBe(false);
    expect(screen.getByRole('button', { name: 'Show log' })).toBeTruthy();
    expect(screen.queryByText('line 1')).toBeNull();
    expect(screen.queryByRole('form', { name: 'App settings' })).toBeNull();
  });
});

describe('transitions and automation', () => {
  // Invariant: a Start's transition reaches the page with no poll: the starting listing opens one settle wait,
  // and the listing loaded after it shows the app running.
  it('Start: starting → one wait on the start → the next listing shows running', async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { routes, calls } = stubFetch({
      'GET api/apps': listing([app({ id: 'web' })]),
      'POST api/apps/web/start': { id: 'web' },
      'GET api/apps/web/settled?until=started': async () => { await gate; return json({ id: 'web', settled: true }); },
    });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    routes['GET api/apps'] = listing([app({ id: 'web', status: 'starting' })]);
    passHold();
    await user.click(within(page).getByRole('button', { name: 'Start' }));
    await within(page).findByText(/^Starting/);
    const settles = () => calls.filter((c) => c.url === 'api/apps/web/settled?until=started').length;
    await waitFor(() => expect(settles()).toBe(1));
    routes['GET api/apps'] = listing([running()]);
    release();
    expect(await within(page).findByText('Running')).toBeTruthy();
    expect(settles()).toBe(1);
  });

  // Invariant: the page reads running as soon as the app is up, while its auto-share is still coming up.
  it('Start with an auto-share: the page is up on readiness, the share still pending', async () => {
    const start = held({ id: 'web', settled: true });
    const { routes } = stubFetch({
      'GET api/apps': listing([app({ id: 'web', status: 'starting', autoShareStatus: 'pending' })]),
      'GET api/apps/web/settled?until=started': start.reply,
      'GET api/apps/web/settled': () => new Promise(() => {}),
    });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    routes['GET api/apps'] = listing([running({ autoShareStatus: 'pending' })]);
    start.release();
    expect(await within(page).findByRole('link', { name: 'Open' })).toBeTruthy();
    expect(within(page).getByText('Making the link…')).toBeTruthy();
  });

  // Invariant: a starting app counts the seconds from the age the server gives.
  it('a starting app shows how long ago the start was asked for', async () => {
    stubFetch({ 'GET api/apps': listing([app({ id: 'web', status: 'starting', startingForMs: 4000 })]) });
    render(<App />);
    expect(within(await screen.findByRole('article', { name: 'web' })).getByText(/^Starting, [4-9] s$/)).toBeTruthy();
  });

  // Invariant: the page shows an auto-share in flight as a status, and its failure as an alert with the reason.
  it('auto-share pending shows "Making the link…", failed shows the error', async () => {
    const user = userEvent.setup();
    const { routes } = stubFetch({
      'GET api/apps': listing([running({ autoShareStatus: 'pending' })]),
      'GET api/apps/web/settled': { id: 'web', settled: false },
    });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    expect(within(page).getByRole('status').textContent).toBe('Making the link…');
    routes['GET api/apps'] = listing([running({ autoShareStatus: 'failed', autoShareError: "'other' already has a tailscale share" })]);
    await tabReturn();
    const alert = await within(page).findByRole('alert');
    expect(alert.textContent).toContain('Sharing failed');
    expect(alert.textContent).toContain("'other' already has a tailscale share");
  });

  // Invariant: the always-on app surfaces its auto-share outcome like any other: pending as a status with no
  // way to share, failed as an alert with the reason.
  it('always-on: auto-share pending and failed show on its page', async () => {
    history.replaceState(null, '', '/?app=code-conductor');
    const conductor = (over: Partial<AppT>) => running({ id: 'code-conductor', alwaysOn: true, ...over });
    const { routes } = stubFetch({
      'GET api/apps': listing([conductor({ autoShareStatus: 'pending' })]),
      'GET api/apps/code-conductor/settled': { id: 'code-conductor', settled: false },
    });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'code-conductor' });
    expect(within(page).getByRole('status').textContent).toBe('Making the link…');
    expect(within(page).queryByRole('button', { name: BY.tunnel })).toBeNull();
    routes['GET api/apps'] = listing([conductor({ autoShareStatus: 'failed', autoShareError: 'cloudflared is not installed' })]);
    await tabReturn();
    const alert = await within(page).findByRole('alert');
    expect(alert.textContent).toContain('Sharing failed');
    expect(alert.textContent).toContain('cloudflared is not installed');
  });

  // Invariant: there is no way to share while the app is starting or its auto-share is running, and every way once
  // neither holds.
  it.each([['starting', { status: 'starting' }], ['with an auto-share pending', { status: 'running', autoShareStatus: 'pending' }]] as const)('no way to share an app that is %s', async (_, over) => {
    const { routes } = stubFetch({ 'GET api/apps': listing([app({ id: 'web', ...over })]) });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    expect(within(page).queryByRole('button', { name: BY.tunnel })).toBeNull();
    routes['GET api/apps'] = listing([running()]);
    await tabReturn();
    expect(isOff(await within(page).findByRole('button', { name: BY.tunnel }))).toBe(false);
  });

  // Invariant: a failed boot auto-start is visible on the page.
  it('autoStartError shows as an alert on the page', async () => {
    stubFetch({ 'GET api/apps': listing([app({ id: 'web', autoStartError: 'port 3000 is already in use' })]) });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    expect(within(page).getByRole('alert').textContent).toContain('port 3000 is already in use');
  });
});

describe('pinning', () => {
  const button = (name: string) => within(screen.getByRole('article')).getByRole('button', { name });
  async function mount(routes: Parameters<typeof stubFetch>[0]) {
    const user = userEvent.setup();
    const stub = stubFetch(routes);
    render(<App />);
    await screen.findByRole('article', { name: 'web' });
    return { user, ...stub };
  }

  // Invariant: Pin PUTs and Unpin DELETEs, and which of them the button is comes from the listing.
  it('Pin and unpin send their request, and the button follows the new listing', async () => {
    const { user, routes, calls } = await mount({
      'GET api/apps': listing([running()]),
      'PUT api/apps/web/pin': { pins: ['web'] },
      'DELETE api/apps/web/pin': { pins: [] },
    });
    routes['GET api/apps'] = listing([running()], { pins: ['web'] });
    await user.click(button('Pin'));
    await waitFor(() => expect(button('Unpin')).toBeTruthy());
    await waitFor(() => expect(isOff(button('Unpin'))).toBe(false));
    routes['GET api/apps'] = listing([running()]);
    await user.click(button('Unpin'));
    await waitFor(() => expect(button('Pin')).toBeTruthy());
    expect(writes(calls).map((c) => `${c.method} ${c.url}`)).toStrictEqual(['PUT api/apps/web/pin', 'DELETE api/apps/web/pin']);
  });

  // Invariant: the always-on host conductor's page has Pin, and Pin pins it: the request names it and the button becomes Unpin.
  it('the always-on host pins from its page', async () => {
    history.replaceState(null, '', '/?app=code-conductor');
    const user = userEvent.setup();
    const host = running({ id: 'code-conductor', name: 'code-conductor', alwaysOn: true });
    const { routes, calls } = stubFetch({
      'GET api/apps': listing([host]),
      'PUT api/apps/code-conductor/pin': { pins: ['code-conductor'] },
    });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'code-conductor' });
    routes['GET api/apps'] = listing([host], { pins: ['code-conductor'] });
    await user.click(within(page).getByRole('button', { name: 'Pin' }));
    await waitFor(() => expect(within(page).getByRole('button', { name: 'Unpin' })).toBeTruthy());
    expect(writes(calls).map((c) => `${c.method} ${c.url}`)).toStrictEqual(['PUT api/apps/code-conductor/pin']);
  });

  // Invariant: while another action of the app runs, its Pin button is aria-disabled and sends nothing.
  it('Pin is off while a Restart is in flight', async () => {
    const post = held({ id: 'web', status: 'starting' });
    const { user, calls } = await mount({ 'GET api/apps': listing([running()]), 'POST api/apps/web/restart': post.reply });
    await user.click(button('Restart'));
    expect(isOff(button('Pin'))).toBe(true);
    await user.click(button('Pin'));
    expect(writes(calls).map((c) => c.url)).toStrictEqual(['api/apps/web/restart']);
    post.release();
    await waitFor(() => expect(isOff(button('Pin'))).toBe(false));
  });

  // Invariant: pinning an app leaves its open Edit form in place: the same input, with the typed value.
  it('an open Edit form survives pinning its app', async () => {
    const apps = [app({ id: 'api' }), running({ tunnel: TUNNEL })];
    const { user, routes } = await mount({ 'GET api/apps': listing(apps), 'PUT api/apps/web/pin': { pins: ['web'] } });
    await user.click(button('Edit'));
    const input = within(screen.getByRole('article', { name: 'web' })).getByLabelText('user') as HTMLInputElement;
    await user.clear(input);
    await user.type(input, 'alice');
    routes['GET api/apps'] = listing(apps, { pins: ['web'] });
    await user.click(button('Pin'));
    await waitFor(() => expect(button('Unpin')).toBeTruthy());
    expect(within(screen.getByRole('article', { name: 'web' })).getByLabelText('user')).toBe(input);
    expect(input.value).toBe('alice');
  });

  // Invariant: a refresh under an open settings form keeps its draft.
  it('an open Settings draft survives a refresh', async () => {
    const { user, routes, calls } = await mount({ 'GET api/apps': listing([running()]) });
    await user.click(button('Edit settings'));
    const form = await screen.findByRole('form', { name: 'App settings' });
    const input = within(form).getByPlaceholderText('hub') as HTMLInputElement;
    await user.type(input, 'alice');
    routes['GET api/apps'] = listing([running()], { pins: ['web'] });
    const before = gets(calls);
    await tabReturn();
    await waitFor(() => expect(gets(calls)).toBe(before + 1));
    expect(within(screen.getByRole('form', { name: 'App settings' })).getByPlaceholderText('hub')).toBe(input);
    expect(input.value).toBe('alice');
  });
});

describe('on a device that can\'t reach the app', () => {
  const S = 'https://s.example';
  // Invariant: one tap and one choice lead from Start to an Open that works, by one request, with nothing to press between.
  it('Start, the question, a spinner, Open', async () => {
    const user = userEvent.setup();
    const up = (h: Partial<AppT['here']>, over: Partial<AppT> = {}) => listing([running({ here: far({ openVia: { mode: 'tunnel' }, ...h }), ...over })]);
    let settle = () => {};
    const { routes, calls } = stubFetch({
      'GET api/apps': listing([app({ id: 'web', here: far() })]),
      'POST api/apps/web/reach': () => { routes['GET api/apps'] = up({ link: 'wait' }); return json({ id: 'web' }); },
      'GET api/apps/web/settled': () => new Promise<Response>((r) => { settle = () => r(json({ id: 'web', settled: true })); }),
    });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    passHold();
    await user.click(within(page).getByRole('button', { name: 'Start' }));
    const dialog = await screen.findByRole('dialog');
    passHold();
    await user.click(within(dialog).getByRole('button', { name: /new address each time/ }));
    const spinner = await within(page).findByRole('button', { name: /^Making the link/ });
    expect(isOff(spinner)).toBe(true);
    expect(within(page).queryByRole('link', { name: 'Open' })).toBeNull();
    routes['GET api/apps'] = up({ link: 'yes' }, { tunnel: shared(S) });
    await act(async () => settle());
    const opens = await within(page).findAllByRole('link', { name: 'Open' }); // the main button's and the share's
    expect(new Set(opens.map((a) => a.getAttribute('href')))).toStrictEqual(new Set([`${S}/?__hubauth=t`]));
    expect(within(page).queryByRole('button', { name: /^Making the link/ })).toBeNull();
    expect(writes(calls)).toStrictEqual([{ method: 'POST', url: 'api/apps/web/reach', body: { mode: 'tunnel', ends: null } }]);
  });

  // Invariant: the page says how the project's other devices open it, why a link failed, and offers another way.
  it('On other devices: the answer, the reason, another way', async () => {
    const user = userEvent.setup();
    stubFetch({ 'GET api/apps': listing([running({ here: far({ linkError: 'cloudflared is gone.', openVia: { mode: 'tunnel' } }) })]) });
    render(<App />);
    const page = within(await screen.findByRole('article', { name: 'web' }));
    expect(page.getByText(/a Cloudflare link/)).toBeTruthy();
    expect(page.getByRole('alert').textContent).toContain('cloudflared is gone.');
    await user.click(page.getByRole('button', { name: 'Share another way' }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  // Invariant: a link that wasn't seen to answer is offered as any other, in the list and on the app's page, which says that it isn't confirmed
  // and reports no failure.
  it('a link not seen to answer: Open, with a note', async () => {
    history.replaceState(null, '', '/');
    const user = userEvent.setup();
    stubFetch({ 'GET api/apps': listing([running({ tunnel: shared(S), here: far({ link: 'yes', linkUnsure: true }) }), app({ id: 'api' })]) });
    render(<App />);
    expect((await screen.findByRole('link', { name: /^Open web/ })).getAttribute('href')).toBe(`${S}/?__hubauth=t`);
    await user.click(screen.getByRole('button', { name: says(/^web, .*not confirmed/) }));
    const page = within(await screen.findByRole('article', { name: 'web' }));
    expect(page.getByText(/couldn't confirm.*try again/)).toBeTruthy();
    for (const a of page.getAllByRole('link', { name: 'Open' })) expect(a.getAttribute('href')).toBe(`${S}/?__hubauth=t`);
    expect(page.queryByRole('alert')).toBeNull();
    expect(page.queryByRole('button', { name: /so this device can open it/ })).toBeNull();
  });

  // Invariant: a tap before the page knows whether it reaches the app waits for that, and then doesn't ask needlessly.
  it('Start while the browser check runs: decides by its answer', async () => {
    const user = userEvent.setup();
    const CHECK = 'http://172.17.0.2:9/';
    let answer = () => {};
    const { calls } = stubFetch({
      'GET api/apps': listing([app({ id: 'web', here: here({ direct: 'check' }) })], { bridgeCheckUrl: CHECK }),
      [`GET ${CHECK}`]: () => new Promise<Response>((r) => { answer = () => r(new Response()); }),
      'POST api/apps/web/start': { id: 'web' },
    });
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web' });
    passHold();
    await user.click(within(page).getByRole('button', { name: 'Start' }));
    expect(writes(calls)).toStrictEqual([]);
    await act(async () => answer());
    await waitFor(() => expect(writes(calls).map((c) => c.url)).toStrictEqual(['api/apps/web/start']));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls.filter((c) => c.url === CHECK)).toHaveLength(1);
  });
});

describe('on a wide screen', () => {
  const pane = (name: string) => within(document.querySelector<HTMLElement>(`[data-pane=${name}]`)!);
  const open = async (apps: AppT[], more: Parameters<typeof stubFetch>[0] = {}) => {
    setWidth(1280);
    const stub = stubFetch({ 'GET api/apps': listing(apps), ...more });
    render(<App />);
    await screen.findByRole('button', { name: 'Edit settings' });
    return { user: userEvent.setup(), ...stub };
  };

  // Invariant: the list and the page show together, and the row of the open app alone is the current one, also after another
  // one is opened from the list.
  it('the open app is the current row', async () => {
    const { user } = await open([running(), app({ id: 'api' })]);
    const current = () => pane('list').getAllByRole('button').filter((b) => b.getAttribute('aria-current') === 'page').map((b) => b.dataset.row);
    expect(pane('page').getByRole('article', { name: 'web' })).toBeTruthy();
    expect(current()).toStrictEqual(['web']);
    await user.click(pane('list').getByRole('button', { name: says(/^api, /) }));
    expect(pane('page').getByRole('article', { name: 'api' })).toBeTruthy();
    expect(current()).toStrictEqual(['api']);
    await user.click(screen.getByRole('button', { name: 'Back to list' }));
    await waitFor(() => expect(screen.queryByRole('article')).toBeNull());
    expect(current()).toStrictEqual([]);
  });

  // Invariant: what is typed in a form stays as it is, in the same field with the focus, when the window gets narrow and wide;
  // so does what is in the search.
  it('typed text survives a change of width, both ways', async () => {
    const { user } = await open([running({ tunnel: TUNNEL }), app({ id: 'api' })]);
    await user.type(screen.getByRole('searchbox'), 'web');
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const field = screen.getByLabelText('user') as HTMLInputElement;
    await user.type(field, 'x');
    await user.click(screen.getByRole('button', { name: 'Edit settings' }));
    act(() => field.focus());
    for (const width of [412, 1280]) {
      act(() => { setWidth(width); });
      expect(field.isConnected).toBe(true);
      expect(field.value).toBe('hubx');
      expect(document.activeElement).toBe(field);
      expect(screen.getByRole('form', { name: /settings/i })).toBeTruthy();
      expect(screen.queryByRole('searchbox') !== null).toBe(width === 1280);
    }
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('web');
  });

  // Invariant: with the list on screen the changes of every app are announced, and a refused start once: by the alert on the
  // app's page where that is open, else in words.
  it('what is announced', async () => {
    const refuse = () => json({ error: 'port is busy' }, 409);
    const { user, routes } = await open([app({ id: 'web' }), app({ id: 'api' }), app({ id: 'db' })], { 'POST api/apps/web/start': refuse, 'POST api/apps/api/start': refuse });
    const said = () => document.querySelector('[aria-live=polite]')!.textContent;
    passHold();
    await user.click(pane('page').getByRole('button', { name: 'Start' }));
    expect((await screen.findByRole('alert')).textContent).toContain('port is busy');
    expect(said()).toBe('');
    await user.click(pane('list').getByRole('button', { name: 'Start api' }));
    await waitFor(() => expect(said()).toBe('api did not start: port is busy'));
    routes['GET api/apps'] = listing([app({ id: 'web' }), app({ id: 'api' }), app({ id: 'db', status: 'running' })]);
    await tabReturn();
    await waitFor(() => expect(said()).toBe('db is running'));
  });

  // Invariant: without a listing the list alone says that it is on its way, and then offers to try again; the page beside it does neither.
  it('no listing yet', async () => {
    setWidth(1280);
    let answer = () => {};
    stubFetch({ 'GET api/apps': () => new Promise<Response>((r) => { answer = () => r(json({ error: 'down' }, 502)); }) });
    render(<App />);
    const loading = () => screen.queryAllByRole('status', { name: 'Loading apps…' });
    expect(loading()).toStrictEqual([pane('list').getByRole('status', { name: 'Loading apps…' })]);
    expect(pane('page').getByRole('article')).toBeTruthy();
    await act(async () => answer());
    expect(await screen.findAllByRole('button', { name: 'Retry' })).toStrictEqual([pane('list').getByRole('button', { name: 'Retry' })]);
    expect(loading()).toStrictEqual([]);
  });
});
