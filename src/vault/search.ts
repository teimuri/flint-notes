/** Full-text search over the decrypted vault. Runs entirely on this device. */
import type { VaultIndex } from './linkIndex';
import type { Note } from './types';

type Test =
  | { type: 'text'; value: string }
  | { type: 'regex'; value: RegExp }
  | { type: 'tag' | 'path' | 'file'; value: string };
interface Clause { not: boolean; test: Test }
/** Alternatives (OR) of required clauses (AND). */
export interface Query { groups: Clause[][]; caseSensitive: boolean; error: string | null }

export interface Match { line: number; from: number; to: number; text: string; start: number; end: number }
export interface SearchResult { note: Note; matches: Match[]; total: number; score: number }

const TOKEN = /(-)?(?:(tag|path|file):)?(?:"((?:[^"\\]|\\.)*)"|\/((?:[^/\\]|\\.)+)\/([a-z]*)|(\S+))/gi;

export function parseQuery(input: string, caseSensitive = false): Query {
  const groups: Clause[][] = [[]];
  let error: string | null = null;
  const fold = (s: string) => (caseSensitive ? s : s.toLowerCase());
  for (const m of input.matchAll(TOKEN)) {
    const [, minus, field, quoted, regex, , word] = m;
    if (word === 'OR' && !field && !minus) { if (groups.at(-1)!.length) groups.push([]); continue; }
    const not = !!minus;
    if (regex !== undefined && !field) {
      try {
        groups.at(-1)!.push({ not, test: { type: 'regex', value: new RegExp(regex, caseSensitive ? 'g' : 'gi') } });
      } catch {
        error = `"/${regex}/" is not a valid pattern`;
      }
      continue;
    }
    const value = (quoted !== undefined ? quoted.replace(/\\(.)/g, '$1') : (word ?? `/${regex}/`)).trim();
    // "tag:" with nothing after it means the user is still typing.
    if (!value || (!field && /^(tag|path|file):$/i.test(value))) continue;
    const type = (field?.toLowerCase() ?? 'text') as 'tag' | 'path' | 'file' | 'text';
    groups.at(-1)!.push({ not, test: { type, value: type === 'text' ? fold(value) : value.toLowerCase().replace(/^#/, '') } });
  }
  return { groups: groups.filter((g) => g.length), caseSensitive, error };
}

const lowered = new WeakMap<Note, string>();
function lower(note: Note): string {
  let text = lowered.get(note);
  if (text === undefined) lowered.set(note, (text = note.body.toLowerCase()));
  return text;
}

function* find(test: Test, note: Note, caseSensitive: boolean): Generator<[number, number]> {
  if (test.type === 'text') {
    const hay = caseSensitive ? note.body : lower(note);
    for (let i = hay.indexOf(test.value); i >= 0; i = hay.indexOf(test.value, i + test.value.length)) yield [i, i + test.value.length];
  } else if (test.type === 'regex') {
    for (const m of note.body.matchAll(test.value)) if (m[0]) yield [m.index, m.index + m[0].length];
  }
}

function matches(clause: Clause, note: Note, index: VaultIndex, q: Query, tagged: Map<string, Set<string>>): boolean {
  const { test } = clause;
  const name = q.caseSensitive ? note.name : note.name.toLowerCase();
  let hit: boolean;
  if (test.type === 'tag') {
    let set = tagged.get(test.value);
    if (!set) tagged.set(test.value, (set = index.notesWithTag(test.value)));
    hit = set.has(note.id);
  } else if (test.type === 'path') hit = index.path(note.id).toLowerCase().includes(test.value);
  else if (test.type === 'file') hit = note.name.toLowerCase().includes(test.value);
  else if (test.type === 'regex') hit = new RegExp(test.value.source, test.value.flags.replace('g', '')).test(note.body) || new RegExp(test.value.source, test.value.flags.replace('g', '')).test(note.name);
  else hit = name.includes(test.value) || !find(test, note, q.caseSensitive).next().done;
  return hit !== clause.not;
}

function excerpt(body: string, from: number, to: number, line: number): Match {
  const lineStart = body.lastIndexOf('\n', from - 1) + 1;
  const nextBreak = body.indexOf('\n', from);
  const lineEnd = nextBreak < 0 ? body.length : nextBreak;
  const start = Math.max(lineStart, from - 48);
  const end = Math.min(lineEnd, Math.max(to, from) + 110);
  const head = start > lineStart ? '…' : '';
  return { line, from, to, text: head + body.slice(start, end) + (end < lineEnd ? '…' : ''), start: head.length + from - start, end: head.length + Math.min(to, lineEnd) - start };
}

const MAX_MATCHES = 30;

export function searchNote(note: Note, index: VaultIndex, q: Query, tagged = new Map<string, Set<string>>()): SearchResult | null {
  const group = q.groups.find((g) => g.every((c) => matches(c, note, index, q, tagged)));
  if (!group) return null;
  const spans: [number, number][] = [];
  let score = 0;
  for (const c of group) {
    if (c.not || (c.test.type !== 'text' && c.test.type !== 'regex')) continue;
    if (c.test.type === 'text') {
      const name = q.caseSensitive ? note.name : note.name.toLowerCase();
      if (name === c.test.value) score += 100;
      else if (name.includes(c.test.value)) score += 40;
    }
    for (const span of find(c.test, note, q.caseSensitive)) {
      spans.push(span);
      if (spans.length > 5000) break;
    }
  }
  spans.sort((a, b) => a[0] - b[0]);
  score += Math.min(spans.length, 20);
  const list: Match[] = [];
  let line = 1;
  let at = 0;
  for (const [from, to] of spans.slice(0, MAX_MATCHES)) {
    for (let i = note.body.indexOf('\n', at); i >= 0 && i < from; i = note.body.indexOf('\n', at)) { line++; at = i + 1; }
    list.push(excerpt(note.body, from, to, line));
  }
  return { note, matches: list, total: spans.length, score };
}

/** Searches in slices so typing stays smooth in large vaults. Returns null if a newer search replaced this one. */
export async function searchVault(index: VaultIndex, q: Query, signal: AbortSignal): Promise<SearchResult[] | null> {
  if (!q.groups.length) return [];
  const out: SearchResult[] = [];
  const tagged = new Map<string, Set<string>>();
  let slice = performance.now();
  for (const note of index.notes) {
    const hit = searchNote(note, index, q, tagged);
    if (hit) out.push(hit);
    if (performance.now() - slice > 12) {
      await new Promise((r) => setTimeout(r));
      if (signal.aborted) return null;
      slice = performance.now();
    }
  }
  return signal.aborted ? null : out;
}

/** Fuzzy score for the switcher and command palette. Higher is better; null means no match. */
export function fuzzy(query: string, text: string): { score: number; hits: number[] } | null {
  const q = query.toLowerCase().replace(/\s+/g, '');
  if (!q) return { score: 0, hits: [] };
  const t = text.toLowerCase();
  const whole = t.indexOf(query.toLowerCase().trim());
  if (whole >= 0) {
    const n = query.trim().length;
    const boundary = whole === 0 || /[\s/_-]/.test(t[whole - 1]!);
    return { score: 1000 - whole - text.length / 10 + (boundary ? 200 : 0) + (n === t.length ? 500 : 0), hits: Array.from({ length: n }, (_, i) => whole + i) };
  }
  const hits: number[] = [];
  let score = 0;
  let at = -1;
  for (const c of q) {
    const i = t.indexOf(c, at + 1);
    if (i < 0) return null;
    if (i === at + 1) score += 8;
    if (i === 0 || /[\s/_-]/.test(t[i - 1]!)) score += 10;
    score -= Math.min(i - at - 1, 10);
    hits.push(i);
    at = i;
  }
  return { score: score - text.length / 10, hits };
}
