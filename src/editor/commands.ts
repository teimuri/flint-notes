/** Editing commands shared by keyboard shortcuts, the command palette and the mobile toolbar. */
import { insertNewlineContinueMarkup, deleteMarkupBackward } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import type { SyntaxNode } from '@lezer/common';
import { indentLess, indentMore, insertTab, undo } from '@codemirror/commands';
import { type ChangeSpec, EditorSelection, type EditorState, type StateCommand } from '@codemirror/state';
import type { Command, EditorView, KeyBinding } from '@codemirror/view';
import { formatTable, splitRow } from '../tables/model';
import { noteEditor } from './context';

const LIST = /^(\s*(?:>\s*)*)([-*+]|\d+[.)])(\s+)(\[.\]\s+)?/;

/** Wraps the selection in `mark`, or removes it if it is already there. With no selection, applies to the current word. */
export function toggleWrap(mark: string, close = mark): StateCommand {
  return ({ state, dispatch }) => {
    const n = mark.length;
    const c = close.length;
    dispatch(state.update(state.changeByRange((range) => {
      let { from, to } = range;
      if (range.empty) {
        const word = state.wordAt(range.head);
        if (word) ({ from, to } = word);
      }
      const text = state.sliceDoc(from, to);
      if (state.sliceDoc(from - n, from) === mark && state.sliceDoc(to, to + c) === close && !(mark === '*' && state.sliceDoc(from - 2, from) === '**' && state.sliceDoc(from - 3, from) !== '***')) {
        return { changes: [{ from: from - n, to: from }, { from: to, to: to + c }], range: EditorSelection.range(range.anchor - n, range.head - n) };
      }
      if (text.length >= n + c && text.startsWith(mark) && text.endsWith(close)) {
        return { changes: [{ from, to: from + n }, { from: to - c, to }], range: EditorSelection.range(from, to - n - c) };
      }
      return { changes: [{ from, insert: mark }, { from: to, insert: close }], range: EditorSelection.range(range.anchor + n, range.head + n) };
    }), { userEvent: 'input.format', scrollIntoView: true }));
    return true;
  };
}

/** Applies `edit` to each selected line. `edit` gets the text after any quote marks and indentation. */
function editLines(state: EditorState, edit: (rest: string, index: number, all: string[]) => string): ChangeSpec[] {
  const changes: ChangeSpec[] = [];
  const seen = new Set<number>();
  for (const range of state.selection.ranges) {
    const lines = [];
    for (let n = state.doc.lineAt(range.from).number; n <= state.doc.lineAt(range.to).number; n++) lines.push(state.doc.line(n));
    const parts = lines.map((l) => /^(\s*(?:>\s?)*)(.*)$/s.exec(l.text)!);
    const rests = parts.map((p) => p[2]!);
    for (const [i, line] of lines.entries()) {
      if (seen.has(line.number) || (lines.length > 1 && !line.text.trim())) continue;
      seen.add(line.number);
      const from = line.from + parts[i]![1]!.length;
      const next = edit(rests[i]!, i, rests);
      if (next !== rests[i]) changes.push(diffChange(from, rests[i]!, next));
    }
  }
  return changes;
}

