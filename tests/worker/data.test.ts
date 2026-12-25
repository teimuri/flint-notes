import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChangesResponse, StorageResponse } from '../../shared/api';
import { CHUNK_BYTES, CHUNK_OVERHEAD, SHARD_SOFT_CAP_BYTES } from '../../shared/limits';
import { type Server, startServer } from './harness';

let s: Server;
beforeAll(async () => { s = await startServer(); await s.setup(); });
afterAll(async () => { await s.server.close(); });

const usage = (res: Response) => res.headers.get('X-D1-Usage')!.split(',').map(Number) as [number, number];
const changes = async (since: number) => {
  const res = await s.call('GET', `items?since=${since}`);
  return { res, body: (await res.json()) as ChangesResponse };
};
/** Follows pages to the end and returns the newest cursor. */
const latest = async () => {
  let cursor = 0;
  for (let more = true; more;) ({ cursor, more } = (await changes(cursor)).body);
  return cursor;
};
const DAY = 86_400_000;

function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 65536) crypto.getRandomValues(out.subarray(i, Math.min(n, i + 65536)));
  return out;
}

async function upload(parts: Uint8Array[]): Promise<{ blob: number; shard: number }> {
  const size = parts.reduce((n, p) => n + p.length, 0);
  const res = await s.call('POST', 'blobs', { size, chunks: parts.length });
  if (res.status !== 200) throw new Error(String(res.status));
  const ticket = (await res.json()) as { blob: number; shard: number };
  for (const [i, p] of parts.entries()) expect((await s.call('PUT', `blobs/${ticket.blob}/${i}`, p)).status).toBe(200);
  expect((await s.call('POST', `blobs/${ticket.blob}/complete`)).status).toBe(200);
  return ticket;
}

describe('items', () => {
  it('creates, updates and lists only what changed', async () => {
    const [a, b] = await s.save([{ id: 'a', data: 'A1' }, { id: 'b', data: 'B1' }]);
    expect(a).toMatchObject({ ok: true });
    const first = (await changes(0)).body;
    expect(first.items.map((i) => i.id)).toEqual(['a', 'b']);
    const [a2] = await s.save([{ id: 'a', base: (a as any).rev, data: 'A2' }]);
    expect(a2).toMatchObject({ ok: true });
    const delta = (await changes((b as any).rev)).body;
    expect(delta.items).toMatchObject([{ id: 'a', data: 'A2', deleted: false }]);
  });

  it('rejects a stale edit and returns the current version', async () => {
    const [n] = await s.save([{ id: 'c1', data: 'v1' }]);
    const rev = (n as any).rev;
    await s.save([{ id: 'c1', base: rev, data: 'v2' }]);
    const [stale] = await s.save([{ id: 'c1', base: rev, data: 'mine' }]);
    expect(stale).toMatchObject({ ok: false, current: { data: 'v2' } });
    const [dupe] = await s.save([{ id: 'c1', base: 0, data: 'mine' }]);
    expect(dupe).toMatchObject({ ok: false, current: { data: 'v2' } });
    const [ghost] = await s.save([{ id: 'never-existed', base: 5, data: 'x' }]);
    expect(ghost).toEqual({ id: 'never-existed', ok: false, current: null });
  });

  it('spends almost nothing on idle polls and two rows per save', async () => {
    const [n] = await s.save([{ id: 'cost', data: 'v1' }]);
    const rev = (n as any).rev;
    expect(usage((await changes(rev)).res)[0]).toBeLessThanOrEqual(2);
    const res = await s.call('POST', 'items', { ops: [{ id: 'cost', base: rev, data: 'v2', trashedAt: null, blob: null }] });
    const [reads, writes] = usage(res);
    expect(writes).toBeLessThanOrEqual(2);
    expect(reads).toBeLessThanOrEqual(5);
  });

  it('pages large results without losing or repeating rows', async () => {
    const start = await latest();
    const big = 'x'.repeat(300_000);
    for (let i = 0; i < 3; i++) await s.save(Array.from({ length: 3 }, (_, j) => ({ id: `big-${i}-${j}`, data: big })));
    const seen: string[] = [];
    let cursor = start;
    let pages = 0;
    for (let more = true; more; pages++) {
      const { body } = await changes(cursor);
      expect(body.items.reduce((n, i) => n + i.data.length, 0)).toBeLessThanOrEqual(1_000_000);
      seen.push(...body.items.map((i) => i.id));
      cursor = body.cursor;
      more = body.more;
    }
    expect(pages).toBe(3);
    expect(new Set(seen).size).toBe(9);
    expect(seen.length).toBe(9);
  });

  it('pages through more rows than fit one scan', async () => {
    const start = await latest();
    for (let i = 0; i < 11; i++) await s.save(Array.from({ length: 40 }, (_, j) => ({ id: `many-${i}-${j}` })));
    let cursor = start;
    let count = 0;
    for (let more = true; more;) {
      const { body } = await changes(cursor);
      count += body.items.length;
      cursor = body.cursor;
      more = body.more;
    }
    expect(count).toBe(440);
  });

  it('accepts a near-limit note and refuses an oversized one', async () => {
    expect((await s.save([{ id: 'huge', data: 'h'.repeat(1_900_000) }]))[0]).toMatchObject({ ok: true });
    expect((await s.call('POST', 'items', { ops: [{ id: 'huge2', base: 0, data: 'h'.repeat(1_900_001), trashedAt: null, blob: null }] })).status).toBe(413);
  });

  it('rejects malformed input', async () => {
    const op = { id: 'ok', base: 0, data: 'x', trashedAt: null, blob: null };
    for (const bad of [{ ops: [] }, { ops: [{ ...op, id: 'has space' }] }, { ops: [{ ...op, base: -1 }] }, { ops: [{ ...op, data: '' }] }, { ops: [{ ...op, trashedAt: 'x' }] }, { ops: Array(41).fill(op) }]) {
      expect((await s.call('POST', 'items', bad)).status).toBe(400);
    }
    expect((await s.call('GET', 'items?since=abc')).status).toBe(400);
  });
});

