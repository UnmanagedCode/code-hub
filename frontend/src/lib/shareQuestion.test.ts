import { describe, expect, it } from 'vitest';
import { app, far, here, shared } from '@/test/fixtures';
import { choices, onTap, questionNotices, shareFacts } from './shareQuestion';
import type { App, FunnelPort, Here, ShareKind } from './types';

const PORTS: FunnelPort[] = [443, 8443, 10000].map((port) => ({ port, holder: null }));
const via = (mode: ShareKind) => ({ openVia: { mode } });
const without = (mode: ShareKind, forOthers = false) => ({ ways: here().ways.map((w) => (w.mode === mode ? { ...w, problem: 'It is off.', forOthers } : w)) });
const settings = (autoShare: { mode: ShareKind; funnelPort?: number }) => ({ settings: { ...app().settings, autoShare: { auth: true, ...autoShare } } });

describe('onTap', () => {
  const tap = (status: App['status'], h: Partial<Here>, over: Partial<App> = {}, ports = PORTS) => onTap(app({ id: 'web', status, here: far(h), ...over }), ports);
  // Invariant: a start is plain where the app then opens on this device without a new share.
  it('down, and opens here once up: a plain start', () => {
    expect(tap('stopped', { direct: 'yes', ...via('tunnel') })).toBe('start');
    expect(tap('crashed', { link: 'paused', ...via('tunnel') }, { tunnel: shared('https://s.example') })).toBe('start');
    expect(tap('stopped', {}, settings({ mode: 'tunnel' }))).toBe('start');
    expect(tap('stopped', {}, settings({ mode: 'tailscale', funnelPort: 443 }))).toBe('start');
  });
  // Invariant: an auto-share that can't give this device a link doesn't count.
  it('down, with an auto-share of no use here: asks', () => {
    expect(tap('stopped', without('lan'), settings({ mode: 'lan' }))).toBe('ask');
    expect(tap('stopped', {}, { ...settings({ mode: 'tunnel' }), isWorktree: true })).toBe('ask');
    const held = PORTS.map((p) => (p.port === 443 ? { ...p, holder: 'other' } : p));
    expect(tap('stopped', {}, settings({ mode: 'tailscale', funnelPort: 443 }), held)).toBe('ask');
  });
  // Invariant: a share that others may be using is never replaced without asking, a remembered way notwithstanding.
  it.each(['stopped', 'running'] as const)('%s, shared in a way that is of no use here: asks', (status) => {
    expect(tap(status, via('tunnel'), { tunnel: shared('https://192.0.2.1:5001', { kind: 'lan' }) })).toBe('ask');
  });
  // Invariant: a remembered way that works here is used without asking; one that doesn't is asked about.
  it.each(['stopped', 'running'] as const)('%s: the remembered way, or a question', (status) => {
    expect(tap(status, via('tunnel'))).toBe('reach');
    expect(tap(status, { ...via('tunnel'), ...without('tunnel') })).toBe('ask');
    expect(tap(status, {})).toBe('ask');
  });
  // Invariant: where only a running app can tell whether this device reaches it, it is started first.
  it('down, reach unknown: a plain start, unless a way is remembered', () => {
    expect(tap('stopped', { direct: 'unknown' })).toBe('start');
    expect(tap('stopped', { direct: 'unknown', ...via('tunnel') })).toBe('reach');
  });
});

describe('choices', () => {
  // Invariant: a way is off with its reason, but one that only this page can't use stays open for the project's other devices.
  it('says why a way is off, for now and for the project', () => {
    const problems = (about: 'now' | 'project', forOthers: boolean) =>
      Object.fromEntries(choices(without('lan', forOthers).ways, about).map((c) => [c.mode, c.problem]));
    expect(problems('now', true)).toStrictEqual({ tailscale: null, tunnel: null, lan: 'It is off.' });
    expect(problems('project', true)).toStrictEqual({ tailscale: null, tunnel: null, lan: null });
    expect(problems('project', false).lan).toBe('It is off.');
  });
  // Invariant: each way has its own name, and a line saying who can open it and whether its address lasts.
  it('titles each way by its name, with its line', () => {
    const titles = Object.fromEntries(choices(here().ways, 'now').map(({ mode, title, text }) => [mode, { title, text }]));
    expect(titles).toStrictEqual({
      tailscale: { title: 'Tailscale', text: 'Anyone with the link, same address each time' },
      tunnel: { title: 'Cloudflare', text: 'Anyone with the link, new address each time' },
      lan: { title: 'Lan', text: 'Devices on this network' },
    });
  });
});

