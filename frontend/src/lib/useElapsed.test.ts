import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useElapsed } from './useElapsed';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

// Invariant: the count goes on from the listing's age, on the second, and a newer listing corrects it.
it('counts on from the listed age', async () => {
  const at = new Date();
  const { result, rerender } = renderHook(({ ms, when }) => useElapsed(ms, when), { initialProps: { ms: 3400, when: at } });
  expect(result.current).toBe(3);
  await pass(599);
  expect(result.current).toBe(3);
  await pass(1);
  expect(result.current).toBe(4);
  await pass(1000);
  await pass(1000);
  expect(result.current).toBe(6);
  rerender({ ms: 9000, when: new Date() });
  expect(result.current).toBe(9);
});
// Invariant: a control drawn later from the same listing shows the age now, not the age then.
it('counts the time since the listing', async () => {
  const at = new Date();
  await pass(5000);
  expect(renderHook(() => useElapsed(1000, at)).result.current).toBe(6);
});
// Invariant: nothing ticks unless something is starting.
it('has no timer while nothing starts', () => {
  expect(renderHook(() => useElapsed(null, new Date())).result.current).toBe(null);
  expect(vi.getTimerCount()).toBe(0);
});
