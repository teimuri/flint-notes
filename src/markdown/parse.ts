/** Fast scanner that extracts links, tags, headings and properties from a note without building a full syntax tree. */
import { parse as parseYaml } from 'yaml';

export interface ParsedLink {
  type: 'wiki' | 'md';
  embed: boolean;
  /** Note or file name/path as written, decoded. Empty for links within the same note. */
  target: string;
  /** Heading ("#Heading") or block ("#^id") part, including the "#". */
  sub: string;
  alias: string | null;
  from: number;
  to: number;
}
export interface Heading { level: number; text: string; from: number; line: number }
export interface TagRef { tag: string; from: number }
export interface Frontmatter { from: number; to: number; raw: string; data: Record<string, unknown>; error: string | null }
export interface ParsedNote {
  frontmatter: Frontmatter | null;
  links: ParsedLink[];
  headings: Heading[];
  tags: TagRef[];
  aliases: string[];
  blocks: Map<string, number>;
}

const FRONTMATTER = /^---[ \t]*\n(?:([\s\S]*?)\n)?---[ \t]*(?:\n|$)/;
const FENCE = /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+)*(`{3,}|~{3,})(.*)$/;
const WIKI = /(!?)\[\[([^[\]\n|#]*)((?:#[^[\]\n|]*)?)(?:\|([^[\]\n]*))?\]\]/g;
const MD_LINK = /(!?)\[((?:[^[\]\n\\]|\\.)*)\]\(\s*(?:<([^<>\n]+)>|([^\s()<>]+(?:\([^\s()]*\)[^\s()]*)*))(?:\s+"[^"\n]*")?\s*\)/g;
const TAG = /(?<=^|[\s(,;])#([\p{L}\p{N}_/-]+)/gmu;
export const TAG_BODY = /^[\p{L}\p{N}_/-]+/u;

export function splitFrontmatter(body: string): { raw: string; to: number } | null {
  const m = FRONTMATTER.exec(body);
  return m ? { raw: m[1] ?? '', to: m[0].length } : null;
}

function readFrontmatter(body: string): Frontmatter | null {
  const split = splitFrontmatter(body);
  if (!split) return null;
  let data: Record<string, unknown> = {};
  let error: string | null = null;
  try {
    const value: unknown = parseYaml(split.raw, { maxAliasCount: 50 });
    if (value && typeof value === 'object' && !Array.isArray(value)) data = value as Record<string, unknown>;
    else if (value !== null && value !== undefined) error = 'Properties must be written as "name: value" lines.';
  } catch (err) {
    error = err instanceof Error ? err.message.split('\n')[0]! : 'Invalid YAML';
  }
  return { from: 0, to: split.to, raw: split.raw, data, error };
}

const blank = (s: string) => s.replace(/[^\n]/g, ' ');

/** Replaces code, math and comments with spaces so their contents are never read as links or tags. Offsets stay the same. */
export function maskCode(text: string): string {
  const lines = text.split('\n');
  let fence: string | null = null;
  let math = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const m = FENCE.exec(line);
    if (fence) {
      if (m && m[1]![0] === fence[0] && m[1]!.length >= fence.length && !m[2]!.trim()) fence = null;
      lines[i] = blank(line);
      continue;
    }
    if (m && !(m[1]![0] === '`' && m[2]!.includes('`'))) {
      fence = m[1]!;
      lines[i] = blank(line);
      continue;
    }
    const fences = line.split('$$').length - 1;
    if (math || fences) {
      if (fences % 2) math = !math;
      lines[i] = blank(line);
      continue;
    }
    if (line.includes('`')) lines[i] = line.replace(/(?<!`)(`+)(?!`)(.*?[^`])\1(?!`)/g, blank);
    if (line.includes('$')) lines[i] = lines[i]!.replace(/\$(?=[^\s$])[^$\n]*?(?<=\S)\$(?!\d)/g, blank);
  }
  return lines.join('\n').replace(/%%[\s\S]*?%%|<!--[\s\S]*?-->/g, blank);
}

function toList(value: unknown): string[] {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : typeof value === 'number' ? [value] : [];
  return list.map((v) => String(v ?? '').trim()).filter(Boolean);
}

function decode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

