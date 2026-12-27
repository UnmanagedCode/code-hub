// A set of strings kept in browser storage as a JSON array. No I/O here throws: a failure goes to `warn`, naming the
// key, and leaves the in-memory state in charge.

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Lenient: string entries are kept, anything else is dropped and reported through `problem`. */
export function parseSet(raw: string | null): { values: Set<string>; problem: string | null } {
  if (raw === null) return { values: new Set(), problem: null };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (e) {
    return { values: new Set(), problem: `not valid JSON (${reason(e)})` };
  }
  if (!Array.isArray(value)) return { values: new Set(), problem: 'not an array' };
  const values = new Set(value.filter((v): v is string => typeof v === 'string'));
  return { values, problem: values.size === value.length ? null : 'has non-string entries' };
}

export function toggled(set: ReadonlySet<string>, value: string): Set<string> {
  const next = new Set(set);
  if (!next.delete(value)) next.add(value);
  return next;
}

export function readSet(storage: Pick<Storage, 'getItem'> | null, key: string, warn: (msg: string) => void): Set<string> {
  if (!storage) return new Set();
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch (e) {
    warn(`code-hub: cannot read ${key} from localStorage: ${reason(e)}`);
    return new Set();
  }
  const { values, problem } = parseSet(raw);
  if (problem) warn(`code-hub: ${key} in localStorage is ${problem}`);
  return values;
}

export function writeSet(storage: Pick<Storage, 'setItem'> | null, key: string, set: ReadonlySet<string>, warn: (msg: string) => void): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify([...set].sort()));
  } catch (e) {
    warn(`code-hub: cannot write ${key} to localStorage: ${reason(e)}`);
  }
}
