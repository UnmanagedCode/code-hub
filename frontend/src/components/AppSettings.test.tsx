import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import type { App as AppT, AppSettings } from '@/lib/types';
import { portError, portNote, portPlaceholder } from '@/lib/settingsForm';
import { app, json, link, listing, says, stubFetch, type Call } from '@/test/fixtures';

afterEach(() => { vi.unstubAllGlobals(); });

const settings = (over: Partial<AppSettings> = {}): AppSettings => ({ username: null, hasPassword: false, autoStart: false, autoShare: null, port: null, ...over });
const puts = (calls: Call[]) => calls.filter((c) => c.method === 'PUT');
const gets = (calls: Call[]) => calls.filter((c) => c.method === 'GET' && c.url === 'api/apps').length;

const closed = () => expect(screen.queryByRole('form', { name: 'App settings' })).toBeNull();

async function openSettings(apps: AppT[], name = 'web', extra: Record<string, unknown> = {}) {
  const user = userEvent.setup();
  const stub = stubFetch({ 'GET api/apps': listing(apps, { tailscaleAvailable: true }), 'PUT api/apps/web/settings': { id: 'web' }, ...extra });
  history.replaceState(null, '', `/?app=${name}`);
  render(<App />);
  const page = await screen.findByRole('article', { name });
  await user.click(within(page).getByRole('button', { name: 'Edit settings' }));
  return { user, page, form: within(page).getByRole('form', { name: 'App settings' }), ...stub };
}

