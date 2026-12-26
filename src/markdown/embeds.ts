/** Builds the DOM for ![[embeds]]: images, PDFs, media and other notes. Files are fetched only when they scroll into view. */
import { FileText, FileWarning, Maximize2 } from 'lucide';
import { fileUrl, isImage, isPdf, useUploads } from '../vault/attachments';
import { getIndex } from '../vault/linkIndex';
import { getSettings, useVault } from '../vault/store';
import type { Attachment, Note } from '../vault/types';
import { iconHtml } from './callouts';
import { type HydrateContext, hydrate } from './hydrate';
import { sectionRange, splitFrontmatter } from './parse';
import { mountPdf } from './pdf';
import { renderMarkdown } from './render';

export interface EmbedSpec { target: string; sub: string; alias: string }
const MAX_DEPTH = 4;

const el = (tag: string, className: string, text = ''): HTMLElement => {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
};

function whenVisible(node: Element, run: () => void): () => void {
  const io = new IntersectionObserver((items) => {
    if (items.some((i) => i.isIntersecting)) { io.disconnect(); run(); }
  }, { rootMargin: '400px 0px' });
  io.observe(node);
  return () => io.disconnect();
}

function problem(host: HTMLElement, message: string, retry?: () => void): void {
  const box = el('span', 'embed-problem');
  box.innerHTML = iconHtml(FileWarning, 16);
  box.append(el('span', '', message));
  if (retry) {
    const button = el('button', 'text-button', 'Try again');
    button.addEventListener('click', (e) => { e.stopPropagation(); retry(); });
    box.append(button);
  }
  host.replaceChildren(box);
}

/** Fills `host` and keeps it current while uploads finish or the target appears. Returns a cleanup function. */
export function mountEmbed(host: HTMLElement, spec: EmbedSpec, ctx: HydrateContext): () => void {
  let state = '';
  let clean = () => {};
  const update = () => {
    const entry = spec.target ? getIndex().resolve(spec.target, ctx.noteId) : getIndex().notes.find((n) => n.id === ctx.noteId);
    const upload = entry ? undefined : useUploads.getState().uploads.get(spec.target.toLowerCase());
    const next = entry ? `${entry.id}:${entry.kind === 'note' ? entry.body : ''}` : upload ? `up:${upload.error ?? ''}` : 'missing';
    if (upload && state === next) {
      const bar = host.querySelector<HTMLElement>('.upload-bar > i');
      if (bar) bar.style.width = `${Math.round(upload.progress * 100)}%`;
      return;
    }
    if (state === next) return;
    state = next;
    clean();
    clean = () => {};
    host.className = 'embed';
    host.replaceChildren();
    if (entry?.kind === 'file') clean = mountFile(host, entry, spec, ctx);
    else if (entry?.kind === 'note') clean = mountNote(host, entry, spec, ctx);
    else if (upload) {
      host.classList.add('embed-image');
      if (upload.error) problem(host, upload.error, upload.retry);
      else {
        const isPicture = /\.(png|jpe?g|webp|gif|svg|avif|bmp)$/i.test(upload.name);
        if (isPicture) {
          const img = document.createElement('img');
          img.src = upload.url;
          img.alt = upload.name;
          size(img, spec.alias);
          host.append(img);
        } else host.append(el('span', 'embed-name', `Uploading ${upload.name}`));
        const bar = el('span', 'upload-bar');
        bar.append(document.createElement('i'));
        host.append(bar);
      }
    } else {
      host.classList.add('embed-missing');
      problem(host, `"${spec.target || spec.sub}" was not found`);
    }
  };
  update();
  const stops = [useVault.subscribe((s, p) => { if (s.entries !== p.entries) update(); }), useUploads.subscribe(update)];
  return () => { for (const stop of stops) stop(); clean(); };
}

function size(img: HTMLElement, alias: string): boolean {
  const m = /^(\d+)(?:x(\d+))?$/.exec(alias.trim());
  if (!m) return false;
  img.style.width = `${m[1]}px`;
  if (m[2]) img.style.height = `${m[2]}px`;
  return true;
}

