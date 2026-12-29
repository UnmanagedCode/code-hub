import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createServer } from '../server.js';
import * as appManager from '../src/appManager.js';
import { pinsFile } from '../src/pins.js';
import { unregisterInMemory } from '../src/projects.js';
import {
  mkRoot, rmRoot, mkProject, mkWorktree, fakeAppCmd, fakeCloudflaredBin, fakeTailscaleBin,
  useConductorOverlay, resetConductorOverlay,
} from './helpers.mjs';

async function boot() {
  process.env.CODEHUB_CLOUDFLARED_BIN = fakeCloudflaredBin;
  process.env.CODEHUB_TAILSCALE_BIN = fakeTailscaleBin;
  await appManager.init();
  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

const j = async (base, method, path, body) => {
  const r = await fetch(base + path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json() };
};

const manifest = { start: fakeAppCmd() };

// Standalone unless a test embeds itself, whatever environment the run inherits.
resetConductorOverlay();

// A fresh root holding the projects `ids`, and a server over it.
async function setup(t, ids = ['a', 'b', 'c'], extra) {
  const root = await mkRoot();
  for (const id of ids) await mkProject(root, id, manifest);
  await extra?.(root);
  const ctx = { root, ...(await boot()) };
  t.after(async () => {
    ctx.server.close();
    await rmRoot(root);
  });
  return ctx;
}

const pin = (base, id) => j(base, 'PUT', `/api/apps/${encodeURIComponent(id)}/pin`);
const unpin = (base, id) => j(base, 'DELETE', `/api/apps/${encodeURIComponent(id)}/pin`);
const move = (base, id, body) => j(base, 'POST', `/api/apps/${encodeURIComponent(id)}/pin/move`, body);
const listed = async (base) => (await j(base, 'GET', '/api/apps')).body.pins;
const stored = async () => JSON.parse(await fs.readFile(pinsFile(), 'utf8'));
const seed = (value) => fs.writeFile(pinsFile(), typeof value === 'string' ? value : JSON.stringify(value));

function captureWarnings(t) {
  const lines = [];
  t.mock.method(console, 'warn', (...args) => { lines.push(args.join(' ')); });
  return lines;
}

// Invariant: pins and their order survive a restart and are part of the listing.
test('pins and their order survive a restart', async (t) => {
  const ctx = await setup(t);
  assert.deepEqual(await listed(ctx.base), []);
  await pin(ctx.base, 'b');
  assert.deepEqual((await pin(ctx.base, 'a')).body, { pins: ['b', 'a'] });
  ctx.server.close();
  ({ server: ctx.server, base: ctx.base } = await boot());
  assert.deepEqual(await listed(ctx.base), ['b', 'a']);
});

// Invariant: standalone, a missing file means no pins, a project named code-conductor included.
test('standalone, nothing is pinned by default', async (t) => {
  const { base } = await setup(t, ['a', 'code-conductor']);
  assert.deepEqual(await listed(base), []);
});

// Invariant: a new pin goes last, and pinning a pinned project does not move it.
test('a new pin goes last; re-pinning changes nothing', async (t) => {
  const { base } = await setup(t);
  await pin(base, 'a');
  await pin(base, 'b');
  const res = await pin(base, 'a');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.pins, ['a', 'b']);
});

// Invariant: unpinning is idempotent and never 404s.
test('unpin is idempotent, for unknown ids too', async (t) => {
  const { base } = await setup(t);
  await pin(base, 'a');
  await pin(base, 'b');
  for (const id of ['a', 'a', 'nope']) {
    const res = await unpin(base, id);
    assert.equal(res.status, 200, id);
    assert.deepEqual(res.body.pins, ['b'], id);
  }
});

// Embedded as code-conductor's plugin: the host conductor is the project `code-conductor` at `root`, and its
// worktrees are listed like any other project's. Teardown is registered on `t`.
async function setupEmbedded(t) {
  const ctx = await setup(t, ['a', 'code-conductor'], async (root) => {
    await mkWorktree(root, 'a', 'k1', manifest);
    await mkWorktree(root, 'code-conductor', 'k2', manifest);
    process.env.CONDUCTOR_PROJECT_DIR = path.join(root, 'code-conductor');
    await useConductorOverlay([]);
  });
  t.after(() => { resetConductorOverlay(); unregisterInMemory('code-conductor'); delete process.env.CONDUCTOR_PROJECT_DIR; });
  return ctx;
}

