import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { app, json, listing, passHold, says, setWidth, stubFetch, worktree } from '@/test/fixtures';
import { usePlace } from './usePlace';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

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

describe('a page beside the list', () => {
  const pane = (name: string) => document.querySelector<HTMLElement>(`[data-pane=${name}]`)!;
  const row = (id: string) => screen.getByRole('button', { name: says(new RegExp(`^${id}, `)) });
  const title = () => pane('page').querySelector('h1')!;
  async function mount(url = '/', width = 1280) {
    setWidth(width);
    history.replaceState(null, '', url);
    stubFetch({ 'GET api/apps': listing([app({ id: 'web' }), app({ id: 'api' }), app({ id: 'db' })], { pins: ['web', 'api'] }) });
    render(<App />);
    await screen.findByRole('button', { name: url === '/' ? /^Other apps/ : 'Edit settings' });
    passHold();
    return userEvent.setup();
  }

  // Invariant: a page opens at its start with the focus on its title. Whichever way it closes, and whichever app led to it, the
  // list keeps the scroll that it has by then and the focus goes to the row of the page that was open.
  it.each([
    ['Back to list', (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Back to list' }))],
    ['Escape', (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}')],
    ['the browser\'s Back', async () => { act(() => history.back()); }],
  ])('open, switch, and %s', async (_, close) => {
    const user = await mount();
    const entries = history.length;
    pane('list').scrollTop = 120;
    await user.click(row('web'));
    expect(document.activeElement).toBe(title());
    expect(title().textContent).toBe('web');
    pane('page').scrollTop = 90;
    await user.click(row('db'));
    expect(title().textContent).toBe('db');
    expect(document.activeElement).toBe(title());
    expect([pane('page').scrollTop, pane('list').scrollTop]).toStrictEqual([0, 120]);
    expect(history.length).toBe(entries + 1);
    pane('list').scrollTop = 200;
    await close(user);
    await waitFor(() => expect(pane('page')).toBeNull());
    expect(location.search).toBe('');
    expect(pane('list').scrollTop).toBe(200);
    expect(document.activeElement).toBe(row('db'));
  });

  // Invariant: in a frame too the page closes without going back in history, which would leave code-hub.
  it('in a frame', async () => {
    const user = await mount();
    vi.spyOn(window, 'top', 'get').mockReturnValue({} as Window & typeof globalThis);
    const back = vi.spyOn(history, 'back');
    await user.click(row('web'));
    await user.click(row('api'));
    await user.click(screen.getByRole('button', { name: 'Back to list' }));
    expect(pane('page')).toBeNull();
    expect(document.activeElement).toBe(row('api'));
    expect(back).not.toHaveBeenCalled();
  });

  // Invariant: Escape in the search beside a page is for the search.
  it('Escape in the search leaves the page open', async () => {
    const user = await mount('/?app=web');
    await user.type(screen.getByRole('searchbox'), 'a{Escape}');
    expect(title().textContent).toBe('web');
  });

  // Invariant: Reorder closes the page and takes its place in the history; Done leads to the list alone.
  it('Reorder closes the page', async () => {
    const user = await mount();
    await user.click(row('web'));
    const entries = history.length;
    await user.click(screen.getByRole('button', { name: 'Reorder pinned apps' }));
    expect(pane('page')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Move web' }));
    expect(history.length).toBe(entries);
    await user.click(screen.getByRole('button', { name: 'Done reordering' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Reorder pinned apps' })));
    expect(pane('page')).toBeNull();
  });

  // Invariant: the list keeps its scroll position while the window is too narrow to show it beside the page, and has it in one
  // column as well.
  it('narrow and wide again, then narrow and back', async () => {
    const user = await mount();
    await user.click(row('web'));
    pane('list').scrollTop = 150;
    act(() => { setWidth(412); });
    expect(pane('list')).toBeNull();
    act(() => { setWidth(1280); });
    expect(pane('list').scrollTop).toBe(150);
    act(() => { setWidth(412); });
    await user.click(screen.getByRole('button', { name: 'Back to list' }));
    await waitFor(() => expect(pane('list')).toBeTruthy());
    expect(document.documentElement.scrollTop).toBe(150);
    document.documentElement.scrollTop = 0;
  });
});

describe('from a worktree\'s menu in code-conductor', () => {
  // As cc takes an open frame to an address.
  const menu = (key: string) => act(async () => {
    history.replaceState(null, '', `/?ccProject=web&ccWorktree=${key}`);
    window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
  });
  const page = (id: string) => document.querySelector(`article[data-still="app:${id}"]`);

  // Invariant: the menu item shows the worktree's page, over the list and over another app's page, and Back to list leaves a bare address.
  it.each(['/', '/?app=web'])('from %s', async (url) => {
    vi.spyOn(window, 'top', 'get').mockReturnValue({} as Window & typeof globalThis);
    history.replaceState(null, '', url);
    const { calls } = stubFetch({ 'GET api/apps': listing([app({ id: 'web' }), worktree('web:k')]) });
    render(<App />);
    await screen.findByRole('button', { name: url === '/' ? /^Other apps/ : 'Edit settings' });
    await menu('k');
    expect(page('web:k')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Start' })).toBeTruthy();
    passHold();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Back to list' }));
    expect(page('web:k')).toBeNull();
    expect(location.search).toBe('');
    expect(calls.map((c) => `${c.method} ${c.url}`)).toStrictEqual(['GET api/apps']); // nothing was started
  });

  // Invariant: a worktree newer than the listing is looked for once, without saying that it is missing meanwhile; one that isn't
  // there then is said to be. Nothing but reads is sent.
  it.each([true, false])('an app that is not listed yet (there by then: %s)', async (comes) => {
    const { routes, calls } = stubFetch({ 'GET api/apps': listing([app({ id: 'web' })]) });
    render(<App />);
    await screen.findByRole('button', { name: /^Other apps/ });
    let answer = () => {};
    routes['GET api/apps'] = () => new Promise<Response>((r) => { answer = () => r(json(listing([app({ id: 'web' }), ...(comes ? [worktree('web:k')] : [])]))); });
    await menu('k');
    expect(page('web:k')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'No such app' })).toBeNull();
    await act(async () => answer());
    if (comes) expect(await screen.findByRole('button', { name: 'Start' })).toBeTruthy();
    else expect(await screen.findByRole('heading', { name: 'No such app' })).toBeTruthy();
    expect(calls.map((c) => `${c.method} ${c.url}`)).toStrictEqual(['GET api/apps', 'GET api/apps']);
  });
});
