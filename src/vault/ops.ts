/** Everything that changes the vault's structure: create, rename, move, Trash, daily notes, templates. */
import { formatDate } from '../lib/dates';
import { mergeFrontmatter } from '../markdown/properties';
import { splitFrontmatter } from '../markdown/parse';
import { type ResolvedLink, type VaultIndex, getIndex } from './linkIndex';
import { getEntry, getSettings, putItems, updateSettings } from './store';
import type { Attachment, Entry, Folder, Note } from './types';

const FORBIDDEN = /[\\/:*?"<>|#^[\]\u0000-\u001f]/g;

/** Makes a name safe for both WikiLinks and exported files. */
export function cleanName(name: string): string {
  return name.replace(FORBIDDEN, ' ').replace(/\s+/g, ' ').replace(/^\.+|[. ]+$/g, '').trim().slice(0, 200);
}
export const isValidName = (name: string): boolean => name.trim() !== '' && cleanName(name) === name.trim();

function taken(folder: string | null, name: string, kind: Entry['kind'], exceptId?: string): boolean {
  const wanted = name.toLowerCase();
  return (getIndex().children.get(folder) ?? []).some((e) => e.id !== exceptId && e.kind === kind && e.name.toLowerCase() === wanted);
}

export function uniqueName(folder: string | null, name: string, kind: Entry['kind'], exceptId?: string): string {
  if (!taken(folder, name, kind, exceptId)) return name;
  const dot = kind === 'file' ? name.lastIndexOf('.') : -1;
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let i = 1; ; i++) if (!taken(folder, `${stem} ${i}${ext}`, kind, exceptId)) return `${stem} ${i}${ext}`;
}

export function createNote(o: { name?: string; folder?: string | null; body?: string; created?: number; modified?: number } = {}): Note {
  const folder = o.folder ?? null;
  const now = Date.now();
  const note: Note = {
    kind: 'note', id: crypto.randomUUID(), rev: 0, trashedAt: null, folder,
    name: uniqueName(folder, cleanName(o.name ?? '') || 'Untitled', 'note'),
    body: (o.body ?? '').replace(/\r\n?/g, '\n'), created: o.created ?? now, modified: o.modified ?? now,
  };
  putItems([note], 'local');
  return note;
}

export function createFolder(name: string, parent: string | null): Folder {
  const folder: Folder = { kind: 'folder', id: crypto.randomUUID(), rev: 0, trashedAt: null, folder: parent, name: uniqueName(parent, cleanName(name) || 'New folder', 'folder') };
  putItems([folder], 'local');
  return folder;
}

/** Returns the folder at `path`, creating any missing levels. An empty path is the top level. */
export function ensureFolder(path: string): string | null {
  let parent: string | null = null;
  for (const part of path.split('/').map(cleanName).filter(Boolean)) {
    const found: Entry | undefined = (getIndex().children.get(parent) ?? []).find((e) => e.kind === 'folder' && e.name.toLowerCase() === part.toLowerCase());
    parent = found ? found.id : createFolder(part, parent).id;
  }
  return parent;
}

/** Creates the note a dangling link points to. Paths in the link create folders. */
export function createFromLink(target: string, fromId?: string): Note {
  const clean = target.replace(/\.md$/i, '');
  const slash = clean.lastIndexOf('/');
  const folder = slash >= 0 ? ensureFolder(clean.slice(0, slash)) : fromId ? (getIndex().parent.get(fromId) ?? null) : null;
  return createNote({ name: clean.slice(slash + 1), folder });
}

export function setBody(id: string, body: string): void {
  const note = getEntry(id);
  if (note?.kind !== 'note' || note.body === body) return;
  putItems([{ ...note, body, modified: Date.now() }], 'local');
}

