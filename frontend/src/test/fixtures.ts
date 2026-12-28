// App builders and a fetch stub for the component tests.
import { fireEvent } from '@testing-library/react';
import { vi } from 'vitest';
import { HOLD_MS } from '@/lib/hold';
import { scrollerOf } from '@/lib/scroller';
import type { App, AppsResponse, Here, ShareLink, Tunnel } from '@/lib/types';
import type { CcSession } from '@/lib/useSession';

export const app = (over: Partial<App> = {}): App => ({
  id: 'demo',
  project: over.id?.split(':')[0] ?? 'demo',
  name: over.id ?? 'demo',
  isWorktree: false,
  branch: null,
  status: 'stopped',
  startingForMs: over.status === 'starting' ? 0 : null,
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
  here: here(),
  ...over,
});

/** A device that reaches the app itself, with every way to share it open, unless `over` says otherwise. */
export const here = (over: Partial<Here> = {}): Here => ({
  direct: 'yes',
  link: 'no',
  linkUnsure: false,
  linkError: null,
  openVia: null,
  ways: (['tailscale', 'tunnel', 'lan'] as const).map((mode) => ({ mode, problem: null, forOthers: false })),
  ...over,
});
/** A device that doesn't. */
export const far = (over: Partial<Here> = {}): Here => here({ direct: 'no', ...over });

/** A share with a link for each path. */
export const shared = (url: string, over: Partial<Tunnel> = {}, ...paths: string[]): Tunnel => ({
  kind: 'tunnel', url, auth: true, username: 'hub', password: 'pw',
  links: (paths.length ? paths : ['/']).map((path) => link(url + (path === '/' ? '' : path), { path, openUrl: `${url}${path}?__hubauth=t` })), ...over,
});

/** A share's link for one route: plain (`openUrl` is the address) and QR-less unless `over` says otherwise. */
export const link = (url: string, over: Partial<ShareLink> = {}): ShareLink => ({
  name: 'Main', path: '/', urls: [url], openUrl: url, qrSvg: '', ...over,
});

export const listing = (apps: App[], over: Partial<AppsResponse> = {}): AppsResponse => ({
  cloudflaredAvailable: true,
  tailscaleAvailable: false,
  funnelPorts: [443, 8443, 10000].map((port) => ({ port, holder: null })),
  hubSettings: { bridgeFallback: true },
  environment: 'host',
  pins: [],
  bridgeCheckUrl: null,
  apps,
  ...over,
});

/** A `<project>:<key>` worktree, on the branch that code-conductor would give it. */
export const worktree = (id: string, over: Partial<App> = {}): App => {
  const [project, key] = id.split(':');
  return app({ id, project, name: project, isWorktree: true, branch: `code-conductor/${key}`, ...over });
};

/** Stands in for code-conductor's `pluginBridge.js`: `tell` is a message about the session that is open. `setup.ts` removes it after every test. */
export function fakeCc() {
  const told = new Set<() => void>();
  let session: CcSession | null | undefined;
  window.ccBridge = {
    get session() { return session; },
    onSession: (fn) => {
      told.add(fn);
      if (session !== undefined) fn();
      return () => { told.delete(fn); };
    },
  };
  return {
    tell: (next: CcSession | null) => { session = next; for (const fn of told) fn(); },
    /** How many listen. */
    listeners: () => told.size,
  };
}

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

