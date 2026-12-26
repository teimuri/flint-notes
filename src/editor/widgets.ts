import { type EditorState, type Extension } from '@codemirror/state';
import { EditorView, WidgetType } from '@codemirror/view';
import { CodeXml } from 'lucide';
import { iconHtml } from '../markdown/callouts';
import { type EmbedSpec, mountEmbed } from '../markdown/embeds';
import { copyButton, drawDiagram, hydrate } from '../markdown/hydrate';
import { renderMath } from '../markdown/lazy';
import { renderMarkdown, sanitize } from '../markdown/render';
import { getSettings } from '../vault/store';
import { noteContext } from './context';

const cleanups = new WeakMap<HTMLElement, () => void>();

abstract class Widget extends WidgetType {
  destroy(dom: HTMLElement): void { cleanups.get(dom)?.(); cleanups.delete(dom); }
}

/** Puts the cursor into the source behind a rendered block. */
function editAt(view: EditorView, dom: HTMLElement, offset: number): void {
  const pos = Math.min(view.posAtDOM(dom) + offset, view.state.doc.length);
  view.dispatch({ selection: { anchor: pos }, userEvent: 'select.pointer' });
  view.focus();
}

const interactive = 'a, button, input, summary, audio, video, .pdf-pages, .task-box';

export class TextWidget extends Widget {
  constructor(readonly text: string, readonly className: string) { super(); }
  eq(o: TextWidget) { return o.text === this.text && o.className === this.className; }
  toDOM() { const s = document.createElement('span'); s.className = this.className; s.textContent = this.text; return s; }
}

export class RuleWidget extends Widget {
  eq() { return true; }
  toDOM() { const s = document.createElement('span'); s.className = 'lp-rule'; return s; }
}

export class CheckboxWidget extends Widget {
  constructor(readonly checked: boolean) { super(); }
  eq(o: CheckboxWidget) { return o.checked === this.checked; }
  toDOM(view: EditorView) {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'task-box';
    box.checked = this.checked;
    box.setAttribute('aria-label', 'Task');
    box.addEventListener('mousedown', (e) => e.preventDefault());
    box.addEventListener('click', (e) => {
      e.preventDefault();
      const line = view.state.doc.lineAt(view.posAtDOM(box));
      const change = toggleTaskOnLine(view.state, line.number);
      if (change) view.dispatch({ changes: change, userEvent: 'input.task' });
    });
    return box;
  }
  ignoreEvent() { return true; }
}

export function toggleTaskOnLine(state: EditorState, lineNumber: number): { from: number; to: number; insert: string } | null {
  if (lineNumber < 1 || lineNumber > state.doc.lines) return null;
  const line = state.doc.line(lineNumber);
  const m = /^([\s>]*(?:[-*+]|\d+[.)])\s+\[)(.)\]/.exec(line.text);
  if (!m) return null;
  const at = line.from + m[1]!.length;
  return { from: at, to: at + 1, insert: m[2] === ' ' ? 'x' : ' ' };
}

export class CodeHeadWidget extends Widget {
  constructor(readonly lang: string, readonly code: string) { super(); }
  eq(o: CodeHeadWidget) { return o.lang === this.lang && o.code === this.code; }
  toDOM() { return copyButton(() => this.code, this.lang); }
  ignoreEvent() { return true; }
}

export class MathWidget extends Widget {
  constructor(readonly tex: string, readonly display: boolean, readonly block: boolean) { super(); }
  eq(o: MathWidget) { return o.tex === this.tex && o.display === this.display && o.block === this.block; }
  toDOM(view: EditorView) {
    const node: HTMLElement = document.createElement(this.block ? 'div' : 'span');
    node.className = `lp-math${this.block ? ' lp-block math-display' : ''}`;
    node.textContent = this.tex;
    void renderMath(node, this.tex, this.display).then(() => view.requestMeasure(), () => {});
    node.addEventListener('mousedown', (e) => { if (e.button === 0) { e.preventDefault(); editAt(view, node, this.display ? 2 : 1); } });
    return node;
  }
  ignoreEvent() { return true; }
}

export class DiagramWidget extends Widget {
  constructor(readonly source: string, readonly preview: boolean) { super(); }
  eq(o: DiagramWidget) { return o.source === this.source && o.preview === this.preview; }
  toDOM(view: EditorView) {
    const node = document.createElement('div');
    node.className = 'lp-block mermaid-block';
    void drawDiagram(node, this.source).then(() => view.requestMeasure());
    if (!this.preview) node.addEventListener('mousedown', (e) => { if (e.button === 0) { e.preventDefault(); editAt(view, node, 11); } });
    return node;
  }
  ignoreEvent() { return true; }
  get estimatedHeight() { return 240; }
}