// Invariant: a worktree is refused with NOT_PINNABLE, the host conductor's own worktree included, and the refusal
// names no host; an unknown id is a 404; nothing is written.
test('a worktree, including the host conductor\'s, cannot be pinned, and an unknown id is a 404', async (t) => {
  const { base } = await setupEmbedded(t);
  const ids = (await j(base, 'GET', '/api/apps')).body.apps.map((x) => x.id);
  const worktrees = ['a:k1', 'code-conductor:k2'].filter((id) => ids.includes(id));
  assert.deepEqual(worktrees, ['a:k1', 'code-conductor:k2'], 'both worktrees are listed');
  for (const id of worktrees) {
    const res = await pin(base, id);
    assert.equal(res.status, 400, id);
    assert.match(res.body.error, /main checkout can be pinned — '.*' is a worktree$/, id);
    assert.ok(!/host/.test(res.body.error), id);
    await assert.rejects(appManager.pinApp(id), { code: 'NOT_PINNABLE' }, id);
  }
  assert.equal((await pin(base, 'nope')).status, 404);
  await assert.rejects(fs.access(pinsFile()), { code: 'ENOENT' });
});

// Invariant: embedded with no file, the listing holds the host conductor's pin and writes nothing.
test('the host conductor is pinned by default, and listing writes nothing', async (t) => {
  const { base } = await setupEmbedded(t);
  const host = (await j(base, 'GET', '/api/apps')).body.apps.find((x) => x.id === 'code-conductor');
  assert.equal(host.alwaysOn, true, 'the host is always on');
  assert.deepEqual(await listed(base), ['code-conductor']);
  await assert.rejects(fs.access(pinsFile()), { code: 'ENOENT' });
});

// Invariant: the default is the starting list of a first pin, and a move works against the default pin.
test('a first pin goes after the default one, which can be moved past', async (t) => {
  const { base } = await setupEmbedded(t);
  assert.deepEqual((await pin(base, 'a')).body, { pins: ['code-conductor', 'a'] });
  assert.deepEqual(await stored(), ['code-conductor', 'a']);
  assert.deepEqual((await move(base, 'a', { before: 'code-conductor' })).body, { pins: ['a', 'code-conductor'] });
});

// Invariant: unpinning the default pin sticks across reloads and restarts, and it can be pinned again.
test('unpinning the host conductor sticks', async (t) => {
  const ctx = await setupEmbedded(t);
  assert.deepEqual((await unpin(ctx.base, 'code-conductor')).body, { pins: [] });
  assert.deepEqual(await listed(ctx.base), []);
  ctx.server.close();
  ({ server: ctx.server, base: ctx.base } = await boot());
  assert.deepEqual(await listed(ctx.base), []);
  assert.deepEqual((await pin(ctx.base, 'code-conductor')).body, { pins: ['code-conductor'] });
});

// Invariant: once the host conductor is unpinned, pinning another app does not bring it back.
test('pinning another app after unpinning the host conductor pins only that app', async (t) => {
  const { base } = await setupEmbedded(t);
  await unpin(base, 'code-conductor');
  assert.deepEqual(await stored(), []);
  assert.deepEqual((await pin(base, 'a')).body, { pins: ['a'] });
  assert.deepEqual(await listed(base), ['a']);
});

// Invariant: embedded, an existing file is taken as it is, an empty list included.
test('the host conductor is never added to an existing file', async (t) => {
  const { base } = await setupEmbedded(t);
  for (const ids of [[], ['a']]) {
    await seed(ids);
    assert.deepEqual(await listed(base), ids);
    assert.deepEqual(await stored(), ids);
  }
});

// Invariant: embedded, a file that is not a JSON array is moved aside and the list is what a missing file gives.
test('broken JSON and a non-array give the default pin when embedded', async (t) => {
  captureWarnings(t);
  const { base } = await setupEmbedded(t);
  for (const raw of ['["a",', '{"a":1}']) {
    await seed(raw);
    assert.deepEqual(await listed(base), ['code-conductor'], raw);
    assert.equal(await fs.readFile(`${pinsFile()}.corrupt`, 'utf8'), raw);
    assert.deepEqual((await pin(base, 'a')).body.pins, ['code-conductor', 'a'], raw);
    await fs.rm(pinsFile());
  }
});

// Invariant: a move lands the card next to its anchor, and repeating it changes nothing.
test('move before and after a pinned card', async (t) => {
  const { base } = await setup(t);
  for (const id of ['a', 'b', 'c']) await pin(base, id);
  for (let i = 0; i < 2; i++) assert.deepEqual((await move(base, 'c', { before: 'a' })).body.pins, ['c', 'a', 'b']);
  for (let i = 0; i < 2; i++) assert.deepEqual((await move(base, 'c', { after: 'a' })).body.pins, ['a', 'c', 'b']);
  for (let i = 0; i < 2; i++) assert.deepEqual((await move(base, 'b', { before: 'c' })).body.pins, ['a', 'b', 'c']);
  assert.deepEqual(await stored(), ['a', 'b', 'c']);
});

