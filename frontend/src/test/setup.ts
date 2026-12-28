import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { forgetBridge } from '@/lib/bridgeCheck';
import { restoreClock } from './fixtures';

afterEach(() => {
  cleanup();
  localStorage.clear();
  history.replaceState(null, '', '/');
  window.dispatchEvent(new Event('blur')); // lifts a pointer the test left down
  restoreClock();
  forgetBridge();
});
