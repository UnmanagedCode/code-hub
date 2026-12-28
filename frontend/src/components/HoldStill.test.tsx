import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createPortal } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { HoldStill } from './HoldStill';
import type { App as AppT } from '@/lib/types';
import { CLOSED_SECTIONS_KEY } from '@/lib/useClosedSections';
import { app, fakeCc, fakeList, far, json, link, listing, passHold, rows, says, setWidth, shared, stopClock, stubFetch, worktree } from '@/test/fixtures';

// The clicks that reached a link. It ends them all: happy-dom would load the app.
let followed: string[] = [];
const onClick = (e: MouseEvent) => {
  const a = (e.target as Element).closest('a');
  if (a && !e.defaultPrevented) followed.push(a.getAttribute('aria-label') ?? a.textContent!);
  e.preventDefault();
};
beforeEach(() => { followed = []; document.addEventListener('click', onClick); });
afterEach(() => {
  document.removeEventListener('click', onClick);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'elementFromPoint');
  Reflect.deleteProperty(document, 'visibilityState');
});

const links = (id: string, n: number) => Array.from({ length: n }, (_, i) => ({ name: `Link ${i + 1}`, path: `/${i + 1}`, urls: [`http://127.0.0.1:5000/${id}/${i + 1}`] }));
const at = (day: number) => `2026-05-0${day}T00:00:00Z`;
const tabReturn = () => act(async () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  document.dispatchEvent(new Event('visibilitychange'));
});
const row = (id: string) => document.querySelector<HTMLElement>(`[data-row="${id}"]`)!;
const button = (name: string | RegExp) => screen.getByRole('button', { name });

const tap = (list: ReturnType<typeof fakeList>, el: Element) => { const { x, y } = list.middle(el); let hit!: Element; act(() => { hit = list.tap(x, y); }); return { x, y, hit }; };

describe('the tap guard', () => {
  const pressed = vi.fn();
  // Controls of 100 px, in a row, as named.
  const shown = (...names: string[]) => (
    <HoldStill place="list">{names.map((name) => <button key={name} data-name={name} onClick={() => pressed(name)}>{name}</button>)}</HoldStill>
  );
  beforeEach(() => {
    pressed.mockClear();
    stopClock();
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const i = this instanceof HTMLButtonElement ? [...document.querySelectorAll('button')].indexOf(this) : -1;
      return i < 0 ? new DOMRect(0, 0, 0, 0) : new DOMRect(i * 100, 0, 100, 50);
    });
    document.elementFromPoint = () => null;
  });
  const click = (name: string, detail = 1) => {
    const el = button(name);
    const x = el.getBoundingClientRect().x + 50;
    act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: 25, detail })); });
  };

  // Invariant: for the hold after a change, a tap on a control that is new to its spot does nothing, while one on a control
  // that was there already works; after the hold both do.
  it('only what was there already takes a tap', () => {
    const { rerender } = render(shown('a', 'b', 'c'));
    passHold();
    rerender(shown('a', 'c', 'd'));
    for (const name of ['a', 'c', 'd']) click(name);
    expect(pressed.mock.calls).toStrictEqual([['a']]);
    passHold();
    click('c');
    expect(pressed.mock.calls).toStrictEqual([['a'], ['c']]);
  });

  // Invariant: of several changes in a row, each counts for its own hold.
  it('a control that came with the first of two changes is not yet to be tapped', () => {
    const { rerender } = render(shown('a'));
    passHold();
    rerender(shown('b'));
    rerender(shown('b', 'c'));
    click('b');
    expect(pressed).not.toHaveBeenCalled();
  });

  // Invariant: nor does such a tap move the focus, which would bring up a phone's keyboard when a field has just arrived.
  it('a press moves the focus only to what was there already', () => {
    const { rerender } = render(shown('a', 'b'));
    passHold();
    rerender(shown('a', 'c'));
    const press = (name: string) => {
      const at = { clientX: button(name).getBoundingClientRect().x + 50, clientY: 25 };
      return button(name).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, detail: 1, ...at }));
    };
    expect([press('a'), press('c')]).toStrictEqual([true, false]);
    passHold();
    expect(press('c')).toBe(true);
  });

  // Invariant: a label counts as a control of its own: one that was there passes its tap on to its field, though that lies elsewhere, and a new one doesn't.
  it('a label', () => {
    const chosen = vi.fn();
    const choice = (...names: string[]) => (
      <HoldStill place="list">
        {names.map((name) => <label key={name} data-name={name}>{name}<input type="radio" name="x" onChange={() => chosen(name)} /></label>)}
      </HoldStill>
    );
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const i = [...document.querySelectorAll('label')].findIndex((l) => l === this || l === this.parentElement);
      return i < 0 ? new DOMRect(0, 0, 0, 0) : new DOMRect(i * 100, 0, this.tagName === 'LABEL' ? 100 : 10, 50);
    });
    const { rerender } = render(choice('a', 'b'));
    passHold();
    rerender(choice('a', 'b', 'c'));
    const tap = (name: string) => act(() => {
      const el = document.querySelector<HTMLElement>(`[data-name=${name}]`)!;
      const where = { bubbles: true, cancelable: true, clientX: el.getBoundingClientRect().x + 60, clientY: 25, detail: 1 };
      // A browser gives the click it makes on the field the label's place; happy-dom may give it none.
      if (el.dispatchEvent(new MouseEvent('click', where)) && !chosen.mock.calls.length) el.querySelector('input')!.dispatchEvent(new MouseEvent('click', where));
    });
    tap('c');
    expect(chosen).not.toHaveBeenCalled();
    tap('b');
    expect(chosen.mock.calls).toStrictEqual([['b']]);
  });

  // Invariant: a commit that moves nothing holds nothing back.
  it('a change that moves nothing', () => {
    const { rerender } = render(shown('a', 'b'));
    passHold();
    rerender(shown('a', 'b'));
    click('b');
    expect(pressed).toHaveBeenCalledTimes(1);
  });

  // Invariant: a change behind an open dialog, which is outside of what is held, holds none of its buttons back.
  it('a dialog over it', () => {
    const page = (...names: string[]) => (
      <HoldStill place="list">
        {names.map((name) => <button key={name}>{name}</button>)}
        {createPortal(<button key="ok" onClick={() => pressed('ok')}>{`ok ${names.length}`}</button>, document.body)}
      </HoldStill>
    );
    const { rerender } = render(page('a'));
    passHold();
    rerender(page('a', 'b'));
    click('ok 2');
    expect(pressed.mock.calls).toStrictEqual([['ok']]);
  });

  // Invariant: the keyboard's clicks are not held back.
  it('the keyboard', () => {
    const { rerender } = render(shown('a', 'b'));
    passHold();
    rerender(shown('b'));
    click('b', 0);
    expect(pressed).toHaveBeenCalledTimes(1);
  });
});

