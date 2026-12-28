import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { app, far, json, link, listing, passHold, shared, stopClock, says, stubFetch } from '@/test/fixtures';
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

  // Invariant: one load starts the app once, even when no listing ever shows the start.
  it('starts once while the listing still says stopped', async () => {
    const { starts, relist } = open({ routes: { 'POST api/apps/web/start': { id: 'web' } } });
    await waitFor(() => expect(starts()).toBe(1));
    await title('web is not running');
    for (let i = 0; i < 3; i++) await relist(web());
    await title('web is not running');
    expect(starts()).toBe(1);
  });

  // Invariant: the page goes on once, even if it is still there when the app goes down and comes back.
  it('goes on once, though the app goes down and comes back', async () => {
    const { goTo, relist } = open({ first: web({ status: 'running' }) });
    await waitFor(() => expect(goTo).toHaveBeenCalledTimes(1));
    await relist(web());
    await title('web is not running');
    await relist(web({ status: 'running' }));
    await title('Opening web');
    expect(goTo).toHaveBeenCalledTimes(1);
  });

  // Invariant: going on replaces the page, so Back does not return to it.
  it('goes on by location.replace', async () => {
    const replace = vi.spyOn(location, 'replace').mockImplementation(() => {});
    const assign = vi.spyOn(location, 'assign').mockImplementation(() => {});
    history.replaceState(null, '', '/?open=web');
    stubFetch({ 'GET api/apps': web({ status: 'running' }) });
    render(<App />);
    await waitFor(() => expect(replace).toHaveBeenCalledTimes(1));
    expect(replace).toHaveBeenCalledWith('http://127.0.0.1:5000/');
    expect(assign).not.toHaveBeenCalled();
  });

  // Invariant: a load the server didn't vouch for, a reload and Back show a Start button and start nothing; the button does.
  it.each([
    ['no meta tag', { meta: false }],
    ['a reload', { type: 'reload' }],
    ['Back', { type: 'back_forward' }],
  ])('%s: starts only on a tap', async (_, load) => {
    const user = userEvent.setup();
    stopClock();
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
    await waitFor(() => expect(screen.getByRole('button', { name: 'Stop' }).hasAttribute('aria-disabled')).toBe(false));
    expect(screen.queryByText('already starting')).toBeNull();
    await stub.relist(web());
    await title('web is not running');
    expect(screen.queryByText('already starting')).toBeNull();
  });
});

