/** Everything derived from the decrypted vault: folder paths, link resolution, backlinks and tags. Lives only in memory. */
import { type ParsedLink, type ParsedNote, parseNote } from '../markdown/parse';
import { getEntries, useVault } from './store';
import type { Attachment, Entry, EntryMap, Folder, Note } from './types';

export interface ResolvedLink extends ParsedLink { to_: string | null }

const compareNames = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;
export const byName = (a: Entry, b: Entry): number => compareNames(a.name, b.name);

export class VaultIndex {
  /** Effective parent: null when the stored parent is missing, trashed or part of a loop. */
  readonly parent = new Map<string, string | null>();
  readonly paths = new Map<string, string>();
  readonly children = new Map<string | null, Entry[]>();
  readonly notes: Note[] = [];
  readonly files: Attachment[] = [];
  readonly folders: Folder[] = [];
  readonly parsed: Map<string, ParsedNote>;
  readonly out = new Map<string, ResolvedLink[]>();
  readonly back = new Map<string, Set<string>>();
  /** Link targets that do not exist yet: lower-case name -> display name and sources. */
  readonly missing = new Map<string, { name: string; from: Set<string> }>();
  readonly tags = new Map<string, { label: string; notes: Set<string> }>();
  private readonly names = new Map<string, (Note | Attachment)[]>();
  private readonly fullPaths = new Map<string, Note | Attachment>();
  private readonly aliases = new Map<string, Note>();

  constructor(readonly entries: EntryMap, previous?: VaultIndex) {
    this.parsed = new Map();
    const live: Entry[] = [];
    for (const item of entries.values()) if (item.kind !== 'config' && item.trashedAt === null) live.push(item);
    const liveIds = new Map(live.map((e) => [e.id, e]));

    for (const e of live) {
      let ok = e.folder !== null && liveIds.get(e.folder)?.kind === 'folder';
      if (ok && e.kind === 'folder') {
        const seen = new Set([e.id]);
        for (let f: string | null = e.folder; f; f = liveIds.get(f)?.folder ?? null) {
          if (seen.has(f)) { ok = false; break; }
          seen.add(f);
        }
      }
      this.parent.set(e.id, ok ? e.folder : null);
    }
    const pathOf = (e: Entry): string => {
      const known = this.paths.get(e.id);
      if (known !== undefined) return known;
      const p = this.parent.get(e.id);
      const path = p ? `${pathOf(liveIds.get(p)!)}/${e.name}` : e.name;
      this.paths.set(e.id, path);
      return path;
    };
    for (const e of live) {
      const path = pathOf(e);
      const p = this.parent.get(e.id)!;
      const siblings = this.children.get(p);
      if (siblings) siblings.push(e);
      else this.children.set(p, [e]);
      if (e.kind === 'folder') { this.folders.push(e); continue; }
      if (e.kind === 'note') this.notes.push(e);
      else this.files.push(e);
      const key = e.name.toLowerCase();
      const same = this.names.get(key);
      if (same) same.push(e);
      else this.names.set(key, [e]);
      this.fullPaths.set(path.toLowerCase(), e);
    }
    for (const list of this.names.values()) if (list.length > 1) list.sort((a, b) => this.paths.get(a.id)!.length - this.paths.get(b.id)!.length || compareNames(this.paths.get(a.id)!, this.paths.get(b.id)!));

    for (const n of this.notes) {
      const old = previous?.entries.get(n.id);
      const parsed = old?.kind === 'note' && old.body === n.body ? previous!.parsed.get(n.id) : undefined;
      const now = parsed ?? parseNote(n.body);
      this.parsed.set(n.id, now);
      for (const a of now.aliases) if (!this.aliases.has(a.toLowerCase())) this.aliases.set(a.toLowerCase(), n);
    }
    for (const n of this.notes) this.linkNote(n);
  }

  private linkNote(n: Note): void {
    const parsed = this.parsed.get(n.id)!;
    const out = parsed.links.map((l): ResolvedLink => ({ ...l, to_: l.target ? (this.resolve(l.target, n.id)?.id ?? null) : n.id }));
    this.out.set(n.id, out);
    for (const l of out) {
      if (l.to_) {
        if (l.to_ === n.id) continue;
        const set = this.back.get(l.to_);
        if (set) set.add(n.id);
        else this.back.set(l.to_, new Set([n.id]));
      } else {
        const name = l.target.replace(/\.md$/i, '');
        const hit = this.missing.get(name.toLowerCase());
        if (hit) hit.from.add(n.id);
        else this.missing.set(name.toLowerCase(), { name, from: new Set([n.id]) });
      }
    }
    for (const { tag } of parsed.tags) {
      const hit = this.tags.get(tag.toLowerCase());
      if (hit) hit.notes.add(n.id);
      else this.tags.set(tag.toLowerCase(), { label: tag, notes: new Set([n.id]) });
    }
  }

  /** Finds what a link points to: an exact path first, then the end of a path, then a name (nearest folder wins), then an alias. */
  resolve(target: string, fromId?: string): Note | Attachment | null {
    const wanted = target.trim().replace(/^\/+/, '').toLowerCase();
    if (!wanted) return null;
    for (const t of wanted.endsWith('.md') ? [wanted.slice(0, -3), wanted] : [wanted]) {
      const slash = t.lastIndexOf('/');
      if (slash >= 0) {
        const exact = this.fullPaths.get(t);
        if (exact) return exact;
        const hit = this.names.get(t.slice(slash + 1))?.find((e) => this.paths.get(e.id)!.toLowerCase().endsWith(`/${t}`));
        if (hit) return hit;
        continue;
      }
      const hits = this.names.get(t);
      if (!hits) continue;
      if (hits.length > 1 && fromId) {
        const folder = this.parent.get(fromId) ?? null;
        const near = hits.find((e) => this.parent.get(e.id) === folder);
        if (near) return near;
      }
      return hits[0]!;
    }
    return this.aliases.get(wanted) ?? null;
  }

  /** Shortest link text that is unambiguous from anywhere in the vault. */
  linkText(entry: Note | Attachment): string {
    return (this.names.get(entry.name.toLowerCase())?.length ?? 0) > 1 ? this.paths.get(entry.id)! : entry.name;
  }

  path(id: string): string { return this.paths.get(id) ?? ''; }

  isInside(id: string, folder: string): boolean {
    for (let p: string | null = id; p; p = this.parent.get(p) ?? null) if (p === folder) return true;
    return false;
  }

  findFolder(path: string): Folder | null {
    const wanted = path.replace(/^\/+|\/+$/g, '').toLowerCase();
    return wanted ? (this.folders.find((f) => this.paths.get(f.id)!.toLowerCase() === wanted) ?? null) : null;
  }

  /** Notes carrying a tag or any tag nested below it. */
  notesWithTag(tag: string): Set<string> {
    const wanted = tag.replace(/^#/, '').toLowerCase();
    const out = new Set<string>();
    for (const [key, { notes }] of this.tags) if (key === wanted || key.startsWith(`${wanted}/`)) for (const id of notes) out.add(id);
    return out;
  }
}

let current: VaultIndex | null = null;

/** Index for the current vault contents. Built on demand and reused until something changes. */
export function getIndex(entries: EntryMap = getEntries()): VaultIndex {
  if (current?.entries !== entries) current = new VaultIndex(entries, current ?? undefined);
  return current;
}

export const useIndex = (): VaultIndex => getIndex(useVault((s) => s.entries));
