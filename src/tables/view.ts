/**
 * Tables that are edited where they are drawn. A click puts a small editor in that one cell, and everything typed goes straight into the
 * note's text, so saving, syncing and undo work as for any other typing. The other tools change the rows or columns of the same text.
 */
import { isolateHistory } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState, type Extension, Facet, Prec } from '@codemirror/state';
import { EditorView, WidgetType, keymap } from '@codemirror/view';
import { ArrowUpDown, GripHorizontal, GripVertical, Plus } from 'lucide';
import { pressAndroidKeysOnce } from '../editor/androidKeys';
import { insertBlock, insertText, undoStep } from '../editor/commands';
import { noteContext, noteEditor, sameCell } from '../editor/context';
import { setCurrentEditor } from '../editor/hub';
import { iconHtml } from '../markdown/callouts';
import { hydrate } from '../markdown/hydrate';
import { renderMarkdown } from '../markdown/render';
import { getSettings } from '../vault/store';
import { type MenuItem, showMenu } from '../ui/ui';
import * as model from './model';
import { type Table, fromCell, readTable, writeTable } from './model';
import { readGrid } from './paste';
import './tables.css';

/** Everything the editor in a cell can do apart from moving between cells. The note's editor hands it over, see setup.ts and NoteView. */
export const cellSetup = Facet.define<() => Extension>();

type Spot = 'start' | 'end' | 'all' | number | { x: number; y: number };
const tables = new WeakMap<HTMLElement, TableView>();

export class TableWidget extends WidgetType {
  constructor(readonly source: string) { super(); }
  eq(o: TableWidget) { return o.source === this.source; }
  toDOM(view: EditorView) { const t = new TableView(view, this.source); tables.set(t.dom, t); return t.dom; }
  updateDOM(dom: HTMLElement, view: EditorView) { const t = tables.get(dom); return !!t && t.view === view && t.update(this.source); }
  destroy(dom: HTMLElement) { tables.get(dom)?.destroy(); }
  ignoreEvent() { return true; }
  get estimatedHeight() { return this.source.split('\n').length * 34; }
}

function toolButton(name: string, label: string, icon: Parameters<typeof iconHtml>[0], run: (e: MouseEvent) => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.className = `table-tool ${name}`;
  button.title = label;
  button.setAttribute('aria-label', label);
  button.tabIndex = -1;
  button.innerHTML = iconHtml(icon, 14);
  button.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
  button.addEventListener('click', (e) => { e.stopPropagation(); run(e); });
  return button;
}

class TableView {
  readonly dom = document.createElement('div');
  private table: HTMLTableElement | null = null;
  /** The text the table on screen was drawn from. While a cell is edited, `source` is ahead of it. */
  private drawn = '';
  private open: { row: number; column: number; cell: HTMLElement; before: Node[]; editor: EditorView } | null = null;
  /** The cell the row and column buttons belong to. */
  private at = { row: 0, column: 0 };
  private stop = () => {};
  private readonly resize = new ResizeObserver(() => this.view.requestMeasure());
  private readonly tools = [
    toolButton('is-row', 'Row options', GripVertical, (e) => showMenu(e, this.rowMenu(this.at.row))),
    toolButton('is-column', 'Column options', GripHorizontal, (e) => showMenu(e, this.columnMenu(this.at.column))),
    toolButton('is-sort', 'Sort by this column', ArrowUpDown, () => this.sort(this.at.column)),
    toolButton('is-add-row', 'Add a row', Plus, () => this.change((t) => model.addRow(t, t.rows.length), this.rows, 0)),
  ] as const;

  constructor(readonly view: EditorView, public source: string) {
    this.dom.className = 'lp-block lp-table markdown';
    this.draw();
    this.resize.observe(this.dom);
    this.dom.addEventListener('mousedown', this.press);
    this.dom.addEventListener('contextmenu', this.context);
    this.dom.addEventListener('mouseover', (e) => { const spot = this.spotOf(e.target as Element); if (spot && !this.open) this.place(spot.row, spot.column); });
    this.dom.addEventListener('scroll', () => this.place(this.at.row, this.at.column), true);
  }

