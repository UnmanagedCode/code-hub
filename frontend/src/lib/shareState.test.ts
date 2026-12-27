import { expect, test } from 'vitest';
import {
  mergeSharePatch, pausedNotice, pickLink, resolveFixedPortNotice, resolveCredNote,
  PASSWORD_MASK, credRowValues, pruneDrafts, credDraftFor, credPasswordPlaceholder, credPatchBody, credFieldsShown,
  resolveTlsReshareNote, sharePanelView, shareModes, shareChooserModes, tlsChanging, qrImageSrc, resolveLanReachNotice, qrUseful,
} from './shareState';
import type { App, AppStatus, FunnelPort, RelayInfo, ShareState, Tunnel } from './types';
import { app, link } from '@/test/fixtures';

// These cover the client behaviors the server tests can't: how the share panel
// chooses between the in-memory share response (`s`, the UI's share state,
// wiped on a full UI refresh) and the persisted tunnelInfo (app.tunnel from
// list()), and which route's link it shows.

test('mergeSharePatch: folds the edited login into the share state', () => {
  const cur = { username: 'hub', password: 'old', passwordIsDefault: true };
  mergeSharePatch(cur, { username: 'alice', password: 'newpass', passwordIsDefault: false });
  expect(cur).toStrictEqual({ username: 'alice', password: 'newpass', passwordIsDefault: false });
});

test('mergeSharePatch: no-op when no share state is on screen', () => {
  expect(() => mergeSharePatch(null, { auth: false })).not.toThrow();
  expect(() => mergeSharePatch(undefined, { auth: false })).not.toThrow();
});

// --- Fixed-port fallback notice ---
//
// The asymmetry between the three holder cases is the security-relevant part:
// only 'other' is an established all-clear, so only 'other' may stay quiet.

const LAN_APP = { port: 3000 };
const fallback = (fixedPortHolder: Tunnel['fixedPortHolder']): Partial<Tunnel> => ({ kind: 'lan', fixedPortFallback: true, proxyPort: 51234, fixedPortHolder });

test('resolveFixedPortNotice: an UNKNOWN holder still warns — not knowing must not mean silence', () => {
  // The regression this exists for: probeWildcardHold can't run at all on a
  // host with no loopback aliases (macOS/Windows), so it returns inconclusive
  // for every port. Treating that as an all-clear would silently drop the
  // warning for an app that genuinely is answering ungated on the LAN.
  const notice = resolveFixedPortNotice(LAN_APP, fallback('unknown'))!;
  expect(notice.level).toBe('warn');
  expect(notice.text).toMatch(/NO authentication/);
  expect(notice.text).toMatch(/3000/);
  expect(notice.text).toMatch(/51234/);
  // ...but it must not assert the app IS exposed — only what follows if it is.
  expect(notice.text).toMatch(/could not identify what holds it/);
  expect(notice.text).toMatch(/If this app binds all interfaces/);
});

test('resolveFixedPortNotice: an APP holder warns without overclaiming certainty', () => {
  const notice = resolveFixedPortNotice(LAN_APP, fallback('app'))!;
  expect(notice.level).toBe('warn');
  expect(notice.text).toMatch(/NO authentication/);
  // share() only knows the start command's wrapper is alive, not that the
  // app's own listener is still up, so this must read as near-certain rather
  // than as established fact.
  expect(notice.text).toMatch(/almost certainly/);
});

test('resolveFixedPortNotice: an OTHER holder is a neutral note making no claim about the app', () => {
  const notice = resolveFixedPortNotice(LAN_APP, fallback('other'))!;
  expect(notice.level).toBe('note');
  expect(notice.text).not.toMatch(/NO authentication/);
  expect(notice.text).toMatch(/not by this app/);
});

test('resolveFixedPortNotice: nothing to say without a LAN fixed-port fallback', () => {
  expect(resolveFixedPortNotice(LAN_APP, null)).toBe(null);
  expect(resolveFixedPortNotice(LAN_APP, { kind: 'lan', fixedPortFallback: false, fixedPortHolder: null })).toBe(null);
  // A tunnel share never has a fixed-port fallback to report.
  expect(resolveFixedPortNotice(LAN_APP, { kind: 'tunnel', fixedPortFallback: true, fixedPortHolder: 'app' })).toBe(null);
});

