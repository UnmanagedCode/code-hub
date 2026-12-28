import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FEEDBACK_MS } from './CopyButton';
import { App } from '@/App';
import { parseDirectLink } from '@/lib/directLink';
import { PASSWORD_MASK, pausedNotice } from '@/lib/shareState';
import type { App as AppT, HubEnvironment, RelayInfo, Tunnel } from '@/lib/types';
import { app, here, isOff, json, link, listing, passHold, says, shared, stubFetch } from '@/test/fixtures';

const EVIL_HTML = '<img src=x onerror="alert(1)">';
const EVIL_SCRIPT = '<script>alert(1)</script>';
const QR = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1" onload="alert(1)"><path d="M0 0h1v1H0z"/></svg>';

/** The page of `a`, once its listing is in. */
async function renderPage(a: AppT, others: AppT[] = [], environment: HubEnvironment = 'host') {
  history.replaceState(null, '', `${location.pathname}?${new URLSearchParams({ app: a.id })}`);
  stubFetch({ 'GET api/apps': listing([a, ...others], { environment }) });
  const page = render(<App />);
  await screen.findByRole('article', { name: /./ });
  return page;
}

const pageOf = (name: string) => screen.getByRole('article', { name });
/** The links that lead away from code-hub: all but the direct links. */
const otherLinks = (el: Element) => [...el.querySelectorAll('a')].filter((a) => !a.href.startsWith(`${location.origin}/?open=`));

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('content renders as text', () => {
  // Invariant: a hostile app name, crash output or route name shows as its text and creates no element.
  it('a hostile name, error and route name render as text, never markup', async () => {
    const { container } = await renderPage(app({
      id: 'evil', name: EVIL_HTML, status: 'crashed', error: `exited\n${EVIL_SCRIPT}`,
      routes: [
        { name: EVIL_HTML, path: '/', urls: ['http://127.0.0.1:5000/'] },
        { name: EVIL_SCRIPT, path: '/x', urls: ['http://127.0.0.1:5000/x'] },
      ],
    }));
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(screen.getByRole('heading', { name: EVIL_HTML })).toBeTruthy();
    expect(screen.getByText(EVIL_SCRIPT, { selector: 'pre' })).toBeTruthy();
    expect(screen.getByText(EVIL_SCRIPT, { selector: 'span' })).toBeTruthy();
  });

  // Invariant: a URL from data that is not absolute http(s) is shown as text and never becomes a link,
  // and no Open link carries it.
  it('javascript: and data: route and share URLs render as text, not links', async () => {
    const js = 'javascript:alert(1)';
    const data = 'data:text/html,<script>alert(2)</script>';
    const { container } = await renderPage(app({
      id: 'x', status: 'running',
      routes: [{ name: 'Main', path: '/', urls: [js, data] }],
      tunnel: { kind: 'lan', url: js, urls: [js, data], auth: false, links: [link(js, { urls: [js, data], openUrl: data })] },
    }));
    expect(otherLinks(container)).toHaveLength(0);
    expect(screen.getAllByText(js)).toHaveLength(1);
    expect(screen.getAllByText(data)).toHaveLength(1);
    expect(screen.queryByRole('link', { name: /open/i })).toBeNull();
  });

  // Invariant: every link opens in a new tab with no opener and no referrer.
  it('external links get target=_blank and rel="noopener noreferrer"', async () => {
    const { container } = await renderPage(app({
      id: 'web', status: 'ready',
      routes: [{ name: 'Main', path: '/', urls: ['http://127.0.0.1:5000/', 'http://192.0.2.1:5000/'] }],
      tunnel: { kind: 'lan', url: 'http://192.0.2.1:6000/', auth: false, links: [link('http://192.0.2.1:6000/', { urls: ['http://192.0.2.1:6000/', 'http://198.51.100.1:6000/'] })] },
    }));
    const links = [...container.querySelectorAll('a')];
    expect(links.length).toBeGreaterThanOrEqual(4);
    for (const a of links) {
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    }
  });
});

describe('route URLs', () => {
  const routes = [{ name: 'Main', path: '/', urls: ['http://172.17.0.2:5000/', 'http://10.0.0.5:5000/'] }];
  // Invariant: the page shows one address, the one that its Open leads to, and what several links have in common only once; the machine's others, which nobody has tried, it leaves out.
  it('the address that opens here, and no other', async () => {
    await renderPage(app({ id: 'web', status: 'ready', routes }));
    const opens = screen.getByRole('link', { name: 'Open' }).getAttribute('href');
    expect(opens).toBe('http://172.17.0.2:5000/');
    const addresses = (el: HTMLElement) => el.textContent!.match(/http:\/\/[\d.:]+/g);
    expect(addresses(pageOf('web'))).toStrictEqual(['http://172.17.0.2:5000']);
    cleanup();
    await renderPage(app({ id: 'web', status: 'ready', routes: [...routes, { name: 'Editor', path: '/edit', urls: ['http://172.17.0.2:5000/edit', 'http://10.0.0.5:5000/edit'] }] }));
    expect(addresses(pageOf('web'))).toStrictEqual(['http://172.17.0.2:5000']);
  });
  // Invariant: a device that doesn't reach the app itself, or may not, is given none of its addresses.
  it.each(['no', 'unknown', 'check'] as const)('none where the app is reached directly: %s', async (direct) => {
    const { container } = await renderPage(app({ id: 'web', status: 'ready', routes, tunnel: shared('https://s.example'), here: here({ direct, link: 'yes' }) }));
    expect(container.textContent).not.toMatch(/172\.17\.0\.2|10\.0\.0\.5/);
  });
  // Invariant: while the app is shared each route hands out its own link of the share, by a button that names the route; without a share, or with a link that is refused, there is none.
  it('Copy share link per route', async () => {
    const user = userEvent.setup();
    const two = [{ name: 'Main', path: '/', urls: ['http://127.0.0.1:5000/'] }, { name: 'Editor', path: '/edit', urls: ['http://127.0.0.1:5000/edit'] }];
    const tunnel = shared('https://s.example', {}, '/', '/edit');
    const { unmount } = await renderPage(app({ id: 'web', status: 'running', routes: two, tunnel }));
    for (const [i, name] of ['Main', 'Editor'].entries()) {
      await user.click(screen.getByRole('button', { name: `Copy share link to ${name}` }));
      expect(await navigator.clipboard.readText()).toBe(tunnel.links[i].openUrl);
    }
    unmount();
    const none = async (over: Partial<AppT>) => {
      const page = await renderPage(app({ id: 'web', status: 'running', routes: two, ...over }));
      expect(screen.queryByRole('button', { name: /^Copy share link to/ })).toBeNull();
      page.unmount();
    };
    await none({});
    await none({ tunnel: { ...tunnel, links: tunnel.links.map((l) => ({ ...l, openUrl: 'javascript:alert(1)' })) } });
  });
});

