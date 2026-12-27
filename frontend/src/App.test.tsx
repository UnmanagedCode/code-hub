import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { EXPANDED_CARDS_KEY } from '@/lib/cardExpansion';
import type { App as AppT, Tunnel } from '@/lib/types';
import { app, fakeGrid, json, link, listing, passHold, stubFetch, type FakeGrid } from '@/test/fixtures';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); Reflect.deleteProperty(document, 'visibilityState'); });

const seedExpanded = (...ids: string[]) => localStorage.setItem(EXPANDED_CARDS_KEY, JSON.stringify(ids));
const storedExpanded = (): unknown => JSON.parse(localStorage.getItem(EXPANDED_CARDS_KEY) ?? 'null');

// A tab-return refresh, as the browser signals it.
const tabReturn = () => act(async () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  document.dispatchEvent(new Event('visibilitychange'));
});
const gets = (calls: { method: string; url: string }[]) => calls.filter((c) => c.method === 'GET' && c.url === 'api/apps').length;
const writes = (calls: { method: string; url: string; body: unknown }[]) => calls.filter((c) => c.method !== 'GET');

const TUNNEL: Tunnel = { kind: 'tunnel', url: 'https://x.trycloudflare.com', auth: true, username: 'hub', password: 'pw', links: [link('https://x.trycloudflare.com', { openUrl: 'https://x.trycloudflare.com/?__hubauth=T', qrSvg: '<svg xmlns="http://www.w3.org/2000/svg"/>' })] };
const LAN: Tunnel = { kind: 'lan', url: 'https://192.0.2.1:5001', urls: ['https://192.0.2.1:5001'], auth: true, tls: true, username: 'hub', password: 'pw', links: [link('https://192.0.2.1:5001', { openUrl: 'https://192.0.2.1:5001/?__hubauth=T' })] };
const LAN_OPEN: Partial<Tunnel> = { auth: false, links: [link('https://192.0.2.1:5001')] };
const running = (over: Partial<AppT> = {}) => app({ id: 'web', status: 'running', port: 5000, routes: [{ name: 'web', path: '/', urls: ['http://127.0.0.1:5000/'] }], ...over });

describe('list states', () => {
  // Invariant: before the first answer the list shows a loading placeholder, then the cards.
  it('shows the loading placeholder, then the list', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    stubFetch({ 'GET api/apps': async () => { await gate; return json(listing([app({ id: 'web' })])); } });
    render(<App />);
    expect(screen.getByRole('status', { name: 'Loading apps…' })).toBeTruthy();
    release();
    expect(await screen.findByRole('article', { name: 'web' })).toBeTruthy();
    expect(screen.queryByRole('status', { name: 'Loading apps…' })).toBeNull();
    expect(screen.getByText(/^updated /)).toBeTruthy();
  });

  // Invariant: a failed first load says why and offers Retry, which recovers.
  it('a first-load failure shows the error, and Retry recovers', async () => {
    const user = userEvent.setup();
    const { routes } = stubFetch({ 'GET api/apps': () => json({ error: 'boom' }, 500) });
    render(<App />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Failed to load: boom');
    routes['GET api/apps'] = listing([app({ id: 'web' })]);
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('article', { name: 'web' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // Invariant: an empty listing says how to add an app.
  it('an empty listing shows the empty text', async () => {
    stubFetch({ 'GET api/apps': listing([]) });
    render(<App />);
    expect(await screen.findByText('No apps found. Add a .hub.json to a sibling project.')).toBeTruthy();
  });

  // Invariant: a failed refresh after a successful load keeps the cards and says they are stale.
  it('a failed manual Refresh after load keeps the list and shows the stale alert', async () => {
    const user = userEvent.setup();
    const { routes, calls } = stubFetch({ 'GET api/apps': listing([app({ id: 'web' })]) });
    render(<App />);
    await screen.findByRole('article', { name: 'web' });
    routes['GET api/apps'] = () => json({ error: 'down' }, 502);
    const before = gets(calls);
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(gets(calls)).toBe(before + 1));
    expect((await screen.findByRole('alert')).textContent).toMatch(/^Can't reach code-hub — showing data from /);
    expect(screen.getByRole('article', { name: 'web' })).toBeTruthy();
    routes['GET api/apps'] = listing([app({ id: 'web' })]);
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  // Invariant: nothing on the page reloads the listing on a timer.
  it('after the first load, minutes pass with no further GET api/apps', async () => {
    vi.useFakeTimers();
    const { calls } = stubFetch({ 'GET api/apps': listing([running()]) });
    render(<App />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByRole('article', { name: 'web' })).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000); });
    expect(gets(calls)).toBe(1);
  });

  // Invariant: the header reports which share backends are available; an available tailscale also counts its
  // Funnel ports in use.
  it('the header shows cloudflared and tailscale availability', async () => {
    const { routes } = stubFetch({ 'GET api/apps': listing([], { cloudflaredAvailable: true, tailscaleAvailable: false }) });
    render(<App />);
    expect(await screen.findByText('cloudflared ✓')).toBeTruthy();
    expect(screen.getByText('no tailscale')).toBeTruthy();
    routes['GET api/apps'] = listing([], { cloudflaredAvailable: false, tailscaleAvailable: true });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByRole('button', { name: 'tailscale ✓ 0/3' })).toBeTruthy();
    expect(screen.getByText('no cloudflared')).toBeTruthy();
  });

  // Invariant: the tailscale badge counts the Funnel ports in use and lists each port's holder (on hover via its
  // title, on click in a popover); it changes only when a new listing arrives.
  it('the header tailscale badge shows ports in use and, on click, lists each port and its holder; it changes only with a new listing', async () => {
    const user = userEvent.setup();
    const ports = (holders: (string | null)[]) => [443, 8443, 10000].map((port, i) => ({ port, holder: holders[i] }));
    const { routes } = stubFetch({ 'GET api/apps': listing([], { tailscaleAvailable: true, funnelPorts: ports([null, 'web', null]) }) });
    render(<App />);
    const badge = await screen.findByRole('button', { name: 'tailscale ✓ 1/3' });
    expect(badge.getAttribute('title')).toBe(':443 — free\n:8443 — web\n:10000 — free');
    await user.click(badge);
    const popover = await screen.findByRole('dialog');
    expect(within(popover).getAllByRole('listitem').map((li) => li.textContent)).toStrictEqual([':443 — free', ':8443 — web', ':10000 — free']);
    await user.keyboard('{Escape}');

    routes['GET api/apps'] = listing([], { tailscaleAvailable: true, funnelPorts: ports(['api', 'web', null]) });
    expect(screen.getByRole('button', { name: 'tailscale ✓ 1/3' })).toBeTruthy(); // nothing reloads on its own
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByRole('button', { name: 'tailscale ✓ 2/3' })).toBeTruthy();
  });

  // Invariant: the sort select reorders the cards.
  it('sorting by name reorders the cards', async () => {
    const user = userEvent.setup();
    stubFetch({ 'GET api/apps': listing([
      app({ id: 'zed', lastCommitAt: '2026-05-01T00:00:00Z' }), app({ id: 'alpha', lastCommitAt: '2026-01-01T00:00:00Z' }),
    ]) });
    render(<App />);
    await screen.findByRole('article', { name: 'zed' });
    const names = () => screen.getAllByRole('article').map((a) => a.getAttribute('aria-label'));
    expect(names()).toStrictEqual(['zed', 'alpha']);
    await user.selectOptions(screen.getByLabelText('Sort'), 'name');
    expect(names()).toStrictEqual(['alpha', 'zed']);
  });

  // Invariant: the always-on host's card renders first under every Sort option; the other cards stay in sort order.
  it('the always-on host card renders first under every sort', async () => {
    const user = userEvent.setup();
    // Without the pin, alpha leads every sort.
    stubFetch({ 'GET api/apps': listing([
      app({ id: 'code-conductor', alwaysOn: true, status: 'running', lastCommitAt: '2026-01-01T00:00:00Z' }),
      app({ id: 'alpha', status: 'running', lastCommitAt: '2026-05-01T00:00:00Z' }),
      app({ id: 'zed', lastCommitAt: '2026-03-01T00:00:00Z' }),
    ]) });
    render(<App />);
    await screen.findByRole('article', { name: 'code-conductor' });
    const names = () => screen.getAllByRole('article').map((a) => a.getAttribute('aria-label'));
    expect(names()).toStrictEqual(['code-conductor', 'alpha', 'zed']);
    await user.selectOptions(screen.getByLabelText('Sort'), 'name');
    expect(names()).toStrictEqual(['code-conductor', 'alpha', 'zed']);
    await user.selectOptions(screen.getByLabelText('Sort'), 'status');
    expect(names()).toStrictEqual(['code-conductor', 'alpha', 'zed']);
  });
});

describe('layout', () => {
  // Invariant: <main> is capped by cc's session width, falling back to 42rem standalone.
  it('main follows --cc-session-width with a 42rem fallback', () => {
    stubFetch({ 'GET api/apps': listing([]) });
    render(<App />);
    const main = screen.getByRole('main');
    expect(main.classList.contains('max-w-[var(--cc-session-width,42rem)]')).toBe(true);
    expect(main.classList.contains('max-w-2xl')).toBe(false);
  });

  // Invariant: the cards sit in an auto-fill grid with top-aligned items (expanding one card never changes its
  // neighbours' height), and the stale alert spans every column.
  it('cards flow in an auto-fill grid; the stale alert spans all columns', async () => {
    const { routes } = stubFetch({ 'GET api/apps': listing([app({ id: 'web' })]) });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'web' });
    const list = card.parentElement!;
    for (const c of ['grid', 'grid-cols-[repeat(auto-fill,minmax(min(22rem,100%),1fr))]', 'items-start', '[&>*]:min-w-0']) {
      expect(list.classList.contains(c), c).toBe(true);
    }
    routes['GET api/apps'] = () => json({ error: 'down' }, 502);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Refresh' }));
    expect((await screen.findByRole('alert')).classList.contains('col-span-full')).toBe(true);
  });
});

describe('layout empty state', () => {
  // Invariant: the empty-state text spans every grid column.
  it('the empty text spans all columns', async () => {
    stubFetch({ 'GET api/apps': listing([]) });
    render(<App />);
    const text = await screen.findByText('No apps found. Add a .hub.json to a sibling project.');
    expect(text.classList.contains('col-span-full')).toBe(true);
  });
});