// --- resolveCredNote: the panel's "how is this reachable" line ---

// The regression this feature exists to avoid: before resolveCredNote, the
// panel branched on `kind !== 'lan'`, so a tailscale share rendered as a
// cloudflared tunnel — wrong about who terminates TLS and wrong about whether
// the URL survives a re-share.
test('resolveCredNote: a tailscale share names Tailscale, never "via public tunnel"', () => {
  const note = resolveCredNote({ kind: 'tailscale', url: 'https://node.tailnet.ts.net', auth: true });
  expect(note).not.toMatch(/public tunnel/);
  expect(note).toMatch(/Tailscale Funnel/);
});

// Invariant: a tailscale share's note names its Funnel port, so a share on 8443 isn't mistaken for the default.
test('resolveCredNote: a tailscale share with a funnelPort names the port', () => {
  expect(resolveCredNote({ kind: 'tailscale', url: 'https://node.tailnet.ts.net:8443', auth: true, funnelPort: 8443 })).toMatch(/port 8443/);
  expect(resolveCredNote({ kind: 'tailscale', url: 'https://node.tailnet.ts.net', auth: true, funnelPort: 443 })).toMatch(/port 443/);
});

test('resolveCredNote: a cloudflared tunnel share still reads "via public tunnel"', () => {
  expect(resolveCredNote({ kind: 'tunnel', url: 'https://x.trycloudflare.com', auth: true })).toBe('via public tunnel');
  // Kind absent (a pre-kind share response) keeps the historical default.
  expect(resolveCredNote({ url: 'https://x.trycloudflare.com' })).toBe('via public tunnel');
});

// The four LAN arms (auth x tls), pinned exactly as they read today: the
// no-auth ones must keep saying anyone on the network can reach the app, and
// the plain-HTTP one must keep saying credentials are not encrypted.
test('resolveCredNote: the four LAN arms are unchanged by the tailscale split', () => {
  expect(resolveCredNote({ kind: 'lan', url: 'https://192.0.2.1:5001', auth: true })).toBe('via LAN (HTTPS, self-signed — your browser warns on first visit)');
  expect(resolveCredNote({ kind: 'lan', url: 'http://192.0.2.1:5001', auth: true })).toBe('via LAN (plain HTTP — credentials are not encrypted in transit)');
  expect(resolveCredNote({ kind: 'lan', url: 'https://192.0.2.1:5001', auth: false })).toBe('via LAN (HTTPS, self-signed — your browser warns on first visit), no authentication — anyone on the network can reach this app');
  expect(resolveCredNote({ kind: 'lan', url: 'http://192.0.2.1:5001', auth: false })).toBe('via LAN, no authentication — anyone on the network can reach this app');
});

test('credRowValues: a default password is shown masked but Copy gets the real one; others are plaintext', () => {
  expect(PASSWORD_MASK).toBe('••••••••');
  expect(credRowValues({ password: 'real', passwordIsDefault: true })).toStrictEqual({ display: PASSWORD_MASK, copy: 'real' });
  expect(credRowValues({ password: 'gen', passwordIsDefault: false })).toStrictEqual({ display: 'gen', copy: 'gen' });
  expect(credRowValues({ password: 'gen' })).toStrictEqual({ display: 'gen', copy: 'gen' });
});

test('pruneDrafts: drops drafts for ids no longer listed, keeps the rest', () => {
  const drafts = { a: { username: 'x' }, gone: { username: 'y' }, 'p:wt': {} };
  pruneDrafts(drafts, [{ id: 'a' }, { id: 'b' }]);
  expect(drafts).toStrictEqual({ a: { username: 'x' } });
  const empty = {};
  pruneDrafts(empty, []);
  expect(empty).toStrictEqual({});
});