it('gives no address of an app that is down, which would lead nowhere', async () => {
  const { container } = await renderPage(app({ status: 'crashed', error: 'exited with code 1', routes: [{ name: 'web', path: '/', urls: ['http://localhost:41051/'] }] }));
  expect(otherLinks(container)).toHaveLength(0);
});

describe('direct links', () => {
  // Invariant: each route has its own direct link, in a new tab, and a Copy for the same address. Those of several routes are
  // folded away until they are asked for, and stay unfolded through a visit to the list.
  it('one per route, with a Copy', async () => {
    const user = userEvent.setup();
    const routes = [{ name: 'Main', path: '/', urls: ['http://127.0.0.1:5000/'] }, { name: 'Editor', path: '/edit?a=1&b=x y', urls: ['http://127.0.0.1:5000/edit?a=1&b=x%20y'] }];
    await renderPage(app({ id: 'web:feat', name: 'web', isWorktree: true, branch: 'feat', status: 'running', routes }));
    expect(screen.queryByRole('link', { name: /^Direct link/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Direct links' }));
    await user.click(screen.getByRole('button', { name: 'Back to list' }));
    await user.click(await screen.findByRole('button', { name: says(/^feat, /) }));
    for (const r of routes) {
      const a = screen.getByRole('link', { name: `Direct link to ${r.name}` }) as HTMLAnchorElement;
      expect(parseDirectLink(new URL(a.href).search)).toStrictEqual({ app: 'web:feat', route: r.path });
      expect(a.target).toBe('_blank');
      await user.click(screen.getByRole('button', { name: `Copy direct link to ${r.name}` }));
      expect(await navigator.clipboard.readText()).toBe(a.href);
    }
  });
  // Invariant: a direct link leads to the hub the page is on, under any mount.
  it('under a mount: the hub\'s own address', async () => {
    history.replaceState(null, '', '/plugins/code-hub/');
    try {
      await renderPage(app({ id: 'web', status: 'running', routes: [{ name: 'Main', path: '/', urls: ['http://127.0.0.1:5000/'] }] }));
      const url = new URL((screen.getByRole('link', { name: 'Direct link' }) as HTMLAnchorElement).href);
      expect(url.origin + url.pathname).toBe(`${location.origin}/plugins/code-hub/`);
    } finally {
      history.replaceState(null, '', '/');
    }
  });
});

describe('share panel', () => {
  const web = (over: Partial<AppT> = {}) => app({
    id: 'web', status: 'running',
    tunnel: { kind: 'tunnel', url: 'https://x.trycloudflare.com', auth: true, username: 'hub', password: 'real-pass', passwordIsDefault: true, links: [link('https://x.trycloudflare.com', { openUrl: 'https://x.trycloudflare.com/?__hubauth=T', qrSvg: QR })] },
    ...over,
  });

  // Invariant: the QR is an <img> of a data: SVG, so the server's markup never enters the DOM (no live svg[onload]).
  it('the QR is a data: image, and no svg[onload] reaches the DOM', async () => {
    const { container } = await renderPage(web());
    const img = screen.getByRole('button', { name: 'Enlarge QR code' }).querySelector('img')!;
    expect(img.getAttribute('src')).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
    expect(document.querySelector('svg[onload]')).toBeNull();
    expect(container.innerHTML).not.toContain('onload="alert(1)"');
  });

  // Invariant: the QR dialog is keyboard-operable — reachable by Tab, opened with Enter, closed with Escape —
  // and focus returns to the thumbnail.
  it('keyboard: Tab to the QR, Enter opens "Scan to open", Escape closes and focus returns', async () => {
    const user = userEvent.setup();
    await renderPage(web());
    const thumb = screen.getByRole('button', { name: 'Enlarge QR code' });
    for (let i = 0; i < 40 && document.activeElement !== thumb; i++) await user.tab();
    expect(document.activeElement).toBe(thumb);
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog', { name: /^Scan to open / });
    expect(within(dialog).getByRole('img', { name: 'QR code for https://x.trycloudflare.com' })).toBeTruthy();
    expect(within(dialog).getByRole('link', { name: /open/i }).getAttribute('href')).toBe('https://x.trycloudflare.com/?__hubauth=T');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(thumb);
  });

  // Invariant: a default password shows masked, but Copy writes the real one, says so, and the feedback clears.
  it('Copy writes the real password, shows Copied, then reverts', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    await renderPage(web());
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    expect(screen.getByText(PASSWORD_MASK)).toBeTruthy();
    expect(screen.queryByText('real-pass')).toBeNull();
    const copy = screen.getByRole('button', { name: 'Copy pass' });
    await act(async () => { fireEvent.click(copy); });
    expect(writeText).toHaveBeenCalledWith('real-pass');
    expect(copy.textContent).toBe('Copied');
    act(() => { vi.advanceTimersByTime(FEEDBACK_MS); });
    expect(copy.textContent).toBe('Copy');
  });

  // Invariant: a refused clipboard write says so instead of claiming success.
  it('a failed copy says Copy failed', async () => {
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: vi.fn(async () => { throw new Error('denied'); }) } });
    await renderPage(web());
    const copy = screen.getByRole('button', { name: 'Copy share link' });
    await act(async () => { fireEvent.click(copy); });
    expect(copy.textContent).toBe('Copy failed');
  });
});

