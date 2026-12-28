import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useApps } from './useApps';
import { app, json, listing, stubFetch, type Call } from '@/test/fixtures';

// Every timer is faked, so any periodic load would fire when time advances; flush() lets pending responses land.
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const lists = (calls: Call[]) => calls.filter((c) => c.url === 'api/apps').length;
const waits = (calls: Call[], id: string) => calls.filter((c) => c.url.startsWith(`api/apps/${encodeURIComponent(id)}/settled`)).map((c) => c.url.split('/').at(-1));
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
}
afterEach(() => { Reflect.deleteProperty(document, 'visibilityState'); });

// Replies in order; the first reply is held until released.
function firstHeld() {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let n = 0;
  const reply = async () => {
    n += 1;
    if (n === 1) { await gate; return json(listing([app({ id: 'first' })])); }
    return json(listing([app({ id: `later-${n}` })]));
  };
  return { release, reply };
}

// Invariant: the listing loads once on mount and never on a timer.
it('loads once on mount; ten minutes later it has sent no further request', async () => {
  const { calls } = stubFetch({ 'GET api/apps': listing([app({ id: 'web', status: 'running' })]) });
  const { result } = renderHook(() => useApps());
  await flush();
  expect(result.current.data?.apps[0].id).toBe('web');
  await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000); });
  expect(calls).toHaveLength(1);
});

// Invariant: an answer or a failure that arrives while a finger is down shows only once it is lifted, dated as it arrived.
it.each([
  ['an answer', () => json(listing([app({ id: 'api' })])), (r: ReturnType<typeof useApps>) => r.data?.apps[0].id === 'api'],
  ['a failure', () => json({ error: 'down' }, 502), (r: ReturnType<typeof useApps>) => r.error !== null],
] as const)('%s waits for the finger', async (_, reply, shown) => {
  const { routes } = stubFetch({ 'GET api/apps': listing([app({ id: 'web' })]) });
  const { result } = renderHook(() => useApps());
  await flush();
  const first = result.current.updatedAt!.getTime();
  routes['GET api/apps'] = reply;
  window.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, buttons: 1 }));
  setVisibility('visible');
  await pass(5000);
  expect(shown(result.current)).toBe(false);
  window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 }));
  await flush();
  expect(shown(result.current)).toBe(true);
  expect(result.current.updatedAt!.getTime() - first).toBeLessThan(5000);
});

// Invariant: returning to the tab reloads the listing; hiding it does not.
it('visibilitychange to visible loads once; to hidden, not at all', async () => {
  const { calls } = stubFetch({ 'GET api/apps': listing([]) });
  renderHook(() => useApps());
  await flush();
  setVisibility('hidden');
  await flush();
  expect(lists(calls)).toBe(1);
  setVisibility('visible');
  await flush();
  expect(lists(calls)).toBe(2);
});

function gated(reply: () => Response = () => json({ settled: true })) {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  return { release, reply: async () => { await gate; return reply(); } };
}

// Invariant: a starting app opens one wait, on the end of its start; other listings meanwhile open no second one, and
// once the wait answers and the app is up there are no more requests.
it('a starting app: one wait on its start, one reload, then nothing', async () => {
  const wait = gated();
  const { routes, calls } = stubFetch({
    'GET api/apps': listing([app({ id: 'x:k', status: 'starting' })]),
    'GET api/apps/x%3Ak/settled?until=started': wait.reply,
  });
  const { result } = renderHook(() => useApps());
  await flush();
  await act(async () => { await result.current.refresh(); }); // another listing of the same start
  expect(waits(calls, 'x:k')).toStrictEqual(['settled?until=started']);
  expect(lists(calls)).toBe(2);
  routes['GET api/apps'] = listing([app({ id: 'x:k', status: 'running' })]);
  wait.release();
  await flush();
  expect(result.current.data?.apps[0].status).toBe('running');
  expect(lists(calls)).toBe(3);
  await pass(10 * 60_000);
  expect(calls).toHaveLength(4);
});

