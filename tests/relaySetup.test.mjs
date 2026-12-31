import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs, readFileSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { relaySetup, wslWindowsPath, MIN_PYTHON } from '../src/relaySetup.js';
import { _setEnvironmentProbe } from '../src/net.js';
import { REPO_ROOT, requirePython, findPython, waitFor, mkRoot, rmRoot, dataDirIn } from './helpers.mjs';

// src/relaySetup.js: what the page shows for starting the host relay.

async function setup(t, env = 'container') {
  const root = await mkRoot();
  _setEnvironmentProbe(() => env);
  t.after(async () => {
    _setEnvironmentProbe(null);
    await rmRoot(root);
  });
  return root;
}

const commandFor = (result, platform) => result.commands.find((c) => c.platform === platform)?.command;
const noWindowsPath = async () => null;

// Invariant: the posix command, run as shown in the named folder, starts the relay on this code-hub's store,
// with a checkout path that needs quoting.
test('the shown command starts the relay on this store', async (t) => {
  if (!requirePython(t)) return;
  const root = await setup(t);
  const checkout = path.join(root, '.plugins', "code hub's");
  await fs.cp(path.join(REPO_ROOT, 'relay'), path.join(checkout, 'relay'), { recursive: true });

  const result = await relaySetup({ checkout });
  const py = findPython();
  const shown = commandFor(result, 'posix');
  assert.match(shown, /^python3 /);
  const run = `exec ${[py.cmd, ...py.args].join(' ')} ${shown.slice('python3 '.length)} --listen 127.0.0.1:0 --advertise 127.0.0.1`;
  const proc = spawn('sh', ['-c', run], { cwd: result.folder, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr += d; });
  const exited = new Promise((r) => proc.once('exit', r));
  t.after(async () => { proc.kill('SIGKILL'); await exited; });

  const host = path.join(dataDirIn(root), 'relay', 'host.json');
  await waitFor(() => {
    assert.equal(proc.exitCode, null, `the relay exited: ${stderr}`);
    return existsSync(host);
  });
});

// Invariant: the Python floor shown is the one relay.py enforces.
test("MIN_PYTHON is relay.py's floor", () => {
  const relay = readFileSync(path.join(REPO_ROOT, 'relay', 'relay.py'), 'utf8');
  const [, major, minor] = /sys\.version_info < \((\d+), (\d+)\)/.exec(relay);
  assert.equal(MIN_PYTHON, `${major}.${minor}`);
});

// Invariant: in a container both platforms get a command relative to the projects root, holding no container path.
test('container: commands for both platforms, relative to the projects root', async (t) => {
  const root = await setup(t);
  const checkout = path.join(root, '.plugins', 'code-hub');
  await fs.mkdir(checkout, { recursive: true });
  const result = await relaySetup({ checkout });
  assert.equal(result.problem, null);
  assert.equal(result.folder, root);
  assert.equal(result.projectsRoot, root);
  assert.equal(result.checkout, checkout);
  assert.equal(result.dataDir, dataDirIn(root));
  assert.equal(result.expectedDataDir, dataDirIn(root));
  assert.deepEqual(result.commands, [
    { platform: 'posix', command: 'python3 .plugins/code-hub/relay/relay.py' },
    { platform: 'windows', command: 'py -3 ".plugins\\code-hub\\relay\\relay.py"' },
  ]);
});

// Invariant: on a plain host there is nothing to set up.
test('host: null', async (t) => {
  await setup(t, 'host');
  assert.equal(await relaySetup(), null);
});

// Invariant: under WSL 2 the command carries --wsl and the full Windows path in double quotes, usable from any
// folder; without that path it is relative to the folder named.
test('wsl: the full Windows path, else the relative form', async (t) => {
  const root = await setup(t, 'wsl');
  const checkout = path.join(root, '.plugins', 'code-hub');
  await fs.mkdir(checkout, { recursive: true });
  const asked = [];
  const full = await relaySetup({ checkout, windowsPath: async (script) => { asked.push(script); return '\\\\wsl.localhost\\My Distro\\relay.py'; } });
  assert.deepEqual(asked, [path.join(checkout, 'relay', 'relay.py')]);
  assert.equal(full.folder, null);
  assert.deepEqual(full.commands, [{ platform: 'windows', command: 'py -3 "\\\\wsl.localhost\\My Distro\\relay.py" --wsl' }]);

  const relative = await relaySetup({ checkout, windowsPath: noWindowsPath });
  assert.equal(relative.folder, root);
  assert.deepEqual(relative.commands, [{ platform: 'windows', command: 'py -3 ".plugins\\code-hub\\relay\\relay.py" --wsl' }]);
});