// Every element styled as a button is a real <button> or an http(s) link — a refused URL never leaves a
// button-styled stand-in behind.
function expectOnlyRealButtons(scope: Element) {
  for (const el of scope.querySelectorAll('[data-slot="button"]')) {
    const ok = el.tagName === 'BUTTON' || (el.tagName === 'A' && /^https?:/.test(el.getAttribute('href') ?? ''));
    expect(ok, el.outerHTML).toBe(true);
  }
}

describe('refused URLs', () => {
  // Invariant: a refused URL leaves nothing to open: no link, and the main button is off.
  it('a refused route URL gives no link', async () => {
    await renderPage(app({ id: 'x', status: 'running', routes: [{ name: 'Main', path: '/', urls: ['javascript:alert(1)'] }] }));
    const c = pageOf('x');
    expect(isOff(within(c).getByRole('button', { name: 'Open' }))).toBe(true);
    expect(otherLinks(c)).toHaveLength(0);
    expectOnlyRealButtons(c);
  });

  // Invariant: when the share's Open URL is refused, neither the panel nor the QR dialog offers Open.
  it('QrDialog and the share panel render no Open control for a refused open URL', async () => {
    const user = userEvent.setup();
    await renderPage(app({ id: 'x', status: 'running', tunnel: { kind: 'tunnel', url: 'https://x.trycloudflare.com', auth: true, username: 'hub', password: 'pw', links: [link('https://x.trycloudflare.com', { openUrl: 'javascript:alert(1)', qrSvg: QR })] } }));
    const share = screen.getByRole('region', { name: 'Share' });
    expect(within(share).queryByText(/^Open/)).toBeNull();
    expect(within(share).queryByRole('button', { name: /open/i })).toBeNull();
    expect(within(share).queryByRole('link', { name: /open/i })).toBeNull();
    expect(within(share).queryByText('javascript:alert(1)')).toBeNull();
    expectOnlyRealButtons(share);
    await user.click(within(share).getByRole('button', { name: 'Enlarge QR code' }));
    const dialog = await screen.findByRole('dialog', { name: /^Scan to open / });
    expect(within(dialog).queryByText(/^Open/)).toBeNull();
    expect(within(dialog).queryByRole('button', { name: /open/i })).toBeNull();
    expect(within(dialog).queryByRole('link', { name: /open/i })).toBeNull();
    expect(within(dialog).queryByText('javascript:alert(1)')).toBeNull();
    expectOnlyRealButtons(dialog);
  });
});

describe('share links per route', () => {
  const svg = (mark: string) => `<svg xmlns="http://www.w3.org/2000/svg"><desc>${mark}</desc></svg>`;
  const routeLink = (base: string, name: string, path: string, extraBase?: string) => link(`${base}${path}`, {
    name, path, urls: [`${base}${path}`, ...(extraBase ? [`${extraBase}${path}`] : [])],
    openUrl: `${base}${path}?__hubauth=T`, qrSvg: svg(name),
  });
  const qrIn = (el: HTMLElement) => decodeURIComponent(el.querySelector('img')!.getAttribute('src')!);

  // Invariant: with one route there is nothing to choose, so there is no picker.
  it('one route: no picker', async () => {
    await renderPage(app({ id: 'web', status: 'running', tunnel: { kind: 'tunnel', url: 'https://h.example', auth: true, links: [routeLink('https://h.example', 'Main', '/app/')] } }));
    const share = screen.getByRole('region', { name: 'Share' });
    expect(within(share).queryByRole('radio')).toBeNull();
    expect(within(share).getByRole('link', { name: /open/i }).getAttribute('href')).toBe('https://h.example/app/?__hubauth=T');
  });

  // Invariant: with several routes every one is offered, the first preselected, and everything the panel hands out —
  // address, extra addresses, QR, enlarged QR, Open and the copied text — follows the choice.
  it.each<[string, Partial<Tunnel>, string, string?]>([
    ['cloudflared', { kind: 'tunnel', auth: true }, 'https://h.trycloudflare.com'],
    ['tailscale', { kind: 'tailscale', auth: true }, 'https://node.tailnet.ts.net'],
    ['LAN', { kind: 'lan', auth: true }, 'https://192.0.2.1:5001', 'https://198.51.100.2:5001'],
    ['LAN without auth', { kind: 'lan', auth: false }, 'http://192.0.2.1:5001', 'http://198.51.100.2:5001'],
  ])('%s: the panel follows the chosen route', async (_label, tunnel, base, extra) => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const links = [routeLink(base, 'Main', '/app/', extra), routeLink(base, 'Editor', '/edit', extra)];
    await renderPage(app({ id: 'web', status: 'running', tunnel: { url: base, links, ...tunnel } }));
    const share = screen.getByRole('region', { name: 'Share' });
    const radios = within(share).getAllByRole('radio') as HTMLInputElement[];
    expect(radios.map((r) => [r.labels![0].textContent, r.checked])).toStrictEqual([['Main /app/', true], ['Editor /edit', false]]);
    expect(within(share).getByText(`${base}/app/`)).toBeTruthy();

    await user.click(radios[1]);
    expect(within(share).getByText(`${base}/edit`)).toBeTruthy();
    expect(within(share).queryByText(`${base}/app/`)).toBeNull();
    if (extra) {
      expect(within(share).getByRole('link', { name: `${extra}/edit` })).toBeTruthy();
      expect(within(share).queryByRole('link', { name: `${extra}/app/` })).toBeNull();
    }
    expect(within(share).getByRole('link', { name: /open/i }).getAttribute('href')).toBe(`${base}/edit?__hubauth=T`);
    await user.click(within(share).getByRole('button', { name: 'Copy share link' }));
    expect(writeText).toHaveBeenCalledWith(`${base}/edit?__hubauth=T`);
    const thumb = within(share).getByRole('button', { name: 'Enlarge QR code' });
    expect(qrIn(thumb)).toContain('Editor');
    await user.click(thumb);
    // Which app and which route, for whoever holds the phone.
    const dialog = await screen.findByRole('dialog', { name: 'Scan to open web' });
    expect(within(dialog).getByText('Editor')).toBeTruthy();
    expect(qrIn(dialog)).toContain('Editor');
    expect(within(dialog).getByRole('img', { name: `QR code for ${base}/edit` })).toBeTruthy();
    expect(within(dialog).getByRole('link', { name: /open/i }).getAttribute('href')).toBe(`${base}/edit?__hubauth=T`);
  });
});

