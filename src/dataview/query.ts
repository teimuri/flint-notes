/**
 * Data views: blocks in a note that list other notes. Flint has one, the notes that name this one in a property such as "Parents".
 * It is written as a "sub-content" block. The same list written for Obsidian's Dataview plugin is recognised too, and so is the one
 * of all notes that link here, but their code is never run.
 */
import { splitFrontmatter } from '../markdown/parse';
import { type VaultIndex, byName, getIndex } from '../vault/linkIndex';
import type { Note } from '../vault/types';

export interface DataView {
  /** The property that has to link to the note the block is in, or null when a link anywhere in a note counts. */
  property: string | null;
  /** How many lines of each note to show. */
  lines: number;
  /** Show list items and quotes too, not only plain text. */
  lists: boolean;
}

/** A loop over every note that links here: for (let p of dv.pages("[[]]")) */
const ALL_LINKING = /\bfor\s*\(\s*(?:let|const|var)\s+\w+\s+of\s+dv\.pages\(\s*(["'`])\[\[\]\]\1\s*\)\s*\)/;

export function readView(language: string, code: string): DataView | null {
  const lang = language.toLowerCase();
  if (lang === 'sub-content') return { property: 'Parents', lines: 3, lists: false };
  if (lang !== 'dataviewjs') return null;
  const lines = Number((/\.length\s*>=?\s*(\d+)/.exec(code) ?? /\.slice\(\s*0\s*,\s*(\d+)\s*\)/.exec(code))?.[1] ?? 3);
  // Code that leaves list items out tests for the characters they start with.
  const lists = !code.includes('[-*+]');
  if (ALL_LINKING.test(code) && /\bdv\.io\.load\(/.test(code) && !/\.where\(/.test(code)) return { property: null, lines, lists };
  if (!/\bdv\.pages\(/.test(code) || !/\bdv\.current\(\)/.test(code)) return null;
  const filter = /\.where\(\s*\(?\s*(\w+)\s*\)?\s*=>([\s\S]*)/.exec(code);
  const property = filter && new RegExp(`\\b${filter[1]}(?:\\.(\\w+)|\\[["']([^"'\\]]+)["']\\])`).exec(filter[2]!);
  const name = property?.[1] ?? property?.[2];
  // It must compare the links in that property with the note itself. Any other query stays visible as code.
  if (!name || name === 'file' || !/\.path\s*={2,3}\s*\w/.test(code)) return null;
  return { property: name, lines, lists };
}

const found = new WeakMap<VaultIndex, Map<string, Map<string, Note[]>>>();

/** Notes with a link to `id` in `property`, by name. A link anywhere else in a note does not count, unless `property` is null. */
export function notesNaming(id: string, property: string | null, index = getIndex()): Note[] {
  if (property === null) {
    const from = index.back.get(id);
    return from ? index.notes.filter((n) => n.id !== id && from.has(n.id)).sort(byName) : [];
  }
  const wanted = property.toLowerCase();
  const known = found.get(index) ?? new Map<string, Map<string, Note[]>>();
  found.set(index, known);
  let byTarget = known.get(wanted);
  if (!byTarget) {
    byTarget = new Map();
    for (const note of index.notes) {
      const end = index.parsed.get(note.id)!.frontmatter?.to ?? 0;
      const targets = new Set<string>();
      for (const link of index.out.get(note.id)!) {
        if (link.from >= end) break;
        if (link.to_ && link.to_ !== note.id && propertyAt(note.body, link.from) === wanted) targets.add(link.to_);
      }
      for (const target of targets) byTarget.set(target, [...(byTarget.get(target) ?? []), note]);
    }
    for (const notes of byTarget.values()) notes.sort(byName);
    known.set(wanted, byTarget);
  }
  return byTarget.get(id) ?? [];
}

/** Name of the property a place in the frontmatter belongs to, in lower case. */
const propertyAt = (body: string, at: number): string | undefined =>
  [...body.slice(0, at).matchAll(/^(["']?)([^\s"'#:-][^:\n]*?)\1\s*:/gm)].at(-1)?.[2]!.toLowerCase();

const isListOrQuote = (line: string) => /^>/.test(line) || /^[-*+]\s/.test(line) || /^\d+[.)]\s/.test(line);

/** The first lines of plain text before any heading. Tables, embeds and code are left out, and so are lists and quotes unless asked for. */
export function previewOf(body: string, lines: number, lists = false): string {
  const text = body.slice(splitFrontmatter(body)?.to ?? 0)
    .replace(/`{3}[\s\S]*?`{3}/g, '').replace(/\$\$[\s\S]*?\$\$/g, '').replace(/<!--[\s\S]*?-->|%%[\s\S]*?%%/g, '');
  const out: string[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (/^#{1,6}\s/.test(line)) break;
    const isText = !(/^\|/.test(line) || /^[\s|:-]+$/.test(line) || (!lists && isListOrQuote(line)) || /^!(\[\[|\[)/.test(line)
      || /^([-*_])(\s*\1){2,}$/.test(line) || /^<\/?[a-zA-Z]/.test(line) || /^[\w\s-]+::/.test(line));
    if (isText) out.push(line);
    if (out.length >= lines) break;
  }
  return out.join('\n\n');
}
