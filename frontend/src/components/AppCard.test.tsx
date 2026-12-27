import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppCard } from './AppCard';
import { FEEDBACK_MS } from './CopyButton';
import { HubProvider } from '@/hub';
import { EXPANDED_CARDS_KEY } from '@/lib/cardExpansion';
import { parseDirectLink } from '@/lib/directLink';
import { PASSWORD_MASK, pausedNotice } from '@/lib/shareState';
import type { App, HubEnvironment, RelayInfo, Tunnel } from '@/lib/types';
import { app, link, listing, stubFetch } from '@/test/fixtures';

const EVIL_HTML = '<img src=x onerror="alert(1)">';
const EVIL_SCRIPT = '<script>alert(1)</script>';
const QR = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1" onload="alert(1)"><path d="M0 0h1v1H0z"/></svg>';

/** `expanded` seeds the stored expansion (card ids) before the first render. */
function renderCard(a: App, worktrees: App[] = [], expanded: string[] = [], environment: HubEnvironment = 'host') {
  if (expanded.length) localStorage.setItem(EXPANDED_CARDS_KEY, JSON.stringify(expanded));
  stubFetch({ 'GET api/apps': listing([a, ...worktrees], { environment }) });
  return render(<HubProvider><AppCard app={a} worktrees={worktrees} /></HubProvider>);
}

const card = (name: string) => screen.getByRole('article', { name });
/** The links that lead away from code-hub: all but the direct links. */
const otherLinks = (el: Element) => [...el.querySelectorAll('a')].filter((a) => !a.href.startsWith(`${location.origin}/?open=`));

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('content renders as text', () => {
  // Invariant: a hostile app name, crash output or route name shows as its text and creates no element.
  it('a hostile name, error and route name render as text, never markup', () => {
    const { container } = renderCard(app({
      id: 'evil', name: EVIL_HTML, status: 'running', error: EVIL_SCRIPT,
      routes: [
        { name: EVIL_HTML, path: '/', urls: ['http://127.0.0.1:5000/'] },
        { name: EVIL_SCRIPT, path: '/x', urls: ['http://127.0.0.1:5000/x'] },
      ],
    }), [], ['evil']);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(screen.getByRole('heading', { name: EVIL_HTML })).toBeTruthy();
    expect(screen.getByText(EVIL_SCRIPT, { selector: 'pre' })).toBeTruthy();
    expect(screen.getByText(EVIL_SCRIPT, { selector: 'span' })).toBeTruthy();
  });

  // Invariant: a URL from data that is not absolute http(s) is shown as text and never becomes a link,
  // and no Open link carries it.
  it('javascript: and data: route and share URLs render as text, not links', () => {
    const js = 'javascript:alert(1)';
    const data = 'data:text/html,<script>alert(2)</script>';
    const { container } = renderCard(app({
      id: 'x', status: 'running',
      routes: [{ name: 'Main', path: '/', urls: [js, data] }],
      tunnel: { kind: 'lan', url: js, urls: [js, data], auth: false, links: [link(js, { urls: [js, data], openUrl: data })] },
    }), [], ['x']);
    expect(otherLinks(container)).toHaveLength(0);
    expect(screen.getAllByText(js).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText(data).length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByRole('link', { name: /open/i })).toBeNull();
  });

  // Invariant: every link opens in a new tab with no opener and no referrer.
  it('external links get target=_blank and rel="noopener noreferrer"', () => {
    const { container } = renderCard(app({
      id: 'web', status: 'ready',
      routes: [{ name: 'Main', path: '/', urls: ['http://127.0.0.1:5000/', 'http://192.0.2.1:5000/'] }],
      tunnel: { kind: 'lan', url: 'http://192.0.2.1:6000/', auth: false, links: [link('http://192.0.2.1:6000/', { urls: ['http://192.0.2.1:6000/', 'http://198.51.100.1:6000/'] })] },
    }), [], ['web']);
    const links = [...container.querySelectorAll('a')];
    expect(links.length).toBeGreaterThanOrEqual(5);
    for (const a of links) {
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    }
  });
});

