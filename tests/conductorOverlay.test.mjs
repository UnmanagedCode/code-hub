import test from 'node:test';
import assert from 'node:assert/strict';
import * as conductorProjects from '../src/conductorProjects.js';

// The overlay's whole contract is "never let the conductor break the
// listing": every failure keeps the last good answer, every unusable row is
// dropped, and nothing ever throws at a caller. These drive the module
// directly through its fetch/clock seams — no socket, no sleep.

const ok = (rows) => ({ ok: true, status: 200, json: async () => rows });
const row = (name, dir, extra = {}) => ({ name, path: dir, workspace: null, system: 'local', remoteId: null, ...extra });

function embed() {
  process.env.CONDUCTOR_PLUGIN_ID = 'code-hub';
  process.env.CONDUCTOR_URL = 'http://127.0.0.1:1';
}

function cleanup() {
  conductorProjects._reset();
  delete process.env.CONDUCTOR_PLUGIN_ID;
  delete process.env.CONDUCTOR_URL;
  delete process.env.CONDUCTOR_PROJECT_DIR;
}

// Land a known-good snapshot, then make the next fetch fail the given way.
// Returns the console.warn calls (as joined strings) the failed refresh made;
// console is mocked for the test so nothing leaks into the runner's output.
async function goodThen(t, failingImpl) {
  const warns = captureConsole(t).warns;
  embed();
  conductorProjects._setFetchImpl(async () => ok([row('alpha', '/trees/alpha')]));
  await conductorProjects.refresh();
  assert.equal(conductorProjects.snapshot().get('alpha'), '/trees/alpha', 'setup: first fetch must land');
  conductorProjects._setFetchImpl(failingImpl);
  await conductorProjects.refresh();
  return warns;
}

function captureConsole(t) {
  const warns = [];
  const logs = [];
  t.mock.method(console, 'warn', (...a) => { warns.push(a.join(' ')); });
  t.mock.method(console, 'log', (...a) => { logs.push(a.join(' ')); });
  return { warns, logs };
}

test('a successful fetch maps each local project name to its recorded tree', async (t) => {
  t.after(cleanup);
  embed();
  conductorProjects._setFetchImpl(async () => ok([row('alpha', '/trees/alpha'), row('beta', '/elsewhere/beta')]));

  await conductorProjects.refresh();
  assert.deepEqual([...conductorProjects.snapshot()], [['alpha', '/trees/alpha'], ['beta', '/elsewhere/beta']]);
});

test('not embedded: no fetch is ever made and the snapshot stays empty', async (t) => {
  t.after(cleanup);
  delete process.env.CONDUCTOR_PLUGIN_ID;
  delete process.env.CONDUCTOR_URL;
  let calls = 0;
  conductorProjects._setFetchImpl(async () => { calls++; return ok([row('alpha', '/trees/alpha')]); });

  await conductorProjects.refresh();
  conductorProjects.snapshot();
  conductorProjects.snapshot();
  assert.equal(calls, 0);
  assert.equal(conductorProjects.snapshot().size, 0);
});

test('CONDUCTOR_URL alone (no plugin id) is not embedded — still no fetch', async (t) => {
  t.after(cleanup);
  delete process.env.CONDUCTOR_PLUGIN_ID;
  process.env.CONDUCTOR_URL = 'http://127.0.0.1:1';
  let calls = 0;
  conductorProjects._setFetchImpl(async () => { calls++; return ok([]); });

  await conductorProjects.refresh();
  assert.equal(calls, 0);
});

test('a non-2xx response keeps the last good snapshot', async (t) => {
  t.after(cleanup);
  const warns = await goodThen(t, async () => ({ ok: false, status: 503, json: async () => [] }));
  assert.equal(conductorProjects.snapshot().get('alpha'), '/trees/alpha');
  assert.equal(warns.length, 1);
  assert.match(warns[0], /503/);
});

