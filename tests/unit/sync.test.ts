import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ItemOp, ItemResult, ItemRow } from '@shared/api';

/** In-memory stand-in for the Worker with the same revision rules. */
const server = {
  rows: new Map<string, ItemRow>(), rev: 0, down: false, readOnly: false, saves: 0,
  put(op: { id: string; data: string; trashedAt?: number | null; blob?: number | null; deleted?: boolean }) {
    const row = { blob: null, trashedAt: null, deleted: false, ...op, rev: ++this.rev };
    this.rows.set(op.id, row);
    return row;
  },
};
class FakeSocket {
  readyState = 0; sent: string[] = [];
  onopen?: () => void; onclose?: () => void; onmessage?: (e: { data: string }) => void;
  open() { this.readyState = 1; this.onopen?.(); }
  send(m: string) { this.sent.push(m); }
  close() { if (this.readyState !== 3) { this.readyState = 3; this.onclose?.(); } }
}
const sockets: FakeSocket[] = [];
vi.mock('@/lib/api', async (original) => {
  const real = await original<typeof import('@/lib/api')>();
  const reach = () => { if (server.down) throw new real.ApiError(0, 'down'); };
  return {
    ...real, hasToken: () => true, setToken: () => {},
    openLive: () => { const s = new FakeSocket(); sockets.push(s); return s; },
    api: {
      login: async () => { reach(); return { token: 't' }; },
      changes: async (since: number) => { reach(); return { items: [...server.rows.values()].filter((r) => r.rev > since).sort((a, b) => a.rev - b.rev), cursor: server.rev, more: false }; },
      save: async (ops: ItemOp[]): Promise<ItemResult[]> => {
        reach();
        if (server.readOnly) throw new real.ApiError(503, 'daily limit');
        server.saves++;
        return ops.map((op) => {
          const cur = server.rows.get(op.id);
          if (op.base === 0 ? cur : !cur || cur.rev !== op.base || cur.deleted) return { id: op.id, ok: false, current: cur ?? null };
          return { id: op.id, ok: true, rev: server.put(op).rev };
        });
      },
      purge: async (ids: string[]) => { for (const id of ids) server.put({ id, data: '', deleted: true }); return ids; },
    },
  };
});

const { decryptItem, encryptItem, importVaultKey, newVaultKey } = await import('@/lib/crypto');
const { cache } = await import('@/lib/idb');
const { flush, pull, purgeForever, save, startSync, stopSync } = await import('@/vault/sync');
const ops = await import('@/vault/ops');
const { getEntry, useVault } = await import('@/vault/store');
const { DEFAULT_SETTINGS } = await import('@/vault/types');
type Note = import('@/vault/types').Note;

const key = await importVaultKey(newVaultKey());
const notices: string[] = [];
const events = Object.assign(new EventTarget(), { visibilityState: 'visible' });
vi.stubGlobal('document', events);
vi.stubGlobal('window', new EventTarget());

const open = async (online = true) => {
  useVault.setState({ entries: new Map(), settings: DEFAULT_SETTINGS, sync: 'saved' });
  await startSync({ key, online, signIn: async () => {}, onNotice: (m) => notices.push(m), onSignedOut: () => {} });
};
const stored = async (id: string) => (await decryptItem<{ body: string }>(key, id, server.rows.get(id)!.data)).body;
const note = (id: string) => getEntry(id) as Note;
/** Another device edits the note. */
const remoteEdit = async (n: Note, body: string, at = Date.now(), more: Partial<Note> = {}) => {
  const { id, rev: _r, trashedAt: _t, ...rest } = n;
  server.put({ id, data: await encryptItem(key, id, { ...rest, body, modified: at, edited: at, ...more }) });
};

beforeEach(async () => {
  await stopSync();
  await cache.clear();
  Object.assign(server, { rows: new Map(), rev: 0, down: false, readOnly: false, saves: 0 });
  notices.length = 0;
  sockets.length = 0;
  await open();
});

