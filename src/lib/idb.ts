/**
 * Local cache. Holds only what the server also holds (ciphertext), plus encrypted unsaved drafts.
 *   items  - last known server copy of each row, so an unlock downloads only what changed
 *   drafts - edits the server has not confirmed yet
 *   kv     - sync cursor and the wrapped vault key, for unlocking without a connection
 */
import type { ItemOp, ItemRow } from '@shared/api';

export type Draft = ItemOp;

const NAME = 'flint';
let opening: Promise<IDBDatabase> | null = null;

function database(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    // The apps can go back to the version before an update. If this number changes, that version must still be able to open what is stored.
    const req = indexedDB.open(NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('items', { keyPath: 'id' });
      req.result.createObjectStore('drafts', { keyPath: 'id' });
      req.result.createObjectStore('kv');
    };
    req.onsuccess = () => {
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onerror = () => { opening = null; reject(req.error); };
  });
  return opening;
}

async function run<T>(stores: string[], mode: IDBTransactionMode, work: (tx: IDBTransaction) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    const req = work(tx);
    tx.oncomplete = () => resolve(req ? req.result : undefined);
    tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('Local storage failed'));
  });
}

export const cache = {
  get: <T>(key: string) => run<T>(['kv'], 'readonly', (tx) => tx.objectStore('kv').get(key) as IDBRequest<T>),
  set: (key: string, value: unknown) => run(['kv'], 'readwrite', (tx) => { tx.objectStore('kv').put(value, key); }),
  allItems: async () => (await run<ItemRow[]>(['items'], 'readonly', (tx) => tx.objectStore('items').getAll())) ?? [],
  allDrafts: async () => (await run<Draft[]>(['drafts'], 'readonly', (tx) => tx.objectStore('drafts').getAll())) ?? [],

  /** Rows and cursor move together, so a crash can never skip a change. */
  applyRows: (rows: ItemRow[], cursor?: number) =>
    run(['items', 'kv'], 'readwrite', (tx) => {
      const items = tx.objectStore('items');
      for (const row of rows) {
        if (row.deleted) items.delete(row.id);
        else items.put(row);
      }
      if (cursor !== undefined) tx.objectStore('kv').put(cursor, 'cursor');
    }),
  putDrafts: (drafts: Draft[]) => run(['drafts'], 'readwrite', (tx) => { for (const d of drafts) tx.objectStore('drafts').put(d); }),
  removeDrafts: (ids: string[]) => run(['drafts'], 'readwrite', (tx) => { for (const id of ids) tx.objectStore('drafts').delete(id); }),
  clear: () => run(['items', 'drafts', 'kv'], 'readwrite', (tx) => { for (const s of ['items', 'drafts', 'kv']) tx.objectStore(s).clear(); }),
};