/** Whether a control is off, by `disabled` or by `aria-disabled`, which keeps the focus. */
export const isOff = (el: HTMLElement) => (el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true';

const realNow = performance.now.bind(performance);
let skipped = 0;
let stoppedAt: number | null = null;
const setClock = () => { performance.now = () => (stoppedAt ?? realNow()) + skipped; };
/** Holds the clock of events still, so that a slow run can't pass the main button's hold by itself. */
export function stopClock() {
  stoppedAt = realNow();
  setClock();
}
/** Moves the clock of events past the main button's hold, without waiting for it: by more than the hold, as the sum of two fractions may round down. */
export function passHold() {
  skipped += HOLD_MS + 1;
  setClock();
}
/** Undoes both; `setup.ts` calls it after every test. */
export function restoreClock() {
  skipped = 0;
  stoppedAt = null;
  Reflect.deleteProperty(performance, 'now'); // the prototype's shows again
}

const BOX_AT = { left: 30, top: 60 };
const ROW = { width: 200, height: 100 };

export interface FakeRows {
  /** The viewport's height, and that of the page below the rows. */
  viewport?: number;
  below?: number;
  /** The height of the notices at the foot of the screen, while there are any. */
  foot?: number;
}

/**
 * Lays the rows of Reorder out, which happy-dom does not: one under the other, below and to the right of the page's
 * corner, under the search and the heading, each grip near the bottom right of its row. It honours the transform that floats a row, and scrolls the page
 * no further than its end and clear of its scroll padding, as a browser does: `scrollTo` and `scrolled` set and read the position. Undo with `vi.restoreAllMocks()`.
 */
export function fakeRows({ viewport = 768, below = 2000, foot = 0 }: FakeRows = {}) {
  let scroll = 0;
  const scroller = () => document.querySelector('[data-scroll]') ?? document.documentElement;
  const isRow = (el: Element): el is HTMLElement => el instanceof HTMLElement && el.dataset.pin !== undefined;
  const isBox = (el: Element) => [...el.children].some(isRow);
  // The value an unnamed animation holds; the named ones are glides.
  const held = (el: Element, property: string): string | undefined => {
    const animation = el.getAnimations().find((a) => !a.id);
    return animation && ((animation.effect as KeyframeEffect).getKeyframes()[0][property] as string | undefined);
  };
  const heightOf = (box: Element) => box.children.length * ROW.height;
  /** An element's box in the page, without its transform. */
  const boxOf = (el: Element) => {
    if (isBox(el)) return { ...BOX_AT, width: ROW.width, height: heightOf(el) };
    if (!isRow(el)) return { left: 0, top: 0, width: 0, height: 0 };
    return { ...ROW, left: BOX_AT.left, top: BOX_AT.top + [...el.parentElement!.children].indexOf(el) * ROW.height };
  };
  const position = () => {
    const box = document.querySelector('[data-pin]')?.parentElement;
    if (box) scroll = Math.max(0, Math.min(scroll, BOX_AT.top + heightOf(box) + below - viewport));
    return scroll;
  };
  const stub = (name: 'offsetTop' | 'offsetHeight', key: 'top' | 'height') =>
    vi.spyOn(HTMLElement.prototype, name, 'get').mockImplementation(function (this: HTMLElement) { return boxOf(this)[key]; });
  stub('offsetTop', 'top');
  stub('offsetHeight', 'height');
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.matches('[data-foot]')) return new DOMRect(0, viewport - foot, 400, foot);
    if (this.matches('[data-bar]')) return new DOMRect(0, -position(), 400, 30);
    if (this.matches('[data-still]')) return new DOMRect(0, 30 - position(), 400, 30);
    const row = this.closest('[data-pin-grip]') === this ? this.closest('[data-pin]') : null;
    const el = row ?? this;
    const box = boxOf(el);
    const y = Number((isRow(el) && held(el, 'transform')?.match(/-?[\d.]+(?:e-?\d+)?/)?.[0]) || 0);
    const top = box.top + y - position();
    return row ? new DOMRect(box.left + 130, top + box.height - 34, 24, 24) : new DOMRect(box.left, top, box.width, box.height);
  });
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(viewport);
  vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(function (this: Element) { return this === scroller() ? position() : 0; });
  vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (this: Element, y) { if (this === scroller()) { scroll = y; position(); } });
  vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function (this: HTMLElement) {
    const { top, bottom } = this.getBoundingClientRect();
    const end = viewport - parseFloat(held(scroller(), 'scrollPaddingBottom') ?? '0');
    if (top < 0 || bottom > end) scroll += top < 0 ? top : bottom - end;
    position();
  });
  // Two gaps in happy-dom: an animation does not take its `id` from the options, and a cancelled one's `finished` is
  // reported as an unhandled rejection, which the platform marks handled.
  const animate = Element.prototype.animate;
  vi.spyOn(Element.prototype, 'animate').mockImplementation(function (this: Element, ...args) {
    const animation = animate.apply(this, args);
    if (typeof args[1] === 'object') animation.id = args[1].id ?? '';
    animation.finished.catch(() => {});
    return animation;
  });
  return { scrollTo: (y: number) => { scroll = y; position(); }, scrolled: position };
}

/** Gives the window a width: from 900 px on, an app's page shows beside the list. `setup.ts` starts every test below that. */
export const setWidth = (width: number) => (window as unknown as { happyDOM: { setViewport(v: { width: number }): void } }).happyDOM.setViewport({ width });

/** The ids of the apps in the list, in the order on screen. */
export const rows = () => [...document.querySelectorAll<HTMLElement>('[data-row]')].map((el) => el.dataset.row);

/** For `name` of a role query: the computed name, without the space that is put between two elements and before a comma or colon. */
export const says = (text: string | RegExp) => (name: string) => {
  const said = name.replace(/\s+(?=[,:])/g, '').replace(/\s+/g, ' ').trim();
  return typeof text === 'string' ? said === text : text.test(said);
};

const CONTROLS = 'a, button, input, select';
const LINE = 50;
/** The width of a control, or of the first of several on a line. */
const WIDE = 300;

