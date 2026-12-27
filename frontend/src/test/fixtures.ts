// App builders and a fetch stub for the component tests.
import { vi } from 'vitest';
import type { App, AppsResponse } from '@/lib/types';

export const app = (over: Partial<App> = {}): App => ({
  id: 'demo',
  project: over.id?.split(':')[0] ?? 'demo',
  name: over.id ?? 'demo',
  isWorktree: false,
  branch: null,
  status: 'stopped',
  currentSha: null,
  lastCommitAt: null,
  outOfDate: false,
  sourceMissing: false,
  routes: [],
  settings: { username: null, hasPassword: false, autoStart: false, autoShare: null, port: null },
  manifestPort: null,
  source: 'manifest',
  autoShareStatus: null,
  autoShareError: null,
  autoStartError: null,
  tunnel: null,
  error: null,
  manifestError: null,
  alwaysOn: false,
  ...over,
});

export const listing = (apps: App[], over: Partial<AppsResponse> = {}): AppsResponse => ({
  cloudflaredAvailable: true,
  tailscaleAvailable: false,
  funnelPorts: [443, 8443, 10000].map((port) => ({ port, holder: null })),
  hubSettings: { bridgeFallback: true },
  environment: 'host',
  pins: [],
  apps,
  ...over,
});

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export interface Call {
  method: string;
  url: string;
  body: unknown;
}
type Reply = unknown | ((call: Call) => Response | Promise<Response>);

/**
 * Stub fetch: `routes` maps `"<METHOD> <url>"` to a JSON body or a Response factory; unmatched → 404.
 * Returns every call made, with its parsed JSON body.
 */
export function stubFetch(routes: Record<string, Reply>) {
  const calls: Call[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = { method: init?.method ?? 'GET', url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    const reply = routes[`${call.method} ${call.url}`];
    if (reply === undefined) return json({ error: `no stub for ${call.method} ${call.url}` }, 404);
    return typeof reply === 'function' ? (reply as (c: Call) => Response)(call) : json(reply);
  });
  vi.stubGlobal('fetch', fn);
  return { fn, calls, routes };
}

/**
 * Lays the card grid out, which happy-dom does not: `columns` equal columns 200 px wide with `gap` between cards, the
 * grid's top left at the viewport's, and each card as tall as `cardHeight` gives for its id. Undo with
 * `vi.restoreAllMocks()`.
 */
export function fakeGrid({ columns, cardHeight = () => 100, gap = 10 }: { columns: number; cardHeight?: (id: string) => number; gap?: number }) {
  const width = 200;
  const inGrid = (el: Element): el is HTMLElement =>
    el instanceof HTMLElement && el.dataset.card !== undefined && !el.parentElement?.closest('[data-card]');
  const boxOf = (el: Element) => {
    if (!inGrid(el)) return { x: 0, y: 0, width: 0, height: 0 };
    const cards = [...el.parentElement!.children].filter(inGrid);
    const cell = cards.indexOf(el);
    const heights = cards.map((c) => cardHeight(c.dataset.card!));
    let y = 0;
    for (let row = 0; row < Math.floor(cell / columns); row++) y += Math.max(...heights.slice(row * columns, (row + 1) * columns)) + gap;
    return { x: (cell % columns) * (width + gap), y, width, height: heights[cell] };
  };
  vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) { return boxOf(this).x; });
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) { return boxOf(this).y; });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return boxOf(this).height; });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const b = boxOf(this);
    return new DOMRect(b.x, b.y, b.width, b.height);
  });
  // happy-dom reports a cancelled animation's `finished` as an unhandled rejection; the platform marks it handled.
  const animate = Element.prototype.animate;
  vi.spyOn(Element.prototype, 'animate').mockImplementation(function (this: Element, ...args) {
    const animation = animate.apply(this, args);
    animation.finished.catch(() => {});
    return animation;
  });
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
    const style = real(el, pseudo);
    if (![...el.children].some(inGrid)) return style;
    const own: Record<string, string> = { gridTemplateColumns: Array(columns).fill(`${width}px`).join(' '), columnGap: `${gap}px`, rowGap: `${gap}px` };
    return new Proxy(style, { get: (s, k) => own[k as string] ?? Reflect.get(s, k) });
  });
}