describe('actions', () => {
  // Invariant: a failed action shows inline on its card (no browser alert), and the next action clears it.
  it('a failed Start shows an inline alert, never window.alert', async () => {
    const user = userEvent.setup();
    const alertSpy = vi.fn();
    vi.stubGlobal('alert', alertSpy);
    const { routes, calls } = stubFetch({
      'GET api/apps': listing([app({ id: 'web' })]),
      'POST api/apps/web/start': () => json({ error: 'port 3000 is busy' }, 409),
    });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'web' });
    passHold();
    await user.click(within(card).getByRole('button', { name: 'Start' }));
    expect((await within(card).findByRole('alert')).textContent).toContain('port 3000 is busy');
    expect(alertSpy).not.toHaveBeenCalled();
    expect(writes(calls)).toStrictEqual([{ method: 'POST', url: 'api/apps/web/start', body: undefined }]);

    routes['POST api/apps/web/start'] = { id: 'web', status: 'starting' };
    passHold();
    await user.click(within(card).getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(within(card).queryByRole('alert')).toBeNull());
  });

  // Invariant: the inline error can be dismissed.
  it('the inline error dismisses', async () => {
    const user = userEvent.setup();
    stubFetch({ 'GET api/apps': listing([app({ id: 'web' })]), 'POST api/apps/web/start': () => json({ error: 'nope' }, 400) });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'web' });
    passHold();
    await user.click(within(card).getByRole('button', { name: 'Start' }));
    await user.click(await within(card).findByRole('button', { name: 'Dismiss error' }));
    expect(within(card).queryByRole('alert')).toBeNull();
  });

  // Invariant: Share → LAN posts the mode for the id as one encoded path segment, then shows the share; an
  // unavailable mode is disabled and says why.
  it('Share → LAN posts {mode:"lan"} and shows the share', async () => {
    const user = userEvent.setup();
    const wt = running({ id: 'web:k', project: 'web', name: 'web', isWorktree: true, branch: 'feat' });
    const shareResponse: Tunnel = { ...LAN, ...LAN_OPEN, username: null, password: null };
    const { calls } = stubFetch({
      'GET api/apps': listing([app({ id: 'web' }), wt], { tailscaleAvailable: false }),
      'POST api/apps/web%3Ak/share': shareResponse,
    });
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'web details' }));
    await user.click(screen.getByRole('button', { name: '1 worktree' }));
    const card = screen.getByRole('article', { name: 'web — feat' });
    const toggle = within(card).getByRole('button', { name: 'web — feat details' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await user.click(within(card).getByRole('button', { name: 'Share' }));
    // The picker shows in the collapsed card's summary.
    const tailscale = within(card).getByRole('button', { name: 'tailscale' }) as HTMLButtonElement;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(tailscale.disabled).toBe(true);
    expect(document.getElementById(tailscale.getAttribute('aria-describedby')!)?.textContent).toBe('tailscale not available');
    await user.click(within(card).getByRole('button', { name: 'LAN' }));
    expect(await within(card).findByText('https://192.0.2.1:5001')).toBeTruthy();
    // A successful share expands the card, persisted.
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(within(card).getByRole('region', { name: 'Share' })).toBeTruthy();
    expect(storedExpanded()).toStrictEqual(['web', 'web:k']);
    expect(writes(calls)).toStrictEqual([{ method: 'POST', url: 'api/apps/web%3Ak/share', body: { mode: 'lan' } }]);
  });

  // Invariant: a failed share leaves the card collapsed, with the error visible in its summary.
  it('a failed share stays collapsed and shows the error', async () => {
    const user = userEvent.setup();
    stubFetch({
      'GET api/apps': listing([running()]),
      'POST api/apps/web/share': () => json({ error: 'share boom' }, 500),
    });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'web' });
    await user.click(within(card).getByRole('button', { name: 'Share' }));
    await user.click(within(card).getByRole('button', { name: 'LAN' }));
    expect((await within(card).findByRole('alert')).textContent).toContain('share boom');
    expect(within(card).getByRole('button', { name: 'web details' }).getAttribute('aria-expanded')).toBe('false');
    expect(storedExpanded()).toBeNull();
  });

  // Invariant: tailscale asks for a Funnel port before sharing; a port another app holds is disabled saying who
  // holds it, and the chosen port is posted and shown on the share.
  it('Share → tailscale shows the Funnel port row; a port held by another app is disabled with "used by <app>"; :8443 posts {mode:"tailscale",funnelPort:8443} and the panel shows the :8443 URL and "port 8443"', async () => {
    const user = userEvent.setup();
    const share: Tunnel = { kind: 'tailscale', url: 'https://node.tailnet.ts.net:8443', funnelPort: 8443, auth: true, username: 'hub', password: 'pw', links: [link('https://node.tailnet.ts.net:8443', { openUrl: 'https://node.tailnet.ts.net:8443?__hubauth=T' })] };
    const { calls } = stubFetch({
      'GET api/apps': listing([running()], { tailscaleAvailable: true, funnelPorts: [{ port: 443, holder: 'api' }, { port: 8443, holder: null }, { port: 10000, holder: null }] }),
      'POST api/apps/web/share': share,
    });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'web' });
    await user.click(within(card).getByRole('button', { name: 'Share' }));
    expect(within(card).queryByRole('group', { name: 'Funnel port' })).toBeNull();
    await user.click(within(card).getByRole('button', { name: 'tailscale' }));
    expect(writes(calls)).toStrictEqual([]);
    const row = within(card).getByRole('group', { name: 'Funnel port' });
    const held = within(row).getByRole('button', { name: ':443' }) as HTMLButtonElement;
    expect(held.disabled).toBe(true);
    expect(document.getElementById(held.getAttribute('aria-describedby')!)?.textContent).toContain('used by api');
    expect((within(row).getByRole('button', { name: ':10000' }) as HTMLButtonElement).disabled).toBe(false);
    await user.click(within(row).getByRole('button', { name: ':8443' }));
    expect(await within(card).findByText('https://node.tailnet.ts.net:8443')).toBeTruthy();
    expect(within(card).getByText(/port 8443/)).toBeTruthy();
    expect(writes(calls)).toStrictEqual([{ method: 'POST', url: 'api/apps/web/share', body: { mode: 'tailscale', funnelPort: 8443 } }]);
  });

  // Invariant: with every Funnel port held by other apps, tailscale can't be picked, and says why.
  it('every Funnel port held by other apps disables tailscale with "all Funnel ports in use"', async () => {
    const user = userEvent.setup();
    stubFetch({ 'GET api/apps': listing([running()], { tailscaleAvailable: true, funnelPorts: [443, 8443, 10000].map((port) => ({ port, holder: 'api' })) }) });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'web' });
    await user.click(within(card).getByRole('button', { name: 'Share' }));
    const tailscale = within(card).getByRole('button', { name: 'tailscale' }) as HTMLButtonElement;
    expect(tailscale.disabled).toBe(true);
    expect(document.getElementById(tailscale.getAttribute('aria-describedby')!)?.textContent).toBe('all Funnel ports in use');
  });

  // Invariant: a refused share — a 409 for a held Funnel port included — shows the server's message in the card.
  it('a share 409 renders in the share panel\'s alert', async () => {
    const user = userEvent.setup();
    const error = "'other' already has a tailscale share on Funnel port 443 — unshare it, or share on another port";
    stubFetch({ 'GET api/apps': listing([running()], { tailscaleAvailable: true }), 'POST api/apps/web/share': () => json({ error }, 409) });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'web' });
    await user.click(within(card).getByRole('button', { name: 'Share' }));
    await user.click(within(card).getByRole('button', { name: 'tailscale' }));
    await user.click(within(card).getByRole('button', { name: ':443' }));
    expect((await within(card).findByRole('alert')).textContent).toBe(error);
  });

  // Invariant: a failed share shows its error in place of the panel.
  it('a failed share shows its error', async () => {
    const user = userEvent.setup();
    stubFetch({ 'GET api/apps': listing([running()]), 'POST api/apps/web/share': () => json({ error: 'cloudflared exited' }, 502) });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'web' });
    await user.click(within(card).getByRole('button', { name: 'Share' }));
    await user.click(within(card).getByRole('button', { name: 'cloudflared' }));
    expect((await within(card).findByRole('alert')).textContent).toBe('cloudflared exited');
  });

  // Invariant: Stop posts and clears the app's share state, so no defunct share lingers.
  it('Stop clears the share panel', async () => {
    const user = userEvent.setup();
    const { routes } = stubFetch({ 'GET api/apps': listing([running()]), 'POST api/apps/web/share': TUNNEL });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'web' });
    await user.click(within(card).getByRole('button', { name: 'Share' }));
    routes['GET api/apps'] = listing([running({ tunnel: TUNNEL })]); // the listing after the share
    await user.click(within(card).getByRole('button', { name: 'cloudflared' }));
    await within(card).findByText('https://x.trycloudflare.com');
    routes['POST api/apps/web/stop'] = { id: 'web', status: 'stopped' };
    routes['GET api/apps'] = listing([app({ id: 'web' })]);
    await user.click(within(card).getByRole('button', { name: 'Stop' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Stop and end share' }));
    await waitFor(() => expect(within(card).queryByText('https://x.trycloudflare.com')).toBeNull());
    expect(within(card).getByRole('button', { name: 'Start' })).toBeTruthy();
  });
});

