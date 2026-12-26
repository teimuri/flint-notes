import { describe, expect, it } from 'vitest';
import { NOTHING, type Selection, chosen, range, toggle } from '@/ui/panels/selection';

const ROWS = ['folder', 'a', 'b', 'c', 'd'];
const ids = (s: Selection) => [...s.ids].sort().join('');
const parent = (id: string) => (id === 'a' || id === 'b' ? 'folder' : null);

describe('selecting rows', () => {
  it('adds and removes one, and starts from the open note', () => {
    let s = toggle(NOTHING, 'c', ROWS, 'a');
    expect(ids(s)).toBe('ac');
    s = toggle(s, 'd', ROWS, 'a');
    expect(ids(s)).toBe('acd');
    s = toggle(toggle(s, 'a', ROWS, 'a'), 'd', ROWS, 'a');
    expect(ids(s)).toBe('c');
    expect(toggle(s, 'c', ROWS, 'a')).toBe(NOTHING);
    expect(ids(toggle(NOTHING, 'c', ROWS, 'not listed'))).toBe('c');
    expect(ids(toggle(NOTHING, 'a', ROWS, 'a'))).toBe('a');
  });
  it('selects a range in both directions from where it started', () => {
    let s = range(NOTHING, 'c', ROWS, 'a');
    expect(ids(s)).toBe('abc');
    s = range({ ...NOTHING, anchor: 'c' }, 'd', ROWS, 'a');
    expect(ids(s)).toBe('cd');
    expect(ids(range(s, 'b', ROWS, 'a'))).toBe('bc');
    expect(ids(range({ ...s, ids: new Set(['a']) }, 'd', ROWS, null, true))).toBe('acd');
    expect(ids(range(NOTHING, 'c', ROWS, null))).toBe('c');
  });
  it('acts on what can be seen, and once on what is inside a selected folder', () => {
    expect(chosen({ ...NOTHING, ids: new Set(['a', 'folder', 'd']) }, ROWS, parent)).toEqual(['folder', 'd']);
    expect(chosen({ ...NOTHING, ids: new Set(['a', 'd']) }, ['folder', 'c', 'd'], parent)).toEqual(['d']);
  });
});
