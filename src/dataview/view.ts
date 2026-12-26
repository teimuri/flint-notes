/** Draws a data view and keeps it current while the vault changes. */
import { type HydrateContext, hydrate } from '../markdown/hydrate';
import { renderMarkdown } from '../markdown/render';
import { getIndex } from '../vault/linkIndex';
import { getSettings, useVault } from '../vault/store';
import type { Note } from '../vault/types';
import { type DataView, notesNaming, previewOf } from './query';
import './dataview.css';

/** Notes inside notes inside notes: a preview can embed a note that has a view of its own. */
const MAX_DEPTH = 4;

export function mountView(host: HTMLElement, view: DataView, ctx: HydrateContext): () => void {
  const trail = ctx.trail ?? [ctx.noteId];
  let stops: (() => void)[] = [];
  let shown: string | null = null;
  const clean = () => { for (const stop of stops) stop(); stops = []; };

  const entry = (note: Note, preview: string): HTMLElement => {
    const box = document.createElement('article');
    const title = document.createElement('a');
    title.className = 'internal-link data-view-title';
    title.textContent = note.name;
    title.dataset.href = getIndex().linkText(note);
    title.setAttribute('role', 'link');
    title.tabIndex = 0;
    const open = (e: Event) => { e.preventDefault(); e.stopPropagation(); ctx.openLink(getIndex().linkText(note), e as MouseEvent); };
    title.addEventListener('click', open);
    title.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(e); });
    const text = document.createElement('div');
    text.className = 'markdown';
    if (preview) {
      text.innerHTML = renderMarkdown(preview, getSettings());
      stops.push(hydrate(text, { ...ctx, noteId: note.id, trail: [...trail, note.id], onTask: undefined }));
    } else { text.classList.add('is-empty'); text.textContent = 'No text yet'; }
    box.append(title, text);
    return box;
  };
  const update = () => {
    const notes = trail.length > MAX_DEPTH ? [] : notesNaming(ctx.noteId, view.property);
    const previews = notes.map((n) => previewOf(n.body, view.lines, view.lists));
    const next = JSON.stringify(notes.map((n, i) => [n.id, n.name, previews[i]]));
    if (next === shown) return;
    shown = next;
    clean();
    host.className = 'data-view';
    host.replaceChildren(...notes.map((n, i) => entry(n, previews[i]!)));
    if (!notes.length) {
      const hint = document.createElement('p');
      hint.className = 'data-view-empty';
      hint.textContent = view.property === null ? 'Notes that link to this one appear here.' : `Notes with this one under "${view.property}" appear here.`;
      host.append(hint);
    }
  };
  update();
  const stop = useVault.subscribe((s, p) => { if (s.entries !== p.entries) update(); });
  return () => { stop(); clean(); };
}
