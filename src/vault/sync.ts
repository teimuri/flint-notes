/**
 * Keeps the server as the single source of truth.
 *
 * Local edits: memory -> encrypted draft in IndexedDB (within 250 ms) -> server (after half a second's pause in typing).
 * A draft is removed only once the server confirms it, so a dropped connection or a crash never loses work.
 * Remote edits: the server announces each new revision over a live connection, and the client asks "what changed since N?".
 * It also asks when it opens or regains focus, and regularly: rarely while connected, every 5 s while not.
 * Conflicts: the version edited last wins, whichever device reaches the server first.
 */
import type { ItemOp, ItemRow } from '@shared/api';
import { MAX_BATCH_OPS, MAX_ITEM_CHARS, TARGET_BATCH_CHARS } from '@shared/limits';
import { ApiError, api, hasToken, openLive, setToken } from '../lib/api';
import { decryptItem, encryptItem } from '../lib/crypto';
import { cache } from '../lib/idb';
import { getEntries, getItem, putItems, removeItems, setLocalChangeListener, useVault } from './store';
import { completeSettings, type Item, type Note } from './types';

const DRAFT_DELAY = 250;
const SAVE_DELAY = 500;
const SAVE_MAX_WAIT = 2000;
/** A device left open all day makes about 17,000 checks. The free plan allows 100,000 requests a day. */
const POLL_EVERY = 5000;
const POLL_WHILE_LIVE = 60_000;
/** Also stops networks from dropping the connection for being idle. */
const HEARTBEAT = 25_000;

let key: CryptoKey | null = null;
let signIn: (() => Promise<void>) | null = null;
let notify: (message: string, noteId?: string) => void = () => {};
let onSignedOut: () => void = () => {};
let cursor = 0;
let online = false;

/** Items not yet confirmed by the server -> when they first became unsaved. */
const dirty = new Map<string, number>();
/** Encrypted form of the exact item object it was made from, so each version is encrypted once. */
const sealed = new Map<string, { item: Item; op: ItemOp }>();
let draftTimer: ReturnType<typeof setTimeout> | undefined;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let pollTimer: ReturnType<typeof setInterval> | undefined;
/** Saves and checks back off separately, so frequent checks can neither postpone a save nor hurry a failing one. */
let saveRetry = 0;
let pullRetry = 0;
let nextPull = 0;

let socket: WebSocket | null = null;
let live = false;
let liveRetry = 0;
let liveTimer: ReturnType<typeof setTimeout> | undefined;
/** Newest revision announced since the last question was asked. */
let announced = 0;
let saving: Promise<void> | null = null;
let pulling: Promise<void> | null = null;

const setStatus = (sync: ReturnType<typeof useVault.getState>['sync'], syncMessage = '') => useVault.setState({ sync, syncMessage });

/** What goes inside the encryption. Row bookkeeping (id, revision, Trash date, blob number) stays outside. */
function payloadOf(item: Item): unknown {
  const { id: _id, rev: _rev, trashedAt: _t, ...rest } = item;
  return rest;
}

async function openRow(row: ItemRow): Promise<Item> {
  const payload = await decryptItem<Item>(key!, row.id, row.data);
  const item = { ...payload, id: row.id, rev: row.rev, trashedAt: row.trashedAt } as Item;
  if (item.kind === 'config') item.settings = completeSettings(item.settings);
  return item;
}

async function openRows(rows: ItemRow[]): Promise<Item[]> {
  const out: Item[] = [];
  for (let i = 0; i < rows.length; i += 200) {
    const batch = await Promise.allSettled(rows.slice(i, i + 200).map(openRow));
    for (const [j, r] of batch.entries()) {
      if (r.status === 'fulfilled') out.push(r.value);
      else console.error('Could not decrypt item', rows[i + j]!.id);
    }
  }
  return out;
}

async function sealItem(id: string): Promise<{ item: Item; op: ItemOp } | null> {
  const item = getItem(id);
  if (!item) return null;
  const known = sealed.get(id);
  if (known?.item === item) return known;
  const data = await encryptItem(key!, id, payloadOf(item));
  const op: ItemOp = { id, base: item.rev, data, trashedAt: item.trashedAt, blob: item.kind === 'file' ? item.blob : null };
  const made = { item, op };
  sealed.set(id, made);
  return made;
}

async function writeDrafts(): Promise<void> {
  clearTimeout(draftTimer);
  draftTimer = undefined;
  if (!key) return;
  const ops: ItemOp[] = [];
  for (const id of dirty.keys()) {
    if (sealed.get(id)?.item === getItem(id)) continue;
    const made = await sealItem(id);
    if (made) ops.push(made.op);
  }
  if (ops.length) await cache.putDrafts(ops);
}