const encodePath = (path: string) => path.split('/').map((p) => encodeURIComponent(p).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29'))).join('/');

function rewriteLink(link: ResolvedLink, original: string, text: string, isNote: boolean): string {
  const bang = link.embed ? '!' : '';
  if (link.type === 'md') {
    const label = original.slice(original.indexOf('[') + 1, original.lastIndexOf(']('));
    const title = /\s+"[^"\n]*"(?=\s*\)$)/.exec(original)?.[0] ?? '';
    return `${bang}[${label}](${encodePath(text)}${isNote ? '.md' : ''}${link.sub ? `#${encodeURIComponent(link.sub.slice(1))}` : ''}${title})`;
  }
  // Keep the table-safe "\|" separator if that is how the link was written.
  const separator = /\\\|/.test(original) ? '\\|' : '|';
  return `${bang}[[${text}${link.sub}${link.alias !== null ? separator + link.alias : ''}]]`;
}

/**
 * Applies a rename or move, then repairs every link that would no longer reach the same note or file.
 * Comparing link targets before and after covers renames, folder moves and names that become ambiguous.
 */
function changeWithLinks(changes: Entry[]): number {
  const before = getIndex();
  putItems(changes, 'local');
  if (!getSettings().updateLinks) return 0;
  const after = getIndex();
  const edits: Note[] = [];
  let count = 0;
  for (const note of after.notes) {
    const links = before.out.get(note.id);
    if (!links?.length) continue;
    let body = note.body;
    // Work backwards so earlier offsets stay valid.
    for (let i = links.length - 1; i >= 0; i--) {
      const link = links[i]!;
      if (!link.to_ || !link.target) continue;
      const target = getEntry(link.to_);
      if (!target || target.kind === 'folder' || target.trashedAt !== null) continue;
      if (after.resolve(link.target, note.id)?.id === link.to_) continue;
      body = body.slice(0, link.from) + rewriteLink(link, body.slice(link.from, link.to), after.linkText(target), target.kind === 'note') + body.slice(link.to);
      count++;
    }
    if (body !== note.body) edits.push({ ...note, body, modified: Date.now() });
  }
  putItems(edits, 'local');
  return count;
}

/** Renames an item and updates links to it. Returns how many links changed. */
export function renameEntry(id: string, name: string): number {
  const entry = getEntry(id);
  const clean = cleanName(name);
  if (!entry || !clean || clean === entry.name) return 0;
  return changeWithLinks([{ ...entry, name: uniqueName(getIndex().parent.get(id) ?? null, clean, entry.kind, id) }]);
}

export function canMove(id: string, folder: string | null): boolean {
  const entry = getEntry(id);
  if (!entry || entry.id === folder) return false;
  return !(entry.kind === 'folder' && folder && getIndex().isInside(folder, id));
}

export function moveEntry(id: string, folder: string | null): number {
  const entry = getEntry(id);
  if (!entry || !canMove(id, folder) || (getIndex().parent.get(id) ?? null) === folder) return 0;
  return changeWithLinks([{ ...entry, folder, name: uniqueName(folder, entry.name, entry.kind, id) }]);
}

export function duplicateNote(id: string): Note | null {
  const note = getEntry(id);
  return note?.kind === 'note' ? createNote({ name: note.name, folder: getIndex().parent.get(id) ?? null, body: note.body }) : null;
}

export function descendants(index: VaultIndex, id: string): Entry[] {
  const out: Entry[] = [];
  for (const child of index.children.get(id) ?? []) {
    out.push(child);
    if (child.kind === 'folder') out.push(...descendants(index, child.id));
  }
  return out;
}

/** Moves an item, and everything inside it, to the Trash. */
export function trashEntry(id: string): string[] {
  const entry = getEntry(id);
  if (!entry) return [];
  const now = Date.now();
  const all = [entry, ...(entry.kind === 'folder' ? descendants(getIndex(), id) : [])];
  putItems(all.map((e) => ({ ...e, trashedAt: now })), 'local');
  const ids = all.map((e) => e.id);
  const pinned = getSettings().pinned;
  if (pinned.some((p) => ids.includes(p))) updateSettings({ pinned: pinned.filter((p) => !ids.includes(p)) });
  return ids;
}

export function trashedEntries(entries: Iterable<Entry>): Entry[] {
  return [...entries].filter((e) => e.trashedAt !== null).sort((a, b) => b.trashedAt! - a.trashedAt!);
}

