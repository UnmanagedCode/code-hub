import { promises as fs } from 'node:fs';
import path from 'node:path';
import { storeRoot } from './projects.js';
import { httpError } from './httpError.js';
import { isEmbedded, HOST_CONDUCTOR_ID } from './hostConductor.js';

// The pinned project cards: a JSON array of app ids in pin order, in code-hub's
// data dir (storeRoot()). No file means the default list (defaultPins). An id
// that names no listed main checkout keeps its place and has no effect (see the
// UI's lib/pins.ts).
// Changes are single operations on the stored list, never a replacement of it,
// so two clients changing different pins both keep their change.
export const PINS_FILENAME = 'pins.json';

export function pinsFile() {
  return path.join(storeRoot(), PINS_FILENAME);
}

// The list while there is no file: the host conductor when embedded in it. A
// change starts from it and writes the whole result, so unpinning it sticks.
function defaultPins() {
  return isEmbedded() ? [HOST_CONDUCTOR_ID] : [];
}

// A broken file is moved aside so a later write can't overwrite it. The parse
// error isn't logged: its message can quote the input.
async function moveAside(file, why) {
  await fs.rename(file, file + '.corrupt');
  console.warn(`[code-hub] ${file}: ${why}, moved aside to ${file}.corrupt — using the default pins`);
  return defaultPins();
}

// Read on every call (no cache), so a hand edit shows on the next listing. A
// read error other than a missing file propagates: read as missing, the next
// change would overwrite the list.
async function read() {
  const file = pinsFile();
  let raw;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return defaultPins();
    throw e;
  }
  let value;
  try {
    value = JSON.parse(raw);
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e;
    return moveAside(file, 'invalid JSON');
  }
  if (!Array.isArray(value)) return moveAside(file, 'must be a JSON array');
  const ids = [...new Set(value.filter((v) => typeof v === 'string' && v !== ''))];
  if (ids.length !== value.length) console.warn(`[code-hub] ${file}: ignoring entries that are not ids, or repeat one`);
  return ids;
}

async function write(ids) {
  const dir = storeRoot();
  await fs.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${process.pid}.pins.tmp`);
  await fs.writeFile(tmp, JSON.stringify(ids, null, 2));
  await fs.rename(tmp, pinsFile());
}

// One operation at a time, reads included: a read's move-aside could otherwise
// rename a good file that a concurrent write just published.
let queue = Promise.resolve();
function serialised(fn) {
  const run = queue.then(fn);
  queue = run.catch(() => {});
  return run;
}

// Apply `change` to the stored list and answer the result; nothing is written
// when the order stays the same.
function update(change) {
  return serialised(async () => {
    const ids = await read();
    const next = change(ids);
    if (next.length !== ids.length || next.some((id, i) => id !== ids[i])) await write(next);
    return next;
  });
}

export function list() {
  return serialised(read);
}

export function add(id) {
  return update((ids) => (ids.includes(id) ? ids : [...ids, id]));
}

export function remove(id) {
  return update((ids) => ids.filter((x) => x !== id));
}

// Move `id` next to another pin: `body` is exactly one of { before } or { after }.
export async function move(id, body) {
  const keys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
  const [side] = keys;
  const anchor = keys.length === 1 && (side === 'before' || side === 'after') ? body[side] : null;
  if (typeof anchor !== 'string' || anchor === '' || anchor === id) {
    throw httpError(400, 'ARGS_INVALID', 'provide exactly one of { before: id } or { after: id }, naming another app');
  }
  return update((ids) => {
    const missing = [id, anchor].find((x) => !ids.includes(x));
    if (missing !== undefined) throw httpError(409, 'NOT_PINNED', `'${missing}' is not pinned`);
    const next = ids.filter((x) => x !== id);
    next.splice(next.indexOf(anchor) + (side === 'after' ? 1 : 0), 0, id);
    return next;
  });
}