/** Smallest change between two strings, so the cursor keeps its place. */
function diffChange(from: number, a: string, b: string): { from: number; to: number; insert: string } {
  let end = 0;
  while (end < a.length && end < b.length && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return { from, to: from + a.length - end, insert: b.slice(0, b.length - end) };
}

const run = (edit: (rest: string, index: number, all: string[]) => string): StateCommand => ({ state, dispatch }) => {
  const changes = editLines(state, edit);
  if (changes.length) {
    const tr = state.changes(changes);
    dispatch(state.update({ changes: tr, selection: state.selection.map(tr, 1), userEvent: 'input.format', scrollIntoView: true }));
  }
  return true;
};

const stripList = (s: string) => s.replace(/^(?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?/, '');
export const setHeading = (level: number): StateCommand => run((s) => {
  const bare = s.replace(/^#{1,6}\s+/, '');
  return level && !new RegExp(`^#{${level}}\\s`).test(s) ? `${'#'.repeat(level)} ${bare}` : bare;
});
export const cycleHeading: StateCommand = run((s) => {
  const level = /^(#{1,6})\s/.exec(s)?.[1]!.length ?? 0;
  const bare = s.replace(/^#{1,6}\s+/, '');
  return level >= 6 ? bare : `${'#'.repeat(level + 1)} ${bare}`;
});
export const toggleBullets: StateCommand = run((s, _i, all) => (all.filter((a) => a.trim()).every((a) => /^[-*+]\s+(?!\[.\]\s)/.test(a)) ? stripList(s) : `- ${stripList(s)}`));
export const toggleNumbers: StateCommand = run((s, i, all) => (all.filter((a) => a.trim()).every((a) => /^\d+[.)]\s/.test(a)) ? stripList(s) : `${all.slice(0, i + 1).filter((a) => a.trim()).length || 1}. ${stripList(s)}`));
/** Plain text -> task -> done -> task. */
export const toggleTask: StateCommand = run((s) => {
  const m = /^((?:[-*+]|\d+[.)])\s+)\[(.)\]\s/.exec(s);
  if (m) return `${m[1]}[${m[2] === ' ' ? 'x' : ' '}] ${s.slice(m[0].length)}`;
  const list = /^((?:[-*+]|\d+[.)])\s+)/.exec(s);
  return list ? `${list[1]}[ ] ${s.slice(list[0].length)}` : `- [ ] ${s}`;
});
export const toggleQuote: StateCommand = ({ state, dispatch }) => {
  const lines = new Set<number>();
  for (const r of state.selection.ranges) for (let n = state.doc.lineAt(r.from).number; n <= state.doc.lineAt(r.to).number; n++) lines.add(n);
  const all = [...lines].map((n) => state.doc.line(n));
  const quoted = all.every((l) => /^\s*>/.test(l.text));
  const changes = state.changes(all.map((l) => (quoted ? { from: l.from, to: l.from + /^\s*>\s?/.exec(l.text)![0].length } : { from: l.from, insert: '> ' })));
  dispatch(state.update({ changes, selection: state.selection.map(changes, 1), userEvent: 'input.format' }));
  return true;
};

export const insertLink: StateCommand = ({ state, dispatch }) => {
  dispatch(state.update(state.changeByRange((r) => {
    const text = state.sliceDoc(r.from, r.to);
    const isUrl = /^https?:\/\/\S+$/.test(text);
    const insert = isUrl ? `[](${text})` : `[${text}]()`;
    return { changes: { from: r.from, to: r.to, insert }, range: EditorSelection.cursor(r.from + (isUrl || !text ? 1 : insert.length - 1)) };
  }), { userEvent: 'input.format' }));
  return true;
};

export function insertText(view: EditorView, text: string, cursor = text.length): void {
  const { from, to } = view.state.selection.main;
  view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + cursor }, userEvent: 'input.paste', scrollIntoView: true });
}

/** Inserts a block on its own lines, adding only the blank lines that are missing. */
export function insertBlock(view: EditorView, text: string, cursor = text.length): void {
  const { state } = view;
  const { from, to } = state.selection.main;
  const line = state.doc.lineAt(from);
  const before = line.text.slice(0, from - line.from).trim() ? '\n\n' : from > 0 && line.number > 1 && state.doc.line(line.number - 1).text.trim() ? '\n' : '';
  const after = state.sliceDoc(to, to + 1) === '\n' || to === state.doc.length ? '\n' : '\n\n';
  view.dispatch({ changes: { from, to, insert: before + text + after }, selection: { anchor: from + before.length + cursor }, userEvent: 'input.paste', scrollIntoView: true });
  view.focus();
}

