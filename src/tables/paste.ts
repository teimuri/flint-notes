/** Cells copied from Google Sheets, Excel, Numbers or a web page. */

/** Rows of cells if the clipboard holds a table and nothing else. Line breaks inside a cell are kept. */
export function readGrid(data: DataTransfer | null): string[][] | null {
  if (!data) return null;
  const html = data.getData('text/html');
  const own = fromFlint(html);
  if (own) return own;
  const rows = /<table[\s>]/i.test(html) ? fromHtml(html) : fromTabs(data.getData('text/plain'));
  return rows && rows.length * Math.max(...rows.map((r) => r.length)) > 1 && rows.some((r) => r.some(Boolean)) ? rows : null;
}

/** Cells copied in Flint carry their Markdown along. */
function fromFlint(html: string): string[][] | null {
  if (!html.includes('data-flint')) return null;
  try {
    const cells: unknown = JSON.parse(new DOMParser().parseFromString(html, 'text/html').querySelector<HTMLElement>('table[data-flint]')?.dataset.flint ?? '');
    return Array.isArray(cells) && cells.length && cells.every((r) => Array.isArray(r) && r.length && r.every((c) => typeof c === 'string')) ? cells as string[][] : null;
  } catch { return null; }
}

/** Puts cells on the clipboard: as a table for spreadsheets and documents, as text for everything else. */
export function writeGrid(data: DataTransfer, cells: string[][], drawn: HTMLElement[][]): void {
  const table = document.createElement('table');
  table.dataset.flint = JSON.stringify(cells);
  for (const row of drawn) { const tr = table.insertRow(); for (const cell of row) copyInto(tr.insertCell(), cell); }
  data.setData('text/html', table.outerHTML);
  data.setData('text/plain', drawn.map((row) => row.map((c) => (c.textContent ?? '').replace(/\s+/g, ' ').trim()).join('\t')).join('\n'));
}
function copyInto(to: HTMLElement, from: Node): void {
  for (const node of from.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) to.append(node.textContent ?? '');
    else if (node instanceof HTMLBRElement) to.append(document.createElement('br'));
    else if (node instanceof HTMLElement) {
      let into = to;
      if (node instanceof HTMLAnchorElement && /^https?:/.test(node.href)) { const a = document.createElement('a'); a.href = node.href; into = a; } else if (/^(STRONG|EM)$/.test(node.tagName)) into = document.createElement(node.tagName);
      copyInto(into, node);
      if (into !== to) to.append(into);
    }
  }
}

function fromTabs(text: string): string[][] | null {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n');
  if (lines.length < 2 || !lines[0]!.includes('\t')) return null;
  const rows = lines.map((l) => l.split('\t').map((c) => c.trim()));
  // Lines that only start with a tab are indented text or code.
  return new Set(rows.map((r) => r.length)).size === 1 && rows.some((r) => r[0]) ? rows : null;
}

function fromHtml(html: string): string[][] | null {
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  for (const node of body.querySelectorAll('style, script, meta')) node.remove();
  const table = body.querySelector('table');
  const words = (node: Element) => (node.textContent ?? '').replace(/\s+/g, '');
  // A page that has a table somewhere is not a table.
  if (!table || table.querySelector('table') || words(table) !== words(body)) return null;
  return [...table.rows].map((row) => [...row.cells].flatMap((cell) => [readCell(cell), ...Array<string>(Math.max(0, cell.colSpan - 1)).fill('')]));
}

function readCell(cell: Element): string {
  const read = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? '').replace(/\s+/g, ' ');
    if (!(node instanceof HTMLElement)) return '';
    if (node.tagName === 'BR') return '\n';
    const text = [...node.childNodes].map(read).join('');
    if (!text.trim()) return text;
    if (/^(P|DIV|LI)$/.test(node.tagName)) return `${text}\n`;
    if (node instanceof HTMLAnchorElement && /^https?:/.test(node.href)) return text.trim() === node.getAttribute('href') ? text : `[${text.trim()}](${node.href})`;
    const bold = /^(B|STRONG)$/.test(node.tagName) || /^(bold|[6-9]00)$/.test(node.style.fontWeight);
    return bold && !/[*\n]/.test(text) ? text.replace(/^(\s*)([\s\S]*?)(\s*)$/, '$1**$2**$3') : text;
  };
  const text = [...cell.childNodes].map(read).join('').replace(/[ \t]*\n[ \t]*/g, '\n').trim();
  // Google Sheets puts the address on the cell when the whole of it is one link.
  const link = (cell as HTMLElement).dataset.sheetsHyperlink;
  return link && /^https?:/.test(link) && text && !text.includes('](') && text !== link ? `[${text}](${link})` : text;
}
