import { describe, expect, it, vi } from 'vitest';
import { parseSet, readSet, toggled, writeSet } from './storedSet';

const KEY = 'code-hub:some';

describe('parseSet', () => {
  // Invariant: missing data is the default (nothing expanded), not a problem.
  it('null is empty with no problem', () => {
    expect(parseSet(null)).toStrictEqual({ values: new Set(), problem: null });
  });
  // Invariant: a valid array of ids is read as is.
  it('reads an array of ids', () => {
    expect(parseSet('["a","b"]')).toStrictEqual({ values: new Set(['a', 'b']), problem: null });
  });
  // Invariant: data that is not an array of ids reads as empty and reports a problem.
  it.each(['{bad', '{}', '"a"', '3'])('%s is empty with a problem', (raw) => {
    const r = parseSet(raw);
    expect(r.values.size).toBe(0);
    expect(r.problem).toBeTruthy();
  });
  // Invariant: string entries survive a mixed array, and the rest is reported.
  it('keeps the string entries of a mixed array and reports the rest', () => {
    const r = parseSet('["a",1,null]');
    expect(r.values).toStrictEqual(new Set(['a']));
    expect(r.problem).toBeTruthy();
  });
});

describe('toggled', () => {
  // Invariant: toggled adds a missing id and removes a present one, without mutating its input.
  it('toggled adds and removes', () => {
    const s = new Set(['a']);
    expect(toggled(s, 'b')).toStrictEqual(new Set(['a', 'b']));
    expect(toggled(s, 'a')).toStrictEqual(new Set());
    expect(s).toStrictEqual(new Set(['a']));
  });
});

describe('readSet / writeSet', () => {
  // Invariant: a storage that throws on read warns once and reads as empty.
  it('a throwing getItem warns once and reads empty', () => {
    const warn = vi.fn();
    const storage = { getItem: () => { throw new Error('denied'); } };
    expect(readSet(storage, KEY, warn).size).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });
  // Invariant: a storage that throws on write warns once and does not throw.
  it('a throwing setItem warns once and does not throw', () => {
    const warn = vi.fn();
    writeSet({ setItem: () => { throw new Error('quota'); } }, KEY, new Set(), warn);
    expect(warn).toHaveBeenCalledTimes(1);
  });
  // Invariant: no storage at all is a silent in-memory mode.
  it('a null storage reads empty and writes nothing, without a warning', () => {
    const warn = vi.fn();
    expect(readSet(null, KEY, warn).size).toBe(0);
    writeSet(null, KEY, new Set(), warn);
    expect(warn).not.toHaveBeenCalled();
  });
  // Invariant: corrupt stored data warns with a message naming the key.
  it('corrupt data warns naming the key', () => {
    const warn = vi.fn();
    expect(readSet({ getItem: () => '{bad' }, KEY, warn).size).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain(KEY);
  });
  // Invariant: a write lands under the key, sorted, and reads back.
  it('writes under the key', () => {
    const store = new Map<string, string>();
    writeSet({ setItem: (k, v) => void store.set(k, v) }, KEY, new Set(['b', 'a']), vi.fn());
    expect(store.get(KEY)).toBe('["a","b"]');
    expect(readSet({ getItem: (k) => store.get(k) ?? null }, KEY, vi.fn())).toStrictEqual(new Set(['a', 'b']));
  });
});