/** Where the page of an app begins beside the list, in px. */
const BESIDE = 400;

/**
 * Lays the list or a page out, or both side by side, which happy-dom does not: every control, alert and heading of a page on a line of its own, in document order,
 * but the controls of one parent side by side and a main button always at the right, and each `[data-still]` and `[data-part]` around its own. Each pane scrolls by
 * itself, and one column with the window. It honours the height that an animation holds, and scrolls no further than the end. Undo with `vi.restoreAllMocks()`.
 */
export function fakeList({ viewport = 400 } = {}) {
  const scrolls = new Map<Element, number>();
  // Kept until the page changes, since every box that is asked for needs them all.
  let known = new Map<Element, ReturnType<typeof lay>>();
  const changes = new MutationObserver(() => { known = new Map(); });
  changes.observe(document, { subtree: true, childList: true, attributes: true });
  const layout = (scroller: Element) => {
    if (changes.takeRecords().length) known = new Map();
    const { boxes, end, rooms } = known.get(scroller) ?? lay(scroller);
    known.set(scroller, { boxes, end, rooms });
    const held = rooms.flatMap((el) => el.getAnimations())
      .map((a) => parseFloat(String((a.effect as KeyframeEffect).getKeyframes()[0].height ?? '0')));
    return { boxes, height: end + Math.max(0, ...held) };
  };
  const lay = (scroller: Element) => {
    const boxes = new Map<Element, { left: number; top: number; width: number; height: number }>();
    const x = scroller.matches('[data-pane=page]') ? BESIDE : 0;
    const all = (selector: string) => [...document.querySelectorAll(selector.split(', ').map((s) => `main ${s}`).join(', '))].filter((el) => scrollerOf(el) === scroller);
    let last: Element | null = null;
    let end = 0;
    for (const el of all(`${CONTROLS}, [role=alert], article h1, section[data-part] h2`)) {
      if (el.parentElement?.closest(CONTROLS)) continue;
      const beside = last && last.parentElement === el.parentElement ? boxes.get(last)! : null;
      const box = beside ? { left: beside.left + beside.width, top: beside.top, width: 88, height: LINE } : { left: x, top: end, width: WIDE, height: LINE };
      if (!beside && el.matches('[data-main]')) Object.assign(box, { left: x + WIDE, width: 88 });
      boxes.set(el, box);
      end = Math.max(end, box.top + LINE);
      last = el;
    }
    for (const el of all('[data-still], [data-bar], [data-part]')) {
      const own = [...boxes].filter(([c]) => el.contains(c)).map(([, b]) => b);
      if (own.length) boxes.set(el, { left: x, top: own[0].top, width: WIDE + 88, height: Math.max(...own.map((b) => b.top + b.height)) - own[0].top });
    }
    return { boxes, end, rooms: all('[aria-hidden]') };
  };
  const scrollers = () => { const panes = [...document.querySelectorAll('[data-scroll]')]; return panes.length ? panes : [document.documentElement]; };
  const position = (scroller: Element) => {
    if (!scrollers().includes(scroller)) return 0;
    const at = Math.max(0, Math.min(scrolls.get(scroller) ?? 0, layout(scroller).height - viewport));
    scrolls.set(scroller, at);
    return at;
  };
  const boxOf = (el: Element) => {
    const b = layout(scrollerOf(el)).boxes.get(el);
    return b ? new DOMRect(b.left, b.top - position(scrollerOf(el)), b.width, b.height) : new DOMRect(0, 0, 0, 0);
  };
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) { return boxOf(this); });
  const at = (x: number, y: number) => {
    const hit = scrollers().flatMap((s) => [...layout(s).boxes.keys()]).filter((el) => { const b = boxOf(el); return x >= b.left && x < b.right && y >= b.top && y < b.bottom; });
    return hit.find((el) => el.matches(CONTROLS)) ?? hit[0] ?? document.body;
  };
  document.elementFromPoint = at;
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(viewport);
  vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(function (this: Element) { return position(this); });
  vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (this: Element, y) { scrolls.set(this, y); position(this); });
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) { return scrollers().includes(this) ? Math.max(viewport, layout(this).height) : 0; });
  return {
    /** The element at a point of the viewport, as a pointer finds it. */
    at,
    /** The middle of an element. */
    middle: (el: Element) => { const b = boxOf(el); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; },
    top: (el: Element) => boxOf(el).top,
    /** A finger's press and release at a point, and their click. */
    tap: (x: number, y: number) => {
      const el = at(x, y);
      const where = { clientX: x, clientY: y, pointerId: 1 };
      fireEvent.pointerDown(el, { ...where, buttons: 1 });
      fireEvent.pointerUp(el, where);
      fireEvent.click(el, { ...where, detail: 1 });
      return el;
    },
  };
}