// Invariant: every start is waited for, a later one of the same app like the first.
it('a second start of an app is waited for again', async () => {
  let release = () => {};
  const { routes, calls } = stubFetch({
    'GET api/apps/web/settled?until=started': () => new Promise<Response>((r) => { release = () => r(json({ settled: true })); }),
  });
  const list = (status: 'starting' | 'running') => { routes['GET api/apps'] = listing([app({ id: 'web', status })]); };
  list('starting');
  const { result } = renderHook(() => useApps());
  await flush();
  list('running');
  release();
  await flush();
  expect(result.current.data?.apps[0].status).toBe('running');
  expect(waits(calls, 'web')).toHaveLength(1);
  list('starting');
  await act(async () => { await result.current.refresh(); });
  expect(waits(calls, 'web')).toHaveLength(2);
  list('running');
  release();
  await flush();
  expect(result.current.data?.apps[0].status).toBe('running');
});

// Invariant: once the start is over the app is listed as up at once, and its auto-share is waited for separately.
it('a start with an auto-share: up on readiness, then a wait on the whole transition', async () => {
  const [start, share] = [gated(), gated()];
  const { routes, calls } = stubFetch({
    'GET api/apps': listing([app({ id: 'web', status: 'starting', autoShareStatus: 'pending' })]),
    'GET api/apps/web/settled?until=started': start.reply,
    'GET api/apps/web/settled': share.reply,
  });
  const { result } = renderHook(() => useApps());
  await flush();
  routes['GET api/apps'] = listing([app({ id: 'web', status: 'ready', autoShareStatus: 'pending' })]);
  start.release();
  await flush();
  expect(result.current.data?.apps[0].status).toBe('ready');
  expect(waits(calls, 'web')).toStrictEqual(['settled?until=started', 'settled']);
  routes['GET api/apps'] = listing([app({ id: 'web', status: 'ready' })]);
  share.release();
  await flush();
  expect(result.current.data?.apps[0].autoShareStatus).toBeNull();
  await pass(60_000);
  expect(calls).toHaveLength(5);
});

// Invariant: a wait that fails, is cut or hits the server's cap is opened again after a pause that grows to a bound,
// until the app settles; then the requests stop.
it.each([
  ['fails', () => json({ error: 'bad gateway' }, 502)],
  ['is cut', () => { throw new TypeError('network'); }],
  ['hits the cap', () => json({ id: 'web', settled: false })],
])('a wait that %s is retried, slower each time, until the app settles', async (_how, answer) => {
  const { routes, calls } = stubFetch({
    'GET api/apps': listing([app({ id: 'web', status: 'starting' })]),
    'GET api/apps/web/settled?until=started': answer,
  });
  const { result } = renderHook(() => useApps());
  await flush();
  const at: number[] = [];
  for (let s = 1, seen = 1; s <= 45; s++) {
    await pass(1000);
    if (waits(calls, 'web').length > seen) at.push(s);
    seen = waits(calls, 'web').length;
  }
  expect(at).toStrictEqual([1, 3, 7, 15, 25, 35, 45]);
  routes['GET api/apps'] = listing([app({ id: 'web', status: 'running' })]);
  await pass(10_000);
  expect(result.current.data?.apps[0].status).toBe('running');
  const before = calls.length;
  await pass(10 * 60_000);
  expect(calls).toHaveLength(before);
});

// Invariant: an unreachable hub is retried through failed listings too, and the last listing stays.
it('a starting app is followed through an outage', async () => {
  const down = () => json({ error: 'down' }, 502);
  const { routes } = stubFetch({ 'GET api/apps': listing([app({ id: 'web', status: 'starting' })]), 'GET api/apps/web/settled?until=started': down });
  const { result } = renderHook(() => useApps());
  routes['GET api/apps'] = down;
  await flush();
  await pass(5000);
  expect(result.current.error).toBe('down');
  expect(result.current.data?.apps[0].status).toBe('starting');
  routes['GET api/apps'] = listing([app({ id: 'web', status: 'ready' })]);
  await pass(10_000);
  expect(result.current.error).toBeNull();
  expect(result.current.data?.apps[0].status).toBe('ready');
});