  destroy(): void {
    this.resize.disconnect();
    this.stop();
    const { open } = this;
    this.open = null;
    open?.editor.destroy();
  }

  private get rows() { return readTable(this.source).rows.length; }
  private get columns() { return readTable(this.source).rows[0]!.length; }

  private draw(): void {
    // A wide table stays where it was scrolled to.
    const { scrollLeft = 0 } = this.table?.parentElement ?? {};
    this.stop();
    this.dom.innerHTML = renderMarkdown(this.source, getSettings());
    this.stop = hydrate(this.dom, this.view.state.facet(noteContext));
    this.drawn = this.source;
    this.table = this.dom.querySelector('table');
    if (this.table && !this.view.state.readOnly) this.dom.append(...this.tools);
    if (scrollLeft && this.table) this.table.parentElement!.scrollLeft = scrollLeft;
  }

  private cellAt = (row: number, column: number): HTMLTableCellElement | undefined => this.table?.rows[row]?.cells[column];
  private spotOf(target: Element): { row: number; column: number } | null {
    const cell = target.closest<HTMLTableCellElement>('td, th');
    return cell && this.table?.contains(cell) ? { row: (cell.parentElement as HTMLTableRowElement).rowIndex, column: cell.cellIndex } : null;
  }

  /** Puts the row and column buttons next to a cell. */
  private place(row: number, column: number): void {
    const cell = this.cellAt(row, column);
    const head = this.cellAt(0, column);
    if (!cell || !head) return;
    this.at = { row, column };
    const home = this.dom.getBoundingClientRect();
    const frame = this.table!.parentElement!.getBoundingClientRect();
    const [box, top] = [cell.getBoundingClientRect(), head.getBoundingClientRect()];
    const [rowTool, columnTool, sortTool] = this.tools;
    rowTool.style.left = `${frame.left - home.left}px`;
    rowTool.style.top = `${box.top - home.top + Math.min(box.height / 2, 20)}px`;
    const middle = (Math.max(top.left, frame.left) + Math.min(top.right, frame.right)) / 2;
    columnTool.style.left = `${middle - home.left}px`;
    columnTool.style.top = `${top.top - home.top}px`;
    sortTool.style.left = `${Math.min(top.right, frame.right) - home.left}px`;
    sortTool.style.top = `${top.top - home.top + top.height / 2}px`;
    sortTool.hidden = row > 0 || !!this.open || this.table!.rows.length < 3;
    for (const [tool, away] of [[columnTool, top.right < frame.left + 20 || top.left > frame.right - 20], [rowTool, false]] as const) tool.hidden = away;
    this.dom.classList.add('has-tools');
  }

  private press = (e: MouseEvent): void => {
    const target = e.target as Element;
    if (target.closest('.table-cell-editor')) return;
    if (e.button !== 0 || target.closest('a, button, input, summary, audio, video')) return;
    e.preventDefault();
    const spot = this.spotOf(target);
    if (spot) this.edit(spot.row, spot.column, { x: e.clientX, y: e.clientY });
    else if (!this.table) this.asText();
  };

  private context = (e: MouseEvent): void => {
    const spot = this.spotOf(e.target as Element);
    // In the cell being edited, the usual menu with spelling and Paste is more useful.
    if (!spot || (e.target as Element).closest('.table-cell-editor')) return;
    e.preventDefault();
    showMenu(e, [
      ...this.rowMenu(spot.row), { label: '', separator: true }, ...this.columnMenu(spot.column), { label: '', separator: true },
      { label: 'Edit as text', run: () => this.asText() },
      { label: 'Delete table', danger: true, run: () => this.remove() },
    ]);
  };