describe('in the app', () => {
  // Every one starts at `POST`; a settle wait is held until `up`.
  async function mount(apps: AppT[], pins: string[] = []) {
    const waits: Record<string, () => void> = {};
    let now = apps;
    const add = (a: AppT) => { now = [...now, a]; };
    const set = (id: string, over: Partial<AppT>) => { now = now.map((a) => (a.id === id ? { ...a, ...over } : a)); };
    const stub = stubFetch({ 'GET api/apps': () => json(listing(now, { pins })) });
    for (const { id } of apps) {
      stub.routes[`POST api/apps/${id}/start`] = () => { set(id, { status: 'starting', startingForMs: 0 }); return json({ id }); };
      stub.routes[`GET api/apps/${id}/settled?until=started`] = () => new Promise<Response>((r) => { waits[id] = () => r(json({ id })); });
    }
    const list = fakeList();
    stopClock();
    render(<App />);
    await waitFor(() => expect(rows()).not.toHaveLength(0));
    passHold();
    const starts = () => stub.calls.filter((c) => c.method === 'POST').map((c) => c.url);
    const up = async (id: string) => { set(id, { status: 'running' }); await waitFor(() => expect(waits[id]).toBeTruthy()); await act(async () => waits[id]()); };
    return { ...stub, list, add, set, starts, up };
  }

  const many = (n: number, over: Partial<AppT> = {}, name = 'x') => Array.from({ length: n }, (_, i) => app({ id: `${name}${i}`, lastCommitAt: new Date(Date.UTC(2026, 0, 28 - i)).toISOString(), ...over }));

  // Invariant: with two apps starting, the group that unfolds above leaves the touched row where it is, and a tap at once
  // where something new has come presses nothing.
  it('two apps starting: the touched row stays, and what is new takes no tap', async () => {
    const { list, up, starts } = await mount([app({ id: 'a', routes: links('a', 4), lastCommitAt: at(2) }), app({ id: 'b', routes: links('b', 1), lastCommitAt: at(1) }), app({ id: 'c', lastCommitAt: null })]);
    tap(list, button('Start a'));
    await screen.findByRole('button', { name: 'Starting a' });
    passHold();
    tap(list, button('Start b'));
    const { x, y } = list.middle(await screen.findByRole('button', { name: 'Starting b' }));
    const top = list.top(row('b'));
    await up('a');
    await screen.findByRole('group', { name: 'a, 4 links' });
    expect(list.top(row('b'))).toBe(top);
    // Just above the touched row, where another app's button was, is now a link's.
    const above = list.at(x, y - 50);
    expect(above.getAttribute('aria-label')).toBe('Open Link 4, a');
    act(() => { list.tap(x, y - 50); });
    expect(followed).toStrictEqual([]);
    passHold();
    act(() => { list.tap(x, y - 50); });
    expect(followed).toStrictEqual(['Open Link 4, a']);
    expect(starts()).toStrictEqual(['api/apps/a/start', 'api/apps/b/start']);
  });

  const running = { status: 'running' } as const;
  // Invariant: where the page can scroll far enough, a started row stays under the finger while it goes to its section, and so does its button.
  it('a start from a scrolled list: its row stays under the finger', async () => {
    const { list, starts, calls } = await mount([...many(8, running, 'r'), ...many(8)]);
    window.scrollTo(0, 550);
    const top = list.top(row('x4'));
    const { x, y } = tap(list, button('Start x4'));
    expect(rows().indexOf('x4')).toBe(8);
    expect(list.top(row('x4'))).toBe(top);
    expect(list.at(x, y)).toBe(button('Starting x4'));
    expect(starts()).toStrictEqual(['api/apps/x4/start']);
    await waitFor(() => expect(calls.at(-1)!.url).toBe('api/apps/x4/settled?until=started'));
    expect(list.top(row('x4'))).toBe(top);
  });

  // Invariant: where it can't, the row is on screen, and a second tap in the same spot does nothing, whatever slid there, until the hold is over.
  it.each<[string, Partial<AppT>, RegExp]>([
    ['Start', {}, /^Start y$/], ['Open', { ...running, routes: links('y', 1) }, /^Open y$/], ['Share', { ...running, here: far() }, /^Share y /],
  ])('a start near the top: a second tap where %s slid', async (_, over, name) => {
    // The new section takes the place of two rows, a heading and `z`, so what was two rows above `z` slides under the finger.
    const { list, calls, starts, set } = await mount([app({ id: 'y', lastCommitAt: at(9) }), app({ id: 'x', lastCommitAt: at(8) }), app({ id: 'z', lastCommitAt: at(7) })]);
    set('y', over);
    await tabReturn();
    await waitFor(() => expect(row('y').parentElement!.querySelector('[data-main]')!.getAttribute('aria-label')).toMatch(name));
    passHold();
    const { x, y } = tap(list, button('Start z'));
    const slid = list.at(x, y);
    expect(slid.getAttribute('aria-label')).toMatch(name);
    expect(window.scrollY).toBe(0);
    expect(list.top(row('z'))).toBeGreaterThanOrEqual(0);
    act(() => { list.tap(x, y); });
    expect(starts()).toStrictEqual(['api/apps/z/start']);
    expect(followed).toStrictEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
    passHold();
    act(() => { list.tap(x, y); });
    await waitFor(() => expect(calls.filter((c) => c.url === 'api/apps/y/start').length + followed.length + screen.queryAllByRole('dialog').length).toBe(1));
    // The listing after each start is in.
    await waitFor(() => expect(screen.queryAllByRole('button', { name: says(/, Starting, \d/), hidden: true })).toHaveLength(starts().length));
  });

  // Invariant: a started row that couldn't keep its place is the one in use from then on, though the pointer is over another
  // and it has no focus: it stays when its links unfold, and when an app above it unfolds.
  it.each(['its own', 'those above'])('a start near the top, then %s links unfold: its row stays', async (whose) => {
    const { list, up } = await mount([...many(4), app({ id: 'z', routes: links('z', 4), lastCommitAt: '2026-01-01T00:00:00Z' }), app({ id: 'above', routes: links('above', 4), status: 'starting' }), ...many(12, { lastCommitAt: null }, 'n')]);
    window.scrollTo(0, 100);
    const { x, y } = tap(list, button('Start z'));
    (document.activeElement as HTMLElement).blur();
    const top = list.top(row('z'));
    expect(list.at(x, y).closest('[data-still]')).not.toBe(row('z').closest('[data-still]'));
    await screen.findByRole('button', { name: says(/^z, Starting, \d/) });
    expect(list.top(row('z'))).toBe(top);
    await up(whose === 'its own' ? 'z' : 'above');
    await screen.findByRole('group', { name: whose === 'its own' ? 'z, 4 links' : 'above, 4 links' });
    expect(list.top(row('z'))).toBe(top);
  });

  // Invariant: a tap in the question is none on the list behind it: the row it was about stays where it was when its links
  // unfold, whichever row lies under the choice, until the page itself is pressed again.
  it.each<[string, Partial<AppT>, string[]]>([
    ['stopped and pinned', { here: far() }, ['web']],
    ['running with a link of no use here', { status: 'running', here: far(), tunnel: { ...shared('https://192.0.2.1:5001', { kind: 'lan' }) } }, []],
  ])('a choice for an app %s: its row stays', async (_, over, pins) => {
    const { list, routes, set } = await mount([app({ id: 'web', routes: links('web', 4), ...over }), ...many(12)], pins);
    routes['POST api/apps/web/reach'] = () => { set('web', { status: 'running', here: far({ link: 'yes' }), tunnel: shared('https://s.example', {}, '/1', '/2', '/3', '/4') }); return json({ id: 'web' }); };
    const top = list.top(row('web'));
    tap(list, button(/^(Start|Share) web/));
    const dialog = await screen.findByRole('dialog');
    passHold();
    const choice = within(dialog).getByRole('button', { name: /new address each time/ });
    const below = { clientX: 100, clientY: 325 }; // over a row further down
    expect(list.at(below.clientX, below.clientY)).toBe(row(rows().find((id) => list.at(100, 325) === row(id!))!));
    act(() => { for (const type of ['pointermove', 'pointerdown', 'pointerup']) choice.dispatchEvent(new PointerEvent(type, { ...below, bubbles: true })); });
    act(() => { choice.dispatchEvent(new MouseEvent('click', { ...below, bubbles: true, cancelable: true, detail: 1 })); });
    await screen.findByRole('group', { name: 'web, 4 links' });
    await waitFor(() => expect(list.top(row('web'))).toBe(top));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // Invariant: a choice made by the keyboard is none on the list either: the row the question was about stays where it was.
  it('a choice by the keyboard: its row stays', async () => {
    const { list, routes, set } = await mount([app({ id: 'web', routes: links('web', 4), here: far() }), ...many(12), app({ id: 'above', routes: links('above', 4) })], ['above', 'web']);
    routes['POST api/apps/web/reach'] = () => {
      set('above', { status: 'running' });
      set('web', { status: 'running', here: far({ link: 'yes' }), tunnel: shared('https://s.example', {}, '/1', '/2', '/3', '/4') });
      return json({ id: 'web' });
    };
    const user = userEvent.setup();
    const start = button('Start web');
    act(() => { start.focus(); });
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog');
    passHold();
    const top = list.top(row('web'));
    act(() => { within(dialog).getByRole('button', { name: /new address each time/ }).focus(); });
    await user.keyboard('{Enter}');
    await screen.findByRole('group', { name: 'web, 4 links' });
    await screen.findByRole('group', { name: 'above, 4 links' });
    expect(list.top(row('web'))).toBe(top);
  });

  // Invariant: folding a section, the last one too, leaves its heading under the finger, though the page gets shorter.
  it('a folded section at the end of a scrolled list', async () => {
    const { list } = await mount(Array.from({ length: 20 }, (_, i) => app({ id: `x${i}` })).concat(app({ id: 'p', status: 'running' })));
    const other = button(/^Other apps/);
    window.scrollTo(0, 100);
    const top = list.top(other);
    expect(top).toBeLessThan(150);
    tap(list, other);
    expect(rows()).toStrictEqual(['p']);
    expect(window.scrollY).toBe(100);
    expect(list.top(other)).toBe(top);
    // Unfolded and scrolled up, nothing is kept any more.
    passHold();
    tap(list, other);
    window.scrollTo(0, 0);
    passHold();
    tap(list, other);
    expect(document.documentElement.scrollHeight).toBe(400);
  });

  const searchTop = (list: ReturnType<typeof fakeList>) => list.top(screen.getByRole('searchbox'));
  const hover = ({ x, y }: { x: number; y: number }) => act(() => { window.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, buttons: 0 })); });

  // Invariant: the notice that the hub can't be reached moves neither the row under the pointer nor the search and Refresh.
  it('the stale notice', async () => {
    const { list, routes } = await mount(many(12));
    const target = row('x1');
    hover(list.middle(target));
    const top = list.top(target);
    routes['GET api/apps'] = () => json({ error: 'down' }, 502);
    await tabReturn();
    await screen.findByText(/^Not updated since/);
    expect(list.top(target)).toBe(top);
    expect(searchTop(list)).toBe(0);
  });

  // Invariant: with any of the search and Refresh on screen they stay where they are when a section appears under them,
  // after a press on Refresh, while typing in the search and with nothing in use at all.
  it.each<[string, number, (list: ReturnType<typeof fakeList>) => unknown]>([
    ['Refresh', 0, (list) => tap(list, button('Refresh'))],
    ['Refresh, half scrolled away', 20, (list) => tap(list, button('Refresh'))],
    ['a tab return while in the search field', 0, () => { screen.getByRole('searchbox').focus(); return tabReturn(); }],
    ['a tab return', 0, tabReturn],
  ])('a section appears after %s: the search stays', async (_, scroll, load) => {
    const { list, add } = await mount(many(12));
    window.scrollTo(0, scroll);
    add(app({ id: 'new', status: 'running' }));
    await load(list);
    await screen.findByRole('button', { name: /^Running now/ });
    expect(window.scrollY).toBe(scroll);
    expect(searchTop(list)).toBe(0 - scroll);
  });

  // Invariant: a touch that became a scroll leaves no row in use, while one that was lifted does.
  it.each<[string, boolean]>([['pointercancel', false], ['pointerup', true]])('a touch that ended with %s holds its row: %s', async (end, holds) => {
    const { list, add } = await mount(many(12));
    const target = row('x3');
    const { x, y } = list.middle(target);
    const top = list.top(target);
    act(() => { for (const type of ['pointerdown', end]) window.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerType: 'touch' })); });
    add(app({ id: 'new', status: 'running' }));
    await tabReturn();
    await screen.findByRole('button', { name: /^Running now/ });
    expect(list.top(target) === top).toBe(holds);
    expect(searchTop(list) === 0).toBe(!holds);
  });

  // Invariant: with the search scrolled away and nothing in use, what is first on screen holds its place.
  it('a section appears above a scrolled list', async () => {
    const { list, add } = await mount(many(14));
    window.scrollTo(0, 200);
    const first = rows().map((id) => row(id!)).find((el) => list.top(el) >= 0)!;
    const top = list.top(first);
    add(app({ id: 'new', status: 'running' }));
    await tabReturn();
    await screen.findByRole('button', { name: /^Running now/ });
    expect(list.top(first)).toBe(top);
  });

  // Invariant: once a key is pressed the row in use is the focused one, not the one that a mouse was left on.
  it('the keyboard after the mouse', async () => {
    const { list, set } = await mount(many(12).map((a) => (a.id === 'x2' ? { ...a, routes: links('x2', 4) } : a)));
    hover(list.middle(row('x1')));
    act(() => { row('x4').focus(); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' })); });
    const top = list.top(row('x4'));
    set('x2', { status: 'running' });
    await tabReturn();
    await screen.findByRole('group', { name: 'x2, 4 links' });
    expect(list.top(row('x4'))).toBe(top);
  });

  // Invariant: the second tap of a double tap on a row does nothing on the page it opened.
  it('a double tap on a row', async () => {
    const { list, calls } = await mount([app({ id: 'web', status: 'running', routes: links('web', 1) }), app({ id: 'api' })]);
    const { x, y } = list.middle(row('web'));
    act(() => { list.tap(x, y); });
    await screen.findByRole('article', { name: 'web' });
    for (let line = 25; line < 400; line += 50) act(() => { list.tap(x, line); list.tap(330, line); });
    expect(followed).toStrictEqual([]);
    expect(calls.filter((c) => c.method !== 'GET')).toStrictEqual([]);
    expect(screen.getByRole('article', { name: 'web' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // Invariant: ways to share that appear on a page, each of which shares at once, take no tap that was meant for what stood
  // there before, anywhere on the screen, and take one after the hold.
  it.each<[string, Partial<AppT>, Partial<AppT>]>([
    ['the app has come up', { status: 'starting', startingForMs: 0 }, { status: 'running' }],
    ['its share has ended', { status: 'running', tunnel: shared('https://s.example') }, { tunnel: null }],
    ['its auto-share has failed', { status: 'running', autoShareStatus: 'pending' }, { autoShareStatus: 'failed', autoShareError: 'boom' }],
  ])('the ways to share, when %s', async (_, before, after) => {
    history.replaceState(null, '', '/?app=web');
    let now = app({ id: 'web', ...before });
    const { calls } = stubFetch({ 'GET api/apps': () => json(listing([now])), 'POST api/apps/web/share': () => new Promise<Response>(() => {}), 'GET api/apps/web/settled': () => new Promise<Response>(() => {}), 'GET api/apps/web/settled?until=started': () => new Promise<Response>(() => {}) });
    const list = fakeList({ viewport: 1000 });
    stopClock();
    render(<App />);
    await screen.findByRole('article', { name: 'web' });
    passHold();
    now = { ...now, ...after };
    await tabReturn();
    const ways = within(await screen.findByRole('group', { name: 'Share with' })).getAllByRole('button');
    const writes = () => calls.filter((c) => c.method !== 'GET').map((c) => c.url);
    for (const way of ways) tap(list, way);
    expect(writes()).toStrictEqual([]);
    passHold();
    tap(list, button(/new address each time/));
    expect(writes()).toStrictEqual(['api/apps/web/share']);
  });

  // Invariant: Reorder and Done leave the Pinned heading where it is.
  it('into Reorder and out again', async () => {
    const pins = ['a', 'b'];
    const { list } = await mount([...pins.map((id) => app({ id })), ...Array.from({ length: 12 }, (_, i) => app({ id: `x${i}` }))], pins);
    const top = () => list.top(document.querySelector('[data-still="section:pinned"]')!);
    window.scrollTo(0, 60);
    const before = top();
    tap(list, button('Reorder pinned apps'));
    await screen.findByRole('button', { name: 'Done reordering' });
    expect(top()).toBe(before);
    passHold();
    tap(list, button('Done reordering'));
    await screen.findByRole('button', { name: /^Other apps/ });
    expect(top()).toBe(before);
  });
});

describe('the focus', () => {
  const several = links('web', 2);
  async function mount(over: Partial<AppT>, search = '') {
    history.replaceState(null, '', `/${search}`);
    const reply = (more: Partial<AppT> = {}) => listing([app({ id: 'web', routes: several, ...over, ...more }), app({ id: 'api' })]);
    const stub = stubFetch({ 'GET api/apps': reply() });
    stopClock();
    render(<App />);
    await screen.findByRole('button', { name: search ? 'Edit settings' : says(/^web, /) });
    passHold();
    return { ...stub, reply };
  }

  // Two apps to start, with one running.
  async function mountList(over: Partial<AppT> = {}, url = 'POST api/apps/web/start') {
    const stub = stubFetch({ 'GET api/apps': listing([app({ id: 'api' }), app({ id: 'web', ...over }), app({ id: 'up', status: 'running' })]), [url]: () => new Promise<Response>(() => {}) });
    stopClock();
    render(<App />);
    await screen.findByRole('button', { name: /^Running now/ });
    passHold();
    return { user: userEvent.setup(), posts: () => stub.calls.filter((c) => c.method === 'POST').map((c) => c.url) };
  }
  // Invariant: a start by the keyboard takes the focus along to the app's button in its new section, a folded one too, and a second Enter sends nothing.
  it.each([false, true])('Enter on Start in the list (its new section folded: %s)', async (folded) => {
    if (folded) localStorage.setItem(CLOSED_SECTIONS_KEY, '["running"]');
    const { user, posts } = await mountList();
    act(() => { button('Start web').focus(); });
    await user.keyboard('{Enter}');
    expect(rows()).toStrictEqual(['up', 'web', 'api']);
    expect(document.activeElement).toBe(button('Starting web'));
    await user.keyboard('{Enter}');
    expect(posts()).toStrictEqual(['api/apps/web/start']);
  });
  // Invariant: after a choice in the question, which moves the row, the focus is on the app's button; after a cancel it is back on the same one.
  it.each([[/new address each time/, 'Starting web'], ['Cancel', 'Start web']] as const)('the question, by the keyboard: %s', async (choice, then) => {
    const { user } = await mountList({ here: far() }, 'POST api/apps/web/reach');
    act(() => { button('Start web').focus(); });
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog');
    passHold();
    act(() => { within(dialog).getByRole('button', { name: choice }).focus(); });
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button(then)));
  });

  // Invariant: when the links unfold, the focus goes from Start to the first of them, and back to Start when they fold.
  it('Start, the first link, Start', async () => {
    const { routes, reply } = await mount({});
    button('Start web').focus();
    routes['GET api/apps'] = reply({ status: 'running' });
    await tabReturn();
    expect(document.activeElement).toBe(await screen.findByRole('link', { name: 'Open Link 1, web' }));
    screen.getByRole('link', { name: 'Open Link 2, web' }).focus();
    routes['GET api/apps'] = reply({ status: 'crashed', error: 'exited' });
    await tabReturn();
    await waitFor(() => expect(document.activeElement).toBe(button('Start web')));
  });

  // Invariant: with no button left in the app's row, its row takes the focus.
  it('its row, when it has no button any more', async () => {
    const { routes, reply } = await mount({});
    button('Start web').focus();
    routes['GET api/apps'] = reply({ sourceMissing: true });
    await tabReturn();
    await waitFor(() => expect(document.activeElement).toBe(row('web')));
  });

  // Invariant: Stop on the page hands the focus to Start, and an Enter that follows at once does not start the app again.
  it('Stop on the page, then Start', async () => {
    const { routes, reply, calls } = await mount({ status: 'running' }, '?app=web');
    Object.assign(routes, { 'POST api/apps/web/stop': () => { routes['GET api/apps'] = reply({ status: 'stopped' }); return json({ id: 'web' }); } });
    button('Stop').focus();
    act(() => { (document.activeElement as HTMLElement).click(); });
    const start = await screen.findByRole('button', { name: 'Start' });
    await waitFor(() => expect(document.activeElement).toBe(start));
    act(() => { start.click(); });
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.url)).toStrictEqual(['api/apps/web/stop']);
  });

  // Invariant: Start takes the focus while it is still off too: a load already on its way can show the app down before Stop is over.
  it('Stop on the page, and a listing before it is over', async () => {
    let over = () => {};
    const { routes, reply } = await mount({ status: 'running' }, '?app=web');
    Object.assign(routes, { 'POST api/apps/web/stop': () => new Promise<Response>((r) => { over = () => r(json({ id: 'web' })); }) });
    button('Stop').focus();
    act(() => { (document.activeElement as HTMLElement).click(); });
    routes['GET api/apps'] = reply({ status: 'stopped' });
    await tabReturn();
    const start = await screen.findByRole('button', { name: 'Start' });
    expect(start.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(start);
    await act(async () => over());
    await waitFor(() => expect(start.getAttribute('aria-disabled')).toBeNull());
    expect(document.activeElement).toBe(start);
  });

  // Invariant: the same after the dialog that asks about a share, though the listing comes while a dialog would still fade out.
  it.each([[false, 'Start'], [true, 'title']])('Stop and end share, source gone: %s, then the %s', async (sourceMissing, to) => {
    // A browser names an animation that differs between open and closed, which has Radix keep a closed one for its end.
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
      // Radix keeps the style from the mount and reads the name later.
      return new Proxy(real(el, pseudo), { get: (s, k) => (k === 'animationName' ? (el as HTMLElement).dataset.state : Reflect.get(s, k, s)) });
    });
    const tunnel = { url: 'https://x.trycloudflare.com', links: [link('https://x.trycloudflare.com')] };
    const { routes, reply } = await mount({ status: 'running', sourceMissing, tunnel }, '?app=web');
    Object.assign(routes, { 'POST api/apps/web/stop': async () => {
      await new Promise((r) => setTimeout(r, 20)); // no answer comes in the same task as the click
      routes['GET api/apps'] = reply({ status: 'stopped', tunnel: null });
      return json({ id: 'web' });
    } });
    button('Stop').focus();
    act(() => { (document.activeElement as HTMLElement).click(); });
    const confirm = await screen.findByRole('button', { name: 'Stop and end share' });
    passHold();
    confirm.focus();
    act(() => { confirm.click(); });
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Stop/, hidden: true })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(to === 'Start' ? button('Start') : screen.getByRole('heading', { level: 1 })));
  });

  // Invariant: when Stop leaves an app that can't be started again, the focus goes to the page's title.
  it('Stop on the page of an app whose source is gone', async () => {
    const { routes, reply } = await mount({ status: 'running', sourceMissing: true }, '?app=web');
    Object.assign(routes, { 'POST api/apps/web/stop': () => { routes['GET api/apps'] = reply({ status: 'stopped' }); return json({ id: 'web' }); } });
    button('Stop').focus();
    act(() => { (document.activeElement as HTMLElement).click(); });
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Stop/ })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 })));
    expect(document.querySelector('[data-main]')).toBeNull();
  });
});

