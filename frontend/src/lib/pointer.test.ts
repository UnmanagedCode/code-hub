import { afterEach, describe, expect, it, vi } from 'vitest';
import { pointerUp } from './pointer';

const press = (id = 1) => window.dispatchEvent(new PointerEvent('pointerdown', { pointerId: id, buttons: 1 }));
const point = (type: string, over: PointerEventInit = {}) => window.dispatchEvent(new PointerEvent(type, { pointerId: 1, ...over }));
const task = () => new Promise((r) => setTimeout(r));
/** Whether a wait begun now is over by the next task. */
const waits = () => {
  let done = false;
  void pointerUp().then(() => { done = true; });
  return async () => { await task(); return !done; };
};

afterEach(async () => {
  window.dispatchEvent(new Event('blur'));
  Reflect.deleteProperty(document, 'visibilityState');
  await task();
});

// Invariant: with no pointer down there is nothing to wait for.
it('resolves at once', async () => {
  expect(await waits()()).toBe(false);
});

describe('with a pointer down', () => {
  // Invariant: each way a press can end, a missed release included, ends the wait.
  it.each<[string, () => void]>([
    ['the release', () => point('pointerup')],
    ['a cancel, as by a scroll', () => point('pointercancel')],
    ['a move with no button', () => point('pointermove', { buttons: 0 })],
    ['the window\'s blur', () => window.dispatchEvent(new Event('blur'))],
    ['a hidden tab', () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    }],
  ])('%s frees it', async (_, end) => {
    press();
    const waiting = waits();
    point('pointermove', { buttons: 1 });
    expect(await waiting()).toBe(true);
    end();
    expect(await waiting()).toBe(false);
  });

  // Invariant: what waits goes on after the click that the release makes, not before it.
  it('the click comes first', async () => {
    const order: string[] = [];
    window.addEventListener('click', () => order.push('click'), { once: true });
    press();
    void pointerUp().then(() => order.push('listing'));
    point('pointerup');
    await Promise.resolve();
    window.dispatchEvent(new MouseEvent('click'));
    await task();
    expect(order).toStrictEqual(['click', 'listing']);
  });

  // Invariant: a second finger still down, or a new press right away, keeps it waiting.
  it('a second pointer keeps it waiting', async () => {
    press(1);
    press(2);
    const waiting = waits();
    point('pointerup');
    expect(await waiting()).toBe(true);
    point('pointerup', { pointerId: 2 });
    press(3);
    expect(await waiting()).toBe(true);
    point('pointerup', { pointerId: 3 });
    expect(await waiting()).toBe(false);
  });
});
