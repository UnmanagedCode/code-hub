import test from 'node:test';
import assert from 'node:assert/strict';
import { shareLinks } from '../src/shareLinks.js';

const routes = [
  { name: 'Main', path: '/' },
  { name: 'Read only', path: '/present?mode=readonly' },
  { name: 'Editor', path: '/#/edit' },
  { name: 'Deep', path: '/e?x=1#/top?y' },
];

test('one link per route, in order, with the token in the query and before any fragment', () => {
  const links = shareLinks({ bases: ['https://h.example'], token: 'T', routes });
  assert.deepEqual(links.map((l) => [l.name, l.path, l.openUrl]), [
    ['Main', '/', 'https://h.example?__hubauth=T'],
    ['Read only', '/present?mode=readonly', 'https://h.example/present?mode=readonly&__hubauth=T'],
    ['Editor', '/#/edit', 'https://h.example/?__hubauth=T#/edit'],
    ['Deep', '/e?x=1#/top?y', 'https://h.example/e?x=1&__hubauth=T#/top?y'],
  ]);
});

test('every base address carries the route path, and the link handed out is the primary', () => {
  const [link] = shareLinks({ bases: ['http://192.0.2.1:5', 'http://198.51.100.1:5'], token: 'T', routes: [{ name: 'App', path: '/app/' }] });
  assert.deepEqual(link.urls, ['http://192.0.2.1:5/app/', 'http://198.51.100.1:5/app/']);
  assert.equal(link.openUrl, 'http://192.0.2.1:5/app/?__hubauth=T');
});

test('without a token the link handed out is the plain primary address', () => {
  const links = shareLinks({ bases: ['http://192.0.2.1:5'], token: null, routes });
  assert.deepEqual(links.map((l) => l.openUrl), links.map((l) => l.urls[0]));
  assert.equal(links[2].openUrl, 'http://192.0.2.1:5/#/edit');
});
