import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { CLOSED_SECTIONS_KEY } from '@/lib/useClosedSections';
import type { App as AppT } from '@/lib/types';
import { app, isOff, json, listing, passHold, rows, says, stubFetch } from '@/test/fixtures';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); Reflect.deleteProperty(document, 'visibilityState'); });

// A tab-return refresh, as the browser signals it.
const tabReturn = () => act(async () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  document.dispatchEvent(new Event('visibilitychange'));
});
const gets = (calls: { method: string; url: string }[]) => calls.filter((c) => c.method === 'GET' && c.url === 'api/apps').length;
const running = (over: Partial<AppT> = {}) => app({ id: 'web', status: 'running', port: 5000, routes: [{ name: 'web', path: '/', urls: ['http://127.0.0.1:5000/'] }], ...over });

const heading = (name: RegExp) => screen.getByRole('button', { name });
const search = () => screen.getByRole('searchbox', { name: 'Find an app' }) as HTMLInputElement;
async function mount(routes: Parameters<typeof stubFetch>[0]) {
  const user = userEvent.setup();
  const stub = stubFetch(routes);
  render(<App />);
  await waitFor(() => expect(rows()).not.toHaveLength(0));
  /** Presses Refresh and waits for its listing. */
  const refresh = async (next?: unknown) => {
    if (next) stub.routes['GET api/apps'] = next;
    const before = gets(stub.calls);
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(gets(stub.calls)).toBe(before + 1));
    await act(async () => {});
  };
  return { user, refresh, ...stub };
}