function markDirty(ids: string[]): void {
  const now = Date.now();
  for (const id of ids) if (!dirty.has(id)) dirty.set(id, now);
  if (useVault.getState().sync === 'saved') setStatus('pending');
  draftTimer ??= setTimeout(() => void writeDrafts().catch(reportDraftFailure), DRAFT_DELAY);
  scheduleSave();
}

/**
 * Called on the first keystroke, before the text reaches the vault. From here on a change from another device
 * goes through conflict handling instead of replacing the text under the cursor.
 */
export function holdEdit(id: string): void {
  if (key && !dirty.has(id)) dirty.set(id, Date.now());
}

function reportDraftFailure(err: unknown): void {
  console.error('Draft not written', err);
}

function scheduleSave(delay?: number): void {
  clearTimeout(saveTimer);
  if (!dirty.size) return;
  const oldest = Math.min(...dirty.values());
  const wait = delay ?? Math.max(0, Math.min(SAVE_DELAY, oldest + SAVE_MAX_WAIT - Date.now()));
  saveTimer = setTimeout(() => void save(), wait);
}

/** Runs a request, signing in again once if the session has expired. */
async function withSession<T>(work: () => Promise<T>): Promise<T> {
  try {
    if (!hasToken() && signIn) await signIn();
    const result = await work();
    online = true;
    return result;
  } catch (err) {
    if (err instanceof ApiError && err.status === 401 && signIn) {
      setToken(null);
      await signIn();
      online = true;
      return work();
    }
    throw err;
  }
}

function handleFailure(err: unknown, during: 'save' | 'pull'): void {
  const e = err instanceof ApiError ? err : new ApiError(500, err instanceof Error ? err.message : String(err));
  if (e.status === 403) {
    // The password was changed on another device.
    onSignedOut();
    return;
  }
  if (e.transient) {
    if (e.status === 0) online = false;
    setStatus(e.status === 0 ? 'offline' : 'error', e.status === 0 ? 'Changes are kept on this device until you reconnect.' : e.message);
    if (during === 'save') {
      saveRetry = Math.min(60_000, Math.max(2000, saveRetry * 2));
      scheduleSave(saveRetry);
    } else if (e.status !== 0) {
      // Asking again while offline costs the server nothing, so only its own errors slow the checks down.
      pullRetry = Math.min(60_000, Math.max(POLL_EVERY, pullRetry * 2));
      nextPull = Date.now() + pullRetry;
    }
  } else {
    setStatus('error', e.message);
  }
}

/** Sends everything unsaved. Safe to call at any time; concurrent calls share one run. */
export function save(): Promise<void> {
  saving ??= (async () => {
    // Lets the assignment above happen first. Without this, a run with nothing to do would clear "saving" before it is
    // set, leaving it set for good and blocking every later save.
    await null;
    clearTimeout(saveTimer);
    let tooLarge = '';
    try {
      while (key && dirty.size) {
        setStatus('saving');
        const batch: { op: ItemOp; item: Item }[] = [];
        let size = 0;
        tooLarge = '';
        for (const id of [...dirty.keys()]) {
          const made = await sealItem(id);
          if (!made) { dirty.delete(id); continue; }
          const { op } = made;
          if (op.data.length > MAX_ITEM_CHARS) {
            // Its draft stays on this device; everything else still saves.
            tooLarge = (getItem(id) as { name?: string }).name ?? 'A note';
            continue;
          }
          if (batch.length && (batch.length >= MAX_BATCH_OPS || size + op.data.length > TARGET_BATCH_CHARS)) break;
          batch.push(made);
          size += op.data.length;
        }
        if (!batch.length) break;
        const results = await withSession(() => api.save(batch.map((b) => b.op)));
        await settle(batch, results);
        saveRetry = 0;
      }
      if (tooLarge) setStatus('error', `"${tooLarge}" is too large to save. Split it into smaller notes. Its text is kept on this device.`);
      else if (!dirty.size) setStatus('saved');
    } catch (err) {
      await writeDrafts().catch(reportDraftFailure);
      handleFailure(err, 'save');
    } finally {
      saving = null;
    }
  })();
  return saving;
}

async function settle(batch: { op: ItemOp; item: Item }[], results: Awaited<ReturnType<typeof api.save>>): Promise<void> {
  const confirmed: ItemRow[] = [];
  const cleared: string[] = [];
  const updates: Item[] = [];
  for (const [i, result] of results.entries()) {
    const { op, item } = batch[i]!;
    if (!result.ok) { await resolveConflict(op.id, result.current); continue; }
    confirmed.push({ id: op.id, rev: result.rev, blob: op.blob, trashedAt: op.trashedAt, deleted: false, data: op.data });
    const now = getItem(op.id);
    if (now) updates.push({ ...now, rev: result.rev });
    if (now === item) {
      dirty.delete(op.id);
      cleared.push(op.id);
    } else if (now) {
      dirty.set(op.id, Date.now());
    }
    sealed.delete(op.id);
  }
  putItems(updates, 'server');
  // Revisions are consecutive, so if ours follow directly on the cursor there is nothing else to fetch.
  const revs = confirmed.map((r) => r.rev).sort((a, b) => a - b);
  if (revs.length === results.length && revs[0] === cursor + 1 && revs.at(-1) === cursor + revs.length) cursor = revs.at(-1)!;
  await cache.applyRows(confirmed, cursor);
  // Newer edits made while saving still need a draft based on the new revision.
  await writeDrafts();
  if (cleared.length) await cache.removeDrafts(cleared.filter((id) => !dirty.has(id)));
}