describe('the settings form', () => {
  // Invariant: Settings is reachable from an app's page in any state, stopped and running alike.
  it('a stopped and a running app both open their settings', async () => {
    const user = userEvent.setup();
    stubFetch({ 'GET api/apps': listing([app({ id: 'idle' }), app({ id: 'web', status: 'running', tunnel: { kind: 'lan', url: 'http://192.0.2.1:1', auth: false, links: [link('http://192.0.2.1:1')] } })]) });
    for (const name of ['idle', 'web']) {
      history.replaceState(null, '', `/?app=${name}`);
      const { unmount } = render(<App />);
      const page = await screen.findByRole('article', { name });
      await user.click(within(page).getByRole('button', { name: 'Edit settings' }));
      await user.click(within(within(page).getByRole('form', { name: 'App settings' })).getByRole('button', { name: 'Cancel' }));
      closed();
      unmount();
    }
  });

  // Invariant: a worktree's form offers the login but neither automation toggle.
  it('a worktree\'s form has the login fields but no auto-start or auto-share', async () => {
    const user = userEvent.setup();
    stubFetch({ 'GET api/apps': listing([app({ id: 'web' }), app({ id: 'web:k', project: 'web', name: 'web', isWorktree: true, branch: 'feat' })]) });
    history.replaceState(null, '', '/?app=web:k');
    render(<App />);
    const page = await screen.findByRole('article', { name: 'web — feat' });
    await user.click(within(page).getByRole('button', { name: 'Edit settings' }));
    const form = screen.getByRole('form', { name: 'App settings' });
    expect(within(form).getByLabelText('user')).toBeTruthy();
    expect(within(form).getByLabelText('pass')).toBeTruthy();
    expect(within(form).queryByRole('checkbox', { name: 'Start automatically when code-hub starts' })).toBeNull();
    expect(within(form).queryByRole('checkbox', { name: 'Share automatically when started' })).toBeNull();
    expect(within(form).queryByLabelText('Fixed port')).toBeNull();
  });

  // Invariant: the always-on form renders what automationFor decides: the login, auto-start present but disabled
  // and unchecked — even with a hand-written autoStart:true stored — with its reason attached, and auto-share enabled.
  it('the always-on app\'s Settings has the login, a disabled unchecked auto-start with its reason, and auto-share', async () => {
    const { form } = await openSettings(
      [app({ id: 'code-conductor', status: 'running', alwaysOn: true, settings: settings({ autoStart: true }) })],
      'code-conductor',
    );
    expect(within(form).getByLabelText('user')).toBeTruthy();
    expect(within(form).getByLabelText('pass')).toBeTruthy();
    const autoStart = within(form).getByRole('checkbox', { name: 'Start automatically when code-hub starts' }) as HTMLButtonElement;
    expect(autoStart.disabled).toBe(true);
    expect(autoStart.getAttribute('aria-checked')).toBe('false');
    const reasonId = autoStart.getAttribute('aria-describedby');
    expect(reasonId).toBeTruthy();
    expect(document.getElementById(reasonId!)?.textContent?.trim()).toBeTruthy();
    const autoShare = within(form).getByRole('checkbox', { name: 'Share automatically when code-hub starts' }) as HTMLButtonElement;
    expect(autoShare.disabled).toBe(false);
    expect(within(form).queryByLabelText('Fixed port')).toBeNull();
  });

  // Invariant: saving the always-on form sends what the server accepts: the auto-share, never autoStart.
  it('always-on: tick auto-share, keep LAN, Save → one PUT {autoShare} with no autoStart, a reload, closed', async () => {
    const { user, form, calls } = await openSettings(
      [app({ id: 'code-conductor', status: 'running', alwaysOn: true, settings: settings({ autoStart: true }) })],
      'code-conductor',
      { 'PUT api/apps/code-conductor/settings': { id: 'code-conductor' } },
    );
    await user.click(within(form).getByRole('checkbox', { name: 'Share automatically when code-hub starts' }));
    const before = gets(calls);
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(closed);
    expect(puts(calls)).toStrictEqual([{ method: 'PUT', url: 'api/apps/code-conductor/settings', body: { autoShare: { mode: 'lan', auth: true, tls: true } } }]);
    expect(gets(calls)).toBe(before + 1);
  });

  // Invariant: a main checkout offers the port field, with the manifest fallback as its placeholder, wired to the body.
  it('a main checkout offers the port field with the manifest fallback, and Save PUTs the typed port', async () => {
    const web = app({ id: 'web', manifestPort: 3000 });
    const { user, form, calls } = await openSettings([web]);
    const field = within(form).getByLabelText('Fixed port');
    expect(field.getAttribute('placeholder')).toBe(portPlaceholder(web));
    await user.type(field, '4100');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts(calls)).toHaveLength(1));
    expect(puts(calls)[0].body).toStrictEqual({ port: 4100 });
  });

  // Invariant: blanking a stored port clears it.
  it('blanking a stored port PUTs null', async () => {
    const { user, form, calls } = await openSettings([app({ id: 'web', settings: settings({ port: 4100 }) })]);
    const field = within(form).getByLabelText('Fixed port') as HTMLInputElement;
    expect(field.value).toBe('4100');
    await user.clear(field);
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts(calls)).toHaveLength(1));
    expect(puts(calls)[0].body).toStrictEqual({ port: null });
  });

  // Invariant: an out-of-range port is flagged inline (message linked to the input), and its disabled submit
  // button stops Enter-submit even with another field changed — nothing is sent and the form stays open.
  it('an invalid port shows its error, disables Save, and Enter sends nothing', async () => {
    const { user, form, calls } = await openSettings([app({ id: 'web' })]);
    expect(within(form).getByText(/^Blank uses the manifest's port/)).toBeTruthy();
    const field = within(form).getByLabelText('Fixed port');
    await user.type(within(form).getByLabelText('user'), 'alice');
    await user.type(field, '80');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    const error = within(form).getByText(portError('80')!);
    expect(error.id).toBeTruthy();
    expect(field.getAttribute('aria-describedby')).toBe(error.id);
    expect((within(form).getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    await user.type(field, '{Enter}');
    expect(puts(calls)).toHaveLength(0);
    expect(form.isConnected).toBe(true);
  });

  // Invariant: a hand-edited invalid port on a worktree (which has no port field) never blocks saving its login.
  it('a worktree with an invalid stored port can still Save a username change', async () => {
    const user = userEvent.setup();
    const { calls } = stubFetch({
      'GET api/apps': listing([app({ id: 'web' }), app({ id: 'web:k', project: 'web', name: 'web', isWorktree: true, branch: 'feat', settings: settings({ port: 80 }) })]),
      'PUT api/apps/web%3Ak/settings': { id: 'web:k' },
    });
    history.replaceState(null, '', '/?app=web:k');
    render(<App />);
    await user.click(within(await screen.findByRole('article', { name: 'web — feat' })).getByRole('button', { name: 'Edit settings' }));
    const form = screen.getByRole('form', { name: 'App settings' });
    await user.type(within(form).getByLabelText('user'), 'alice');
    const save = within(form).getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    await user.click(save);
    await waitFor(() => expect(puts(calls)).toHaveLength(1));
    expect(puts(calls)[0].body).toStrictEqual({ username: 'alice' });
  });

  // Invariant: a running app's form says a changed port applies on the next start; a stopped one's doesn't.
  it('a running app\'s form says the port applies on the next start', async () => {
    const running = app({ id: 'web', status: 'running', port: 41051 });
    const { form } = await openSettings([running]);
    expect(within(form).getByText(portNote(running)!)).toBeTruthy();
  });

  // Invariant: while starting, the form shows the starting variant of the note, not "running".
  it('a starting app\'s form shows the starting note', async () => {
    const starting = app({ id: 'web', status: 'starting', port: 41051 });
    const { form } = await openSettings([starting]);
    const text = portNote(starting)!;
    expect(text).toContain('starting on :41051');
    expect(within(form).getByText(text)).toBeTruthy();
  });

  it('a stopped app\'s form shows the port field and no next-start note', async () => {
    const { form } = await openSettings([app({ id: 'web', port: 41051 })]);
    expect(within(form).getByLabelText('Fixed port')).toBeTruthy();
    expect(within(form).queryByText(/Applies on the next start/)).toBeNull();
  });

  // Invariant: Save sends exactly the helper's patch in one PUT, then reloads the listing and closes.
  it('tick auto-share, choose tailscale, Save → one PUT {autoShare:{mode:"tailscale",auth:true,funnelPort:443}}, a reload, closed', async () => {
    const { user, form, calls } = await openSettings([app({ id: 'web' })]);
    await user.click(within(form).getByRole('checkbox', { name: 'Share automatically when started' }));
    await user.click(within(form).getByRole('radio', { name: 'A Tailscale link' }));
    const before = gets(calls);
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(closed);
    expect(puts(calls)).toStrictEqual([{ method: 'PUT', url: 'api/apps/web/settings', body: { autoShare: { mode: 'tailscale', auth: true, funnelPort: 443 } } }]);
    expect(gets(calls)).toBe(before + 1);
  });

  // Invariant: a tailscale auto-share offers one radio per Funnel port the listing reports, defaulting to :443, and
  // the chosen port reaches the body.
  it('choosing tailscale shows Funnel port radios defaulting to :443; picking :8443 saves funnelPort 8443', async () => {
    const { user, form, calls } = await openSettings([app({ id: 'web' })]);
    await user.click(within(form).getByRole('checkbox', { name: 'Share automatically when started' }));
    await user.click(within(form).getByRole('radio', { name: 'A Tailscale link' }));
    const group = within(form).getByRole('radiogroup', { name: 'Funnel port' });
    const radios = within(group).getAllByRole('radio') as HTMLInputElement[];
    expect(radios.map((r) => [r.labels?.[0]?.textContent, r.checked])).toStrictEqual([[':443', true], [':8443', false], [':10000', false]]);
    await user.click(within(group).getByRole('radio', { name: ':8443' }));
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts(calls)).toHaveLength(1));
    expect(puts(calls)[0].body).toStrictEqual({ autoShare: { mode: 'tailscale', auth: true, funnelPort: 8443 } });
  });

  // Invariant: picking a Funnel port another app auto-shares on warns, naming that app, while it is picked — and
  // never blocks Save.
  it('a port another app auto-shares on shows the inline warning naming it; Save still PUTs and closes', async () => {
    const other = app({ id: 'api', settings: settings({ autoShare: { mode: 'tailscale', auth: true, funnelPort: 8443 } }) });
    const { user, form, calls } = await openSettings([app({ id: 'web' }), other]);
    await user.click(within(form).getByRole('checkbox', { name: 'Share automatically when started' }));
    await user.click(within(form).getByRole('radio', { name: 'A Tailscale link' }));
    expect(within(form).queryByRole('alert')).toBeNull();
    await user.click(within(form).getByRole('radio', { name: ':8443' }));
    expect(within(form).getByRole('alert').textContent).toContain("'api'");
    await user.click(within(form).getByRole('radio', { name: ':10000' }));
    expect(within(form).queryByRole('alert')).toBeNull();
    await user.click(within(form).getByRole('radio', { name: ':8443' }));
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(closed);
    expect(puts(calls)).toStrictEqual([{ method: 'PUT', url: 'api/apps/web/settings', body: { autoShare: { mode: 'tailscale', auth: true, funnelPort: 8443 } } }]);
  });

  // Invariant: the Funnel port belongs to a tailscale auto-share only.
  it('LAN shows no Funnel port radios', async () => {
    const { user, form } = await openSettings([app({ id: 'web' })]);
    await user.click(within(form).getByRole('checkbox', { name: 'Share automatically when started' }));
    expect((within(form).getByRole('radio', { name: 'A link on this network' }) as HTMLInputElement).checked).toBe(true);
    expect(within(form).queryByRole('radiogroup', { name: 'Funnel port' })).toBeNull();
  });

  // Invariant: a LAN auto-share offers Authentication and TLS, and the TLS choice reaches the body.
  it('LAN auto-share shows Authentication and TLS; unticking TLS sends tls:false', async () => {
    const { user, form, calls } = await openSettings([app({ id: 'web' })]);
    await user.click(within(form).getByRole('checkbox', { name: 'Share automatically when started' }));
    expect((within(form).getByRole('radio', { name: 'A link on this network' }) as HTMLInputElement).checked).toBe(true);
    expect(within(form).getByRole('checkbox', { name: 'Authentication' })).toBeTruthy();
    await user.click(within(form).getByRole('checkbox', { name: 'TLS (HTTPS)' }));
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts(calls)).toHaveLength(1));
    expect(puts(calls)[0].body).toStrictEqual({ autoShare: { mode: 'lan', auth: true, tls: false } });
  });

  // Invariant: the auto-start checkbox is wired to the body.
  it('ticking auto-start and saving sends {autoStart:true}', async () => {
    const { user, form, calls } = await openSettings([app({ id: 'web' })]);
    await user.click(within(form).getByRole('checkbox', { name: 'Start automatically when code-hub starts' }));
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts(calls)).toHaveLength(1));
    expect(puts(calls)[0].body).toStrictEqual({ autoStart: true });
  });

  // Invariant: a refused save shows its error in the form, which stays open with the draft.
  it('a 400 keeps the form open with the error text', async () => {
    const { user, form, calls } = await openSettings([app({ id: 'web' })], 'web', {
      'PUT api/apps/web/settings': () => json({ error: "auto-start and auto-share apply only to a project's main checkout" }, 400),
    });
    await user.click(within(form).getByRole('checkbox', { name: 'Start automatically when code-hub starts' }));
    const before = gets(calls);
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect((await within(form).findByRole('alert')).textContent).toContain("apply only to a project's main checkout");
    expect(form.isConnected).toBe(true);
    expect((within(form).getByRole('checkbox', { name: 'Start automatically when code-hub starts' })).getAttribute('aria-checked')).toBe('true');
    expect(gets(calls)).toBe(before);
  });

  // Invariant: saving an unchanged draft writes nothing.
  it('Save with nothing changed sends no PUT', async () => {
    const { user, form, calls } = await openSettings([app({ id: 'web', settings: settings({ username: 'alice', autoStart: true }) })]);
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(closed);
    expect(puts(calls)).toStrictEqual([]);
  });

  // Invariant: "Forget stored password" is offered only for a stored password, and sends password:null.
  it('with a stored password, ticking Forget sends {password:null}', async () => {
    const { user, form, calls } = await openSettings([app({ id: 'web', settings: settings({ hasPassword: true }) })]);
    expect((within(form).getByLabelText('pass') as HTMLInputElement).value).toBe('');
    await user.click(within(form).getByRole('checkbox', { name: 'Forget stored password' }));
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts(calls)).toHaveLength(1));
    expect(puts(calls)[0].body).toStrictEqual({ password: null });
  });
});