// Invariant: the page of a live share says who can open it and whether its address lasts, for each way to share.
it.each<[string, Partial<Tunnel>, Partial<AppT>, RegExp, RegExp]>([
  ['Tailscale', { kind: 'tailscale' }, {}, /^Anyone with the link$/, /^Same address each time/],
  ['Cloudflare', { kind: 'tunnel' }, {}, /^Anyone with the link$/, /^New address each time/],
  ['the network', { kind: 'lan', proxyPort: 40000 }, {}, /^Devices on this network$/, /^New address each time/],
  ['the network, on the app\'s own port', { kind: 'lan', proxyPort: 4100 }, { manifestPort: 4100 }, /^Devices on this network$/, /^Same address each time/],
  ['the network, without a login', { kind: 'lan', proxyPort: 40000, auth: false }, {}, /without a login$/, /^New address each time/],
])('a live share by %s: who can open it, and how long its address lasts', async (_, tunnel, over, who, address) => {
  await renderPage(app({ id: 'web', status: 'running', tunnel: shared('https://s.example', tunnel), ...over }));
  const share = within(screen.getByRole('region', { name: 'Share' }));
  expect(share.getByText(who)).toBeTruthy();
  expect(share.getByText(address)).toBeTruthy();
});

describe('share links of an unconfirmed app', () => {
  // Invariant: a shared app that is alive but unconfirmed hands out its links as a ready one does.
  it('the panel offers the route picker and the chosen link', async () => {
    const links = ['/app/', '/edit'].map((path) => link(`https://h.example${path}`, { name: path, path, openUrl: `https://h.example${path}?__hubauth=T` }));
    await renderPage(app({ id: 'web', status: 'unconfirmed', error: 'no answer from /up after 30s', tunnel: { kind: 'tunnel', url: 'https://h.example', auth: true, links } }));
    const share = screen.getByRole('region', { name: 'Share' });
    expect(within(share).getAllByRole('radio')).toHaveLength(2);
    expect(within(share).getByRole('link', { name: /open/i }).getAttribute('href')).toBe('https://h.example/app/?__hubauth=T');
    expect(within(share).getByRole('button', { name: 'Copy share link' })).toBeTruthy();
  });
});

// Invariant: an app that is down can't be shared, and says what to do first where that can be done; one on its way says to wait.
it.each<[string, Partial<AppT>, RegExp | null]>([
  ['stopped', { status: 'stopped' }, /^Start it to share it/],
  ['crashed', { status: 'crashed', error: 'boom' }, /^Start it to share it/],
  ['starting', { status: 'starting' }, /once it is up/],
  ['stopped, source removed', { status: 'stopped', sourceMissing: true }, null],
])('%s: no way to share', async (_, over, says) => {
  await renderPage(app({ id: 'web', ...over }));
  expect(screen.queryByRole('group', { name: 'Share with' })).toBeNull();
  expect(screen.queryAllByText(/^Start it to share it|once it is up/).map((el) => says!.test(el.textContent!))).toStrictEqual(says ? [true] : []);
});

