import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { app, json, link, listing, passHold, stubFetch } from '@/test/fixtures';
import type { App as AppT } from '@/lib/types';

const routes = [
  { name: 'Main', path: '/', urls: ['http://127.0.0.1:5000/'] },
  { name: 'Editor', path: '/edit?x=1', urls: ['http://127.0.0.1:5000/edit?x=1'] },
];
const web = (over: Partial<AppT> = {}) => listing([app({ id: 'web', routes, ...over })]);

let visible: DocumentVisibilityState;
beforeEach(() => {
  visible = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visible });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, 'visibilityState');
  document.head.replaceChildren();
  history.replaceState(null, '', '/');
});

interface Load { search?: string; meta?: boolean; type?: string; first?: unknown; routes?: Parameters<typeof stubFetch>[0] }
/** Loads the page at a direct link, by default one that may start the app. */
function open({ search = '?open=web', meta = true, type = 'navigate', first = web(), routes: more = {} }: Load = {}) {
  history.replaceState(null, '', `/${search}`);
  if (meta) {
    const el = document.createElement('meta');
    el.name = 'code-hub-auto-start';
    el.content = 'yes';
    document.head.append(el);
  }
  vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ type } as unknown as PerformanceEntry]);
  const never = () => new Promise<Response>(() => {});
  const stub = stubFetch({
    'GET api/apps': first,
    'GET api/apps/web/settled?until=started': never,
    'POST api/apps/web/start': () => { stub.routes['GET api/apps'] = web({ status: 'starting', startingForMs: 4000 }); return json({ id: 'web' }); },
    ...more,
  });
  const goTo = vi.fn();
  const page = render(<App goTo={goTo} />);
  const starts = () => stub.calls.filter((c) => c.url === 'api/apps/web/start').length;
  /** The next listing, as a return to the tab loads it. */
  const relist = async (next: unknown) => {
    stub.routes['GET api/apps'] = next;
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  };
  return { ...stub, ...page, goTo, starts, relist };
}
const title = (text: string | RegExp) => screen.findByRole('heading', { level: 1, name: text });
/** Its start is in a listing: from here on `relist` is the last word. */
const listedStarting = () => screen.findByText(/^Starting, \d+ s$/);
const button = (name: string) => screen.getByRole('button', { name });

describe('starting by itself', () => {
  // Invariant: a trusted load starts a stopped app once, shows how it goes, and goes on once to the linked route.
  it('starts once, shows progress, goes on once', async () => {
    const { starts, goTo, relist } = open({ search: '?open=web&route=%2Fedit%3Fx%3D1' });
    await title('Starting web');
    await listedStarting();
    expect(button('Stop')).toBeTruthy();
    expect(starts()).toBe(1);
    expect(goTo).not.toHaveBeenCalled();
    await relist(web({ status: 'running' }));
    await waitFor(() => expect(goTo).toHaveBeenCalledTimes(1));
    expect(goTo).toHaveBeenCalledWith('http://127.0.0.1:5000/edit?x=1');
    await relist(web({ status: 'running' }));
    expect(goTo).toHaveBeenCalledTimes(1);
    expect(starts()).toBe(1);
  });

  // Invariant: a load the server didn't vouch for, a reload and Back show a Start button and start nothing; the button does.
  it.each([
    ['no meta tag', { meta: false }],
    ['a reload', { type: 'reload' }],
    ['Back', { type: 'back_forward' }],
  ])('%s: starts only on a tap', async (_, load) => {
    const user = userEvent.setup();
    const { starts, relist } = open(load);
    await title('web is not running');
    await relist(web());
    expect(starts()).toBe(0);
    await user.click(button('Start')); // too soon to be meant
    expect(starts()).toBe(0);
    passHold();
    await user.click(button('Start'));
    await title('Starting web');
    expect(starts()).toBe(1);
  });

  // Invariant: a tab nobody has looked at starts nothing; the app starts when the tab shows, if it is still down then.
  it('waits until the tab is visible', async () => {
    visible = 'hidden';
    const { starts, relist } = open();
    await title('web is not running');
    expect(starts()).toBe(0);
    visible = 'visible';
    await relist(web());
    await title('Starting web');
    expect(starts()).toBe(1);
  });
  it('goes on when the app came up while the tab was hidden', async () => {
    visible = 'hidden';
    const { starts, goTo, relist } = open();
    await title('web is not running');
    visible = 'visible';
    await relist(web({ status: 'running' }));
    await waitFor(() => expect(goTo).toHaveBeenCalledTimes(1));
    expect(starts()).toBe(0);
  });

  // Invariant: the page never starts an app again that was stopped, on its way up or later.
  it('stopped midway: says so and starts nothing', async () => {
    const { starts, relist } = open();
    await listedStarting();
    await relist(web());
    await title('web is not running');
    expect(screen.getByText(/stopped before it was ready/)).toBeTruthy();
    expect(button('Start')).toBeTruthy();
    expect(starts()).toBe(1);
  });
  it('was up on arrival, stopped later: starts nothing', async () => {
    const { starts, goTo, relist } = open({ first: web({ status: 'running' }) });
    await waitFor(() => expect(goTo).toHaveBeenCalled());
    await relist(web());
    await title('web is not running');
    expect(starts()).toBe(0);
  });

  // Invariant: a start already under way is followed, with no second one, and a refusal for it is dropped.
  it('already starting: follows', async () => {
    const { starts } = open({ first: web({ status: 'starting' }) });
    await title('Starting web');
    expect(starts()).toBe(0);
  });
  it('a start refused because another tab was first: follows, no error', async () => {
    const stub = open({ routes: { 'POST api/apps/web/start': () => { stub.routes['GET api/apps'] = web({ status: 'starting' }); return json({ error: 'already starting' }, 409); } } });
    await title('Starting web');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Stop' }).hasAttribute('disabled')).toBe(false));
    expect(screen.queryByText('already starting')).toBeNull();
    await stub.relist(web());
    await title('web is not running');
    expect(screen.queryByText('already starting')).toBeNull();
  });
});

