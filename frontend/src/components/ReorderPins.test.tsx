import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { REORDER } from '@/lib/place';
import type { App as AppT } from '@/lib/types';
import { app, fakeCc, fakeRows, json, listing, passHold, rows, setWidth, stubFetch, worktree } from '@/test/fixtures';

afterEach(() => { vi.unstubAllGlobals(); Reflect.deleteProperty(document, 'visibilityState'); });

// A tab-return refresh, as the browser signals it.
const tabReturn = () => act(async () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  document.dispatchEvent(new Event('visibilitychange'));
});
const gets = (calls: { method: string; url: string }[]) => calls.filter((c) => c.method === 'GET' && c.url === 'api/apps').length;
const writes = (calls: { method: string; url: string; body: unknown }[]) => calls.filter((c) => c.method !== 'GET');
const running = (over: Partial<AppT> = {}) => app({ id: 'web', status: 'running', routes: [{ name: 'web', path: '/', urls: ['http://127.0.0.1:5000/'] }], ...over });
/** Taken to another address, as the browser's history or code-conductor does. */
const go = (url: string, state: unknown = null) => act(() => { history.replaceState(state, '', url); window.dispatchEvent(new PopStateEvent('popstate')); });
// A response held open until released, for observing the UI while a request is in flight.
function held<T>(reply: T) {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  return { release, reply: async () => { await gate; return json(reply); } };
}

