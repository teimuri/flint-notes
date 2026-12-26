/** Vault export and import. Both run on this device; the server only ever sees the encrypted result. */
import { native, saveWithApp } from '../lib/native';
import { Unzip, UnzipInflate, Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import { utf8 } from '../lib/bytes';
import { downloadFile, extensionOf, mimeFor, prepareFile, storeFile } from './attachments';
import { getIndex } from './linkIndex';
import { cleanName, ensureFolder } from './ops';
import { putItems } from './store';
import { flush } from './sync';
import type { Note } from './types';

export interface Progress { done: number; total: number; label: string }

/** Builds a standard .zip of .md files, attachments and folders. */
export async function exportVault(onProgress: (p: Progress) => void): Promise<Blob> {
  const index = getIndex();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let failure: Error | null = null;
  const zip = new Zip((err, chunk) => {
    if (err) failure = err;
    else parts.push(chunk as Uint8Array<ArrayBuffer>);
  });
  const used = new Set<string>();
  const unique = (path: string): string => {
    let out = path;
    for (let i = 1; used.has(out.toLowerCase()); i++) out = path.replace(/(\.[^./]+)?$/, (e) => ` ${i}${e}`);
    used.add(out.toLowerCase());
    return out;
  };
  const total = index.notes.length + index.files.length;
  let done = 0;

  for (const f of index.folders) {
    if (index.children.get(f.id)?.length) continue;
    const dir = new ZipPassThrough(`${index.path(f.id)}/`);
    zip.add(dir);
    dir.push(new Uint8Array(0), true);
  }
  for (const note of index.notes) {
    const entry = new ZipDeflate(unique(`${index.path(note.id)}.md`), { level: 6 });
    entry.mtime = new Date(Math.max(note.modified, Date.UTC(1981, 0, 1)));
    zip.add(entry);
    entry.push(utf8(note.body), true);
    if (++done % 50 === 0) { onProgress({ done, total, label: note.name }); await new Promise((r) => setTimeout(r)); }
  }
  for (const file of index.files) {
    onProgress({ done, total, label: file.name });
    const bytes = new Uint8Array(await (await downloadFile(file)).arrayBuffer());
    // Images and PDFs are already compressed.
    const entry = new ZipPassThrough(unique(index.path(file.id)));
    entry.mtime = new Date(file.created);
    zip.add(entry);
    entry.push(bytes, true);
    done++;
  }
  zip.end();
  if (failure) throw failure as Error;
  onProgress({ done: total, total, label: '' });
  return new Blob(parts, { type: 'application/zip' });
}

export interface ImportFile { path: string; bytes: () => Promise<Uint8Array<ArrayBuffer>>; modified?: number }
export interface ImportPlan { notes: ImportFile[]; files: ImportFile[]; folders: string[]; skipped: string[]; root: string | null }

const IGNORED = /(^|\/)(__MACOSX|\.obsidian|\.trash|\.git|\.DS_Store|Thumbs\.db|desktop\.ini|\._[^/]*)(\/|$)/i;
export const isIgnored = (path: string): boolean => IGNORED.test(path);
/** A file someone chose or dropped, and its place in the folder it came with. */
export interface Picked { file: File; path: string }
const MAX_UNZIPPED = 1_500_000_000;

async function unzip(file: File): Promise<{ path: string; bytes: Uint8Array<ArrayBuffer> }[]> {
  const out: { path: string; bytes: Uint8Array<ArrayBuffer> }[] = [];
  let failure: Error | null = null;
  let size = 0;
  const reader = new Unzip((entry) => {
    const path = entry.name.replace(/\\/g, '/');
    if (IGNORED.test(path)) {
      if (/(^|\/)\.obsidian\//.test(path)) out.push({ path, bytes: new Uint8Array(0) });
      return;
    }
    const parts: Uint8Array[] = [];
    entry.ondata = (err, chunk, final) => {
      if (err) { failure = err; return; }
      size += chunk.length;
      if (size > MAX_UNZIPPED) { failure = new Error('This archive is too large to import at once. Split it into smaller .zip files.'); entry.terminate(); return; }
      parts.push(chunk);
      if (final) {
        const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let at = 0;
        for (const p of parts) { bytes.set(p, at); at += p.length; }
        out.push({ path, bytes });
      }
    };
    entry.start();
  });
  reader.register(UnzipInflate);
  const stream = file.stream().getReader();
  for (;;) {
    const { done, value } = await stream.read();
    reader.push(value ?? new Uint8Array(0), done);
    if (failure) throw failure as Error;
    if (done) break;
  }
  return out;
}

/** Reads the chosen files and works out what would be imported, without changing the vault. */
export async function planImport(files: (File | Picked)[]): Promise<ImportPlan> {
  const all: ImportFile[] = [];
  const folders: string[] = [];
  const skipped: string[] = [];
  let hasObsidianRoot: string | null = null;
  let zipRoots = new Set<string>();
  let fromZip = false;
  for (const item of files) {
    const { file, path } = 'file' in item ? item : { file: item, path: item.webkitRelativePath || item.name };
    if (extensionOf(file.name) === 'zip') {
      fromZip = true;
      for (const { path, bytes } of await unzip(file)) {
        const obsidian = /^([^/]+)\/\.obsidian\//.exec(path);
        if (obsidian) hasObsidianRoot = obsidian[1]!;
        if (IGNORED.test(path)) continue;
        const clean = path.split('/').filter((p) => p && p !== '.' && p !== '..').join('/');
        if (!clean) continue;
        zipRoots.add(clean.includes('/') || path.endsWith('/') ? clean.split('/')[0]! : '');
        if (path.endsWith('/')) folders.push(clean);
        else all.push({ path: clean, bytes: async () => bytes });
      }
    } else {
      if (!IGNORED.test(path)) all.push({ path, modified: file.lastModified, bytes: async () => new Uint8Array(await file.arrayBuffer()) });
    }
  }
  const notes = all.filter((f) => /\.(md|markdown)$/i.test(f.path));
  const others = all.filter((f) => !/\.(md|markdown)$/i.test(f.path));
  const known = others.filter((f) => mimeFor(f.path) !== 'application/octet-stream');
  skipped.push(...others.filter((f) => !known.includes(f)).map((f) => f.path));
  if (!fromZip) zipRoots = new Set();
  const root = hasObsidianRoot ?? (zipRoots.size === 1 && !zipRoots.has('') ? [...zipRoots][0]! : null);
  return { notes, files: known, folders, skipped, root };
}

export interface ImportOptions { into: string; stripRoot: boolean; keepOriginalImages: boolean }
export interface ImportResult { notes: number; files: number; unchanged: number; failed: string[] }

/** Adds the planned files. Existing notes are never overwritten; exact duplicates are skipped. */
export async function runImport(plan: ImportPlan, o: ImportOptions, onProgress: (p: Progress) => void): Promise<ImportResult> {
  const result: ImportResult = { notes: 0, files: 0, unchanged: 0, failed: [] };
  const total = plan.notes.length + plan.files.length;
  let done = 0;
  const place = (path: string) => {
    const parts = path.split('/');
    if (o.stripRoot && plan.root && parts.length > 1 && parts[0] === plan.root) parts.shift();
    const name = parts.pop()!;
    return { name, dir: [o.into, ...parts].filter(Boolean).join('/') };
  };
  for (const path of plan.folders) {
    const { name, dir } = place(path);
    if (!(o.stripRoot && path === plan.root)) ensureFolder(`${dir}/${name}`);
  }
  // Attachments go first so notes can show them as soon as they appear.
  for (const f of plan.files) {
    const { name, dir } = place(f.path);
    onProgress({ done, total, label: name });
    try {
      const bytes = await f.bytes();
      const folder = ensureFolder(dir);
      const mime = mimeFor(name);
      const same = (getIndex().children.get(folder) ?? []).find((e) => e.kind === 'file' && e.name.toLowerCase() === cleanName(name).toLowerCase() && e.size === bytes.length);
      if (same) result.unchanged++;
      else {
        // Compression could change the extension and break links, so imported files keep their format unless it stays the same.
        const prepared = await prepareFile(new File([bytes], name, { type: mime }), o.keepOriginalImages);
        const keeps = extensionOf(prepared.name) === extensionOf(name);
        await storeFile(keeps ? prepared : { ...prepared, blob: new Blob([bytes], { type: mime }), name: cleanName(name), mime }, folder);
        result.files++;
      }
    } catch (err) {
      result.failed.push(`${f.path}: ${err instanceof Error ? err.message : 'could not be imported'}`);
    }
    done++;
  }
  // Notes are built first and added in groups; adding them singly would re-index the vault for each one.
  const decoder = new TextDecoder();
  const folderIds = new Map<string, string | null>();
  const siblings = new Map<string | null, Map<string, string>>();
  let group: Note[] = [];
  const commit = () => { putItems(group, 'local'); group = []; };
  for (const f of plan.notes) {
    const { name, dir } = place(f.path);
    try {
      const body = decoder.decode(await f.bytes()).replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
      if (!folderIds.has(dir)) { commit(); folderIds.set(dir, ensureFolder(dir)); }
      const folder = folderIds.get(dir)!;
      let names = siblings.get(folder);
      if (!names) {
        const existing = (getIndex().children.get(folder) ?? []).filter((e): e is Note => e.kind === 'note');
        siblings.set(folder, (names = new Map(existing.map((e) => [e.name.toLowerCase(), e.body]))));
      }
      const title = cleanName(name.replace(/\.(md|markdown)$/i, '')) || 'Untitled';
      if (names.get(title.toLowerCase()) === body) result.unchanged++;
      else {
        let free = title;
        for (let i = 1; names.has(free.toLowerCase()); i++) free = `${title} ${i}`;
        names.set(free.toLowerCase(), body);
        const at = f.modified ?? Date.now();
        group.push({ kind: 'note', id: crypto.randomUUID(), rev: 0, trashedAt: null, folder, name: free, body, created: at, modified: at });
        result.notes++;
      }
    } catch (err) {
      result.failed.push(`${f.path}: ${err instanceof Error ? err.message : 'could not be imported'}`);
    }
    if (++done % 200 === 0) { commit(); onProgress({ done, total, label: name }); await new Promise((r) => setTimeout(r)); }
  }
  commit();
  onProgress({ done: total, total, label: 'Saving' });
  await flush();
  return result;
}

/** Offers a file to save. Resolves to false if the person cancels, which only the apps can tell. */
export async function saveAs(blob: Blob, name: string): Promise<boolean> {
  if (native) return saveWithApp(blob, name);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return true;
}