test('credDraftFor: a default password starts blank (never in the DOM); LAN also carries auth/tls; save-as-default starts unticked', () => {
  expect(credDraftFor({ username: 'u', password: 'real', passwordIsDefault: true }, 'tunnel')).toStrictEqual({ username: 'u', password: '' });
  expect(credDraftFor({ username: 'u', password: 'gen' }, 'tailscale')).toStrictEqual({ username: 'u', password: 'gen' });
  expect(credDraftFor({ username: 'u', password: 'real', passwordIsDefault: true, auth: true, tls: false }, 'lan')).toStrictEqual({ auth: true, tls: false, username: 'u', password: '' });
  expect(credDraftFor({ username: null, password: null, auth: false }, 'lan')).toStrictEqual({ auth: false, tls: true, username: '', password: '' });
});

test('credFieldsShown: always for tunnel/tailscale; for LAN only while auth is on', () => {
  for (const kind of ['tunnel', 'tailscale'] as const) {
    expect(credFieldsShown({ auth: false }, kind)).toBe(true);
    expect(credFieldsShown({}, kind)).toBe(true);
  }
  expect(credFieldsShown({ auth: true }, 'lan')).toBe(true);
  expect(credFieldsShown({ auth: false }, 'lan')).toBe(false);
});

test('credPasswordPlaceholder: masked hint for a default, keep hint when blank, none once typed', () => {
  const masked = { passwordIsDefault: true };
  expect(credPasswordPlaceholder({ password: '' }, masked)).toBe('•••••••• (default — type to replace)');
  expect(credPasswordPlaceholder({ password: 'x' }, masked)).toBe('');
  expect(credPasswordPlaceholder({ password: '' }, {})).toBe('leave blank to keep current');
  expect(credPasswordPlaceholder({ password: 'x' }, {})).toBe('');
});

test('credPatchBody: omits blanks; onlyChanged omits unchanged; null when empty', () => {
  const shared = { username: 'u', password: 'p' };
  expect(credPatchBody({ username: 'u', password: '' }, shared, { onlyChanged: false })).toStrictEqual({ username: 'u' });
  expect(credPatchBody({ username: 'u', password: 'p' }, shared, { onlyChanged: true })).toStrictEqual(null);
  expect(credPatchBody({ username: 'v', password: 'p' }, shared, { onlyChanged: true })).toStrictEqual({ username: 'v' });
  expect(credPatchBody({ username: 'u', password: 'q' }, shared, { onlyChanged: true })).toStrictEqual({ password: 'q' });
  expect(credPatchBody({ username: '', password: '' }, shared, { onlyChanged: false })).toBe(null);
});

// Invariant: the live share's Edit never writes the stored login — no body carries saveAsDefault.
test('credPatchBody: never emits saveAsDefault', () => {
  const shared = { username: 'u', password: 'p' };
  for (const onlyChanged of [true, false]) {
    for (const body of [credPatchBody({ username: 'v', password: 'q' }, shared, { onlyChanged }), credPatchBody({ username: 'u', password: 'p' }, shared, { onlyChanged })]) {
      expect(body && 'saveAsDefault' in body).toBeFalsy();
    }
  }
});

test('resolveTlsReshareNote: the three wordings, keyed on a stored default password', () => {
  expect(resolveTlsReshareNote(false, { hasPassword: true })).toBe('Changing TLS re-shares the app — new link & QR.');
  expect(resolveTlsReshareNote(true, app({ settings: { username: null, hasPassword: true, autoStart: false, autoShare: null, port: null } }).settings)).toBe("Changing TLS re-shares the app — new link & QR, and the login resets to this app's default (type below to override).");
  expect(resolveTlsReshareNote(true, null)).toBe('Changing TLS re-shares the app — new link & QR, and the password resets (set one below to keep it).');
  // Keyed on a stored default PASSWORD: a username-only default still gets a random password on re-share.
  expect(resolveTlsReshareNote(true, { hasPassword: false })).toBe(resolveTlsReshareNote(true, null));
});

test('mergeSharePatch carries passwordIsDefault', () => {
  const cur = { password: 'real', passwordIsDefault: true };
  mergeSharePatch(cur, { password: 'edited', passwordIsDefault: false });
  expect(cur.passwordIsDefault).toBe(false);
  const cur2 = { passwordIsDefault: true };
  mergeSharePatch(cur2, { auth: true }); // absent → untouched
  expect(cur2.passwordIsDefault).toBe(true);
});