describe('moving a row by its grip', () => {
  const apps = () => [app({ id: 'a' }), app({ id: 'b' }), app({ id: 'c' })];

  async function mount(routes: Parameters<typeof stubFetch>[0]) {
    history.replaceState(REORDER, '', '/');
    const user = userEvent.setup();
    const stub = stubFetch(routes);
    render(<App />);
    await screen.findByRole('button', { name: 'Done reordering' });
    return { user, ...stub };
  }

  // Pinned rows a, b and c, 100 px each, and d, unpinned.
  const moves = (...pins: string[]) => listing([...apps(), app({ id: 'd' })], { pins });
  const MOVE = (id: string) => `POST api/apps/${id}/pin/move`;
  const sent = (id: string, body: object) => ({ method: 'POST', url: `api/apps/${id}/pin/move`, body });

  const rowOf = (id: string) => document.querySelector<HTMLElement>(`[data-pin="${id}"]`)!;
  const grip = (id: string) => document.querySelector<HTMLButtonElement>(`[data-pin-grip="${id}"]`)!;
  const order = () => [...document.querySelectorAll<HTMLElement>('[data-pin-grip]')].map((g) => g.dataset.pinGrip);
  const shows = (...ids: string[]) => waitFor(() => expect(order()).toStrictEqual(ids));
  const status = () => screen.getAllByRole('status', { hidden: true }).map((el) => el.textContent).join('');
  const saved = () => waitFor(() => expect(status()).toBe(''));
  /** Lets the drag's frame loop run, for asserting that nothing changes. */
  const frames = (n = 4) => act(async () => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)); });
  /** Makes every frame a long one by its own clock, so that how far the page scrolls in a frame does not depend on the machine. */
  const steadyFrames = () => {
    const real = window.requestAnimationFrame.bind(window);
    let now = performance.now();
    vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => real(() => frame(now += 100)));
  };
  /** Frame by frame, each with its render. */
  const eachFrame = async (n: number, check = () => {}) => { for (let i = 0; i < n; i++) { await frames(1); check(); } };

  // One pointer, pressed in the middle of a grip; it then goes to a distance from there.
  let from = { x: 0, y: 0 };
  const at = (dx = 0, dy = 0) => ({ pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientX: from.x + dx, clientY: from.y + dy });
  const press = (id: string, over = {}) => {
    const box = grip(id).getBoundingClientRect();
    from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    fireEvent.pointerDown(grip(id), { ...at(), ...over });
  };
  const dragBy = (id: string, dx: number, dy: number, over = {}) => fireEvent.pointerMove(rowOf(id), { ...at(dx, dy), ...over });
  const release = (id: string, dx = 0, dy = 0) => fireEvent.pointerUp(rowOf(id), at(dx, dy));
  /** Where the row is on screen. */
  const spot = (id: string) => { const { x, y } = rowOf(id).getBoundingClientRect(); return { x, y }; };
  /** The values that animations hold on the row; glides are named and do not count. */
  const holds = (id: string) => rowOf(id).getAnimations().filter((a) => !a.id).length;
  const glides = () => {
    const spy = vi.spyOn(Element.prototype, 'animate');
    return () => spy.mock.calls.filter(([, options]) => typeof options === 'object' && options.id).length;
  };
  const reveals = () => {
    const seen: { target: Element; order: (string | undefined)[] }[] = [];
    vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function (this: HTMLElement) { seen.push({ target: this, order: order() }); });
    return seen;
  };
  afterEach(() => { vi.restoreAllMocks(); });

  // Invariant: the rows make room while the row is held, with nothing sent; the release sends one request, naming the
  // last row passed and not a pin that isn't listed.
  it('a drag past two rows reorders them at once and sends one move on release', async () => {
    fakeRows();
    const { routes, calls } = await mount({ 'GET api/apps': moves('a', 'gone', 'b', 'c'), [MOVE('a')]: { pins: [] } });
    press('a');
    dragBy('a', 0, 100);
    await shows('b', 'a', 'c');
    dragBy('a', 0, 230);
    await shows('b', 'c', 'a');
    expect(writes(calls)).toStrictEqual([]);
    routes['GET api/apps'] = moves('gone', 'b', 'c', 'a');
    release('a', 0, 230);
    await saved();
    expect(order()).toStrictEqual(['b', 'c', 'a']);
    expect(writes(calls)).toStrictEqual([sent('a', { after: 'c' })]);
  });

  // Invariant: the open session's worktree stays on top, out of reach, and the pins are those of the list.
  it('with a session open', async () => {
    fakeCc().tell({ project: 'a', worktree: 'k' });
    await mount({ 'GET api/apps': listing([...apps(), worktree('a:k')], { pins: ['c', 'a'] }) });
    await waitFor(() => expect(rows()).toStrictEqual(['a:k']));
    expect(document.querySelector('[data-row="a:k"]')!.closest('[inert]')).toBeTruthy();
    expect(document.querySelector('[data-pin]')!.closest('[inert]')).toBeNull();
    expect(order()).toStrictEqual(['c', 'a']);
  });

  // Invariant: the place changes halfway to the next one, up and down.
  it.each([
    ['a', 45, ['a', 'b', 'c']],
    ['a', 55, ['b', 'a', 'c']],
    ['a', 145, ['b', 'a', 'c']],
    ['a', 155, ['b', 'c', 'a']],
    ['c', -45, ['a', 'b', 'c']],
    ['c', -55, ['a', 'c', 'b']],
  ] as const)('%s dragged by %i px', async (id, dy, want) => {
    fakeRows();
    await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    press(id);
    dragBy(id, 0, dy);
    await frames();
    expect(order()).toStrictEqual(want);
  });

  // Invariant: the stale alert above the rows shifts neither the held row nor the place it takes.
  it('a drag with the stale alert showing', async () => {
    fakeRows();
    const { routes } = await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    routes['GET api/apps'] = () => json({ error: 'down' }, 502);
    await tabReturn();
    await screen.findByText(/^Not updated since/);
    const start = spot('a');
    press('a');
    dragBy('a', 0, 40);
    await frames();
    expect(order()).toStrictEqual(['a', 'b', 'c']);
    dragBy('a', 0, 100);
    await shows('b', 'a', 'c');
    await frames();
    expect(spot('a')).toStrictEqual({ x: start.x, y: start.y + 100 });
  });

  // Invariant: the held row goes with the pointer, but never out of the area of the pinned places; after the release or
  // Escape nothing holds it, or the height of their box, any more.
  it.each([
    ['a release', () => release('a', 300, 480)],
    ['Escape', () => { fireEvent.keyDown(window, { key: 'Escape' }); }],
  ])('the held row stays within the pinned places, and %s lets it go', async (_, end) => {
    fakeRows();
    await mount({ 'GET api/apps': moves('a', 'b', 'c'), [MOVE('a')]: { pins: [] } });
    const start = spot('a');
    press('a');
    dragBy('a', 0, 60);
    await frames();
    expect(spot('a')).toStrictEqual({ x: start.x, y: start.y + 60 });
    dragBy('a', 300, 480);
    await shows('b', 'c', 'a');
    await frames();
    expect(spot('a')).toStrictEqual({ x: start.x, y: start.y + 200 });
    expect(holds('a')).toBeGreaterThan(0);
    end();
    await saved();
    expect(holds('a')).toBe(0);
  });

  // Invariant: a press that does not really move, wherever the grip is on screen, scrolls nothing, reorders nothing and
  // sends nothing.
  it.each([
    ['bottom', 24, 0], ['bottom', 24, 5], ['bottom', 5, -5],
    ['top', 24, 0], ['top', 24, -5], ['top', 5, 5],
  ] as const)('a press near the %s edge, %i px from it, that wanders %i px does nothing', async (edge, off, wander) => {
    const page = fakeRows({ viewport: 200 });
    const { calls } = await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    const { y } = grip('b').getBoundingClientRect();
    page.scrollTo(edge === 'bottom' ? y + 12 - 200 + off : y + 12 - off);
    const before = page.scrolled();
    expect(before).toBeGreaterThan(0);
    press('b');
    await frames();
    dragBy('b', 0, wander);
    await frames(8);
    release('b', 0, wander);
    await frames();
    expect(page.scrolled()).toBe(before);
    expect(order()).toStrictEqual(['a', 'b', 'c']);
    expect(grip('b').getAttribute('aria-pressed')).toBe('false');
    expect(writes(calls)).toStrictEqual([]);
  });

  // Invariant: from a press inside an edge zone, only a move toward that edge scrolls, and that way: away from it or
  // sideways does not. Once the pointer has left the zone, coming back to the edge scrolls too.
  it.each([
    ['bottom', '20 px away from it', [-20], 0],
    ['bottom', '20 px away and most of the way back', [-20, -4], 0],
    ['bottom', 'toward it', [14], 1],
    ['bottom', 'out of the zone and back', [-60, 0], 1],
    ['top', '20 px away from it', [20], 0],
    ['top', '20 px away and most of the way back', [20, 4], 0],
    ['top', 'toward it', [-14], -1],
    ['top', 'out of the zone and back', [60, 0], -1],
  ] as const)('a press near the %s edge that moves %s', async (edge, _, path, way) => {
    steadyFrames();
    // The grip of c is 22 px from the bottom, or from the top once the page is scrolled.
    const page = fakeRows({ viewport: 360 });
    await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    if (edge === 'top') page.scrollTo(316);
    const before = page.scrolled();
    press('c');
    expect(from.y).toBe(edge === 'top' ? 22 : 338);
    for (const dy of path) {
      dragBy('c', 30, dy);
      await frames();
    }
    expect(Math.sign(page.scrolled() - before)).toBe(way);
  });

  // Invariant: held at an edge, the page scrolls until the row shows whole at its last or first place, and rests there.
  it('edge scrolling ends with the whole row in view at both ends', async () => {
    steadyFrames();
    const page = fakeRows({ viewport: 260 });
    await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    press('a');
    for (const [y, last] of [[258, ['b', 'c', 'a']], [2, ['a', 'b', 'c']]] as const) {
      const before = page.scrolled();
      dragBy('a', 0, y - from.y);
      await eachFrame(20);
      const rest = page.scrolled();
      expect(rest).not.toBe(before);
      await eachFrame(3, () => {
        expect(page.scrolled()).toBe(rest);
        expect(order()).toStrictEqual(last);
        const { top, bottom } = rowOf('a').getBoundingClientRect();
        expect(top).toBeGreaterThanOrEqual(0);
        expect(bottom).toBeLessThanOrEqual(260);
      });
    }
  });

  // Invariant: from the release until the save's own listing is in, the dropped order shows, also when a listing with
  // the old order arrives in between.
  it('a refresh during the save does not bring the old order back', async () => {
    fakeRows();
    const post = held({ pins: [] });
    const { routes, calls } = await mount({ 'GET api/apps': moves('a', 'b', 'c'), [MOVE('a')]: post.reply });
    const seen = new Set<string>();
    press('a');
    release('a', 0, 240);
    await shows('b', 'c', 'a');
    const watch = new MutationObserver(() => seen.add(order().join()));
    watch.observe(document.body, { childList: true, subtree: true, attributes: true });
    const before = gets(calls);
    await tabReturn();
    await waitFor(() => expect(gets(calls)).toBe(before + 1));
    await frames();
    expect(order()).toStrictEqual(['b', 'c', 'a']);
    routes['GET api/apps'] = moves('b', 'c', 'a');
    post.release();
    await saved();
    watch.disconnect();
    expect([...seen]).toStrictEqual(['b,c,a']);
  });

  // Invariant: a refused move brings the stored order back, says why, and scrolls to that app's row.
  it('a 409 move restores the order, says why and reveals the row', async () => {
    fakeRows();
    const seen = reveals();
    await mount({ 'GET api/apps': moves('a', 'b', 'c'), [MOVE('a')]: () => json({ error: "'c' is not pinned" }, 409) });
    press('a');
    release('a', 0, 240);
    expect((await screen.findByRole('alert')).textContent).toContain("'c' is not pinned");
    await shows('a', 'b', 'c');
    await waitFor(() => expect(seen.map((r) => r.target)).toContain(rowOf('a')));
    expect(seen[0].order).toStrictEqual(['a', 'b', 'c']);
  });

  // Invariant: the message about a refused move, at the foot of the screen, does not cover the row that was moved, and goes
  // when it is dismissed or the next drop is sent.
  it.each(['dismissed', 'the next drop'])('a refusal leaves its row in sight, until it is %s', async (how) => {
    fakeRows({ viewport: 200, foot: 80 });
    const { user, routes } = await mount({ 'GET api/apps': moves('a', 'b', 'c'), [MOVE('a')]: () => json({ error: 'nope' }, 409), [MOVE('b')]: { pins: [] } });
    press('a');
    release('a', 0, 100);
    expect((await screen.findByRole('alert')).textContent).toContain('a was not moved: nope');
    await shows('a', 'b', 'c');
    await waitFor(() => expect(rowOf('a').getBoundingClientRect().bottom).toBeLessThanOrEqual(120));
    expect(rowOf('a').getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
    if (how === 'dismissed') await user.click(screen.getByRole('button', { name: 'Dismiss error' }));
    else {
      routes['GET api/apps'] = moves('a', 'c', 'b');
      grip('b').focus();
      await user.keyboard(' {ArrowDown} ');
      await saved();
    }
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // Invariant: one notice at a time, a refused move before the stale one, which is there once the refusal is dismissed.
  it('a refused move while the hub cannot be reached', async () => {
    fakeRows();
    const { user, routes } = await mount({ 'GET api/apps': moves('a', 'b', 'c'), [MOVE('a')]: () => json({ error: 'nope' }, 409) });
    routes['GET api/apps'] = () => json({ error: 'down' }, 502);
    await tabReturn();
    await screen.findByText(/^Not updated since/);
    press('a');
    release('a', 0, 240);
    await screen.findByText(/a was not moved: nope/);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    passHold();
    await user.click(screen.getByRole('button', { name: 'Dismiss error' }));
    expect(screen.getAllByRole('alert').map((el) => el.textContent)).toStrictEqual([expect.stringMatching(/^Not updated since/)]);
  });

  // Invariant: a grip that a keyboard has focused is scrolled clear of notices that come over it; one that a pointer has
  // focused stays where it is. Once they are gone the page has no more room kept for them.
  it.each([true, false])('the notices come over the focused grip: by keyboard %s', async (keyboard) => {
    const resized: (() => void)[] = [];
    vi.stubGlobal('ResizeObserver', class { constructor(done: () => void) { resized.push(done); } observe() {} unobserve() {} disconnect() {} });
    fakeRows({ viewport: 200, foot: 80 });
    const { routes } = await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    grip('a').focus();
    const matches = Element.prototype.matches;
    vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, s: string) { return s === ':focus-visible' ? keyboard : matches.call(this, s); });
    routes['GET api/apps'] = () => json({ error: 'down' }, 502);
    await tabReturn();
    await screen.findByText(/^Not updated since/);
    act(() => { for (const done of resized) done(); });
    expect(grip('a').getBoundingClientRect().bottom <= 120).toBe(keyboard);
    const kept = () => document.documentElement.getAnimations().length;
    expect(kept()).toBe(1);
    routes['GET api/apps'] = moves('a', 'b', 'c');
    await tabReturn();
    await waitFor(() => expect(screen.queryByText(/^Not updated since/)).toBeNull());
    expect(kept()).toBe(0);
  });

  // Invariant: a step by keyboard that scrolls to the row stays scrolled: what keeps rows in place on the list is off here.
  it('keyboard: the page stays with the row', async () => {
    const page = fakeRows({ viewport: 200 });
    const { user } = await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    grip('a').focus();
    await user.keyboard(' {ArrowDown}{ArrowDown}');
    expect(order()).toStrictEqual(['b', 'c', 'a']);
    expect(page.scrolled()).toBeGreaterThan(0);
    expect(rowOf('a').getBoundingClientRect().bottom).toBe(200);
  });

  // Invariant: on a wide screen it is the list's pane that scrolls, at the edge during a drag and with the row by keyboard, and
  // that keeps clear of a notice; the window has nothing to scroll.
  it('in a pane of its own', async () => {
    setWidth(1280);
    const page = fakeRows({ viewport: 200, foot: 40 });
    const { user, routes } = await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    const pane = document.querySelector('[data-pane=list]')!;
    routes['GET api/apps'] = () => json({ error: 'down' }, 502);
    await tabReturn();
    await screen.findByText(/^Not updated since/);
    expect([pane.getAnimations().length, document.documentElement.getAnimations().length]).toStrictEqual([1, 0]);
    grip('a').focus();
    await user.keyboard(' {ArrowDown}{ArrowDown}');
    expect(pane.scrollTop).toBeGreaterThan(0);
    expect(rowOf('a').getBoundingClientRect().bottom).toBeLessThanOrEqual(200 - 40);
    await user.keyboard('{Escape}');
    page.scrollTo(0);
    steadyFrames();
    press('a');
    dragBy('a', 0, 199 - from.y);
    await eachFrame(8);
    expect(pane.scrollTop).toBeGreaterThan(0);
    expect(document.documentElement.scrollTop).toBe(0);
    fireEvent.keyDown(window, { key: 'Escape' });
  });

  // Invariant: Escape, a lost capture and a release where the row came from each leave the stored order and send
  // nothing.
  it.each([
    ['Escape', () => { fireEvent.keyDown(window, { key: 'Escape' }); }],
    ['a lost capture', () => { fireEvent.lostPointerCapture(rowOf('a'), { pointerId: 1 }); }],
    ['a release at the start', () => { release('a'); }],
  ])('%s ends a drag with nothing sent', async (_, end) => {
    fakeRows();
    const { calls } = await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    press('a');
    dragBy('a', 0, 240);
    await shows('b', 'c', 'a');
    end();
    await shows('a', 'b', 'c');
    release('a', 0, 240);
    await frames();
    expect(order()).toStrictEqual(['a', 'b', 'c']);
    expect(writes(calls)).toStrictEqual([]);
  });

  // Invariant: only the primary pointer's main button starts a drag, and during one another pointer moves nothing.
  it('a right-click or a second pointer neither starts nor steers a drag', async () => {
    fakeRows();
    await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    for (const over of [{ button: 2 }, { pointerId: 2, isPrimary: false }]) {
      press('a', over);
      expect(grip('a').getAttribute('aria-pressed')).toBe('false');
    }
    press('a');
    const second = { pointerId: 2, isPrimary: false };
    dragBy('a', 0, 240, second);
    fireEvent.pointerUp(rowOf('a'), { ...at(0, 240), ...second });
    await frames();
    expect(order()).toStrictEqual(['a', 'b', 'c']);
    expect(grip('a').getAttribute('aria-pressed')).toBe('true');
  });

  // Invariant: the browser's own drag, of text that is selected under the grip, does not start during a row's drag; at
  // any other time it is left alone.
  it('a native drag is prevented only while a row is held', async () => {
    fakeRows();
    await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    expect(fireEvent.dragStart(grip('a'))).toBe(true);
    press('a');
    expect(fireEvent.dragStart(grip('a'))).toBe(false);
    release('a');
    expect(fireEvent.dragStart(grip('a'))).toBe(true);
  });

  // Invariant: a listing that arrives during a drag waits for the release: until then it changes no row and no height, and
  // the drop is sent as it was made.
  it('a refresh during a drag waits for the drop', async () => {
    fakeRows();
    const { routes, calls } = await mount({ 'GET api/apps': moves('a', 'b', 'c'), [MOVE('a')]: { pins: [] } });
    press('a');
    dragBy('a', 0, 100);
    await shows('b', 'a', 'c');
    routes['GET api/apps'] = moves('c', 'b', 'a');
    const before = gets(calls);
    await tabReturn();
    await waitFor(() => expect(gets(calls)).toBe(before + 1));
    await frames();
    expect(order()).toStrictEqual(['b', 'a', 'c']);
    release('a', 0, 100);
    await waitFor(() => expect(writes(calls)).toStrictEqual([sent('a', { after: 'b' })]));
    await saved();
    await shows('c', 'b', 'a');
  });

  // Invariant: a listing that reorders the other rows leaves the picked-up row at its place, and the drop is a move in the
  // new order.
  it('a refresh that reorders the others keeps the picked-up row in place', async () => {
    fakeRows();
    const { user, routes, calls } = await mount({ 'GET api/apps': moves('a', 'b', 'c'), [MOVE('a')]: { pins: [] } });
    grip('a').focus();
    await user.keyboard(' {ArrowDown}');
    await shows('b', 'a', 'c');
    routes['GET api/apps'] = moves('a', 'c', 'b');
    await tabReturn();
    await shows('c', 'a', 'b');
    await user.keyboard(' ');
    await waitFor(() => expect(writes(calls)).toStrictEqual([sent('a', { after: 'c' })]));
  });

  // Invariant: when the picked-up row is unpinned elsewhere the move is over, with nothing sent.
  it('unpinning the picked-up row elsewhere ends the move', async () => {
    fakeRows();
    const { user, routes, calls } = await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    grip('a').focus();
    await user.keyboard(' {ArrowDown}');
    await shows('b', 'a', 'c');
    routes['GET api/apps'] = moves('b', 'c');
    await tabReturn();
    await shows('b', 'c');
    expect(status()).toBe('');
    await user.keyboard(' ');
    expect(writes(calls)).toStrictEqual([]);
  });

  // Invariant: by keyboard, any number of steps make one request on the drop. Every step keeps the focus on the grip,
  // scrolls to the row in its new place, and says the place.
  it.each([
    { id: 'a', keys: ['{ArrowDown}', '{ArrowDown}', '{ArrowUp}'], orders: ['b,a,c', 'b,c,a', 'b,a,c'], body: { after: 'b' } },
  ])('keyboard: pick up $id, move, drop', async ({ id, keys, orders, body }) => {
    fakeRows();
    const seen = reveals();
    const { user, calls } = await mount({ 'GET api/apps': moves('a', 'b', 'c'), [MOVE(id)]: { pins: [] } });
    const handle = grip(id);
    handle.focus();
    await user.keyboard(' ');
    expect(handle.getAttribute('aria-pressed')).toBe('true');
    for (const [i, key] of keys.entries()) {
      await user.keyboard(key);
      const want = orders[i].split(',');
      expect(order()).toStrictEqual(want);
      expect(document.activeElement).toBe(handle);
      expect(grip(id)).toBe(handle);
      expect(seen.at(-1)).toStrictEqual({ target: rowOf(id), order: want });
      expect(status()).toBe(`${id}: place ${want.indexOf(id) + 1} of 3`);
    }
    expect(writes(calls)).toStrictEqual([]);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(writes(calls)).toStrictEqual([sent(id, body)]));
    await saved();
    expect(document.activeElement).toBe(handle);
  });

  // Invariant: Up and Down scroll the page as usual until a row is picked up, and then only move it, at the ends too.
  it('keyboard: the arrows are taken from the page only while a row is picked up', async () => {
    fakeRows();
    const { user } = await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    expect(fireEvent.keyDown(grip('a'), { key: 'ArrowUp' })).toBe(true);
    grip('a').focus();
    await user.keyboard(' ');
    for (const key of ['ArrowUp', 'ArrowDown']) expect(fireEvent.keyDown(grip('a'), { key }), key).toBe(false);
    for (const key of ['ArrowLeft', 'ArrowRight', 'PageDown']) expect(fireEvent.keyDown(grip('a'), { key }), key).toBe(true);
  });

  // Invariant: Escape and moving the focus away each cancel a keyboard move, with nothing sent. The page goes back to
  // the row on Escape, and stays where the user went when the focus leaves.
  it.each([
    ['Escape', (user: UserEvent) => user.keyboard('{Escape}'), true],
    ['Tab', (user: UserEvent) => user.keyboard('{Tab}'), false],
    ['focus on another row', async () => { act(() => grip('c').focus()); }, false],
  ] as const)('keyboard: %s cancels', async (_, leave, returns) => {
    fakeRows();
    const seen = reveals();
    const { user, calls } = await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    grip('a').focus();
    await user.keyboard(' {ArrowDown}');
    expect(order()).toStrictEqual(['b', 'a', 'c']);
    seen.length = 0;
    await leave(user);
    expect(order()).toStrictEqual(['a', 'b', 'c']);
    expect(grip('a').getAttribute('aria-pressed')).toBe('false');
    expect(seen.map((r) => r.target)).toStrictEqual(returns ? [rowOf('a')] : []);
    for (const r of seen) expect(r.order).toStrictEqual(['a', 'b', 'c']);
    expect(writes(calls)).toStrictEqual([]);
  });

  // Invariant: when a refresh leaves the picked-up row as the only pin, its keys still work: Space, Tab and Escape end
  // the move with nothing sent, and the arrows stay with it.
  it.each([' ', '{Tab}', '{Escape}'])('keyboard: with one pin left, "%s" still ends the move', async (key) => {
    fakeRows();
    const { user, routes, calls } = await mount({ 'GET api/apps': moves('a', 'b') });
    grip('a').focus();
    await user.keyboard(' ');
    routes['GET api/apps'] = moves('a');
    await tabReturn();
    await shows('a');
    expect(grip('a').getAttribute('aria-pressed')).toBe('true');
    expect(fireEvent.keyDown(grip('a'), { key: 'ArrowDown' })).toBe(false);
    await user.keyboard(key);
    await waitFor(() => expect(grip('a').getAttribute('aria-pressed')).toBe('false'));
    expect(writes(calls)).toStrictEqual([]);
  });

  // Invariant: a held Enter picks the row up once; its repeats do not drop it again.
  it('keyboard: a repeating Enter is ignored', async () => {
    await mount({ 'GET api/apps': moves('a', 'b') });
    expect(fireEvent.keyDown(grip('a'), { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(grip('a'), { key: 'Enter', repeat: true })).toBe(false);
  });

  // Invariant: a grip that can do nothing now (its app is busy, a drop is saving, or it is the only pin) is
  // aria-disabled, never disabled, and neither a drag nor a key starts a move with it.
  it.each([
    ['its app is busy', ['a', 'b'], 'a', null],
    ['a drop is saving', ['a', 'b', 'c'], 'c', async () => { press('b'); release('b', 0, -110); }],
    ['it is the only pin', ['a'], 'a', async () => {}],
  ] as const)('the grip is off while %s', async (_, pins, id, arrange) => {
    fakeRows();
    const restart = held({ id: 'a', status: 'starting' });
    const move = held({ pins: [] });
    const { calls } = await mount({
      'GET api/apps': listing([running({ id: 'a' }), app({ id: 'b' }), app({ id: 'c' })], { pins: [...pins] }),
      'POST api/apps/a/restart': restart.reply,
      [MOVE('b')]: move.reply,
    });
    if (arrange) await arrange();
    else {
      // Restarted from its page, and then back here.
      go('/?app=a');
      fireEvent.click(await screen.findByRole('button', { name: 'Restart' }));
      go('/', REORDER);
      await screen.findByRole('button', { name: 'Done reordering' });
    }
    const before = writes(calls).length;
    const shown = order();
    expect(grip(id).getAttribute('aria-disabled')).toBe('true');
    expect(grip(id).disabled).toBe(false);
    press(id);
    dragBy(id, 0, 200);
    await frames();
    release(id, 0, 200);
    fireEvent.click(grip(id), { detail: 0 });
    expect(grip(id).getAttribute('aria-pressed')).toBe('false');
    expect(order()).toStrictEqual(shown);
    expect(writes(calls)).toHaveLength(before);
    restart.release();
    move.release();
    if (pins.length > 1) await waitFor(() => expect(grip(id).getAttribute('aria-disabled')).toBe('false'));
  });

  // Invariant: the rows that make room glide, unless the user asks for reduced motion.
  it.each([false, true])('rows glide unless motion is reduced (%s)', async (reduced) => {
    fakeRows();
    const count = glides();
    const real = window.matchMedia.bind(window);
    vi.spyOn(window, 'matchMedia').mockImplementation((q) => (q.includes('reduced-motion') ? { ...real(q), matches: reduced } : real(q)));
    await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    press('a');
    dragBy('a', 0, 100);
    await shows('b', 'a', 'c');
    expect(count() > 0).toBe(!reduced);
  });

  // Invariant: the row let go glides from under the pointer to its slot, on a drop and on a cancel.
  it.each([
    ['a drop', () => release('a', 0, 110)],
    ['Escape', () => { fireEvent.keyDown(window, { key: 'Escape' }); }],
  ])('the row glides to its slot on %s', async (_, end) => {
    fakeRows();
    await mount({ 'GET api/apps': moves('a', 'b', 'c'), [MOVE('a')]: held({ pins: [] }).reply });
    press('a');
    dragBy('a', 0, 110);
    await shows('b', 'a', 'c');
    await frames();
    const under = spot('a');
    const spy = vi.mocked(Element.prototype.animate);
    spy.mockClear();
    end();
    const glide = spy.mock.calls[spy.mock.contexts.indexOf(rowOf('a'))][0] as PropertyIndexedKeyframes;
    const slot = spot('a');
    expect(glide.transform).toStrictEqual([`translateY(${under.y - slot.y}px)`, 'none']);
  });

  // Invariant: only a move made here glides or scrolls; a listing that reorders the rows does neither.
  it('a refresh that reorders the rows neither glides nor scrolls', async () => {
    fakeRows();
    const count = glides();
    const seen = reveals();
    const { routes } = await mount({ 'GET api/apps': moves('a', 'b', 'c') });
    routes['GET api/apps'] = moves('c', 'a', 'b');
    await tabReturn();
    await shows('c', 'a', 'b');
    expect(count()).toBe(0);
    expect(seen).toStrictEqual([]);
  });

});