describe('list states', () => {
  // Invariant: before the first answer the list shows a loading placeholder, then the apps.
  it('shows the loading placeholder, then the list', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    stubFetch({ 'GET api/apps': async () => { await gate; return json(listing([app({ id: 'web' })])); } });
    render(<App />);
    expect(screen.getByRole('status', { name: 'Loading apps…' })).toBeTruthy();
    release();
    expect(await screen.findByRole('button', { name: says(/^web, /) })).toBeTruthy();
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
    expect(await screen.findByRole('button', { name: says(/^web, /) })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // Invariant: an empty listing says how to add an app.
  it('an empty listing shows the empty text', async () => {
    stubFetch({ 'GET api/apps': listing([]) });
    render(<App />);
    expect(await screen.findByText('No apps found. Add a .hub.json to a sibling project.')).toBeTruthy();
  });

  // Invariant: a failed refresh after a successful load keeps the list and says they are stale.
  it('a failed manual Refresh after load keeps the list and shows the stale alert', async () => {
    const user = userEvent.setup();
    const { routes, calls } = stubFetch({ 'GET api/apps': listing([app({ id: 'web' })]) });
    render(<App />);
    await screen.findByRole('button', { name: says(/^web, /) });
    routes['GET api/apps'] = () => json({ error: 'down' }, 502);
    const before = gets(calls);
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(gets(calls)).toBe(before + 1));
    expect((await screen.findByRole('alert')).textContent).toMatch(/^Not updated since /);
    expect(screen.getByRole('button', { name: says(/^web, /) })).toBeTruthy();
    routes['GET api/apps'] = listing([app({ id: 'web' })]);
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  // Invariant: Retry on the stale notice loads again, once however often it is pressed meanwhile, and the notice goes
  // with the listing that arrives.
  it('Retry on the stale notice', async () => {
    const user = userEvent.setup();
    const { routes, calls } = stubFetch({ 'GET api/apps': listing([app({ id: 'web' })]) });
    render(<App />);
    await screen.findByRole('button', { name: says(/^web, /) });
    routes['GET api/apps'] = () => json({ error: 'down' }, 502);
    await tabReturn();
    const retry = await screen.findByRole('button', { name: 'Retry' });
    let answer = () => {};
    routes['GET api/apps'] = () => new Promise<Response>((r) => { answer = () => r(json(listing([app({ id: 'web' })]))); });
    const before = gets(calls);
    passHold();
    await user.click(retry);
    expect(isOff(retry)).toBe(true);
    await user.click(retry);
    expect(gets(calls)).toBe(before + 1);
    await act(async () => answer());
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull());
    expect(gets(calls)).toBe(before + 1);
  });

  // Invariant: nothing on the page reloads the listing on a timer.
  it('after the first load, minutes pass with no further GET api/apps', async () => {
    vi.useFakeTimers();
    const { calls } = stubFetch({ 'GET api/apps': listing([running()]) });
    render(<App />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByRole('button', { name: says(/^web, /) })).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000); });
    expect(gets(calls)).toBe(1);
  });

  // Invariant: the line under the list reports which share backends are available; an available tailscale also counts its
  // Funnel ports in use.
  it('the line under the list shows cloudflared and tailscale availability', async () => {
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
  it('the tailscale badge shows ports in use and, on click, lists each port and its holder; it changes only with a new listing', async () => {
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

  // Invariant: a change of state is announced, once, in the page's polite live region; the first listing is not.
  it('announces a start and its outcome', async () => {
    const user = userEvent.setup();
    const { routes } = stubFetch({ 'GET api/apps': listing([app({ id: 'web' })]) });
    const { container } = render(<App />);
    await screen.findByRole('button', { name: says(/^web, /) });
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
});

describe('sections', () => {
  const at = (day: number) => `2026-05-0${day}T00:00:00Z`;
  const apps = () => [
    running({ id: 'up', name: 'up', tunnel: { url: 'https://s.example', links: [] } }), app({ id: 'bad', status: 'crashed', error: 'exited with code 1' }),
    app({ id: 'old', lastCommitAt: at(1) }), app({ id: 'new', lastCommitAt: at(2) }), app({ id: 'pin' }),
  ];

  // Invariant: the sections stand in their order, each heading saying what is in it, and a worktree without a listed
  // main checkout is among the rest.
  it('pinned, running and the rest, with their headings', async () => {
    await mount({ 'GET api/apps': listing([...apps(), app({ id: 'lost:k', name: 'lost', isWorktree: true, branch: 'fix' })], { pins: ['pin'] }) });
    expect(rows()).toStrictEqual(['pin', 'bad', 'up', 'new', 'old', 'lost:k']);
    expect(heading(/^Pinned 1 app$/)).toBeTruthy();
    expect(heading(/^Also running or failed 2 apps, 1 running, 1 shared, 1 failed$/)).toBeTruthy();
    expect(heading(/^Other apps 3 apps$/)).toBeTruthy();
  });

  // Invariant: a pinned always-on host is a row of Pinned and not repeated under Also running, with its Open button; unpinned,
  // it is the last of the running.
  it('the always-on host: in Pinned when pinned, last among the running when not', async () => {
    const host = running({ id: 'code-conductor', name: 'code-conductor', alwaysOn: true });
    const others = [running({ id: 'up', name: 'up' }), app({ id: 'pin' })];
    const { refresh } = await mount({ 'GET api/apps': listing([host, ...others], { pins: ['code-conductor'] }) });
    expect(rows()).toStrictEqual(['code-conductor', 'up', 'pin']);
    expect(heading(/^Pinned 1 app/)).toBeTruthy();
    expect(heading(/^Also running/)).toBeTruthy();
    const hostRow = document.querySelector('[data-still="app:code-conductor"]')!;
    expect(hostRow.querySelector('[data-main]')?.getAttribute('aria-label')).toBe('Open code-conductor');
    await refresh(listing([host, ...others]));
    expect(rows()).toStrictEqual(['up', 'code-conductor', 'pin']);
    expect(heading(/^Running now/)).toBeTruthy();
  });

  // Invariant: a heading folds its section, still says what is inside, and stays folded on the next load.
  it('a heading folds its section, and that is remembered', async () => {
    const { user } = await mount({ 'GET api/apps': listing(apps()) });
    const running = heading(/^Running now or failed 2 apps/);
    expect(running.getAttribute('aria-expanded')).toBe('true');
    await user.click(running);
    expect(running.getAttribute('aria-expanded')).toBe('false');
    expect(running.textContent).toContain('1 failed');
    expect(rows()).toStrictEqual(['new', 'old', 'pin']);
    expect(JSON.parse(localStorage.getItem(CLOSED_SECTIONS_KEY)!)).toStrictEqual(['running']);
    document.body.replaceChildren();
    render(<App />);
    await waitFor(() => expect(rows()).toStrictEqual(['new', 'old', 'pin']));
    await user.click(heading(/^Running now/));
    expect(rows()).toHaveLength(5);
  });

  // Invariant: storage that is corrupt, refuses or can't even be reached leaves every section open and foldable, with a
  // warning that names the key.
  it.each([
    ['corrupt', () => { localStorage.setItem(CLOSED_SECTIONS_KEY, '{bad'); }],
    ['refusing', () => { const deny = () => { throw new Error('denied'); }; vi.stubGlobal('localStorage', { getItem: deny, setItem: deny, clear: () => {} }); }],
    ['out of reach', () => { vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new Error('sandboxed'); }); }],
  ])('%s storage: open, foldable, and a warning', async (_, arrange) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    arrange();
    const { user } = await mount({ 'GET api/apps': listing(apps()) });
    expect(rows()).toHaveLength(5);
    await user.click(heading(/^Other apps/));
    expect(rows()).toStrictEqual(['bad', 'up']);
    expect(warn.mock.calls.some((c) => String(c[0]).includes(CLOSED_SECTIONS_KEY))).toBe(true);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
});

describe('the order on screen', () => {
  const at = (day: number) => `2026-05-0${day}T00:00:00Z`;
  const three = (over: Record<string, Partial<AppT>> = {}) => [app({ id: 'a', lastCommitAt: at(3), ...over.a }), app({ id: 'b', lastCommitAt: at(2), ...over.b }), app({ id: 'c', lastCommitAt: at(1), ...over.c })];

  // Invariant: a start, a crash, a newer edit and another device's pin leave every row where it is on a tab return, a new
  // app goes last, and Refresh then works the order out anew.
  it('a tab return keeps the order, Refresh works it out anew', async () => {
    const { routes, calls, refresh } = await mount({ 'GET api/apps': listing(three()) });
    expect(rows()).toStrictEqual(['a', 'b', 'c']);
    routes['GET api/apps'] = listing([app({ id: 'fresh', lastCommitAt: at(9) }), ...three({ b: { status: 'crashed', error: 'exited' }, c: { status: 'running' } })], { pins: ['c'] });
    const before = gets(calls);
    await tabReturn();
    await waitFor(() => expect(gets(calls)).toBe(before + 1));
    await waitFor(() => expect(rows()).toStrictEqual(['a', 'b', 'c', 'fresh']));
    await refresh();
    expect(rows()).toStrictEqual(['c', 'b', 'fresh', 'a']);
  });

  // Invariant: a Refresh that brings no listing moves no row.
  it('a failed Refresh keeps the order', async () => {
    const { routes, refresh } = await mount({ 'GET api/apps': listing(three()) });
    routes['GET api/apps'] = listing(three({ c: { status: 'running' } }));
    await tabReturn();
    await screen.findByRole('button', { name: says(/^c, Running/) });
    await refresh(() => json({ error: 'down' }, 502));
    await screen.findByText(/^Not updated since/);
    expect(rows()).toStrictEqual(['a', 'b', 'c']);
    await refresh(listing(three({ c: { status: 'running' } })));
    expect(rows()).toStrictEqual(['c', 'a', 'b']);
  });

  // Invariant: a start leaves the app's row in its section.
  it('a start from its row does not move it', async () => {
    const { user, routes, calls } = await mount({ 'GET api/apps': listing(three()), 'POST api/apps/c/start': { id: 'c' } });
    routes['GET api/apps'] = listing(three({ c: { status: 'running' } }));
    passHold();
    await user.click(screen.getByRole('button', { name: 'Start c' }));
    await waitFor(() => expect(gets(calls)).toBe(2));
    await waitFor(() => expect(screen.getByRole('button', { name: says(/^c, Running/) })).toBeTruthy());
    expect(rows()).toStrictEqual(['a', 'b', 'c']);
  });

  // Invariant: a new search text works the order out anew.
  it('a search works the order out anew', async () => {
    const { user, routes } = await mount({ 'GET api/apps': listing(three()) });
    routes['GET api/apps'] = listing(three({ c: { status: 'running' } }));
    await tabReturn();
    await screen.findByRole('button', { name: says(/^c, Running/) });
    expect(rows()).toStrictEqual(['a', 'b', 'c']);
    await user.type(search(), 'x');
    expect(rows()).toStrictEqual([]);
    await user.clear(search());
    expect(rows()).toStrictEqual(['c', 'a', 'b']);
  });

  // Invariant: a pin made here moves its row at once, seen on the way back from the app's page.
  it('a pin made on the page is in its place back on the list', async () => {
    const { user, routes } = await mount({ 'GET api/apps': listing(three()), 'PUT api/apps/c/pin': { pins: ['c'] } });
    await user.click(screen.getByRole('button', { name: says(/^c, /) }));
    routes['GET api/apps'] = listing(three(), { pins: ['c'] });
    await user.click(await screen.findByRole('button', { name: 'Pin' }));
    await screen.findByRole('button', { name: 'Unpin' });
    await user.click(screen.getByRole('button', { name: 'Back to list' }));
    await waitFor(() => expect(rows()).toStrictEqual(['c', 'a', 'b']));
  });

  // Invariant: when the listing after a pin or unpin fails, the first one that arrives later sorts the list; until then
  // nothing moves, whatever is pressed.
  it.each<[string, string, string[], string[], string[]]>([
    ['Pin', 'PUT', [], ['a', 'b', 'c'], ['c', 'a', 'b']],
    ['Unpin', 'DELETE', ['c'], ['c', 'a', 'b'], ['a', 'b', 'c']],
  ])('%s, and the listing after it fails', async (name, method, pins, was, then) => {
    const { user, routes, refresh } = await mount({ 'GET api/apps': listing(three(), { pins }), [`${method} api/apps/c/pin`]: {} });
    await user.click(screen.getByRole('button', { name: says(/^c, /) }));
    routes['GET api/apps'] = () => json({ error: 'down' }, 502);
    await user.click(await screen.findByRole('button', { name }));
    await screen.findByText(/^Not updated since/);
    await user.click(screen.getByRole('button', { name: 'Back to list' }));
    await screen.findByRole('searchbox');
    await refresh();
    expect(rows()).toStrictEqual(was);
    routes['GET api/apps'] = listing(three(), { pins: pins.length ? [] : ['c'] });
    await tabReturn();
    await waitFor(() => expect(rows()).toStrictEqual(then));
  });
});

describe('search', () => {
  const named = (...names: string[]) => names.map((name, i) => ({ name, path: `/${i}`, urls: [`http://127.0.0.1:5000/${i}`] }));
  const apps = () => [
    app({ id: 'atlas', routes: named('Overview', 'Layer comparison') }), running({ id: 'notes', name: 'notes', routes: named('One', 'Two', 'Three', 'Four', 'Layer tool', 'Six') }),
    app({ id: 'clock' }), app({ id: 'clock:k', name: 'clock', isWorktree: true, branch: 'code-conductor/layer-fix' }),
  ];

  // Invariant: a search finds apps by link name too, in a folded section and among stopped worktrees, and shows the link:
  // before the status on a single row, and as the row to open in a group. Folding is as it was afterwards.
  it('finds and shows links, in folded sections too', async () => {
    localStorage.setItem(CLOSED_SECTIONS_KEY, '["rest"]');
    const { user } = await mount({ 'GET api/apps': listing(apps()) });
    expect(rows()).toStrictEqual(['notes']);
    await user.type(search(), ' LAYER ');
    expect(rows()).toStrictEqual(['notes', 'atlas', 'clock:k']);
    expect(screen.getByRole('heading', { name: /^Found 3 apps/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: says('atlas, Layer comparison · Not running') })).toBeTruthy();
    const group = within(screen.getByRole('group', { name: 'notes, 6 links' }));
    expect(group.getAllByRole('link').map((a) => a.getAttribute('aria-label'))).toStrictEqual(['Open Layer tool, notes']);
    expect(group.getByRole('button', { name: 'Show 5 more links of notes' })).toBeTruthy();
    await user.clear(search());
    expect(rows()).toStrictEqual(['notes']);
    expect(heading(/^Other apps/).getAttribute('aria-expanded')).toBe('false');
  });

  // Invariant: a search without a hit says so.
  it('no hit', async () => {
    const { user } = await mount({ 'GET api/apps': listing(apps()) });
    await user.type(search(), 'zzz');
    expect(screen.getByText('No app has that in its name, branch or links.')).toBeTruthy();
  });
});

describe('refusals', () => {
  // Invariant: a refused start reads Failed with its reason in the row and is said to a screen reader, again when it is
  // refused again for the same reason.
  it('a refused start: in the row, and announced', async () => {
    let answer = () => {};
    const { user } = await mount({
      'GET api/apps': listing([app({ id: 'web' })]),
      'POST api/apps/web/start': () => new Promise<Response>((r) => { answer = () => r(json({ error: 'port 3000 is busy\nmore' }, 409)); }),
    });
    const said = () => [...document.querySelectorAll('[aria-live=polite]')].map((el) => el.textContent).join('');
    for (const round of [1, 2]) {
      passHold();
      await user.click(screen.getByRole('button', { name: 'Start web' }));
      await waitFor(() => expect(said(), `round ${round}`).toBe(''));
      await act(async () => answer());
      expect(await screen.findByRole('button', { name: says('web, Failed: port 3000 is busy') })).toBeTruthy();
      await waitFor(() => expect(said()).toBe('web did not start: port 3000 is busy'));
    }
  });

  // Invariant: a refusal is judged by a listing asked for after it. One from before it, which still says `starting`, does
  // not make it go away; nor does the next one's failure.
  it.each([true, false])('a start refused while the listing says it is starting (the next listing comes: %s)', async (comes) => {
    const all = (a: Partial<AppT>) => listing([app({ id: 'a', ...a }), app({ id: 'b' })]);
    let refuse = () => {};
    let next = () => {};
    const { user, routes } = await mount({
      'GET api/apps': all({}),
      'POST api/apps/a/start': () => new Promise<Response>((r) => { refuse = () => r(json({ error: 'port 3000 is busy' }, 409)); }),
      'GET api/apps/a/settled?until=started': () => new Promise<Response>(() => {}),
    });
    passHold();
    await user.click(screen.getByRole('button', { name: 'Start a' }));
    routes['GET api/apps'] = all({ status: 'starting' });
    await tabReturn();
    await screen.findByRole('button', { name: says(/^a, Starting, \d/) });
    routes['GET api/apps'] = () => new Promise<Response>((r) => { next = () => r(comes ? json(all({})) : json({ error: 'down' }, 502)); });
    await act(async () => refuse());
    await act(async () => next());
    if (!comes) {
      await screen.findByText(/^Not updated since/);
      routes['GET api/apps'] = all({});
      await tabReturn();
    }
    expect(await screen.findByRole('button', { name: says('a, Failed: port 3000 is busy') })).toBeTruthy();
  });

  // Invariant: nor does a listing that was asked for before the refusal and arrives after it.
  it('a start refused while a listing is on its way', async () => {
    const all = (a: Partial<AppT>) => listing([app({ id: 'a', ...a }), app({ id: 'b' })]);
    let refuse = () => {};
    const answers: ((r: Response) => void)[] = [];
    const { user, routes } = await mount({
      'GET api/apps': all({}),
      'POST api/apps/a/start': () => new Promise<Response>((r) => { refuse = () => r(json({ error: 'port 3000 is busy' }, 409)); }),
      'GET api/apps/a/settled?until=started': () => new Promise<Response>(() => {}),
    });
    passHold();
    await user.click(screen.getByRole('button', { name: 'Start a' }));
    routes['GET api/apps'] = () => new Promise<Response>((r) => { answers.push(r); });
    await tabReturn();
    await act(async () => refuse());
    expect(answers).toHaveLength(1);
    await act(async () => answers[0](json(all({ status: 'starting' }))));
    await screen.findByRole('button', { name: says(/^a, Starting/) });
    await waitFor(() => expect(answers).toHaveLength(2));
    await act(async () => answers[1](json(all({}))));
    expect(await screen.findByRole('button', { name: says('a, Failed: port 3000 is busy') })).toBeTruthy();
  });

  // Invariant: a refused pin is no failure of the app.
  it('a refused pin does not read Failed', async () => {
    const { user } = await mount({ 'GET api/apps': listing([app({ id: 'web' })]), 'PUT api/apps/web/pin': () => json({ error: 'nope' }, 500) });
    await user.click(screen.getByRole('button', { name: says(/^web, /) }));
    await user.click(await screen.findByRole('button', { name: 'Pin' }));
    expect((await screen.findByRole('alert')).textContent).toContain('nope');
    await user.click(screen.getByRole('button', { name: 'Back to list' }));
    expect(await screen.findByRole('button', { name: says('web, Not running') })).toBeTruthy();
  });
});
