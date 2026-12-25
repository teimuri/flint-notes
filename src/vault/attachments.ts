/** Attachment pipeline: compress -> split -> encrypt -> upload, and the reverse on demand. */
import { create } from 'zustand';
import { CHUNK_BYTES, CHUNK_OVERHEAD, MAX_FILE_BYTES } from '@shared/limits';
import { ApiError, api } from '../lib/api';
import { concat } from '../lib/bytes';
import { decryptChunk, encryptChunk, importFileKey, newFileKey } from '../lib/crypto';
import { formatDate } from '../lib/dates';
import { cleanName, ensureFolder, uniqueName } from './ops';
import { getEntry, getSettings, putItems } from './store';
import type { Attachment } from './types';

const PARALLEL = 3;
const MEMORY_LIMIT = 120_000_000;

export interface Upload { name: string; progress: number; error: string | null; url: string; retry: () => void }
/** Uploads in progress, keyed by file name, so embeds can show the picture before it is stored. */
export const useUploads = create<{ uploads: ReadonlyMap<string, Upload> }>()(() => ({ uploads: new Map() }));

function setUpload(name: string, patch: Partial<Upload> | null): void {
  const uploads = new Map(useUploads.getState().uploads);
  if (patch) uploads.set(name.toLowerCase(), { ...(uploads.get(name.toLowerCase()) ?? { name, progress: 0, error: null, url: '', retry: () => {} }), ...patch });
  else {
    const old = uploads.get(name.toLowerCase());
    if (old) setTimeout(() => URL.revokeObjectURL(old.url), 30_000);
    uploads.delete(name.toLowerCase());
  }
  useUploads.setState({ uploads });
}

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'image/avif': 'avif', 'image/bmp': 'bmp', 'application/pdf': 'pdf',
};
const MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', avif: 'image/avif', bmp: 'image/bmp', pdf: 'application/pdf',
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', txt: 'text/plain', csv: 'text/csv', json: 'application/json',
};
export const extensionOf = (name: string): string => /\.([a-z\d]{1,8})$/i.exec(name)?.[1]!.toLowerCase() ?? '';
export const mimeFor = (name: string, given = ''): string => MIME_BY_EXT[extensionOf(name)] ?? (given || 'application/octet-stream');
export const isImage = (mime: string): boolean => mime.startsWith('image/');
export const isPdf = (mime: string): boolean => mime === 'application/pdf';

export interface Prepared { blob: Blob; name: string; mime: string; width?: number; height?: number }

/** Shrinks a photo or screenshot. Re-encoding also drops embedded location data. Keeps the original if that is smaller. */
export async function prepareFile(file: File, keepOriginal: boolean): Promise<Prepared> {
  const mime = mimeFor(file.name, file.type);
  const ext = extensionOf(file.name) || EXTENSIONS[file.type] || 'bin';
  const stem = cleanName(file.name.replace(/\.[a-z\d]{1,8}$/i, '')) || 'file';
  const original: Prepared = { blob: file, name: `${stem}.${ext}`, mime };
  if (!/^image\/(jpeg|png|webp|bmp|avif)$/.test(mime)) return original;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return original;
  }
  const { imageMaxSize, imageQuality } = getSettings();
  original.width = bitmap.width;
  original.height = bitmap.height;
  if (keepOriginal) { bitmap.close(); return original; }

  const scale = Math.min(1, imageMaxSize / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const encode = (type: string) => new Promise<Blob | null>((r) => canvas.toBlob(r, type, imageQuality));
  let out = await encode('image/webp');
  // Safari cannot write WebP and returns PNG instead; JPEG is the better fallback for photos.
  if (out && out.type !== 'image/webp') out = mime === 'image/jpeg' ? await encode('image/jpeg') : out;
  if (!out || out.size >= file.size) return original;
  return { blob: out, name: `${stem}.${EXTENSIONS[out.type] ?? ext}`, mime: out.type, width: canvas.width, height: canvas.height };
}

async function withRetry<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await work();
    } catch (err) {
      if (attempt >= 3 || !(err instanceof ApiError) || !err.transient || err.status === 507) throw err;
      await new Promise((r) => setTimeout(r, 600 * 2 ** attempt));
    }
  }
}