// --- sharePanelView: what the panel shows, in the precedence the panel renders ---

const LIVE: Tunnel = { kind: 'tunnel', url: 'https://x.trycloudflare.com', auth: true, username: 'hub', password: 'pw', links: [link('https://x.trycloudflare.com', { openUrl: 'https://x.trycloudflare.com/?__hubauth=T', qrSvg: '<svg>live</svg>' })] };
const appWith = (tunnel: Tunnel | null, port?: number, auto: Pick<App, 'autoShareStatus' | 'autoShareError'> = { autoShareStatus: null, autoShareError: null }, status: AppStatus = 'running') =>
  ({ status, tunnel, port, manifestError: null, sourceMissing: false, manifestPort: null as number | null, settings: app().settings, ...auto });

// Invariant: the share of an app that is down is the paused view, over every other state of the panel; an app that is
// starting or up keeps the normal panel, and a down app without a share has no paused view.
test('sharePanelView: paused comes first, for a down app with a share only', () => {
  const at = (status: AppStatus, tunnel: Tunnel | null = LIVE) => appWith(tunnel, undefined, undefined, status);
  const states: (ShareState | undefined)[] = [undefined, { choosing: true }, 'loading', { error: 'boom' }, LIVE];
  for (const status of ['stopped', 'crashed'] as const) {
    for (const s of states) expect(sharePanelView(s, at(status), false, 'host')).toStrictEqual({ view: 'paused', url: LIVE.url, startResumes: true });
    expect(sharePanelView(undefined, at(status, null), false, 'host').view).toBe('none');
  }
  for (const status of ['starting', 'ready', 'running', 'unconfirmed'] as const) {
    expect(sharePanelView(undefined, at(status), false, 'host').view).toBe('active');
  }
});

// Invariant: a paused share promises nothing about Start when the app can't be started, or when its own LAN share is on
// the port it starts on or crashed on and so may be what stops it.
test('sharePanelView: paused carries whether to promise that Start brings the link back', () => {
  const down = appWith(LIVE, undefined, undefined, 'stopped');
  for (const over of [{ sourceMissing: true }, { manifestError: 'bad json' }]) {
    expect(sharePanelView(undefined, { ...down, ...over }, false, 'host')).toMatchObject({ view: 'paused', startResumes: false });
  }
  const stored = { ...down.settings, port: 3000 };
  const promised = (tunnel: Tunnel, over: object) => sharePanelView(undefined, { ...down, tunnel, ...over }, false, 'host');
  const lan: Tunnel = { ...LIVE, kind: 'lan', proxyPort: 3000 };
  for (const over of [{ manifestPort: 3000 }, { settings: stored, manifestPort: 4000 }, { status: 'crashed', port: 3000 }]) {
    expect(promised(lan, over)).toMatchObject({ view: 'paused', startResumes: false });
    expect(promised({ ...lan, proxyPort: 3001 }, over)).toMatchObject({ startResumes: true });
    expect(promised({ ...lan, kind: 'tunnel' }, over)).toMatchObject({ startResumes: true });
  }
  expect(promised(lan, { settings: { ...stored, port: 4000 }, manifestPort: 3000 })).toMatchObject({ startResumes: true });
});

// Invariant: the panel says why a paused share forwards nothing, differently while starting, and nothing for a live one.
test('pausedNotice: set exactly while the share is paused', () => {
  const starting = pausedNotice({ status: 'starting' }, { paused: true });
  const waiting = pausedNotice({ status: 'unconfirmed' }, { paused: true });
  expect(starting).toBeTruthy();
  expect(waiting).toBeTruthy();
  expect(starting).not.toBe(waiting);
  expect(pausedNotice({ status: 'running' }, { paused: false })).toBe(null);
  expect(pausedNotice({ status: 'running' }, {})).toBe(null);
});