describe('edit form', () => {
  // The Edit form lives in the share panel, which is in the card's body.
  beforeEach(() => seedExpanded('web'));

  // Invariant: a refresh does not disturb an open Edit form: the typed value and the focus survive it.
  it('typing in the Edit form keeps its value and focus across a tab-return refresh', async () => {
    const user = userEvent.setup();
    const { calls } = stubFetch({ 'GET api/apps': listing([running({ tunnel: TUNNEL })]) });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'web' });
    await user.click(within(card).getByRole('button', { name: 'Edit' }));
    const userInput = within(card).getByLabelText('user') as HTMLInputElement;
    await user.clear(userInput);
    await user.type(userInput, 'alice');
    const before = gets(calls);
    await tabReturn();
    await waitFor(() => expect(gets(calls)).toBe(before + 1));
    const after = within(card).getByLabelText('user') as HTMLInputElement;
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
    const card = await screen.findByRole('article', { name: 'web' });
    await user.click(within(card).getByRole('button', { name: 'Edit' }));
    const pass = within(card).getByLabelText('pass');
    await user.clear(pass);
    await user.type(pass, 'newpass{Enter}');
    await waitFor(() => expect(within(card).queryByRole('form', { name: 'Edit share login' })).toBeNull());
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
    const card = await screen.findByRole('article', { name: 'web' });
    await user.click(within(card).getByRole('button', { name: 'Edit' }));
    await user.click(within(card).getByRole('checkbox', { name: 'Authentication' }));
    expect(within(card).queryByLabelText('user')).toBeNull();
    routes['GET api/apps'] = listing([running({ tunnel: { ...LAN, ...LAN_OPEN } })]);
    await user.click(within(card).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(card).queryByRole('form', { name: 'Edit share login' })).toBeNull());
    expect(writes(calls)).toStrictEqual([{ method: 'PATCH', url: 'api/apps/web/share/auth', body: { enabled: false } }]);
    expect(within(card).queryByRole('button', { name: 'Copy pass' })).toBeNull();
    expect(within(within(card).getByRole('region', { name: 'Share' })).getByRole('link', { name: /open/i }).getAttribute('href')).toBe('https://192.0.2.1:5001/');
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
    const card = await screen.findByRole('article', { name: 'web' });
    await user.click(within(card).getByRole('button', { name: 'Edit' }));
    expect(within(card).queryByText(/Changing TLS re-shares/)).toBeNull();
    await user.click(within(card).getByRole('checkbox', { name: 'TLS (HTTPS)' }));
    expect(within(card).getByText(/^Changing TLS re-shares the app/)).toBeTruthy();
    routes['GET api/apps'] = listing([running({ tunnel: reshared })]);
    await user.click(within(card).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(card).queryByRole('form', { name: 'Edit share login' })).toBeNull());
    expect(writes(calls)).toStrictEqual([
      { method: 'POST', url: 'api/apps/web/share', body: { mode: 'lan', auth: true, tls: false } },
      { method: 'PATCH', url: 'api/apps/web/share/credentials', body: { username: 'hub', password: 'pw' } },
    ]);
    expect(within(within(card).getByRole('region', { name: 'Share' })).getByRole('link', { name: /open/i }).getAttribute('href')).toBe('http://192.0.2.1:5002/?__hubauth=N');
  });

  // Invariant: Cancel closes the form without a request.
  it('Cancel closes the form and sends nothing', async () => {
    const user = userEvent.setup();
    const { calls } = stubFetch({ 'GET api/apps': listing([running({ tunnel: TUNNEL })]) });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'web' });
    await user.click(within(card).getByRole('button', { name: 'Edit' }));
    await user.click(within(card).getByRole('button', { name: 'Cancel' }));
    expect(within(card).queryByRole('form', { name: 'Edit share login' })).toBeNull();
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
  // Invariant: a second tap where Start was can never stop or restart the app: the first control of its group is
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
    const card = await screen.findByRole('article', { name: 'web' });
    const first = () => within(card).getByRole('button', { name: 'Settings' }).parentElement!.firstElementChild as HTMLElement;
    const after = held(listing([app({ id: 'web', status: 'starting' })]));
    routes['GET api/apps'] = after.reply;
    const press = async () => { passHold(); await user.click(first()); };
    await press();
    await press(); // the start is in flight
    after.release();
    await within(card).findByText(/^starting/);
    await press(); // starting
    routes['GET api/apps'] = listing([running()]);
    release();
    await within(card).findByText('running');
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
    const card = await screen.findByRole('article', { name: 'web' });
    await user.click(within(card).getByRole('button', { name: 'Stop' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(writes(calls)).toStrictEqual([{ method: 'POST', url: 'api/apps/web/stop', body: undefined }]);
  });

  // Invariant: stopping a shared app first names the link that will die; nothing is sent until confirmed, and
  // Cancel sends nothing.
  it('Stop on a shared app posts only once confirmed', async () => {
    const user = userEvent.setup();
    const { calls } = stubFetch({ 'GET api/apps': listing([running({ tunnel: TUNNEL })]), 'POST api/apps/web/stop': { id: 'web', status: 'stopped' } });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'web' });
    await user.click(within(card).getByRole('button', { name: 'Stop' }));
    let dialog = await screen.findByRole('dialog', { name: 'Stop web?' });
    expect(dialog.textContent).toContain(TUNNEL.url);
    expect(writes(calls)).toStrictEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes(calls)).toStrictEqual([]);

    await user.click(within(card).getByRole('button', { name: 'Stop' }));
    dialog = await screen.findByRole('dialog', { name: 'Stop web?' });
    await user.click(within(dialog).getByRole('button', { name: 'Stop and end share' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes(calls)).toStrictEqual([{ method: 'POST', url: 'api/apps/web/stop', body: undefined }]);
  });
});

describe('Stop dialog', () => {
  // Invariant: the dialog asks about a share; once a listing shows that share gone, it closes and sends nothing.
  it('closes by itself when the share ends while it is open', async () => {
    const user = userEvent.setup();
    const { routes, calls } = stubFetch({ 'GET api/apps': listing([running({ tunnel: TUNNEL })]) });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'web' });
    await user.click(within(card).getByRole('button', { name: 'Stop' }));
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
    const card = await screen.findByRole('article', { name: 'web' });
    const after = held(listing([app({ id: 'web' })]));
    routes['GET api/apps'] = after.reply;
    const before = gets(calls);
    await user.click(within(card).getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(gets(calls)).toBe(before + 1));
    await act(async () => {});
    const stop = within(card).getByRole('button', { name: 'Stop' }) as HTMLButtonElement;
    expect(stop.disabled).toBe(true);
    await user.click(stop);
    expect(writes(calls)).toStrictEqual([{ method: 'POST', url: 'api/apps/web/stop', body: undefined }]);
    after.release();
    expect(await within(card).findByRole('button', { name: 'Start' })).toBeTruthy();
    expect((within(card).getByRole('button', { name: 'Start' }) as HTMLButtonElement).disabled).toBe(false);
  });

  // Invariant: while an action is in flight every control of that card is disabled.
  it('an in-flight Restart disables Stop, Restart and Share', async () => {
    const user = userEvent.setup();
    const post = held({ id: 'web', status: 'starting' });
    const { calls } = stubFetch({ 'GET api/apps': listing([running()]), 'POST api/apps/web/restart': post.reply });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'web' });
    await user.click(within(card).getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    for (const name of ['Stop', 'Restart', 'Share']) {
      expect((within(card).getByRole('button', { name }) as HTMLButtonElement).disabled, name).toBe(true);
    }
    post.release();
    await waitFor(() => expect((within(card).getByRole('button', { name: 'Restart' }) as HTMLButtonElement).disabled).toBe(false));
  });
});