describe('a paused share', () => {
  const url = 'https://h.example';
  const tunnel: Tunnel = { kind: 'tunnel', url, paused: true, auth: true, links: [link(url)] };

  // Invariant: a crashed app's share is visible on its page, offers no link to open, and Stop sharing ends it.
  it('shows on a crashed app\'s page, where Stop sharing ends it', async () => {
    const crashed = app({ id: 'web', status: 'crashed', error: 'boom', tunnel });
    await renderPage(crashed);
    const { calls } = stubFetch({ 'GET api/apps': listing([crashed]), 'DELETE api/apps/web/share': { id: 'web', tunnel: null } });
    const share = screen.getByRole('region', { name: 'Share' });
    expect(share.textContent).toContain(url);
    expect(within(share).queryByRole('link')).toBeNull();
    await userEvent.setup().click(within(share).getByRole('button', { name: 'Stop sharing' }));
    await waitFor(() => expect(calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.url}`)).toStrictEqual(['DELETE api/apps/web/share']));
  });

  // Invariant: the panel promises that Start brings the link back exactly when there is a Start.
  it.each([[{}, true], [{ sourceMissing: true }, false], [{ manifestError: 'bad json' }, false]] as const)('with %o the promise of Start is there: %s', async (over, promised) => {
    await renderPage(app({ id: 'web', status: 'stopped', tunnel, ...over }));
    const share = screen.getByRole('region', { name: 'Share' });
    expect(/\bStart\b/.test(share.textContent ?? '')).toBe(promised);
    expect(!!screen.queryByRole('button', { name: 'Start' })).toBe(promised);
    expect(within(share).getByRole('button', { name: 'Stop sharing' })).toBeTruthy();
  });

  // Invariant: a LAN share on the app's fixed port may be what stops it, so no promise about Start, which stays enabled.
  it('a LAN share on the fixed port promises nothing about Start', async () => {
    await renderPage(app({ id: 'web', status: 'stopped', manifestPort: 3000, tunnel: { ...tunnel, kind: 'lan', proxyPort: 3000 } }));
    expect(screen.getByRole('region', { name: 'Share' }).textContent).not.toMatch(/\bStart\b/);
    expect(isOff(screen.getByRole('button', { name: 'Start' }))).toBe(false);
  });

  // Invariant: a starting app keeps the normal panel, with the reason its link forwards nothing yet.
  it('a starting app keeps the panel and says why the link is not live', async () => {
    await renderPage(app({ id: 'web', status: 'starting', tunnel }));
    const share = screen.getByRole('region', { name: 'Share' });
    expect(within(share).getByText(pausedNotice({ status: 'starting' }, tunnel)!)).toBeTruthy();
    expect(within(share).getByRole('button', { name: 'Copy share link' })).toBeTruthy();
  });
});

describe('control states', () => {
  const btn = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

  // Invariant: an app that is down and can't be started has no main button, however many links it has, and no promise of one.
  it.each([1, 2])('Start: none with the source removed or a manifest error (%i links)', async (n) => {
    const routes = Array.from({ length: n }, (_, i) => ({ name: `Link ${i}`, path: `/${i}`, urls: [] }));
    const { unmount } = await renderPage(app({ id: 'a', status: 'stopped', routes }));
    expect(isOff(btn('Start'))).toBe(false);
    unmount();
    for (const over of [{ sourceMissing: true }, { manifestError: 'bad json' }]) {
      const page = await renderPage(app({ id: 'a', status: 'stopped', routes, ...over }));
      expect(document.querySelector('[data-main]')).toBeNull();
      expect(screen.queryByText(/^Start makes/)).toBeNull();
      expect(screen.getByText('Link 0')).toBeTruthy();
      page.unmount();
    }
  });

  // Invariant: a page says that the source was removed, as the row does, before how the app ended.
  it('the source removed: said first, then the exit', async () => {
    const { unmount } = await renderPage(app({ id: 'a', status: 'crashed', error: 'stopped by SIGKILL\nlog', sourceMissing: true }));
    expect(screen.getByRole('alert').textContent).toMatch(/^Its source was removed.*stopped by SIGKILL/s);
    unmount();
    await renderPage(app({ id: 'a', status: 'stopped', sourceMissing: true }));
    expect(screen.getByRole('alert').textContent).toMatch(/^Its source was removed/);
  });

  // Invariant: that is no alert while the app is up or on its way: it can still be used.
  it.each(['starting', 'ready', 'running', 'unconfirmed'] as const)('the source removed, %s: no alert says so', async (status) => {
    await renderPage(app({ id: 'a', status, sourceMissing: true }));
    expect(screen.getByText('source removed')).toBeTruthy();
    expect(screen.queryAllByRole('alert').map((el) => el.textContent).join()).not.toMatch(/source was removed/);
  });

  // Invariant: a running app whose source is gone can be stopped but not restarted.
  it('Restart is disabled with the source removed; Stop is not', async () => {
    await renderPage(app({ id: 'a', status: 'running', sourceMissing: true }));
    expect(isOff(btn('Restart'))).toBe(true);
    expect(isOff(btn('Stop'))).toBe(false);
  });

  // Invariant: a shared app offers no way to share it.
  it('no way to share while shared', async () => {
    await renderPage(app({ id: 'a', status: 'running', tunnel: { kind: 'lan', url: 'http://192.0.2.1:5001', auth: false, links: [link('http://192.0.2.1:5001')] } }));
    expect(screen.queryByRole('group', { name: 'Share with' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Stop sharing' })).toBeTruthy();
  });
});

describe('unconfirmed and control groups', () => {
  const routes = [{ name: 'Main', path: '/', urls: ['http://127.0.0.1:5000/'] }];

  // Invariant: an unconfirmed app's page says why it isn't confirmed, once, and offers Open and Stop but no Start.
  it('an unconfirmed app shows the notice, Open and Stop, and no Start', async () => {
    await renderPage(app({ id: 'web', status: 'unconfirmed', error: 'no answer from /up after 30s', routes }));
    expect(screen.getByRole('alert').textContent).toContain('no answer from /up after 30s');
    expect(screen.getAllByText(/no answer from \/up/)).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Open' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
  });

  // Invariant: in every status Stop and Restart sit apart from the row the main button is in.
  it.each(['stopped', 'starting', 'ready', 'running', 'unconfirmed', 'crashed'] as const)('%s: Stop and Restart are never in the main button\'s group', async (status) => {
    await renderPage(app({ id: 'web', status, routes }));
    const main = { stopped: 'Start', crashed: 'Start', starting: 'Starting' }[status as string];
    const group = document.querySelector<HTMLElement>('[data-main]')!.closest('li')!;
    expect(group.querySelector('[data-main]')).toBe(main ? screen.getByRole('button', { name: main }) : screen.getByRole('link', { name: 'Open' }));
    expect(within(group).queryByRole('button', { name: 'Stop' })).toBeNull();
    expect(within(group).queryByRole('button', { name: 'Restart' })).toBeNull();
    const up = status !== 'stopped' && status !== 'crashed';
    expect(!!screen.queryByRole('button', { name: 'Stop' })).toBe(up);
    expect(!!screen.queryByRole('button', { name: 'Restart' })).toBe(up);
  });
});

describe('call sites', () => {
  // Invariant: with a default password, the Edit form's password field starts empty and says the default is kept.
  it('a default password: the field starts blank with the masked placeholder', async () => {
    const user = userEvent.setup();
    await renderPage(app({ id: 'a', status: 'running', tunnel: { kind: 'tunnel', url: 'https://x.trycloudflare.com', auth: true, username: 'hub', password: 'secret-default', passwordIsDefault: true, links: [link('https://x.trycloudflare.com')] } }));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const pass = screen.getByLabelText('pass') as HTMLInputElement;
    expect(pass.value).toBe('');
    expect(pass.placeholder).toBe(`${PASSWORD_MASK} (default — type to replace)`);
    expect(screen.queryByDisplayValue('secret-default')).toBeNull();
  });

  const lan = (over: Partial<Tunnel> = {}) => app({
    id: 'web', status: 'running',
    tunnel: { kind: 'lan', url: 'https://172.17.0.5:7100', auth: false, links: [link(over.url ?? 'https://172.17.0.5:7100', { qrSvg: QR })], ...over },
  });
  const relayInfo = (over: Partial<RelayInfo> = {}): RelayInfo => ({ state: 'up', error: null, port: 7200, requestedPort: null, portFallback: false, ...over });

  // Invariant: a container-internal share warns and offers no QR to scan, while Open stays.
  it('a container-internal LAN share: a warning, and no QR', async () => {
    await renderPage(lan({ containerInternal: true, relay: null }));
    expect(screen.getByRole('alert').textContent).toMatch(/internal to code-hub's container/);
    expect(screen.queryByRole('button', { name: 'Enlarge QR code' })).toBeNull();
    expect(screen.getByRole('link', { name: /open/i })).toBeTruthy();
  });

  // Invariant: sharePanelView's call site passes the listing's environment, so a WSL 2 share is told about the WSL VM.
  it('a WSL-internal LAN share: a warning naming WSL, and no QR', async () => {
    await renderPage(lan({ containerInternal: true, relay: null }), [], 'wsl');
    // The environment arrives with the listing, after the first render.
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/WSL/));
    expect(screen.queryByRole('button', { name: 'Enlarge QR code' })).toBeNull();
  });

  // Invariant: a relay-backed share shows the relay note (not an alert) and keeps its QR.
  it('a relay-backed LAN share: the relay note, and the QR', async () => {
    await renderPage(lan({ url: 'https://192.168.1.20:7200', containerInternal: false, relay: relayInfo() }));
    expect(screen.getByText(/host's LAN through the code-hub relay/)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Enlarge QR code' })).toBeTruthy();
  });

  // Invariant: a failed relay is an alert naming the error.
  it('a failed relay: an alert with the error', async () => {
    await renderPage(lan({ containerInternal: true, relay: relayInfo({ state: 'failed', error: 'connect ECONNREFUSED 10.0.0.1:7077' }) }));
    expect(screen.getByRole('alert').textContent).toMatch(/Host exposure failed: connect ECONNREFUSED 10\.0\.0\.1:7077/);
  });

  // Invariant: a relay that isn't connected is an alert carrying the reason (resolveLanReachNotice's call site).
  it('a relay that is down: an alert with its reason', async () => {
    await renderPage(lan({ containerInternal: true, relay: relayInfo({ state: 'down', error: 'connection to the relay lost: the relay closed the connection', port: null }) }));
    expect(screen.getByRole('alert').textContent).toMatch(/host relay isn't connected \(connection to the relay lost: the relay closed the connection\)/);
  });

  // Invariant: a relay waiting for its host.json to change says so, and promises no retry (resolveLanReachNotice's call site).
  it('a relay waiting for its host.json: an alert that names the wait', async () => {
    await renderPage(lan({ containerInternal: true, relay: relayInfo({ state: 'down', error: 'bad host.json', port: null, recovery: 'relay-file' }) }));
    const text = screen.getByRole('alert').textContent ?? '';
    expect(text).toMatch(/waits for the relay's host\.json to change/);
    expect(text).not.toMatch(/retrying/);
  });

  // Invariant: the "edited X ago" label carries the commit's absolute date as its title.
  it('the edited label carries the absolute date', async () => {
    const iso = '2026-01-02T03:04:05Z';
    await renderPage(app({ id: 'a', lastCommitAt: iso }));
    expect(screen.getByText(/^edited /).getAttribute('title')).toBe(new Date(iso).toLocaleString());
  });
});

describe('controls of the page', () => {
  // Invariant: a project's page has Pin in every status, the always-on app's included; a worktree's has none.
  it.each([
    ...(['stopped', 'starting', 'running', 'ready', 'crashed'] as const).map((status) => [status, { status }, true] as const),
    ['a worktree', { id: 'web:k', isWorktree: true, branch: 'k' }, false],
    ['always on', { alwaysOn: true, status: 'running' }, true],
  ] as [string, Partial<AppT>, boolean][])('Pin: %s', async (_, over, there) => {
    await renderPage(app({ id: 'web', ...over }));
    expect(!!screen.queryByRole('button', { name: 'Pin' })).toBe(there);
  });

  // Invariant: with several links down there is one Start for them all; up, each has its own Open.
  it('several links: one Start, then an Open each', async () => {
    const routes = [{ name: 'Main', path: '/', urls: [] as string[] }, { name: 'Editor', path: '/editor.html', urls: [] as string[] }];
    const { unmount } = await renderPage(app({ id: 'web', routes }));
    expect(screen.getAllByRole('button', { name: /^Start/ })).toHaveLength(1);
    expect(screen.getByText('Start makes all 2 links available.')).toBeTruthy();
    for (const r of routes) expect(screen.getByText(r.path)).toBeTruthy();
    unmount();
    await renderPage(app({ id: 'web', status: 'running', routes: routes.map((r) => ({ ...r, urls: [`http://127.0.0.1:5000${r.path}`] })) }));
    const main = screen.getByRole('link', { name: 'Open Main' });
    expect(main.getAttribute('href')).toBe('http://127.0.0.1:5000/');
    expect(main.textContent).toBe('Open');
    expect(screen.getByRole('link', { name: 'Open Editor' }).getAttribute('href')).toBe('http://127.0.0.1:5000/editor.html');
  });

  // Invariant: a LAN share with auth off offers Edit, and Edit opens the login form (the only way to turn auth back on).
  it('Edit on an auth-off LAN share opens the Edit share login form', async () => {
    const user = userEvent.setup();
    await renderPage(app({ id: 'web', status: 'running', tunnel: { kind: 'lan', url: 'http://192.0.2.1:5001', auth: false, links: [link('http://192.0.2.1:5001')] } }));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByRole('form', { name: 'Edit share login' })).toBeTruthy();
  });

  // Invariant: an app that runs an older commit says so and offers a restart, which is asked for once.
  it('an older commit: Restart to update', async () => {
    const old = app({ id: 'web', status: 'running', outOfDate: true });
    await renderPage(old);
    const { calls } = stubFetch({ 'GET api/apps': listing([old]), 'POST api/apps/web/restart': { id: 'web' } });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Restart to update' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'POST').map((c) => c.url)).toStrictEqual(['api/apps/web/restart']));
  });

  // Invariant: a crash shows its reason, and the log opened at its end.
  it('a crash: the reason, and the log at its end', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(900);
    await renderPage(app({ id: 'web', status: 'crashed', error: 'exited with code 1\nline 1\nline 2' }));
    expect(screen.getByRole('alert').textContent).toBe('exited with code 1');
    const log = screen.getByRole('region', { name: 'Log' });
    expect(log.textContent).toBe('line 1\nline 2');
    expect(log.scrollTop).toBe(900);
    vi.restoreAllMocks();
  });

  // Invariant: loaded by its address, the page says that its app is on its way, or why it isn't and offers Retry, and
  // keeps showing the app when a later load fails, saying so.
  it('loading, failed, stale', async () => {
    const user = userEvent.setup();
    let answer = () => {};
    const { routes } = stubFetch({ 'GET api/apps': () => new Promise<Response>((r) => { answer = () => r(json({ error: 'boom' }, 502)); }) });
    history.replaceState(null, '', '/?app=web');
    render(<App />);
    expect(document.querySelector('[aria-label^="Loading"]')).toBeTruthy();
    await act(async () => answer());
    expect((await screen.findByRole('alert')).textContent).toContain('boom');
    expect(screen.getByRole('button', { name: 'Back to list' })).toBeTruthy();
    routes['GET api/apps'] = listing([app({ id: 'web' })]);
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByRole('article', { name: 'web' });
    expect(screen.queryByRole('alert')).toBeNull();
    routes['GET api/apps'] = () => json({ error: 'down' }, 502);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await screen.findByText(/^Not updated since/);
    expect(screen.getByRole('article', { name: 'web' })).toBeTruthy();
  });

  // Invariant: an app that isn't listed is named, with the way back.
  it('an unknown app', async () => {
    stubFetch({ 'GET api/apps': listing([app({ id: 'web' })]) });
    history.replaceState(null, '', '/?app=gone');
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'No such app' })).toBeTruthy();
    expect(screen.getByText('gone')).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Back to list' }));
    expect(screen.getByRole('button', { name: says(/^web, /) })).toBeTruthy();
  });
});

