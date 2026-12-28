import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { app, far, isOff, json, listing, passHold, shared, stopClock, stubFetch } from '@/test/fixtures';
import type { App as AppT } from '@/lib/types';

beforeEach(() => { history.replaceState(null, '', '/?app=web'); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); Reflect.deleteProperty(document, 'visibilityState'); });

const tabReturn = () => act(async () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  document.dispatchEvent(new Event('visibilitychange'));
});

const web = (over: Partial<AppT> = {}) => app({ id: 'web', here: far(), ...over });
const lanOff = { ways: far().ways.map((w) => (w.mode === 'lan' ? { ...w, problem: 'Not on this network.', forOthers: true } : w)) };
const TUNNEL = /new address each time/;

async function load(first: AppT, more: Parameters<typeof stubFetch>[0] = {}) {
  const user = userEvent.setup();
  stopClock();
  const stub = stubFetch({ 'GET api/apps': listing([first]), 'POST api/apps/web/reach': { id: 'web' }, 'POST api/apps/web/start': { id: 'web' }, ...more });
  render(<App />);
  const page = await screen.findByRole('article', { name: 'web' });
  passHold();
  const writes = () => stub.calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.url, c.body]);
  return { ...stub, user, page, writes };
}
const dialog = () => screen.findByRole('dialog');
const gone = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

describe('asked for now', () => {
  // Invariant: the question takes the focus on its title, so nothing is preselected, and gives it back to the button; closing it sends nothing.
  it.each(['Cancel', 'Escape'])('focus on the title, and back after %s', async (how) => {
    const { user, page, writes } = await load(web());
    const start = within(page).getByRole('button', { name: 'Start' });
    start.focus();
    await user.keyboard('{Enter}');
    const d = await dialog();
    expect(document.activeElement).toBe(within(d).getByRole('heading', { name: /web/ }));
    passHold();
    if (how === 'Escape') await user.keyboard('{Escape}');
    else await user.click(within(d).getByRole('button', { name: 'Cancel' }));
    await gone();
    await waitFor(() => expect(document.activeElement).toBe(start));
    expect(writes()).toStrictEqual([]);
  });
  // Invariant: a choice acts at once, in one request that carries it.
  it('a choice starts and shares', async () => {
    const { user, page, writes } = await load(web());
    await user.click(within(page).getByRole('button', { name: 'Start' }));
    const d = await dialog();
    passHold();
    await user.click(within(d).getByRole('button', { name: TUNNEL }));
    await gone();
    expect(writes()).toStrictEqual([['POST', 'api/apps/web/reach', { mode: 'tunnel', ends: null }]]);
  });
  // Invariant: the second tap of a double tap neither chooses nor closes.
  it('a double tap chooses nothing', async () => {
    const { user, page, writes } = await load(web());
    await user.click(within(page).getByRole('button', { name: 'Start' }));
    const d = await dialog();
    for (const b of within(d).getAllByRole('button', { name: /each time|Start without|Cancel/ })) await user.click(b);
    expect(screen.queryByRole('dialog')).toBe(d);
    expect(writes()).toStrictEqual([]);
  });
  // Invariant: nor does that tap close the question when it lands beside it; a later one does.
  it('the second tap beside it closes nothing', async () => {
    const { user, page, writes } = await load(web());
    await user.click(within(page).getByRole('button', { name: 'Start' }));
    await dialog();
    await act(async () => { await new Promise((r) => { setTimeout(r); }); }); // from here the dialog hears presses beside it
    const beside = () => { fireEvent.pointerDown(document.body, { pointerType: 'mouse' }); fireEvent.click(document.body); };
    beside();
    expect(screen.queryByRole('dialog')).not.toBeNull();
    passHold();
    beside();
    await gone();
    expect(writes()).toStrictEqual([]);
  });
  // Invariant: a link made elsewhere while the question is open is told in it. The options keep their place, a tap meant for
  // the question as it was does nothing, and a choice after it names that link as the one it ends.
  it('a link made meanwhile: told, and named by the choice', async () => {
    const { user, page, routes, writes } = await load(web({ status: 'running' }));
    await user.click(within(page).getByRole('button', { name: /^Share web / }));
    const d = await dialog();
    const option = within(d).getByRole('button', { name: TUNNEL });
    // Each notice pushes what is below it down.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (!d.contains(this) || this === d) return new DOMRect(0, 200, 300, 400);
      const margin = d.getAnimations().map((a) => parseFloat(String((a.effect as KeyframeEffect).getKeyframes()[0].marginTop ?? '0'))).reduce((a, b) => a + b, 0);
      return new DOMRect(0, 300 + 60 * d.querySelectorAll('[role=alert]').length + margin - d.scrollTop, 300, 50);
    });
    const top = option.getBoundingClientRect().top;
    passHold();
    const url = 'https://s.example';
    routes['GET api/apps'] = listing([web({ status: 'running', here: far({ link: 'yes' }), tunnel: shared(url) })]);
    await tabReturn();
    expect((await within(d).findByRole('alert')).textContent).toContain(url);
    expect(option.getBoundingClientRect().top).toBe(top);
    await user.click(option);
    expect(writes()).toStrictEqual([]);
    passHold();
    await user.click(option);
    await gone();
    expect(writes()).toStrictEqual([['POST', 'api/apps/web/reach', { mode: 'tunnel', ends: url }]]);
  });
  // Invariant: where the server knows of a link that the question didn't, it asks again: with the notice, and by the listing that has it.
  it('a choice refused for a link made meanwhile: asks again, naming it', async () => {
    const url = 'https://s.example';
    const { user, page, routes, writes } = await load(web(), {
      'POST api/apps/web/reach': () => {
        routes['GET api/apps'] = listing([web({ status: 'running', here: far({ link: 'yes' }), tunnel: shared(url) })]);
        return json({ error: `It already has a link: ${url}`, code: 'ASK' }, 409);
      },
    });
    await user.click(within(page).getByRole('button', { name: 'Start' }));
    const first = await dialog();
    passHold();
    await user.click(within(first).getByRole('button', { name: TUNNEL }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(url);
    passHold();
    await user.click(within(await dialog()).getByRole('button', { name: TUNNEL }));
    await waitFor(() => expect(writes().map(([, , body]) => body)).toStrictEqual([{ mode: 'tunnel', ends: null }, { mode: 'tunnel', ends: url }]));
  });
  // Invariant: a choice that wasn't used because the app was busy is said to be, in the question.
  it('a choice refused as busy: says so', async () => {
    const { user, page } = await load(web(), { 'POST api/apps/web/reach': () => json({ error: 'It is already starting.', code: 'ASK' }, 409) });
    await user.click(within(page).getByRole('button', { name: 'Start' }));
    const d = await dialog();
    passHold();
    await user.click(within(d).getByRole('button', { name: TUNNEL }));
    expect((await screen.findByRole('alert')).textContent).toBe('It is already starting.');
  });
  // Invariant: a way that can't work stays focusable, has its reason as its description, and does nothing.
  it('a way that is off says why', async () => {
    const { user, page, writes } = await load(web({ here: far(lanOff) }));
    await user.click(within(page).getByRole('button', { name: 'Start' }));
    const lan = within(await dialog()).getByRole('button', { name: /on this network/ });
    expect(isOff(lan)).toBe(true);
    expect(document.getElementById(lan.getAttribute('aria-describedby')!)!.textContent).toBe('Not on this network.');
    passHold();
    await user.click(lan);
    expect(writes()).toStrictEqual([]);
  });
  // Invariant: Start without sharing is a plain start; a running app has none.
  it('Start without sharing', async () => {
    const { user, page, writes } = await load(web());
    await user.click(within(page).getByRole('button', { name: 'Start' }));
    const d = await dialog();
    passHold();
    await user.click(within(d).getByRole('button', { name: 'Start without sharing' }));
    await gone();
    expect(writes()).toStrictEqual([['POST', 'api/apps/web/start', undefined]]);
  });
  it('a running app: no Start, and the link that a choice ends', async () => {
    const { user, page } = await load(web({ status: 'running', tunnel: shared('https://192.0.2.1:5001', { kind: 'lan' }) }));
    await user.click(within(page).getByRole('button', { name: /^Share web / }));
    const d = await dialog();
    expect(within(d).queryByRole('button', { name: 'Start without sharing' })).toBeNull();
    expect(within(d).getByRole('alert').textContent).toContain('https://192.0.2.1:5001');
  });
  // Invariant: a refusal that asks opens the question with the server's reason; it is no error of the app.
  it('the server asks: the question, with its reason', async () => {
    const { user, page } = await load(web({ here: far({ openVia: { mode: 'tailscale' } }) }), {
      'POST api/apps/web/reach': () => json({ error: 'No Tailscale address is free.', code: 'ASK' }, 409),
    });
    await user.click(within(page).getByRole('button', { name: 'Start' }));
    expect(within(await dialog()).getByRole('alert').textContent).toBe('No Tailscale address is free.');
    expect(within(page).queryByRole('alert', { hidden: true })).toBeNull();
  });
});