describe('shareFacts', () => {
  const own = (port: number | null, over: Partial<App> = {}) => app({ settings: { ...app().settings, port }, ...over });
  const relay = (portFallback: boolean) => ({ state: 'up' as const, error: null, port: 3000, requestedPort: 3000, portFallback });
  // Invariant: a share says who can open it and whether its address comes back, by what the server does for its kind.
  it.each<[string, App, Parameters<typeof shareFacts>[1], RegExp, RegExp]>([
    ['Tailscale', own(null), { kind: 'tailscale' }, /^Anyone with the link$/, /^Same address each time on this Funnel port/],
    ['Cloudflare', own(null), { kind: 'tunnel' }, /^Anyone with the link$/, /^New address each time/],
    ['network, own port from Settings', own(3000), { kind: 'lan', proxyPort: 3000 }, /^Devices on this network$/, /^Same address .* while this computer keeps its network address/],
    ['network, own port from the manifest', own(null, { manifestPort: 3000 }), { kind: 'lan', proxyPort: 3000, relay: relay(false) }, /^Devices on this network$/, /^Same address/],
    ['network, another port', own(3000), { kind: 'lan', proxyPort: 4000 }, /^Devices on this network$/, /^New address each time/],
    ['network, no fixed port', own(null), { kind: 'lan', proxyPort: 4000 }, /^Devices on this network$/, /^New address each time/],
    ['network, own port busy on the host', own(3000), { kind: 'lan', proxyPort: 3000, relay: relay(true) }, /^Devices on this network$/, /^New address each time/],
    ['network, a worktree', own(3000, { isWorktree: true }), { kind: 'lan', proxyPort: 3000 }, /^Devices on this network$/, /^New address each time/],
  ])('%s', (_, of, share, who, address) => {
    const facts = shareFacts(of, share);
    expect(facts.who).toMatch(who);
    expect(facts.address).toMatch(address);
    expect(facts.link).toMatch(/until the share ends/);
  });
  // Invariant: with the login off it says that nobody is asked for one, and nothing of signing in.
  it('the login off', () => {
    const facts = shareFacts(own(null), { kind: 'lan', auth: false });
    expect(facts.who).toMatch(/^Anyone on this network, without a login/);
    expect(facts.link).toBeNull();
  });
});

describe('questionNotices', () => {
  const said = (h: Partial<Here>, over: Partial<App> = {}, reason?: string) => questionNotices(app({ name: 'web', here: far(h), ...over }), 'Web', reason);
  // Invariant: nothing is said where a choice changes nothing for anyone and the server gave no reason.
  it('nothing shared, nothing remembered: none', () => expect(said({})).toStrictEqual([]));
  // Invariant: a link that opens here by now is told as that: a choice isn't needed any more.
  it('a link that works by now: says so', () => {
    const tunnel = shared('https://s.example');
    const [notice, ...more] = said({ link: 'yes' }, { tunnel });
    expect(more).toStrictEqual([]);
    expect(notice).toContain('https://s.example');
    expect(notice).not.toBe(said({}, { tunnel })[0]);
  });
  // Invariant: a choice that ends a link names it, and one that replaces the project's answer says why that doesn't do.
  it('names the link that ends, and the answer that is replaced with its reason', () => {
    const tunnel = shared('https://192.0.2.1:5001', { kind: 'lan' });
    expect(said({}, { tunnel })).toStrictEqual([expect.stringContaining('https://192.0.2.1:5001')]);
    expect(said({ ...via('lan'), ...without('lan') })).toStrictEqual([expect.stringMatching(/^Web .*It is off\./)]);
    expect(said({ ...via('lan'), ...without('lan') }, { tunnel })).toHaveLength(2);
  });
  // Invariant: the server's own reason shows where the listing had none.
  it('gives the reason of the server', () => {
    for (const h of [{}, via('tailscale')]) expect(said(h, {}, 'No free port.')).toStrictEqual(['No free port.']);
  });
  // Invariant: why a choice was refused is told first, whatever else there is to say.
  it('a refusal beside other notices', () => {
    const busy = 'It is already starting, so your choice was not used.';
    const tunnel = shared('https://s.example');
    for (const [h, over] of [[{}, { tunnel }], [{ ...via('lan'), ...without('lan') }, {}]] as [Partial<Here>, Partial<App>][]) {
      expect(said(h, over, busy)).toStrictEqual([busy, ...said(h, over)]);
    }
  });
  // Invariant: a reason that a notice gives already isn't said twice.
  it('a reason that is told already', () => {
    const tunnel = shared('https://s.example');
    expect(said({}, { tunnel }, 'It already has a link: https://s.example')).toHaveLength(1);
    expect(said({ ...via('lan'), ...without('lan') }, {}, 'It is off.')).toHaveLength(1);
  });
});
