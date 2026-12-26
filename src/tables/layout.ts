/** Gives long text the room it needs and keeps short values, such as a year, on one line. A table that gets too wide scrolls sideways. */
export function sizeColumns(table: HTMLTableElement): void {
  const rows = [...table.rows];
  for (let c = 0; c < (rows[0]?.cells.length ?? 0); c++) {
    const cells = rows.flatMap((r) => r.cells[c] ?? []);
    const longest = Math.max(...cells.map((cell) => (cell.textContent ?? '').trim().length));
    const size = longest > 110 ? 'is-long' : longest > 45 ? 'is-medium' : longest > 20 ? 'is-text' : 'is-short';
    for (const cell of cells) cell.classList.add(size);
  }
}