describe('the part of an app\'s page in use', () => {
  const URL = 'https://s.example';
  const live = shared(URL, { kind: 'lan' });
  const many = links('web', 3);
  async function mount(over: Partial<AppT>, extra: Record<string, unknown> = {}, viewport = 400, search = '?app=web') {
    history.replaceState(null, '', `/${search}`);
    let now = app({ id: 'web', status: 'running', routes: many, ...over });
    const stub = stubFetch({ 'GET api/apps': () => json(listing([now, app({ id: 'api' })], { tailscaleAvailable: true })), ...extra });
    const list = fakeList({ viewport });
    vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function (this: HTMLElement) {
      const { top, bottom } = this.getBoundingClientRect();
      if (top < 0) window.scrollBy(0, top);
      else if (bottom > viewport) window.scrollBy(0, bottom - viewport);
    });
    vi.spyOn(window, 'scrollBy').mockImplementation(((_: number, y: number) => window.scrollTo(0, window.scrollY + y)) as typeof window.scrollBy);
    stopClock();
    render(<App />);
    if (search) await screen.findByRole('article', { name: 'web' });
    else await screen.findByRole('button', { name: /^Start api/ });
    passHold();
    return { ...stub, list, set: (more: Partial<AppT>) => { now = { ...now, ...more }; } };
  }
  const heading = (name: string) => screen.getByRole('heading', { name });
  const scrollTo = (list: ReturnType<typeof fakeList>, el: Element, top: number) => window.scrollTo(0, window.scrollY + list.top(el) - top);
  const byKey = async (el: HTMLElement) => {
    act(() => el.focus());
    await userEvent.setup().keyboard('{Enter}');
  };
  const onScreen = (list: ReturnType<typeof fakeList>, el: Element) => list.top(el) >= 0 && list.top(el) < 400;

  // Invariant: after Stop sharing the section stays where it was on screen, and with its start scrolled away it shows from
  // there, so that the ways to share are in view.
  it.each([['in view', 60], ['scrolled away', -150]])('Stop sharing, its heading %s', async (_, top) => {
    const page: Awaited<ReturnType<typeof mount>> = await mount({ tunnel: live }, { 'DELETE api/apps/web/share': () => { page.set({ tunnel: null }); return json({ id: 'web' }); } });
    const { list } = page;
    scrollTo(list, heading('On other devices'), top);
    expect(list.top(heading('On other devices'))).toBe(top);
    tap(list, button('Stop sharing'));
    const ways = within(await screen.findByRole('group', { name: 'Share with' })).getAllByRole('button');
    await waitFor(() => expect(list.top(heading('On other devices'))).toBe(Math.max(0, top)));
    for (const way of ways) expect(onScreen(list, way)).toBe(true);
  });

  // Invariant: with the page's title on screen nothing scrolls when a notice comes in under it, above the section in use: the
  // notice is seen, and the section moves down.
  it('the page at its start stays', async () => {
    const { list } = await mount({ tunnel: live }, { 'DELETE api/apps/web/share': () => json({ error: 'refused' }, 500) }, 850);
    window.scrollTo(0, 30);
    const title = screen.getByRole('heading', { level: 1 });
    expect([window.scrollY, list.top(title) >= 0]).toStrictEqual([30, true]);
    const stop = button('Stop sharing');
    const was = list.top(stop);
    tap(list, stop);
    const notice = (await screen.findByText('refused')).closest('[role=alert]')!;
    expect(list.top(notice)).toBeGreaterThan(list.top(title));
    expect(list.top(stop)).toBeGreaterThan(was);
    expect(window.scrollY).toBe(30);
  });

  // Invariant: the focus stays in the section: after Edit on the form's first field, after Cancel and Save on Edit, and after
  // what replaces its controls on its heading; each of them on screen.
  it('the focus: Edit, Cancel, Edit, Save, Stop sharing, a Funnel port', async () => {
    const page: Awaited<ReturnType<typeof mount>> = await mount({ tunnel: live }, {
      'PATCH api/apps/web/share/credentials': () => json({ ...live, username: 'alice' }),
      'DELETE api/apps/web/share': () => { page.set({ tunnel: null }); return json({ id: 'web' }); },
      'POST api/apps/web/share': () => new Promise<Response>(() => {}),
    });
    const at = async (el: () => Element) => {
      await waitFor(() => expect(document.activeElement).toBe(el()));
      expect(onScreen(page.list, el())).toBe(true);
    };
    await byKey(button('Edit'));
    await at(() => screen.getByRole('checkbox', { name: 'Authentication' }));
    await byKey(button('Cancel'));
    await at(() => button('Edit'));
    await byKey(button('Edit'));
    act(() => button('Save').focus());
    fireEvent.submit(screen.getByRole('form', { name: 'Edit share login' })); // as every click's default ends here
    await at(() => button('Edit'));
    await byKey(button('Stop sharing'));
    await screen.findByRole('group', { name: 'Share with' });
    await at(() => heading('On other devices'));
    await byKey(button(/same address each time/));
    await byKey(button(':8443'));
    await at(() => heading('On other devices'));
  });

  // Invariant: Retry on the stale notice keeps the focus for as long as the notice is there; then it stays at the foot of the
  // screen, and so does the page.
  it('Retry on the stale notice', async () => {
    const { list, routes } = await mount({ tunnel: live });
    const good = routes['GET api/apps'];
    routes['GET api/apps'] = () => json({ error: 'down' }, 502);
    await tabReturn();
    window.scrollTo(0, 100_000);
    const { scrollY } = window;
    const retry = await screen.findByRole('button', { name: 'Retry' });
    await byKey(retry);
    await act(async () => {});
    await waitFor(() => expect(retry.getAttribute('aria-disabled')).toBeNull());
    expect(document.activeElement).toBe(retry);
    routes['GET api/apps'] = good;
    await byKey(retry);
    await waitFor(() => expect(retry.isConnected).toBe(false));
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Notices' }));
    expect(window.scrollY).toBeGreaterThanOrEqual(scrollY - 50); // the notice's own line
  });

  // Invariant: Enter pressed again after a Retry that worked sends nothing and changes nothing, whatever stands above the notice:
  // a way to share, Stop, or in the list an app's Start or a section's heading.
  it.each<[string, string, string | RegExp]>([
    ['a way to share', '?app=web', /same address each time/],
    ['a way that shares at once', '?app=web', /Devices on this network/],
    ['Stop', '?app=web', 'Stop'],
    ['an app\'s Start', '', /^Start api/],
    ['a section\'s heading', '', /^Other apps/],
  ])('Enter again after Retry, under %s', async (_, search, name) => {
    const { list, routes, calls } = await mount({}, {}, 300, search);
    const good = routes['GET api/apps'];
    routes['GET api/apps'] = () => json({ error: 'down' }, 502);
    await tabReturn();
    const retry = await screen.findByRole('button', { name: 'Retry' });
    scrollTo(list, button(name), 250); // the last line that is whole on screen
    const whole = [...document.querySelectorAll('main :is(a, button)')].filter((el) => { const top = list.top(el); return el !== retry && top >= 0 && top <= 250 && list.middle(el).y > 0; });
    expect(whole).toContain(button(name));
    expect(list.top(button(name))).toBe(Math.max(...whole.map(list.top)));
    routes['GET api/apps'] = good;
    await byKey(retry);
    await waitFor(() => expect(retry.isConnected).toBe(false));
    passHold();
    const before = [calls.length, document.querySelector('main')!.innerHTML];
    await userEvent.setup().keyboard('{Enter}');
    await act(async () => {});
    expect([calls.length, document.querySelector('main')!.innerHTML]).toStrictEqual(before);
    expect(followed).toStrictEqual([]);
  });
});