  private rowMenu(row: number): MenuItem[] {
    const last = this.rows - 1;
    return [
      ...(row ? [{ label: 'Insert row above', run: () => this.change((t) => model.addRow(t, row), row, 0) }] : []),
      { label: 'Insert row below', run: () => this.change((t) => model.addRow(t, row + 1), row + 1, 0) },
      ...(row > 1 ? [{ label: 'Move row up', run: () => this.change((t) => model.moveRow(t, row, row - 1)) }] : []),
      ...(row && row < last ? [{ label: 'Move row down', run: () => this.change((t) => model.moveRow(t, row, row + 1)) }] : []),
      ...(row ? [{ label: 'Delete row', danger: true, run: () => this.change((t) => model.removeRow(t, row)) }] : []),
    ];
  }
  private columnMenu(column: number): MenuItem[] {
    const last = this.columns - 1;
    return [
      ...(this.rows > 2 ? [
        { label: 'Sort A to Z, or low to high', run: () => this.change((t) => model.sortRows(t, column)) },
        { label: 'Sort Z to A, or high to low', run: () => this.change((t) => model.sortRows(t, column, true)) },
      ] : []),
      { label: 'Insert column left', run: () => this.change((t) => model.addColumn(t, column), 0, column) },
      { label: 'Insert column right', run: () => this.change((t) => model.addColumn(t, column + 1), 0, column + 1) },
      ...(column ? [{ label: 'Move column left', run: () => this.change((t) => model.moveColumn(t, column, column - 1)) }] : []),
      ...(column < last ? [{ label: 'Move column right', run: () => this.change((t) => model.moveColumn(t, column, column + 1)) }] : []),
      ...(last ? [{ label: 'Delete column', danger: true, run: () => this.change((t) => model.removeColumn(t, column)) }] : []),
    ];
  }
  private sort(column: number): void { this.change((t) => model.sortRows(t, column, model.isSorted(t, column))); }

  /* ---- The text behind the table ---- */

  private from(): number | null {
    if (!this.dom.isConnected) return null;
    const { doc } = this.view.state;
    const at = this.view.posAtDOM(this.dom);
    const lead = doc.sliceString(at, at + this.source.length + 4).indexOf(this.source);
    return lead < 0 ? null : at + lead;
  }

  /** Writes a new version into the note, changing only the part that differs. */
  private save(next: string, typing?: 'first' | 'more'): boolean {
    const old = this.source;
    if (next === old) return true;
    const from = this.from();
    if (from === null) return false;
    let start = 0;
    while (start < old.length && start < next.length && old[start] === next[start]) start++;
    let end = 0;
    while (end < Math.min(old.length, next.length) - start && old[old.length - 1 - end] === next[next.length - 1 - end]) end++;
    this.source = next;
    // Undo takes back a stretch of typing at a time, but never more than one cell.
    this.view.dispatch({
      changes: { from: from + start, to: from + old.length - end, insert: next.slice(start, next.length - end) },
      userEvent: typing ? 'input.type' : 'input.table', annotations: typing === 'first' ? isolateHistory.of('before') : typing ? sameCell.of(true) : [],
    });
    return true;
  }

  /** The text changed. Returns false if this table cannot show it. */
  update(next: string): boolean {
    if (next === this.source) return true;
    const { open } = this;
    const [before, after] = [readTable(this.source), readTable(next)];
    this.source = next;
    if (!open) { this.draw(); return true; }
    // Changed somewhere else while a cell is open: draw it, and carry on in the same cell once the note's editor is done updating.
    const { row, column } = open;
    const { head } = open.editor.state.selection.main;
    const had = open.editor.hasFocus;
    this.close();
    if (had && before.rows[0]!.join() === after.rows[0]!.join() && after.rows[row]) setTimeout(() => { if (this.dom.isConnected && !this.open) this.edit(row, column, head); });
    return true;
  }

  private change(make: (t: Table) => Table, row?: number, column?: number): void {
    this.close();
    if (!this.save(writeTable(make(readTable(this.source))))) return;
    this.draw();
    if (row !== undefined && column !== undefined) this.edit(row, column, 'all');
    else this.dom.classList.remove('has-tools');
  }

