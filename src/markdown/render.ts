/** Markdown -> sanitized HTML for Reading Mode, embeds, and the block widgets in Live Preview. */
import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';
import footnote from 'markdown-it-footnote';
import { readView } from '../dataview/query';
import { CALLOUT_LINE, calloutStyle, iconHtml } from './callouts';
import { splitFrontmatter } from './parse';

type Token = Awaited<ReturnType<typeof md.parse>>[number];
const DOLLAR = 0x24, BANG = 0x21, BRACKET = 0x5b, EQUALS = 0x3d, HASH = 0x23, PERCENT = 0x25;
const isSpace = (c: number) => c === 0x20 || c === 0x09 || c === 0x0a;

const md = new MarkdownIt({ html: true, linkify: true, breaks: true, typographer: false });
md.linkify.set({ fuzzyLink: false, fuzzyEmail: false });
md.use(footnote as never);
const esc = md.utils.escapeHtml;
const hasScheme = (url: string) => /^[a-z][a-z\d+.-]*:/i.test(url) || url.startsWith('//');
const safeDecode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

/* ---- math ---- */
md.inline.ruler.before('escape', 'math', (s, silent) => {
  if (s.src.charCodeAt(s.pos) !== DOLLAR) return false;
  const display = s.src.charCodeAt(s.pos + 1) === DOLLAR;
  const open = s.pos + (display ? 2 : 1);
  if (!display && (open >= s.posMax || isSpace(s.src.charCodeAt(open)))) return false;
  let end = open;
  for (;;) {
    end = s.src.indexOf(display ? '$$' : '$', end);
    if (end < 0 || end >= s.posMax) return false;
    if (s.src[end - 1] === '\\') { end++; continue; }
    if (!display && (isSpace(s.src.charCodeAt(end - 1)) || /\d/.test(s.src[end + 1] ?? ''))) return false;
    break;
  }
  if (end === open) return false;
  if (!silent) {
    const t = s.push('math', '', 0);
    t.content = s.src.slice(open, end);
    t.meta = { display };
  }
  s.pos = end + (display ? 2 : 1);
  return true;
});
md.block.ruler.before('fence', 'math_block', (s, startLine, endLine, silent) => {
  const lineText = (n: number) => s.src.slice(s.bMarks[n]! + s.tShift[n]!, s.eMarks[n]);
  const first = lineText(startLine).trimEnd();
  if (!first.startsWith('$$')) return false;
  const single = first.length > 4 && first.endsWith('$$');
  if (!single && first.slice(2).includes('$$')) return false;
  let last = startLine;
  const body: string[] = [];
  if (single) body.push(first.slice(2, -2));
  else {
    body.push(first.slice(2));
    for (last = startLine + 1; last < endLine; last++) {
      const text = lineText(last).trimEnd();
      if (text.endsWith('$$')) { body.push(text.slice(0, -2)); break; }
      body.push(text);
    }
    if (last >= endLine) return false;
  }
  if (silent) return true;
  const t = s.push('math', '', 0);
  t.block = true;
  t.content = body.join('\n').trim();
  t.meta = { display: true };
  t.map = [startLine, last + 1];
  s.line = last + 1;
  return true;
}, { alt: ['paragraph', 'blockquote', 'list'] });
md.renderer.rules.math = (tokens, i) => {
  const t = tokens[i]!;
  const tag = t.block ? 'div' : 'span';
  return `<${tag} class="math${t.meta?.display ? ' math-display' : ''}"${t.block && t.map ? ` data-line="${t.map[0]}"` : ''}>${esc(t.content)}</${tag}>`;
};

