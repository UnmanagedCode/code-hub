import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { loginKey, loginKeyFile } from '../src/loginKey.js';
import { mkRoot, rmRoot, REPO_ROOT } from './helpers.mjs';

const b64 = (key) => key.toString('base64url');
const stored = async () => (await fs.readFile(loginKeyFile(), 'utf8')).trim();

async function root(t) {
  const dir = await mkRoot();
  t.after(() => rmRoot(dir));
  return dir;
}

function capture(t, method) {
  const lines = [];
  const real = console[method];
  console[method] = (...a) => lines.push(a.join(' '));
  t.after(() => { console[method] = real; });
  return lines;
}

// Invariant: a data dir has one key, readable by its owner only, and another data dir has another.
test('the key is created once, 0600, and reused', async (t) => {
  await root(t);
  const first = await loginKey();
  assert.equal(first.length, 32);
  assert.equal((await fs.stat(loginKeyFile())).mode & 0o777, 0o600);
  assert.equal(b64(await loginKey()), b64(first));
  await root(t);
  assert.notEqual(b64(await loginKey()), b64(first));
});

// Invariant: calls that start together on a fresh data dir all get the stored key.
test('simultaneous first calls get one key', async (t) => {
  await root(t);
  const keys = (await Promise.all([loginKey(), loginKey(), loginKey(), loginKey()])).map(b64);
  assert.deepEqual(keys, Array(4).fill(await stored()));
});

// Invariant: a file that isn't a key is replaced by one, with a warning that doesn't quote it.
test('a malformed file is replaced', async (t) => {
  for (const content of ['', 'c2hvcnQ\n', 'not a key: hunter2 '.repeat(4)]) {
    await root(t);
    const warnings = capture(t, 'warn');
    await fs.writeFile(loginKeyFile(), content);
    const key = await loginKey();
    assert.equal(b64(key), await stored());
    assert.equal(warnings.length, 1, content);
    if (content) assert.ok(!warnings[0].includes(content.trim()));
  }
});

// Invariant: a key file that can't be read is left as it is and logged, and each call still yields a usable key of its own.
test('an unreadable file breaks nothing', async (t) => {
  await root(t);
  const errors = capture(t, 'error');
  // A link to itself: reading it fails, as root too, while a rename would replace it.
  await fs.symlink(path.basename(loginKeyFile()), loginKeyFile());
  const [first, second] = [await loginKey(), await loginKey()];
  assert.deepEqual([first.length, second.length], [32, 32]);
  assert.notEqual(b64(first), b64(second));
  assert.ok((await fs.lstat(loginKeyFile())).isSymbolicLink());
  assert.equal(errors.length, 2);
});

// Invariant: two processes creating the key at once leave one valid 0600 file, holding one of their keys, and no temporary file.
test('two processes creating the key agree afterwards', async (t) => {
  await root(t);
  const url = pathToFileURL(path.join(REPO_ROOT, 'src', 'loginKey.js')).href;
  const code = `import { loginKey } from ${JSON.stringify(url)}; process.stdout.write((await loginKey()).toString('base64url'));`;
  const run = () => promisify(execFile)(process.execPath, ['--input-type=module', '-e', code]);
  const printed = (await Promise.all([run(), run()])).map((r) => r.stdout);
  assert.ok(printed.includes(await stored()));
  assert.equal((await fs.stat(loginKeyFile())).mode & 0o777, 0o600);
  assert.equal(b64(await loginKey()), await stored());
  assert.deepEqual((await fs.readdir(path.dirname(loginKeyFile()))).filter((n) => n.endsWith('.tmp')), []);
});