  /* ---- One cell ---- */

  edit(row: number, column: number, spot: Spot = 'end'): boolean {
    this.close();
    const cell = this.cellAt(row, column);
    if (!cell || this.view.state.readOnly) return false;
    const before = [...cell.childNodes];
    const text = fromCell(readTable(this.source).rows[row]?.[column] ?? '');
    // The columns keep their width while typing and settle again afterwards. A narrow one gets room for the link addresses it hides.
    const widths = [...this.table!.rows[0]!.cells].map((c) => c.getBoundingClientRect().width);
    if (text.length > (cell.textContent ?? '').length + 20) widths[column] = Math.max(widths[column]!, 250);
    this.table!.style.width = `${widths.reduce((a, b) => a + b, 0)}px`;
    this.table!.style.tableLayout = 'fixed';
    [...this.table!.rows[0]!.cells].forEach((c, i) => { c.style.width = `${widths[i]}px`; });

    // The note's own cursor waits at the table, so that undo and switching to another view stay here.
    const from = this.from();
    if (from !== null && this.view.state.selection.main.head !== from) this.view.dispatch({ selection: { anchor: from } });
    let typed = false;
    const editor = new EditorView({
      state: EditorState.create({
        doc: text,
        extensions: [
          Prec.high(this.keys(row, column)),
          noteContext.of(this.view.state.facet(noteContext)),
          EditorView.editorAttributes.of({ class: 'table-cell-editor' }),
          noteEditor.of(this.view),
          EditorView.domEventHandlers({ paste: (e) => this.paste(e, row, column) }),
          this.view.state.facet(cellSetup).map((make) => make()),
          EditorView.contentAttributes.of({ 'aria-label': row ? `${this.cellAt(0, column)?.textContent?.trim() || `Column ${column + 1}`}, row ${row}` : `Heading of column ${column + 1}` }),
          EditorView.updateListener.of((u) => {
            // A space at the end is not written yet, so the first key does not always change the note.
            const was = this.source;
            if (u.docChanged) this.save(writeTable(model.setCell(readTable(was), row, column, u.state.doc.toString())), typed ? 'more' : 'first');
            typed ||= was !== this.source;
            // Leaving for another app comes back to the same cell. Leaving for another place in Flint is the end of it.
            if (u.focusChanged && u.view.hasFocus) setCurrentEditor(u.view);
            else if (u.focusChanged && document.hasFocus()) setTimeout(() => { if (this.open?.editor === u.view && !u.view.hasFocus && document.hasFocus()) this.close(); });
          }),
        ],
      }),
    });
    pressAndroidKeysOnce(editor);
    cell.replaceChildren(editor.dom);
    cell.classList.add('is-editing');
    this.open = { row, column, cell, before, editor };
    editor.focus();
    const end = editor.state.doc.length;
    const at = spot === 'start' ? 0 : typeof spot === 'number' ? Math.min(spot, end) : typeof spot === 'object' ? editor.posAtCoords(spot, false) : end;
    editor.dispatch({ selection: spot === 'all' ? EditorSelection.range(0, end) : EditorSelection.cursor(at) });
    this.place(row, column);
    cell.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return true;
  }

  close(): void {
    const { open } = this;
    if (!open) return;
    this.open = null;
    open.editor.destroy();
    if (this.drawn !== this.source) this.draw();
    else {
      open.cell.replaceChildren(...open.before);
      open.cell.classList.remove('is-editing');
      this.table!.style.width = this.table!.style.tableLayout = '';
      for (const c of this.table!.rows[0]!.cells) c.style.width = '';
    }
    this.dom.classList.remove('has-tools');
  }