test('a body that is not JSON keeps the last good snapshot', async (t) => {
  t.after(cleanup);
  const warns = await goodThen(t, async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token c'); } }));
  assert.equal(conductorProjects.snapshot().get('alpha'), '/trees/alpha');
  assert.equal(warns.length, 1);
  assert.match(warns[0], /Unexpected token c/);
});

test('a JSON body that is not an array keeps the last good snapshot', async (t) => {
  t.after(cleanup);
  // A STRING body, deliberately: it is iterable, so without the Array.isArray
  // guard it walks character by character, every char is refused as a row,
  // and the snapshot is replaced by an empty Map — a silent emptying of the
  // listing rather than a retained answer. A non-iterable body (an object)
  // would only throw into the same failure path and prove nothing.
  const warns = await goodThen(t, async () => ok('["alpha"]'));
  assert.deepEqual([...conductorProjects.snapshot()], [['alpha', '/trees/alpha']]);
  assert.equal(warns.length, 1);
  assert.match(warns[0], /JSON array/);
});

test('a successful EMPTY array replaces the snapshot — retention is for failures only', async (t) => {
  t.after(cleanup);
  // The conductor answering "no projects" is an answer, not a failure: the
  // last known project may genuinely be gone, and holding it would keep a
  // card for a tree nothing owns.
  const warns = await goodThen(t, async () => ok([]));
  assert.equal(conductorProjects.snapshot().size, 0);
  assert.equal(warns.length, 0, 'an empty answer is a success, not a failure');
});

test('a refused connection keeps the last good snapshot', async (t) => {
  t.after(cleanup);
  // Shaped like undici's: a generic message with the errno on `cause`.
  const warns = await goodThen(t, async () => {
    throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
  });
  assert.equal(conductorProjects.snapshot().get('alpha'), '/trees/alpha');
  assert.equal(warns.length, 1);
  assert.match(warns[0], /fetch failed/);
  assert.match(warns[0], /ECONNREFUSED/);
});

test('a timeout keeps the last good snapshot, and refresh() still resolves', async (t) => {
  t.after(cleanup);
  // A TimeoutError as the budget's abort raises it, thrown without waiting.
  const warns = await goodThen(t, async () => {
    throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
  });
  assert.equal(conductorProjects.snapshot().get('alpha'), '/trees/alpha');
  assert.equal(warns.length, 1);
  assert.match(warns[0], /timed out/);
});

test('the fetch carries an abort signal, so the call is bounded', async (t) => {
  t.after(cleanup);
  embed();
  // Captured and asserted AFTER refresh() returns: anything thrown inside the
  // fetch impl is swallowed by the module's own failure containment, so an
  // assertion made in there can never fail a test.
  let seen = null;
  conductorProjects._setFetchImpl(async (url, opts) => { seen = { url, opts }; return ok([]); });

  await conductorProjects.refresh();
  assert.equal(seen.url, 'http://127.0.0.1:1/api/projects');
  assert.ok(seen.opts?.signal instanceof AbortSignal, 'no abort signal ⇒ the fetch budget is not enforced');
  assert.equal(seen.opts.signal.aborted, false);
});

test('unusable rows are dropped one by one; the usable ones in the same body survive', async (t) => {
  t.after(cleanup);
  embed();
  conductorProjects._setFetchImpl(async () => ok([
    null,
    'not-an-object',
    row('remote-tree', '/trees/remote', { system: 'docker' }),   // not on this machine
    row('degraded', ''),                                          // cc's unparseable-record row
    row('relative', 'trees/relative'),                            // not absolute
    row('.hidden', '/trees/hidden'),                              // dot-leading, like the root scan skips
    row('has:qualifier', '/trees/qualified'),                     // ':' is reserved for worktree ids
    row('nested/name', '/trees/nested'),                          // not a single path segment
    row('', '/trees/empty'),
    row(42, '/trees/number'),
    row('alpha', '/trees/alpha'),                                 // the one good row
  ]));

  await conductorProjects.refresh();
  assert.deepEqual([...conductorProjects.snapshot()], [['alpha', '/trees/alpha']]);
});

test('concurrent refreshes coalesce into a single conductor call', async (t) => {
  t.after(cleanup);
  embed();
  let calls = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  conductorProjects._setFetchImpl(async () => { calls++; await gate; return ok([row('alpha', '/trees/alpha')]); });

  const a = conductorProjects.refresh();
  const b = conductorProjects.refresh();
  conductorProjects.snapshot(); // a read during the flight must not add a call
  release();
  await Promise.all([a, b]);
  assert.equal(calls, 1);
  assert.equal(conductorProjects.snapshot().get('alpha'), '/trees/alpha');
});

test('snapshot() refetches only once the TTL has elapsed since the last attempt', async (t) => {
  t.after(cleanup);
  embed();
  let clock = 1_000_000;
  conductorProjects._setClock(() => clock);
  let calls = 0;
  conductorProjects._setFetchImpl(async () => { calls++; return ok([row('alpha', `/trees/alpha${calls}`)]); });

  await conductorProjects.refresh();
  assert.equal(calls, 1);

  clock += 4999;
  conductorProjects.snapshot();
  conductorProjects.snapshot();
  await new Promise((r) => setImmediate(r));
  assert.equal(calls, 1, 'within the TTL the snapshot is served without touching the conductor');

  clock += 1;
  conductorProjects.snapshot();
  await new Promise((r) => setImmediate(r));
  assert.equal(calls, 2, 'past the TTL the next read fires a refresh');
  assert.equal(conductorProjects.snapshot().get('alpha'), '/trees/alpha2');
});

test('a failed attempt also re-arms the TTL, so a down conductor is polled at that cadence', async (t) => {
  t.after(cleanup);
  embed();
  let clock = 1_000_000;
  conductorProjects._setClock(() => clock);
  let calls = 0;
  conductorProjects._setFetchImpl(async () => { calls++; throw new Error('down'); });

  await conductorProjects.refresh();
  assert.equal(calls, 1);
  clock += 4999;
  conductorProjects.snapshot();
  conductorProjects.snapshot();
  conductorProjects.snapshot();
  await new Promise((r) => setImmediate(r));
  assert.equal(calls, 1);
});

test('snapshot() never throws and never blocks, even when the transport throws synchronously', async (t) => {
  t.after(cleanup);
  embed();
  conductorProjects._setFetchImpl(() => { throw new Error('synchronous transport explosion'); });

  assert.equal(conductorProjects.snapshot().size, 0);
  await conductorProjects.refresh();
  assert.equal(conductorProjects.snapshot().size, 0);
});

test('the injected CONDUCTOR_PROJECT_DIR overrides the conductor\'s record of its OWN project only', async (t) => {
  t.after(cleanup);
  embed();
  process.env.CONDUCTOR_PROJECT_DIR = '/running/code-conductor-worktree';
  conductorProjects._setFetchImpl(async () => ok([
    row('code-conductor', '/trees/code-conductor'),
    row('alpha', '/trees/alpha'),
  ]));

  await conductorProjects.refresh();
  assert.equal(conductorProjects.snapshot().get('code-conductor'), '/running/code-conductor-worktree');
  assert.equal(conductorProjects.snapshot().get('alpha'), '/trees/alpha');
});

test('with no CONDUCTOR_PROJECT_DIR the conductor\'s own recorded tree is used as-is', async (t) => {
  t.after(cleanup);
  embed();
  delete process.env.CONDUCTOR_PROJECT_DIR;
  conductorProjects._setFetchImpl(async () => ok([row('code-conductor', '/trees/code-conductor')]));

  await conductorProjects.refresh();
  assert.equal(conductorProjects.snapshot().get('code-conductor'), '/trees/code-conductor');
});

test('_reset() drops the cached snapshot', async (t) => {
  t.after(cleanup);
  embed();
  conductorProjects._setFetchImpl(async () => ok([row('alpha', '/trees/alpha')]));
  await conductorProjects.refresh();
  assert.equal(conductorProjects.snapshot().size, 1);

  conductorProjects._reset();
  // _reset() restores the real transport too, so re-arm the seam before any
  // read that could fire a refresh.
  conductorProjects._setFetchImpl(async () => { throw new Error('no conductor'); });
  assert.equal(conductorProjects.snapshot().size, 0);
});

// A fetch that settles on a test-controlled gate, or rejects with the signal's
// reason when the budget aborts it — what a real fetch does.
function gatedFetch(rows) {
  let release;
  const gate = new Promise((r) => { release = r; });
  let signal = null;
  const impl = (url, opts) => {
    signal = opts.signal;
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(opts.signal.reason);
      if (opts.signal.aborted) return onAbort();
      opts.signal.addEventListener('abort', onAbort, { once: true });
      gate.then(() => resolve(ok(rows)));
    });
  };
  return { impl, release: () => release(), signal: () => signal };
}

