import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usePlace } from './usePlace';

afterEach(() => { vi.restoreAllMocks(); });

const mount = () => renderHook(() => usePlace());
const settled = (kind: string, hook: ReturnType<typeof mount>) => waitFor(() => expect(hook.result.current.place.kind).toBe(kind));

describe('in a tab of its own', () => {
  // Invariant: a page is one entry over the list's, and Back to list and the browser's Back both return to it.
  it.each([
    ['Back to list', (h: ReturnType<typeof mount>) => h.result.current.toList()],
    ['the browser\'s Back', () => history.back()],
  ])('one entry, and %s returns', async (_, back) => {
    const hook = mount();
    const before = history.length;
    act(() => hook.result.current.openApp('web:k'));
    expect(hook.result.current.place).toStrictEqual({ kind: 'app', id: 'web:k' });
    expect(new URLSearchParams(location.search).get('app')).toBe('web:k');
    expect(history.length).toBe(before + 1);
    act(() => back(hook));
    await settled('list', hook);
    expect(location.search).toBe('');
  });

  // Invariant: going from page to page adds no entry, so one step back is still the list.
  it('page to page adds none', async () => {
    const hook = mount();
    act(() => hook.result.current.openApp('web'));
    const before = history.length;
    act(() => hook.result.current.openApp('web:k'));
    expect(history.length).toBe(before);
    expect(hook.result.current.place).toStrictEqual({ kind: 'app', id: 'web:k' });
    act(() => history.back());
    await settled('list', hook);
  });

  // Invariant: a second Back to list, before the first has arrived, does not go back past the list.
  it('Back to list twice leaves once', async () => {
    const hook = mount();
    act(() => hook.result.current.openApp('web'));
    // A browser goes back some time after the call; happy-dom does it at once.
    const real = history.back.bind(history);
    const back = vi.spyOn(history, 'back').mockImplementation(() => { setTimeout(() => act(real)); });
    act(() => { hook.result.current.toList(); hook.result.current.toList(); hook.result.current.openApp('api'); });
    await settled('list', hook);
    expect(back).toHaveBeenCalledTimes(1);
    act(() => hook.result.current.openApp('api'));
    expect(hook.result.current.place).toStrictEqual({ kind: 'app', id: 'api' });
  });

  // Invariant: a page that was loaded by its address has no list under it: Back to list shows it in the page's place.
  it('from a page loaded by its address', () => {
    history.replaceState(null, '', '/?app=web');
    const hook = mount();
    const back = vi.spyOn(history, 'back');
    act(() => hook.result.current.toList());
    expect(hook.result.current.place.kind).toBe('list');
    expect(location.search).toBe('');
    expect(back).not.toHaveBeenCalled();
  });

  // Invariant: Reorder is an entry over the list too, with nothing in the address.
  it('Reorder, and back', async () => {
    const hook = mount();
    act(() => hook.result.current.openReorder());
    expect(hook.result.current.place.kind).toBe('reorder');
    expect(location.search).toBe('');
    act(() => hook.result.current.toList());
    await settled('list', hook);
  });
});

// Invariant: in a frame every move takes the place of the one entry, and nothing goes back in history, which would leave
// code-hub.
it('in a frame: never a push, never a back', () => {
  vi.spyOn(window, 'top', 'get').mockReturnValue({} as Window & typeof globalThis);
  const back = vi.spyOn(history, 'back');
  const push = vi.spyOn(history, 'pushState');
  const hook = mount();
  const kinds: string[] = [];
  const step = (go: () => void) => { act(go); kinds.push(hook.result.current.place.kind); };
  step(() => hook.result.current.openApp('web'));
  step(() => hook.result.current.toList());
  step(() => hook.result.current.openReorder());
  step(() => hook.result.current.toList());
  expect(kinds).toStrictEqual(['app', 'list', 'reorder', 'list']);
  expect(back).not.toHaveBeenCalled();
  expect(push).not.toHaveBeenCalled();
});
