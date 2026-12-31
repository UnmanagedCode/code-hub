import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RELAY_POLL_MS, useRelayStatus } from './useRelayStatus';
import { json, stubFetch } from '@/test/fixtures';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); Reflect.deleteProperty(document, 'visibilityState'); });
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const setVisibility = async (state: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
};
const answer = { state: 'absent', error: null, addresses: [], setup: { python: '3.9', commands: [] } };

// Invariant: the next request is sent RELAY_POLL_MS after the last one was answered, never while one is out.
it('asks again after each answer, never twice at once', async () => {
  let release!: () => void;
  const { calls } = stubFetch({ 'GET api/relay': () => new Promise<Response>((r) => { release = () => r(json(answer)); }) });
  renderHook(() => useRelayStatus());
  await pass(0);
  expect(calls).toHaveLength(1);
  await pass(5 * RELAY_POLL_MS);
  await setVisibility('visible');
  expect(calls).toHaveLength(1);
  await act(async () => release());
  await pass(RELAY_POLL_MS - 1);
  expect(calls).toHaveLength(1);
  await pass(1);
  expect(calls).toHaveLength(2);
});

// Invariant: a hidden tab sends nothing; a return asks at once.
it('nothing while hidden, at once on return', async () => {
  const { calls } = stubFetch({ 'GET api/relay': answer });
  renderHook(() => useRelayStatus());
  await pass(0);
  await setVisibility('hidden');
  await pass(5 * RELAY_POLL_MS);
  expect(calls).toHaveLength(1);
  await setVisibility('visible');
  await pass(0);
  expect(calls).toHaveLength(2);
});

// Invariant: nothing is sent after unmount.
it('nothing after unmount', async () => {
  const { calls } = stubFetch({ 'GET api/relay': answer });
  const { unmount } = renderHook(() => useRelayStatus());
  await pass(0);
  unmount();
  await pass(5 * RELAY_POLL_MS);
  await setVisibility('visible');
  expect(calls).toHaveLength(1);
});

// Invariant: a failed request keeps the last answer and names the failure, which the next answer clears.
it('a failure keeps the last answer', async () => {
  const { routes } = stubFetch({ 'GET api/relay': answer });
  const { result } = renderHook(() => useRelayStatus());
  await pass(0);
  expect(result.current.status).toStrictEqual(answer);
  routes['GET api/relay'] = () => json({ error: 'gone' }, 502);
  await pass(RELAY_POLL_MS);
  expect(result.current.status).toStrictEqual(answer);
  expect(result.current.failure).toBe('gone');
  routes['GET api/relay'] = answer;
  await pass(RELAY_POLL_MS);
  expect(result.current.failure).toBeNull();
});

// Invariant: an answer that arrives while a finger is down shows only once it is lifted.
it('an answer waits for the finger', async () => {
  stubFetch({ 'GET api/relay': answer });
  window.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, buttons: 1 }));
  const { result } = renderHook(() => useRelayStatus());
  await pass(100);
  expect(result.current.status).toBeNull();
  window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 }));
  await pass(0);
  expect(result.current.status).toStrictEqual(answer);
});