// Invariant: a page's parts come in one order, whatever the app's state; those that don't apply are left out.
it.each<[string, Partial<AppT>, string[]]>([
  ['running', { status: 'running' }, ['Link', 'On other devices', 'Versions', 'Process', 'Log', 'Settings']],
  ['stopped', {}, ['Link', 'On other devices', 'Versions', 'Log', 'Settings']],
  ['crashed, with its log', { status: 'crashed', error: 'exited\nline 1' }, ['Link', 'On other devices', 'Versions', 'Settings']],
  ['always on', { status: 'running', alwaysOn: true }, ['Link', 'On other devices', 'Versions', 'Settings']],
])('the order of the sections: %s', async (_, over, titles) => {
  await renderPage(app({ id: 'web', routes: [{ name: 'Main', path: '/', urls: [] }], ...over }), [app({ id: 'web:k', name: 'web', isWorktree: true, branch: 'k' })]);
  expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toStrictEqual(titles);
});

describe('versions', () => {
  // Invariant: a project with worktrees lists its main checkout and them, told apart, the current one marked; each leads
  // to its own page, and the list is still one step back.
  it('each leads to its page', async () => {
    const user = userEvent.setup();
    const wts = [app({ id: 'web:b', name: 'web', isWorktree: true, branch: 'beta' }), app({ id: 'web:a', name: 'web', isWorktree: true, branch: null })];
    stubFetch({ 'GET api/apps': listing([app({ id: 'web' }), ...wts, app({ id: 'api' })]) });
    render(<App />);
    await user.click(await screen.findByRole('button', { name: says(/^web, /) }));
    const versions = () => within(screen.getByRole('heading', { name: 'Versions' }).closest('section')!).getAllByRole('button');
    expect(versions().map((b) => b.textContent)).toStrictEqual(['Main checkout, Not running', 'beta, Not running', 'a, Not running']);
    const current = () => versions().findIndex((b) => b.getAttribute('aria-current') === 'page');
    expect(current()).toBe(0);
    await user.click(versions()[1]);
    expect(await screen.findByRole('article', { name: 'web — beta' })).toBeTruthy();
    expect(current()).toBe(1);
    act(() => history.back());
    expect(await screen.findByRole('button', { name: says(/^api, /) })).toBeTruthy();
  });

  it('none for a project without worktrees', async () => {
    await renderPage(app({ id: 'web' }), [app({ id: 'api' })]);
    expect(screen.queryByRole('heading', { name: 'Versions' })).toBeNull();
  });
});