describe('saving', () => {
  it('stores ciphertext only, then clears the draft', async () => {
    const n = ops.createNote({ name: 'Private title', body: 'secret text' });
    await flush();
    expect(await stored(n.id)).toBe('secret text');
    expect(atob(server.rows.get(n.id)!.data)).not.toMatch(/secret|Private/);
    expect(await cache.allDrafts()).toEqual([]);
    expect(useVault.getState().sync).toBe('saved');
    expect(note(n.id).rev).toBe(1);
  });

  it('keeps edits made while a save is in flight', async () => {
    const n = ops.createNote({ name: 'n', body: 'v1' });
    const first = flush();
    await new Promise((r) => setTimeout(r));
    ops.setBody(n.id, 'v2');
    await first;
    await flush();
    expect(await stored(n.id)).toBe('v2');
  });

  it('survives an outage and a restart without losing or duplicating the edit', async () => {
    const n = ops.createNote({ name: 'n', body: 'v1' });
    await flush();
    server.down = true;
    ops.setBody(n.id, 'offline edit');
    await flush();
    expect(useVault.getState().sync).toBe('offline');
    const drafts = await cache.allDrafts();
    expect(drafts.length).toBe(1);
    expect(drafts[0]!.data).not.toContain('offline');
    await stopSync();
    await open(false);
    expect(note(n.id).body).toBe('offline edit');
    server.down = false;
    await flush();
    expect(await stored(n.id)).toBe('offline edit');
    expect(server.rows.size).toBe(1);
    expect(await cache.allDrafts()).toEqual([]);
  });
});

describe('nothing to send', () => {
  it('still saves later edits after a save or pull that had nothing to do', async () => {
    await save();
    await pull();
    await save();
    const n = ops.createNote({ name: 'Later', body: 'must arrive' });
    await save();
    expect(await stored(n.id)).toBe('must arrive');
    expect(useVault.getState().sync).toBe('saved');
  });
});

describe('two devices', () => {
  it('picks up remote edits', async () => {
    const n = ops.createNote({ name: 'n', body: 'v1' });
    await flush();
    await remoteEdit(n, 'from phone');
    await pull();
    expect(note(n.id).body).toBe('from phone');
  });

  it('the later edit wins when this device edited last, and nothing is duplicated', async () => {
    const n = ops.createNote({ name: 'n', body: 'v1' });
    await flush();
    await remoteEdit(note(n.id), 'theirs', Date.now() - 60_000);
    ops.setBody(n.id, 'mine');
    await flush();
    expect(note(n.id).body).toBe('mine');
    expect(await stored(n.id)).toBe('mine');
    expect(server.rows.size).toBe(1);
    expect(useVault.getState().entries.size).toBe(1);
    expect(useVault.getState().sync).toBe('saved');
    expect(await cache.allDrafts()).toEqual([]);
    expect(notices).toEqual([]);
  });

  it('the later edit wins when the other device edited last, and says so', async () => {
    const n = ops.createNote({ name: 'n', body: 'v1' });
    await flush();
    ops.setBody(n.id, 'mine');
    await remoteEdit(note(n.id), 'theirs', Date.now() + 60_000);
    await flush();
    expect(note(n.id).body).toBe('theirs');
    expect(await stored(n.id)).toBe('theirs');
    expect(useVault.getState().entries.size).toBe(1);
    expect(await cache.allDrafts()).toEqual([]);
    expect(notices.length).toBe(1);
  });

  it('an old offline edit does not beat a newer one just because it is sent later, even after a restart', async () => {
    const n = ops.createNote({ name: 'n', body: 'v1' });
    await flush();
    server.down = true;
    ops.setBody(n.id, 'old offline edit');
    await flush();
    await stopSync();
    await new Promise((r) => setTimeout(r, 20));
    await remoteEdit(n, 'newer', Date.now());
    await new Promise((r) => setTimeout(r, 20));
    server.down = false;
    await open();
    await flush();
    expect(note(n.id).body).toBe('newer');
    expect(await stored(n.id)).toBe('newer');
    expect(server.rows.size).toBe(1);
  });

  it('the same rule covers renames and the Trash', async () => {
    const [a, b] = [ops.createNote({ name: 'a', body: 'x' }), ops.createNote({ name: 'b', body: 'x' })];
    await flush();
    await remoteEdit(note(a.id), 'x', Date.now() - 60_000, { name: 'older name' });
    await remoteEdit(note(b.id), 'edited after', Date.now() + 60_000);
    ops.renameEntry(a.id, 'newer name');
    ops.trashEntry(b.id);
    await flush();
    expect(note(a.id).name).toBe('newer name');
    expect(note(b.id)).toMatchObject({ trashedAt: null, body: 'edited after' });
  });

  it('an edit made after seeing a version replaces it, even if this clock is behind', async () => {
    const n = ops.createNote({ name: 'n', body: 'v1' });
    await flush();
    const ahead = Date.now() + 3_600_000;
    await remoteEdit(note(n.id), 'from a fast clock', ahead);
    await pull();
    ops.setBody(n.id, 'mine');
    expect(note(n.id).edited).toBeGreaterThan(ahead);
  });

  it('checks that keep working do not postpone or hurry a failing save', async () => {
    const n = ops.createNote({ name: 'n', body: 'v1' });
    await flush();
    server.readOnly = true;
    ops.setBody(n.id, 'waiting');
    await flush();
    expect(useVault.getState().sync).toBe('error');
    for (let i = 0; i < 5; i++) { await pull(); await new Promise((r) => setTimeout(r, 300)); }
    server.readOnly = false;
    await vi.waitFor(async () => expect(await stored(n.id)).toBe('waiting'), 2000);
  });

  it('does not create a copy when both sides wrote the same text', async () => {
    const n = ops.createNote({ name: 'n', body: 'v1' });
    await flush();
    await remoteEdit(n, 'same');
    ops.setBody(n.id, 'same');
    await flush();
    expect(useVault.getState().entries.size).toBe(1);
    expect(notices).toEqual([]);
  });

  it('keeps unsaved text if the note was deleted elsewhere', async () => {
    const n = ops.createNote({ name: 'n', body: 'v1' });
    await flush();
    server.put({ id: n.id, data: '', deleted: true });
    ops.setBody(n.id, 'still needed');
    await flush();
    const left = [...useVault.getState().entries.values()] as Note[];
    expect(left.map((e) => e.body)).toEqual(['still needed']);
  });

  it('removes notes purged elsewhere and purges locally', async () => {
    const [a, b] = [ops.createNote({ name: 'a' }), ops.createNote({ name: 'b' })];
    await flush();
    server.put({ id: a.id, data: '', deleted: true });
    await pull();
    expect(getEntry(a.id)).toBeUndefined();
    ops.trashEntry(b.id);
    await purgeForever([b.id]);
    expect(useVault.getState().entries.size).toBe(0);
    expect(await cache.allItems()).toEqual([]);
  });
});