/** A table, callout, HTML block or data view, drawn with the same renderer as Reading Mode. */
export class RenderedWidget extends Widget {
  constructor(readonly source: string, readonly kind: 'table' | 'callout' | 'html' | 'view', /** Drawn below its source while that is edited. */ readonly preview = false) { super(); }
  eq(o: RenderedWidget) { return o.source === this.source && o.kind === this.kind && o.preview === this.preview; }
  toDOM(view: EditorView) {
    const node = document.createElement('div');
    node.className = `lp-block lp-${this.kind} markdown`;
    const settings = getSettings();
    node.innerHTML = this.kind === 'html' ? sanitize(this.source, settings.loadRemoteImages) : renderMarkdown(this.source, settings);
    const ctx = view.state.facet(noteContext);
    const stop = hydrate(node, {
      ...ctx,
      onTask: (line) => {
        const base = view.state.doc.lineAt(view.posAtDOM(node)).number;
        const change = toggleTaskOnLine(view.state, base + line);
        if (change) view.dispatch({ changes: change, userEvent: 'input.task' });
      },
    });
    const resize = new ResizeObserver(() => view.requestMeasure());
    resize.observe(node);
    cleanups.set(node, () => { stop(); resize.disconnect(); });
    node.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || (e.target as Element).closest(interactive)) return;
      e.preventDefault();
      if (this.preview) return;
      editAt(view, node, this.kind === 'view' ? this.codeOffset() : this.kind === 'table' ? this.cellOffset(e.target as Element) : this.lineOffset(e.target as Element));
    });
    if (this.kind === 'view' && !this.preview) node.append(this.editButton(view, node));
    return node;
  }
  /** Shows that there is code behind a data view. Clicking the view beside its links opens it too. */
  private editButton(view: EditorView, node: HTMLElement): HTMLElement {
    const button = document.createElement('button');
    button.className = 'lp-edit-code';
    button.title = 'Edit the code of this list';
    button.setAttribute('aria-label', button.title);
    button.innerHTML = iconHtml(CodeXml, 15);
    button.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
    button.addEventListener('click', (e) => { e.stopPropagation(); editAt(view, node, this.codeOffset()); });
    return button;
  }
  /** The first line of code, after the line that names the language. */
  private codeOffset(): number { return Math.min(this.source.indexOf('\n') + 1, this.source.length); }
  /** Source position of a clicked cell, so editing starts where the user pointed. */
  private cellOffset(target: Element): number {
    const cell = target.closest('td, th') as HTMLTableCellElement | null;
    const row = cell?.closest('tr');
    if (!cell || !row) return 0;
    const rowIndex = [...row.closest('table')!.querySelectorAll('tr')].indexOf(row);
    const lines = this.source.split('\n');
    const lineIndex = rowIndex === 0 ? 0 : rowIndex + 1;
    const text = lines[lineIndex] ?? '';
    const bars = [...text.matchAll(/(?<!\\)\|/g)].map((m) => m.index);
    const start = text.trimStart().startsWith('|') ? (bars[cell.cellIndex] ?? 0) + 1 : cell.cellIndex ? (bars[cell.cellIndex - 1] ?? 0) + 1 : 0;
    const end = bars.find((b) => b >= start) ?? text.length;
    const content = text.slice(start, end);
    return lines.slice(0, lineIndex).reduce((n, l) => n + l.length + 1, 0) + start + (content.trimEnd().length || Math.min(1, content.length));
  }
  private lineOffset(target: Element): number {
    const line = Number(target.closest<HTMLElement>('[data-line]')?.dataset.line ?? 0);
    const lines = this.source.split('\n');
    return lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0) + (lines[line]?.length ?? 0);
  }
  ignoreEvent() { return true; }
  get estimatedHeight() { return this.kind === 'view' ? 160 : this.source.split('\n').length * 30; }
}

export class EmbedWidget extends Widget {
  constructor(readonly spec: EmbedSpec, readonly block: boolean, readonly preview = false) { super(); }
  eq(o: EmbedWidget) { return o.block === this.block && o.preview === this.preview && o.spec.target === this.spec.target && o.spec.sub === this.spec.sub && o.spec.alias === this.spec.alias; }
  toDOM(view: EditorView) {
    const outer: HTMLElement = document.createElement(this.block ? 'div' : 'span');
    outer.className = this.block ? 'lp-block lp-embed' : 'lp-inline-embed';
    const host = document.createElement(this.block ? 'div' : 'span');
    outer.append(host);
    const stop = mountEmbed(host, this.spec, { ...view.state.facet(noteContext), onImage: undefined });
    const resize = new ResizeObserver(() => view.requestMeasure());
    resize.observe(outer);
    cleanups.set(outer, () => { stop(); resize.disconnect(); });
    if (!this.preview) {
      outer.addEventListener('mousedown', (e) => {
        if (e.button !== 0 || (e.target as Element).closest(`${interactive}, .embed-note .markdown`)) return;
        e.preventDefault();
        editAt(view, outer, 3);
      });
    }
    return outer;
  }
  ignoreEvent() { return true; }
}

export class RemoteImageWidget extends Widget {
  constructor(readonly src: string, readonly alt: string, readonly size: string) { super(); }
  eq(o: RemoteImageWidget) { return o.src === this.src && o.alt === this.alt && o.size === this.size; }
  toDOM(view: EditorView) {
    const outer = document.createElement('span');
    outer.className = 'lp-inline-embed markdown';
    outer.innerHTML = renderMarkdown(`![${this.alt.replace(/[[\]]/g, '')}${this.size ? `|${this.size}` : ''}](<${this.src.replace(/[<>]/g, '')}>)`, getSettings());
    cleanups.set(outer, hydrate(outer, view.state.facet(noteContext)));
    outer.querySelector('img')?.addEventListener('load', () => view.requestMeasure());
    return outer;
  }
  ignoreEvent() { return true; }
}

export const widgetStyles: Extension = EditorView.baseTheme({ '.lp-block': { display: 'block' } });
