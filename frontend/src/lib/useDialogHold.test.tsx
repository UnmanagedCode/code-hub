import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { app, json, link, listing, passHold, stopClock, stubFetch } from '@/test/fixtures';

afterEach(() => { vi.unstubAllGlobals(); });

const url = 'https://x.trycloudflare.com';
const shared = app({
  id: 'web', status: 'unconfirmed', error: 'slow', routes: [{ name: 'Main', path: '/', urls: ['http://127.0.0.1:5000/'] }],
  tunnel: { url, links: [link(url, { qrSvg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>' })] },
});

const pointer = (el: Element, type: string) => {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1 });
  act(() => { el.dispatchEvent(e); });
  return e;
};
const button = (name: string | RegExp) => screen.getByRole('button', { name });
/** What a control of the page behind the dialog is told of. */
const listen = (el: Element) => {
  const told = vi.fn((e: Event) => e.preventDefault());
  el.addEventListener('click', told);
  return told;
};

// Invariant: once a dialog is gone, whichever and however it was closed, the page behind it takes no pointer's press or click for
// the hold. After the hold it does, and a keyboard's click counts at once.
it.each<[string, string, string | RegExp, string, string | RegExp]>([
  ['Stop, cancelled', '?app=web', 'Stop', 'Cancel', 'Stop sharing'],
  ['Stop, by its X', '?app=web', 'Stop', 'Close', 'Stop sharing'],
  ['Stop, by the backdrop', '?app=web', 'Stop', 'backdrop', 'Stop sharing'],
  ['Stop, confirmed', '?app=web', 'Stop', 'Stop and end share', 'Settings'],
  ['settings', '?app=web', 'Settings', 'Close', 'Stop sharing'],
  ['QR code', '?app=web', /QR/, 'Close', 'Stop sharing'],
  ['hub settings', '', 'Hub settings', 'Close', 'Refresh'],
  ['Stop on a direct link\'s page', '?open=web', 'Stop', 'Cancel', 'All apps'],
])('%s', async (_, search, opener, closer, behind) => {
  history.replaceState(null, '', `/${search}`);
  const user = userEvent.setup();
  stubFetch({ 'GET api/apps': listing([shared]), 'POST api/apps/web/stop': () => new Promise<Response>(() => {}), 'GET api/hub-settings': () => json({}) });
  stopClock();
  render(<App />);
  await screen.findByRole('button', { name: opener });
  passHold();
  await user.click(button(opener));
  await screen.findByRole('dialog');
  const target = () => button(behind);
  passHold();
  await user.click(closer === 'backdrop' ? document.querySelector('[data-slot=dialog-overlay]')! : button(closer));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const told = listen(target());
  const focused = document.activeElement;
  expect(pointer(target(), 'mousedown').defaultPrevented).toBe(true);
  pointer(target(), 'click');
  expect(told).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(focused);
  act(() => { target().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 })); });
  expect(told).toHaveBeenCalledTimes(1);
});

// Invariant: a pointer's click works again when the hold is over, and at once inside a dialog that a keyboard opened during it.
it('after the hold, and in the next dialog', async () => {
  history.replaceState(null, '', '/?app=web');
  const user = userEvent.setup();
  const { calls } = stubFetch({ 'GET api/apps': listing([shared]), 'DELETE api/apps/web/share': {} });
  stopClock();
  render(<App />);
  await screen.findByRole('button', { name: 'Stop sharing' });
  passHold();
  const writes = () => calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.url}`);
  await user.click(button('Stop'));
  passHold();
  await user.click(button('Cancel'));
  await waitFor(() => expect(document.activeElement).toBe(button('Stop')));
  act(() => button(/QR/).focus());
  await user.keyboard('{Enter}');
  await screen.findByRole('dialog');
  await user.click(button('Close'));
  expect(screen.queryByRole('dialog')).toBeNull();
  await user.click(button('Stop sharing'));
  expect(writes()).toStrictEqual([]);
  passHold();
  await user.click(button('Stop sharing'));
  await waitFor(() => expect(writes()).toStrictEqual(['DELETE api/apps/web/share']));
});

// Invariant: nor does the page take a pointer while a closed dialog still fades out, though its backdrop can be gone by then.
it('a dialog that is fading out', async () => {
  history.replaceState(null, '', '/?app=web');
  const user = userEvent.setup();
  stubFetch({ 'GET api/apps': listing([shared]) });
  // Radix keeps a closed dialog for the end of an animation that its open state had not; happy-dom has none and ends none.
  const real = window.getComputedStyle.bind(window);
  const styles = vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => new Proxy(real(el, pseudo), {
    get: (s, k) => (k === 'animationName' && el.matches('[data-slot=dialog-content]') ? (el as HTMLElement).dataset.state : Reflect.get(s, k, s)),
  }));
  render(<App />);
  const behind = await screen.findByRole('button', { name: 'Stop sharing' });
  await user.click(button('Settings'));
  passHold();
  await user.click(button('Close'));
  expect(document.querySelector('[data-slot=dialog-overlay]')).toBeNull();
  expect(document.querySelector('[data-slot=dialog-content][data-state=closed]')).toBeTruthy();
  passHold();
  const told = listen(behind);
  expect(pointer(behind, 'mousedown').defaultPrevented).toBe(true);
  pointer(behind, 'click');
  expect(told).not.toHaveBeenCalled();
  styles.mockRestore();
});