  private keys(row: number, column: number): Extension {
    const go = (r: number, c: number, spot: Spot = 'end') => () => { this.go(r, c, spot); return true; };
    const next = () => (column + 1 < this.columns ? go(row, column + 1) : go(row + 1, 0))();
    const previous = () => (column ? go(row, column - 1) : go(row - 1, this.columns - 1))();
    /** Whether the cursor is on the first or last line on screen, so that an arrow key leaves the cell. */
    const atEdge = (v: EditorView, down: boolean) => {
      const { main } = v.state.selection;
      const [here, edge] = [v.coordsAtPos(main.head), v.coordsAtPos(down ? v.state.doc.length : 0)];
      return main.empty && (!here || !edge || (down ? edge.top < here.bottom - 2 : edge.bottom > here.top + 2));
    };
    return keymap.of([
      { key: 'Tab', run: next, shift: () => (row || column ? previous() : true) },
      { key: 'Enter', run: () => this.down(row, column), shift: (v) => { insertText(v, '\n'); return true; } },
      { key: 'Escape', run: () => { this.leave(); return true; } },
      { key: 'ArrowDown', run: (v) => { if (!atEdge(v, true)) return false; if (row + 1 < this.rows) this.go(row + 1, column); else this.leave(); return true; } },
      { key: 'ArrowUp', run: (v) => { if (!atEdge(v, false)) return false; if (row) this.go(row - 1, column); else this.leave(false); return true; } },
      { key: 'ArrowRight', run: (v) => { const { main } = v.state.selection; return main.empty && main.head === v.state.doc.length && (row + 1 < this.rows || column + 1 < this.columns) && (column + 1 < this.columns ? go(row, column + 1, 'start') : go(row + 1, 0, 'start'))(); } },
      { key: 'ArrowLeft', run: (v) => { const { main } = v.state.selection; return main.empty && main.head === 0 && (row > 0 || column > 0) && previous(); } },
      { key: 'Mod-z', run: undoStep, preventDefault: true },
    ]);
  }

  private go(row: number, column: number, spot: Spot = 'end'): void {
    // The name a new column starts with is there to be replaced.
    if (!row && /^Column \d+$/.test(readTable(this.source).rows[0]?.[column] ?? '')) spot = 'all';
    if (row >= this.rows) this.change((t) => model.addRow(t, t.rows.length), row, column);
    else this.edit(row, column, spot);
  }

  /** Enter goes to the cell below and adds a row at the end. On an empty last row it leaves the table instead, as it does in a list. */
  private down(row: number, column: number): boolean {
    const t = readTable(this.source);
    if (row > 1 && row === t.rows.length - 1 && t.rows[row]!.every((c) => !c)) {
      this.change((x) => model.removeRow(x, row));
      this.leave();
    } else this.go(row + 1, column);
    return true;
  }

  /** Puts the cursor in the line after the table, or before it. */
  leave(after = true): void {
    const from = this.from();
    if (from === null) { this.close(); return; }
    const { doc } = this.view.state;
    const to = from + this.source.length;
    const start = doc.lineAt(from).from;
    if (!after && (start === 0 || syntaxTree(this.view.state).resolveInner(start - 1, -1).name.startsWith('Frontmatter') || !this.view.coordsAtPos(start - 1))) return;
    this.close();
    if (!after) this.view.dispatch({ selection: { anchor: start - 1 }, scrollIntoView: true, userEvent: 'select' });
    else if (to === doc.length) this.view.dispatch({ changes: { from: to, insert: '\n' }, selection: { anchor: to + 1 }, scrollIntoView: true, userEvent: 'input' });
    else this.view.dispatch({ selection: { anchor: to + 1 }, scrollIntoView: true, userEvent: 'select' });
    this.view.focus();
  }

  private asText(): void {
    this.close();
    const from = this.from();
    if (from === null) return;
    this.view.dispatch({ selection: { anchor: Math.min(from + 2, from + this.source.length) }, scrollIntoView: true, userEvent: 'select' });
    this.view.focus();
  }
  private remove(): void {
    this.close();
    const from = this.from();
    if (from === null) return;
    const { doc } = this.view.state;
    this.view.dispatch({ changes: { from, to: Math.min(from + this.source.length + 1, doc.length), insert: '' }, selection: { anchor: from }, userEvent: 'delete' });
    this.view.focus();
  }