describe('attachments', () => {
  it('round-trips a multi-chunk file exactly and caches it privately', async () => {
    const parts = [randomBytes(CHUNK_BYTES + CHUNK_OVERHEAD), randomBytes(CHUNK_BYTES + CHUNK_OVERHEAD), randomBytes(1234)];
    const { blob, shard } = await upload(parts);
    expect(shard).toBe(1);
    for (const [i, p] of parts.entries()) {
      const res = await s.call('GET', `blobs/${blob}/${i}`);
      expect(Buffer.compare(Buffer.from(await res.arrayBuffer()), Buffer.from(p))).toBe(0);
      expect(res.headers.get('Cache-Control')).toContain('private');
    }
    expect((await s.call('GET', `blobs/${blob}/3`)).status).toBe(404);
    expect((await s.call('PUT', `blobs/${blob}/0`, randomBytes(10))).status).toBe(409);
  });

  it('refuses to finish an incomplete upload, and oversized chunks', async () => {
    const { blob } = (await (await s.call('POST', 'blobs', { size: 200, chunks: 2 })).json()) as { blob: number };
    await s.call('PUT', `blobs/${blob}/0`, randomBytes(100));
    expect((await s.call('POST', `blobs/${blob}/complete`)).status).toBe(409);
    expect((await s.call('PUT', `blobs/${blob}/1`, randomBytes(CHUNK_BYTES + CHUNK_OVERHEAD + 1))).status).toBe(413);
    expect((await s.call('POST', 'blobs', { size: 500_000_000, chunks: 700 })).status).toBe(413);
  });

  it('rolls over to the next database before the cap, and reports when all are full', async () => {
    const main = s.env.DB_MAIN;
    await main.prepare('UPDATE shards SET bytes = ?1 WHERE n <= 3').bind(SHARD_SOFT_CAP_BYTES - 1000).run();
    expect((await upload([randomBytes(5000)])).shard).toBe(4);
    await main.prepare('UPDATE shards SET bytes = ?1').bind(SHARD_SOFT_CAP_BYTES).run();
    const full = await s.call('POST', 'blobs', { size: 10, chunks: 1 });
    expect(full.status).toBe(507);
    await main.prepare('UPDATE shards SET bytes = COALESCE((SELECT SUM(bytes) FROM blobs WHERE shard = n), 0)').run();
  });

  it('reports real sizes for all ten databases', async () => {
    const report = (await (await s.call('GET', 'storage')).json()) as StorageResponse;
    expect(report.main.bytes).toBeGreaterThan(1_000_000);
    expect(report.shards).toHaveLength(9);
    expect(report.shards[0]!.bytes).toBeGreaterThan(1_500_000);
    expect(report.shards[0]!.files).toBeGreaterThan(0);
  });
});

describe('Trash', () => {
  it('purges trashed items, their chunks and their reserved space, leaving a tombstone', async () => {
    const { blob, shard } = await upload([randomBytes(9000)]);
    const before = await s.env.DB_MAIN.prepare('SELECT bytes FROM shards WHERE n = ?1').bind(shard).first();
    await s.save([{ id: 'pic', blob, trashedAt: Date.now() }, { id: 'live-note' }]);
    const res = await s.call('POST', 'items/purge', { ids: ['pic', 'live-note'] });
    expect(await res.json()).toEqual({ purged: ['pic'] });
    const row = await s.env.DB_MAIN.prepare("SELECT deleted, data, blob FROM items WHERE id = 'pic'").first();
    expect(row).toEqual({ deleted: 1, data: '', blob: null });
    const after = await s.env.DB_MAIN.prepare('SELECT bytes FROM shards WHERE n = ?1').bind(shard).first();
    expect(after.bytes).toBeLessThan(before.bytes);
    expect((await s.env[`DB_FILES_${shard}`].prepare('SELECT COUNT(*) n FROM chunks WHERE k = ?1').bind(blob * 10_000).first()).n).toBe(0);
    expect((await s.call('GET', `blobs/${blob}/0`)).status).toBe(404);
  });

  it('nightly job removes only items older than 30 days, plus abandoned uploads', async () => {
    await s.save([{ id: 'old', trashedAt: Date.now() - 31 * DAY }, { id: 'recent', trashedAt: Date.now() - 29 * DAY }]);
    const { blob } = (await (await s.call('POST', 'blobs', { size: 100, chunks: 1 })).json()) as { blob: number };
    await s.env.DB_MAIN.prepare('UPDATE blobs SET created_at = ?1 WHERE id = ?2').bind(Date.now() - 2 * DAY, blob).run();
    await s.worker.scheduled({ cron: '17 3 * * *' });
    const rows = await s.env.DB_MAIN.prepare("SELECT id, deleted FROM items WHERE id IN ('old', 'recent') ORDER BY id").all();
    expect(rows.results).toEqual([{ id: 'old', deleted: 1 }, { id: 'recent', deleted: 0 }]);
    expect(await s.env.DB_MAIN.prepare('SELECT id FROM blobs WHERE id = ?1').bind(blob).first()).toBeNull();
  });
});
