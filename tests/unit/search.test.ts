import { beforeEach, describe, expect, it } from 'vitest';
import { formatBytes, formatDate } from '@/lib/dates';
import { getIndex } from '@/vault/linkIndex';
import { createNote, ensureFolder } from '@/vault/ops';
import { fuzzy, parseQuery, searchVault } from '@/vault/search';
import { useVault } from '@/vault/store';

const run = async (q: string, cs = false) => (await searchVault(getIndex(), parseQuery(q, cs), new AbortController().signal))!.map((r) => r.note.name).sort();

beforeEach(() => {
  useVault.setState({ entries: new Map() });
  createNote({ name: 'Apple pie', body: 'Bake the apple slowly.\nServe warm. #food/dessert' });
  createNote({ name: 'Car', body: 'Engine oil. Apple CarPlay.\n#garage', folder: ensureFolder('Things/Vehicles') });
  createNote({ name: 'Empty', body: '---\ntags: [food]\n---\n' });
});

describe('search', () => {
  it('requires all words, supports phrases, exclusion and OR', async () => {
    expect(await run('apple')).toEqual(['Apple pie', 'Car']);
    expect(await run('apple engine')).toEqual(['Car']);
    expect(await run('"serve warm"')).toEqual(['Apple pie']);
    expect(await run('apple -engine')).toEqual(['Apple pie']);
    expect(await run('oil OR tags')).toEqual(['Car', 'Empty']);
  });
  it('filters by tag (with nesting), path, file, regex and case', async () => {
    expect(await run('tag:food')).toEqual(['Apple pie', 'Empty']);
    expect(await run('tag:#food/dessert')).toEqual(['Apple pie']);
    expect(await run('path:vehicles')).toEqual(['Car']);
    expect(await run('path:"things/veh" apple')).toEqual(['Car']);
    expect(await run('file:pie')).toEqual(['Apple pie']);
    expect(await run('-tag:food')).toEqual(['Car']);
    expect(await run('/ap+le\\s\\w+Play/')).toEqual(['Car']);
    expect(await run('apple', true)).toEqual(['Apple pie']);
    expect(await run('tag:')).toEqual([]);
    expect(parseQuery('/[/').error).toBeTruthy();
  });
  it('returns excerpts with the right line and highlight', async () => {
    const [hit] = (await searchVault(getIndex(), parseQuery('warm'), new AbortController().signal))!;
    const m = hit!.matches[0]!;
    expect(m.line).toBe(2);
    expect(m.text.slice(m.start, m.end)).toBe('warm');
  });
  it('ranks fuzzy matches', () => {
    expect(fuzzy('dn', 'Daily notes')).toBeTruthy();
    expect(fuzzy('zz', 'Daily')).toBeNull();
    expect(fuzzy('note', 'Note')!.score).toBeGreaterThan(fuzzy('note', 'My notebook')!.score);
  });
});

describe('formatting', () => {
  it('formats dates and sizes', () => {
    const d = new Date(2026, 0, 3, 15, 4, 5);
    expect(formatDate(d, 'YYYY-MM-DD HH:mm:ss')).toBe('2026-01-03 15:04:05');
    expect(formatDate(d, 'ddd Do MMM YY, h:mm A [at] [W]W')).toBe('Sat 3rd Jan 26, 3:04 PM at W1');
    expect(formatBytes(1_536_000)).toBe('1.5 MB');
  });
});