// A `wslpath` with this script body, first on PATH for the rest of the test.
async function fakeWslpath(t, body) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codehub-wslpath-'));
  const before = process.env.PATH;
  if (body !== null) await fs.writeFile(path.join(dir, 'wslpath'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  process.env.PATH = body === null ? dir : `${dir}${path.delimiter}${before}`;
  t.after(async () => {
    process.env.PATH = before;
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

// Invariant: only a UNC or drive path on one line is taken from wslpath. Each case asks about a script of its own,
// since an answer is kept per script.
for (const [name, body, expected] of [
  ['a UNC path', "printf '%s\\n' '\\\\wsl.localhost\\d\\x y'", '\\\\wsl.localhost\\d\\x y'],
  ['a drive path', "printf '%s\\n' 'C:\\x'", 'C:\\x'],
  ['missing', null, null],
  ['failing', "printf '%s\\n' 'C:\\x'; exit 1", null],
  ['not a Windows path', 'echo /home/x', null],
  ['two lines', "printf '%s\\n' 'C:\\x' 'C:\\y'", null],
]) {
  test(`wslWindowsPath: ${name}`, async (t) => {
    await fakeWslpath(t, body);
    assert.equal(await wslWindowsPath(`/scripts/${name}`), expected);
  });
}

// Invariant: a wslpath that hangs is given up at the limit, and its answer is kept: it is not waited for again.
test('wslWindowsPath: a hang is bounded and asked once', async (t) => {
  const dir = await fakeWslpath(t, 'echo run >> "$(dirname "$0")/runs"; exec sleep 30');
  assert.equal(await wslWindowsPath('/scripts/hang', { timeout: 200 }), null);
  assert.equal(await wslWindowsPath('/scripts/hang', { timeout: 200 }), null);
  assert.equal(readFileSync(path.join(dir, 'runs'), 'utf8'), 'run\n');
});

// Invariant: a checkout outside the projects root, or a data dir elsewhere, is named as the problem and gets no
// command.
test('no command for a checkout outside the root or a data dir elsewhere', async (t) => {
  const root = await setup(t);
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'codehub-checkout-'));
  t.after(() => fs.rm(outside, { recursive: true, force: true }));
  const out = await relaySetup({ checkout: outside });
  assert.equal(out.problem, 'outside');
  assert.deepEqual(out.commands, []);
  assert.equal(out.folder, null);

  process.env.CONDUCTOR_PLUGIN_DATA_DIR = path.join(outside, 'data');
  const elsewhere = await relaySetup({ checkout: path.join(root, 'code-hub') });
  assert.equal(elsewhere.problem, 'data-dir');
  assert.equal(elsewhere.dataDir, path.join(outside, 'data'));
  assert.equal(elsewhere.expectedDataDir, dataDirIn(root));
  assert.deepEqual(elsewhere.commands, []);
});

// Invariant: a projects root reached through a symlink still counts as holding the checkout.
test('a symlinked projects root', async (t) => {
  const root = await setup(t);
  const checkout = path.join(root, 'code-hub');
  await fs.mkdir(checkout);
  const link = `${root}-link`;
  await fs.symlink(root, link);
  t.after(() => fs.rm(link, { force: true }));
  process.env.PROJECTS_ROOT = link;
  process.env.CONDUCTOR_PLUGIN_DATA_DIR = dataDirIn(link);
  const result = await relaySetup({ checkout });
  assert.equal(result.problem, null);
  assert.equal(result.projectsRoot, link);
  assert.equal(commandFor(result, 'posix'), 'python3 code-hub/relay/relay.py');
});