/* ---- [[links]] and ![[embeds]] ---- */
md.inline.ruler.before('link', 'wikilink', (s, silent) => {
  const start = s.pos;
  const embed = s.src.charCodeAt(start) === BANG;
  const at = embed ? start + 1 : start;
  if (s.src.charCodeAt(at) !== BRACKET || s.src.charCodeAt(at + 1) !== BRACKET) return false;
  const m = /^\[\[([^[\]\n|#]*)((?:#[^[\]\n|]*)?)(?:\|([^[\]\n]*))?\]\]/.exec(s.src.slice(at, s.posMax));
  if (!m || (!m[1]!.trim() && !m[2])) return false;
  if (!silent) {
    const t = s.push(embed ? 'embed' : 'wikilink', '', 0);
    t.meta = { target: m[1]!.replace(/\\$/, '').trim(), sub: m[2]!.replace(/\\$/, '').trim(), alias: m[3] ?? null };
  }
  s.pos = at + m[0].length;
  return true;
});
interface LinkMeta { target: string; sub: string; alias: string | null }
export const linkLabel = (m: LinkMeta): string => m.alias?.trim() || [m.target, ...m.sub.split('#').filter(Boolean).map((p) => p.replace(/^\^/, ''))].filter(Boolean).join(' > ');
md.renderer.rules.wikilink = (tokens, i) => {
  const m = tokens[i]!.meta as unknown as LinkMeta;
  return `<a class="internal-link" href="#" data-href="${esc(m.target + m.sub)}">${esc(linkLabel(m))}</a>`;
};
const embedHtml = (m: LinkMeta) => `<span class="embed" data-embed="${esc(m.target)}" data-sub="${esc(m.sub)}" data-alias="${esc(m.alias ?? '')}"></span>`;
md.renderer.rules.embed = (tokens, i) => embedHtml(tokens[i]!.meta as unknown as LinkMeta);
md.renderer.rules.image = (tokens, i) => {
  const t = tokens[i]!;
  const src = String(t.attrGet('src') ?? '');
  const [, alt = '', size = ''] = /^(.*?)(?:\|(\d+(?:x\d+)?))?$/s.exec(t.content) ?? [];
  if (!hasScheme(src)) return embedHtml({ target: safeDecode(src).replace(/^\.?\//, ''), sub: '', alias: size || null });
  const [w, h] = size.split('x');
  return `<img src="${esc(src)}" alt="${esc(alt)}"${w ? ` width="${w}"` : ''}${h ? ` height="${h}"` : ''} loading="lazy">`;
};
md.renderer.rules.link_open = (tokens, i, options, _env, self) => {
  const t = tokens[i]!;
  const href = String(t.attrGet('href') ?? '');
  if (hasScheme(href)) {
    t.attrSet('class', 'external-link');
    t.attrSet('target', '_blank');
    t.attrSet('rel', 'noopener noreferrer');
  } else if (!/^#fn(ref)?\d/.test(href)) {
    t.attrSet('class', 'internal-link');
    t.attrSet('data-href', safeDecode(href).replace(/^\.?\//, ''));
    t.attrSet('href', '#');
  }
  return self.renderToken(tokens, i, options);
};

/* ---- ==highlight== ---- */
md.inline.ruler.before('emphasis', 'mark', (s, silent) => {
  if (silent || s.src.charCodeAt(s.pos) !== EQUALS || s.src.charCodeAt(s.pos + 1) !== EQUALS) return false;
  const run = s.scanDelims(s.pos, true);
  for (let i = 0; i + 1 < run.length; i += 2) {
    const t = s.push('text', '', 0);
    t.content = '==';
    s.delimiters.push({ marker: EQUALS, length: 0, token: s.tokens.length - 1, end: -1, open: run.can_open, close: run.can_close } as never);
  }
  if (run.length % 2) s.push('text', '', 0).content = '=';
  s.pos += run.length;
  return true;
});
md.inline.ruler2.before('emphasis', 'mark', (s) => {
  const apply = (delims: { marker: number; end: number; token: number }[]) => {
    for (const d of delims) {
      if (d.marker !== EQUALS || d.end < 0) continue;
      const close = delims[d.end]!;
      Object.assign(s.tokens[d.token]!, { type: 'mark_open', tag: 'mark', nesting: 1, content: '' });
      Object.assign(s.tokens[close.token]!, { type: 'mark_close', tag: 'mark', nesting: -1, content: '' });
    }
  };
  apply(s.delimiters as never);
  for (const m of s.tokens_meta) if (m?.delimiters) apply(m.delimiters as never);
  return true;
});

/* ---- #tags, %%comments%% ---- */
md.inline.ruler.push('hashtag', (s, silent) => {
  if (s.src.charCodeAt(s.pos) !== HASH || (s.pos > 0 && !/[\s(,;]/.test(s.src[s.pos - 1]!))) return false;
  const m = /^#([\p{L}\p{N}_/-]+)/u.exec(s.src.slice(s.pos, s.posMax));
  const tag = m?.[1]!.replace(/\/+$/, '');
  if (!tag || tag.startsWith('/') || /^[\d/]+$/.test(tag)) return false;
  if (!silent) s.push('hashtag', '', 0).content = tag;
  s.pos += tag.length + 1;
  return true;
});
md.renderer.rules.hashtag = (tokens, i) => `<a class="tag" href="#" data-tag="${esc(tokens[i]!.content)}">#${esc(tokens[i]!.content)}</a>`;
md.inline.ruler.before('text', 'comment', (s) => {
  if (s.src.charCodeAt(s.pos) !== PERCENT || s.src.charCodeAt(s.pos + 1) !== PERCENT) return false;
  const end = s.src.indexOf('%%', s.pos + 2);
  if (end < 0) return false;
  s.pos = end + 2;
  return true;
});
md.block.ruler.before('fence', 'comment_block', (s, startLine, endLine, silent) => {
  const lineText = (n: number) => s.src.slice(s.bMarks[n]! + s.tShift[n]!, s.eMarks[n]).trimEnd();
  if (lineText(startLine) !== '%%') return false;
  let last = startLine + 1;
  while (last < endLine && !lineText(last).endsWith('%%')) last++;
  if (last >= endLine) return false;
  if (!silent) s.line = last + 1;
  return true;
}, { alt: ['paragraph'] });

/* ---- callouts ---- */
md.core.ruler.after('block', 'callouts', (state) => {
  const tokens = state.tokens;
  for (let i = 0; i < tokens.length; i++) {
    const open = tokens[i]!;
    if (open.type !== 'blockquote_open' || tokens[i + 1]?.type !== 'paragraph_open') continue;
    const inline = tokens[i + 2]!;
    const [firstLine = '', ...rest] = inline.content.split('\n');
    const m = CALLOUT_LINE.exec(firstLine);
    if (!m) continue;
    const [, type = 'note', fold, title] = m;
    let depth = 0;
    let end = i;
    for (; end < tokens.length; end++) {
      if (tokens[end]!.type === 'blockquote_open') depth++;
      else if (tokens[end]!.type === 'blockquote_close' && --depth === 0) break;
    }
    const style = calloutStyle(type);
    open.tag = tokens[end]!.tag = fold ? 'details' : 'div';
    open.attrSet('class', `callout callout-${style.color}`);
    if (fold === '+') open.attrSet('open', '');
    const make = (kind: string, tag: string, nesting: -1 | 0 | 1) => new state.Token(kind, tag, nesting) as Token;
    const head = make('callout_title_open', fold ? 'summary' : 'div', 1);
    head.block = true;
    head.attrSet('class', 'callout-title');
    const icon = make('callout_icon', '', 0);
    icon.content = iconHtml(style.icon);
    const label = make('inline', '', 0);
    label.content = title || type[0]!.toUpperCase() + type.slice(1).replace(/-/g, ' ');
    label.children = [];
    const tail = make('callout_title_close', head.tag, -1);
    tail.block = true;
    const body = rest.join('\n');
    if (body.trim()) inline.content = body;
    tokens.splice(i + 1, body.trim() ? 0 : 3, head, icon, label, tail);
  }
});
md.renderer.rules.callout_icon = (tokens, i) => tokens[i]!.content;

/* ---- task lists, block ids, source lines ---- */
md.core.ruler.after('inline', 'tasks', (state) => {
  const tokens = state.tokens;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.map && t.nesting >= 0 && t.block) t.attrSet('data-line', String(t.map[0]));
    if (t.type !== 'inline' || !t.children?.length) continue;
    const lastText = t.children.at(-1)!;
    if (lastText.type === 'text') lastText.content = lastText.content.replace(/(^|\s)\^[\w-]+$/, '');
    const item = tokens[i - 2];
    const first = t.children[0]!;
    if (item?.type !== 'list_item_open' || first.type !== 'text') continue;
    const m = /^\[([^\]])\]\s/.exec(t.content);
    if (!m || !first.content.startsWith(m[0].trimEnd())) continue;
    first.content = first.content.slice(m[0].length);
    item.attrJoin('class', `task-item${m[1] !== ' ' ? ' is-done' : ''}`);
    const box = new state.Token('task_box', '', 0) as Token;
    box.meta = { done: m[1] !== ' ', line: item.map?.[0] ?? 0 };
    t.children.unshift(box);
  }
});
md.renderer.rules.task_box = (tokens, i) => {
  const { done, line } = tokens[i]!.meta as unknown as { done: boolean; line: number };
  return `<input type="checkbox" class="task-box" data-task-line="${line}"${done ? ' checked' : ''}>`;
};
md.renderer.rules.table_open = (tokens, i, o, _e, self) => `<div class="table-wrap">${self.renderToken(tokens, i, o)}`;
md.renderer.rules.table_close = () => '</table></div>';
md.renderer.rules.fence = (tokens, i) => {
  const t = tokens[i]!;
  const lang = md.utils.unescapeAll(t.info).trim().split(/\s+/)[0] ?? '';
  const line = t.map ? ` data-line="${t.map[0]}"` : '';
  if (lang.toLowerCase() === 'mermaid') return `<div class="mermaid-block"${line}>${esc(t.content)}</div>`;
  if (readView(lang, t.content)) return `<div class="data-view" data-lang="${esc(lang)}"${line}>${esc(t.content)}</div>`;
  return `<div class="code-block" data-lang="${esc(lang)}"${line}><pre><code>${esc(t.content)}</code></pre></div>`;
};

/* ---- sanitizing ---- */
let allowRemote = false;
const isRemote = (url: string) => /^\s*(https?:)?\/\//i.test(url);
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  const el = node as Element;
  const style = el.getAttribute('style');
  if (style && /url\s*\(|expression|@import/i.test(style)) el.removeAttribute('style');
  for (const name of ['srcset', 'poster', 'background']) el.removeAttribute(name);
  const src = el.getAttribute('src');
  if (src && isRemote(src) && (el.tagName !== 'IMG' || !allowRemote)) {
    el.removeAttribute('src');
    if (el.tagName === 'IMG') el.setAttribute('data-remote', src);
  }
  if (el.tagName === 'A' && isRemote(el.getAttribute('href') ?? '')) {
    el.setAttribute('target', '_blank');
    el.setAttribute('rel', 'noopener noreferrer');
  }
});

export interface RenderOptions { strictLineBreaks: boolean; loadRemoteImages: boolean }

export function sanitize(html: string, loadRemoteImages = false): string {
  allowRemote = loadRemoteImages;
  return DOMPurify.sanitize(html, {
    ADD_ATTR: ['target', 'data-remote'],
    FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select', 'option', 'iframe', 'object', 'embed', 'link', 'meta', 'base', 'title'],
    FORBID_ATTR: ['autofocus', 'action', 'formaction', 'ping'],
  });
}

/** Renders a whole note or a fragment. Frontmatter becomes blank lines so `data-line` still matches the source. */
export function renderMarkdown(body: string, o: RenderOptions): string {
  const split = splitFrontmatter(body);
  const text = split ? '\n'.repeat(body.slice(0, split.to).split('\n').length - 1) + body.slice(split.to) : body;
  md.set({ breaks: !o.strictLineBreaks });
  return sanitize(md.render(text), o.loadRemoteImages);
}
