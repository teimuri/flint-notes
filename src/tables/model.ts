/** A Markdown table as rows of cells, and every change that can be made to it. Works on text only. */
export interface Table {
  /** The heading first. Cells hold Markdown as it is written in the table. */
  rows: string[][];
  /** The line under the heading: dashes, with colons where a column is aligned. */
  rule: string[];
  /** The columns line up in the text, and should keep doing so. */
  aligned: boolean;
}

export const splitRow = (line: string): string[] => {
  const cells = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/);
  return cells.map((c) => c.trim());
};

/** Lines of a table with every column as wide as its longest cell. The second row is the line under the heading. */
export function formatTable(rows: string[][]): string[] {
  const columns = Math.max(...rows.map((r) => r.length));
  const width = (s: string) => [...s].reduce((n, ch) => n + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60]/.test(ch) ? 2 : 1), 0);
  const widths = Array.from({ length: columns }, (_, c) => rows.reduce((n, r, i) => (i === 1 ? n : Math.max(n, width(r[c] ?? ''))), 3));
  return rows.map((r, i) => `| ${widths.map((w, c) => {
    const text = r[c] ?? '';
    if (i !== 1) return text + ' '.repeat(w - width(text));
    const left = text.startsWith(':');
    const right = text.endsWith(':');
    return (left ? ':' : '-') + '-'.repeat(w - 2) + (right ? ':' : '-');
  }).join(' | ')} |`);
}

export function readTable(source: string): Table {
  const lines = source.split('\n');
  const all = lines.map(splitRow);
  const [rule = []] = all.splice(1, 1);
  const columns = all[0]!.length;
  for (const row of all) while (row.length < columns) row.push('');
  return { rows: all, rule, aligned: new Set(lines.map((l) => l.trim().length)).size === 1 };
}

export function writeTable(t: Table): string {
  const lines = [t.rows[0]!, t.rule, ...t.rows.slice(1)];
  if (t.aligned) return formatTable(lines).join('\n');
  const rule = t.rows[0]!.map((_, c) => t.rule[c] || '---');
  return lines.map((cells, i) => `| ${(i === 1 ? rule : cells).join(' | ')} |`).join('\n');
}

export const newTable = (rows: string[][]): Table => {
  const columns = Math.max(...rows.map((r) => r.length));
  return { rows: rows.map((r) => Array.from({ length: columns }, (_, c) => toCell(r[c] ?? ''))), rule: Array<string>(columns).fill('---'), aligned: true };
};

/** What is typed in a cell can have several lines and bars. In the table those are <br> and \|. */
export const toCell = (text: string): string => text.trim().replace(/[ \t]*\n[ \t]*/g, '<br>').replace(/(?<!\\)\|/g, '\\|');
export const fromCell = (cell: string): string => cell.replace(/<br\s*\/?>/gi, '\n').replace(/\\\|/g, '|');

const swap = <T>(list: readonly T[], from: number, to: number): T[] => { const next = [...list]; next.splice(to, 0, ...next.splice(from, 1)); return next; };
const without = <T>(list: readonly T[], at: number): T[] => list.filter((_, i) => i !== at);
const withNew = <T>(list: readonly T[], at: number, item: T): T[] => [...list.slice(0, at), item, ...list.slice(at)];

export const setCell = (t: Table, row: number, column: number, text: string): Table =>
  ({ ...t, rows: t.rows.map((r, i) => (i === row ? r.map((c, j) => (j === column ? toCell(text) : c)) : r)) });
/** A block of cells, the last row and column included. */
export interface Block { top: number; bottom: number; left: number; right: number }
const inside = (b: Block, row: number, column: number): boolean => row >= b.top && row <= b.bottom && column >= b.left && column <= b.right;
/** Puts the same text in every cell of a block. */
export const setBlock = (t: Table, b: Block, text = ''): Table => ({ ...t, rows: t.rows.map((r, i) => r.map((c, j) => (inside(b, i, j) ? toCell(text) : c))) });
export const readBlock = (t: Table, b: Block): string[][] => t.rows.slice(b.top, b.bottom + 1).map((r) => r.slice(b.left, b.right + 1).map(fromCell));
/** The heading stays. */
export const removeRows = (t: Table, b: Block): Table => ({ ...t, rows: t.rows.filter((_, i) => !i || i < b.top || i > b.bottom) });
export const removeColumns = (t: Table, b: Block): Table => { const keep = (_: string, i: number) => i < b.left || i > b.right; return { ...t, rows: t.rows.map((r) => r.filter(keep)), rule: t.rule.filter(keep) }; };

export const addRow = (t: Table, at: number): Table => ({ ...t, rows: withNew(t.rows, Math.max(1, at), t.rows[0]!.map(() => '')) });
export const removeRow = (t: Table, row: number): Table => ({ ...t, rows: without(t.rows, row) });
export const moveRow = (t: Table, from: number, to: number): Table => ({ ...t, rows: swap(t.rows, from, to) });
export const addColumn = (t: Table, at: number): Table => ({ ...t, rows: t.rows.map((r) => withNew(r, at, '')), rule: withNew(t.rule, at, '---') });
export const removeColumn = (t: Table, column: number): Table => ({ ...t, rows: t.rows.map((r) => without(r, column)), rule: without(t.rule, column) });
export const moveColumn = (t: Table, from: number, to: number): Table => ({ ...t, rows: t.rows.map((r) => swap(r, from, to)), rule: swap(t.rule, from, to) });

/** Puts a block of cells into the table with its first one here. The table grows if they do not fit. */
export function fillCells(t: Table, row: number, column: number, cells: string[][]): Table {
  let next = t;
  while (next.rows.length < row + cells.length) next = addRow(next, next.rows.length);
  const columns = column + Math.max(...cells.map((r) => r.length));
  while (next.rows[0]!.length < columns) next = addColumn(next, next.rows[0]!.length);
  return { ...next, rows: next.rows.map((r, i) => r.map((c, j) => { const text = cells[i - row]?.[j - column]; return text === undefined ? c : toCell(text); })) };
}

/** The words of a cell as they are read, without marks and link addresses. */
const plain = (cell: string): string => fromCell(cell).replace(/!?\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_~=`]+/g, '').replace(/\s+/g, ' ').trim();
const number = (s: string): number => (/^[-+]?[$€£¥]?\s?(\d[\d,]*)?\.?\d+\s?%?$/.test(s) ? Number(s.replace(/[^\d.+-]/g, '')) : NaN);
const words = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Sorts the rows under the heading. Numbers go by size, everything else by name, and empty cells stay last. */
export function sortRows(t: Table, column: number, down = false): Table {
  const [head, ...body] = t.rows;
  const keyed = body.map((row) => ({ row, text: plain(row[column] ?? '') }));
  const filled = keyed.filter((k) => k.text);
  const numeric = filled.every((k) => !Number.isNaN(number(k.text)));
  filled.sort((a, b) => (numeric ? number(a.text) - number(b.text) : words.compare(a.text, b.text)) * (down ? -1 : 1));
  return { ...t, rows: [head!, ...filled.map((k) => k.row), ...keyed.filter((k) => !k.text).map((k) => k.row)] };
}
export const isSorted = (t: Table, column: number): boolean => sortRows(t, column).rows.every((r, i) => r === t.rows[i]);
