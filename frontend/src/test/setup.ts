import { afterEach, beforeEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { forgetBridge } from '@/lib/bridgeCheck';
import { restoreClock, setWidth } from './fixtures';

beforeEach(() => { setWidth(412); });
afterEach(() => {
  cleanup();
  localStorage.clear();
  history.replaceState(null, '', '/');
  window.dispatchEvent(new Event('blur')); // lifts a pointer the test left down
  restoreClock();
  forgetBridge();
  Reflect.deleteProperty(window, 'ccBridge');
});