/** When an item was last changed. Items saved before `edited` existed only have the time of their last text change. */
const editedAt = (item: Item): number => Math.max(item.edited ?? 0, item.kind === 'note' ? item.modified : 0);

/** The item changed elsewhere since this edit began. The version edited last is kept and the older one is discarded. */
async function resolveConflict(id: string, row: ItemRow | null): Promise<void> {
  sealed.delete(id);
  const theirs = row && !row.deleted ? await openRow(row) : null;
  const mine = getItem(id);
  if (!mine) { dirty.delete(id); return; }

  if (!theirs) {
    // Deleted for good elsewhere. Nothing is left to compare with, so unsaved text is kept.
    dirty.delete(id);
    removeItems([id]);
    await cache.removeDrafts([id]);
    if (mine.kind === 'note' && mine.trashedAt === null) {
      const copy: Note = { ...mine, id: crypto.randomUUID(), rev: 0 };
      putItems([copy], 'local');
      notify(`"${mine.name}" was deleted on another device. Your unsaved version was kept.`, copy.id);
    }
    return;
  }

  if (editedAt(mine) > editedAt(theirs)) {
    // Still unsaved, but now based on the server's revision, so the next attempt replaces it.
    putItems([{ ...mine, rev: theirs.rev }], 'server');
    return;
  }
  dirty.delete(id);
  putItems([theirs], 'server');
  await cache.removeDrafts([id]);
  if (mine.kind === 'note' && theirs.kind === 'note' && mine.body !== theirs.body) {
    notify(`"${theirs.name}" was edited more recently on another device. That version replaced yours.`, theirs.id);
  }
}

/** Downloads changes made on other devices. */
let lastPull = 0;
export function pull(): Promise<void> {
  pulling ??= (async () => {
    await null; // for the same reason as in save()
    lastPull = Date.now();
    try {
      for (let more = true; more && key;) {
        announced = 0;
        const page = await withSession(() => api.changes(cursor));
        if (page.items.length) {
          const gone = page.items.filter((r) => r.deleted && !dirty.has(r.id)).map((r) => r.id);
          const fresh = page.items.filter((r) => !r.deleted && !dirty.has(r.id) && r.rev > (getItem(r.id)?.rev ?? 0));
          const opened = await openRows(fresh);
          // While decrypting, an edit may have started (it goes through conflict handling instead) or even been saved already.
          putItems(opened.filter((i) => !dirty.has(i.id) && i.rev > (getItem(i.id)?.rev ?? 0)), 'server');
          if (gone.length) removeItems(gone);
          // Unsaved items are compared with the new version when they are sent, so send them soon.
          if (page.items.some((r) => dirty.has(r.id) && r.rev > (getItem(r.id)?.rev ?? 0))) scheduleSave();
        }
        if (page.items.length || page.cursor > cursor) {
          cursor = Math.max(cursor, page.cursor);
          await cache.applyRows(page.items, cursor);
        }
        more = page.more || announced > cursor;
      }
      pullRetry = 0;
      if (!liveTimer) connect();
      if (!dirty.size && !saving) setStatus('saved');
      else if (useVault.getState().sync === 'offline') scheduleSave(0);
    } catch (err) {
      handleFailure(err, 'pull');
    } finally {
      pulling = null;
    }
  })();
  return pulling;
}