// Invariant: the picker beats everything, then a share in flight, then a failed share — even over a
// live app.tunnel, so the failure is seen — then nothing, and only then the live share.
test('sharePanelView: choosing > loading > error (over a live tunnel) > none > active', () => {
  expect(sharePanelView({ choosing: true }, appWith(LIVE), false, 'container')).toStrictEqual({ view: 'choosing', funnel: false });
  expect(sharePanelView('loading', appWith(LIVE), false, 'container')).toStrictEqual({ view: 'loading' });
  expect(sharePanelView({ error: 'boom' }, appWith(LIVE), false, 'container')).toStrictEqual({ view: 'error', error: 'boom' });
  expect(sharePanelView(undefined, appWith(null), false, 'container')).toStrictEqual({ view: 'none' });
  expect(sharePanelView(undefined, appWith(LIVE), false, 'container').view).toBe('active');
});

// Invariant: the panel shows an auto-share in flight or its failure only while nothing better applies — a live
// share wins over a failed auto-share, and a client-side share failure wins over a pending one.
test('sharePanelView: autoPending and autoFailed precedence', () => {
  const pending = { autoShareStatus: 'pending' as const, autoShareError: null };
  const failed = { autoShareStatus: 'failed' as const, autoShareError: 'funnel held' };
  expect(sharePanelView(undefined, appWith(null, undefined, pending), false, 'container')).toStrictEqual({ view: 'autoPending' });
  expect(sharePanelView(undefined, appWith(null, undefined, failed), false, 'container')).toStrictEqual({ view: 'autoFailed', error: 'funnel held' });
  expect(sharePanelView(undefined, appWith(LIVE, undefined, failed), false, 'container').view).toBe('active');
  expect(sharePanelView({ error: 'boom' }, appWith(null, undefined, pending), false, 'container')).toStrictEqual({ view: 'error', error: 'boom' });
  expect(sharePanelView('loading', appWith(null, undefined, failed), false, 'container')).toStrictEqual({ view: 'loading' });
  expect(sharePanelView({ choosing: true }, appWith(null, undefined, pending), false, 'container')).toStrictEqual({ view: 'choosing', funnel: false });
});

// Invariant: the share response supplies the links until the listing has the share; from then on the listing's win.
test('sharePanelView: links come from the reply before the listing has the share, then from the listing', () => {
  const reply: ShareState = { ...LIVE, links: [link('https://x.trycloudflare.com', { openUrl: 'https://x.trycloudflare.com/?__hubauth=S', qrSvg: '<svg>s</svg>' })] };
  const v = sharePanelView(reply, appWith(null), false, 'container');
  if (v.view !== 'active') throw new Error(v.view);
  expect(v.links.map((l) => [l.openUrl, l.qrSvg])).toStrictEqual([['https://x.trycloudflare.com/?__hubauth=S', '<svg>s</svg>']]);
  const over = sharePanelView(reply, appWith(LIVE), false, 'container');
  if (over.view !== 'active') throw new Error(over.view);
  expect(over.links.map((l) => [l.openUrl, l.qrSvg])).toStrictEqual([['https://x.trycloudflare.com/?__hubauth=T', '<svg>live</svg>']]);
});

// Invariant: the chosen route's link is picked, and the first one when nothing is chosen or the chosen route is gone.
test('pickLink: the chosen link, else the first', () => {
  const v = sharePanelView(undefined, appWith({ ...LIVE, links: [
    link('https://h', { name: 'Main', path: '/' }), link('https://h/edit', { name: 'Editor', path: '/edit' }),
  ] }), false, 'container');
  if (v.view !== 'active') throw new Error(v.view);
  const [main, editor] = v.links;
  expect(pickLink(v.links, editor.key)).toBe(editor);
  expect(pickLink(v.links, undefined)).toBe(main);
  expect(pickLink(v.links, 'gone')).toBe(main);
});

