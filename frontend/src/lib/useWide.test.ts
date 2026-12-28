import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { setWidth } from '@/test/fixtures';
import { useWide } from './useWide';

afterEach(() => { vi.restoreAllMocks(); });

const width = (px: number) => act(() => { setWidth(px); });

// Invariant: 900 px is wide, and 899 px is not, from the start and after a change.
it('the threshold', () => {
  for (const [px, wide] of [[899, false], [900, true]] as const) {
    setWidth(px);
    expect(renderHook(() => useWide(() => {})).result.current).toBe(wide);
  }
  const { result } = renderHook(() => useWide(() => {}));
  width(899);
  expect(result.current).toBe(false);
  width(900);
  expect(result.current).toBe(true);
});

// Invariant: a hidden frame, which has no width, changes nothing, and one that comes back narrower is narrow.
it('a hidden frame', () => {
  setWidth(1280);
  const leaving = vi.fn();
  const { result } = renderHook(() => useWide(leaving));
  width(0);
  expect(window.innerWidth).toBe(0);
  expect(result.current).toBe(true);
  expect(leaving).not.toHaveBeenCalled();
  width(400);
  expect(result.current).toBe(false);
});

// Invariant: whoever has to read the old layout is called while it is still there.
it('leaving comes first', () => {
  setWidth(1280);
  const seen: boolean[] = [];
  const hook = renderHook(() => useWide(() => { seen.push(hook.result.current); }));
  width(400);
  expect(seen[0]).toBe(true);
  expect(hook.result.current).toBe(false);
});