describe('share lifecycle', () => {
  // Shares the app in-session over LAN and opens the Edit form, so the app has both share state and a draft.
  async function sharedAndEditing(extra: Record<string, unknown> = {}) {
    const user = userEvent.setup();
    const stub = stubFetch({ 'GET api/apps': listing([running()]), 'POST api/apps/web/share': LAN, ...extra });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'web' });
    await user.click(within(card).getByRole('button', { name: 'Share' }));
    await user.click(within(card).getByRole('button', { name: 'LAN' }));
    await user.click(await within(card).findByRole('button', { name: 'Edit' }));
    within(card).getByRole('form', { name: 'Edit share login' });
    return { user, card, ...stub };
  }
  const reshareOpensNoForm = async (user: ReturnType<typeof userEvent.setup>, card: HTMLElement) => {
    await user.click(within(card).getByRole('button', { name: 'Share' }));
    await user.click(within(card).getByRole('button', { name: 'LAN' }));
    await within(card).findByRole('region', { name: 'Share' });
    expect(within(card).queryByRole('form', { name: 'Edit share login' })).toBeNull();
  };

  // Invariant: Restart posts `restart` and keeps the share panel and an open Edit form with what was typed.
  it('Restart posts restart and keeps the share panel and the draft', async () => {
    const { user, card, calls, routes } = await sharedAndEditing({ 'POST api/apps/web/restart': { id: 'web', status: 'starting' } });
    routes['GET api/apps'] = listing([running({ tunnel: LAN })]);
    const username = () => within(within(card).getByRole('form', { name: 'Edit share login' })).getByRole('textbox', { name: /user/i }) as HTMLInputElement;
    await user.clear(username());
    await user.type(username(), 'typed');
    await user.click(within(card).getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect((within(card).getByRole('button', { name: 'Restart' }) as HTMLButtonElement).disabled).toBe(false));
    expect(writes(calls).map((c) => `${c.method} ${c.url}`)).toStrictEqual(['POST api/apps/web/share', 'POST api/apps/web/restart']);
    expect(username().value).toBe('typed');
  });

  // Invariant: a share the restart ended is not brought back by the reply still held from sharing it.
  it('Restart drops the held share reply, so a listing without the share shows none', async () => {
    const { user, card } = await sharedAndEditing({ 'POST api/apps/web/restart': { id: 'web', status: 'starting' } });
    await user.click(within(card).getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(within(card).queryByRole('region', { name: 'Share' })).toBeNull());
  });

  // Invariant: Unshare sends DELETE and drops the app's share state and draft.
  it('Unshare deletes the share and clears the share and the draft', async () => {
    const { user, card, calls } = await sharedAndEditing({ 'DELETE api/apps/web/share': { id: 'web', tunnel: null } });
    await user.click(within(card).getByRole('button', { name: 'Unshare' }));
    await waitFor(() => expect(within(card).queryByRole('region', { name: 'Share' })).toBeNull());
    expect(writes(calls).map((c) => `${c.method} ${c.url}`)).toStrictEqual(['POST api/apps/web/share', 'DELETE api/apps/web/share']);
    await reshareOpensNoForm(user, card);
  });

  // Invariant: Cancel in the share picker closes it without a request.
  it('Cancel in the share picker closes it and sends nothing', async () => {
    const user = userEvent.setup();
    const { calls } = stubFetch({ 'GET api/apps': listing([running()]) });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'web' });
    await user.click(within(card).getByRole('button', { name: 'Share' }));
    await user.click(within(card).getByRole('button', { name: 'Cancel' }));
    expect(within(card).queryByRole('button', { name: 'LAN' })).toBeNull();
    expect(writes(calls)).toStrictEqual([]);
  });

  // Invariant: Cancel backs out of the picker entirely even with the Funnel port row open, sending nothing.
  it('Cancel after opening the Funnel port row sends nothing and closes the picker', async () => {
    const user = userEvent.setup();
    const { calls } = stubFetch({ 'GET api/apps': listing([running()], { tailscaleAvailable: true }) });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'web' });
    await user.click(within(card).getByRole('button', { name: 'Share' }));
    await user.click(within(card).getByRole('button', { name: 'tailscale' }));
    within(card).getByRole('group', { name: 'Funnel port' });
    await user.click(within(card).getByRole('button', { name: 'Cancel' }));
    expect(within(card).queryByRole('group', { name: 'Funnel port' })).toBeNull();
    expect(within(card).queryByRole('button', { name: 'tailscale' })).toBeNull();
    expect(writes(calls)).toStrictEqual([]);
  });

  // Invariant: after an in-session share, Save leaves the panel showing the listing's links — not the share
  // response's — and the new login.
  it('Save after an in-session share shows the listed links and the new login', async () => {
    const linked = (mark: string): Tunnel => ({ ...TUNNEL, links: [link(TUNNEL.url, { openUrl: `${TUNNEL.url}/?__hubauth=${mark}`, qrSvg: `<svg xmlns="http://www.w3.org/2000/svg"><desc>${mark}</desc></svg>` })] });
    const patched = { id: 'web', username: 'alice', password: 'pw', passwordIsDefault: false };
    const user = userEvent.setup();
    const { routes } = stubFetch({ 'GET api/apps': listing([running()]), 'POST api/apps/web/share': linked('from-share'), 'PATCH api/apps/web/share/credentials': patched });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'web' });
    await user.click(within(card).getByRole('button', { name: 'Share' }));
    routes['GET api/apps'] = listing([running({ tunnel: linked('from-list') })]);
    await user.click(within(card).getByRole('button', { name: 'cloudflared' }));
    await user.click(await within(card).findByRole('button', { name: 'Edit' }));
    const userInput = within(card).getByLabelText('user');
    await user.clear(userInput);
    routes['GET api/apps'] = listing([running({ tunnel: { ...linked('from-list'), username: 'alice' } })]);
    await user.type(userInput, 'alice{Enter}');
    await waitFor(() => expect(within(card).queryByRole('form', { name: 'Edit share login' })).toBeNull());
    const share = within(card).getByRole('region', { name: 'Share' });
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
    const card = await screen.findByRole('article', { name: 'web' });
    await user.click(within(card).getByRole('button', { name: 'Share' }));
    // Held until the panel shows the reply, so the listing with the share arrives in a later render.
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    routes['GET api/apps'] = async () => { await gate; return json(listing([running({ tunnel: TUNNEL })])); };
    await user.click(within(card).getByRole('button', { name: 'cloudflared' }));
    await within(card).findByRole('region', { name: 'Share' });
    await act(async () => release());
    routes['GET api/apps'] = listing([running()]);
    await tabReturn();
    await waitFor(() => expect(within(card).queryByRole('region', { name: 'Share' })).toBeNull());
    expect(within(card).getByRole('button', { name: 'Share' })).toBeTruthy();
  });

  // Invariant: the same holds for a re-share's response whose own reload failed, the listing having had the app's share.
  it('a re-share whose reload failed is not offered once a later listing lacks the share', async () => {
    seedExpanded('web');
    const user = userEvent.setup();
    const { routes } = stubFetch({
      'GET api/apps': listing([running({ tunnel: LAN })]),
      'POST api/apps/web/share': { ...LAN, tls: false },
      'PATCH api/apps/web/share/credentials': { id: 'web', username: 'hub', password: 'pw', passwordIsDefault: false },
    });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'web' });
    await user.click(within(card).getByRole('button', { name: 'Edit' }));
    await user.click(within(card).getByRole('checkbox', { name: 'TLS (HTTPS)' }));
    routes['GET api/apps'] = () => json({ error: 'down' }, 502);
    await user.click(within(card).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(card).queryByRole('form', { name: 'Edit share login' })).toBeNull());
    routes['GET api/apps'] = listing([running()]);
    await tabReturn();
    await waitFor(() => expect(within(card).queryByRole('region', { name: 'Share' })).toBeNull());
  });

  // Invariant: the chosen route is the user's, not the listing's: a reload keeps it.
  it('the chosen route survives a list reload', async () => {
    seedExpanded('web');
    const tunnel: Tunnel = { ...TUNNEL, links: [link(TUNNEL.url), link(`${TUNNEL.url}/edit`, { name: 'Editor', path: '/edit' })] };
    const user = userEvent.setup();
    const { calls } = stubFetch({ 'GET api/apps': listing([running({ tunnel })]) });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'web' });
    await user.selectOptions(within(card).getByRole('combobox', { name: 'route' }), 'Editor');
    const before = gets(calls);
    await tabReturn();
    await waitFor(() => expect(gets(calls)).toBe(before + 1));
    const share = within(card).getByRole('region', { name: 'Share' });
    expect(within(share).getByRole('link', { name: /open/i }).getAttribute('href')).toBe(`${TUNNEL.url}/edit`);
  });
});

describe('edit form details', () => {
  beforeEach(() => seedExpanded('web'));

  // Invariant: Cancel discards typed changes without submitting the form.
  it('Cancel after typing sends nothing and closes the form', async () => {
    const user = userEvent.setup();
    const { calls } = stubFetch({ 'GET api/apps': listing([running({ tunnel: TUNNEL })]) });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'web' });
    await user.click(within(card).getByRole('button', { name: 'Edit' }));
    const pass = within(card).getByLabelText('pass');
    await user.clear(pass);
    await user.type(pass, 'typed-but-cancelled');
    await user.click(within(card).getByRole('button', { name: 'Cancel' }));
    expect(within(card).queryByRole('form', { name: 'Edit share login' })).toBeNull();
    await act(async () => {});
    expect(writes(calls)).toStrictEqual([]);
    await user.click(within(card).getByRole('button', { name: 'Edit' }));
    expect((within(card).getByLabelText('pass') as HTMLInputElement).value).toBe('pw');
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
      const card = await screen.findByRole('article', { name: 'web' });
      await user.click(within(card).getByRole('button', { name: 'Edit' }));
      await user.type(within(card).getByLabelText('pass'), '{Enter}');
      await waitFor(() => expect(within(card).queryByRole('form', { name: 'Edit share login' })).toBeNull());
      await user.click(within(card).getByRole('button', { name: 'Edit' }));
      await user.click(within(card).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(within(card).queryByRole('form', { name: 'Edit share login' })).toBeNull());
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
    const card = await screen.findByRole('article', { name: 'web' });
    await user.click(within(card).getByRole('button', { name: 'Edit' }));
    const form = within(card).getByRole('form', { name: 'Edit share login' });
    expect(within(form).getAllByRole('checkbox').map((c) => c.getAttribute('aria-label') ?? form.querySelector(`label[for="${c.id}"]`)?.textContent)).toStrictEqual(['Authentication', 'TLS (HTTPS)']);
    expect(within(form).queryByText(/default login/)).toBeNull();
  });

  // Invariant: a draft whose app left the listing is dropped, so it does not reopen when the app comes back.
  it('a draft of an app that left the listing does not come back with it', async () => {
    const user = userEvent.setup();
    const { routes, calls } = stubFetch({ 'GET api/apps': listing([running({ tunnel: TUNNEL })]) });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'web' });
    await user.click(within(card).getByRole('button', { name: 'Edit' }));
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
});