/** Encrypts and stores a file, then records it in the vault. */
export async function storeFile(p: Prepared, folder: string | null, onProgress?: (done: number) => void, id: string = crypto.randomUUID()): Promise<Attachment> {
  if (p.blob.size > MAX_FILE_BYTES) throw new Error(`"${p.name}" is larger than ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB.`);
  if (!p.blob.size) throw new Error(`"${p.name}" is empty.`);
  const total = Math.ceil(p.blob.size / CHUNK_BYTES);
  const secret = newFileKey();
  const key = await importFileKey(secret);
  const { blob } = await withRetry(() => api.createBlob(p.blob.size + total * CHUNK_OVERHEAD, total));
  let next = 0;
  let done = 0;
  const worker = async () => {
    for (let i = next++; i < total; i = next++) {
      const plain = new Uint8Array(await p.blob.slice(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES).arrayBuffer());
      const sealed = await encryptChunk(key, plain, i, total);
      await withRetry(() => api.putChunk(blob, i, sealed));
      onProgress?.(++done / total);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, total) }, worker));
  await withRetry(() => api.completeBlob(blob));
  const entry: Attachment = {
    kind: 'file', id, rev: 0, trashedAt: null, folder, name: uniqueName(folder, p.name, 'file', id), mime: p.mime, size: p.blob.size,
    created: Date.now(), blob, key: secret, chunks: total, ...(p.width ? { width: p.width, height: p.height } : {}),
  };
  putItems([entry], 'local');
  return entry;
}

export interface AddOptions { keepOriginal?: boolean; onError?: (message: string, retry: () => void) => void }

/** Starts an upload and returns the final file name at once, so an embed can be inserted while it runs. */
export async function addAttachment(file: File, o: AddOptions = {}): Promise<{ name: string; done: Promise<Attachment | null> }> {
  // Screenshots arrive from the clipboard all named "image.png".
  const pasted = /^image\.(png|jpe?g)$/i.test(file.name) || !file.name;
  const source = pasted ? new File([file], `Pasted image ${formatDate(new Date(), 'YYYYMMDDHHmmss')}.${EXTENSIONS[file.type] ?? 'png'}`, { type: file.type }) : file;
  const prepared = await prepareFile(source, o.keepOriginal ?? getSettings().keepOriginalImages);
  const folder = ensureFolder(getSettings().attachmentFolder);
  let name = uniqueName(folder, prepared.name, 'file');
  for (let i = 1; useUploads.getState().uploads.has(name.toLowerCase()); i++) name = uniqueName(folder, prepared.name.replace(/(\.[^.]+)?$/, (e) => ` ${i}${e}`), 'file');
  prepared.name = name;
  setUpload(name, { progress: 0, url: URL.createObjectURL(prepared.blob) });
  const attempt = async (): Promise<Attachment | null> => {
    setUpload(name, { error: null });
    try {
      const entry = await storeFile(prepared, folder, (progress) => setUpload(name, { progress }));
      remember(entry, prepared.blob);
      setUpload(name, null);
      return entry;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'The upload failed';
      const retry = () => void attempt();
      setUpload(name, { error: message, retry });
      o.onError?.(`${name}: ${message}`, retry);
      return null;
    }
  };
  return { name, done: attempt() };
}

/* Decrypted files kept in memory, most recently used last. The ciphertext itself is kept by the browser's HTTP cache. */
const loaded = new Map<string, { blob: Blob; url: string }>();
const loading = new Map<string, Promise<Blob>>();
let loadedBytes = 0;

function remember(file: Attachment, blob: Blob): { blob: Blob; url: string } {
  const existing = loaded.get(file.id);
  if (existing) return existing;
  const hit = { blob, url: URL.createObjectURL(blob) };
  loaded.set(file.id, hit);
  loadedBytes += blob.size;
  for (const [id, old] of loaded) {
    if (loadedBytes <= MEMORY_LIMIT || id === file.id) break;
    loaded.delete(id);
    loadedBytes -= old.blob.size;
    // An element on screen may still be using it, so release it a little later.
    setTimeout(() => URL.revokeObjectURL(old.url), 60_000);
  }
  return hit;
}

/** Downloads and decrypts a file the first time it is viewed. */
export async function loadFile(id: string): Promise<Blob> {
  const hit = loaded.get(id);
  if (hit) {
    loaded.delete(id);
    loaded.set(id, hit);
    return hit.blob;
  }
  const running = loading.get(id);
  if (running) return running;
  const task = (async () => {
    const file = getEntry(id);
    if (file?.kind !== 'file') throw new Error('This attachment no longer exists');
    const blob = await downloadFile(file);
    remember(file, blob);
    return blob;
  })();
  loading.set(id, task);
  try { return await task; } finally { loading.delete(id); }
}

export async function downloadFile(file: Attachment): Promise<Blob> {
  const key = await importFileKey(file.key);
  const parts = new Array<Uint8Array<ArrayBuffer>>(file.chunks);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < file.chunks; i = next++) parts[i] = await decryptChunk(key, await withRetry(() => api.getChunk(file.blob, i)), i, file.chunks);
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, file.chunks) }, worker));
  return new Blob(parts, { type: file.mime });
}

export async function fileUrl(id: string): Promise<string> {
  await loadFile(id);
  return loaded.get(id)?.url ?? '';
}

export async function fileBytes(id: string): Promise<Uint8Array<ArrayBuffer>> {
  return concat(new Uint8Array(await (await loadFile(id)).arrayBuffer()));
}
