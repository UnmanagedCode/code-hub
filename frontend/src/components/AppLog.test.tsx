import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '@/App';
import type { App as AppT, AppLog } from '@/lib/types';
import { app, isOff, json, listing, says, stubFetch } from '@/test/fixtures';

afterEach(() => { vi.unstubAllGlobals(); });

const LOG = 'GET api/apps/web/log';
async function mount(over: Partial<AppT> = {}, log: AppLog | (() => Response | Promise<Response>) = { text: 'line 1\nline 2', cut: false }) {
  history.replaceState(null, '', '/?app=web');
  const stub = stubFetch({ 'GET api/apps': listing([app({ id: 'web', status: 'running', ...over })]), [LOG]: log });
  render(<App />);
  await screen.findByRole('article', { name: 'web' });
  const loads = () => stub.calls.filter((c) => c.url === 'api/apps/web/log').length;
  return { ...stub, loads, user: userEvent.setup() };
}
const button = (name: string) => screen.getByRole('button', { name });

// Invariant: the log is loaded only when asked for, and anew on Refresh log; what was loaded outlives a visit to the list.
it('Show log, Refresh log', async () => {
  const { user, loads, routes } = await mount();
  expect(loads()).toBe(0);
  await user.click(button('Show log'));
  expect((await screen.findByRole('region', { name: 'Log' })).textContent).toBe('line 1\nline 2');
  expect(screen.queryByText(/^Only the end/)).toBeNull();
  await user.click(button('Back to list'));
  await user.click(await screen.findByRole('button', { name: says(/^web, /) }));
  expect(screen.getByRole('region', { name: 'Log' }).textContent).toBe('line 1\nline 2');
  expect(loads()).toBe(1);
  routes[LOG] = { text: 'line 3', cut: true };
  await user.click(button('Refresh log'));
  await waitFor(() => expect(screen.getByRole('region', { name: 'Log' }).textContent).toBe('line 3'));
  expect(screen.getByText(/^Only the end/)).toBeTruthy();
  expect(loads()).toBe(2);
});

// Invariant: a second press while a load is on its way sends none.
it('one load at a time', async () => {
  const { user, loads } = await mount({}, () => new Promise<Response>(() => {}));
  await user.click(button('Show log'));
  expect(isOff(button('Show log'))).toBe(true);
  await user.click(button('Show log'));
  expect(loads()).toBe(1);
});

it('no output yet: says so', async () => {
  const { user } = await mount({ status: 'stopped' }, { text: '', cut: false });
  await user.click(button('Show log'));
  expect(await screen.findByText('No output yet.')).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Log' })).toBeNull();
});

// Invariant: a load that failed says why, and Retry loads again.
it('a failed load, and Retry', async () => {
  const { user, routes } = await mount({}, () => json({ error: 'disk gone' }, 500));
  await user.click(button('Show log'));
  expect((await screen.findByRole('alert')).textContent).toContain('disk gone');
  routes[LOG] = { text: 'back', cut: false };
  await user.click(button('Retry'));
  expect((await screen.findByRole('region', { name: 'Log' })).textContent).toBe('back');
  expect(screen.queryByRole('alert')).toBeNull();
});

// Invariant: no second log where a crash shows its own, and none for an app that code-hub doesn't run; a crash that left no output offers it.
it.each<[string, Partial<AppT>, boolean]>([
  ['a crash with its log', { status: 'crashed', error: 'exited\nline 1' }, false],
  ['a crash without', { status: 'crashed', error: 'exited' }, true],
  ['always on', { alwaysOn: true }, false],
])('%s', async (_, over, offered) => {
  await mount(over);
  expect(!!screen.queryByRole('button', { name: 'Show log' })).toBe(offered);
});