describe('Reorder and the list', () => {
  const icon = () => screen.queryByRole('button', { name: 'Reorder pinned apps' });
  const three = (...pins: string[]) => listing([app({ id: 'a' }), app({ id: 'b' }), app({ id: 'c' })], { pins });
  async function list(reply: unknown, more: Parameters<typeof stubFetch>[0] = {}) {
    const user = userEvent.setup();
    const stub = stubFetch({ 'GET api/apps': reply, ...more });
    render(<App />);
    await screen.findByRole('button', { name: /^Other apps/ });
    return { user, ...stub };
  }

  // Invariant: the icon is there from two pins on, and not during a search.
  it.each([[['a'], false], [['a', 'b'], true]])('with the pins %j the icon is there: %s', async (pins, there) => {
    const { user } = await list(three(...pins));
    expect(!!icon()).toBe(there);
    await user.type(screen.getByRole('searchbox'), 'a');
    expect(icon()).toBeNull();
  });

  // Invariant: Reorder shows the pins alone, a group as one row without its links, takes the focus to the first grip, and
  // puts the search and Refresh out of reach; Done brings the list back in the new order, with the focus on the icon.
  it('from the icon to Done', async () => {
    const group = running({ id: 'a', name: 'a', routes: [{ name: 'One', path: '/', urls: ['http://127.0.0.1:5000/'] }, { name: 'Two', path: '/2', urls: ['http://127.0.0.1:5000/2'] }] });
    const reply = (...pins: string[]) => listing([group, app({ id: 'b' }), app({ id: 'c' })], { pins });
    const { user, routes } = await list(reply('a', 'b'), { 'POST api/apps/a/pin/move': { pins: ['b', 'a'] } });
    await user.click(icon()!);
    const grip = await screen.findByRole('button', { name: 'Move a' });
    expect(document.activeElement).toBe(grip);
    expect(document.querySelectorAll('[data-pin]')).toHaveLength(2);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('2 links')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Other apps/ })).toBeNull();
    expect(document.querySelector('input[type=search]')!.closest('[inert]')).not.toBeNull();
    expect(document.querySelector('[aria-label=Refresh]')!.closest('[inert]')).not.toBeNull();
    routes['GET api/apps'] = reply('b', 'a');
    await user.keyboard(' {ArrowDown} ');
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(''));
    await user.click(screen.getByRole('button', { name: 'Done reordering' }));
    await waitFor(() => expect(rows()).toStrictEqual(['b', 'a', 'c']));
    expect(document.activeElement).toBe(icon());
  });

  // Invariant: a folded Pinned section opens for Reorder and is folded again after it.
  it('a folded Pinned opens for it', async () => {
    const { user } = await list(three('a', 'b'));
    await user.click(screen.getByRole('button', { name: /^Pinned/ }));
    expect(rows()).toStrictEqual(['c']);
    await user.click(icon()!);
    expect(await screen.findAllByRole('button', { name: /^Move / })).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Done reordering' }));
    await waitFor(() => expect(rows()).toStrictEqual(['c']));
  });

  // Invariant: leaving in the middle of a move, as the browser's Back can, ends it with nothing sent.
  it('Back during a move cancels it', async () => {
    const { user, calls } = await list(three('a', 'b'));
    await user.click(icon()!);
    await screen.findByRole('button', { name: 'Move a' });
    await user.keyboard(' {ArrowDown}');
    act(() => history.back());
    await waitFor(() => expect(rows()).toStrictEqual(['a', 'b', 'c']));
    await user.click(icon()!);
    expect((await screen.findByRole('button', { name: 'Move a' })).getAttribute('aria-pressed')).toBe('false');
    expect(writes(calls)).toStrictEqual([]);
  });
});
