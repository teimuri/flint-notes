/** Brings sanitized HTML to life: links, checkboxes, embeds, math, diagrams, highlighted code. */
import { Check, Copy } from 'lucide';
import { readView } from '../dataview/query';
import { mountView } from '../dataview/view';
import { sizeColumns } from '../tables/layout';
import { offerLinks } from '../ui/linkMenu';
import { useUploads } from '../vault/attachments';
import { getIndex } from '../vault/linkIndex';
import { useVault } from '../vault/store';
import { iconHtml } from './callouts';
import { mountEmbed } from './embeds';
import { highlightInto, renderMath, renderMermaid } from './lazy';

export interface HydrateContext {
  noteId: string;
  openLink: (href: string, event: MouseEvent) => void;
  openTag: (tag: string) => void;
  /** Toggles the task on this 0-based source line. Checkboxes are read-only without it. */
  onTask?: (line: number) => void;
  onEmbedTask?: (noteId: string, line: number) => void;
  onImage?: (fileId: string) => void;
  /** Notes already being shown, outermost first, to stop embeds from nesting forever. */
  trail?: string[];
}

export function hydrate(root: HTMLElement, ctx: HydrateContext): () => void {
  const stops: (() => void)[] = [];
  /** Embedded notes and the previews in data views are hydrated separately with their own context. */
  const own = (node: Element) => {
    const inner = node.closest('.embed-note > .markdown, .data-view .markdown');
    return !inner || inner === root || !root.contains(inner);
  };

  const onClick = (e: MouseEvent) => {
    const target = e.target as Element;
    if (!own(target)) return;
    const link = target.closest<HTMLElement>('a[data-href]');
    if (link) {
      e.preventDefault();
      ctx.openLink(link.dataset.href!, e);
      return;
    }
    const tag = target.closest<HTMLElement>('a[data-tag]');
    if (tag) {
      e.preventDefault();
      ctx.openTag(tag.dataset.tag!);
      return;
    }
    const jump = target.closest<HTMLAnchorElement>('a[href^="#fn"]');
    if (jump) {
      e.preventDefault();
      root.querySelector(`[id="${CSS.escape(jump.getAttribute('href')!.slice(1))}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return;
    }
    const remote = target.closest<HTMLImageElement>('img[data-remote]');
    if (remote) { remote.src = remote.dataset.remote!; delete remote.dataset.remote; return; }
    if (target instanceof HTMLInputElement && target.dataset.taskLine !== undefined) {
      if (ctx.onTask) ctx.onTask(Number(target.dataset.taskLine));
      else e.preventDefault();
    }
  };
  offerLinks(root, { ctx });
  root.addEventListener('click', onClick);
  stops.push(() => root.removeEventListener('click', onClick));

  const markLinks = () => {
    const index = getIndex();
    for (const a of root.querySelectorAll<HTMLElement>('a[data-href]')) {
      if (!own(a)) continue;
      const target = a.dataset.href!.split('#')[0]!;
      a.classList.toggle('is-missing', target !== '' && !index.resolve(target, ctx.noteId));
    }
  };
  markLinks();
  if (root.querySelector('a[data-href]')) stops.push(useVault.subscribe((s, p) => { if (s.entries !== p.entries) markLinks(); }));

  for (const box of root.querySelectorAll<HTMLInputElement>('input')) {
    box.type = 'checkbox';
    if (!ctx.onTask || box.dataset.taskLine === undefined) box.disabled = true;
    else box.setAttribute('aria-label', box.closest('li')?.textContent?.trim().slice(0, 80) || 'Task');
  }
  for (const table of root.querySelectorAll<HTMLTableElement>('.table-wrap > table')) sizeColumns(table);
  for (const img of root.querySelectorAll<HTMLImageElement>('img[data-remote]')) {
    img.alt = `${img.alt || 'Image'} (from the web, click to load)`;
  }
  // Sources are read from the text, because the sanitizer drops attributes that contain "-->".
  for (const node of root.querySelectorAll<HTMLElement>('.math')) void renderMath(node, node.textContent ?? '', node.classList.contains('math-display')).catch(() => {});
  for (const node of root.querySelectorAll<HTMLElement>('.mermaid-block')) void drawDiagram(node, node.textContent ?? '');
  for (const block of root.querySelectorAll<HTMLElement>('.code-block')) {
    const code = block.querySelector<HTMLElement>('code')!;
    const text = code.textContent ?? '';
    void highlightInto(code, block.dataset.lang ?? '').catch(() => {});
    block.append(copyButton(() => text, block.dataset.lang));
  }
  // Last, so the passes above never touch what the embeds add.
  for (const host of root.querySelectorAll<HTMLElement>('.embed[data-embed]')) {
    const { embed = '', sub = '', alias = '' } = host.dataset;
    if (host.parentElement?.tagName === 'P' && host.parentElement.childNodes.length === 1) host.parentElement.classList.add('is-embed');
    stops.push(mountEmbed(host, { target: embed, sub, alias }, ctx));
  }
  for (const host of root.querySelectorAll<HTMLElement>('.data-view[data-lang]')) {
    const view = readView(host.dataset.lang!, host.textContent ?? '');
    if (view) stops.push(mountView(host, view, ctx));
  }
  return () => { for (const stop of stops) stop(); };
}

/** Diagrams have their colours drawn in, so they are drawn again when the theme or the accent colour changes. */
const diagrams = new WeakMap<Element, string>();
if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
  new MutationObserver(() => {
    for (const node of document.querySelectorAll<HTMLElement>('.mermaid-block')) { const source = diagrams.get(node); if (source !== undefined) void drawDiagram(node, source); }
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });
}

export async function drawDiagram(node: HTMLElement, source: string): Promise<void> {
  diagrams.set(node, source);
  try {
    node.innerHTML = await renderMermaid(source);
    node.classList.remove('has-error');
  } catch (err) {
    node.classList.add('has-error');
    node.textContent = `This diagram has a mistake: ${(err instanceof Error ? err.message : String(err)).split('\n').slice(0, 4).join('\n')}`;
  }
}

export function copyButton(text: () => string, label = ''): HTMLElement {
  const button = document.createElement('button');
  button.className = 'code-copy';
  button.title = 'Copy code';
  button.setAttribute('aria-label', 'Copy code');
  const idle = `<span>${label.replace(/[&<>"]/g, '')}</span>${iconHtml(Copy, 14)}`;
  button.innerHTML = idle;
  button.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
  button.addEventListener('click', (e) => {
    e.stopPropagation();
    void navigator.clipboard.writeText(text()).then(() => {
      button.innerHTML = `<span>Copied</span>${iconHtml(Check, 14)}`;
      setTimeout(() => { button.innerHTML = idle; }, 1500);
    });
  });
  return button;
}

/** True while any attachment is still on its way to the server. Failed uploads do not count. */
export const uploadsRunning = (): boolean => [...useUploads.getState().uploads.values()].some((u) => !u.error);