describe('asked for the project', () => {
  const change = /^Change/;
  // Invariant: the answer is changed or withdrawn without starting anything, by a way that this page alone can't use too.
  it.each([[/on this network/, 'lan'], ['Ask the next time', null]] as const)('%s: remembers it', async (name, mode) => {
    const { user, page, writes } = await load(web({ here: far({ ...lanOff, openVia: { mode: 'tunnel' } }) }), { 'PUT api/apps/web/open-via': { openVia: null } });
    await user.click(within(page).getByRole('button', { name: change }));
    const d = await dialog();
    expect(within(d).getByRole('button', { name: TUNNEL }).getAttribute('aria-pressed')).toBe('true');
    passHold();
    await user.click(within(d).getByRole('button', { name }));
    await gone();
    expect(writes()).toStrictEqual([['PUT', 'api/apps/web/open-via', { mode }]]);
  });
  // Invariant: a refusal shows in the dialog, which stays.
  it('refused: says so in place', async () => {
    const { user, page } = await load(web(), { 'PUT api/apps/web/open-via': () => json({ error: 'disk full' }, 500) });
    await user.click(within(page).getByRole('button', { name: change }));
    const d = await dialog();
    passHold();
    await user.click(within(d).getByRole('button', { name: TUNNEL }));
    expect((await within(d).findByRole('alert')).textContent).toBe('disk full');
  });
});
