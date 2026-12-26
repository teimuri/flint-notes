/** Cells copied from Google Sheets, Excel, Numbers or a web page. */

/** Rows of cells if the clipboard holds a table and nothing else. Line breaks inside a cell are kept. */
export function readGrid(data: DataTransfer | null): string[][] | null {
  if (!data) return null;
  const html = data.getData('text/html');
  const rows = /<table[\s>]/i.test(html) ? fromHtml(html) : fromTabs(data.getData('text/plain'));
  return rows && rows.length * Math.max(...rows.map((r) => r.length)) > 1 && rows.some((r) => r.some(Boolean)) ? rows : null;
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
