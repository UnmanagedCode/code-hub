import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { fakeCc } from '@/test/fixtures';
import { useSessionWorktree, type CcSession } from './useSession';

const task = () => act(async () => { await new Promise((r) => setTimeout(r)); });
const point = (type: string) => window.dispatchEvent(new PointerEvent(type, { pointerId: 1, buttons: type === 'pointerdown' ? 1 : 0 }));
const mount = async () => {
  const hook = renderHook(() => useSessionWorktree());
  await task();
  return hook;
};

// Invariant: only a session in a worktree has an app here: not a page without cc's bridge or with one that knows no sessions, not before cc has
// told, and not with no session or one in a main checkout.
it.each<[string, () => void]>([
  ['no bridge', () => {}],
  ['a bridge without sessions', () => { window.ccBridge = {}; }],
  ['not told yet', () => { fakeCc(); }],
  ['no session', () => { fakeCc().tell(null); }],
  ['a main checkout', () => { fakeCc().tell({ project: 'web', worktree: null }); }],
])('%s: null', async (_, arrange) => {
  arrange();
  expect((await mount()).result.current).toBeNull();
});

// Invariant: it is the open session's worktree, whether cc told before the page listened or after, until no such session is open.
it('follows the session', async () => {
  const cc = fakeCc();
  cc.tell({ project: 'web', worktree: 'k' });
  const { result } = await mount();
  expect(result.current).toBe('web:k');
  for (const [session, id] of [[{ project: 'api', worktree: 'x' }, 'api:x'], [null, null]] as [CcSession | null, string | null][]) {
    cc.tell(session);
    await task();
    expect(result.current).toBe(id);
  }
});

// Invariant: a change while a pointer is down counts once it is lifted, and of several the last one does.
it('waits for the release', async () => {
  const cc = fakeCc();
  cc.tell({ project: 'web', worktree: 'a' });
  const { result } = await mount();
  point('pointerdown');
  cc.tell({ project: 'web', worktree: 'b' });
  await task();
  cc.tell({ project: 'web', worktree: 'c' });
  await task();
  expect(result.current).toBe('web:a');
  point('pointerup');
  await task();
  expect(result.current).toBe('web:c');
});

// Invariant: nothing listens any more once the page has gone.
it('unsubscribes', async () => {
  const cc = fakeCc();
  const { unmount } = await mount();
  expect(cc.listeners()).toBe(1);
  unmount();
  expect(cc.listeners()).toBe(0);
});
