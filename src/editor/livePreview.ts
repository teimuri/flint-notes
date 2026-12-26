/**
 * Live Preview: shows formatted text while the document stays plain Markdown.
 * Syntax marks are hidden except around the cursor. Tables, callouts, diagrams, math and embeds are swapped for rendered blocks.
 */
import { completionStatus } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import { type EditorState, type Extension, Prec, type Range, StateField } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType, keymap } from '@codemirror/view';
import type { SyntaxNode, SyntaxNodeRef } from '@lezer/common';
import { readView } from '../dataview/query';
import { calloutStyle } from '../markdown/callouts';
import { splitFrontmatter } from '../markdown/parse';
import { getIndex } from '../vault/linkIndex';
import { TableWidget, openCell, tableEvents } from '../tables/view';
import { offerLinks } from '../ui/linkMenu';
import { hasFocused, noteContext, pointerDown, vaultChanged } from './context';
import { readInlineHtml } from './inlineHtml';
import { CheckboxWidget, CodeHeadWidget, DiagramWidget, EmbedWidget, MathWidget, RemoteImageWidget, RenderedWidget, RuleWidget, TextWidget } from './widgets';

const hide = Decoration.replace({});
const lineClass = (name: string) => Decoration.line({ class: name });
const mark = (name: string, attributes?: Record<string, string>) => Decoration.mark({ class: name, attributes });
const headingLines = [1, 2, 3, 4, 5, 6].map((n) => lineClass(`lp-h lp-h${n}`));
const listLines = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => Decoration.line({ class: 'lp-list', attributes: { style: `--depth:${n + 1}` } }));
const CALLOUT = /^\s*>\s*\[!([\w-]+)\][+-]?/;
const WIKI = /^!?\[\[([^[\]\n|#]*)((?:#[^[\]\n|]*)?)(?:\|([^[\]\n]*))?\]\]$/;
const hasScheme = (url: string) => /^[a-z][a-z\d+.-]*:/i.test(url) || url.startsWith('//');
const safeDecode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

function touches(state: EditorState, from: number, to: number): boolean {
  return state.field(hasFocused, false) !== false && state.selection.ranges.some((r) => r.from <= to && r.to >= from);
}

/** Like touches, but not for a cursor right before it. Tables are edited as drawn, and only show their text while the cursor is really inside. */
function within(state: EditorState, from: number, to: number): boolean {
  return state.field(hasFocused, false) !== false && state.selection.ranges.some((r) => (r.empty ? r.head > from && r.head <= to : r.from < to && r.to > from));
}

function parseWiki(text: string): { target: string; sub: string; alias: string | null } | null {
  const m = WIKI.exec(text);
  return m ? { target: m[1]!.replace(/\\$/, '').trim(), sub: m[2]!.replace(/\\$/, '').trim(), alias: m[3] ?? null } : null;
}

/** Embed or image that stands alone in its paragraph. */
function loneEmbed(state: EditorState, p: SyntaxNode): { target: string; sub: string; alias: string } | null {
  const child = p.firstChild;
  if (!child || child.nextSibling || child.from !== p.from || child.to !== p.to) return null;
  if (child.name === 'Embed') {
    const w = parseWiki(state.sliceDoc(child.from, child.to));
    return w && { target: w.target, sub: w.sub, alias: w.alias ?? '' };
  }
  if (child.name === 'Image') {
    const url = child.getChild('URL');
    const src = url ? state.sliceDoc(url.from, url.to).replace(/^<|>$/g, '') : '';
    if (!src || hasScheme(src)) return null;
    const label = state.sliceDoc(child.from, child.to).match(/^!\[(?:[^\]]*\|)?(\d+(?:x\d+)?)\]/)?.[1] ?? '';
    return { target: safeDecode(src).replace(/^\.?\//, ''), sub: '', alias: label };
  }
  return null;
}

/* ---- Block widgets. These change the layout, so they come from a state field covering the whole document. ---- */

class Nothing extends WidgetType {
  toDOM() { const d = document.createElement('div'); d.className = 'lp-frontmatter-gap'; return d; }
  eq() { return true; }
  get estimatedHeight() { return 0; }
}

function buildBlocks(state: EditorState): DecorationSet {
  const out: Range<Decoration>[] = [];
  const doc = state.doc;
  const replace = (from: number, to: number, widget: WidgetType) => out.push(Decoration.replace({ widget, block: true }).range(doc.lineAt(from).from, doc.lineAt(to).to));
  const below = (to: number, widget: WidgetType) => out.push(Decoration.widget({ widget, block: true, side: 1 }).range(doc.lineAt(to).to));

  for (let node = syntaxTree(state).topNode.firstChild; node; node = node.nextSibling) {
    const { from, to } = node;
    switch (node.name) {
      case 'Frontmatter':
        // The properties panel above the text shows this part.
        if (splitFrontmatter(state.sliceDoc(from, Math.min(to + 1, doc.length)))) replace(from, to, new Nothing());
        break;
      case 'Table':
        if (!within(state, from, to)) replace(from, to, new TableWidget(state.sliceDoc(from, to)));
        break;
      case 'Blockquote':
        if (CALLOUT.test(doc.lineAt(from).text) && !touches(state, from, to)) replace(from, to, new RenderedWidget(state.sliceDoc(from, to), 'callout'));
        break;
      case 'HTMLBlock':
        if (!touches(state, from, to)) replace(from, to, new RenderedWidget(state.sliceDoc(from, to), 'html'));
        break;
      case 'BlockMath': {
        const tex = state.sliceDoc(from, to).replace(/^\$\$|\$\$$/g, '').trim();
        if (!tex) break;
        if (touches(state, from, to)) below(to, new MathWidget(tex, true, true));
        else replace(from, to, new MathWidget(tex, true, true));
        break;
      }
      case 'FencedCode': {
        const info = node.getChild('CodeInfo');
        if (!info) break;
        const lang = state.sliceDoc(info.from, info.to).trim().toLowerCase();
        const text = node.getChild('CodeText');
        const source = text ? state.sliceDoc(text.from, text.to) : '';
        if (readView(lang, source)) {
          if (touches(state, from, to)) below(to, new RenderedWidget(state.sliceDoc(from, to), 'view', true));
          else replace(from, to, new RenderedWidget(state.sliceDoc(from, to), 'view'));
          break;
        }
        if (lang !== 'mermaid') break;
        if (!source.trim()) break;
        if (touches(state, from, to)) below(to, new DiagramWidget(source, true));
        else replace(from, to, new DiagramWidget(source, false));
        break;
      }
      case 'Paragraph': {
        const spec = loneEmbed(state, node);
        if (!spec) {
          // An embed among other text turns into its source when the cursor touches it, so keep the preview visible below.
          for (const e of node.getChildren('Embed')) {
            const w = touches(state, e.from, e.to) ? parseWiki(state.sliceDoc(e.from, e.to)) : null;
            if (w) below(e.to, new EmbedWidget({ target: w.target, sub: w.sub, alias: w.alias ?? '' }, true, true));
          }
          break;
        }
        if (touches(state, from, to)) below(to, new EmbedWidget(spec, true, true));
        else replace(from, to, new EmbedWidget(spec, true));
        break;
      }
    }
  }
  return Decoration.set(out, true);
}

const blockWidgets = StateField.define<DecorationSet>({
  create: buildBlocks,
  update(value, tr) {
    if (tr.docChanged) return buildBlocks(tr.state);
    const released = tr.startState.field(pointerDown, false) && !tr.state.field(pointerDown, false);
    if (tr.state.field(pointerDown, false) && !released) return value;
    const moved = tr.selection !== undefined || released || tr.state.field(hasFocused, false) !== tr.startState.field(hasFocused, false);
    return moved || syntaxTree(tr.state) !== syntaxTree(tr.startState) ? buildBlocks(tr.state) : value;
  },
  provide: (f) => [EditorView.decorations.from(f), EditorView.atomicRanges.of((view) => frontmatterOnly(view.state, view.state.field(f)))],
});

/** Keeps the cursor out of the hidden frontmatter; every other block can be entered to edit it. */
function frontmatterOnly(state: EditorState, set: DecorationSet): DecorationSet {
  const end = splitFrontmatter(state.sliceDoc(0, 20_000))?.to ?? 0;
  return end ? set.update({ filter: (from) => from === 0, filterFrom: 0, filterTo: end }) : Decoration.none;
}

/** The arrow keys go into a rendered block next to the cursor, which shows its source. Without this they jump over it. */
const intoBlock = (forward: boolean) => (view: EditorView): boolean => {
  const { state } = view;
  const { main } = state.selection;
  if (!main.empty || state.selection.ranges.length > 1 || completionStatus(state)) return false;
  const line = state.doc.lineAt(main.head);
  const edge = forward ? line.to : line.from;
  if (forward ? edge === state.doc.length : edge === 0) return false;
  // Only from the first or last row of a line that wraps.
  const [here, end] = [view.coordsAtPos(main.head), view.coordsAtPos(edge)];
  if (!here || !end || (forward ? end.top >= here.bottom : end.bottom <= here.top)) return false;
  const next = forward ? edge + 1 : edge - 1;
  let block: WidgetType | null = null;
  state.field(blockWidgets).between(next, next, (from, to, deco) => { if (from < to && (forward ? from : to) === next) block = deco.spec.widget; });
  if (!block || (block as WidgetType) instanceof Nothing) return false;
  if ((block as WidgetType) instanceof TableWidget) return openCell(view, next, forward ? 0 : -1, 0);
  view.dispatch({ selection: { anchor: next }, scrollIntoView: true, userEvent: 'select' });
  return true;
};
const blockKeys = Prec.high(keymap.of([{ key: 'ArrowDown', run: intoBlock(true) }, { key: 'ArrowUp', run: intoBlock(false) }]));

/* ---- Inline formatting, only for the visible part of the document ---- */

function listDepth(node: SyntaxNode): number {
  let depth = -1;
  for (let p: SyntaxNode | null = node; p; p = p.parent) if (p.name === 'BulletList' || p.name === 'OrderedList') depth++;
  return Math.max(0, Math.min(depth, 8));
}

function buildInline(view: EditorView, live: boolean): DecorationSet {
  const { state } = view;
  const { doc } = state;
  const out: Range<Decoration>[] = [];
  const blocks = live ? state.field(blockWidgets, false) : undefined;
  const { noteId } = state.facet(noteContext);
  const add = (from: number, to: number, deco: Decoration) => { if (to > from) out.push(deco.range(from, to)); };
  const eachLine = (from: number, to: number, fn: (lineFrom: number, first: boolean, last: boolean) => void) => {
    const last = doc.lineAt(Math.min(to, doc.length)).number;
    for (let n = doc.lineAt(from).number, first = n; n <= last; n++) fn(doc.line(n).from, n === first, n === last);
  };
  const linkMark = (href: string, extra = ''): Decoration => {
    if (hasScheme(href)) return mark('lp-link external-link', { 'data-url': href, title: href });
    const target = href.split('#')[0]!;
    const missing = target !== '' && !getIndex().resolve(target, noteId);
    return mark(`lp-link internal-link${missing ? ' is-missing' : ''}${extra}`, { 'data-href': href });
  };
  const shownTags = new Set<number>();
  const seenLines = new Set<string>();
  const addLine = (at: number, deco: Decoration, key: string) => {
    if (seenLines.has(`${at}:${key}`)) return;
    seenLines.add(`${at}:${key}`);
    out.push(deco.range(at));
  };

  const visit = (ref: SyntaxNodeRef): boolean | void => {
    const { name, from, to } = ref;
    if (blocks && (name === 'Table' || name === 'Blockquote' || name === 'FencedCode' || name === 'BlockMath' || name === 'HTMLBlock' || name === 'Frontmatter' || name === 'Paragraph')) {
      let covered = false;
      blocks.between(from, to, (a, b) => { if (a < b && a <= from && b >= to) covered = true; });
      if (covered) return false;
    }
    const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(name);
    if (heading) {
      eachLine(from, to, (at) => addLine(at, headingLines[Number(heading[1]) - 1]!, 'h'));
      return;
    }
    const parent = ref.node.parent;
    switch (name) {
      case 'HeaderMark': {
        if (!live) return;
        const line = doc.lineAt(from);
        if (touches(state, line.from, line.to)) return;
        if (parent?.name.startsWith('ATX')) add(from === parent.from ? from : from, Math.min(to + (from === parent.from ? 1 : 0), line.to), hide);
        return;
      }
      case 'Emphasis': add(from, to, mark('lp-em')); return;
      case 'StrongEmphasis': add(from, to, mark('lp-strong')); return;
      case 'Strikethrough': add(from, to, mark('lp-strike')); return;
      case 'Highlight': add(from, to, mark('lp-mark')); return;
      case 'InlineCode': add(from, to, mark('lp-code')); return;
      case 'EmphasisMark': case 'StrikethroughMark': case 'HighlightMark':
        if (live && parent && !touches(state, parent.from, parent.to)) add(from, to, hide);
        return;
      case 'CodeMark':
        if (live && parent?.name === 'InlineCode' && !touches(state, parent.from, parent.to)) add(from, to, hide);
        return;
      case 'Escape':
        if (live && !touches(state, from, to)) add(from, from + 1, hide);
        return;
      case 'HashTag': add(from, to, mark('lp-tag', { 'data-tag': state.sliceDoc(from + 1, to) })); return;
      case 'InlineComment': add(from, to, mark('lp-comment')); return;
      case 'FootnoteRef': add(from, to, mark('lp-footnote')); return;
      case 'InlineMath': {
        if (!live || touches(state, from, to)) { add(from, to, mark('lp-source')); return false; }
        const text = state.sliceDoc(from, to);
        const display = text.startsWith('$$');
        const tex = text.slice(display ? 2 : 1, display ? -2 : -1);
        if (!text.includes('\n')) add(from, to, Decoration.replace({ widget: new MathWidget(tex, display, false) }));
        return false;
      }
      case 'WikiLink': {
        const text = state.sliceDoc(from, to);
        const link = parseWiki(text);
        if (!link) return false;
        const deco = linkMark(link.target + link.sub);
        if (!live || touches(state, from, to)) { add(from + 2, to - 2, deco); return false; }
        const bar = text.indexOf('|');
        const start = bar > 0 && link.alias ? from + bar + 1 : from + 2;
        add(from, start, hide);
        add(start, to - 2, deco);
        add(to - 2, to, hide);
        if (start === from + 2 && link.sub) {
          const hash = from + text.indexOf('#');
          add(hash, hash + 1 + (link.sub.startsWith('#^') ? 1 : 0), Decoration.replace({ widget: new TextWidget(link.target ? ' > ' : '', 'lp-link-sep') }));
        }
        return false;
      }
      case 'Embed': {
        const link = parseWiki(state.sliceDoc(from, to));
        if (!link) return false;
        if (!live || touches(state, from, to)) { add(from + 3, to - 2, linkMark(link.target + link.sub)); return false; }
        add(from, to, Decoration.replace({ widget: new EmbedWidget({ target: link.target, sub: link.sub, alias: link.alias ?? '' }, false) }));
        return false;
      }
      case 'Image': {
        const url = ref.node.getChild('URL');
        const src = url ? state.sliceDoc(url.from, url.to).replace(/^<|>$/g, '') : '';
        if (!src || !live || touches(state, from, to)) return false;
        const [, alt = '', size = ''] = /^!\[(.*?)(?:\|(\d+(?:x\d+)?))?\]\(/s.exec(state.sliceDoc(from, to)) ?? [];
        const widget = hasScheme(src) ? new RemoteImageWidget(src, alt, size) : new EmbedWidget({ target: safeDecode(src).replace(/^\.?\//, ''), sub: '', alias: size }, false);
        add(from, to, Decoration.replace({ widget }));
        return false;
      }
      case 'Link': {
        const marks = ref.node.getChildren('LinkMark');
        const url = ref.node.getChild('URL');
        if (!url || marks.length < 2) return;
        const href = state.sliceDoc(url.from, url.to).replace(/^<|>$/g, '');
        const deco = linkMark(hasScheme(href) ? href : safeDecode(href).replace(/^\.?\//, ''));
        add(marks[0]!.to, marks[1]!.from, deco);
        if (live && !touches(state, from, to)) {
          add(marks[0]!.from, marks[0]!.to, hide);
          add(marks[1]!.from, to, hide);
        }
        return;
      }
      case 'URL':
        if (parent && parent.name !== 'Link' && parent.name !== 'Image' && parent.name !== 'LinkReference') {
          const href = state.sliceDoc(from, to);
          if (/^https?:|^mailto:/i.test(href)) add(from, to, linkMark(href));
        }
        return;
      case 'HorizontalRule':
        if (live && !touches(state, from, to)) add(from, to, Decoration.replace({ widget: new RuleWidget() }));
        return;
      case 'Blockquote': {
        const callout = CALLOUT.exec(doc.lineAt(from).text);
        const kind = callout ? `lp-quote lp-callout callout-${calloutStyle(callout[1]!).color}` : 'lp-quote';
        eachLine(from, to, (at) => addLine(at, lineClass(kind), 'quote'));
        return;
      }
      case 'QuoteMark': {
        const line = doc.lineAt(from);
        if (live && !touches(state, line.from, line.to)) add(from, Math.min(to + (doc.sliceString(to, to + 1) === ' ' ? 1 : 0), line.to), hide);
        return;
      }
      case 'ListItem': {
        const depth = listDepth(ref.node);
        const line = doc.lineAt(from);
        addLine(line.from, listLines[depth]!, 'list');
        if (from > line.from && !/\S/.test(line.text.slice(0, from - line.from))) add(line.from, from, mark('lp-indent', { style: `width:calc(${depth} * var(--indent))` }));
        return;
      }
      case 'ListMark': {
        const task = parent?.getChild('Task');
        const end = Math.min(to + 1, doc.lineAt(from).to);
        const ordered = parent?.parent?.name === 'OrderedList';
        if (live && task && !touches(state, from, task.from + 3)) { add(from, end, hide); return; }
        if (live && !ordered && !task && !touches(state, from, to)) {
          add(from, to, Decoration.replace({ widget: new TextWidget('•', 'lp-bullet') }));
          return;
        }
        add(from, end, mark(ordered ? 'lp-number' : 'lp-list-mark'));
        return;
      }
      case 'Task': {
        const done = !/^\[ \]/.test(state.sliceDoc(from, from + 3));
        if (done) add(from + 3, to, mark('lp-done'));
        return;
      }
      case 'TaskMarker': {
        const markFrom = parent?.parent?.getChild('ListMark')?.from ?? from;
        if (live && !touches(state, markFrom, to)) add(from, to, Decoration.replace({ widget: new CheckboxWidget(!/\[ \]/.test(state.sliceDoc(from, to))) }));
        return;
      }
      case 'FencedCode': case 'CodeBlock': {
        eachLine(from, to, (at, first, last) => addLine(at, lineClass(`lp-codeblock${first ? ' is-first' : ''}${last ? ' is-last' : ''}`), 'code'));
        if (name === 'FencedCode' && live && !touches(state, from, to)) {
          const marks = ref.node.getChildren('CodeMark');
          const info = ref.node.getChild('CodeInfo');
          const text = ref.node.getChildren('CodeText').map((t) => state.sliceDoc(t.from, t.to)).join('\n');
          const lang = info ? state.sliceDoc(info.from, info.to).split(/\s/)[0]! : '';
          const first = doc.lineAt(from);
          add(marks[0]?.from ?? from, first.to, Decoration.replace({ widget: new CodeHeadWidget(lang, text) }));
          if (marks[1]) add(marks[1].from, marks[1].to, hide);
        }
        return;
      }
      case 'BlockMath': eachLine(from, to, (at) => addLine(at, lineClass('lp-source'), 'src')); return;
      case 'Table': eachLine(from, to, (at) => addLine(at, lineClass('lp-table-source'), 'table')); return;
      case 'Frontmatter': eachLine(from, to, (at) => addLine(at, lineClass('lp-frontmatter'), 'fm')); return;
      case 'HTMLTag': {
        if (shownTags.has(from)) return;
        const html = live ? readInlineHtml(state, ref.node) : null;
        if (!html || touches(state, from, html.closing.to)) { add(from, to, mark('lp-source')); return; }
        shownTags.add(html.closing.from);
        add(from, to, hide);
        add(to, html.closing.from, Decoration.mark({ tagName: html.tag, attributes: html.style ? { style: html.style } : undefined }));
        add(html.closing.from, html.closing.to, hide);
        return;
      }
    }
  };

  const tree = syntaxTree(state);
  for (const { from, to } of view.visibleRanges) tree.iterate({ from, to, enter: visit });
  return Decoration.set(out, true);
}

function inlinePlugin(live: boolean): Extension {
  return ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = buildInline(view, live); }
    update(u: ViewUpdate) {
      const held = u.state.field(pointerDown, false);
      const released = u.startState.field(pointerDown, false) && !held;
      const refresh = u.transactions.some((t) => t.effects.some((e) => e.is(vaultChanged)));
      const focus = u.state.field(hasFocused, false) !== u.startState.field(hasFocused, false);
      if (u.docChanged || u.viewportChanged || released || refresh || focus || (u.selectionSet && live && !held) || syntaxTree(u.state) !== syntaxTree(u.startState)) {
        this.decorations = buildInline(u.view, live);
      }
    }
  }, { decorations: (p) => p.decorations });
}

/** Opens links on click when they are rendered, and on Cmd/Ctrl-click anywhere. */
const linkClicks = (live: boolean): Extension => EditorView.domEventHandlers({
  mousedown(e, view) {
    const target = (e.target as Element).closest<HTMLElement>('[data-href], [data-url], [data-tag]');
    if (!target || !view.contentDOM.contains(target) || target.closest('.lp-block, .lp-inline-embed') || (e.button !== 0 && e.button !== 1)) return false;
    const forced = e.metaKey || e.ctrlKey || e.button === 1;
    const at = view.posAtDOM(target);
    const editing = touches(view.state, at, at + (target.textContent?.length ?? 0)) && view.hasFocus;
    if (!forced && (!live || editing)) return false;
    e.preventDefault();
    const ctx = view.state.facet(noteContext);
    if (target.dataset.href) ctx.openLink(target.dataset.href, e);
    else if (target.dataset.url) window.open(target.dataset.url, '_blank', 'noopener,noreferrer');
    else if (target.dataset.tag) ctx.openTag(target.dataset.tag);
    return true;
  },
});

/** Right-clicking a link offers to open or edit it, and leaves the cursor where it was. */
const linkMenus: Extension = ViewPlugin.define((view) => {
  const edit = (link: HTMLElement) => {
    if (!link.isConnected) return;
    view.focus();
    view.dispatch({ selection: { anchor: view.posAtDOM(link, link.childNodes.length) }, scrollIntoView: true, userEvent: 'select' });
  };
  offerLinks(view.contentDOM, { ctx: view.state.facet(noteContext), edit: view.state.readOnly ? undefined : edit });
  return {};
});

/** Without blocks, for the editor in a table cell. */
export const inlinePreview: Extension = [inlinePlugin(true), linkClicks(true), linkMenus];
export const livePreview: Extension = [blockWidgets, blockKeys, inlinePreview, tableEvents];
export const sourceStyling: Extension = [inlinePlugin(false), linkClicks(false), linkMenus];