describe('list details', () => {
  // Invariant: worktrees whose main checkout isn't listed get a "no main checkout" parent, never hidden.
  it('an orphan worktree shows under a "no main checkout" parent', async () => {
    const user = userEvent.setup();
    stubFetch({ 'GET api/apps': listing([app({ id: 'lost:k', project: 'lost', name: 'lost', isWorktree: true, branch: 'fix' })]) });
    render(<App />);
    const parent = await screen.findByRole('article', { name: 'lost' });
    expect(within(parent).getByText('no main checkout')).toBeTruthy();
    expect(within(parent).queryByRole('button', { name: 'Start' })).toBeNull();
    await user.click(within(parent).getByRole('button', { name: '1 worktree' }));
    const wt = screen.getByRole('article', { name: 'lost — fix' });
    expect(within(wt).getByRole('button', { name: 'Start' })).toBeTruthy();
  });

  // Invariant: the toolbar's controls carry their names: the Refresh button (which reloads the listing) and each
  // sort option's label for its value.
  it('toolbar: Refresh is named and reloads; sort options pair label and value', async () => {
    const user = userEvent.setup();
    const { calls } = stubFetch({ 'GET api/apps': listing([app({ id: 'web' })]) });
    render(<App />);
    await screen.findByRole('article', { name: 'web' });
    const before = gets(calls);
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(gets(calls)).toBe(before + 1));
    const select = screen.getByRole('combobox', { name: 'Sort' }) as HTMLSelectElement;
    expect(select.value).toBe('edited');
    expect(within(select).getAllByRole('option').map((o) => [o.textContent, (o as HTMLOptionElement).value])).toStrictEqual([
      ['Last edited', 'edited'], ['Name', 'name'], ['Status', 'status'],
    ]);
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
    const card = await screen.findByRole('article', { name: 'web' });
    routes['GET api/apps'] = listing([app({ id: 'web', status: 'starting' })]);
    passHold();
    await user.click(within(card).getByRole('button', { name: 'Start' }));
    await within(card).findByText(/^starting/);
    const settles = () => calls.filter((c) => c.url === 'api/apps/web/settled?until=started').length;
    await waitFor(() => expect(settles()).toBe(1));
    routes['GET api/apps'] = listing([running()]);
    release();
    expect(await within(card).findByText('running')).toBeTruthy();
    expect(settles()).toBe(1);
  });

  // Invariant: the card reads running as soon as the app is up, while its auto-share is still coming up.
  it('Start with an auto-share: the card is up on readiness, the share still pending', async () => {
    const start = held({ id: 'web', settled: true });
    const { routes } = stubFetch({
      'GET api/apps': listing([app({ id: 'web', status: 'starting', autoShareStatus: 'pending' })]),
      'GET api/apps/web/settled?until=started': start.reply,
      'GET api/apps/web/settled': () => new Promise(() => {}),
    });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'web' });
    routes['GET api/apps'] = listing([running({ autoShareStatus: 'pending' })]);
    start.release();
    expect(await within(card).findByRole('link', { name: 'Open' })).toBeTruthy();
    expect(within(card).getByText('Sharing automatically…')).toBeTruthy();
  });

  // Invariant: a starting card counts the seconds from the age the server gives.
  it('a starting card shows how long ago the start was asked for', async () => {
    stubFetch({ 'GET api/apps': listing([app({ id: 'web', status: 'starting', startingForMs: 4000 })]) });
    render(<App />);
    expect(within(await screen.findByRole('article', { name: 'web' })).getByText(/^starting, [4-9] s$/)).toBeTruthy();
  });

  // Invariant: a change of state is announced, once, in the page's polite live region; the first listing is not.
  it('announces a start and its outcome', async () => {
    const user = userEvent.setup();
    const { routes } = stubFetch({ 'GET api/apps': listing([app({ id: 'web' })]) });
    const { container } = render(<App />);
    await screen.findByRole('article', { name: 'web' });
    const region = () => [...container.querySelectorAll('[aria-live=polite]')].map((el) => el.textContent).join('');
    expect(region()).not.toContain('web');
    const reload = async (over: Partial<AppT>) => {
      routes['GET api/apps'] = listing([app({ id: 'web', ...over })]);
      await user.click(screen.getByRole('button', { name: 'Refresh' }));
    };
    await reload({ status: 'starting', startingForMs: 0 });
    await waitFor(() => expect(region()).toContain('web is starting'));
    await reload({ status: 'crashed', error: 'exited (code=1)\nthe log' });
    await waitFor(() => expect(region()).toContain('exited (code=1)'));
    expect(region()).not.toContain('the log');
  });

  // Invariant: the card shows an auto-share in flight as a status, and its failure as an alert with the reason.
  it('auto-share pending shows "Sharing automatically…", failed shows the error', async () => {
    const user = userEvent.setup();
    const { routes } = stubFetch({
      'GET api/apps': listing([running({ autoShareStatus: 'pending' })]),
      'GET api/apps/web/settled': { id: 'web', settled: false },
    });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'web' });
    expect(within(card).getByRole('status').textContent).toBe('Sharing automatically…');
    routes['GET api/apps'] = listing([running({ autoShareStatus: 'failed', autoShareError: "'other' already has a tailscale share" })]);
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    const alert = await within(card).findByRole('alert');
    expect(alert.textContent).toContain('Auto-share failed');
    expect(alert.textContent).toContain("'other' already has a tailscale share");
  });

  // Invariant: the always-on card surfaces its auto-share outcome like any card: pending as a status with Share
  // disabled, failed as an alert with the reason.
  it('always-on: auto-share pending and failed show on the card', async () => {
    const user = userEvent.setup();
    const conductor = (over: Partial<AppT>) => running({ id: 'code-conductor', alwaysOn: true, ...over });
    const { routes } = stubFetch({
      'GET api/apps': listing([conductor({ autoShareStatus: 'pending' })]),
      'GET api/apps/code-conductor/settled': { id: 'code-conductor', settled: false },
    });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'code-conductor' });
    expect(within(card).getByRole('status').textContent).toBe('Sharing automatically…');
    expect((within(card).getByRole('button', { name: 'Share' }) as HTMLButtonElement).disabled).toBe(true);
    routes['GET api/apps'] = listing([conductor({ autoShareStatus: 'failed', autoShareError: 'cloudflared is not installed' })]);
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    const alert = await within(card).findByRole('alert');
    expect(alert.textContent).toContain('Auto-share failed');
    expect(alert.textContent).toContain('cloudflared is not installed');
  });

  // Invariant: the card's Share control is disabled while the app is starting or its auto-share is running, and
  // enabled again once neither holds.
  it('Share is disabled on a starting card and on one with an auto-share pending', async () => {
    const user = userEvent.setup();
    const { routes } = stubFetch({
      'GET api/apps': listing([app({ id: 'web', status: 'starting' }), app({ id: 'api', status: 'running', autoShareStatus: 'pending' })]),
    });
    render(<App />);
    for (const name of ['web', 'api']) {
      const card = await screen.findByRole('article', { name });
      expect((within(card).getByRole('button', { name: 'Share' }) as HTMLButtonElement).disabled, name).toBe(true);
    }
    routes['GET api/apps'] = listing([running(), app({ id: 'api', status: 'running' })]);
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    for (const name of ['web', 'api']) {
      const card = screen.getByRole('article', { name });
      await waitFor(() => expect((within(card).getByRole('button', { name: 'Share' }) as HTMLButtonElement).disabled, name).toBe(false));
    }
  });

  // Invariant: a failed boot auto-start is visible on the card.
  it('autoStartError shows as an alert on the card', async () => {
    stubFetch({ 'GET api/apps': listing([app({ id: 'web', autoStartError: 'port 3000 is already in use' })]) });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'web' });
    expect(within(card).getByRole('alert').textContent).toContain('port 3000 is already in use');
  });
});

