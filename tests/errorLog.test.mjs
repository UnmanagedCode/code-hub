import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, statSync, existsSync, readdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { mkRoot, rmRoot, dataDirIn } from './helpers.mjs';
import { recordHubError, errorLogFile, ERROR_LOG_CAP_BYTES, MAX_FIELD_CHARS } from '../src/errorLog.js';

const lines = (f) => readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

async function root(t, opts) {
  const r = await mkRoot(opts);
  t.after(() => rmRoot(r));
  return r;
}

// Invariant: each record is one parseable JSON line in <dataDir>/hub-errors.log,
// mode 0600, carrying kind/action/code/message/stack.
test('E1: a record is one JSON line, mode 0600, with the documented fields', async (t) => {
  const r = await root(t);
  const err = Object.assign(new Error('boom'), { code: 'EPIPE' });
  assert.equal(recordHubError({ kind: 'stdioError', action: 'continue', stream: 'stderr', error: err }), true);
  assert.equal(recordHubError({ kind: 'unhandledRejection', action: 'continue', error: 'just a string' }), true);
  const f = errorLogFile();
  assert.equal(f, `${dataDirIn(r)}/hub-errors.log`);
  assert.equal(statSync(f).mode & 0o777, 0o600);
  const [a, b] = lines(f);
  assert.equal(a.kind, 'stdioError');
  assert.equal(a.action, 'continue');
  assert.equal(a.stream, 'stderr');
  assert.equal(a.code, 'EPIPE');
  assert.equal(a.message, 'boom');
  assert.match(a.stack, /boom/);
  assert.ok(!Number.isNaN(Date.parse(a.at)));
  assert.equal(b.kind, 'unhandledRejection');
  assert.ok(b.message.includes('just a string'));
  assert.equal(b.stack, null);
  assert.equal(b.code, null);
  assert.equal('stream' in b, false);
});

// Invariant: the file never exceeds ERROR_LOG_CAP_BYTES and exactly one older
// generation is kept.
test('E2: crossing the cap rotates to a single .1 generation', async (t) => {
  await root(t);
  const f = errorLogFile();
  const prefill = 'x'.repeat(ERROR_LOG_CAP_BYTES - 10);
  recordHubError({ kind: 'stdioError', action: 'continue', stream: 'stdout', error: new Error('seed') }); // creates the data dir
  writeFileSync(f, prefill);
  recordHubError({ kind: 'uncaughtException', action: 'exit', error: new Error('after') });
  assert.equal(readFileSync(`${f}.1`, 'utf8'), prefill);
  const live = lines(f);
  assert.equal(live.length, 1);
  assert.equal(live[0].message, 'after');
  assert.ok(statSync(f).size <= ERROR_LOG_CAP_BYTES);
  // Rotating again overwrites the existing .1.
  writeFileSync(f, 'y'.repeat(ERROR_LOG_CAP_BYTES - 10));
  recordHubError({ kind: 'uncaughtException', action: 'exit', error: new Error('again') });
  assert.equal(readFileSync(`${f}.1`, 'utf8'), 'y'.repeat(ERROR_LOG_CAP_BYTES - 10));
  assert.equal(lines(f).length, 1);
  // Exactly one older generation: no .2 (or any other sibling) after two rotations.
  assert.deepEqual(readdirSync(dirname(f)).filter((n) => n.startsWith('hub-errors.log')).sort(), ['hub-errors.log', 'hub-errors.log.1']);
});

// Invariant: one record cannot blow the bound.
test('E3: oversized message and stack are truncated', async (t) => {
  await root(t);
  const err = new Error('m'.repeat(MAX_FIELD_CHARS * 4));
  err.stack = 's'.repeat(MAX_FIELD_CHARS * 4);
  recordHubError({ kind: 'uncaughtException', action: 'exit', error: err });
  const [rec] = lines(errorLogFile());
  assert.ok(rec.message.length <= MAX_FIELD_CHARS);
  assert.ok(rec.stack.length <= MAX_FIELD_CHARS);
});

// Invariant: recording never throws and creates nothing without a data dir.
test('E4: without a data dir it returns false, throws nothing, writes nothing', async (t) => {
  const r = await root(t, { bridgeFallback: true }); // writes no hub-settings, so no data dir exists yet
  const saved = process.env.CONDUCTOR_PLUGIN_DATA_DIR;
  t.after(() => { process.env.CONDUCTOR_PLUGIN_DATA_DIR = saved; });
  delete process.env.CONDUCTOR_PLUGIN_DATA_DIR;
  assert.equal(recordHubError({ kind: 'uncaughtException', action: 'exit', error: new Error('x') }), false);
  assert.equal(existsSync(dataDirIn(r)), false);
});

// Invariant: a single record never exceeds the cap and is never lost to rotation,
// whatever the error's own fields hold.
test('E5: a huge error.code is clipped; the record lands within the cap, with or without a file', async (t) => {
  await root(t);
  const f = errorLogFile();
  const err = () => Object.assign(new Error('x'), { code: 'c'.repeat(2 * 1024 * 1024) });
  assert.equal(recordHubError({ kind: 'uncaughtException', action: 'exit', error: err() }), true, 'no existing file');
  assert.ok(statSync(f).size <= ERROR_LOG_CAP_BYTES);
  assert.ok(lines(f)[0].code.length <= MAX_FIELD_CHARS);
  assert.equal(existsSync(`${f}.1`), false, 'nothing to rotate');
  assert.equal(recordHubError({ kind: 'uncaughtException', action: 'exit', error: err() }), true, 'existing file');
  assert.ok(statSync(f).size <= ERROR_LOG_CAP_BYTES);
  assert.ok(lines(f).every((r) => r.code.length <= MAX_FIELD_CHARS));
});