describe('the main button', () => {
  // Invariant: the button shows a start as soon as it is asked for, before the server has answered.
  it('waits while the start request is in flight', async () => {
    const { starts } = open({ routes: { 'POST api/apps/web/start': () => new Promise<Response>(() => {}) } });
    await waitFor(() => expect(starts()).toBe(1));
    expect(button('Starting').getAttribute('aria-disabled')).toBe('true');
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
  });

  // Invariant: the focus stays on the button through every state of a start, the failed one included.
  it('keeps the focus from Start to Open', async () => {
    vi.stubGlobal('top', {}); // framed, so the page stays when the app is up
    const user = userEvent.setup();
    const { relist } = open({ meta: false });
    await title('web is not running');
    const focused = (role: string, name: string) => expect(document.activeElement).toBe(screen.getByRole(role, { name }));
    button('Start').focus();
    passHold();
    await user.keyboard('{Enter}');
    await listedStarting();
    focused('button', 'Starting');
    await relist(web({ status: 'crashed', error: 'exited' }));
    await title('web did not start');
    focused('button', 'Try again');
    await relist(web({ status: 'starting' }));
    await title('Starting web');
    focused('button', 'Starting');
    await relist(web({ status: 'unconfirmed', error: 'no answer' }));
    await title(/taking a while/);
    focused('link', 'Open anyway');
    await relist(web({ status: 'running' }));
    await title('web is running');
    focused('link', 'Open');
  });

  // Invariant: after a Stop the focus is on Start, where neither a second Enter nor a held one starts the app again.
  it.each(['starting', 'unconfirmed'] as const)('takes the focus after a Stop while %s, without a start', async (status) => {
    const user = userEvent.setup();
    stopClock();
    const stub = open({ meta: false, first: web({ status, error: 'no answer' }), routes: { 'POST api/apps/web/stop': () => { stub.routes['GET api/apps'] = web(); return json({ id: 'web' }); } } });
    await screen.findByRole('button', { name: 'Stop' });
    passHold();
    button('Stop').focus();
    await user.keyboard('{Enter}');
    await title('web is not running');
    await waitFor(() => expect(document.activeElement).toBe(button('Start')));
    await user.keyboard('{Enter}');
    expect(stub.starts()).toBe(0);
    passHold();
    expect(fireEvent.keyDown(button('Start'), { key: 'Enter', repeat: true })).toBe(false);
    await user.keyboard('{Enter}'); // meant
    await waitFor(() => expect(stub.starts()).toBe(1));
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
  // Invariant: the log opens at its end, where the error is.
  it('shows the end of the log', async () => {
    const height = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(900);
    const { relist } = open();
    await listedStarting();
    await relist(web({ status: 'crashed', error: 'exited\nfirst\nlast' }));
    expect((await screen.findByLabelText('Log')).scrollTop).toBe(900);
    height.mockRestore();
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
  it('refused while a listing says it is starting: the refusal, once a later one says it is down', async () => {
    let refuse = () => {};
    let next = () => {};
    const { routes: replies, relist } = open({ routes: { 'POST api/apps/web/start': () => new Promise<Response>((r) => { refuse = () => r(json({ error: 'port 3000 is busy' }, 409)); }) } });
    await title('Starting web');
    await relist(web({ status: 'starting' }));
    replies['GET api/apps'] = () => new Promise<Response>((r) => { next = () => r(json(web())); });
    await act(async () => refuse());
    await act(async () => next());
    await title('web did not start');
    expect(screen.getByRole('alert').textContent).toBe('port 3000 is busy');
  });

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
  // Invariant: a route's link counts only after the hold, like the main button: another website can lead here.
  it('a route link is held', async () => {
    const followed: boolean[] = [];
    const onClick = (e: MouseEvent) => { followed.push(!e.defaultPrevented); e.preventDefault(); };
    document.addEventListener('click', onClick);
    try {
      const user = userEvent.setup();
      stopClock();
      open({ search: '?open=web&route=/bogus', meta: false });
      await title(/no such page/);
      await user.click(screen.getByRole('link', { name: 'Editor' }));
      passHold();
      await user.click(screen.getByRole('link', { name: 'Editor' }));
      expect(followed).toStrictEqual([false, true]);
    } finally {
      document.removeEventListener('click', onClick);
    }
  });
  it('a declared route with another scheme: no navigation', async () => {
    const { goTo } = open({ first: web({ status: 'running', routes: [{ name: 'Main', path: '/', urls: ['javascript:alert(1)'] }] }) });
    await title('web is running');
    expect(goTo).not.toHaveBeenCalled();
    expect(screen.queryByRole('link')).toBeNull();
  });
});

describe('on a device that can\'t reach the app', () => {
  const S = 'https://s.example';
  const at = (over: Partial<AppT>, h: Partial<AppT['here']> = {}) => web({ here: far(h), ...over });
  const answered = { openVia: { mode: 'tunnel' as const } };
  const writes = (calls: ReturnType<typeof open>['calls']) => calls.filter((c) => c.method !== 'GET').map((c) => [c.url, c.body]);
  const never = () => new Promise<Response>(() => {});

  // Invariant: a trusted load with a remembered way starts and shares by itself, in one request, and goes on once to the link for the route.
  it('remembered way: starts, makes the link, goes on to it', async () => {
    const stub = open({
      search: '?open=web&route=%2Fedit%3Fx%3D1', first: at({}, answered),
      routes: { 'GET api/apps/web/settled': never, 'POST api/apps/web/reach': () => { stub.routes['GET api/apps'] = at({ status: 'starting' }, answered); return json({ id: 'web' }); } },
    });
    await title('Starting web');
    await listedStarting();
    await stub.relist(at({ status: 'running' }, { ...answered, link: 'wait' }));
    await title('Making the link for web');
    expect(stub.goTo).not.toHaveBeenCalled();
    const tunnel = { ...shared(S), links: [link(S), link(`${S}/edit?x=1`, { path: '/edit?x=1', openUrl: `${S}/edit?x=1&t=1` })] };
    await stub.relist(at({ status: 'running', tunnel }, { ...answered, link: 'yes' }));
    await waitFor(() => expect(stub.goTo.mock.calls).toStrictEqual([[`${S}/edit?x=1&t=1`]]));
    expect(writes(stub.calls)).toStrictEqual([['api/apps/web/reach', {}]]);
  });
  // Invariant: the same for an app that is already up.
  it('already up: shares it by itself, once', async () => {
    const { calls, relist } = open({ first: at({ status: 'running' }, answered), routes: { 'POST api/apps/web/reach': { id: 'web' } } });
    await waitFor(() => expect(writes(calls)).toStrictEqual([['api/apps/web/reach', {}]]));
    await relist(at({ status: 'running' }, answered));
    await title('web is running');
    expect(writes(calls)).toHaveLength(1);
  });
  // Invariant: with no way remembered a trusted load asks, once; Cancel starts nothing and shows the list.
  it.each(['stopped', 'running'] as const)('no answer yet, %s: asks once, and Cancel shows the list', async (status) => {
    const user = userEvent.setup();
    const { calls, relist } = open({ first: at({ status }) });
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('button', { name: 'Start without sharing' })).toBeNull();
    await relist(at({ status }));
    passHold();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('button', { name: says(/^web, /) })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(location.search).toBe('');
    expect(writes(calls)).toStrictEqual([]);
  });
  // Invariant: a load the server didn't vouch for neither shares nor asks before a tap.
  it.each([['stopped', 'Start'], ['running', /^Share /]] as const)('untrusted load, %s: waits for a tap', async (status, name) => {
    const user = userEvent.setup();
    const { calls, relist } = open({ meta: false, first: at({ status }, answered), routes: { 'POST api/apps/web/reach': { id: 'web' } } });
    await title(/^web is /);
    await relist(at({ status }, answered));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(writes(calls)).toStrictEqual([]);
    passHold();
    await user.click(screen.getByRole('button', { name }));
    await waitFor(() => expect(writes(calls)).toStrictEqual([['api/apps/web/reach', {}]]));
  });
  // Invariant: a link that wasn't seen to answer is offered with a note; the page neither follows it nor asks for another.
  it('link not seen to answer: Open and a note', async () => {
    const { calls, goTo } = open({ first: at({ status: 'running', tunnel: shared(S) }, { ...answered, link: 'yes', linkUnsure: true }) });
    await title('web is running');
    expect(screen.getByRole('link', { name: 'Open' }).getAttribute('href')).toBe(`${S}/?__hubauth=t`);
    expect(screen.getByText(/may not work yet.*try again/)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(goTo).not.toHaveBeenCalled();
    expect(writes(calls)).toStrictEqual([]);
  });
  // Invariant: a failed link says why, can be tried again as it was, or another way.
  it('no link: the reason, Try again and Share another way', async () => {
    const user = userEvent.setup();
    const failed = at({ status: 'running' }, { ...answered, linkError: 'cloudflared is gone.' });
    const { calls, goTo } = open({ first: failed, routes: { 'POST api/apps/web/reach': { id: 'web' } } });
    await title('web has no link yet');
    expect(screen.getByRole('alert').textContent).toContain('cloudflared is gone.');
    passHold();
    await user.click(screen.getByRole('button', { name: /^Try again/ }));
    await waitFor(() => expect(writes(calls)).toStrictEqual([['api/apps/web/reach', {}]]));
    await title('web has no link yet');
    await user.click(button('Share another way'));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(writes(calls)).toHaveLength(1);
    expect(goTo).not.toHaveBeenCalled();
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
    expect(await screen.findByRole('button', { name: says(/^web, /) })).toBeTruthy();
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
    expect(await screen.findByRole('button', { name: says(/^api, /) })).toBeTruthy();
    expect(calls.filter((c) => c.method !== 'GET')).toStrictEqual([]);
  });
  // Invariant: what happened under one link says nothing about the next, not even one to the same app.
  it('a new link starts with a clean slate', async () => {
    const { relist } = open({ first: web({ status: 'starting' }) });
    await title('Starting web');
    await relist(web({ status: 'crashed', error: 'exited' }));
    await title('web did not start');
    history.replaceState(null, '', '/?open=web&route=%2Fedit%3Fx%3D1');
    await act(async () => { window.dispatchEvent(new PopStateEvent('popstate')); });
    await title('web is not running');
    expect(screen.queryByRole('alert')).toBeNull();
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