/** Restores an item, its trashed parent folders, and (for a folder) whatever was trashed along with it. */
export function restoreEntry(id: string, all: Entry[]): void {
  const byId = new Map(all.map((e) => [e.id, e]));
  const entry = byId.get(id);
  if (!entry || entry.trashedAt === null) return;
  const picked = new Map<string, Entry>([[id, entry]]);
  for (let p = entry.folder ? byId.get(entry.folder) : undefined; p && p.trashedAt !== null && !picked.has(p.id); p = p.folder ? byId.get(p.folder) : undefined) picked.set(p.id, p);
  if (entry.kind === 'folder') {
    for (let grew = true; grew;) {
      grew = false;
      for (const e of all) {
        if (e.trashedAt === entry.trashedAt && e.folder && !picked.has(e.id) && picked.has(e.folder) && (e.folder === id || isBelow(e, id, byId))) {
          picked.set(e.id, e);
          grew = true;
        }
      }
    }
  }
  for (const e of picked.values()) {
    const parentGone = e.folder !== null && !byId.has(e.folder);
    const folder = parentGone ? null : e.folder;
    putItems([{ ...e, trashedAt: null, folder, name: uniqueName(folder, e.name, e.kind, e.id) }], 'local');
  }
}

function isBelow(e: Entry, ancestor: string, byId: Map<string, Entry>): boolean {
  const seen = new Set<string>();
  for (let p = e.folder; p && !seen.has(p); p = byId.get(p)?.folder ?? null) {
    if (p === ancestor) return true;
    seen.add(p);
  }
  return false;
}

export function togglePin(id: string): void {
  const { pinned } = getSettings();
  updateSettings({ pinned: pinned.includes(id) ? pinned.filter((p) => p !== id) : [...pinned, id] });
}

export function fillTemplate(text: string, title: string, now = new Date()): string {
  const { dateFormat, timeFormat } = getSettings();
  return text.replace(/\{\{\s*(date|time|title)(?::([^}]+))?\s*\}\}/gi, (_, key: string, format?: string) => {
    if (key.toLowerCase() === 'title') return title;
    return formatDate(now, format?.trim() || (key.toLowerCase() === 'date' ? dateFormat : timeFormat));
  });
}

export function templateNotes(): Note[] {
  const index = getIndex();
  const folder = index.findFolder(getSettings().templateFolder);
  return folder ? index.notes.filter((n) => index.isInside(n.id, folder.id)) : [];
}

/** Combines a template with a note: properties are merged into the frontmatter and the text goes at the cursor. */
export function applyTemplate(body: string, cursor: number, template: string, title: string): { body: string; cursor: number } {
  const filled = fillTemplate(template, title);
  const props = splitFrontmatter(filled);
  const text = filled.slice(props?.to ?? 0);
  const start = splitFrontmatter(body)?.to ?? 0;
  const at = Math.max(cursor, start);
  const content = body.slice(start, at) + text + body.slice(at);
  const head = props ? mergeFrontmatter(body, props.raw) : body.slice(0, start);
  return { body: head + content, cursor: head.length + (at - start) + text.length };
}

/** Opens the note for a day, creating it from the daily template the first time. */
export function dailyNote(date = new Date()): { note: Note; created: boolean } {
  const s = getSettings();
  const name = cleanName(formatDate(date, s.dailyFormat)) || formatDate(date, 'YYYY-MM-DD');
  const folder = ensureFolder(s.dailyFolder);
  const existing = (getIndex().children.get(folder) ?? []).find((e): e is Note => e.kind === 'note' && e.name === name);
  if (existing) return { note: existing, created: false };
  const template = s.dailyTemplate ? getIndex().resolve(s.dailyTemplate) : null;
  const body = template?.kind === 'note' ? applyTemplate('', 0, template.body, name).body : '';
  return { note: createNote({ name, folder, body }), created: true };
}

/** Attachments that no note links to. */
export function unusedAttachments(index: VaultIndex): Attachment[] {
  return index.files.filter((f) => !index.back.get(f.id)?.size);
}