// Invariant: Edit is offered on every LAN share (it is the only way back to auth on), and elsewhere only
// with creds; the creds area shows while editing, or when the share has creds to show.
test('sharePanelView: canEdit for LAN even with auth off; showCreds follows creds or an open form', () => {
  const lanOff: Tunnel = { kind: 'lan', url: 'http://192.0.2.1:5001', auth: false, username: 'hub', password: 'pw', links: [] };
  const off = sharePanelView(undefined, appWith(lanOff), false, 'container');
  if (off.view !== 'active') throw new Error(off.view);
  expect(off.canEdit).toBe(true);
  expect(off.showCreds).toBe(false);
  const editing = sharePanelView(undefined, appWith(lanOff), true, 'container');
  if (editing.view !== 'active') throw new Error(editing.view);
  expect(editing.showCreds).toBe(true);

  const live = sharePanelView(undefined, appWith(LIVE), false, 'container');
  if (live.view !== 'active') throw new Error(live.view);
  expect(live.canEdit).toBe(true);
  expect(live.showCreds).toBe(true);
  const noCreds = sharePanelView(undefined, appWith({ ...LIVE, password: null }), false, 'container');
  if (noCreds.view !== 'active') throw new Error(noCreds.view);
  expect(noCreds.canEdit).toBe(false);
  expect(noCreds.showCreds).toBe(false);
});

// Invariant: a link's further addresses are the ones past the first; the fixed-port notice reads the app's port.
test('sharePanelView: extraUrls and the fixed-port notice', () => {
  const urls = ['https://192.0.2.1:5001/app/', 'https://198.51.100.2:5001/app/'];
  const lan: Tunnel = { kind: 'lan', url: 'https://192.0.2.1:5001', auth: true, fixedPortFallback: true, fixedPortHolder: 'other', proxyPort: 5001, links: [link(urls[0], { urls })] };
  const v = sharePanelView(undefined, appWith(lan, 3000), false, 'container');
  if (v.view !== 'active') throw new Error(v.view);
  expect(v.kind).toBe('lan');
  expect(v.links[0].url).toBe(urls[0]);
  expect(v.links[0].extraUrls).toStrictEqual([urls[1]]);
  expect(v.fixedPortNotice?.level).toBe('note');
  expect(v.fixedPortNotice?.text).toMatch(/3000/);
});

// Invariant: LAN is always pickable; cloudflared and tailscale say why when they aren't.
test('shareModes: order, and a reason exactly when a mode is unavailable', () => {
  expect(shareModes(true, true).map((m) => [m.mode, m.label, m.disabledReason])).toStrictEqual([
    ['lan', 'LAN', null], ['tunnel', 'cloudflared', null], ['tailscale', 'tailscale', null],
  ]);
  expect(shareModes(false, false).map((m) => m.disabledReason)).toStrictEqual([null, 'cloudflared not installed', 'tailscale not available']);
});

// Invariant: only a LAN draft whose TLS differs from the live share's (absent = on) is a TLS change.
test('tlsChanging: a LAN draft differing from the live TLS; never a draft without tls', () => {
  const draft = (tls?: boolean) => ({ username: '', password: '', ...(tls === undefined ? {} : { auth: true, tls }) });
  expect(tlsChanging(draft(true), { tls: true })).toBe(false);
  expect(tlsChanging(draft(false), { tls: true })).toBe(true);
  expect(tlsChanging(draft(true), { tls: false })).toBe(true);
  expect(tlsChanging(draft(true), {})).toBe(false);
  expect(tlsChanging(draft(false), {})).toBe(true);
  expect(tlsChanging(draft(), { tls: false })).toBe(false);
});

// Invariant: the QR reaches the page only as a data: image of an SVG document, never as markup.
test('qrImageSrc: an SVG becomes a data: URL; anything else is null', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>';
  const src = qrImageSrc(svg);
  expect(src).toBe(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
  expect(decodeURIComponent(String(src).slice('data:image/svg+xml;charset=utf-8,'.length))).toBe(svg);
  expect(qrImageSrc('  \n<svg/>')).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
  expect(qrImageSrc('<img src=x onerror=alert(1)>')).toBe(null);
  expect(qrImageSrc('<html><svg/></html>')).toBe(null);
  expect(qrImageSrc('')).toBe(null);
  expect(qrImageSrc(null)).toBe(null);
  expect(qrImageSrc(42)).toBe(null);
});

// --- LAN reach from a container: the host relay and the container-internal flag ---

