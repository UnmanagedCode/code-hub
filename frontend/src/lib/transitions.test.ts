import { expect, test } from 'vitest';
import { appsToFollow, nextPause } from './transitions';
import { app, far } from '@/test/fixtures';

const waits = (...args: Parameters<typeof appsToFollow>) => Object.fromEntries([...appsToFollow(...args)].map(([id, f]) => [id, f.wait]));

// Invariant: a start is followed by the wait that ends with it, a lone auto-share by the whole transition's; an app
// that has settled is not followed.
test('appsToFollow: starting and sharing apps, each with its own wait', () => {
  expect(waits([
    app({ id: 'start', status: 'starting' }),
    app({ id: 'both', status: 'starting', autoShareStatus: 'pending' }),
    app({ id: 'share', status: 'running', autoShareStatus: 'pending' }),
    ...(['stopped', 'ready', 'running', 'unconfirmed', 'crashed'] as const).map((status) => app({ id: status, status })),
    app({ id: 'failed', status: 'running', autoShareStatus: 'failed' }),
  ], false, null)).toStrictEqual({ start: 'settled?until=started', both: 'settled?until=started', share: 'settled' });
});

// Invariant: only the watched app is also followed while unconfirmed or while the hub is unreachable, by reloading.
test('appsToFollow: the watched app while unconfirmed or unreachable', () => {
  const slow = [app({ id: 'a', status: 'unconfirmed' }), app({ id: 'b', status: 'unconfirmed' })];
  expect(waits(slow, false, 'a')).toStrictEqual({ a: null });
  expect(waits(null, true, null)).toStrictEqual({});
  expect(waits(null, true, 'a')).toStrictEqual({ a: null });
  expect(waits(null, false, 'a')).toStrictEqual({});
  expect(waits([app({ id: 'a' })], true, 'a')).toStrictEqual({ a: null });
  expect(waits([app({ id: 'a', status: 'starting' })], true, 'a')).toStrictEqual({ a: 'settled?until=started' });
  expect(waits([app({ id: 'a' })], false, 'a')).toStrictEqual({});
});

// Invariant: the phase differs between an app's start and the auto-share that goes on after it.
test('appsToFollow: the phase changes when the app moves on', () => {
  const phase = (over: Parameters<typeof app>[0]) => appsToFollow([app({ id: 'a', autoShareStatus: 'pending', ...over })], false, null).get('a')!.phase;
  expect(phase({ status: 'starting' })).not.toBe(phase({ status: 'ready' }));
});

// Invariant: pauses grow, and stop growing.
test('nextPause doubles up to a bound', () => {
  expect(nextPause(1000)).toBe(2000);
  const far = nextPause(1e9);
  expect(nextPause(far)).toBe(far);
});

// Invariant: an app whose link is being checked is followed until the check settles, after its share has.
test('appsToFollow: a link being checked', () => {
  const at = (link: 'wait' | 'yes' | 'unanswered') => waits([app({ id: 'a', status: 'running', here: far({ link }) })], false, null);
  expect(at('wait')).toStrictEqual({ a: 'settled' });
  expect(at('yes')).toStrictEqual({});
  expect(at('unanswered')).toStrictEqual({});
});
