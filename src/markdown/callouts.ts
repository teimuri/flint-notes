import { type IconNode, AlertTriangle, Bug, Check, CircleHelp, ClipboardList, Flame, Info, List, Pencil, Quote, X, Zap } from 'lucide';

/** Callout types and aliases, matching Obsidian's. */
const TYPES: Record<string, { color: string; icon: IconNode }> = {
  note: { color: 'blue', icon: Pencil }, info: { color: 'blue', icon: Info }, todo: { color: 'blue', icon: Check },
  abstract: { color: 'cyan', icon: ClipboardList }, tip: { color: 'cyan', icon: Flame }, success: { color: 'green', icon: Check },
  question: { color: 'orange', icon: CircleHelp }, warning: { color: 'orange', icon: AlertTriangle }, failure: { color: 'red', icon: X },
  danger: { color: 'red', icon: Zap }, bug: { color: 'red', icon: Bug }, example: { color: 'sand', icon: List }, quote: { color: 'gray', icon: Quote },
};
const ALIASES: Record<string, string> = {
  summary: 'abstract', tldr: 'abstract', hint: 'tip', important: 'tip', check: 'success', done: 'success', help: 'question', faq: 'question',
  caution: 'warning', attention: 'warning', fail: 'failure', missing: 'failure', error: 'danger', cite: 'quote',
};

export const CALLOUT_LINE = /^\[!([\w-]+)\]([+-]?)[ \t]*(.*)$/;
export const CALLOUT_TYPES = Object.keys(TYPES);

export function calloutStyle(type: string): { color: string; icon: IconNode } {
  const key = type.toLowerCase();
  return TYPES[ALIASES[key] ?? key] ?? TYPES.note!;
}

const escapeAttr = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
export function iconHtml(node: IconNode, size = 18): string {
  const body = node.map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${escapeAttr(String(v))}"`).join(' ')}></${tag}>`).join('');
  return `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}
