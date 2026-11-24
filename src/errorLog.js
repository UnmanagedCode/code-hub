// The hub's own crash record: one JSON line per stdio error, unhandled
// rejection or uncaught exception, in a size-bounded file directly in the data
// dir (not under logs/, which appLog's sweep owns). Written synchronously so a
// record lands before an exit, and it never throws or writes to the console:
// it runs inside process-level handlers, where a throw would change the exit
// code and a stdio failure has nowhere to be reported.
import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';
import { storeRoot } from './projects.js';

export const ERROR_LOG_FILENAME = 'hub-errors.log';
export const ERROR_LOG_CAP_BYTES = 1024 * 1024;
export const MAX_FIELD_CHARS = 8192;

export function errorLogFile() {
  return path.join(storeRoot(), ERROR_LOG_FILENAME);
}

const clip = (s) => (typeof s === 'string' && s.length > MAX_FIELD_CHARS ? s.slice(0, MAX_FIELD_CHARS) : s);

// kind: 'stdioError' | 'unhandledRejection' | 'uncaughtException';
// action: 'continue' | 'exit'; stream only for stdioError.
// Returns whether the record was written.
export function recordHubError({ kind, action, stream, error }) {
  try {
    const file = errorLogFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const line = JSON.stringify({
      at: new Date().toISOString(),
      kind,
      action,
      ...(stream ? { stream } : {}),
      code: typeof error?.code === 'string' ? clip(error.code) : typeof error?.code === 'number' ? error.code : null,
      message: clip(error instanceof Error ? error.message : util.inspect(error, { depth: 2 })),
      stack: clip(error?.stack ?? null),
    }) + '\n';
    let size = 0;
    try { size = fs.statSync(file).size; } catch (e) { if (e.code !== 'ENOENT') throw e; }
    // Every field is bounded, so one line is far below the cap: rotation always
    // leaves room for it. Rotate only a file that exists and has content.
    if (size > 0 && size + Buffer.byteLength(line) > ERROR_LOG_CAP_BYTES) fs.renameSync(file, `${file}.1`);
    fs.appendFileSync(file, line, { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}
