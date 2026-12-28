import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { app, here, listing } from '@/test/fixtures';
import { reachesBridge, useBridgeChecked } from './bridgeCheck';

const URL_B = 'http://172.17.0.2:9/';
const stub = (reply: (init: RequestInit) => Promise<unknown>) => {
  const fn = vi.fn((_: string, init: RequestInit) => reply(init));
  vi.stubGlobal('fetch', fn);
  return fn;
};
const data = (direct: 'check' | 'yes') => listing([app({ here: here({ direct }) })], { bridgeCheckUrl: URL_B });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// Invariant: the request goes out once per page load, however many listings and callers need it.
it('asks once, and answers every listing', async () => {
  const fetch = stub(async () => new Response());
  const { result, rerender } = renderHook(({ d }) => useBridgeChecked(d), { initialProps: { d: data('check') } });
  expect(result.current!.apps[0].here.direct).toBe('check');
  await waitFor(() => expect(result.current!.apps[0].here.direct).toBe('yes'));
  rerender({ d: data('check') });
  expect(result.current!.apps[0].here.direct).toBe('yes');
  expect(await reachesBridge(URL_B)).toBe(true);
  expect(fetch.mock.calls.map(([url]) => url)).toStrictEqual([URL_B]);
});

// Invariant: the request may go to another origin without that one's consent, and no cached answer stands in for it.
it('asks across origins, and past the cache', async () => {
  const fetch = stub(async () => new Response());
  await reachesBridge(URL_B);
  expect(fetch.mock.calls[0][1]).toMatchObject({ mode: 'no-cors', cache: 'no-store' });
});

// Invariant: a refused request means that this browser doesn't reach the app.
it('refused: no', async () => {
  stub(async () => { throw new TypeError('blocked'); });
  const { result } = renderHook(() => useBridgeChecked(data('check')));
  await waitFor(() => expect(result.current!.apps[0].here.direct).toBe('no'));
});

// Invariant: an address that never answers is given up on, by the request's own time limit.
it('never answered: no, at the time limit', async () => {
  const limit = new AbortController();
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal);
  stub((init) => new Promise((_, reject) => { init.signal!.addEventListener('abort', () => reject(new Error('timeout'))); }));
  const asked = reachesBridge(URL_B);
  limit.abort();
  expect(await asked).toBe(false);
});

// Invariant: a page with no app that needs it sends no request, and gets its listing as it is.
it('not needed: sends nothing', () => {
  const fetch = stub(async () => new Response());
  const d = data('yes');
  expect(renderHook(() => useBridgeChecked(d)).result.current).toBe(d);
  expect(fetch).not.toHaveBeenCalled();
});