// Invariant: nothing is asked for after the page is gone, whether a wait or a pause was open.
it('unmounting ends the following', async () => {
  const wait = gated();
  const { calls } = stubFetch({
    'GET api/apps': listing([app({ id: 'a', status: 'starting' }), app({ id: 'b', status: 'starting' })]),
    'GET api/apps/a/settled?until=started': wait.reply,
    'GET api/apps/b/settled?until=started': () => json({}, 502),
  });
  const { unmount } = renderHook(() => useApps());
  await flush();
  const before = calls.length;
  unmount();
  wait.release();
  await pass(60_000);
  expect(calls).toHaveLength(before);
});

describe('the watched app', () => {
  // Invariant: a page about one app keeps reloading while that app is unconfirmed, so it sees it turn ready; the list
  // does not.
  it('unconfirmed: reloaded with growing pauses until ready; unwatched: not at all', async () => {
    const { routes, calls } = stubFetch({ 'GET api/apps': listing([app({ id: 'web', status: 'unconfirmed' })]) });
    const other = renderHook(() => useApps());
    await flush();
    await pass(60_000);
    expect(lists(calls)).toBe(1);
    other.unmount();
    const { result } = renderHook(() => useApps('web'));
    await flush();
    await pass(3000);
    expect(lists(calls)).toBe(4);
    routes['GET api/apps'] = listing([app({ id: 'web', status: 'ready' })]);
    await pass(4000);
    expect(result.current.data?.apps[0].status).toBe('ready');
    const before = calls.length;
    await pass(60_000);
    expect(calls).toHaveLength(before);
  });

  // Invariant: started again while the page paused, the app is waited on at once, not after the pause.
  it('a restart during a pause is taken up at once', async () => {
    const { routes, calls } = stubFetch({ 'GET api/apps': listing([app({ id: 'web', status: 'unconfirmed' })]) });
    const { result } = renderHook(() => useApps('web'));
    await flush();
    await pass(20_000); // deep in a long pause
    routes['GET api/apps'] = listing([app({ id: 'web', status: 'starting' })]);
    routes['GET api/apps/web/settled?until=started'] = gated().reply;
    await act(async () => { await result.current.refresh(); });
    await flush();
    expect(waits(calls, 'web')).toHaveLength(1);
  });

  // Invariant: a page about one app keeps trying to reach the hub, from the first load on.
  it('a hub that is down is tried again until it answers', async () => {
    const { routes, calls } = stubFetch({ 'GET api/apps': () => json({ error: 'down' }, 502) });
    const { result } = renderHook(() => useApps('web'));
    await flush();
    await pass(3000);
    expect(lists(calls)).toBe(3);
    routes['GET api/apps'] = listing([app({ id: 'web' })]);
    await pass(4000);
    expect(result.current.data?.apps[0].id).toBe('web');
    const before = calls.length;
    await pass(60_000);
    expect(calls).toHaveLength(before);
  });
});

// Invariant: refresh() waits out the load in flight and then loads afresh, resolving only once that newer
// listing is in — so a caller's refresh never resolves on a listing requested before it.
it('refresh waits out the load in flight, then loads afresh', async () => {
  const held = firstHeld();
  const { fn } = stubFetch({ 'GET api/apps': held.reply });
  const { result } = renderHook(() => useApps());
  let done = false;
  let p!: Promise<void>;
  act(() => { p = result.current.refresh().then(() => { done = true; }); });
  await flush();
  expect(fn).toHaveBeenCalledTimes(1);
  expect(done).toBe(false);
  held.release();
  await act(async () => { await p; });
  expect(fn).toHaveBeenCalledTimes(2);
  expect(result.current.data?.apps[0].id).toBe('later-2');
});