function mountFile(host: HTMLElement, file: Attachment, spec: EmbedSpec, ctx: HydrateContext): () => void {
  if (isImage(file.mime)) {
    host.classList.add('embed-image');
    const img = document.createElement('img');
    img.alt = /^\d+(x\d+)?$/.test(spec.alias) || !spec.alias ? file.name : spec.alias;
    const sized = size(img, spec.alias);
    if (file.width && file.height) {
      // Reserve the space up front so text does not jump when the picture arrives.
      img.width = file.width;
      img.height = file.height;
      if (!sized || !img.style.height) img.style.aspectRatio = `${file.width} / ${file.height}`;
    }
    img.className = 'is-loading';
    img.addEventListener('click', () => ctx.onImage?.(file.id));
    host.append(img);
    const load = () => fileUrl(file.id).then((url) => { img.src = url; img.classList.remove('is-loading'); }, (err: Error) => problem(host, `${file.name}: ${err.message}`, () => { host.replaceChildren(img); load(); }));
    return whenVisible(img, () => void load());
  }
  if (isPdf(file.mime)) {
    host.classList.add('embed-pdf');
    const head = el('span', 'embed-head');
    head.innerHTML = iconHtml(FileText, 16);
    const info = el('span', 'embed-info');
    const open = el('button', 'icon-button');
    open.title = 'Open in a tab';
    open.setAttribute('aria-label', `Open ${file.name} in a tab`);
    open.innerHTML = iconHtml(Maximize2, 15);
    open.addEventListener('click', (e) => { e.stopPropagation(); ctx.openLink(spec.target, e); });
    head.append(el('span', 'embed-name', file.name), info, open);
    const pages = el('div', 'pdf-pages');
    pages.append(el('div', 'pdf-page is-loading'));
    host.append(head, pages);
    let stop = () => {};
    let gone = false;
    const load = () => mountPdf(pages, file.id, (n) => { info.textContent = n === 1 ? '1 page' : `${n} pages`; }).then(
      (fn) => { if (gone) fn(); else stop = fn; },
      (err: Error) => problem(pages, err.message, () => void load()),
    );
    const cancel = whenVisible(pages, () => void load());
    return () => { gone = true; cancel(); stop(); };
  }
  const media = file.mime.startsWith('audio/') ? 'audio' : file.mime.startsWith('video/') ? 'video' : null;
  if (media) {
    host.classList.add(`embed-${media}`);
    const player = document.createElement(media);
    player.controls = true;
    host.append(player);
    return whenVisible(player, () => void fileUrl(file.id).then((url) => { player.src = url; }, (err: Error) => problem(host, err.message)));
  }
  host.classList.add('embed-file');
  const link = el('a', 'internal-link', file.name);
  link.dataset.href = spec.target;
  link.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); ctx.openLink(spec.target, e); });
  host.append(link);
  return () => {};
}

function mountNote(host: HTMLElement, note: Note, spec: EmbedSpec, ctx: HydrateContext): () => void {
  host.classList.add('embed-note');
  const trail = ctx.trail ?? [ctx.noteId];
  if ((note.id === ctx.noteId && !spec.sub) || trail.filter((id) => id === note.id).length > 1 || trail.length > MAX_DEPTH) {
    problem(host, `"${note.name}" is already shown above`);
    return () => {};
  }
  const range = spec.sub ? sectionRange(note.body, getIndex().parsed.get(note.id)!, spec.sub) : { from: splitFrontmatter(note.body)?.to ?? 0, to: note.body.length };
  const title = el('a', 'embed-title', spec.alias || note.name + (spec.sub ? ` > ${spec.sub.replace(/^#\^?/, '')}` : ''));
  title.dataset.href = (spec.target || note.name) + spec.sub;
  title.setAttribute('role', 'link');
  title.tabIndex = 0;
  title.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); ctx.openLink((spec.target || note.name) + spec.sub, e); });
  const body = el('div', 'markdown');
  host.append(title, body);
  if (!range) {
    problem(body, `"${spec.sub.replace(/^#\^?/, '')}" was not found in "${note.name}"`);
    return () => {};
  }
  body.innerHTML = renderMarkdown(note.body.slice(range.from, range.to), getSettings());
  const lineOffset = note.body.slice(0, range.from).split('\n').length - 1;
  return hydrate(body, { ...ctx, noteId: note.id, trail: [...trail, note.id], onTask: ctx.onEmbedTask ? (line) => ctx.onEmbedTask!(note.id, line + lineOffset) : undefined });
}
