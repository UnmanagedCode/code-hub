import { promises as fs } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { storeRoot } from './projects.js';
import { writePrivate } from './privateFile.js';

// The key that signs login cookies (see shareCookies.js), kept in the data dir
// so that they outlive code-hub. Read on every call, not cached.
export const LOGIN_KEY_FILENAME = 'login-key';

export function loginKeyFile() {
  return path.join(storeRoot(), LOGIN_KEY_FILENAME);
}

const KEY_BYTES = 32;
const VALID = /^[A-Za-z0-9_-]{43}\n?$/; // KEY_BYTES in base64url

async function readOrCreate() {
  const file = loginKeyFile();
  try {
    const raw = await fs.readFile(file, 'utf8').catch((e) => { if (e.code === 'ENOENT') return null; throw e; });
    if (raw !== null && VALID.test(raw)) return Buffer.from(raw.trim(), 'base64url');
    // The content isn't logged: it may be most of a key.
    if (raw !== null) console.warn(`[code-hub] ${file}: not a login key, replaced — visitors log in again`);
    const key = crypto.randomBytes(KEY_BYTES);
    await writePrivate(file, `${key.toString('base64url')}\n`);
    return key;
  } catch (e) {
    console.error(`[code-hub] ${file}: ${e.message} — logins on this share end with it`);
    return crypto.randomBytes(KEY_BYTES);
  }
}

// One at a time, or two shares starting at once would each create a key.
let queue = Promise.resolve();
export function loginKey() {
  const run = queue.then(readOrCreate);
  queue = run.catch(() => {});
  return run;
}
