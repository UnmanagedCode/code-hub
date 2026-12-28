import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { restoreClock } from './fixtures';

afterEach(() => {
  cleanup();
  localStorage.clear();
  history.replaceState(null, '', '/');
  restoreClock();
});
