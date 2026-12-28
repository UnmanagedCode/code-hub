import { expect, it } from 'vitest';
import { liesOverList, OVER_LIST, placeUrl, readPlace, REORDER } from './place';

// Invariant: a direct link wins, then an app's page, then Reorder, which only history.state knows; else it is the list.
it('readPlace', () => {
  expect(readPlace('?open=web&route=%2Fedit&app=api', REORDER)).toStrictEqual({ kind: 'link', link: { app: 'web', route: '/edit' } });
  expect(readPlace('?app=web%3Ak', REORDER)).toStrictEqual({ kind: 'app', id: 'web:k' });
  expect(readPlace('', { ...OVER_LIST, ...REORDER })).toStrictEqual({ kind: 'reorder' });
  for (const [search, state] of [['', null], ['?app=', null], ['?x=1', 'text'], ['', { other: 1 }], ['', OVER_LIST]] as const) {
    expect(readPlace(search, state), search).toStrictEqual({ kind: 'list' });
  }
});

// Invariant: cc's address of a worktree's menu item reads as the page of that worktree's app; code-hub's own parameters win, and without both names it is the list.
it('readPlace: a menu item of cc', () => {
  const menu = 'ccProject=my+web&ccWorktree=fix%26go';
  expect(readPlace(`?${menu}`, null)).toStrictEqual({ kind: 'app', id: 'my web:fix&go' });
  expect(readPlace(`?${menu}&app=api`, null)).toStrictEqual({ kind: 'app', id: 'api' });
  expect(readPlace(`?${menu}&open=api`, null)).toMatchObject({ kind: 'link', link: { app: 'api' } });
  for (const search of ['?ccProject=web', '?ccWorktree=k', '?ccProject=web&ccWorktree=', '?ccProject=&ccWorktree=k']) {
    expect(readPlace(search, null), search).toStrictEqual({ kind: 'list' });
  }
});

// Invariant: an app's page has an address that reads back as that page; the list and Reorder have the bare one.
it('placeUrl', () => {
  expect(placeUrl('/plugins/code-hub/', { kind: 'app', id: 'a b:k&x' })).toBe('/plugins/code-hub/?app=a+b%3Ak%26x');
  expect(readPlace(new URL(placeUrl('/', { kind: 'app', id: 'a b:k&x' }), 'http://h').search, null)).toStrictEqual({ kind: 'app', id: 'a b:k&x' });
  for (const kind of ['list', 'reorder'] as const) expect(placeUrl('/x/', { kind })).toBe('/x/');
});

// Invariant: only an entry marked so is known to lie over the list; any other state, of whatever shape, is not.
it('liesOverList', () => {
  expect(liesOverList({ ...OVER_LIST, ...REORDER })).toBe(true);
  for (const state of [null, undefined, 'x', 1, {}, REORDER]) expect(liesOverList(state)).toBe(false);
});