/** Keeps a live connection while the app is on screen. Regular checks cover any time without one. */
function connect(): void {
  clearTimeout(liveTimer);
  liveTimer = undefined;
  if (!key || socket || !hasToken() || document.visibilityState === 'hidden') return;
  const ws = openLive();
  socket = ws;
  let answered = true;
  const lost = () => {
    clearInterval(beat);
    if (socket !== ws) return;
    const was = live;
    socket = null;
    live = false;
    liveRetry = Math.min(30_000, Math.max(1000, liveRetry * 2));
    liveTimer = setTimeout(connect, liveRetry * (0.5 + Math.random() / 2));
    // Finds out why: no network, or a password change that ended this session.
    if (was) void pull();
  };
  const beat = setInterval(() => {
    // A dead connection can look open for minutes, so silence counts as lost. This also ends a stuck attempt to connect.
    if (!answered) { ws.close(); lost(); return; }
    answered = false;
    if (ws.readyState === 1) ws.send('ping');
  }, HEARTBEAT);
  ws.onopen = () => {
    if (socket !== ws) return;
    live = true;
    liveRetry = 0;
    void pull(); // anything saved while there was no connection
  };
  ws.onmessage = (e) => {
    answered = true;
    if (socket !== ws || e.data === 'pong') return;
    if (e.data === 'bye') { ws.close(); lost(); return; }
    announced = Math.max(announced, Number(e.data) || 0);
    if (announced > cursor) void pull();
  };
  ws.onclose = lost;
}
function disconnect(): void {
  const ws = socket;
  socket = null;
  live = false;
  liveRetry = 0;
  clearTimeout(liveTimer);
  liveTimer = undefined;
  ws?.close();
}

const onVisible = () => {
  if (document.visibilityState === 'hidden') { disconnect(); void flush(); }
  else { void pull(); if (dirty.size) void save(); }
};
/** Coming back to the window from another app, which does not count as a visibility change. */
const onFocus = () => { if (Date.now() - lastPull > 5000) void pull(); };
const onOnline = () => { saveRetry = 0; nextPull = 0; disconnect(); void pull(); if (dirty.size) void save(); };
const onBeforeUnload = (e: BeforeUnloadEvent) => {
  for (const id of dirty.keys()) if (sealed.get(id)?.item !== getItem(id)) { void writeDrafts(); e.preventDefault(); return; }
};

export interface SyncOptions {
  key: CryptoKey;
  /** False when unlocked from the local cache without a connection. */
  online: boolean;
  signIn: () => Promise<void>;
  onNotice: (message: string, noteId?: string) => void;
  onSignedOut: () => void;
  onProgress?: (count: number) => void;
}

/** Loads the cached vault, applies leftover drafts, then catches up with the server. */
export async function startSync(o: SyncOptions): Promise<void> {
  key = o.key;
  signIn = o.signIn;
  online = o.online;
  notify = o.onNotice;
  onSignedOut = o.onSignedOut;
  cursor = (await cache.get<number>('cursor')) ?? 0;

  putItems(await openRows(await cache.allItems()), 'server');
  if (o.online) {
    const stop = useVault.subscribe((s) => o.onProgress?.(s.entries.size));
    await pull();
    stop();
  } else {
    setStatus('offline', 'Showing the copy saved on this device.');
  }

  const drafts = await cache.allDrafts();
  const restored: Item[] = [];
  for (const d of drafts) {
    try {
      restored.push(await openRow({ id: d.id, rev: d.base, blob: d.blob, trashedAt: d.trashedAt, deleted: false, data: d.data }));
    } catch {
      console.error('Draft could not be read', d.id);
    }
  }
  setLocalChangeListener(markDirty);
  if (restored.length) {
    // Not 'local': these keep the time they were really edited.
    putItems(restored, 'server');
    markDirty(restored.map((i) => i.id));
    await writeDrafts();
    if (o.online) await save();
  }

  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('online', onOnline);
  window.addEventListener('focus', onFocus);
  window.addEventListener('beforeunload', onBeforeUnload);
  pollTimer = setInterval(() => { if (document.visibilityState === 'visible' && Date.now() >= nextPull && (!live || Date.now() - lastPull >= POLL_WHILE_LIVE)) void pull(); }, POLL_EVERY);
}

/** Writes drafts now and tries to reach the server. */
export async function flush(): Promise<void> {
  await writeDrafts().catch(reportDraftFailure);
  if (dirty.size) await save();
}

/** Used before locking: drafts must be on disk, but a slow network must not delay the lock. */
export async function stopSync(): Promise<void> {
  await writeDrafts().catch(reportDraftFailure);
  if (dirty.size && online) await Promise.race([save(), new Promise((r) => setTimeout(r, 2500))]);
  disconnect();
  clearInterval(pollTimer);
  clearTimeout(saveTimer);
  document.removeEventListener('visibilitychange', onVisible);
  window.removeEventListener('online', onOnline);
  window.removeEventListener('focus', onFocus);
  window.removeEventListener('beforeunload', onBeforeUnload);
  setLocalChangeListener(() => {});
  key = null;
  signIn = null;
}

/** Permanently deletes trashed items on the server, then locally. */
export async function purgeForever(ids: string[]): Promise<void> {
  await flush();
  for (let i = 0; i < ids.length; i += MAX_BATCH_OPS) {
    const purged = await withSession(() => api.purge(ids.slice(i, i + MAX_BATCH_OPS)));
    removeItems(purged);
  }
  await pull();
}

export const isOnline = (): boolean => online;
export const unsavedCount = (): number => dirty.size;
export const vaultSize = (): number => getEntries().size;