// Invariant: with a dormant pin between two visible ones, one move still carries a card past the other visible one.
test('move past a dormant pin', async (t) => {
  const { base } = await setup(t, ['a', 'b']);
  await seed(['a', 'x', 'b']);
  assert.deepEqual((await move(base, 'b', { before: 'a' })).body.pins, ['b', 'a', 'x']);
  await seed(['a', 'x', 'b']);
  assert.deepEqual((await move(base, 'a', { after: 'b' })).body.pins, ['x', 'b', 'a']);
});

// Invariant: a move involving an unpinned card is a 409, a malformed body a 400, and neither changes the order.
test('refused moves leave the order alone', async (t) => {
  const { base } = await setup(t);
  await pin(base, 'a');
  await pin(base, 'b');
  assert.equal((await move(base, 'c', { before: 'a' })).status, 409);
  assert.equal((await move(base, 'a', { after: 'c' })).status, 409);
  const bad = [undefined, {}, [], { before: 'b', after: 'b' }, { up: 'b' }, { before: 1 }, { before: '' }, { after: 'a' }];
  for (const body of bad) assert.equal((await move(base, 'a', body)).status, 400, JSON.stringify(body));
  assert.deepEqual(await stored(), ['a', 'b']);
});

// Invariant: concurrent pins of different apps all survive.
test('concurrent pins lose no update', async (t) => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  const { base } = await setup(t, ids);
  await Promise.all(ids.map((id) => pin(base, id)));
  assert.deepEqual((await listed(base)).sort(), ids);
});

// Invariant: a pin and its place survive its project being absent from the listing.
test('a pin outlives its project\'s absence', async (t) => {
  const { root, base } = await setup(t);
  for (const id of ['a', 'b', 'c']) await pin(base, id);
  await fs.rename(path.join(root, 'b'), path.join(root, '.away'));
  const gone = (await j(base, 'GET', '/api/apps')).body;
  assert.ok(!gone.apps.some((x) => x.id === 'b'));
  assert.deepEqual(gone.pins, ['a', 'b', 'c']);
  await fs.rename(path.join(root, '.away'), path.join(root, 'b'));
  assert.deepEqual(await listed(base), ['a', 'b', 'c']);
});

// Invariant: a file that is not a JSON array is set aside, never overwritten; the listing still answers and
// pinning works again.
test('broken JSON and a non-array are moved aside', async (t) => {
  const warnings = captureWarnings(t);
  const { base } = await setup(t);
  for (const raw of ['["a",', '{"a":1}']) {
    warnings.length = 0;
    await seed(raw);
    assert.deepEqual(await listed(base), [], raw);
    assert.equal(await fs.readFile(`${pinsFile()}.corrupt`, 'utf8'), raw);
    assert.equal(warnings.length, 1, raw);
    assert.ok(warnings[0].includes(pinsFile()), raw);
    assert.deepEqual((await pin(base, 'a')).body.pins, ['a'], raw);
    await unpin(base, 'a');
  }
});

// A directory in the file's place is unreadable for every user, root included.
async function assertUnreadableIsAnError(base) {
  await fs.mkdir(pinsFile());
  await fs.writeFile(path.join(pinsFile(), 'kept'), 'x');
  const res = await j(base, 'GET', '/api/apps');
  assert.equal(res.status, 500);
  assert.equal(res.body.pins, undefined);
  assert.equal((await pin(base, 'a')).status, 500);
  assert.deepEqual(await fs.readdir(pinsFile()), ['kept']);
  await assert.rejects(fs.access(`${pinsFile()}.corrupt`), { code: 'ENOENT' });
}

// Invariant: a pins file that can't be read is never taken for an empty list: the listing and a pin fail, and the
// file is left as it is.
test('an unreadable pins file fails the listing and is left alone', async (t) => {
  const { base } = await setup(t);
  await assertUnreadableIsAnError(base);
});

// Invariant: embedded, a pins file that can't be read is never taken for a missing one: no default list, and a pin
// does not overwrite it.
test('an unreadable pins file is not replaced by the default pin when embedded', async (t) => {
  const { base } = await setupEmbedded(t);
  await assertUnreadableIsAnError(base);
});

// Invariant: bad entries are dropped with a warning; the good ids keep their order.
test('bad entries in the array are skipped', async (t) => {
  const warnings = captureWarnings(t);
  const { base } = await setup(t);
  await seed(['b', 7, '', 'a', 'b']);
  assert.deepEqual(await listed(base), ['b', 'a']);
  assert.ok(warnings.some((w) => w.includes(pinsFile())));
  await pin(base, 'c');
  assert.deepEqual(await stored(), ['b', 'a', 'c']);
});
