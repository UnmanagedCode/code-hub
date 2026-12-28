import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { app, far, isOff, json, listing, passHold, shared, stopClock, stubFetch } from '@/test/fixtures';
import type { App as AppT } from '@/lib/types';

afterEach(() => { vi.unstubAllGlobals(); });

const routes = [{ name: 'Main', path: '/', urls: ['http://127.0.0.1:5000/'] }];
const web = (over: Partial<AppT> = {}) => listing([app({ id: 'web', routes, ...over })]);
// The clicks that reached the page with their link still to be followed. It ends them all: happy-dom would load the app.
let followed = 0;
const onClick = (e: MouseEvent) => {
  if ((e.target as Element).closest('a') && !e.defaultPrevented) followed++;
  e.preventDefault();
};
beforeEach(() => { history.replaceState(null, '', '/?app=web'); followed = 0; document.addEventListener('click', onClick); });
afterEach(() => { document.removeEventListener('click', onClick); });

/** The page of an app whose start is held until `settle(status)`. */
async function startable() {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const stub = stubFetch({
    'GET api/apps': web(),
    'POST api/apps/web/start': () => { stub.routes['GET api/apps'] = web({ status: 'starting' }); return json({ id: 'web' }); },
    'GET api/apps/web/settled?until=started': async () => { await gate; return json({ id: 'web' }); },
  });
  render(<App />);
  await screen.findByRole('button', { name: 'Start' });
  const starts = () => stub.calls.filter((c) => c.method === 'POST').map((c) => c.url);
  const settle = async (over: Partial<AppT>) => { stub.routes['GET api/apps'] = web(over); await act(async () => release()); };
  return { starts, settle };
}
const slot = () => document.querySelector<HTMLElement>('[data-main]')!;

// Invariant: Start, the spinner and Open take turns in one spot, and the keyboard focus stays there throughout.
it('keeps its place and the focus from Start to Open', async () => {
  const user = userEvent.setup();
  const { starts, settle } = await startable();
  expect(screen.getByRole('button', { name: 'Start' })).toBe(slot());
  slot().focus();
  passHold();
  await user.keyboard('{Enter}');
  const spinner = await screen.findByRole('button', { name: 'Starting' });
  expect(spinner).toBe(slot());
  expect(spinner.getAttribute('aria-disabled')).toBe('true');
  expect((spinner as HTMLButtonElement).disabled).toBe(false); // a browser takes the focus off a disabled button
  await screen.findByText(/^Starting/);
  expect(document.activeElement).toBe(slot());
  await settle({ status: 'running' });
  const open = await screen.findByRole('link', { name: 'Open' });
  expect(open).toBe(slot());
  expect(document.activeElement).toBe(open);
  expect(starts()).toStrictEqual(['api/apps/web/start']);
});

// Invariant: the button takes no focus it did not have.
it('leaves the focus where it is', async () => {
  const { settle } = await startable();
  screen.getByRole('button', { name: 'Edit settings' }).focus();
  passHold();
  await act(async () => { slot().click(); });
  await settle({ status: 'running' });
  await screen.findByRole('link', { name: 'Open' });
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit settings' }));
});

// Invariant: a start opens nothing by itself.
it('a start opens nothing', async () => {
  const user = userEvent.setup();
  const open = vi.fn();
  vi.stubGlobal('open', open);
  const { settle } = await startable();
  passHold();
  await user.click(slot());
  await screen.findByRole('button', { name: 'Starting' });
  await settle({ status: 'running' });
  await screen.findByRole('link', { name: 'Open' });
  expect(open).not.toHaveBeenCalled();
  expect(followed).toBe(0);
});

// Invariant: a click counts only once its action has been in the spot for the hold, on the first appearance too.
it('a click inside the hold does nothing; after it, it works', async () => {
  const user = userEvent.setup();
  stopClock();
  const { starts, settle } = await startable();
  await user.click(slot());
  expect(starts()).toStrictEqual([]);
  passHold();
  await user.click(slot());
  await waitFor(() => expect(starts()).toHaveLength(1));
  await settle({ status: 'running' });
  await screen.findByRole('link', { name: 'Open' });
  await user.click(slot());
  expect(followed).toBe(0);
  passHold();
  await user.click(slot());
  expect(followed).toBe(1);
  expect(starts()).toHaveLength(1);
});

// Invariant: the hold runs from when Open appears, however long the spinner was there before it.
it('Open is held after a long start too', async () => {
  const user = userEvent.setup();
  stopClock();
  const { settle } = await startable();
  passHold();
  await user.click(slot());
  await screen.findByText(/^Starting/);
  passHold();
  await settle({ status: 'running' });
  await screen.findByRole('link', { name: 'Open' });
  await user.click(slot());
  expect(followed).toBe(0);
  passHold();
  await user.click(slot());
  expect(followed).toBe(1);
});

// Invariant: the repeats of a held Enter press nothing, in any state.
it('a held Enter is not pressed again', async () => {
  const { settle } = await startable();
  // The browser clicks on a keydown unless it is cancelled.
  const clicks = (repeat: boolean) => fireEvent.keyDown(slot(), { key: 'Enter', repeat });
  expect(clicks(false)).toBe(true);
  expect(clicks(true)).toBe(false);
  await settle({ status: 'running' });
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  await screen.findByRole('link', { name: 'Open' });
  expect(clicks(false)).toBe(true);
  expect(clicks(true)).toBe(false);
});

// Invariant: an app that is up with nothing to open keeps the button in its place, off.
it('shows a disabled Open when no address can be opened', async () => {
  stubFetch({ 'GET api/apps': web({ status: 'running', routes: [{ name: 'Main', path: '/', urls: ['javascript:alert(1)'] }] }) });
  render(<App />);
  const open = await screen.findByRole('button', { name: 'Open' }) as HTMLButtonElement;
  expect(open).toBe(slot());
  expect(isOff(open)).toBe(true);
});

// Invariant: Start is never `disabled`, which would refuse the focus; off, it sends nothing.
it('a Start that is off takes the focus and starts nothing', async () => {
  const user = userEvent.setup();
  // Off while another action of the app is under way.
  const { calls } = stubFetch({ 'GET api/apps': web(), 'PUT api/apps/web/pin': () => new Promise<Response>(() => {}) });
  render(<App />);
  const start = await screen.findByRole('button', { name: 'Start' });
  await user.click(screen.getByRole('button', { name: 'Pin' }));
  start.focus();
  expect(document.activeElement).toBe(start);
  expect(isOff(start)).toBe(true);
  passHold();
  await user.click(start);
  await user.keyboard('{Enter}');
  expect(calls.filter((c) => c.method === 'POST')).toStrictEqual([]);
});

// Invariant: a tap meant for Open, on a button that has just become Share, asks nothing; a later one does.
it('a click on what has just become Share does nothing', async () => {
  const user = userEvent.setup();
  stopClock();
  const stub = stubFetch({ 'GET api/apps': web({ status: 'running', here: far({ link: 'yes' }), tunnel: shared('https://s.example') }) });
  render(<App />);
  await waitFor(() => expect(slot().textContent).toBe('Open'));
  passHold();
  stub.routes['GET api/apps'] = web({ status: 'running', here: far() });
  await act(async () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  Reflect.deleteProperty(document, 'visibilityState');
  await waitFor(() => expect(slot().textContent).toBe('Share'));
  await user.click(slot());
  expect(screen.queryByRole('dialog')).toBeNull();
  passHold();
  await user.click(slot());
  expect(await screen.findByRole('dialog')).toBeTruthy();
});