export const insertWikiLink: Command = (view) => {
  const { from, to } = view.state.selection.main;
  const text = view.state.sliceDoc(from, to);
  view.dispatch({ changes: { from, to, insert: `[[${text}]]` }, selection: { anchor: from + 2 + text.length }, userEvent: 'input.type' });
  view.focus();
  return true;
};
export const insertTag: Command = (view) => {
  const { from } = view.state.selection.main;
  const space = from > 0 && /\S/.test(view.state.sliceDoc(from - 1, from)) ? ' ' : '';
  insertText(view, `${space}#`);
  view.focus();
  return true;
};
export const insertCodeBlock: Command = (view) => {
  const { from, to } = view.state.selection.main;
  const text = view.state.sliceDoc(from, to);
  insertBlock(view, `\`\`\`\n${text}\n\`\`\``, 3);
  return true;
};
export const insertCallout: Command = (view) => { insertBlock(view, '> [!note] Title\n> ', 16 + 2); return true; };
export const insertRule: Command = (view) => { insertBlock(view, '---\n'); return true; };
/** Puts a number at the cursor and goes on with the text of the footnote, at the end of the note. */
export const insertFootnote: Command = (view) => {
  const { doc, selection: { main } } = view.state;
  const text = doc.toString();
  const n = 1 + Math.max(0, ...[...text.matchAll(/\[\^(\d+)\]/g)].map((m) => Number(m[1])));
  const mark = `[^${n}]`;
  const note = `${main.to === doc.length || !text.endsWith('\n') ? '\n\n' : text.endsWith('\n\n') ? '' : '\n'}${mark}: `;
  view.dispatch({ changes: [{ from: main.to, insert: mark }, { from: doc.length, insert: note }], selection: { anchor: doc.length + mark.length + note.length }, userEvent: 'input', scrollIntoView: true });
  return true;
};
export const insertMathBlock: Command = (view) => { insertBlock(view, '$$\n\n$$', 3); return true; };

/** Steps back in the editor in use. In a table cell with nothing left to undo, it goes on in the note. */
export const undoStep: Command = (view) => { const around = view.state.facet(noteEditor); return undo(view) || (!!around && undo(around)); };

/* ---- Tables written as text: Tab and Enter move between cells and keep columns aligned ---- */

interface TableAt { from: number; to: number; rows: string[][]; row: number; cell: number }

function tableAt(state: EditorState): TableAt | null {
  const { main } = state.selection;
  if (!main.empty) return null;
  let node = syntaxTree(state).resolveInner(main.head, -1);
  while (node.name !== 'Table' && node.parent) node = node.parent;
  if (node.name !== 'Table') return null;
  const first = state.doc.lineAt(node.from);
  const last = state.doc.lineAt(node.to);
  if (first.from !== node.from) return null;
  const here = state.doc.lineAt(main.head);
  const rows = [];
  for (let n = first.number; n <= last.number; n++) rows.push(splitRow(state.doc.line(n).text));
  const lead = here.text.slice(0, main.head - here.from);
  const bars = (lead.match(/(?<!\\)\|/g) ?? []).length;
  return { from: first.from, to: last.to, rows, row: here.number - first.number, cell: Math.max(0, here.text.trimStart().startsWith('|') ? bars - 1 : bars) };
}

function moveCell(t: TableAt, row: number, cell: number, addRow: boolean): { changes: ChangeSpec; selection: { anchor: number } } {
  const rows = t.rows.map((r) => [...r]);
  const columns = Math.max(...rows.map((r) => r.length));
  if (addRow) rows.splice(row, 0, Array(columns).fill(''));
  const lines = formatTable(rows);
  let anchor = t.from + lines.slice(0, row).reduce((n, l) => n + l.length + 1, 0);
  const line = lines[row]!;
  const bars = [...line.matchAll(/(?<!\\)\|/g)].map((m) => m.index);
  const start = bars[cell]! + 2;
  anchor += start + line.slice(start, bars[cell + 1]! - 1).trimEnd().length;
  return { changes: { from: t.from, to: t.to, insert: lines.join('\n') }, selection: { anchor } };
}

