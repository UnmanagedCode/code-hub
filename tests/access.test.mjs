// Pins which device is told that it can open an app, and through what: the pure
// rules of src/access.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { directAccess, funnelPortOrder, linkAccess, NOT_THIS_NETWORK, pageHostOf, shareWays } from '../src/access.js';

const OWN = '192.0.2.7';
const direct = (facts) => directAccess({
  pageHost: 'localhost', alwaysOn: false, up: true, ownShare: false, ownIps: [OWN], env: 'host',
  mirrored: false, bridged: false, canCheck: true, bridgeOnly: false, connects: async () => { throw new Error('not to be asked'); }, ...facts,
});

// Invariant: each kind of page address and setup gets its own verdict, and only an own address is connected to.
test('whether a device reaches the app itself, per page address and setup', async () => {
  const container = { env: 'container', bridgeOnly: true };
  const table = [
    ['localhost, plain host', {}, 'yes'],
    ['[::1], plain host', { pageHost: '[::1]' }, 'yes'],
    ['localhost, WSL without the bridge fallback', { env: 'wsl', bridgeOnly: true }, 'yes'],
    ['localhost, host-network container', { env: 'container' }, 'yes'],
    ['localhost, container, mirrored', { ...container, mirrored: true, bridged: true }, 'yes'],
    ['localhost, container, bridge address', { ...container, bridged: true }, 'check'],
    ['localhost, WSL, bridge address', { env: 'wsl', bridgeOnly: true, bridged: true }, 'check'],
    ['localhost, container, bridge address, no check listening', { ...container, bridged: true, canCheck: false }, 'no'],
    ['localhost, bridge-only container, neither', container, 'no'],
    ['own IP, the app listens there', { pageHost: OWN, connects: async (ip) => ip === OWN }, 'yes'],
    ['own IP, app on localhost only', { pageHost: OWN, connects: async () => false }, 'no'],
    ['own IP, the port is held by the app\'s own LAN share', { pageHost: OWN, ownShare: true }, 'no'],
    ['own IP, stopped', { pageHost: OWN, up: false }, 'unknown'],
    ['own IP that is a loopback alias', { pageHost: '127.0.0.2', ownIps: ['127.0.0.2'], connects: async () => false }, 'no'],
    ['a tailnet or tunnel name', { pageHost: 'box.tail.ts.net' }, 'no'],
    ['another machine\'s LAN address', { pageHost: '192.0.2.99' }, 'no'],
    ['a machine name', { pageHost: 'mybox' }, 'no'],
    ['no Host at all', { pageHost: null }, 'no'],
    ['stopped, localhost, plain host', { up: false }, 'yes'],
    ['stopped, localhost, container, bridge address', { ...container, up: false, bridged: true }, 'check'],
    ['always on, any page', { alwaysOn: true, pageHost: 'box.tail.ts.net' }, 'yes'],
  ];
  for (const [label, facts, want] of table) assert.equal(await direct(facts), want, label);
});

// Invariant: the page's host comes from Host without its port, and an unusable header names none.
test('the page\'s host from the Host header', () => {
  assert.equal(pageHostOf('Box.Example:7000'), 'box.example');
  assert.equal(pageHostOf('[::1]:7000'), '[::1]');
  assert.equal(pageHostOf(''), null);
  assert.equal(pageHostOf('a b'), null);
});

// Invariant: a public link opens anywhere, a cloudflared one once its check is over, whatever that found, a network one
// only at its own addresses, and none while the app is down.
test('what a link is to a device', () => {
  const link = (facts) => linkAccess({ tunnel: null, pageHost: 'far.example', making: false, serving: true, checked: null, ...facts });
  const lan = { kind: 'lan', urls: ['https://192.0.2.7:5000', 'https://192.0.2.8:5000'] };
  const table = [
    ['none', {}, 'no'],
    ['being made', { making: true }, 'wait'],
    ['being replaced', { making: true, tunnel: lan }, 'wait'],
    ['tailscale', { tunnel: { kind: 'tailscale' } }, 'yes'],
    ['cloudflared, being checked', { tunnel: { kind: 'tunnel' }, checked: 'wait' }, 'wait'],
    ['cloudflared, answered', { tunnel: { kind: 'tunnel' }, checked: 'works' }, 'yes'],
    ['cloudflared, no answer', { tunnel: { kind: 'tunnel' }, checked: 'failed' }, 'yes'],
    ['network, elsewhere', { tunnel: lan }, 'no'],
    ['network, at its second address', { tunnel: lan, pageHost: '192.0.2.8' }, 'yes'],
    ['public, app down', { tunnel: { kind: 'tailscale' }, serving: false }, 'paused'],
    ['network, elsewhere, app down', { tunnel: lan, serving: false }, 'no'],
  ];
  for (const [label, facts, want] of table) assert.equal(link(facts), want, label);
});

// Invariant: a way that can't work now carries its reason, and only one that fails for this page alone is left to choose for others.
test('the ways to share, with what is in their way', () => {
  const ways = (facts) => Object.fromEntries(shareWays({
    pageHost: OWN, tailscale: true, cloudflared: true, freePorts: [443], lanIps: [OWN], lanInternal: false, env: 'host', ...facts,
  }).map((w) => [w.mode, w]));
  for (const w of Object.values(ways({}))) assert.equal(w.problem, null, w.mode);
  assert.ok(ways({ tailscale: false }).tailscale.problem);
  assert.ok(ways({ freePorts: [] }).tailscale.problem);
  assert.ok(ways({ cloudflared: false }).tunnel.problem);
  assert.deepEqual(ways({ pageHost: 'far.example' }).lan, { mode: 'lan', problem: NOT_THIS_NETWORK, forOthers: true });
  const never = ways({ pageHost: 'far.example', lanInternal: true, env: 'container' }).lan;
  assert.ok(never.problem && never.problem !== NOT_THIS_NETWORK);
  assert.equal(never.forOthers, false);
});

// Invariant: the project's own Funnel port is its main checkout's first choice and a worktree's last, and a taken one is never tried.
test('the order in which Funnel ports are tried', () => {
  assert.deepEqual(funnelPortOrder([443, 8443, 10000], 8443, false), [8443, 443, 10000]);
  assert.deepEqual(funnelPortOrder([443, 8443, 10000], 8443, true), [443, 10000, 8443]);
  assert.deepEqual(funnelPortOrder([443, 10000], 8443, false), [443, 10000]);
  assert.deepEqual(funnelPortOrder([443, 8443], undefined, false), [443, 8443]);
});