  /** Several cells from a spreadsheet fill the table from this cell on. */
  private paste(e: ClipboardEvent, row: number, column: number): boolean {
    const cells = readGrid(e.clipboardData);
    if (!cells) return false;
    e.preventDefault();
    this.change((t) => model.fillCells(t, row, column, cells), row, column);
    return true;
  }
}

/* ---- What the note's editor does with tables ---- */

const isLive = (view: EditorView) => view.dom.classList.contains('is-live');
const inTable = (state: EditorState, at: number): boolean => { for (let n = syntaxTree(state).resolveInner(at, -1); n.parent; n = n.parent) if (n.name === 'Table') return true; return false; };

/** Opens a cell of the table that starts or ends here. A negative number counts from the end. */
export function openCell(view: EditorView, at: number, row: number, column: number, spot?: Spot): boolean {
  for (const dom of view.contentDOM.querySelectorAll<HTMLElement>('.lp-table')) {
    const table = tables.get(dom);
    const from = view.posAtDOM(dom);
    if (table?.view === view && from <= at && at <= from + table.source.length + 3) {
      return table.edit(row < 0 ? readTable(table.source).rows.length + row : row, column, spot);
    }
  }
  return false;
}

/** Puts the cursor at the end of the note. After a table that needs a new line, because the end of the table is part of it. */
export function goToEnd(view: EditorView, focus = true): void {
  const end = view.state.doc.length;
  view.dispatch(isLive(view) && inTable(view.state, end) ? { changes: { from: end, insert: '\n' }, selection: { anchor: end + 1 }, userEvent: 'input' } : { selection: { anchor: end } });
  if (focus) view.focus();
}

const BLANK = writeTable(model.newTable([['Column 1', 'Column 2'], ['', '']]));
export function insertTable(view: EditorView): boolean {
  if (view.dom.classList.contains('table-cell-editor')) return true;
  if (!isLive(view)) { insertBlock(view, BLANK, 2); return true; }
  insertBlock(view, `${BLANK}\n`);
  const from = view.state.selection.main.head - BLANK.length - 1;
  // After the button or menu that asked for it has given the focus back.
  setTimeout(() => openCell(view, from, 0, 0, 'all'));
  return true;
}

export const tableEvents: Extension = [
  EditorView.domEventHandlers({
    paste(e, view) {
      const cells = readGrid(e.clipboardData);
      const { head } = view.state.selection.main;
      if (!cells || inTable(view.state, head)) return false;
      for (let n = syntaxTree(view.state).resolveInner(head, -1); n.parent; n = n.parent) if (/^(FencedCode|CodeBlock|Frontmatter)$/.test(n.name)) return false;
      e.preventDefault();
      insertBlock(view, `${writeTable(model.newTable(cells))}\n`);
      return true;
    },
    mousedown(e, view) {
      const last = view.contentDOM.lastElementChild;
      if (e.button !== 0 || e.target !== view.contentDOM || !last || e.clientY <= last.getBoundingClientRect().bottom || !isLive(view) || !inTable(view.state, view.state.doc.length)) return false;
      e.preventDefault();
      goToEnd(view);
      return true;
    },
  }),
  // Text in the line right below a table would become part of it, so it gets an empty line in between.
  EditorView.inputHandler.of((view, from, to, text) => {
    const { doc } = view.state;
    const line = doc.lineAt(from);
    if (from !== to || line.length || line.number === 1 || view.composing || /^[|\n]/.test(text) || !isLive(view) || !inTable(view.state, line.from - 1)) return false;
    view.dispatch({ changes: { from, insert: `\n${text}` }, selection: { anchor: from + 1 + text.length }, userEvent: 'input.type' });
    return true;
  }),
];
