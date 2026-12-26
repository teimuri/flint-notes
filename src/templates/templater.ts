/**
 * Reads templates written for Obsidian's Templater plugin and turns them into Flint's own placeholders.
 * Their code is never run. Only the text it would write is kept, with the values Flint knows: title, date and parent.
 */
const BLOCK = /<%[-_]?([*+]?)([\s\S]*?)([-_]?)%>([ \t]*\n)?/g;
const OUTPUT = /\btR\s*\+?=\s*(?:`((?:[^`\\]|\\[\s\S])*)`|"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)')/g;
/** Stands for "the note picked from a list" until it turns out to be used as a link. */
const PICKED = '\u0001';

const unescape = (text: string) => text.replace(/\\([\s\S])/g, (_, c: string) => ({ n: '\n', t: '\t' })[c] ?? c);
const asLink = (text: string) => text.replaceAll(`[[${PICKED}]]`, '{{parent}}').replaceAll(PICKED, '');
const fillIn = (text: string, code: string, depth: number) => text.replace(/\$\{([^{}]*)\}/g, (_, expr: string) => valueOf(expr, code, depth + 1) ?? '');

/** What an expression stands for, as text with placeholders. Null when Flint has no such value. */
function valueOf(expression: string, code: string, depth = 0): string | null {
  const expr = expression.trim().replace(/^await\s+/, '');
  if (depth > 8) return null;
  const quoted = /^(["'`])((?:(?!\1)[^\\]|\\[\s\S])*)\1$/.exec(expr);
  if (quoted) return asLink(unescape(quoted[1] === '`' ? fillIn(quoted[2]!, code, depth) : quoted[2]!));
  const date = /^tp\.date\.now\(\s*(?:["'`]([^"'`]*)["'`])?\s*\)$/.exec(expr);
  if (date) return `{{date:${date[1] || 'YYYY-MM-DD'}}}`;
  if (/^tp\.file\.title\b/.test(expr)) return '{{title}}';
  if (/^tp\.system\.suggester\(/.test(expr)) return PICKED;
  const name = /^([A-Za-z_$][\w$]*)(?:\.(?:replace|trim|toString)\(.*\))?$/.exec(expr)?.[1];
  if (!name) return null;
  // Whatever the note gets renamed to is its title.
  if (new RegExp(`tp\\.file\\.rename\\(\\s*${name.replace(/\$/g, '\\$')}\\s*\\)`).test(code)) return '{{title}}';
  let found: string | null = null;
  for (const m of code.matchAll(new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}\\s*=(?!=)\\s*([^;\\n]+)`, 'g'))) found = valueOf(m[1]!, code, depth + 1) || found;
  return found;
}

/** Code copied from a formatted page has lost its quotes and line breaks, so nothing it writes can be found any more. */
export const isDamaged = (text: string): boolean => {
  const code = [...text.matchAll(BLOCK)].filter((m) => m[1] === '*').map((m) => m[2]).join('\n');
  return /\btR\s*\+?=/.test(code) && !new RegExp(OUTPUT.source).test(code);
};
export const DAMAGED = 'But the code in this note is damaged, which happens when it is copied from a formatted page. Import the original file instead.';

export function fromTemplater(text: string): string {
  if (!text.includes('<%')) return text;
  const code = [...text.matchAll(BLOCK)].map((m) => m[2]).join('\n');
  return text.replace(BLOCK, (source: string, kind: string, inside: string, trim: string, lineEnd = '') => {
    const after = trim ? '' : lineEnd;
    if (kind === '*') return [...inside.matchAll(OUTPUT)].map((m) => (m[1] !== undefined ? asLink(unescape(fillIn(m[1], code, 0))) : unescape(m[2] ?? m[3] ?? ''))).join('') + after;
    // Anything Flint can't fill in stays visible, so it is clear what is missing.
    const value = valueOf(inside, code);
    return value === null ? source : asLink(value) + after;
  });
}