it('reopens from the local cache and only asks for what is new', async () => {
  for (let i = 0; i < 90; i++) ops.createNote({ name: `n${i}` });
  await flush();
  expect(server.saves).toBeLessThanOrEqual(4);
  await pull();
  await stopSync();
  await open();
  expect(useVault.getState().entries.size).toBe(90);
  expect(await cache.get('cursor')).toBe(90);
});

describe('live connection', () => {
  const tick = () => new Promise((r) => setTimeout(r, 30));

  it('fetches a change as soon as it is announced', async () => {
    const n = ops.createNote({ name: 'n', body: 'v1' });
    await flush();
    expect(sockets.length).toBe(1);
    sockets[0]!.open();
    await tick();
    await remoteEdit(n, 'pushed');
    sockets[0]!.onmessage!({ data: String(server.rev) });
    await vi.waitFor(() => expect(note(n.id).body).toBe('pushed'), 500);
  });

  it('does not miss a change announced while it is already fetching', async () => {
    const n = ops.createNote({ name: 'n', body: 'v1' });
    await flush();
    sockets[0]!.open();
    await tick();
    await remoteEdit(n, 'first');
    const running = pull();
    for (let i = 0; i < 3; i++) await null; // the question has been asked by now
    await remoteEdit(n, 'second');
    sockets[0]!.onmessage!({ data: String(server.rev) });
    await running;
    await tick();
    expect(note(n.id).body).toBe('second');
  });

  it('catches up and reconnects after the connection drops', async () => {
    const n = ops.createNote({ name: 'n', body: 'v1' });
    await flush();
    sockets[0]!.open();
    await tick();
    await remoteEdit(n, 'while away');
    sockets[0]!.close();
    await vi.waitFor(() => expect(note(n.id).body).toBe('while away'), 500);
    await vi.waitFor(() => expect(sockets.length).toBe(2), 2000);
  });

  it('checks its session at once when the server ends the connection', async () => {
    const n = ops.createNote({ name: 'n', body: 'v1' });
    await flush();
    sockets[0]!.open();
    await tick();
    await remoteEdit(n, 'seen by asking');
    sockets[0]!.onmessage!({ data: 'bye' });
    await vi.waitFor(() => expect(note(n.id).body).toBe('seen by asking'), 500);
    expect(sockets[0]!.readyState).toBe(3);
  });

  it('is closed while hidden and when the vault locks', async () => {
    sockets[0]!.open();
    events.visibilityState = 'hidden';
    events.dispatchEvent(new Event('visibilitychange'));
    expect(sockets[0]!.readyState).toBe(3);
    events.visibilityState = 'visible';
    events.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(sockets.length).toBe(2), 500);
    await stopSync();
    expect(sockets[1]!.readyState).toBe(3);
    await tick();
    expect(sockets.length).toBe(2);
  });
});
