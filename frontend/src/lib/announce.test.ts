import { expect, it } from 'vitest';
import { announcement } from './announce';
import { app, far, shared } from '@/test/fixtures';
import type { App } from './types';

const web = (over: Partial<App>) => [app({ id: 'web', ...over })];

// Invariant: each change is said once, with the reason where there is one.
it('says a start, up, slow and a crash, and why', () => {
  expect(announcement(web({}), web({ status: 'starting' }))).toBe('web is starting');
  expect(announcement(web({ status: 'starting' }), web({ status: 'ready' }))).toBe('web is running');
  expect(announcement(web({ status: 'starting' }), web({ status: 'unconfirmed', error: 'no answer' }))).toBe('web is slow: no answer');
  expect(announcement(web({ status: 'unconfirmed', error: 'no answer' }), web({ status: 'ready' }))).toBe('web is running');
});
// Invariant: a crash is said by its reason, never with the log behind it.
it('leaves out the log of a crash', () => {
  const said = announcement(web({ status: 'starting' }), web({ status: 'crashed', error: 'exited (code=1)\nsecret stack' }));
  expect(said).toContain('exited (code=1)');
  expect(said).not.toContain('secret stack');
});
// Invariant: silence for what did not change (the seconds, ready against running), a stop, and an app not listed before.
it('says nothing otherwise', () => {
  expect(announcement(web({ status: 'starting', startingForMs: 1000 }), web({ status: 'starting', startingForMs: 9000 }))).toBe('');
  expect(announcement(web({ status: 'ready' }), web({ status: 'running' }))).toBe('');
  expect(announcement(web({ status: 'running' }), web({ status: 'stopped' }))).toBe('');
  expect(announcement([], web({ status: 'running' }))).toBe('');
});
// Invariant: apps that change together are all said, a worktree told apart from its project.
it('says every app that changed', () => {
  const wt = (status: App['status']) => app({ id: 'web:k', name: 'web', isWorktree: true, branch: 'feat', status });
  const said = announcement([...web({}), wt('starting')], [...web({ status: 'starting' }), wt('running')]);
  expect(said).toBe('web is starting. web — feat is running');
});
// Invariant: where this device needs a link, being up is not enough: it says how the link goes, and once it works, that the app is up.
it('says how the link goes on a device that needs one', () => {
  const up = (here: Partial<App['here']>) => web({ status: 'running', here: far(here) });
  expect(announcement(web({ status: 'starting' }), up({ link: 'wait' }))).toBe('web is running: making link');
  expect(announcement(up({ link: 'wait' }), up({ link: 'yes' }))).toBe('web is running');
  expect(announcement(up({ link: 'wait' }), up({ link: 'yes', linkUnsure: true }))).toBe('web is running: link may not work yet');
  expect(announcement(up({ link: 'wait' }), up({ linkError: 'no answer\ndetails' }))).toBe('web has no link: no answer');
  expect(announcement(web({ status: 'starting' }), up({}))).toBe('web is running: not shared');
  expect(announcement(web({ status: 'starting' }), web({ status: 'running', here: far(), tunnel: shared('https://192.0.2.1:5001', { kind: 'lan' }) }))).toBe('web is running: network only');
});
// Invariant: an outdated app is said to be, in the row's word, before how its link goes.
it('says that an app is outdated, and its link', () => {
  const old = (over: Partial<App>) => web({ status: 'running', outOfDate: true, ...over });
  expect(announcement(web({ status: 'running' }), old({}))).toBe('web is running: older commit');
  expect(announcement(old({ here: far({ link: 'yes' }) }), old({ here: far({ link: 'wait' }) }))).toBe('web is running: older commit, making link');
});
