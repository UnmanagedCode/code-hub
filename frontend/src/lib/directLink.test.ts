import { afterEach, describe, expect, it, vi } from 'vitest';
import { shared } from '@/test/fixtures';
import { directLinkUrl, openTarget, parseDirectLink, sharedTarget, takeAutoStart } from './directLink';

afterEach(() => { vi.restoreAllMocks(); document.head.replaceChildren(); });

describe('direct links', () => {
  // Invariant: a link built for an app and a route reads back as the same two, wherever the hub is mounted.
  it.each(['http://127.0.0.1:4000/', 'https://cc.example/plugins/code-hub/', 'https://cc.example/p/plugins/code-hub/?open=old&route=%2F#x', 'http://127.0.0.1:4000/index.html'])('round-trips from %s', (page) => {
    for (const [app, route] of [['web', '/'], ['web:feat-1', '/edit?mode=read only&x=1+2#top'], ['naïve & co', '/a%20b']]) {
      const url = new URL(directLinkUrl(page, app, route));
      expect(url.origin + url.pathname).toBe(new URL('./', page).href);
      expect(parseDirectLink(url.search)).toStrictEqual({ app, route });
    }
  });
  // Invariant: the route is optional; a URL that names no app is not a direct link.
  it('parse: no route, and no app', () => {
    expect(parseDirectLink('?open=web')).toStrictEqual({ app: 'web', route: null });
    for (const search of ['', '?open=', '?route=/', '?opened=web']) expect(parseDirectLink(search), search).toBe(null);
  });
});

describe('openTarget', () => {
  const route = (...urls: string[]) => ({ name: 'Main', path: '/', urls });
  const URLS = ['http://127.0.0.1:5000/', 'http://192.0.2.1:5000/', 'http://192.0.2.2:5000/'];
  // Invariant: a page on loopback takes the route's first address, whichever host that is.
  it('on loopback: the first address', () => {
    for (const host of ['localhost', 'hub.localhost', '127.0.0.1', '127.1.2.3', '[::1]']) {
      expect(openTarget(route(...URLS), host), host).toBe(URLS[0]);
      expect(openTarget(route('http://172.17.0.2:5000/', URLS[0]), host), host).toBe('http://172.17.0.2:5000/');
    }
  });
  // Invariant: elsewhere only an address on the page's own host counts as reachable.
  it('elsewhere: the address with the page\'s host name, or none', () => {
    expect(openTarget(route(...URLS), '192.0.2.2')).toBe(URLS[2]);
    for (const host of ['cc.example', '127.0.0.1.example', 'localhost.example']) expect(openTarget(route(...URLS), host), host).toBe(null);
  });
  // Invariant: only an absolute http(s) address is ever a target.
  it('refuses other schemes', () => {
    for (const url of ['javascript:alert(1)', '//evil.example/', '/x', 'data:text/html,x']) {
      expect(openTarget(route(url), 'localhost'), url).toBe(null);
      expect(openTarget(route(url), 'evil.example'), url).toBe(null);
    }
    expect(openTarget(route(), 'localhost')).toBe(null);
  });
});

// Invariant: a LAN share opens at the address the page itself is at, whichever of its addresses the link names; a public link stays as it is.
it('sharedTarget: the page\'s own address of a LAN share', () => {
  const route = { name: 'Main', path: '/edit', urls: [] };
  const lan = shared('https://192.0.2.1:5001', { kind: 'lan', urls: ['https://192.0.2.1:5001', 'https://192.0.2.2:5001'] }, '/', '/edit');
  expect(sharedTarget(lan, route, '192.0.2.2')).toBe('https://192.0.2.2:5001/edit?__hubauth=t');
  expect(sharedTarget(lan, route, '192.0.2.1')).toBe('https://192.0.2.1:5001/edit?__hubauth=t');
  expect(sharedTarget(shared('https://s.example', {}, '/edit'), route, '192.0.2.2')).toBe('https://s.example/edit?__hubauth=t');
  expect(sharedTarget(null, route, '192.0.2.2')).toBe(null);
});

describe('takeAutoStart', () => {
  const load = (content: string | null, type: string) => {
    if (content !== null) {
      const meta = document.createElement('meta');
      meta.name = 'code-hub-auto-start';
      meta.content = content;
      document.head.append(meta);
    }
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ type } as unknown as PerformanceEntry]);
  };
  // Invariant: at most one yes per load, and only on a fresh navigation the server vouched for.
  it('is true once', () => {
    load('yes', 'navigate');
    expect(takeAutoStart()).toBe(true);
    expect(takeAutoStart()).toBe(false);
  });
  it.each([['yes', 'reload'], ['yes', 'back_forward'], ['yes', 'prerender'], [null, 'navigate'], ['no', 'navigate']])('meta %s, a %s load: false', (content, type) => {
    load(content, type);
    expect(takeAutoStart()).toBe(false);
  });
});
