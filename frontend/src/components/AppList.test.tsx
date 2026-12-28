import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { CLOSED_SECTIONS_KEY } from '@/lib/useClosedSections';
import type { App as AppT } from '@/lib/types';
import { app, fakeCc, far, isOff, json, listing, passHold, rows, says, setWidth, stubFetch, worktree } from '@/test/fixtures';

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
  const capped = (pane: string) => document.querySelector(`[data-pane=${pane}] > .max-w-\\[var\\(--cc-session-width\\,42rem\\)\\]`) !== null;
  // Invariant: what shows alone is capped by cc's session width, 42rem standalone; the list and a page side by side are not.
  it('the session width caps a pane that shows alone', async () => {
    const { user } = await mount({ 'GET api/apps': listing([app({ id: 'web' })]) });
    expect(capped('list')).toBe(true);
    act(() => { setWidth(1280); });
    expect(capped('list')).toBe(true);
    await user.click(screen.getByRole('button', { name: says(/^web, /) }));
    expect([capped('list'), capped('page')]).toStrictEqual([false, false]);
    act(() => { setWidth(412); });
    expect(document.querySelector('[data-pane=list]')).toBeNull();
    expect(capped('page')).toBe(true);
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

  const HELD = () => new Promise<Response>(() => {});
  /** The apps by id with `over`, and a start (or another request) of `id` that waits for `answer`. */
  async function acting(first: AppT[], id: string, { pins = [] as string[], url = `POST api/apps/${id}/start` } = {}) {
    let answer: (r: Response) => void = () => {};
    const stub = await mount({
      'GET api/apps': listing(first, { pins }),
      [url]: () => new Promise<Response>((r) => { answer = r; }),
      ...Object.fromEntries(first.map((a) => [`GET api/apps/${a.id}/settled?until=started`, HELD])),
    });
    const show = (apps: AppT[]) => { stub.routes['GET api/apps'] = listing(apps, { pins }); };
    return {
      ...stub,
      show,
      start: async (name = `Start ${id}`) => { passHold(); await stub.user.click(screen.getByRole('button', { name })); },
      /** The answer to the request; the listing after it is `apps`, or fails without. */
      answer: async (apps: AppT[] | null, reply: Response = json({ id })) => {
        if (apps) show(apps);
        else stub.routes['GET api/apps'] = () => json({ error: 'down' }, 502);
        await act(async () => answer(reply));
        if (!apps) await screen.findByText(/^Not updated since/);
      },
      tab: async (apps: AppT[]) => { show(apps); await tabReturn(); },
    };
  }
  const up = { status: 'running' } as const;

  // Invariant: a start moves its row at the tap to the end of the running section, before the server has answered, and
  // nothing that becomes of it moves it again.
  it.each<[string, Partial<AppT>, RegExp]>([
    ['running', up, /^b, Running/], ['slow', { status: 'unconfirmed', error: 'no answer' }, /^b, Slow/], ['crashed', { status: 'crashed', error: 'exited' }, /^b, Failed/],
  ])('a start moves its row at the tap, and it stays there: %s', async (_, end, name) => {
    const { start, answer, tab } = await acting(three({ c: up }), 'b');
    await start();
    expect(rows()).toStrictEqual(['c', 'b', 'a']);
    expect(heading(/^Running now 2 apps, 1 running$/)).toBeTruthy();
    expect(heading(/^Other apps 1 app$/)).toBeTruthy();
    await answer(three({ c: up, b: { status: 'starting' } }));
    await screen.findByRole('button', { name: says(/^b, Starting, \d/) });
    expect(rows()).toStrictEqual(['c', 'b', 'a']);
    await tab(three({ c: up, b: end }));
    await screen.findByRole('button', { name: says(name) });
    expect(rows()).toStrictEqual(['c', 'b', 'a']);
  });
  // Invariant: a pinned app keeps its place when it is started, and beside pins the section is Also running.
  it('a start with pins', async () => {
    const pinned = await acting(three(), 'a', { pins: ['c', 'a'] });
    await pinned.start();
    expect(rows()).toStrictEqual(['c', 'a', 'b']);
    pinned.routes['POST api/apps/b/start'] = HELD;
    await pinned.start('Start b');
    expect(rows()).toStrictEqual(['c', 'a', 'b']);
    expect(heading(/^Also running 1 app/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Other apps/ })).toBeNull();
  });
  // Invariant: only the started app moves: one that has crashed elsewhere stays where it is.
  it('a start leaves the others where they are', async () => {
    const { start, answer, tab } = await acting(three(), 'c');
    const crashed = { a: { status: 'crashed', error: 'exited' } } as const;
    await tab(three(crashed));
    await screen.findByRole('button', { name: says(/^a, Failed/) });
    await start();
    expect(rows()).toStrictEqual(['c', 'a', 'b']);
    await answer(three({ ...crashed, c: up }));
    await screen.findByRole('button', { name: says(/^c, Running/) });
    expect(rows()).toStrictEqual(['c', 'a', 'b']);
  });
  // Invariant: a start from here moves the row for once: a later stop on another device leaves it until a Refresh.
  it('stopped elsewhere after a start here', async () => {
    const { start, answer, tab, refresh } = await acting(three(), 'c');
    await start();
    await answer(three({ c: up }));
    await screen.findByRole('button', { name: says(/^c, Running/) });
    await tab(three());
    await screen.findByRole('button', { name: says(/^c, Edited/) });
    expect(rows()).toStrictEqual(['c', 'a', 'b']);
    await refresh();
    expect(rows()).toStrictEqual(['a', 'b', 'c']);
  });
  // Invariant: a refused start stays in the running section and says why, also after later listings.
  it('a refused start', async () => {
    const { start, answer, tab } = await acting(three(), 'c');
    await start();
    await answer(three(), json({ error: 'port 3000 is busy' }, 409));
    await screen.findByRole('button', { name: says('c, Failed: port 3000 is busy') });
    expect(heading(/^Running now or failed 1 app, 1 failed$/)).toBeTruthy();
    await tab(three());
    expect(rows()).toStrictEqual(['c', 'a', 'b']);
  });
  // Invariant: a Refresh during a start, whose listing knows nothing of it yet, keeps the row in the running section.
  it('a Refresh during a start', async () => {
    const { start, refresh } = await acting(three(), 'c');
    await start();
    await refresh();
    expect(rows()).toStrictEqual(['c', 'a', 'b']);
  });

  const asks = () => json({ error: 'No Tailscale address is free.', code: 'ASK' }, 409);
  const away = { here: far({ openVia: { mode: 'tailscale' } }) };
  const REACH = { url: 'POST api/apps/b/reach' };
  const NEW = /new address each time/;
  // Invariant: when the server answers a start with a question, nothing was started: the row is back in its place, and a
  // choice moves it again.
  it('a start that asks', async () => {
    const { user, start, answer } = await acting(three({ b: away }), 'b', REACH);
    await start();
    expect(rows()).toStrictEqual(['b', 'a', 'c']);
    await answer(three({ b: away }), asks());
    const dialog = await screen.findByRole('dialog');
    expect(rows()).toStrictEqual(['a', 'b', 'c']);
    passHold();
    await user.click(within(dialog).getByRole('button', { name: NEW }));
    expect(rows()).toStrictEqual(['b', 'a', 'c']);
  });
  // Invariant: the same when the listing after it fails: the next one that comes decides.
  it('a start that asks, and the listing after it fails', async () => {
    const { start, answer, tab } = await acting(three({ b: away }), 'b', REACH);
    await start();
    await answer(null, asks());
    await screen.findByRole('dialog');
    expect(rows()).toStrictEqual(['b', 'a', 'c']);
    await tab(three({ b: away }));
    await waitFor(() => expect(rows()).toStrictEqual(['a', 'b', 'c']));
  });
  // Invariant: a start on the app's page, also through the question, shows in the list on the way back.
  it.each([false, true])('a start on the page (through the question: %s)', async (asked) => {
    const over = asked ? { here: far() } : {};
    const { user, start } = await acting(three({ b: over }), 'b', asked ? REACH : {});
    await user.click(screen.getByRole('button', { name: says(/^b, /) }));
    await screen.findByRole('article', { name: 'b' });
    await start('Start');
    if (asked) {
      const dialog = await screen.findByRole('dialog');
      passHold();
      await user.click(within(dialog).getByRole('button', { name: NEW }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      passHold();
    }
    await user.click(await screen.findByRole('button', { name: 'Back to list' }));
    await waitFor(() => expect(rows()).toStrictEqual(['b', 'a', 'c']));
  });

  const STOP = { url: 'POST api/apps/b/stop' };
  /** Opens the page of `b` and stops it there. */
  const stop = async (user: ReturnType<typeof userEvent.setup>, title: RegExp = /^b, /) => {
    await user.click(screen.getByRole('button', { name: says(title) }));
    await user.click(await screen.findByRole('button', { name: 'Stop' }));
  };
  const back = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole('button', { name: 'Back to list' }));
    await screen.findByRole('searchbox');
  };
  // Invariant: a Stop takes its row to its place by last edit among the other apps, with the first listing that comes after it.
  it.each([false, true])('a Stop on the page (the listing after it fails: %s)', async (fails) => {
    const { user, answer, tab } = await acting(three({ b: up }), 'b', STOP);
    expect(rows()).toStrictEqual(['b', 'a', 'c']);
    await stop(user);
    await answer(fails ? null : three());
    if (fails) await tab(three());
    await back(user);
    await waitFor(() => expect(rows()).toStrictEqual(['a', 'b', 'c']));
  });
  // Invariant: a refused Stop moves nothing.
  it('a refused Stop', async () => {
    const { user, answer } = await acting(three({ b: up }), 'b', STOP);
    await stop(user);
    await answer(three({ b: up }), json({ error: 'nope' }, 500));
    await screen.findByRole('alert');
    await back(user);
    expect(rows()).toStrictEqual(['b', 'a', 'c']);
  });
  // Invariant: a stopped worktree of a listed project leaves the list.
  it('a Stop of a worktree', async () => {
    const tree = (over: Partial<AppT> = {}) => app({ id: 'a:k', name: 'a', isWorktree: true, branch: 'fix', ...over });
    const { user, answer } = await acting([...three(), tree(up)], 'a:k', { url: 'POST api/apps/a%3Ak/stop' });
    expect(rows()).toStrictEqual(['a:k', 'a', 'b', 'c']);
    await stop(user, /^fix, /);
    await answer([...three(), tree()]);
    await back(user);
    expect(rows()).toStrictEqual(['a', 'b', 'c']);
  });

  const folded = () => JSON.parse(localStorage.getItem(CLOSED_SECTIONS_KEY)!) as string[];
  // Invariant: a start unfolds the section its row goes to, at once and for good, and no other; folding it again while the app
  // is still starting counts.
  it('a start into a folded section', async () => {
    localStorage.setItem(CLOSED_SECTIONS_KEY, '["found","running"]');
    const { user, start, answer } = await acting(three({ c: up }), 'b');
    expect(rows()).toStrictEqual(['a', 'b']);
    await start();
    expect(rows()).toStrictEqual(['c', 'b', 'a']);
    expect(folded()).toStrictEqual(['found']);
    await user.click(heading(/^Running now/));
    await answer(three({ c: up, b: up }));
    await screen.findByRole('button', { name: /^Running now 2 apps, 2 running/ });
    expect(rows()).toStrictEqual(['a']);
    expect(folded()).toStrictEqual(['found', 'running']);
  });
  // Invariant: a Stop unfolds nothing: the heading counts the app, and with no row to go back to the focus goes to the list's title.
  it('a Stop into a folded section', async () => {
    localStorage.setItem(CLOSED_SECTIONS_KEY, '["rest"]');
    const { user, answer } = await acting(three({ b: up }), 'b', STOP);
    await stop(user);
    await answer(three());
    await back(user);
    expect(rows()).toStrictEqual([]);
    const other = heading(/^Other apps 3 apps$/);
    expect(other.getAttribute('aria-expanded')).toBe('false');
    expect(folded()).toStrictEqual(['rest']);
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Apps' }));
  });
  // Invariant: a start that asks folds and unfolds nothing among the other apps.
  it('a start on the page that asks, with the other apps folded', async () => {
    localStorage.setItem(CLOSED_SECTIONS_KEY, '["rest"]');
    const { user, start, answer } = await acting(three({ a: up, b: away }), 'b', REACH);
    await user.type(search(), 'b');
    await user.click(screen.getByRole('button', { name: says(/^b, /) }));
    await start('Start');
    await answer(three({ a: up, b: away }), asks());
    passHold();
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    passHold();
    await back(user);
    await user.clear(search());
    expect(rows()).toStrictEqual(['a']);
    expect(folded()).toStrictEqual(['rest']);
  });
  // Invariant: a start during a search moves nothing in it; without the search the app is among the running.
  it('a start during a search', async () => {
    const { user, start, answer } = await acting([app({ id: 'x1' }), app({ id: 'x2' }), app({ id: 'x3' })], 'x2');
    await user.type(search(), 'x');
    await start();
    expect(rows()).toStrictEqual(['x1', 'x2', 'x3']);
    await answer([app({ id: 'x1' }), app({ id: 'x2', ...up }), app({ id: 'x3' })]);
    await screen.findByRole('button', { name: says(/^x2, Running/) });
    expect(rows()).toStrictEqual(['x1', 'x2', 'x3']);
    await user.clear(search());
    expect(rows()).toStrictEqual(['x2', 'x1', 'x3']);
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

describe('the open session\'s worktree', () => {
  const route = (id: string) => ({ routes: [{ name: 'Main', path: '/', urls: [`http://127.0.0.1:5000/${id}`] }] });
  const up = { status: 'running' } as const;
  const apps = (over: Partial<AppT> = {}) => [app({ id: 'web' }), app({ id: 'api', ...up }), worktree('web:one', { ...route('one'), ...over }), worktree('web:two', { ...route('two'), ...up })];
  const session = (key: string | null) => ({ project: 'web', worktree: key });
  const top = () => screen.queryByRole('heading', { name: "This session's worktree" })?.closest('section') ?? null;
  const main = () => top()!.querySelector('[data-main]')!.getAttribute('aria-label');
  async function open(listed: AppT[], key: string | null, more: Parameters<typeof stubFetch>[0] = {}) {
    const cc = fakeCc();
    cc.tell(session(key));
    const page = await mount({ 'GET api/apps': listing(listed), ...more });
    return { ...page, tell: (next: string | null) => act(async () => cc.tell(session(next))) };
  }

  // Invariant: a stopped worktree of the open session is the first row, once, with its main button, and stays there through a Start here and a Stop here.
  it('on top through Start and Stop', async () => {
    const { user, routes } = await open(apps(), 'one', {
      'POST api/apps/web%3Aone/start': () => { routes['GET api/apps'] = listing(apps(up)); return json({ id: 'web:one' }); },
      'POST api/apps/web%3Aone/stop': () => { routes['GET api/apps'] = listing(apps()); return json({ id: 'web:one' }); },
    });
    const order = ['web:one', 'api', 'web:two', 'web'];
    expect(rows()).toStrictEqual(order);
    expect(main()).toBe('Start web — code-conductor/one');
    expect(heading(/^Also running 2 apps/)).toBeTruthy();
    passHold();
    await user.click(within(top()!).getByRole('button', { name: /^Start/ }));
    await waitFor(() => expect(main()).toBe('Open web — code-conductor/one'));
    expect(rows()).toStrictEqual(order);
    await user.click(screen.getByRole('button', { name: says(/^one, /) }));
    await user.click(await screen.findByRole('button', { name: 'Stop' }));
    await screen.findByRole('button', { name: 'Start' });
    await user.click(screen.getByRole('button', { name: 'Back to list' }));
    await waitFor(() => expect(rows()).toStrictEqual(order));
    expect(main()).toBe('Start web — code-conductor/one');
  });

  // Invariant: a change of session swaps the top row and moves no other, without a request for a worktree that is listed; a
  // session in a main checkout has no top row.
  it('a change of session', async () => {
    const { calls, tell } = await open(apps(up), 'one');
    expect(rows()).toStrictEqual(['web:one', 'api', 'web:two', 'web']);
    await tell('two');
    expect(rows()).toStrictEqual(['web:two', 'api', 'web:one', 'web']);
    await tell(null);
    expect(top()).toBeNull();
    expect(rows()).toStrictEqual(['api', 'web:one', 'web:two', 'web']);
    expect(heading(/^Running now 3 apps/)).toBeTruthy();
    expect(gets(calls)).toBe(1);
  });

  // Invariant: a worktree that isn't in the listing is looked for once, whatever comes of it, and again only for another session.
  it('a worktree that is not listed', async () => {
    const { routes, calls, tell } = await open(apps(), 'one');
    await tell('gone');
    await waitFor(() => expect(gets(calls)).toBe(2));
    expect(top()).toBeNull();
    await tell('gone');
    await tabReturn();
    expect(gets(calls)).toBe(3); // the tab return's own
    routes['GET api/apps'] = listing([...apps(), worktree('web:new')]);
    await tell('new');
    await waitFor(() => expect(rows()[0]).toBe('web:new'));
    expect(gets(calls)).toBe(4);
  });

  // Invariant: a change of session moves nothing among the results of a search, and shows once it is cleared.
  it('during a search', async () => {
    const { user, tell } = await open(apps(up), 'one');
    await user.type(search(), 'web');
    expect(rows()).toStrictEqual(['web:one', 'web:two', 'web']);
    await tell('two');
    expect(rows()).toStrictEqual(['web:one', 'web:two', 'web']);
    expect(top()).toBeNull();
    await user.clear(search());
    expect(rows()[0]).toBe('web:two');
    expect(top()).toBeTruthy();
  });

  // Invariant: a section stays folded when the change of session brings an app into it.
  it('a folded section stays folded', async () => {
    localStorage.setItem(CLOSED_SECTIONS_KEY, '["running"]');
    const { tell } = await open(apps(up), 'one');
    await tell('two');
    expect(rows()).toStrictEqual(['web:two', 'web']);
    expect(heading(/^Also running 2 apps/).getAttribute('aria-expanded')).toBe('false');
  });

  // Invariant: beside the list, the page that is open stays when the session changes.
  it('leaves the open page alone', async () => {
    setWidth(1280);
    history.replaceState(null, '', '/?app=web%3Aone');
    const { tell } = await open(apps(up), 'one');
    expect(top()!.querySelector('[data-row]')!.getAttribute('aria-current')).toBe('page');
    await tell('two');
    expect(top()!.querySelector('[data-row]')!.getAttribute('aria-current')).toBeNull();
    expect(screen.getByRole('article', { name: /one/ })).toBeTruthy();
  });
});