const tableMove = (step: 1 | -1): StateCommand => ({ state, dispatch }) => {
  const t = tableAt(state);
  if (!t) return false;
  const columns = Math.max(...t.rows.map((r) => r.length));
  let cell = t.cell + step;
  let row = t.row;
  if (cell >= columns) { cell = 0; row++; }
  if (cell < 0) { cell = columns - 1; row--; }
  if (row === 1) row += step;
  if (row < 0) return true;
  dispatch(state.update({ ...moveCell(t, row, cell, row >= t.rows.length), userEvent: 'input', scrollIntoView: true }));
  return true;
};
const tableEnter: StateCommand = ({ state, dispatch }) => {
  const t = tableAt(state);
  if (!t || t.row < 2 && t.row !== 0) return false;
  // Enter on an empty last row leaves the table, like Enter on an empty list item.
  if (t.row === t.rows.length - 1 && t.row > 1 && t.rows[t.row]!.every((c) => !c)) {
    const from = state.doc.lineAt(state.selection.main.head).from;
    dispatch(state.update({ changes: { from, to: t.to, insert: '' }, selection: { anchor: from }, userEvent: 'input' }));
    return true;
  }
  const row = t.row === 0 ? 2 : t.row + 1;
  // After the last bar there is no cell, so the new row starts at its first one.
  dispatch(state.update({ ...moveCell(t, row, t.cell < t.rows[0]!.length ? t.cell : 0, true), userEvent: 'input', scrollIntoView: true }));
  return true;
};

const inList = (state: EditorState) => state.selection.ranges.every((r) => LIST.test(state.doc.lineAt(r.head).text));
export const indent: Command = (view) => (inList(view.state) || view.state.selection.ranges.some((r) => !r.empty) ? indentMore(view) : insertTab(view));
export const outdent: Command = (view) => indentLess(view);

/** Enter on an empty list item steps out one level, or ends the list at the top level. */
export const leaveList: StateCommand = ({ state, dispatch }) => {
  const { main, ranges } = state.selection;
  if (state.readOnly || !main.empty || ranges.length > 1) return false;
  const line = state.doc.lineAt(main.head);
  const item = /^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[[^\]]\]\s*)?$/.exec(line.text);
  if (!item) return false;
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(line.from, 1); n; n = n.parent) if (n.name === 'FencedCode' || n.name === 'CodeBlock' || n.name === 'Frontmatter') return false;
  const width = (indent: string) => indent.replace(/\t/g, '    ').length;
  let insert = '';
  for (let n = line.number - 1; n > 0 && item[1]; n--) {
    const above = /^(\s*)(?:([-*+])|(\d+)([.)]))\s+(\[[^\]]\]\s)?/.exec(state.doc.line(n).text);
    if (!above || width(above[1]!) >= width(item[1])) { if (/^\S/.test(state.doc.line(n).text)) break; continue; }
    insert = `${above[1]}${above[2] ?? `${Number(above[3]) + 1}${above[4]}`} ${above[5] ? '[ ] ' : ''}`;
    break;
  }
  dispatch(state.update({ changes: { from: line.from, to: line.to, insert }, selection: { anchor: line.from + insert.length }, scrollIntoView: true, userEvent: 'input' }));
  return true;
};

export const noteKeymap: KeyBinding[] = [
  { key: 'Tab', run: tableMove(1), shift: tableMove(-1) },
  { key: 'Tab', run: indent, shift: outdent },
  { key: 'Enter', run: tableEnter },
  { key: 'Enter', run: leaveList },
  { key: 'Enter', run: insertNewlineContinueMarkup },
  { key: 'Backspace', run: deleteMarkupBackward },
  { key: 'Mod-b', run: toggleWrap('**') },
  { key: 'Mod-i', run: toggleWrap('*') },
  { key: 'Mod-Shift-x', run: toggleWrap('~~') },
  { key: 'Mod-Shift-h', run: toggleWrap('==') },
  { key: 'Mod-`', run: toggleWrap('`') },
  { key: 'Mod-k', run: insertLink },
  { key: 'Mod-l', run: toggleTask },
  ...[1, 2, 3, 4, 5, 6].map((n) => ({ key: `Mod-Alt-${n}`, run: setHeading(n) })),
  { key: 'Mod-Alt-0', run: setHeading(0) },
];

/** Typing one of these over selected text wraps it instead of replacing it. */
export const WRAP_KEYS = new Set(['*', '_', '~', '=', '`', '$', '%']);