describe('the settings, closed', () => {
  const values = (page: HTMLElement) => Object.fromEntries([...page.querySelectorAll('dt')].map((dt) => [dt.textContent, dt.nextElementSibling!.textContent]));
  // Invariant: the page says what is stored without opening the form, and that a password is stored but not which.
  it('the values in words', async () => {
    const { user, form, page } = await openSettings([app({ id: 'web', settings: settings({ username: 'alice', hasPassword: true, autoStart: true, port: 4100, autoShare: { mode: 'tailscale', auth: true, funnelPort: 8443 } }) })]);
    await user.click(within(form).getByRole('button', { name: 'Cancel' }));
    const said = values(page);
    expect(said['Port']).toMatch(/4100/);
    expect(said['Starts with code-hub']).toBe('Yes');
    expect(said['Shared on every start']).toMatch(/Tailscale.*8443/);
    expect(said['Login for new shares']).toMatch(/^alice, with the stored password/);
  });

  // Invariant: the focus goes to the heading when the form opens, and to the button when it closes, by Cancel and by Save.
  it.each(['Cancel', 'Save'])('focus in, and out by %s', async (by) => {
    const { user, form } = await openSettings([app({ id: 'web' })]);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Settings' }));
    if (by === 'Save') await user.type(within(form).getByLabelText('user'), 'alice');
    await user.click(within(form).getByRole('button', { name: by }));
    await waitFor(closed);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit settings' }));
  });

  // Invariant: Escape in a field leaves neither the page nor the form.
  it('Escape in a field stays', async () => {
    const { user, form } = await openSettings([app({ id: 'web' })]);
    await user.type(within(form).getByLabelText('user'), 'alice{Escape}');
    expect(form.isConnected).toBe(true);
    expect((within(form).getByLabelText('user') as HTMLInputElement).value).toBe('alice');
  });

  // Invariant: a draft is still there after a visit to the list; one that was cancelled is not.
  it('the draft outlives a visit to the list', async () => {
    const { user, form } = await openSettings([app({ id: 'web' })]);
    await user.type(within(form).getByLabelText('user'), 'alice');
    await user.click(screen.getByRole('button', { name: 'Back to list' }));
    await user.click(await screen.findByRole('button', { name: says(/^web, /) }));
    const back = screen.getByRole('form', { name: 'App settings' });
    expect((within(back).getByLabelText('user') as HTMLInputElement).value).toBe('alice');
    await user.click(within(back).getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Edit settings' }));
    expect((screen.getByLabelText('user') as HTMLInputElement).value).toBe('');
  });
});

describe('settings that change elsewhere while the form is open', () => {
  const off = settings({ username: 'alice', port: 4100, autoStart: true });
  const on = settings({ username: 'alice', port: 4100, autoStart: true, autoShare: { mode: 'tunnel', auth: true } });
  const tabReturn = () => act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  // Invariant: Save sends what was changed in this form, and never the old value of a field that has changed elsewhere since:
  // an auto-share by a public link that another device has switched off stays off.
  it.each([
    ['no edit', null, []],
    ['one edit', 'bob', [{ username: 'bob' }]],
  ])('%s', async (_, typed, sent) => {
    const { user, form, routes, calls } = await openSettings([app({ id: 'web', settings: on })]);
    routes['GET api/apps'] = listing([app({ id: 'web', settings: off })]);
    await tabReturn();
    await waitFor(() => expect(calls.filter((c) => c.url === 'api/apps').length).toBe(2));
    if (typed) {
      const field = within(form).getByLabelText('user');
      await user.clear(field);
      await user.type(field, typed);
    }
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(closed);
    expect(puts(calls).map((c) => c.body)).toStrictEqual(sent);
  });

  // Invariant: a second press on Save while the first is on its way sends nothing.
  it('Save twice', async () => {
    let answer = () => {};
    const { user, form, calls } = await openSettings([app({ id: 'web' })], 'web', { 'PUT api/apps/web/settings': () => new Promise<Response>((r) => { answer = () => r(json({ id: 'web' })); }) });
    await user.type(within(form).getByLabelText('user'), 'alice');
    const save = within(form).getByRole('button', { name: 'Save' });
    await user.click(save);
    await user.click(save);
    expect(puts(calls)).toHaveLength(1);
    await act(async () => answer());
    await waitFor(closed);
    expect(puts(calls)).toHaveLength(1);
  });
});
