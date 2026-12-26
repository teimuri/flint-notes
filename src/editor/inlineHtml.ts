/** Shows simple HTML inside a line, such as <span style="color: red"> or <u>, as formatted text in Live Preview. */
import type { EditorState } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';

const OPEN = /^<(span|font|u|b|i|s|em|strong|small|sub|sup|kbd|mark)\b([^>]*)>$/i;

export interface InlineHtml { tag: string; style: string; closing: { from: number; to: number } }

/** Only colours are taken over: other styles could load something from the web or cover the page. */
function colours(attributes: string): string {
  const style = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attributes);
  const plain = /\bcolor\s*=\s*["']?([#\w]+)/i.exec(attributes.replace(style?.[0] ?? '', ''))?.[1];
  const found = (style?.[1] ?? style?.[2] ?? '').split(';').flatMap((rule) => {
    const m = /^\s*(color|background|background-color)\s*:\s*([#\w(),.%\s/-]+?)\s*$/i.exec(rule);
    return m && !/url|image|var|expression/i.test(m[2]!) ? [`${m[1]!.toLowerCase() === 'color' ? 'color' : 'background-color'}:${m[2]}`] : [];
  });
  return [...(plain ? [`color:${plain}`] : []), ...found].join(';');
}

/** Reads an opening tag that has its closing tag in the same line of text. */
export function readInlineHtml(state: EditorState, node: SyntaxNode): InlineHtml | null {
  const m = OPEN.exec(state.sliceDoc(node.from, node.to));
  if (!m) return null;
  const tag = m[1]!.toLowerCase();
  let depth = 1;
  for (let next = node.nextSibling; next; next = next.nextSibling) {
    if (next.name !== 'HTMLTag') continue;
    const text = state.sliceDoc(next.from, next.to).toLowerCase();
    if (text.startsWith(`</${tag}`)) depth--;
    else if (new RegExp(`^<${tag}\\b`).test(text) && !text.endsWith('/>')) depth++;
    if (!depth) return { tag: tag === 'font' ? 'span' : tag, style: colours(m[2]!), closing: { from: next.from, to: next.to } };
  }
  return null;
}