describe('pinned cards', () => {
  const names = () => screen.getAllByRole('article', { hidden: true }).map((a) => a.getAttribute('aria-label'));
  const apps = () => [app({ id: 'a' }), app({ id: 'b' }), app({ id: 'c' })];
  const pinned = (...pins: string[]) => listing(apps(), { pins });
  const button = (card: string, name: string) => within(screen.getByRole('article', { name: card })).getByRole('button', { name });

  async function mount(routes: Parameters<typeof stubFetch>[0]) {
    const user = userEvent.setup();
    const stub = stubFetch(routes);
    render(<App />);
    await screen.findAllByRole('article');
    return { user, ...stub };
  }

  // Invariant: the listing's pins lead the list, in pin order, under every Sort option.
  it('pinned cards stay on top under each Sort option', async () => {
    const { user } = await mount({ 'GET api/apps': listing([
      app({ id: 'a', status: 'running', lastCommitAt: '2026-05-01T00:00:00Z' }),
      app({ id: 'b', lastCommitAt: '2026-03-01T00:00:00Z' }),
      app({ id: 'c', lastCommitAt: '2026-01-01T00:00:00Z' }),
    ], { pins: ['c', 'b'] }) });
    for (const sort of ['edited', 'name', 'status']) {
      await user.selectOptions(screen.getByLabelText('Sort'), sort);
      expect(names(), sort).toStrictEqual(['c', 'b', 'a']);
    }
  });

  // Invariant: the pin toggle PUTs when unpressed and DELETEs when pressed, and the card moves with the new listing.
  it('Pin and unpin send their request, and the card moves with the new listing', async () => {
    const { user, routes, calls } = await mount({
      'GET api/apps': pinned(),
      'PUT api/apps/c/pin': { pins: ['c'] },
      'DELETE api/apps/c/pin': { pins: [] },
    });
    expect(button('c', 'Pin c').getAttribute('aria-pressed')).toBe('false');
    routes['GET api/apps'] = pinned('c');
    await user.click(button('c', 'Pin c'));
    await waitFor(() => expect(names()).toStrictEqual(['c', 'a', 'b']));
    expect(button('c', 'Pin c').getAttribute('aria-pressed')).toBe('true');
    routes['GET api/apps'] = pinned();
    await user.click(button('c', 'Pin c'));
    await waitFor(() => expect(names()).toStrictEqual(['a', 'b', 'c']));
    expect(writes(calls).map((c) => `${c.method} ${c.url}`)).toStrictEqual(['PUT api/apps/c/pin', 'DELETE api/apps/c/pin']);
  });

  // Invariant: while another action of the card runs, its Pin button is aria-disabled and sends nothing.
  it('Pin is off while a Restart is in flight', async () => {
    const post = held({ id: 'web', status: 'starting' });
    const { user, calls } = await mount({ 'GET api/apps': listing([running()]), 'POST api/apps/web/restart': post.reply });
    await user.click(button('web', 'Restart'));
    expect(button('web', 'Pin web').getAttribute('aria-disabled')).toBe('true');
    await user.click(button('web', 'Pin web'));
    expect(writes(calls).map((c) => c.url)).toStrictEqual(['api/apps/web/restart']);
    post.release();
    await waitFor(() => expect(button('web', 'Pin web').getAttribute('aria-disabled')).toBe('false'));
  });

  // --- moving a card by its grip ---
  // Pinned cards a, b and c of different heights, then d, unpinned. In one column a lands at 0, 170 and 240 px.
  const HEIGHTS: Record<string, number> = { host: 130, a: 100, b: 160, c: 60, d: 220 };
  const lay = (over: Partial<FakeGrid> = {}) => fakeGrid({ columns: 1, cardHeight: (id) => HEIGHTS[id] ?? 100, ...over });
  const moves = (...pins: string[]) => listing([...apps(), app({ id: 'd' })], { pins });
  const withHost = (...pins: string[]) => listing([app({ id: 'host', alwaysOn: true, status: 'running' }), ...apps(), app({ id: 'd' })], { pins });
  const MOVE = (id: string) => `POST api/apps/${id}/pin/move`;
  const sent = (id: string, body: object) => ({ method: 'POST', url: `api/apps/${id}/pin/move`, body });

  const cardOf = (id: string) => document.querySelector<HTMLElement>(`[data-card="${id}"]`)!;
  const grip = (id: string) => document.querySelector<HTMLButtonElement>(`[data-pin-grip="${id}"]`)!;
  const order = () => [...document.querySelectorAll<HTMLElement>('[data-pin-grip]')].map((g) => g.dataset.pinGrip);
  const shows = (...ids: string[]) => waitFor(() => expect(order()).toStrictEqual(ids));
  const status = () => screen.getAllByRole('status', { hidden: true }).map((el) => el.textContent).join('');
  const saved = () => waitFor(() => expect(status()).toBe(''));
  /** Lets the drag's frame loop run, for asserting that nothing changes. */
  const frames = (n = 4) => act(async () => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)); });
  /** Makes every frame a long one by its own clock, so that how far the page scrolls in a frame does not depend on the machine. */
  const steadyFrames = () => {
    const real = window.requestAnimationFrame.bind(window);
    let now = performance.now();
    vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => real(() => frame(now += 100)));
  };
  /** Frame by frame, each with its render. */
  const eachFrame = async (n: number, check = () => {}) => { for (let i = 0; i < n; i++) { await frames(1); check(); } };

  // One pointer, pressed in the middle of a grip; it then goes to a distance from there.
  let from = { x: 0, y: 0 };
  const at = (dx = 0, dy = 0) => ({ pointerId: 1, isPrimary: true, button: 0, clientX: from.x + dx, clientY: from.y + dy });
  const press = (id: string, over = {}) => {
    const box = grip(id).getBoundingClientRect();
    from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    fireEvent.pointerDown(grip(id), { ...at(), ...over });
  };
  const dragBy = (id: string, dx: number, dy: number, over = {}) => fireEvent.pointerMove(cardOf(id), { ...at(dx, dy), ...over });
  const release = (id: string, dx = 0, dy = 0) => fireEvent.pointerUp(cardOf(id), at(dx, dy));
  /** Where the card is on screen. */
  const spot = (id: string) => { const { x, y } = cardOf(id).getBoundingClientRect(); return { x, y }; };
  /** The values that animations hold on the card and the grid; glides are named and do not count. */
  const holds = (id: string) => [cardOf(id), cardOf(id).parentElement!].flatMap((el) => el.getAnimations().filter((a) => !a.id)).length;
  const glides = () => {
    const spy = vi.spyOn(Element.prototype, 'animate');
    return () => spy.mock.calls.filter(([, options]) => typeof options === 'object' && options.id).length;
  };
  const reveals = () => {
    const seen: { target: Element; order: (string | undefined)[] }[] = [];
    vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function (this: HTMLElement) { seen.push({ target: this, order: order() }); });
    return seen;
  };
  afterEach(() => { vi.restoreAllMocks(); });

  // Invariant: the cards make room while the card is held, with nothing sent; the release sends one request, naming the
  // last card passed and not a pin with no card.
  it('a drag past two cards reorders them at once and sends one move on release', async () => {
    lay();
    const { routes, calls } = await mount({ 'GET api/apps': moves('a', 'gone', 'b', 'c'), [MOVE('a')]: { pins: [] } });
    press('a');
    dragBy('a', 0, 100);
    await shows('b', 'a', 'c');
    dragBy('a', 0, 230);
    await shows('b', 'c', 'a');
    expect(writes(calls)).toStrictEqual([]);
    routes['GET api/apps'] = moves('gone', 'b', 'c', 'a');
    release('a', 0, 230);
    await saved();
    expect(order()).toStrictEqual(['b', 'c', 'a']);
    expect(writes(calls)).toStrictEqual([sent('a', { after: 'c' })]);
  });

  // Invariant: the place changes halfway to the next landing, which the heights of the other pinned cards set: not the
  // held card's own height, and not an unpinned card's.
  it.each([
    ['a', 80, ['a', 'b', 'c']],
    ['a', 90, ['b', 'a', 'c']],
    ['a', 200, ['b', 'a', 'c']],
    ['a', 210, ['b', 'c', 'a']],
    ['c', -75, ['a', 'b', 'c']],
    ['c', -90, ['a', 'c', 'b']],
  ] as const)('%s dragged by %i px over uneven heights', async (id, dy, want) => {
    lay();
    await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    press(id);
    dragBy(id, 0, dy);
    await frames();
    expect(order()).toStrictEqual(want);
  });

  // Invariant: in two columns a drag sideways and down takes the place it is over, a middle one included, and the held
  // card stays under the pointer all the way, whichever slot the layout gives it.
  it('a two-column drag goes sideways and down', async () => {
    lay({ columns: 2 });
    const { calls } = await mount({ 'GET api/apps': moves('a', 'b', 'c'), [MOVE('a')]: { pins: [] } });
    const start = spot('a');
    press('a');
    for (const [dx, dy, ...want] of [[90, 30, 'a', 'b', 'c'], [150, 40, 'b', 'a', 'c'], [40, 130, 'b', 'c', 'a'], [170, 20, 'b', 'a', 'c']] as const) {
      dragBy('a', dx, dy);
      await shows(...want);
      await frames();
      expect(spot('a')).toStrictEqual({ x: start.x + dx, y: start.y + dy });
    }
    release('a', 170, 20);
    await waitFor(() => expect(writes(calls)).toStrictEqual([sent('a', { after: 'b' })]));
  });

  // Invariant: the always-on card's cell and height count: beside it in two columns, the first pinned place is the
  // second cell.
  it('a two-column drag beside the always-on card', async () => {
    lay({ columns: 2 });
    await mount({ 'GET api/apps': withHost('a', 'b', 'c') });
    const start = spot('b');
    press('b');
    dragBy('b', 200, 10);
    await shows('a', 'c', 'b');
    await frames();
    expect(spot('b')).toStrictEqual({ x: start.x + 200, y: start.y });
    dragBy('b', 200, -90);
    await shows('b', 'a', 'c');
    dragBy('b', 200, -400);
    await frames();
    expect(spot('b')).toStrictEqual({ x: spot('host').x + 200, y: spot('host').y });
  });

  // Invariant: the stale alert above the cards shifts neither the held card nor the place it takes.
  it('a drag with the stale alert showing', async () => {
    lay();
    const { user, routes } = await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    routes['GET api/apps'] = () => json({ error: 'down' }, 502);
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByText(/^Can't reach code-hub/);
    const start = spot('a');
    press('a');
    dragBy('a', 0, 80);
    await frames();
    expect(order()).toStrictEqual(['a', 'b', 'c']);
    dragBy('a', 0, 100);
    await shows('b', 'a', 'c');
    await frames();
    expect(spot('a')).toStrictEqual({ x: start.x, y: start.y + 100 });
  });

  // Invariant: the held card goes with the pointer, but never out of the area of the pinned places; after the release or
  // Escape nothing holds it, or the grid's height, any more.
  it.each([
    ['a release', () => release('a', 300, 480)],
    ['Escape', () => { fireEvent.keyDown(window, { key: 'Escape' }); }],
  ])('the held card stays within the pinned places, and %s lets it go', async (_, end) => {
    lay();
    await mount({ 'GET api/apps': moves('a', 'b', 'c'), [MOVE('a')]: { pins: [] } });
    const start = spot('a');
    press('a');
    dragBy('a', 0, 60);
    await frames();
    expect(spot('a')).toStrictEqual({ x: start.x, y: start.y + 60 });
    dragBy('a', 300, 480);
    await shows('b', 'c', 'a');
    await frames();
    expect(spot('a')).toStrictEqual({ x: start.x, y: start.y + 240 });
    expect(holds('a')).toBeGreaterThan(0);
    end();
    await saved();
    expect(holds('a')).toBe(0);
  });

  // Invariant: near the page's end, a reorder that makes the grid shorter does not scroll the page: with the pointer
  // still, the place settles and the card stays under it.
  it('a reorder that shortens the grid does not move the page', async () => {
    const heights: Record<string, number> = { a: 100, b: 400, c: 100, d: 220 };
    const page = lay({ columns: 2, cardHeight: (id) => heights[id], viewport: 500, below: 0 });
    await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    page.scrollTo(1000);
    const end = page.scrolled();
    expect(end).toBeGreaterThan(0);
    const start = spot('c');
    press('c');
    dragBy('c', 0, -215);
    await shows('c', 'a', 'b');
    for (let i = 0; i < 5; i++) {
      await frames(1);
      expect(order()).toStrictEqual(['c', 'a', 'b']);
      expect(page.scrolled()).toBe(end);
      expect(spot('c')).toStrictEqual({ x: start.x, y: start.y - 215 });
    }
  });

  // Invariant: the same for a grid that has grown during the drag: it keeps the height it grew to. With the page
  // scrolled to its new end, going back to the shorter order moves neither the page nor, with the pointer still, the place.
  it('a grid that grew during the drag keeps its height when the order goes back', async () => {
    steadyFrames();
    // Next to each other a and b share a row; with c first they take one each.
    const heights: Record<string, number> = { a: 400, b: 400, c: 100, d: 100 };
    const page = lay({ columns: 2, cardHeight: (id) => heights[id], viewport: 500, below: 0 });
    await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    page.scrollTo(1000);
    const shortEnd = page.scrolled();
    press('c');
    dragBy('c', 0, -400);
    await shows('c', 'a', 'b');
    page.scrollTo(1000);
    const end = page.scrolled();
    expect(end).toBeGreaterThan(shortEnd);
    await shows('a', 'b', 'c');
    const under = spot('c');
    await eachFrame(5, () => {
      expect(order()).toStrictEqual(['a', 'b', 'c']);
      expect(page.scrolled()).toBe(end);
      expect(spot('c')).toStrictEqual(under);
    });
  });

  // Invariant: a held card that reaches below the grid makes the grid taller, for the rest of the drag: with the page
  // scrolled to its new end, neither a reorder nor pulling the card back up moves the page.
  it('a held card that reaches below the grid keeps the page as long', async () => {
    steadyFrames();
    const heights: Record<string, number> = { a: 200, b: 200, c: 20, d: 20 };
    const page = lay({ columns: 2, cardHeight: (id) => heights[id], viewport: 300, below: 120 });
    await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    page.scrollTo(1000);
    const shortEnd = page.scrolled();
    const start = spot('a');
    press('a');
    dragBy('a', 0, 100);
    await eachFrame(2);
    expect(order()).toStrictEqual(['a', 'b', 'c']);
    page.scrollTo(1000);
    const end = page.scrolled();
    expect(end).toBeGreaterThan(shortEnd);
    // The pointer stays clear of the edges, where the page would scroll by itself.
    for (const [dx, dy, ...want] of [[0, 30, 'a', 'b', 'c'], [150, 30, 'b', 'a', 'c'], [150, -40, 'b', 'a', 'c']] as const) {
      dragBy('a', dx, dy);
      await shows(...want);
      await eachFrame(3, () => {
        expect(order()).toStrictEqual(want);
        expect(page.scrolled()).toBe(end);
        expect(spot('a')).toStrictEqual({ x: start.x + dx, y: start.y + dy });
      });
    }
  });

  // Invariant: the grid is marked with `data-moving`, by which the page turns its scroll anchoring off, from the start of
  // a move by pointer or keyboard until its drop is saved or it is cancelled.
  it.each([
    ['a drag', 'the drop', () => press('a'), () => release('a', 0, 240)],
    ['a drag', 'Escape', () => press('a'), () => { fireEvent.keyDown(window, { key: 'Escape' }); }],
    ['a keyboard move', 'the drop', () => { fireEvent.click(grip('a'), { detail: 0 }); }, () => { fireEvent.keyDown(grip('a'), { key: 'ArrowDown' }); fireEvent.click(grip('a'), { detail: 0 }); }],
    ['a keyboard move', 'Escape', () => { fireEvent.click(grip('a'), { detail: 0 }); }, () => { fireEvent.keyDown(window, { key: 'Escape' }); }],
  ])('the grid is marked during %s, until %s', async (_, _end, start, end) => {
    lay();
    await mount({ 'GET api/apps': moves('a', 'b', 'c'), [MOVE('a')]: { pins: [] } });
    const marked = () => cardOf('a').parentElement!.hasAttribute('data-moving');
    expect(marked()).toBe(false);
    start();
    expect(marked()).toBe(true);
    end();
    await waitFor(() => expect(marked()).toBe(false));
  });

  // Invariant: a press that does not really move, wherever the grip is on screen, scrolls nothing, reorders nothing and
  // sends nothing.
  it.each([
    ['bottom', 24, 0], ['bottom', 24, 5], ['bottom', 5, -5],
    ['top', 24, 0], ['top', 24, -5], ['top', 5, 5],
  ] as const)('a press near the %s edge, %i px from it, that wanders %i px does nothing', async (edge, off, wander) => {
    const page = lay({ viewport: 300 });
    const { calls } = await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    const { y } = grip('b').getBoundingClientRect();
    page.scrollTo(edge === 'bottom' ? y + 12 - 300 + off : y + 12 - off);
    const before = page.scrolled();
    expect(before).toBeGreaterThan(0);
    press('b');
    await frames();
    dragBy('b', 0, wander);
    await frames(8);
    release('b', 0, wander);
    await frames();
    expect(page.scrolled()).toBe(before);
    expect(order()).toStrictEqual(['a', 'b', 'c']);
    expect(grip('b').getAttribute('aria-pressed')).toBe('false');
    expect(writes(calls)).toStrictEqual([]);
  });

  // Invariant: from a press inside an edge zone, only a move toward that edge scrolls, and that way: away from it or
  // sideways does not. Once the pointer has left the zone, coming back to the edge scrolls too.
  it.each([
    ['bottom', '20 px away from it', [-20], 0],
    ['bottom', '20 px away and most of the way back', [-20, -4], 0],
    ['bottom', 'toward it', [14], 1],
    ['bottom', 'out of the zone and back', [-60, 0], 1],
    ['top', '20 px away from it', [20], 0],
    ['top', '20 px away and most of the way back', [20, 4], 0],
    ['top', 'toward it', [-14], -1],
    ['top', 'out of the zone and back', [60, 0], -1],
  ] as const)('a press near the %s edge that moves %s', async (edge, _, path, way) => {
    steadyFrames();
    // Card a is so tall that its grip is 22 px from the bottom, or from the top once the page is scrolled.
    const page = lay({ viewport: 300, cardHeight: (id) => (id === 'a' ? 240 : HEIGHTS[id]) });
    await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    if (edge === 'top') page.scrollTo(256);
    const before = page.scrolled();
    press('a');
    expect(from.y).toBe(edge === 'top' ? 22 : 278);
    for (const dy of path) {
      dragBy('a', 30, dy);
      await frames();
    }
    expect(Math.sign(page.scrolled() - before)).toBe(way);
  });

  // Invariant: held at an edge, the page scrolls until the card shows whole at its last or first place, and rests there.
  it('edge scrolling ends with the whole card in view at both ends', async () => {
    steadyFrames();
    const page = lay({ viewport: 260 });
    await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    press('a');
    for (const [y, last] of [[258, ['b', 'c', 'a']], [2, ['a', 'b', 'c']]] as const) {
      const before = page.scrolled();
      dragBy('a', 0, y - from.y);
      await eachFrame(20);
      const rest = page.scrolled();
      expect(rest).not.toBe(before);
      await eachFrame(3, () => {
        expect(page.scrolled()).toBe(rest);
        expect(order()).toStrictEqual(last);
        const { top, bottom } = cardOf('a').getBoundingClientRect();
        expect(top).toBeGreaterThanOrEqual(0);
        expect(bottom).toBeLessThanOrEqual(260);
      });
    }
  });

  // Invariant: from the release until the save's own listing is in, the dropped order shows, also when a listing with
  // the old order arrives in between.
  it('a refresh during the save does not bring the old order back', async () => {
    lay();
    const post = held({ pins: [] });
    const { routes, calls } = await mount({ 'GET api/apps': moves('a', 'b', 'c'), [MOVE('a')]: post.reply });
    const seen = new Set<string>();
    press('a');
    release('a', 0, 240);
    await shows('b', 'c', 'a');
    const watch = new MutationObserver(() => seen.add(order().join()));
    watch.observe(document.body, { childList: true, subtree: true, attributes: true });
    const before = gets(calls);
    await tabReturn();
    await waitFor(() => expect(gets(calls)).toBe(before + 1));
    await frames();
    expect(order()).toStrictEqual(['b', 'c', 'a']);
    routes['GET api/apps'] = moves('b', 'c', 'a');
    post.release();
    await saved();
    watch.disconnect();
    expect([...seen]).toStrictEqual(['b,c,a']);
  });

  // Invariant: a refused move brings the stored order back, shows its error on the card, and scrolls to that card.
  it('a 409 move restores the order, shows the error on the card and reveals it', async () => {
    lay();
    const seen = reveals();
    await mount({ 'GET api/apps': moves('a', 'b', 'c'), [MOVE('a')]: () => json({ error: "'c' is not pinned" }, 409) });
    press('a');
    release('a', 0, 240);
    expect((await within(cardOf('a')).findByRole('alert')).textContent).toContain("'c' is not pinned");
    await shows('a', 'b', 'c');
    await waitFor(() => expect(seen.map((r) => r.target)).toContain(cardOf('a')));
    expect(seen[0].order).toStrictEqual(['a', 'b', 'c']);
  });

  // Invariant: Escape, a lost capture and a release where the card came from each leave the stored order and send
  // nothing.
  it.each([
    ['Escape', () => { fireEvent.keyDown(window, { key: 'Escape' }); }],
    ['a lost capture', () => { fireEvent.lostPointerCapture(cardOf('a'), { pointerId: 1 }); }],
    ['a release at the start', () => { release('a'); }],
  ])('%s ends a drag with nothing sent', async (_, end) => {
    lay();
    const { calls } = await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    press('a');
    dragBy('a', 0, 240);
    await shows('b', 'c', 'a');
    end();
    await shows('a', 'b', 'c');
    release('a', 0, 240);
    await frames();
    expect(order()).toStrictEqual(['a', 'b', 'c']);
    expect(writes(calls)).toStrictEqual([]);
  });

  // Invariant: only the primary pointer's main button starts a drag, and during one another pointer moves nothing.
  it('a right-click or a second pointer neither starts nor steers a drag', async () => {
    lay();
    await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    for (const over of [{ button: 2 }, { pointerId: 2, isPrimary: false }]) {
      press('a', over);
      expect(grip('a').getAttribute('aria-pressed')).toBe('false');
    }
    press('a');
    const second = { pointerId: 2, isPrimary: false };
    dragBy('a', 0, 240, second);
    fireEvent.pointerUp(cardOf('a'), { ...at(0, 240), ...second });
    await frames();
    expect(order()).toStrictEqual(['a', 'b', 'c']);
    expect(grip('a').getAttribute('aria-pressed')).toBe('true');
  });

  // Invariant: the browser's own drag, of text that is selected under the grip, does not start during a card's drag; at
  // any other time it is left alone.
  it('a native drag is prevented only while a card is held', async () => {
    lay();
    await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    expect(fireEvent.dragStart(grip('a'))).toBe(true);
    press('a');
    expect(fireEvent.dragStart(grip('a'))).toBe(false);
    release('a');
    expect(fireEvent.dragStart(grip('a'))).toBe(true);
  });

  // Invariant: a listing that reorders the other cards leaves the held card at its place, and the drop is a move in the
  // new order.
  it('a refresh that reorders the others keeps the held card in place', async () => {
    lay({ cardHeight: () => 100 });
    const { routes, calls } = await mount({ 'GET api/apps': moves('a', 'b', 'c'), [MOVE('a')]: { pins: [] } });
    press('a');
    dragBy('a', 0, 110);
    await shows('b', 'a', 'c');
    routes['GET api/apps'] = moves('a', 'c', 'b');
    await tabReturn();
    await shows('c', 'a', 'b');
    release('a', 0, 110);
    await waitFor(() => expect(writes(calls)).toStrictEqual([sent('a', { after: 'c' })]));
  });

  // Invariant: when the held card is unpinned elsewhere the move is over, and the release sends nothing.
  it('unpinning the held card elsewhere ends the move', async () => {
    lay();
    const { routes, calls } = await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    press('a');
    dragBy('a', 0, 100);
    await shows('b', 'a', 'c');
    routes['GET api/apps'] = moves('b', 'c');
    await tabReturn();
    await shows('b', 'c');
    expect(status()).toBe('');
    expect(holds('a')).toBe(0);
    release('a', 0, 100);
    await frames();
    expect(writes(calls)).toStrictEqual([]);
  });

  // Invariant: by keyboard, any number of steps make one request on the drop. Every step keeps the focus on the grip,
  // scrolls to it in its new place, and says the place. Beside the always-on card, Up goes to the first pinned place.
  it.each([
    { columns: 1, list: moves, id: 'a', keys: ['{ArrowDown}', '{ArrowDown}', '{ArrowUp}'], orders: ['b,a,c', 'b,c,a', 'b,a,c'], body: { after: 'b' } },
    { columns: 2, list: moves, id: 'a', keys: ['{ArrowDown}', '{ArrowLeft}'], orders: ['b,c,a', 'b,a,c'], body: { after: 'b' } },
    { columns: 2, list: withHost, id: 'b', keys: ['{ArrowUp}', '{ArrowDown}', '{ArrowLeft}', '{ArrowUp}'], orders: ['b,a,c', 'a,c,b', 'a,b,c', 'b,a,c'], body: { before: 'a' } },
  ])('keyboard: pick up $id, move, drop in $columns column(s), $list.name', async ({ columns, list, id, keys, orders, body }) => {
    lay({ columns });
    const seen = reveals();
    const { user, calls } = await mount({ 'GET api/apps': list('a', 'b', 'c'), [MOVE(id)]: { pins: [] } });
    const handle = grip(id);
    handle.focus();
    await user.keyboard(' ');
    expect(handle.getAttribute('aria-pressed')).toBe('true');
    for (const [i, key] of keys.entries()) {
      await user.keyboard(key);
      const want = orders[i].split(',');
      expect(order()).toStrictEqual(want);
      expect(document.activeElement).toBe(handle);
      expect(grip(id)).toBe(handle);
      expect(seen.at(-1)).toStrictEqual({ target: handle, order: want });
      expect(status()).toBe(`${id}: place ${want.indexOf(id) + 1} of 3`);
    }
    expect(writes(calls)).toStrictEqual([]);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(writes(calls)).toStrictEqual([sent(id, body)]));
    await saved();
    expect(document.activeElement).toBe(handle);
  });

  // Invariant: the arrow keys scroll the page as usual until a card is picked up, and then only move it, at the ends too.
  it('keyboard: the arrows are taken from the page only while a card is picked up', async () => {
    lay();
    const { user } = await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    expect(fireEvent.keyDown(grip('a'), { key: 'ArrowUp' })).toBe(true);
    grip('a').focus();
    await user.keyboard(' ');
    for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) expect(fireEvent.keyDown(grip('a'), { key }), key).toBe(false);
    expect(fireEvent.keyDown(grip('a'), { key: 'PageDown' })).toBe(true);
  });

  // Invariant: Escape and moving the focus away each cancel a keyboard move, with nothing sent. The page goes back to the
  // card when the focus stays in it, and stays where the user went when it leaves.
  it.each([
    ['Escape', (user: UserEvent) => user.keyboard('{Escape}'), true],
    ['Tab, to the card\'s pin', (user: UserEvent) => user.keyboard('{Tab}'), true],
    ['focus on another card', async () => { act(() => grip('c').focus()); }, false],
  ] as const)('keyboard: %s cancels', async (_, leave, returns) => {
    lay();
    const seen = reveals();
    const { user, calls } = await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    grip('a').focus();
    await user.keyboard(' {ArrowDown}');
    expect(order()).toStrictEqual(['b', 'a', 'c']);
    seen.length = 0;
    await leave(user);
    expect(order()).toStrictEqual(['a', 'b', 'c']);
    expect(grip('a').getAttribute('aria-pressed')).toBe('false');
    expect(seen.map((r) => r.target)).toStrictEqual(returns ? [cardOf('a'), grip('a')] : []);
    for (const r of seen) expect(r.order).toStrictEqual(['a', 'b', 'c']);
    expect(writes(calls)).toStrictEqual([]);
  });

  // Invariant: when a refresh leaves the picked-up card as the only pin, its keys still work: Space, Tab and Escape end
  // the move with nothing sent, and the arrows stay with it.
  it.each([' ', '{Tab}', '{Escape}'])('keyboard: with one pin left, "%s" still ends the move', async (key) => {
    lay();
    const { user, routes, calls } = await mount({ 'GET api/apps': moves('a', 'b') });
    grip('a').focus();
    await user.keyboard(' ');
    routes['GET api/apps'] = moves('a');
    await tabReturn();
    await shows('a');
    expect(grip('a').getAttribute('aria-pressed')).toBe('true');
    expect(fireEvent.keyDown(grip('a'), { key: 'ArrowDown' })).toBe(false);
    await user.keyboard(key);
    await waitFor(() => expect(grip('a').getAttribute('aria-pressed')).toBe('false'));
    expect(writes(calls)).toStrictEqual([]);
  });

  // Invariant: a held Enter picks the card up once; its repeats do not drop it again.
  it('keyboard: a repeating Enter is ignored', async () => {
    await mount({ 'GET api/apps': moves('a', 'b') });
    expect(fireEvent.keyDown(grip('a'), { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(grip('a'), { key: 'Enter', repeat: true })).toBe(false);
  });

  // Invariant: a grip that can do nothing now (its card is busy, a drop is saving, or it is the only pin) is
  // aria-disabled, never disabled, and neither a drag nor a key starts a move with it.
  it.each([
    ['its card is busy', ['a', 'b'], 'a', async () => { fireEvent.click(button('a', 'Restart')); }],
    ['a drop is saving', ['a', 'b', 'c'], 'c', async () => { press('b'); release('b', 0, -110); }],
    ['it is the only pin', ['a'], 'a', async () => {}],
  ] as const)('the grip is off while %s', async (_, pins, id, arrange) => {
    lay();
    const restart = held({ id: 'a', status: 'starting' });
    const move = held({ pins: [] });
    const { calls } = await mount({
      'GET api/apps': listing([running({ id: 'a' }), app({ id: 'b' }), app({ id: 'c' })], { pins: [...pins] }),
      'POST api/apps/a/restart': restart.reply,
      [MOVE('b')]: move.reply,
    });
    await arrange();
    const before = writes(calls).length;
    const shown = order();
    expect(grip(id).getAttribute('aria-disabled')).toBe('true');
    expect(grip(id).disabled).toBe(false);
    press(id);
    dragBy(id, 0, 200);
    await frames();
    fireEvent.click(grip(id), { detail: 0 });
    expect(grip(id).getAttribute('aria-pressed')).toBe('false');
    expect(order()).toStrictEqual(shown);
    expect(writes(calls)).toHaveLength(before);
    restart.release();
    move.release();
    await waitFor(() => expect(button('b', 'Pin b').getAttribute('aria-disabled')).toBe('false'));
  });

  // Invariant: a drag moves the cards without remounting them: an open Edit form and an open Settings dialog keep the
  // same input with the typed value.
  it.each([
    ['Edit form', 'Edit', () => within(cardOf('web')).getByLabelText('user')],
    ['Settings draft', 'Settings', () => within(screen.getByRole('form', { name: 'App settings' })).getByLabelText('user')],
  ])('an open %s survives a drag', async (_, open, input) => {
    lay();
    seedExpanded('web');
    const cards = [app({ id: 'api' }), running({ tunnel: TUNNEL })];
    const { user, routes, calls } = await mount({ 'GET api/apps': listing(cards, { pins: ['web', 'api'] }), [MOVE('web')]: { pins: [] } });
    await user.click(button('web', open));
    const field = input() as HTMLInputElement;
    await user.clear(field);
    await user.type(field, 'alice');
    press('web');
    dragBy('web', 0, 110);
    await shows('api', 'web');
    routes['GET api/apps'] = listing(cards, { pins: ['api', 'web'] });
    release('web', 0, 110);
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    await saved();
    expect(input()).toBe(field);
    expect(field.value).toBe('alice');
  });

  // Invariant: the cards that make room glide, unless the user asks for reduced motion.
  it.each([false, true])('cards glide unless motion is reduced (%s)', async (reduced) => {
    lay();
    const count = glides();
    const real = window.matchMedia.bind(window);
    vi.spyOn(window, 'matchMedia').mockImplementation((q) => (q.includes('reduced-motion') ? { ...real(q), matches: reduced } : real(q)));
    await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    press('a');
    dragBy('a', 0, 100);
    await shows('b', 'a', 'c');
    expect(count() > 0).toBe(!reduced);
  });

  // Invariant: the card let go glides from under the pointer to its slot, on a drop and on a cancel.
  it.each([
    ['a drop', () => release('a', 0, 110)],
    ['Escape', () => { fireEvent.keyDown(window, { key: 'Escape' }); }],
  ])('the card glides to its slot on %s', async (_, end) => {
    lay();
    await mount({ 'GET api/apps': moves('a', 'b', 'c'), [MOVE('a')]: held({ pins: [] }).reply });
    press('a');
    dragBy('a', 0, 110);
    await shows('b', 'a', 'c');
    await frames();
    const under = spot('a');
    const spy = vi.mocked(Element.prototype.animate);
    spy.mockClear();
    end();
    const glide = spy.mock.calls[spy.mock.contexts.indexOf(cardOf('a'))][0] as PropertyIndexedKeyframes;
    const slot = spot('a');
    expect(glide.transform).toStrictEqual([`translate(${under.x - slot.x}px, ${under.y - slot.y}px)`, 'none']);
  });

  // Invariant: only a move made here glides or scrolls; a listing that reorders the cards does neither.
  it('a refresh that reorders the cards neither glides nor scrolls', async () => {
    lay();
    const count = glides();
    const seen = reveals();
    const { routes } = await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    routes['GET api/apps'] = moves('c', 'a', 'b');
    await tabReturn();
    await shows('c', 'a', 'b');
    expect(count()).toBe(0);
    expect(seen).toStrictEqual([]);
  });

  // Invariant: pinning a card leaves its open Edit form in place: the same input, with the typed value.
  it('an open Edit form survives pinning its card', async () => {
    seedExpanded('web');
    const cards = [app({ id: 'api' }), running({ tunnel: TUNNEL })];
    const { user, routes } = await mount({ 'GET api/apps': listing(cards), 'PUT api/apps/web/pin': { pins: ['web'] } });
    await user.click(button('web', 'Edit'));
    const input = within(screen.getByRole('article', { name: 'web' })).getByLabelText('user') as HTMLInputElement;
    await user.clear(input);
    await user.type(input, 'alice');
    routes['GET api/apps'] = listing(cards, { pins: ['web'] });
    await user.click(button('web', 'Pin web'));
    await waitFor(() => expect(names()).toStrictEqual(['web', 'api']));
    expect(within(screen.getByRole('article', { name: 'web' })).getByLabelText('user')).toBe(input);
    expect(input.value).toBe('alice');
  });

  // Invariant: a refresh that reorders the cards under an open Settings dialog keeps its draft.
  it('an open Settings draft survives a reorder', async () => {
    const { user, routes } = await mount({ 'GET api/apps': pinned() });
    await user.click(button('c', 'Settings'));
    const form = await screen.findByRole('form', { name: 'App settings' });
    const input = within(form).getByPlaceholderText('hub') as HTMLInputElement;
    await user.type(input, 'alice');
    routes['GET api/apps'] = pinned('c');
    await tabReturn();
    await waitFor(() => expect(names()).toStrictEqual(['c', 'a', 'b']));
    expect(within(screen.getByRole('form', { name: 'App settings' })).getByPlaceholderText('hub')).toBe(input);
    expect(input.value).toBe('alice');
  });
});