const relay = (over: Partial<RelayInfo> = {}): RelayInfo => ({ state: 'up', error: null, port: 7100, requestedPort: null, portFallback: false, ...over });
const lanShare = (over: Partial<Tunnel> = {}): Tunnel => ({ kind: 'lan', url: 'https://192.168.1.20:7100', auth: true, links: [link('https://192.168.1.20:7100', { qrSvg: '<svg>qr</svg>' })], ...over });

// Invariant: each relay state maps to its notice level and says what the user needs — host exposure with the
// port fallback when it happened, a retrying outage with its reason when there is one (and no empty parenthesis
// when there isn't) — a retry promised only while one is coming (recovery 'retrying'), else the wait for the
// relay's host.json to change or for the port to be bound — the failure reason (plus the container sentence when the
// addresses are container-internal), the container warning with no relay, and nothing otherwise.
test('resolveLanReachNotice: one row per relay state', () => {
  const up = resolveLanReachNotice(lanShare({ relay: relay() }), 'container');
  expect(up?.level).toBe('note');
  expect(up?.text).toMatch(/host's LAN through the code-hub relay/);
  expect(up?.text).not.toMatch(/busy/);
  const fallback = resolveLanReachNotice(lanShare({ relay: relay({ requestedPort: 8080, port: 41000, portFallback: true }) }), 'container');
  expect(fallback?.level).toBe('note');
  expect(fallback?.text).toMatch(/Port 8080 was busy on the host, so it is on port 41000/);

  const down = resolveLanReachNotice(lanShare({ relay: relay({ state: 'down', error: 'connect ECONNREFUSED 10.0.0.1:7077' }) }), 'container');
  expect(down?.level).toBe('warn');
  expect(down?.text).toMatch(/host relay isn't connected \(connect ECONNREFUSED 10\.0\.0\.1:7077\); code-hub keeps retrying/);
  const downNoReason = resolveLanReachNotice(lanShare({ relay: relay({ state: 'down', error: null }) }), 'container');
  expect(downNoReason?.text).toMatch(/host relay isn't connected; code-hub keeps retrying/);
  expect(downNoReason?.text).not.toMatch(/\(/);

  // Only a retrying state promises a retry: an unusable host.json waits for the
  // file to change, and a connected relay that hasn't bound the port yet says so.
  const waitingFile = resolveLanReachNotice(lanShare({ relay: relay({ state: 'down', error: 'the relay on the host speaks protocol 1', recovery: 'relay-file' }) }), 'container');
  expect(waitingFile?.level).toBe('warn');
  expect(waitingFile?.text).toMatch(/host relay can't be used \(the relay on the host speaks protocol 1\); code-hub waits for the relay's host\.json to change/);
  expect(waitingFile?.text).not.toMatch(/retrying/);
  const binding = resolveLanReachNotice(lanShare({ relay: relay({ state: 'down', error: 'waiting for the relay to bind the port', recovery: 'binding' }) }), 'container');
  expect(binding?.text).toMatch(/hasn't confirmed this share's port yet/);
  expect(binding?.text).not.toMatch(/retrying|isn't connected/);
  const retrying = resolveLanReachNotice(lanShare({ relay: relay({ state: 'down', error: 'connect ECONNREFUSED', recovery: 'retrying' }) }), 'container');
  expect(retrying?.text).toMatch(/isn't connected \(connect ECONNREFUSED\); code-hub keeps retrying/);

  const failed = resolveLanReachNotice(lanShare({ relay: relay({ state: 'failed', error: 'connect ECONNREFUSED' }) }), 'container');
  expect(failed?.level).toBe('warn');
  expect(failed?.text).toMatch(/Host exposure failed: connect ECONNREFUSED/);
  expect(failed?.text).not.toMatch(/internal to code-hub's container/);
  const failedInContainer = resolveLanReachNotice(lanShare({ relay: relay({ state: 'failed', error: 'x' }), containerInternal: true }), 'container');
  expect(failedInContainer?.text).toMatch(/Host exposure failed: x.*internal to code-hub's container/);

  const bare = resolveLanReachNotice(lanShare({ relay: null, containerInternal: true }), 'container');
  expect(bare?.level).toBe('warn');
  expect(bare?.text).toMatch(/internal to code-hub's container.*host relay.*cloudflared or tailscale/);

  // The wording follows the environment: a WSL 2 VM is not "container".
  const wsl = resolveLanReachNotice(lanShare({ relay: null, containerInternal: true }), 'wsl');
  expect(wsl?.text).toMatch(/WSL/);
  expect(wsl?.text).not.toMatch(/container/);

  expect(resolveLanReachNotice(lanShare({ relay: null, containerInternal: false }), 'container')).toBe(null);
  expect(resolveLanReachNotice({ kind: 'tunnel', url: 'https://x', relay: relay({ state: 'failed', error: 'x' }), containerInternal: true }, 'container')).toBe(null);
  expect(resolveLanReachNotice(null, 'container')).toBe(null);
});

// Invariant: the QR is useless only while the addresses are container-internal and the relay isn't carrying them.
test('qrUseful: false only for a container-internal share without a relay that is up', () => {
  expect(qrUseful(lanShare({ containerInternal: true, relay: null }))).toBe(false);
  expect(qrUseful(lanShare({ containerInternal: true, relay: relay({ state: 'down' }) }))).toBe(false);
  expect(qrUseful(lanShare({ containerInternal: true, relay: relay({ state: 'failed', error: 'x' }) }))).toBe(false);
  expect(qrUseful(lanShare({ containerInternal: true, relay: relay() }))).toBe(true);
  expect(qrUseful(lanShare({ containerInternal: false, relay: null }))).toBe(true);
  expect(qrUseful(lanShare())).toBe(true);
});

// Invariant: the panel drops the QR (but keeps the Open link) when it isn't useful, and carries the reach notice.
test('sharePanelView: nulls qrSvg for a container-internal share and carries the reach notice', () => {
  const internal = sharePanelView(undefined, appWith(lanShare({ containerInternal: true, relay: null })), false, 'container');
  expect(internal.view).toBe('active');
  if (internal.view !== 'active') return;
  expect(internal.links[0].qrSvg).toBe(null);
  expect(internal.links[0].openUrl).toBe('https://192.168.1.20:7100');
  expect(internal.reachNotice?.level).toBe('warn');
  const relayed = sharePanelView(undefined, appWith(lanShare({ containerInternal: false, relay: relay() })), false, 'container');
  if (relayed.view !== 'active') throw new Error('not active');
  expect(relayed.links[0].qrSvg).toBe('<svg>qr</svg>');
  expect(relayed.reachNotice?.level).toBe('note');
});


// Invariant: the picker disables tailscale exactly when every Funnel port is held by ANOTHER app — a port this app
// holds stays a choice (a re-share) — and an unavailable tailscale keeps its own reason.
test('shareChooserModes: tailscale is disabled only when every Funnel port is held by another app', () => {
  const held = (holders: (string | null)[]): FunnelPort[] => [443, 8443, 10000].map((port, i) => ({ port, holder: holders[i] }));
  const tailscale = (ports: FunnelPort[], available = true) => shareChooserModes(true, available, ports, 'me').find((m) => m.mode === 'tailscale')!.disabledReason;
  expect(tailscale(held(['a', 'b', 'c']))).toBe('all Funnel ports in use');
  expect(tailscale(held(['a', 'b', 'me']))).toBe(null);
  expect(tailscale(held(['a', null, 'c']))).toBe(null);
  expect(tailscale(held(['a', 'b', 'c']), false)).toBe('tailscale not available');
  expect(shareChooserModes(true, true, held(['a', 'b', 'c']), 'me').filter((m) => m.mode !== 'tailscale')).toStrictEqual(shareModes(true, true).filter((m) => m.mode !== 'tailscale'));
});

// Invariant: the picker state carries whether its Funnel port row is open.
test('sharePanelView: choosing reports whether the Funnel port row is open', () => {
  expect(sharePanelView({ choosing: true, funnel: true }, appWith(null), false, 'container')).toStrictEqual({ view: 'choosing', funnel: true });
  expect(sharePanelView({ choosing: true }, appWith(null), false, 'container')).toStrictEqual({ view: 'choosing', funnel: false });
});