describe('route URLs', () => {
  // Invariant: the backend decides the primary URL — here the bridge address — and the card opens it as given,
  // listing only the other addresses beside it.
  it('Open goes to the listing\'s first URL, and the rest show as secondary links', () => {
    renderCard(app({ id: 'web', status: 'ready', routes: [{ name: 'Main', path: '/', urls: ['http://172.17.0.2:5000/', 'http://10.0.0.5:5000/'] }] }), [], ['web']);
    const routes = screen.getByRole('list', { name: 'Routes' });
    expect(screen.getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('http://172.17.0.2:5000/');
    const hrefs = otherLinks(routes).map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual(['http://172.17.0.2:5000/', 'http://10.0.0.5:5000/']);
  });
});

describe('direct links', () => {
  // Invariant: each route of an expanded card has its own direct link, in a new tab, and a Copy for the same address.
  it('one per route, with a Copy', async () => {
    const user = userEvent.setup();
    const routes = [{ name: 'Main', path: '/', urls: ['http://127.0.0.1:5000/'] }, { name: 'Editor', path: '/edit?a=1&b=x y', urls: ['http://127.0.0.1:5000/edit?a=1&b=x%20y'] }];
    renderCard(app({ id: 'web:feat', name: 'web', isWorktree: true, branch: 'feat', status: 'running', routes }), [], ['web:feat']);
    for (const r of routes) {
      const a = screen.getByRole('link', { name: `Direct link to ${r.name}` }) as HTMLAnchorElement;
      expect(parseDirectLink(new URL(a.href).search)).toStrictEqual({ app: 'web:feat', route: r.path });
      expect(a.target).toBe('_blank');
      await user.click(screen.getByRole('button', { name: `Copy direct link to ${r.name}` }));
      expect(await navigator.clipboard.readText()).toBe(a.href);
    }
  });
  // Invariant: a direct link leads to the hub the page is on, under any mount.
  it('under a mount: the hub\'s own address', () => {
    history.replaceState(null, '', '/plugins/code-hub/');
    try {
      renderCard(app({ id: 'web', status: 'running', routes: [{ name: 'Main', path: '/', urls: ['http://127.0.0.1:5000/'] }] }), [], ['web']);
      const url = new URL((screen.getByRole('link', { name: 'Direct link' }) as HTMLAnchorElement).href);
      expect(url.origin + url.pathname).toBe(`${location.origin}/plugins/code-hub/`);
    } finally {
      history.replaceState(null, '', '/');
    }
  });
});

describe('share panel', () => {
  const shared = (over: Partial<App> = {}) => app({
    id: 'web', status: 'running',
    tunnel: { kind: 'tunnel', url: 'https://x.trycloudflare.com', auth: true, username: 'hub', password: 'real-pass', passwordIsDefault: true, links: [link('https://x.trycloudflare.com', { openUrl: 'https://x.trycloudflare.com/?__hubauth=T', qrSvg: QR })] },
    ...over,
  });

  // Invariant: the QR is an <img> of a data: SVG, so the server's markup never enters the DOM (no live svg[onload]).
  it('the QR is a data: image, and no svg[onload] reaches the DOM', () => {
    const { container } = renderCard(shared(), [], ['web']);
    const img = screen.getByRole('button', { name: 'Enlarge QR code' }).querySelector('img')!;
    expect(img.getAttribute('src')).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
    expect(document.querySelector('svg[onload]')).toBeNull();
    expect(container.innerHTML).not.toContain('onload="alert(1)"');
  });

  // Invariant: the QR dialog is keyboard-operable — reachable by Tab, opened with Enter, closed with Escape —
  // and focus returns to the thumbnail.
  it('keyboard: Tab to the QR, Enter opens "Scan to open", Escape closes and focus returns', async () => {
    const user = userEvent.setup();
    renderCard(shared(), [], ['web']);
    const thumb = screen.getByRole('button', { name: 'Enlarge QR code' });
    for (let i = 0; i < 40 && document.activeElement !== thumb; i++) await user.tab();
    expect(document.activeElement).toBe(thumb);
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog', { name: 'Scan to open' });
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
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    renderCard(shared(), [], ['web']);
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
    renderCard(shared(), [], ['web']);
    const copy = screen.getByRole('button', { name: 'Copy link' });
    await act(async () => { fireEvent.click(copy); });
    expect(copy.textContent).toBe('Copy failed');
  });
});

describe('worktrees', () => {
  // Invariant: the worktree list starts collapsed, its toggle reports the state, and expanding shows the subcards,
  // each named apart from its parent; the only style then present is Radix's own collapsible bookkeeping, never content.
  it('the toggle flips aria-expanded and shows the subcards', async () => {
    const user = userEvent.setup();
    // Worktrees inherit the project's name; a detached one has no branch.
    const wts = [app({ id: 'web:b', project: 'web', name: 'web', isWorktree: true, branch: 'beta' }), app({ id: 'web:a', project: 'web', name: 'web', isWorktree: true, branch: null })];
    renderCard(app({ id: 'web' }), wts, ['web']);
    const toggle = screen.getByRole('button', { name: '2 worktrees' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('article', { name: 'web — beta' })).toBeNull();
    await user.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    // Each card is told apart from its parent by branch, else id.
    expect(screen.getAllByRole('article').map((a) => a.getAttribute('aria-label'))).toStrictEqual(['web', 'web — beta', 'web — web:a']);
    for (const el of card('web').querySelectorAll('[style]')) {
      expect(el.getAttribute('data-slot')).toBe('collapsible-content');
      for (const decl of (el.getAttribute('style') ?? '').split(';').map((d) => d.trim()).filter(Boolean)) {
        expect(decl).toMatch(/^(?:transition-duration|animation-name|--radix-collapsible-(?:content-height|content-width|measured-height|measured-width)):/);
      }
    }
    await user.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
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
  // Invariant: a route whose URL is refused can't be opened from the controls row, and its URL doesn't show there.
  it('the controls row offers no link for a refused route URL', () => {
    renderCard(app({ id: 'x', status: 'running', routes: [{ name: 'Main', path: '/', urls: ['javascript:alert(1)'] }] }));
    const c = card('x');
    expect((within(c).getByRole('button', { name: /open/i }) as HTMLButtonElement).disabled).toBe(true);
    expect(c.querySelectorAll('a')).toHaveLength(0);
    expect(within(c).queryByText('javascript:alert(1)')).toBeNull();
    expectOnlyRealButtons(c);
  });

  // Invariant: expanded, the refused URL is listed as plain text once, still with nothing to open.
  it('an expanded card shows a refused route URL as text with no link', () => {
    renderCard(app({ id: 'x', status: 'running', routes: [{ name: 'Main', path: '/', urls: ['javascript:alert(1)'] }] }), [], ['x']);
    const c = card('x');
    const routes = within(c).getByRole('list', { name: 'Routes' });
    expect(within(routes).getAllByText('javascript:alert(1)')).toHaveLength(1);
    expect(otherLinks(c)).toHaveLength(0);
    expectOnlyRealButtons(c);
  });

  // Invariant: when the share's Open URL is refused, neither the panel nor the QR dialog offers Open.
  it('QrDialog and the share panel render no Open control for a refused open URL', async () => {
    const user = userEvent.setup();
    renderCard(app({ id: 'x', status: 'running', tunnel: { kind: 'tunnel', url: 'https://x.trycloudflare.com', auth: true, username: 'hub', password: 'pw', links: [link('https://x.trycloudflare.com', { openUrl: 'javascript:alert(1)', qrSvg: QR })] } }), [], ['x']);
    const share = screen.getByRole('region', { name: 'Share' });
    expect(within(share).queryByText(/^Open/)).toBeNull();
    expect(within(share).queryByRole('button', { name: /open/i })).toBeNull();
    expect(within(share).queryByRole('link', { name: /open/i })).toBeNull();
    expect(within(share).queryByText('javascript:alert(1)')).toBeNull();
    expectOnlyRealButtons(share);
    await user.click(within(share).getByRole('button', { name: 'Enlarge QR code' }));
    const dialog = await screen.findByRole('dialog', { name: 'Scan to open' });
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
  it('one route: no picker', () => {
    renderCard(app({ id: 'web', status: 'running', tunnel: { kind: 'tunnel', url: 'https://h.example', auth: true, links: [routeLink('https://h.example', 'Main', '/app/')] } }), [], ['web']);
    const share = screen.getByRole('region', { name: 'Share' });
    expect(within(share).queryByRole('combobox', { name: 'route' })).toBeNull();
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
    renderCard(app({ id: 'web', status: 'running', tunnel: { url: base, links, ...tunnel } }), [], ['web']);
    const share = screen.getByRole('region', { name: 'Share' });
    const picker = within(share).getByRole('combobox', { name: 'route' }) as HTMLSelectElement;
    expect(within(picker).getAllByRole('option').map((o) => o.textContent)).toEqual(['Main', 'Editor']);
    expect(picker.selectedOptions[0].textContent).toBe('Main');
    expect(within(share).getByText(`${base}/app/`)).toBeTruthy();

    await user.selectOptions(picker, 'Editor');
    expect(within(share).getByText(`${base}/edit`)).toBeTruthy();
    expect(within(share).queryByText(`${base}/app/`)).toBeNull();
    if (extra) {
      expect(within(share).getByRole('link', { name: `${extra}/edit` })).toBeTruthy();
      expect(within(share).queryByRole('link', { name: `${extra}/app/` })).toBeNull();
    }
    expect(within(share).getByRole('link', { name: /open/i }).getAttribute('href')).toBe(`${base}/edit?__hubauth=T`);
    await user.click(within(share).getByRole('button', { name: 'Copy link' }));
    expect(writeText).toHaveBeenCalledWith(`${base}/edit?__hubauth=T`);
    const thumb = within(share).getByRole('button', { name: 'Enlarge QR code' });
    expect(qrIn(thumb)).toContain('Editor');
    await user.click(thumb);
    const dialog = await screen.findByRole('dialog', { name: 'Scan to open' });
    expect(qrIn(dialog)).toContain('Editor');
    expect(within(dialog).getByRole('img', { name: `QR code for ${base}/edit` })).toBeTruthy();
    expect(within(dialog).getByRole('link', { name: /open/i }).getAttribute('href')).toBe(`${base}/edit?__hubauth=T`);
  });
});

describe('share links of an unconfirmed app', () => {
  // Invariant: a shared app that is alive but unconfirmed hands out its links as a ready one does.
  it('the panel offers the route picker and the chosen link', () => {
    const links = ['/app/', '/edit'].map((path) => link(`https://h.example${path}`, { name: path, path, openUrl: `https://h.example${path}?__hubauth=T` }));
    renderCard(app({ id: 'web', status: 'unconfirmed', error: 'no answer from /up after 30s', tunnel: { kind: 'tunnel', url: 'https://h.example', auth: true, links } }), [], ['web']);
    const share = screen.getByRole('region', { name: 'Share' });
    expect(within(share).getByRole('combobox', { name: 'route' })).toBeTruthy();
    expect(within(share).getByRole('link', { name: /open/i }).getAttribute('href')).toBe('https://h.example/app/?__hubauth=T');
    expect(within(share).getByRole('button', { name: 'Copy link' })).toBeTruthy();
  });
});

describe('a paused share', () => {
  const url = 'https://h.example';
  const tunnel: Tunnel = { kind: 'tunnel', url, paused: true, auth: true, links: [link(url)] };

  // Invariant: a crashed app's share is visible on the collapsed card, offers no link to open, and Unshare ends it.
  it('shows on a collapsed crashed card, where Unshare ends it', async () => {
    const crashed = app({ id: 'web', status: 'crashed', error: 'boom', tunnel });
    renderCard(crashed);
    const { calls } = stubFetch({ 'GET api/apps': listing([crashed]), 'DELETE api/apps/web/share': { id: 'web', tunnel: null } });
    const share = screen.getByRole('region', { name: 'Share' });
    expect(share.textContent).toContain(url);
    expect(within(share).queryByRole('link')).toBeNull();
    await userEvent.setup().click(within(share).getByRole('button', { name: 'Unshare' }));
    await waitFor(() => expect(calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.url}`)).toStrictEqual(['DELETE api/apps/web/share']));
  });

  // Invariant: the panel promises that Start brings the link back exactly when Start is enabled.
  it.each([[{}, true], [{ sourceMissing: true }, false], [{ manifestError: 'bad json' }, false]] as const)('with %o the promise of Start is there: %s', (over, promised) => {
    renderCard(app({ id: 'web', status: 'stopped', tunnel, ...over }));
    const share = screen.getByRole('region', { name: 'Share' });
    expect(/\bStart\b/.test(share.textContent ?? '')).toBe(promised);
    expect((screen.getByRole('button', { name: 'Start' }) as HTMLButtonElement).disabled).toBe(!promised);
    expect(within(share).getByRole('button', { name: 'Unshare' })).toBeTruthy();
  });

  // Invariant: a LAN share on the app's fixed port may be what stops it, so no promise about Start, which stays enabled.
  it('a LAN share on the fixed port promises nothing about Start', () => {
    renderCard(app({ id: 'web', status: 'stopped', manifestPort: 3000, tunnel: { ...tunnel, kind: 'lan', proxyPort: 3000 } }));
    expect(screen.getByRole('region', { name: 'Share' }).textContent).not.toMatch(/\bStart\b/);
    expect((screen.getByRole('button', { name: 'Start' }) as HTMLButtonElement).disabled).toBe(false);
  });

  // Invariant: a starting app keeps the normal panel, with the reason its link forwards nothing yet.
  it('a starting card keeps the panel and says why the link is not live', () => {
    renderCard(app({ id: 'web', status: 'starting', tunnel }), [], ['web']);
    const share = screen.getByRole('region', { name: 'Share' });
    expect(within(share).getByText(pausedNotice({ status: 'starting' }, tunnel)!)).toBeTruthy();
    expect(within(share).getByRole('button', { name: 'Copy link' })).toBeTruthy();
  });
});

describe('control states', () => {
  const btn = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

  // Invariant: Start is disabled when the source is gone or the manifest is broken, enabled otherwise.
  it('Start: disabled with the source removed or a manifest error', () => {
    const { unmount } = renderCard(app({ id: 'a', status: 'stopped' }));
    expect(btn('Start').disabled).toBe(false);
    unmount();
    const second = renderCard(app({ id: 'a', status: 'stopped', sourceMissing: true }));
    expect(btn('Start').disabled).toBe(true);
    second.unmount();
    renderCard(app({ id: 'a', status: 'stopped', manifestError: 'bad json' }));
    expect(btn('Start').disabled).toBe(true);
  });

  // Invariant: a running app whose source is gone can be stopped but not restarted.
  it('Restart is disabled with the source removed; Stop is not', () => {
    renderCard(app({ id: 'a', status: 'running', sourceMissing: true }));
    expect(btn('Restart').disabled).toBe(true);
    expect(btn('Stop').disabled).toBe(false);
  });

  // Invariant: a shared app's Share control reads Shared and is disabled.
  it('Shared is disabled', () => {
    renderCard(app({ id: 'a', status: 'running', tunnel: { kind: 'lan', url: 'http://192.0.2.1:5001', auth: false, links: [] } }));
    expect(btn('Shared').disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
  });
});

describe('unconfirmed and control groups', () => {
  const routes = [{ name: 'Main', path: '/', urls: ['http://127.0.0.1:5000/'] }];

  // Invariant: an unconfirmed card says why it isn't confirmed, once, and offers Open and Stop but no Start.
  it('an unconfirmed card shows the notice, Open and Stop, and no Start', () => {
    renderCard(app({ id: 'web', status: 'unconfirmed', error: 'no answer from /up after 30s', routes }));
    expect(screen.getByRole('alert').textContent).toContain('no answer from /up after 30s');
    expect(screen.getAllByText(/no answer from \/up/)).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Open' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
  });

  // Invariant: in every status Stop and Restart sit apart from the group the main button leads (the one Settings stays in).
  it.each(['stopped', 'starting', 'ready', 'running', 'unconfirmed', 'crashed'] as const)('%s: Stop and Restart are never in the main button\'s group', (status) => {
    renderCard(app({ id: 'web', status, routes }));
    const group = screen.getByRole('button', { name: 'Settings' }).parentElement!;
    const main = { stopped: 'Start', crashed: 'Start', starting: 'Starting' }[status as string];
    expect(group.firstElementChild).toBe(main ? screen.getByRole('button', { name: main }) : screen.getByRole('link', { name: 'Open' }));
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
    renderCard(app({ id: 'a', status: 'running', tunnel: { kind: 'tunnel', url: 'https://x.trycloudflare.com', auth: true, username: 'hub', password: 'secret-default', passwordIsDefault: true, links: [link('https://x.trycloudflare.com')] } }), [], ['a']);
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
  it('a container-internal LAN share: a warning, and no QR', () => {
    renderCard(lan({ containerInternal: true, relay: null }), [], ['web']);
    expect(screen.getByRole('alert').textContent).toMatch(/internal to code-hub's container/);
    expect(screen.queryByRole('button', { name: 'Enlarge QR code' })).toBeNull();
    expect(screen.getByRole('link', { name: /open/i })).toBeTruthy();
  });

  // Invariant: sharePanelView's call site passes the listing's environment, so a WSL 2 share is told about the WSL VM.
  it('a WSL-internal LAN share: a warning naming WSL, and no QR', async () => {
    renderCard(lan({ containerInternal: true, relay: null }), [], ['web'], 'wsl');
    // The environment arrives with the listing, after the first render.
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/WSL/));
    expect(screen.queryByRole('button', { name: 'Enlarge QR code' })).toBeNull();
  });

  // Invariant: a relay-backed share shows the relay note (not an alert) and keeps its QR.
  it('a relay-backed LAN share: the relay note, and the QR', () => {
    renderCard(lan({ url: 'https://192.168.1.20:7200', containerInternal: false, relay: relayInfo() }), [], ['web']);
    expect(screen.getByText(/host's LAN through the code-hub relay/)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Enlarge QR code' })).toBeTruthy();
  });

  // Invariant: a failed relay is an alert naming the error.
  it('a failed relay: an alert with the error', () => {
    renderCard(lan({ containerInternal: true, relay: relayInfo({ state: 'failed', error: 'connect ECONNREFUSED 10.0.0.1:7077' }) }), [], ['web']);
    expect(screen.getByRole('alert').textContent).toMatch(/Host exposure failed: connect ECONNREFUSED 10\.0\.0\.1:7077/);
  });

  // Invariant: a relay that isn't connected is an alert carrying the reason (resolveLanReachNotice's call site).
  it('a relay that is down: an alert with its reason', () => {
    renderCard(lan({ containerInternal: true, relay: relayInfo({ state: 'down', error: 'connection to the relay lost: the relay closed the connection', port: null }) }), [], ['web']);
    expect(screen.getByRole('alert').textContent).toMatch(/host relay isn't connected \(connection to the relay lost: the relay closed the connection\)/);
  });

  // Invariant: a relay waiting for its host.json to change says so, and promises no retry (resolveLanReachNotice's call site).
  it('a relay waiting for its host.json: an alert that names the wait', () => {
    renderCard(lan({ containerInternal: true, relay: relayInfo({ state: 'down', error: 'bad host.json', port: null, recovery: 'relay-file' }) }), [], ['web']);
    const text = screen.getByRole('alert').textContent ?? '';
    expect(text).toMatch(/waits for the relay's host\.json to change/);
    expect(text).not.toMatch(/retrying/);
  });

  // Invariant: the "edited X ago" label carries the commit's absolute date as its title.
  it('the edited label carries the absolute date', () => {
    const iso = '2026-01-02T03:04:05Z';
    renderCard(app({ id: 'a', lastCommitAt: iso }));
    expect(screen.getByText(/^edited /).getAttribute('title')).toBe(new Date(iso).toLocaleString());
  });
});

describe('collapsible card', () => {
  const stored = () => JSON.parse(localStorage.getItem(EXPANDED_CARDS_KEY) ?? 'null');
  const wt = () => app({ id: 'web:k', project: 'web', name: 'web', isWorktree: true, branch: 'feat' });
  const sharedWeb = (over: Partial<App> = {}) => app({
    id: 'web', name: 'web', status: 'running',
    routes: [{ name: 'Main', path: '/', urls: ['http://127.0.0.1:5000/', 'http://10.0.0.5:5000/'] }],
    tunnel: { kind: 'tunnel', url: 'https://x.trycloudflare.com', auth: true, username: 'hub', password: 'pw', links: [link('https://x.trycloudflare.com', { openUrl: 'https://x.trycloudflare.com/?__hubauth=T', qrSvg: QR })] },
    ...over,
  });

  // Invariant: a card starts collapsed: only the summary (controls, Open, Shared) shows, never the body.
  it('starts collapsed, with the essentials and no body', () => {
    renderCard(sharedWeb(), [wt()]);
    expect(screen.getByRole('button', { name: 'web details' }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('list', { name: 'Routes' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Share' })).toBeNull();
    expect(screen.queryByRole('button', { name: '1 worktree' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Settings' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Shared' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('http://127.0.0.1:5000/');
  });

  // Invariant: the toggle controls a region holding the body, and each change is persisted.
  it('the toggle expands the body it controls and persists the choice', async () => {
    const user = userEvent.setup();
    renderCard(sharedWeb(), [wt()]);
    const toggle = screen.getByRole('button', { name: 'web details' });
    await user.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const body = document.getElementById(toggle.getAttribute('aria-controls')!)!;
    expect(within(body).getByRole('list', { name: 'Routes' })).toBeTruthy();
    expect(within(body).getByRole('region', { name: 'Share' })).toBeTruthy();
    expect(within(body).getByRole('button', { name: '1 worktree' })).toBeTruthy();
    expect(stored()).toStrictEqual(['web']);
    await user.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(stored()).toStrictEqual([]);
  });

  // Invariant: the stored expansion is restored on mount.
  it('restores an expanded card from storage', () => {
    renderCard(sharedWeb(), [], ['web']);
    expect(screen.getByRole('button', { name: 'web details' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('list', { name: 'Routes' })).toBeTruthy();
  });

  // Invariant: corrupt stored data renders collapsed and is reported with a warning, never thrown.
  it('corrupt storage renders collapsed and warns without throwing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    localStorage.setItem(EXPANDED_CARDS_KEY, '{bad');
    renderCard(sharedWeb());
    expect(screen.getByRole('button', { name: 'web details' }).getAttribute('aria-expanded')).toBe('false');
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  // Invariant: a refusing localStorage never breaks the card; toggling still works in memory and warns.
  it('a throwing storage renders collapsed, still toggles, and warns', async () => {
    const user = userEvent.setup();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const deny = () => { throw new Error('denied'); };
    vi.stubGlobal('localStorage', { getItem: deny, setItem: deny });
    renderCard(sharedWeb());
    const toggle = screen.getByRole('button', { name: 'web details' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await user.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  // Invariant: a card with nothing to reveal has no toggle.
  it('a stopped card with no worktrees has no toggle', () => {
    renderCard(app({ id: 'web', status: 'stopped' }));
    expect(screen.queryByRole('button', { name: 'web details' })).toBeNull();
  });

  // Invariant: auto-share outcomes in flight or failed are visible on a collapsed card.
  it.each([
    ['failed', /Auto-share failed/],
    ['pending', /Sharing automatically…/],
  ] as const)('autoShareStatus %s shows while collapsed', (status, text) => {
    renderCard(app({ id: 'web', status: 'running', autoShareStatus: status, autoShareError: 'boom' }));
    expect(screen.getByText(text)).toBeTruthy();
  });

  // Invariant: a worktree subcard is expanded and stored under its own id.
  it('a subcard is keyed by its own id', async () => {
    const user = userEvent.setup();
    const sub = { ...wt(), status: 'running' as const, routes: [{ name: 'Main', path: '/', urls: ['http://127.0.0.1:5001/'] }] };
    renderCard(app({ id: 'web' }), [sub], ['web']);
    await user.click(screen.getByRole('button', { name: '1 worktree' }));
    await user.click(screen.getByRole('button', { name: 'web — feat details' }));
    expect(stored()).toStrictEqual(['web', 'web:k']);
  });

  // Invariant: a write drops the ids of apps that are not in the listing.
  it('prunes ids missing from the listing on write', async () => {
    const user = userEvent.setup();
    renderCard(sharedWeb(), [], ['gone', 'web']);
    await user.click(screen.getByRole('button', { name: 'web details' }));
    expect(stored()).toStrictEqual([]);
  });

  // Invariant: with several routes each gets its own named Open in the controls row, collapsed.
  it('several routes: one Open per route, each named, while collapsed', () => {
    renderCard(app({ id: 'web', status: 'running', routes: [
      { name: 'Main', path: '/', urls: ['http://127.0.0.1:5000/'] },
      { name: 'Editor', path: '/editor.html', urls: ['http://127.0.0.1:5000/editor.html'] },
    ] }));
    const main = screen.getByRole('link', { name: 'Open Main' });
    expect(main.getAttribute('href')).toBe('http://127.0.0.1:5000/');
    expect(main.textContent).toBe('Open');
    expect(screen.getByRole('link', { name: 'Open Editor' }).getAttribute('href')).toBe('http://127.0.0.1:5000/editor.html');
  });

  // Invariant: an expanded LAN share with auth off offers Edit, and Edit opens the login form (the only way to turn auth back on).
  it('Edit on an auth-off LAN share opens the Edit share login form', async () => {
    const user = userEvent.setup();
    renderCard(app({ id: 'web', status: 'running', tunnel: { kind: 'lan', url: 'http://192.0.2.1:5001', auth: false, links: [link('http://192.0.2.1:5001')] } }), [], ['web']);
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByRole('form', { name: 'Edit share login' })).toBeTruthy();
  });

  // Invariant: a failed auto-share with no routes or worktrees shows its alert but gives no chevron.
  it('a transient share view alone gives no details toggle', () => {
    renderCard(app({ id: 'web', status: 'running', autoShareStatus: 'failed', autoShareError: 'boom', routes: [] }));
    expect(screen.getByText(/Auto-share failed/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'web details' })).toBeNull();
  });

  // Invariant: routeRows() is gated on status, so a stopped or starting app has no route rows and no toggle, even with route definitions (the backend's shape for a non-running app).
  it.each(['stopped', 'starting'] as const)('a %s app with route definitions has no details toggle', (status) => {
    renderCard(app({ id: 'web', status, routes: [{ name: 'Main', path: '/', urls: [] }] }));
    expect(screen.queryByRole('button', { name: 'web details' })).toBeNull();
  });

  // Invariant: a localStorage whose access throws still renders collapsed, toggles in memory, and warns naming the key.
  it('an inaccessible localStorage renders collapsed, toggles, and warns naming the key', async () => {
    const user = userEvent.setup();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const desc = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', { configurable: true, get: () => { throw new Error('sandboxed'); } });
    try {
      renderCard(sharedWeb());
      const toggle = screen.getByRole('button', { name: 'web details' });
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      await user.click(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(warn.mock.calls.some((c) => String(c[0]).includes(EXPANDED_CARDS_KEY))).toBe(true);
    } finally {
      if (desc) Object.defineProperty(window, 'localStorage', desc);
      warn.mockRestore();
    }
  });
});

describe('pin controls', () => {
  const pinNames = () => screen.queryAllByRole('button', { name: /^(Pin|Move) / }).map((b) => b.getAttribute('aria-label'));

  // Invariant: a project card has the pin button in every status.
  it.each(['stopped', 'starting', 'running', 'ready', 'crashed'] as const)('a %s project card has a pin button', (status) => {
    renderCard(app({ id: 'web', status }));
    expect(pinNames()).toStrictEqual(['Pin web']);
  });

  // Invariant: worktree subcards and the always-on card have no pin controls.
  it('a worktree subcard and the always-on card have none', () => {
    renderCard(app({ id: 'host', alwaysOn: true, status: 'running' }));
    expect(pinNames()).toStrictEqual([]);
    stubFetch({ 'GET api/apps': listing([]) });
    render(<HubProvider><AppCard app={app({ id: 'web:k', isWorktree: true, branch: 'k' })} subcard /></HubProvider>);
    expect(pinNames()).toStrictEqual([]);
  });

  // Invariant: the grip appears only on a pinned card.
  it('the grip appears only when pinned', async () => {
    const web = app({ id: 'web' });
    stubFetch({ 'GET api/apps': listing([web, app({ id: 'api' })], { pins: ['web'] }) });
    render(<HubProvider><AppCard app={web} /><AppCard app={app({ id: 'api' })} /></HubProvider>);
    await waitFor(() => expect(pinNames()).toStrictEqual(['Move web', 'Pin web', 'Pin api']));
  });
});
