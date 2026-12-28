import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import type { App as AppT } from '@/lib/types';
import { app, json, link, listing, passHold, rows, says, stubFetch } from '@/test/fixtures';

const noFollow = (e: MouseEvent) => e.preventDefault(); // happy-dom would load the app
beforeEach(() => { document.addEventListener('click', noFollow); });
afterEach(() => { document.removeEventListener('click', noFollow); vi.unstubAllGlobals(); });

const links = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `Link ${i + 1}`, path: `/${i + 1}`, urls: [`http://127.0.0.1:5000/${i + 1}`] }));
const web = (over: Partial<AppT> = {}) => app({ id: 'web', routes: links(1), ...over });

async function mount(...apps: AppT[]) {
  const user = userEvent.setup();
  const stub = stubFetch({ 'GET api/apps': listing(apps) });
  render(<App />);
  await waitFor(() => expect(rows()).not.toHaveLength(0));
  return { user, ...stub };
}
/** The mains of an app's container, by their accessible names. */
const mains = (id = 'web') => [...document.querySelectorAll(`[data-still="app:${id}"] [data-main]`)].map((el) => el.getAttribute('aria-label'));

describe('one of each kind', () => {
  const tunnel = { url: 'https://s.example', links: [link('https://s.example')] };
  // Invariant: a row's name holds its title and status, and its button is what can be done; an app that can't be started
  // has none.
  it.each<[string, Partial<AppT>, string, string[]]>([
    ['stopped', {}, 'web, Not running', ['Start web']],
    ['stopped, several links', { routes: links(3) }, 'web, Not running · 3 links', ['Start web']],
    ['stopped, shared', { tunnel }, 'web, Not running, shared', ['Start web']],
    ['running, shared', { status: 'running', tunnel }, 'web, Shared, running', ['Open web']],
    ['slow', { status: 'unconfirmed', error: 'no ready signal after 30 s' }, 'web, Slow: no ready signal after 30 s', ['Open web']],
    ['crashed', { status: 'crashed', error: 'exited with code 1\nlog' }, 'web, Failed: exited with code 1', ['Start web']],
    ['a broken manifest', { manifestError: 'bad json' }, 'web, Failed: bad json', []],
    ['source gone', { sourceMissing: true }, 'web, Failed: its source was removed', []],
    ['source gone, up', { sourceMissing: true, status: 'running' }, 'web, Running, source removed', ['Open web']],
    ['a worktree', { id: 'web:k', name: 'web', isWorktree: true, branch: 'code-conductor/fix', status: 'running' }, 'fix, web · Running', ['Open web — code-conductor/fix']],
  ])('%s', async (_, over, name, main) => {
    await mount(web(over));
    expect(screen.getByRole('button', { name: says(name) })).toBeTruthy();
    expect(mains(over.id ?? 'web')).toStrictEqual(main);
  });
});

// Invariant: one button takes Start, the spinner and Open in turn, in the same place of the row.
it('Start, spinner, Open in one spot', async () => {
  let ready = () => {};
  const { user, routes } = await mount(web());
  Object.assign(routes, {
    'POST api/apps/web/start': () => { routes['GET api/apps'] = listing([web({ status: 'starting', startingForMs: 4000 })]); return json({ id: 'web' }); },
    'GET api/apps/web/settled?until=started': () => new Promise<Response>((r) => { ready = () => r(json({ id: 'web' })); }),
  });
  const place = document.querySelector('[data-main]')!.parentElement!;
  const only = (name: string) => { expect(mains()).toStrictEqual([name]); expect(place.lastElementChild).toBe(document.querySelector('[data-main]')); };
  only('Start web');
  passHold();
  await user.click(screen.getByRole('button', { name: 'Start web' }));
  await screen.findByRole('button', { name: says(/^web, Starting, \d+ s$/) });
  only('Starting web');
  routes['GET api/apps'] = listing([web({ status: 'running' })]);
  await act(async () => ready());
  await screen.findByRole('button', { name: says('web, Running') });
  only('Open web');
});

describe('several links', () => {
  // Invariant: they have rows of their own only while they can be opened.
  it.each([['stopped', ['Start web']], ['starting', ['Starting web']], ['crashed', ['Start web']], ['running', ['Open Link 1, web', 'Open Link 2, web']]] as const)('%s', async (status, want) => {
    await mount(web({ status, routes: links(2) }));
    expect(mains()).toStrictEqual(want);
    expect(!!screen.queryByRole('group', { name: 'web, 2 links' })).toBe(status === 'running');
  });

  // Invariant: up to four all show; of more, the first three until the rest is asked for, and that can be undone.
  it.each([[4, 4], [5, 3]])('%i links: %i show', async (n, shown) => {
    const { user } = await mount(web({ status: 'running', routes: links(n) }));
    const group = within(screen.getByRole('group', { name: `web, ${n} links` }));
    expect(group.getAllByRole('link')).toHaveLength(shown);
    const more = group.queryByRole('button', { name: `Show ${n - shown} more links of web` });
    expect(!!more).toBe(n > shown);
    if (!more) return;
    await user.click(more);
    expect(group.getAllByRole('link')).toHaveLength(n);
    await user.click(group.getByRole('button', { name: 'Show fewer links of web' }));
    expect(group.getAllByRole('link')).toHaveLength(shown);
  });
});

describe('the way to the page', () => {
  // Invariant: the row opens its app's page by click, Enter and Space.
  it.each(['click', '{Enter}', ' '])('by "%s"', async (how) => {
    const { user } = await mount(web(), app({ id: 'api' }));
    const row = screen.getByRole('button', { name: says(/^web, /) });
    row.focus();
    await (how === 'click' ? user.click(row) : user.keyboard(how));
    expect(await screen.findByRole('article', { name: 'web' })).toBeTruthy();
    expect(new URLSearchParams(location.search).get('app')).toBe('web');
  });

  // Invariant: no other control of a row or group leads there.
  it('by nothing else', async () => {
    const { user } = await mount(web({ status: 'running', routes: links(6) }));
    const others = () => within(screen.getByRole('group', { name: /^web/ })).getAllByRole('button').filter((b) => b.dataset.row === undefined);
    expect(others()).toHaveLength(1);
    passHold();
    await user.click(others()[0]);
    for (const a of screen.getAllByRole('link')) await user.click(a);
    expect(location.search).toBe('');
  });
});