describe('going back', () => {
  const links = Array.from({ length: 6 }, (_, i) => ({ name: `Tool ${i}`, path: `/${i}`, urls: [`http://127.0.0.1:5000/${i}`] }));
  // Invariant: the search, the folding, a group's open links, the scroll and the focus are as they were, whichever way
  // one goes back.
  it.each([
    ['Back to list', (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Back to list' }))],
    ['Escape', (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}')],
    ['the browser\'s Back', async () => { act(() => history.back()); }],
  ])('%s restores the list', async (_, back) => {
    const user = userEvent.setup();
    stubFetch({ 'GET api/apps': listing([app({ id: 'tools', status: 'running', routes: links }), app({ id: 'toolbox' }), app({ id: 'other' })]) });
    let y = 0;
    vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => y);
    vi.spyOn(window, 'scrollTo').mockImplementation(((_x: number, to: number) => { y = to; }) as typeof window.scrollTo);
    render(<App />);
    await user.click(await screen.findByRole('button', { name: /^Other apps/ }));
    await user.type(screen.getByRole('searchbox'), 'tool');
    expect(screen.getAllByRole('link')).toHaveLength(6);
    await user.clear(screen.getByRole('searchbox'));
    await user.click(screen.getByRole('button', { name: 'Show 3 more links of tools' }));
    await user.type(screen.getByRole('searchbox'), 'tool');
    y = 340;
    await user.click(screen.getByRole('button', { name: says(/^toolbox, /) }));
    await screen.findByRole('article', { name: 'toolbox' });
    expect(y).toBe(0);
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
    await back(user);
    const row = await screen.findByRole('button', { name: says(/^toolbox, /) });
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('tool');
    expect(y).toBe(340);
    expect(document.activeElement).toBe(row);
    await user.clear(screen.getByRole('searchbox'));
    expect(screen.getByRole('button', { name: /^Other apps/ }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByRole('button', { name: 'Show fewer links of tools' })).toBeTruthy();
    vi.restoreAllMocks();
  });

  // Invariant: back on the list, the row that led away is scrolled to when it is not on screen any more, and only then.
  it.each([[-60, true], [100, false], [100_000, true]])('a row at %i px: scrolled to: %s', async (top, scrolled) => {
    const user = userEvent.setup();
    history.replaceState(null, '', '/');
    stubFetch({ 'GET api/apps': listing([app({ id: 'web' })]) });
    render(<App />);
    await user.click(await screen.findByRole('button', { name: says(/^web, /) }));
    await screen.findByRole('article', { name: 'web' });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return this.matches('[data-row]') ? new DOMRect(0, top, 200, 50) : new DOMRect(0, 0, 0, 0);
    });
    const seen: Element[] = [];
    vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function (this: HTMLElement) { seen.push(this); });
    await user.click(screen.getByRole('button', { name: 'Back to list' }));
    const row = await screen.findByRole('button', { name: says(/^web, /) });
    expect(seen).toStrictEqual(scrolled ? [row] : []);
    vi.restoreAllMocks();
  });

  // Invariant: Escape that closes a dialog, or is pressed in a field, does not leave the page.
  it('Escape in a dialog or a field stays', async () => {
    const user = userEvent.setup();
    await renderPage(app({ id: 'web', status: 'running', tunnel: { kind: 'lan', url: 'http://192.0.2.1:5001', auth: true, username: 'hub', password: 'pw', links: [link('http://192.0.2.1:5001')] } }));
    await user.click(screen.getByRole('button', { name: 'Change how other devices open it' }));
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('article', { name: 'web' })).toBeTruthy();
    passHold();
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.type(screen.getByLabelText('user'), 'x{Escape}');
    expect(screen.getByRole('article', { name: 'web' })).toBeTruthy();
  });
});
