/** Teaches CodeMirror's Markdown parser the Obsidian syntax: [[links]], ![[embeds]], ==highlights==, #tags, math, footnotes, %%comments%%, frontmatter. */
import { markdown } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { yamlLanguage } from '@codemirror/lang-yaml';
import { commonmarkLanguage } from '@codemirror/lang-markdown';
import { parseMixed } from '@lezer/common';
import { tags as t } from '@lezer/highlight';
import { GFM, type MarkdownConfig } from '@lezer/markdown';

const HighlightDelim = { resolve: 'Highlight', mark: 'HighlightMark' };
const WIKI = /^!?\[\[[^[\]\n]+\]\]/;
const code = (s: string) => s.charCodeAt(0);

const obsidian: MarkdownConfig = {
  defineNodes: [
    { name: 'Frontmatter', block: true },
    { name: 'FrontmatterContent' },
    { name: 'FrontmatterMark', style: t.processingInstruction },
    { name: 'BlockMath', block: true, style: t.special(t.string) },
    { name: 'InlineMath', style: t.special(t.string) },
    { name: 'WikiLink', style: t.link },
    { name: 'Embed', style: t.link },
    { name: 'Highlight' },
    { name: 'HighlightMark', style: t.processingInstruction },
    { name: 'HashTag', style: t.labelName },
    { name: 'FootnoteRef', style: t.link },
    { name: 'InlineComment', style: t.comment },
  ],
  parseBlock: [
    {
      name: 'Frontmatter',
      before: 'HorizontalRule',
      parse(cx, line) {
        if (cx.lineStart !== 0 || !/^---[ \t]*$/.test(line.text)) return false;
        const next = cx.peekLine();
        if (!/^(---[ \t]*$|#|[^\s:][^:]*:(\s|$))/.test(next)) return false;
        const marks = [cx.elt('FrontmatterMark', 0, line.text.length)];
        const from = cx.lineStart + line.text.length + 1;
        while (cx.nextLine()) {
          if (/^---[ \t]*$/.test(line.text)) {
            const end = cx.lineStart + line.text.length;
            if (cx.lineStart > from) marks.push(cx.elt('FrontmatterContent', from, cx.lineStart - 1));
            marks.push(cx.elt('FrontmatterMark', cx.lineStart, end));
            cx.nextLine();
            cx.addElement(cx.elt('Frontmatter', 0, end, marks));
            return true;
          }
        }
        cx.addElement(cx.elt('Frontmatter', 0, cx.prevLineEnd(), marks));
        return true;
      },
    },
    {
      name: 'BlockMath',
      before: 'FencedCode',
      parse(cx, line) {
        if (line.next !== code('$') || !line.text.slice(line.pos).startsWith('$$')) return false;
        const from = cx.lineStart + line.pos;
        const first = line.text.slice(line.pos).trimEnd();
        if (first.length > 4 && first.endsWith('$$')) {
          const to = from + first.length;
          cx.nextLine();
          cx.addElement(cx.elt('BlockMath', from, to));
          return true;
        }
        if (first.slice(2).includes('$$')) return false;
        while (cx.nextLine()) {
          if (line.text.trimEnd().endsWith('$$')) {
            const to = cx.lineStart + line.text.trimEnd().length;
            cx.nextLine();
            cx.addElement(cx.elt('BlockMath', from, to));
            return true;
          }
        }
        cx.addElement(cx.elt('BlockMath', from, cx.prevLineEnd()));
        return true;
      },
      endLeaf: (_cx, line) => line.next === code('$') && line.text.slice(line.pos).startsWith('$$'),
    },
  ],
  parseInline: [
    {
      name: 'WikiLink',
      before: 'Link',
      parse(cx, next, pos) {
        const embed = next === code('!');
        if (!embed && next !== code('[')) return -1;
        if (cx.char(embed ? pos + 1 : pos + 1) !== code('[')) return -1;
        const m = WIKI.exec(cx.slice(pos, Math.min(cx.end, pos + 1000)));
        return m ? cx.addElement(cx.elt(embed ? 'Embed' : 'WikiLink', pos, pos + m[0].length)) : -1;
      },
    },
    {
      name: 'FootnoteRef',
      before: 'Link',
      parse(cx, next, pos) {
        if (next === code('[') && cx.char(pos + 1) === code('^')) {
          const m = /^\[\^[^\s\]]+\]/.exec(cx.slice(pos, Math.min(cx.end, pos + 200)));
          return m ? cx.addElement(cx.elt('FootnoteRef', pos, pos + m[0].length)) : -1;
        }
        return -1;
      },
    },
    {
      name: 'InlineMath',
      before: 'Escape',
      parse(cx, next, pos) {
        if (next !== code('$')) return -1;
        const m = /^(?:\$\$[^$]+\$\$|\$(?=[^\s$])(?:\\.|[^$\\])*?(?<=\S)\$(?!\d))/.exec(cx.slice(pos, Math.min(cx.end, pos + 2000)));
        return m ? cx.addElement(cx.elt('InlineMath', pos, pos + m[0].length)) : -1;
      },
    },
    {
      name: 'Highlight',
      after: 'Emphasis',
      parse(cx, next, pos) {
        if (next !== code('=') || cx.char(pos + 1) !== code('=') || cx.char(pos + 2) === code('=')) return -1;
        const before = cx.slice(pos - 1, pos);
        const after = cx.slice(pos + 2, pos + 3);
        return cx.addDelimiter(HighlightDelim, pos, pos + 2, /\S/.test(after), /\S/.test(before));
      },
    },
    {
      name: 'HashTag',
      parse(cx, next, pos) {
        if (next !== code('#') || /[^\s(,;]/.test(cx.slice(pos - 1, pos))) return -1;
        const tag = /^#([\p{L}\p{N}_/-]+)/u.exec(cx.slice(pos, Math.min(cx.end, pos + 200)))?.[1]!.replace(/\/+$/, '');
        if (!tag || tag.startsWith('/') || /^[\d/]+$/.test(tag)) return -1;
        return cx.addElement(cx.elt('HashTag', pos, pos + tag.length + 1));
      },
    },
    {
      name: 'InlineComment',
      parse(cx, next, pos) {
        if (next !== code('%') || cx.char(pos + 1) !== code('%')) return -1;
        const end = cx.slice(pos + 2, cx.end).indexOf('%%');
        return end < 0 ? -1 : cx.addElement(cx.elt('InlineComment', pos, pos + end + 4));
      },
    },
  ],
  wrap: parseMixed((node) => (node.name === 'FrontmatterContent' ? { parser: yamlLanguage.parser } : null)),
};

export const noteLanguage = markdown({ base: commonmarkLanguage, extensions: [GFM, obsidian], codeLanguages: languages, addKeymap: false, completeHTMLTags: false });
