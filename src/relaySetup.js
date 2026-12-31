import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { environment } from './net.js';
import { projectsRoot, storeRoot } from './projects.js';

// What the page shows for starting the host relay (relay/relay.py): where it
// must run, and a command only where that command can work.

// Both mirror relay/relay.py, which owns them.
export const MIN_PYTHON = '3.9';
const STORE_REL = '.code-conductor/plugins/data/code-hub';

const CHECKOUT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const WSLPATH_TIMEOUT_MS = 2000;

const realPath = (p) => fs.realpath(p).catch(() => path.resolve(p));

const shellQuote = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);
// Double quotes work in both PowerShell and cmd.
const windowsQuote = (s) => `"${s}"`;

const windowsPaths = new Map(); // script → Promise<string | null>

// `script` as Windows names it, or null when wslpath can't say. Asked once per
// script, a failure included, so that polling never repeats the wait.
export function wslWindowsPath(script, { timeout = WSLPATH_TIMEOUT_MS } = {}) {
  let answer = windowsPaths.get(script);
  if (!answer) {
    answer = new Promise((resolve) => {
      execFile('wslpath', ['-w', script], { timeout, killSignal: 'SIGKILL' }, (error, stdout) => {
        const line = String(stdout).replace(/\r?\n$/, '');
        const usable = !error && !/[\r\n]/.test(line) && /^(\\\\|[A-Za-z]:\\)/.test(line);
        if (!usable) console.error(`[relaySetup] wslpath gave no Windows path for ${script}${error ? `: ${error.message}` : ''}`);
        resolve(usable ? line : null);
      });
    });
    windowsPaths.set(script, answer);
  }
  return answer;
}

// The setup for this code-hub, or null on a plain host, which needs no relay.
export async function relaySetup({ checkout = CHECKOUT, windowsPath = wslWindowsPath } = {}) {
  const env = environment();
  if (env === 'host') return null;
  const root = projectsRoot();
  const dataDir = storeRoot();
  const expectedDataDir = path.join(root, STORE_REL);
  const relative = path.relative(await realPath(root), await realPath(checkout));
  const outside = relative === '..' || relative.startsWith('../') || path.isAbsolute(relative);
  const problem = (await realPath(dataDir)) !== (await realPath(expectedDataDir)) ? 'data-dir' : outside ? 'outside' : null;
  const result = { python: MIN_PYTHON, projectsRoot: root, checkout, dataDir, expectedDataDir, problem, folder: null, commands: [] };
  if (problem) return result;

  const rel = path.join(relative, 'relay', 'relay.py');
  const windows = (script) => `py -3 ${windowsQuote(script)}`;
  const relativeWindows = windows(rel.replaceAll('/', '\\'));
  if (env === 'container') {
    result.folder = root;
    result.commands = [
      { platform: 'posix', command: `python3 ${shellQuote(rel)}` },
      { platform: 'windows', command: relativeWindows },
    ];
    return result;
  }
  const full = await windowsPath(path.join(checkout, 'relay', 'relay.py'));
  result.folder = full === null ? root : null;
  result.commands = [{ platform: 'windows', command: `${full === null ? relativeWindows : windows(full)} --wsl` }];
  return result;
}
