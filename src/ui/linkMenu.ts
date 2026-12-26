/**
 * Right-clicking a link, wherever it is drawn: in the text, a table, an embed, a data view or Reading View. This is decided here for the whole
 * window, when the button goes down, because the text would otherwise move the cursor into the link and show its source, and a table would
 * open its own menu.
 */
import type { HydrateContext } from '../markdown/hydrate';
import { getIndex } from '../vault/linkIndex';
import { type MenuItem, copyText, showMenu } from './ui';

const LINK = '[data-url], [data-href], a.external-link[href]';
/** Where Ctrl+click is a right-click. */
const mac = /Mac/.test(navigator.platform);

export interface LinkPlace {
  ctx: Pick<HydrateContext, 'noteId' | 'openLink'>;
  /** Shows the link's source with the cursor in it. */
  edit?: (link: HTMLElement, e: MouseEvent) => void;
  /** Whether the right-click is about something else here, such as chosen table cells. */
  skip?: (link: HTMLElement) => boolean;
}
const places = new WeakMap<Element, LinkPlace>();
/** Links below this element get a menu. The innermost place counts, so an embedded note resolves its own links. */
export const offerLinks = (root: Element, place: LinkPlace): void => { places.set(root, place); };

function placeOf(link: Element): LinkPlace | undefined {
  for (let node: Element | null = link; node; node = node.parentElement) { const place = places.get(node); if (place) return place; }
  return undefined;
}

export function linkItems(link: { url?: string; href?: string }, ctx: LinkPlace['ctx'], edit?: () => void): MenuItem[] {
  const { url, href = '' } = link;
  const last: MenuItem[] = edit ? [{ label: 'Edit link', run: edit }] : [];
  if (url !== undefined) {
    const mail = /^mailto:/i.test(url);
    return [
      { label: mail ? 'Write an email' : 'Open link', run: () => { window.open(url, '_blank', 'noopener,noreferrer'); } },
      { label: mail ? 'Copy address' : 'Copy link', run: () => copyText(mail ? decodeURI(url.slice(7)) : url, mail ? 'Address' : 'Link') }, ...last,
    ];
  }
  const open = (keys: MouseEventInit) => () => ctx.openLink(href, new MouseEvent('click', keys));
  const target = href.split('#')[0]!;
  const copy: MenuItem = { label: 'Copy link', run: () => copyText(`[[${href}]]`, 'Link') };
  if (target && !getIndex().resolve(target, ctx.noteId)) return [{ label: 'Create this note', run: open({}) }, copy, ...last];
  return [{ label: 'Open link', run: open({}) }, { label: 'Open in new tab', run: open({ metaKey: true }) }, { label: 'Open to the right', run: open({ metaKey: true, altKey: true }) }, copy, ...last];
}

let pressed: { link: HTMLElement; place: LinkPlace } | null = null;
function pressedOn(e: MouseEvent): typeof pressed {
  if (e.button !== 2 && !(mac && e.button === 0 && e.ctrlKey)) return null;
  const link = (e.target as Element | null)?.closest?.<HTMLElement>(LINK);
  const place = link && placeOf(link);
  if (!place || place.skip?.(link)) return null;
  // On selected text, the usual menu with Copy and spelling is meant.
  const selection = getSelection();
  return selection && !selection.isCollapsed && selection.containsNode(link, true) ? null : { link, place };
}

window.addEventListener('mousedown', (e) => { pressed = pressedOn(e); if (pressed) e.preventDefault(); }, true);
// Browsers select the link's text next, which would show its source.
window.addEventListener('selectstart', (e) => { if (pressed) { e.preventDefault(); e.stopPropagation(); } }, true);
window.addEventListener('contextmenu', (e) => {
  if (!pressed) return;
  const { link, place } = pressed;
  pressed = null;
  e.preventDefault();
  e.stopPropagation();
  const { url, href } = link.dataset;
  const { edit } = place;
  showMenu(e, linkItems(href === undefined ? { url: url ?? link.getAttribute('href')! } : { href }, place.ctx, edit && (() => edit(link, e))));
}, true);