describe('a page beside the list', () => {
  const pane = (name: string) => within(document.querySelector<HTMLElement>(`[data-pane=${name}]`)!);
  const scroller = (name: string) => document.querySelector<HTMLElement>(`[data-pane=${name}]`)!;
  const up = { status: 'running' } as const;
  const rest = (n: number) => Array.from({ length: n }, (_, i) => app({ id: `x${i}`, lastCommitAt: new Date(Date.UTC(2026, 0, 28 - i)).toISOString() }));
  // `open` shows beside the list. A start and a Stop take effect at once.
  async function mount(apps: AppT[], open: string | null, more: { width?: number; viewport?: number } = {}) {
    setWidth(more.width ?? 1280);
    history.replaceState(null, '', open ? `/?app=${open}` : '/');
    let now = apps;
    const set = (id: string, over: Partial<AppT>) => { now = now.map((a) => (a.id === id ? { ...a, ...over } : a)); };
    const stub = stubFetch({ 'GET api/apps': () => json(listing(now)) });
    for (const { id } of apps) {
      stub.routes[`POST api/apps/${id}/start`] = () => { set(id, up); return json({ id }); };
      stub.routes[`POST api/apps/${id}/stop`] = () => { set(id, { status: 'stopped' }); return json({ id }); };
    }
    const list = fakeList(more);
    stopClock();
    render(<App />);
    if (open) await screen.findByRole('button', { name: 'Edit settings' });
    else await screen.findByRole('button', { name: /^Other apps/ });
    passHold();
    const posts = () => stub.calls.filter((c) => c.method === 'POST').map((c) => c.url);
    return { ...stub, list, set, posts };
  }
  const inPage = (name: string) => pane('page').getByRole('button', { name });

  // Invariant: Start on the page moves the app's row to its section, while neither pane scrolls: Start's place on the page has
  // the spinner, and the rows on screen that stay in their section stay where they are, though the moved one was the first.
  it('Start on the page: the row moves, both panes stay', async () => {
    const { list, posts } = await mount([app({ id: 'r', ...up }), ...rest(16)], 'x3');
    scroller('list').scrollTop = 350;
    const first = rows().find((id) => list.top(row(id!)) >= 0)!;
    expect(first).toBe('x3');
    const next = list.top(row('x4'));
    const start = pane('page').getByRole('button', { name: 'Start' });
    const at = list.top(start);
    tap(list, start);
    expect(rows().slice(0, 3)).toStrictEqual(['r', 'x3', 'x0']);
    expect(list.top(row('x4'))).toBe(next);
    expect(list.top(pane('page').getByRole('button', { name: 'Starting' }))).toBe(at);
    await waitFor(() => expect(pane('page').queryByRole('button', { name: 'Stop' })).toBeTruthy());
    expect(list.top(row('x4'))).toBe(next);
    expect(scroller('page').scrollTop).toBe(0);
    expect(posts()).toStrictEqual(['api/apps/x3/start']);
  });

  // Invariant: Stop on the page takes the row to Other apps, while the first row on screen stays where it is and the ones below
  // close up, also when the moved row was the one in use in the list before. The page keeps its scroll position, and the focus
  // goes from Stop to Start on the page.
  it.each([false, true])('Stop on the page (the row was started in the list: %s)', async (started) => {
    const running = Array.from({ length: 8 }, (_, i) => app({ id: `r${i}`, ...up }));
    const { list } = await mount([...running, app({ id: 'web', ...(started ? {} : up) }), ...rest(16)], 'web');
    if (started) {
      tap(list, button('Start web'));
      await waitFor(() => expect(pane('page').queryByRole('button', { name: 'Stop' })).toBeTruthy());
      passHold();
    }
    scroller('list').scrollTop = 450;
    const first = rows().find((id) => list.top(row(id!)) >= 0)!;
    expect(first).toMatch(/^r\d$/);
    const [held, below] = [list.top(row(first)), list.top(row('x0'))];
    const height = list.top(button(/^Other apps/)) - list.top(row('web'));
    expect(list.top(row('web'))).toBeGreaterThan(held);
    scroller('page').scrollTop = 100;
    expect(scroller('page').scrollTop).toBe(100);
    act(() => { inPage('Stop').focus(); });
    tap(list, inPage('Stop'));
    await waitFor(() => expect(pane('page').queryByRole('button', { name: 'Stop' })).toBeNull());
    expect(rows().indexOf('web')).toBeGreaterThan(rows().indexOf('x15'));
    expect(list.top(row(first))).toBe(held);
    expect(list.top(row('x0'))).toBe(below - height);
    expect(scroller('page').scrollTop).toBe(100);
    expect(document.activeElement).toBe(inPage('Start'));
  });

  // Invariant: a start from the list, with another app's page open, keeps the row under the finger and leaves that page as it was.
  it('a start from the list beside another app\'s page', async () => {
    const { list, posts } = await mount([...Array.from({ length: 8 }, (_, i) => app({ id: `r${i}`, ...up })), ...rest(8)], 'r0', { viewport: 300 });
    scroller('list').scrollTop = 550;
    scroller('page').scrollTop = 100;
    const top = list.top(row('x4'));
    tap(list, button('Start x4'));
    expect(rows().indexOf('x4')).toBe(8);
    expect(list.top(row('x4'))).toBe(top);
    expect(scroller('page').scrollTop).toBe(100);
    expect(pane('page').getByRole('heading', { level: 1 }).textContent).toBe('r0');
    await waitFor(() => expect(posts()).toStrictEqual(['api/apps/x4/start']));
  });

  // Invariant: a page with nothing of it in use stays still when its app is started in the list, though what is above what
  // shows of it grows.
  it('a start from the list of the app whose page is scrolled', async () => {
    const { list } = await mount([app({ id: 'web', routes: links('web', 1) }), ...rest(3)], 'web', { viewport: 200 });
    const settings = pane('page').getByRole('heading', { name: 'Settings' });
    scroller('page').scrollTop = 10_000;
    const top = list.top(settings);
    expect(scroller('page').scrollTop).toBeGreaterThan(0);
    expect(top).toBeGreaterThanOrEqual(0);
    const height = scroller('page').scrollHeight;
    tap(list, button('Start web'));
    await waitFor(() => expect(pane('page').queryByRole('button', { name: 'Stop' })).toBeTruthy());
    expect(scroller('page').scrollHeight).toBeGreaterThan(height);
    expect(list.top(settings)).toBe(top);
  });

  // Invariant: a refresh keeps the row in use in its place in a scrolled pane, after a press in the other pane too.
  it.each([false, true])('a refresh with the list scrolled (then a press on the page: %s)', async (press) => {
    const { list, set } = await mount([app({ id: 'top', routes: links('top', 4), ...up, status: 'starting', startingForMs: 0 }), ...rest(16)], 'x0');
    scroller('list').scrollTop = 300;
    act(() => { row('x6').focus(); });
    const top = list.top(row('x6'));
    if (press) tap(list, inPage('Edit settings'));
    set('top', { status: 'running' });
    await tabReturn();
    await screen.findByRole('group', { name: 'top, 4 links' });
    expect(list.top(row('x6'))).toBe(top);
  });

  // Invariant: the second tap of a double tap on a row presses nothing, where the page has the list's place and where it
  // comes beside it, and the list, which gets narrower, keeps its scroll.
  it.each([412, 1280])('a double tap on a row at %i px', async (width) => {
    const { list, calls } = await mount([app({ id: 'web', ...up, routes: links('web', 1) }), ...rest(12)], null, { width });
    const { x, y } = tap(list, row('web'));
    await screen.findByRole('article', { name: 'web' });
    act(() => { list.tap(x, y); });
    for (let line = 25; line < 400; line += 50) for (const left of width > 900 ? [450, 750] : [x, 330]) act(() => { list.tap(left, line); });
    expect(followed).toStrictEqual([]);
    expect(calls.filter((c) => c.method !== 'GET')).toStrictEqual([]);
    expect(screen.getByRole('article', { name: 'web' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // Invariant: a double tap on Start, in either pane, starts the app once and does nothing else.
  it.each(['list', 'page'])('a double tap on Start in the %s', async (where) => {
    const { list, posts, calls } = await mount([app({ id: 'web', routes: links('web', 1) }), ...rest(6)], 'web');
    const { x, y } = tap(list, pane(where).getByRole('button', { name: where === 'list' ? 'Start web' : 'Start' }));
    act(() => { list.tap(x, y); });
    await waitFor(() => expect(pane('page').queryByRole('button', { name: 'Stop' })).toBeTruthy());
    act(() => { list.tap(x, y); });
    expect(posts()).toStrictEqual(['api/apps/web/start']);
    expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(1);
    expect(followed).toStrictEqual([]);
  });

  // Invariant: a choice in the question how to share puts the focus on the app's button in the pane that it was asked from.
  it.each(['list', 'page'])('the question, asked from the %s', async (where) => {
    const { routes } = await mount([app({ id: 'web', here: far(), routes: links('web', 1) }), app({ id: 'up', ...up })], 'web');
    routes['POST api/apps/web/reach'] = () => new Promise<Response>(() => {});
    const user = userEvent.setup();
    const main = () => scroller(where).querySelector<HTMLElement>('[data-still="app:web"] [data-main]')!;
    act(() => main().focus());
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog');
    passHold();
    act(() => { within(dialog).getByRole('button', { name: /new address each time/ }).focus(); });
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(main()));
    expect(main().getAttribute('aria-label')).toMatch(/^(Starting|Making)/);
  });

  // Invariant: when the button that the question came from is gone by the time it closes, the focus goes to the app's button in
  // the pane that it came from, though the other pane has one too. Here a link made meanwhile puts Open in the place of Share in both.
  it.each(['list', 'page'])('the question, asked from the %s by a button that goes', async (where) => {
    const { set } = await mount([app({ id: 'web', ...up, here: far(), routes: links('web', 1) })], 'web');
    const user = userEvent.setup();
    const main = (name: string) => scroller(name).querySelector<HTMLElement>('[data-still="app:web"] [data-main]')!;
    const opener = main(where);
    act(() => opener.focus());
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog');
    set('web', { here: far({ link: 'yes' }), tunnel: shared('https://s.example', {}, '/1') });
    await tabReturn();
    await waitFor(() => expect([main('list').tagName, main('page').tagName]).toStrictEqual(['A', 'A']));
    expect(opener.isConnected).toBe(false);
    passHold();
    passHold(); // a question that has changed holds longer
    act(() => { within(dialog).getByRole('button', { name: 'Cancel' }).focus(); });
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(main(where)));
  });

  // Invariant: a focus whose control goes is handed on within its own pane.
  it.each(['list', 'page'])('the focus in the %s stays there', async (where) => {
    const { set } = await mount([app({ id: 'web' }), app({ id: 'up', ...up })], 'web');
    act(() => scroller(where).querySelector<HTMLElement>('[data-still="app:web"] [data-main]')!.focus());
    set('web', { sourceMissing: true });
    await tabReturn();
    await waitFor(() => expect(pane('page').queryByRole('button', { name: 'Start' })).toBeNull());
    expect(document.activeElement).toBe(where === 'list' ? row('web') : pane('page').getByRole('heading', { name: 'Link' }));
  });

  // Invariant: the notice of an old listing shows once, in the list, and a focus on its Retry stays at the foot of the list.
  it('the stale notice', async () => {
    const { routes } = await mount(rest(2), 'x0');
    const good = routes['GET api/apps'];
    routes['GET api/apps'] = () => json({ error: 'down' }, 502);
    await tabReturn();
    expect(screen.getAllByText(/^Not updated since/)).toHaveLength(1);
    const retry = pane('list').getByRole('button', { name: 'Retry' });
    act(() => { retry.focus(); });
    routes['GET api/apps'] = good;
    await tabReturn();
    await waitFor(() => expect(retry.isConnected).toBe(false));
    expect(document.activeElement).toBe(pane('list').getByRole('group', { name: 'Notices' }));
  });

  // Invariant: when the window gets wide or narrow, what shows of a page stays where it was on screen, though it scrolls in
  // another way from then on.
  it.each([[412, 1280], [1280, 412]])('from %i to %i px: the page stays', async (from, to) => {
    const { list } = await mount([app({ id: 'web', ...up, routes: links('web', 3) }), ...rest(3)], 'web', { width: from, viewport: 200 });
    const process = screen.getByRole('heading', { name: 'Process' });
    const scrolls = () => (window.innerWidth > 900 ? scroller('page') : document.documentElement);
    scrolls().scrollTop += list.top(process) - 40;
    expect(list.top(process)).toBe(40);
    act(() => { setWidth(to); });
    expect(scroller('page').matches('[data-scroll]')).toBe(to > 900);
    expect(screen.getByRole('heading', { name: 'Process' })).toBe(process);
    expect(list.top(process)).toBe(40);
  });
});

describe('a change of the open session', () => {
  const up = { status: 'running' } as const;
  async function mount(first: string, extra: AppT[] = []) {
    const cc = fakeCc();
    const tell = (key: string) => act(async () => cc.tell({ project: 'web', worktree: key }));
    const apps = [app({ id: 'web' }), worktree('web:old', { ...up, routes: links('old', 1) }), worktree('web:new'), ...extra];
    const { calls } = stubFetch({ 'GET api/apps': listing(apps), 'POST api/apps/web%3Anew/start': () => new Promise<Response>(() => {}) });
    const list = fakeList();
    stopClock();
    await tell(first);
    render(<App />);
    await waitFor(() => expect(rows()[0]).toBe(`web:${first}`));
    passHold();
    return { list, tell, posts: () => calls.filter((c) => c.method === 'POST').map((c) => c.url) };
  }
  const rest = (n: number) => Array.from({ length: n }, (_, i) => app({ id: `x${i}`, lastCommitAt: new Date(Date.UTC(2026, 0, 28 - i)).toISOString() }));

  // Invariant: a tap meant for the old top row, just after the change, presses nothing; after the hold it is the new one's.
  it('a tap where the old row\'s button was', async () => {
    const { list, tell, posts } = await mount('old');
    const { x, y } = list.middle(screen.getByRole('link', { name: /old$/ }));
    await tell('new');
    expect(list.at(x, y)).toBe(button(/^Start .*new$/));
    act(() => { list.tap(x, y); });
    expect([posts(), followed]).toStrictEqual([[], []]);
    passHold();
    act(() => { list.tap(x, y); });
    expect(posts()).toStrictEqual(['api/apps/web%3Anew/start']);
    expect(followed).toStrictEqual([]);
  });

  // Invariant: with the search on screen the list doesn't scroll, though the pointer was last over the row that moved down.
  it('the pointer over the old row', async () => {
    const { list, tell } = await mount('old', rest(12));
    const { x, y } = list.middle(row('web:old'));
    act(() => { window.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, buttons: 0 })); });
    const top = list.top(row('web:old'));
    await tell('new');
    expect(window.scrollY).toBe(0);
    expect(list.top(row('web:new'))).toBe(top);
    expect(list.top(row('web:old'))).toBeGreaterThan(top);
  });

  // Invariant: with the search scrolled away, the first row on screen that stays in its section stays where it is, whatever the pointer is over.
  it('a scrolled list', async () => {
    const { list, tell } = await mount('new', rest(16));
    window.scrollTo(0, 400);
    const first = rows().find((id) => list.top(row(id!)) >= 0)!;
    const at = list.middle(row('x9'));
    act(() => { window.dispatchEvent(new PointerEvent('pointermove', { clientX: at.x, clientY: at.y, buttons: 0 })); });
    const top = list.top(row(first));
    await tell('old');
    expect(list.top(row(first))).toBe(top);
  });

  // Invariant: when the focused row's control goes, the focus is handed on only while this page has it: it is never taken from cc.
  it.each([true, false])('the focus (the page has it: %s)', async (has) => {
    const { tell } = await mount('old');
    act(() => { row('web:old').focus(); });
    vi.spyOn(document, 'hasFocus').mockReturnValue(has);
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    await tell('new');
    if (has) expect(row('web:old').closest('[data-still]')!.contains(document.activeElement)).toBe(true);
    else expect(focus).not.toHaveBeenCalled();
  });
});