test('the fetch budget admits a 6.1s answer (the slowest measured) and still aborts a hung one', { timeout: 3000 }, async (t) => {
  t.after(cleanup);
  captureConsole(t);
  // The mock clock drives the SHIPPED budget: no real sleep, no stand-in value.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  embed();

  // A: a slow-but-alive conductor lands its answer.
  const slow = gatedFetch([row('alpha', '/trees/alpha')]);
  conductorProjects._setFetchImpl(slow.impl);
  const a = conductorProjects.refresh();
  t.mock.timers.tick(6100);
  assert.equal(slow.signal().aborted, false, 'a 6.1s answer must still be inside the budget');
  slow.release();
  await a;
  assert.equal(conductorProjects.snapshot().get('alpha'), '/trees/alpha');

  // B: a hung one is aborted once the budget runs out and refresh() resolves.
  const hung = gatedFetch([]);
  conductorProjects._setFetchImpl(hung.impl);
  const b = conductorProjects.refresh();
  t.mock.timers.tick(60_000);
  assert.equal(hung.signal().aborted, true, 'the budget is a clock-driven timer, aborted by the tick itself');
  await b;
  assert.equal(conductorProjects.snapshot().get('alpha'), '/trees/alpha', 'the last good answer is kept');
});

test('a hung fetch past the budget keeps the last good answer and warns that it timed out', { timeout: 3000 }, async (t) => {
  t.after(cleanup);
  const { warns } = captureConsole(t);
  embed();
  conductorProjects._setFetchImpl(async () => ok([row('alpha', '/trees/alpha')]));
  await conductorProjects.refresh();

  t.mock.timers.enable({ apis: ['setTimeout'] });
  conductorProjects._setFetchImpl(gatedFetch([]).impl);
  const p = conductorProjects.refresh();
  t.mock.timers.tick(60_000);
  await p;

  assert.equal(conductorProjects.snapshot().get('alpha'), '/trees/alpha');
  assert.equal(warns.length, 1);
  assert.match(warns[0], /timed out/);
});

test('a failure streak warns once, a success notes the recovery, and a new streak warns again', async (t) => {
  t.after(cleanup);
  const { warns, logs } = captureConsole(t);
  embed();
  let mode = 'down';
  conductorProjects._setFetchImpl(async () => {
    if (mode === 'down') throw new Error('down');
    return ok([row('alpha', '/trees/alpha')]);
  });

  // The boot case: nothing has ever succeeded, so the snapshot is empty.
  await conductorProjects.refresh();
  await conductorProjects.refresh();
  await conductorProjects.refresh();
  assert.equal(warns.length, 1, 'repeated failures in one streak log once');
  assert.equal(conductorProjects.snapshot().size, 0);
  assert.equal(logs.length, 0);

  mode = 'up';
  await conductorProjects.refresh();
  assert.equal(logs.length, 1, 'the first success after a streak is noted');
  assert.equal(conductorProjects.snapshot().get('alpha'), '/trees/alpha');
  await conductorProjects.refresh();
  assert.equal(logs.length, 1, 'a run that keeps succeeding stays quiet');

  mode = 'down';
  await conductorProjects.refresh();
  assert.equal(warns.length, 2, 'a new streak warns again');
});
