import { type Completion, type CompletionContext, type CompletionResult, autocompletion, completionKeymap, completionStatus } from '@codemirror/autocomplete';
import { type Extension, Prec } from '@codemirror/state';
import { type EditorView, keymap } from '@codemirror/view';
import { CALLOUT_TYPES } from '../markdown/callouts';
import { plainHeading } from '../markdown/parse';
import { getIndex } from '../vault/linkIndex';
import { fuzzy } from '../vault/search';
import type { Note } from '../vault/types';
import { noteContext } from './context';

const LIMIT = 40;

/** Inserts the link text and closes the brackets, reusing "]]" if auto-pairing already added it. */
const finish = (text: string) => (view: EditorView, _c: Completion, from: number, to: number) => {
  const closed = view.state.sliceDoc(to, to + 2) === ']]';
  view.dispatch({
    changes: { from, to: to + (closed ? 2 : 0), insert: `${text}]]` },
    selection: { anchor: from + text.length + 2 },
    userEvent: 'input.complete',
  });
};

function rank<T>(items: T[], query: string, text: (item: T) => string, recent?: (item: T) => number): T[] {
  const scored: { item: T; score: number }[] = [];
  for (const item of items) {
    const hit = fuzzy(query, text(item));
    if (hit) scored.push({ item, score: hit.score + (query ? 0 : (recent?.(item) ?? 0) / 1e9) });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, LIMIT).map((s) => s.item);
}

function links(context: CompletionContext): CompletionResult | null {
  const open = context.matchBefore(/!?\[\[[^[\]\n]*$/);
  if (!open) return null;
  const typed = open.text.replace(/^!?\[\[/, '');
  const from = context.pos - typed.length;
  if (typed.includes('|')) return null;
  const index = getIndex();
  const here = context.state.facet(noteContext).noteId;
  const hash = typed.indexOf('#');

  if (hash >= 0) {
    const target = typed.slice(0, hash);
    const note = target ? index.resolve(target, here) : index.notes.find((n) => n.id === here);
    if (note?.kind !== 'note') return null;
    const headings = index.parsed.get(note.id)!.headings.map((h) => ({ level: h.level, text: plainHeading(h.text).replace(/[[\]|#^]/g, ' ').trim() }));
    const query = typed.slice(hash + 1);
    return {
      from: from + hash + 1, to: context.pos, filter: false,
      options: rank(headings, query, (h) => h.text).map((h) => ({ label: h.text, detail: `H${h.level}`, type: 'heading', apply: finish(h.text) })),
    };
  }

  type Option = { label: string; detail: string; insert: string; kind: string; at: number };
  const options: Option[] = [];
  for (const note of index.notes) {
    const text = index.linkText(note);
    const folder = index.path(note.id).split('/').slice(0, -1).join('/');
    options.push({ label: note.name, detail: folder, insert: text, kind: 'note', at: note.modified });
    for (const alias of index.parsed.get(note.id)!.aliases) options.push({ label: alias, detail: `alias of ${note.name}`, insert: `${text}|${alias.replace(/[[\]|]/g, ' ')}`, kind: 'alias', at: 0 });
  }
  for (const file of index.files) options.push({ label: file.name, detail: 'attachment', insert: index.linkText(file), kind: 'file', at: file.created });
  for (const m of index.missing.values()) options.push({ label: m.name, detail: 'not created yet', insert: m.name, kind: 'missing', at: 0 });
  return {
    from, to: context.pos, filter: false,
    options: rank(options, typed, (o) => o.label, (o) => o.at).map((o) => ({ label: o.label, detail: o.detail, type: o.kind, apply: finish(o.insert) })),
  };
}

function tagNames(context: CompletionContext): CompletionResult | null {
  const word = context.matchBefore(/(?:^|[\s(,;])#[\p{L}\p{N}_/-]*$/u);
  if (!word) return null;
  const at = word.from + word.text.indexOf('#') + 1;
  const typed = context.state.sliceDoc(at, context.pos);
  if (!typed && !context.explicit && word.from === context.state.doc.lineAt(at).from) return null;
  const tags = [...getIndex().tags.values()].filter((t) => t.label.toLowerCase() !== typed.toLowerCase());
  return {
    from: at, filter: false,
    options: rank(tags, typed, (t) => t.label, (t) => t.notes.size * 1e9).map((t) => ({ label: t.label, detail: String(t.notes.size), type: 'tag', apply: `${t.label} ` })),
  };
}

function calloutTypes(context: CompletionContext): CompletionResult | null {
  const word = context.matchBefore(/^\s*(?:>\s*)+\[![\w-]*$/);
  if (!word) return null;
  const from = context.pos - /[\w-]*$/.exec(word.text)![0].length;
  const closed = context.state.sliceDoc(context.pos, context.pos + 1) === ']';
  return { from, options: CALLOUT_TYPES.map((t) => ({ label: t, type: 'keyword', apply: closed ? t : `${t}] ` })) };
}

export const recentFirst = (notes: Note[]): Note[] => [...notes].sort((a, b) => b.modified - a.modified);

/** The usual keys for suggestions, but Escape only closes what is on screen. A search that has just started leaves it to the table or the window. */
const keys = completionKeymap.map((k) => (k.key === 'Escape' ? { ...k, run: (v: EditorView) => completionStatus(v.state) === 'active' && k.run!(v) } : k));
export const noteCompletion: Extension = [
  autocompletion({ activateOnTypingDelay: 10, override: [links, tagNames, calloutTypes], icons: false, activateOnTyping: true, maxRenderedOptions: LIMIT, closeOnBlur: true, defaultKeymap: false }),
  Prec.highest(keymap.of(keys)),
];