export function parseNote(body: string): ParsedNote {
  const frontmatter = readFrontmatter(body);
  const start = frontmatter?.to ?? 0;
  const masked = body.slice(0, start) + maskCode(body.slice(start));
  const links: ParsedLink[] = [];
  const tags: TagRef[] = [];
  const headings: Heading[] = [];
  const blocks = new Map<string, number>();
  const aliases: string[] = [];

  for (const m of masked.matchAll(WIKI)) {
    // Inside tables the separator is written "\|", which leaves a trailing backslash on the part before it.
    const target = m[2]!.replace(/\\$/, '').trim();
    const sub = m[3]!.replace(/\\$/, '').trim();
    if (!target && !sub) continue;
    links.push({ type: 'wiki', embed: m[1] === '!', target, sub, alias: m[4] ?? null, from: m.index, to: m.index + m[0].length });
  }
  for (const m of masked.matchAll(MD_LINK)) {
    const url = m[3] ?? m[4]!;
    if (m.index < start || /^[a-z][a-z\d+.-]*:/i.test(url) || url.startsWith('//')) continue;
    const hash = url.indexOf('#');
    const target = decode(hash < 0 ? url : url.slice(0, hash)).replace(/^\.?\//, '');
    const sub = hash < 0 ? '' : decode(url.slice(hash));
    if (!target && !sub) continue;
    links.push({ type: 'md', embed: m[1] === '!', target, sub, alias: m[2]!, from: m.index, to: m.index + m[0].length });
  }
  links.sort((a, b) => a.from - b.from);

  if (frontmatter) {
    for (const key of ['tags', 'tag']) {
      const value = frontmatter.data[key];
      const list = typeof value === 'string' ? value.split(/[\s,]+/) : toList(value);
      for (const t of list) {
        const clean = t.replace(/^#/, '').replace(/^\/+|\/+$/g, '');
        if (clean && TAG_BODY.exec(clean)?.[0] === clean) tags.push({ tag: clean, from: 0 });
      }
    }
    for (const key of ['aliases', 'alias']) aliases.push(...toList(frontmatter.data[key]));
  }
  for (const m of masked.matchAll(TAG)) {
    if (m.index < start) continue;
    const tag = m[1]!.replace(/\/+$/, '');
    if (tag && !tag.startsWith('/') && !/^[\d/]+$/.test(tag)) tags.push({ tag, from: m.index });
  }

  let at = 0;
  let line = 1;
  const maskedLines = masked.split('\n');
  for (const text of maskedLines) {
    if (at >= start) {
      const h = /^ {0,3}(#{1,6})[ \t]+(?=\S)/.exec(text);
      if (h) {
        const raw = body.slice(at + h[0].length, at + text.length).replace(/[ \t]+#+[ \t]*$/, '').replace(/\s+\^[\w-]+\s*$/, '').trim();
        headings.push({ level: h[1]!.length, text: raw, from: at, line });
      }
      const b = /(?:^|\s)\^([A-Za-z\d-]+)\s*$/.exec(text);
      if (b) blocks.set(b[1]!.toLowerCase(), at);
    }
    at += text.length + 1;
    line++;
  }
  return { frontmatter, links, headings, tags, aliases, blocks };
}

/** Heading text as it appears once formatted, used for outlines and anchors. */
export function plainHeading(text: string): string {
  return text
    .replace(/<\/?[a-z][^<>]*>/gi, '')
    .replace(/!?\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_, t: string, a?: string) => a ?? t)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|==|~~|`)(.*?)\1/g, '$2')
    .replace(/(?<![\p{L}\p{N}])([*_])(\S(?:.*?\S)?)\1(?![\p{L}\p{N}])/gu, '$2')
    .trim();
}

/** Headings match loosely, the way Obsidian compares them: case, punctuation and spacing are ignored. */
export const headingKey = (text: string): string => plainHeading(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function findHeading(parsed: ParsedNote, sub: string): Heading | null {
  const wanted = headingKey(sub.replace(/^#+/, '').split('#').pop() ?? '');
  return wanted ? (parsed.headings.find((h) => headingKey(h.text) === wanted) ?? null) : null;
}

/** Character range that `#Heading` or `#^block` refers to: a whole section, or a single paragraph. */
export function sectionRange(body: string, parsed: ParsedNote, sub: string): { from: number; to: number } | null {
  if (sub.startsWith('#^')) {
    const at = parsed.blocks.get(sub.slice(2).toLowerCase());
    if (at === undefined) return null;
    const before = body.lastIndexOf('\n\n', at);
    const lineEnd = body.indexOf('\n', at);
    const isList = /^\s*(?:[-*+]|\d+[.)])\s/.test(body.slice(at));
    return { from: isList || before < 0 ? (isList ? at : (parsed.frontmatter?.to ?? 0)) : before + 2, to: lineEnd < 0 ? body.length : lineEnd };
  }
  const heading = findHeading(parsed, sub);
  if (!heading) return null;
  const next = parsed.headings.find((h) => h.from > heading.from && h.level <= heading.level);
  return { from: heading.from, to: next?.from ?? body.length };
}

export function countWords(body: string): number {
  const text = body.slice(splitFrontmatter(body)?.to ?? 0);
  return text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{L}\p{N}]+(?:['’_-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
}