describe('a start that fails', () => {
  // Invariant: a crash shows its reason and log, which can be copied, and Try again starts once more.
  it('crashed: the reason, the log, Copy log and Try again', async () => {
    const user = userEvent.setup();
    const { starts, relist } = open();
    await listedStarting();
    await relist(web({ status: 'crashed', error: 'exited (code=1)\nError: no module' }));
    await title('web did not start');
    expect(screen.getByRole('alert').textContent).toBe('exited (code=1)');
    expect(screen.getByLabelText('Log').textContent).toBe('Error: no module');
    await user.click(button('Copy log'));
    expect(await navigator.clipboard.readText()).toBe('Error: no module');
    passHold();
    await user.click(button('Try again'));
    await title('Starting web');
    expect(starts()).toBe(2);
  });
  // Invariant: a refusal shows as it is, with no log to copy.
  it('refused: the refusal and Try again', async () => {
    const { starts } = open({ routes: { 'POST api/apps/web/start': () => json({ error: 'port 3000 is already in use' }, 409) } });
    await title('web did not start');
    expect(screen.getByRole('alert').textContent).toBe('port 3000 is already in use');
    expect(button('Try again')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Copy log' })).toBeNull();
    expect(starts()).toBe(1);
  });
  // Invariant: a failed Stop says why while the app goes on starting.
  it('a failed Stop shows its error', async () => {
    const user = userEvent.setup();
    open({ first: web({ status: 'starting' }), routes: { 'POST api/apps/web/stop': () => json({ error: 'cannot stop' }, 500) } });
    await title('Starting web');
    await user.click(button('Stop'));
    expect(await screen.findByText('cannot stop')).toBeTruthy();
    await title('Starting web');
  });
});

describe('slow', () => {
  // Invariant: a slow app says why and can be opened anyway; the page follows it and goes on once it is ready.
  it('offers Open anyway, and goes on when ready', async () => {
    const { goTo, relist } = open({ first: web({ status: 'unconfirmed', error: 'no answer after 30s' }) });
    await title(/taking a while/);
    expect(screen.getByRole('alert').textContent).toContain('no answer after 30s');
    expect(screen.getByRole('link', { name: 'Open anyway' }).getAttribute('href')).toBe('http://127.0.0.1:5000/');
    expect(button('Stop')).toBeTruthy();
    expect(goTo).not.toHaveBeenCalled();
    await relist(web({ status: 'ready' }));
    await waitFor(() => expect(goTo).toHaveBeenCalledWith('http://127.0.0.1:5000/'));
  });
});

describe('where it goes', () => {
  // Invariant: inside a frame the page never navigates and never starts by itself; Open is a new-tab link.
  it('in a frame: Open, no navigation', async () => {
    vi.stubGlobal('top', {});
    const { goTo } = open({ first: web({ status: 'running' }), meta: false });
    await title('web is running');
    const a = screen.getByRole('link', { name: 'Open' });
    expect(a.getAttribute('href')).toBe('http://127.0.0.1:5000/');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(goTo).not.toHaveBeenCalled();
  });
  // Invariant: only a declared route's http(s) address is ever gone to, whatever the link says.
  it.each(['javascript:alert(1)', 'https://evil.example/', '//evil.example', '/nope'])('route=%s: opens and starts nothing', async (route) => {
    const { goTo, starts, relist } = open({ search: `?open=web&route=${encodeURIComponent(route)}` });
    await title(/no such page/);
    await relist(web({ status: 'running' }));
    expect(starts()).toBe(0);
    expect(goTo).not.toHaveBeenCalled();
    const hrefs = screen.getAllByRole('link').map((a) => new URL(a.getAttribute('href')!));
    expect(hrefs.map((u) => [u.searchParams.get('open'), u.searchParams.get('route')])).toStrictEqual([['web', '/'], ['web', '/edit?x=1']]);
  });
  it('a declared route with another scheme: no navigation', async () => {
    const { goTo } = open({ first: web({ status: 'running', routes: [{ name: 'Main', path: '/', urls: ['javascript:alert(1)'] }] }) });
    await title('web is running');
    expect(goTo).not.toHaveBeenCalled();
    expect(screen.queryByRole('link')).toBeNull();
  });
  // Invariant: a browser no address is known to reach stays, with the app's Open and its live share's link for the route.
  it('on another host: Open and the share\'s link, no navigation', async () => {
    const hostname = vi.spyOn(location, 'hostname', 'get').mockReturnValue('cc.example');
    const links = [link('https://s.example/', { openUrl: 'https://s.example/?t=1' }), link('https://s.example/edit', { path: '/edit?x=1', openUrl: 'https://s.example/edit?x=1&t=1' })];
    const shared = (paused: boolean) => web({ status: 'running', tunnel: { kind: 'tunnel', url: 'https://s.example', links, paused } });
    const { goTo, relist } = open({ search: '?open=web&route=%2Fedit%3Fx%3D1', first: shared(false) });
    await title('web is running');
    expect(screen.getByText(/may not reach it/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('http://127.0.0.1:5000/edit?x=1');
    expect(screen.getByRole('link', { name: 'Open the shared link' }).getAttribute('href')).toBe('https://s.example/edit?x=1&t=1');
    await relist(shared(true));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Open the shared link' })).toBeNull());
    expect(goTo).not.toHaveBeenCalled();
    hostname.mockRestore();
  });
});

describe('the rest', () => {
  // Invariant: an unknown app says so, and All apps shows the list, leaving a URL that is no direct link.
  it('unknown app, then All apps', async () => {
    const user = userEvent.setup();
    const { starts } = open({ search: '?open=gone' });
    await title('No such app');
    expect(screen.getByText('gone')).toBeTruthy();
    await user.click(button('All apps'));
    expect(await screen.findByRole('article', { name: 'web' })).toBeTruthy();
    expect(location.search).toBe('');
    expect(starts()).toBe(0);
  });
  // Invariant: another link taken to in place, as code-conductor steers an open frame, shows that app and starts nothing.
  it('popstate shows the new link without starting it', async () => {
    const { calls } = open({ search: '?open=web', first: listing([app({ id: 'web', routes, status: 'starting' }), app({ id: 'api', routes })]) });
    await title('Starting web');
    history.replaceState(null, '', '/?open=api');
    await act(async () => { window.dispatchEvent(new PopStateEvent('popstate')); });
    await title('api is not running');
    history.replaceState(null, '', '/');
    await act(async () => { window.dispatchEvent(new PopStateEvent('popstate')); });
    expect(await screen.findByRole('article', { name: 'api' })).toBeTruthy();
    expect(calls.filter((c) => c.method !== 'GET')).toStrictEqual([]);
  });
  // Invariant: an app that can't be started offers no Start.
  it('broken: says why, no Start', async () => {
    open({ first: web({ manifestError: 'bad json', routes: [] }) });
    await title(/can't be started/);
    expect(screen.getByRole('alert').textContent).toBe('bad json');
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
  });
  // Invariant: while code-hub can't be reached the page says so and keeps trying by itself.
  it('hub unreachable: retries, then carries on', async () => {
    vi.useFakeTimers();
    try {
      const { routes: stubs, starts } = open({ first: () => { throw new TypeError('failed to fetch'); } });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe("Can't reach code-hub");
      expect(starts()).toBe(0);
      stubs['GET api/apps'] = web();
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Starting web');
      expect(starts()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
  // Invariant: the page announces its own app's changes, not those of others.
  it('announces only its app', async () => {
    const both = (a: Partial<AppT>, b: Partial<AppT>) => listing([app({ id: 'web', routes, ...a }), app({ id: 'api', routes, ...b })]);
    const { container, relist } = open({ meta: false, first: both({}, {}) });
    await title('web is not running');
    await relist(both({ status: 'starting' }, { status: 'starting' }));
    const region = container.querySelector('main > [aria-live]') as HTMLElement;
    await waitFor(() => expect(region.textContent).toBe('web is starting'));
    expect(within(region).queryByText(/api/)).toBeNull();
  });
});
