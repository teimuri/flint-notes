import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BlobTicket, StorageResponse } from '../../shared/api';
import { CHUNK_BYTES, CHUNK_OVERHEAD, R2_CAP_BYTES, R2_PIECE_BYTES, piecesOf } from '../../shared/limits';
import { configWithR2 } from '../r2.mjs';
import { type Server, startServer } from './harness';

let s: Server;
beforeAll(async () => { s = await startServer(undefined, configWithR2()); await s.setup(); });
afterAll(async () => { await s.server.close(); });

const reserve = async (plain: number, old = false): Promise<BlobTicket> => {
  const { sealed, chunks } = piecesOf(plain, CHUNK_BYTES);
  const res = await s.call('POST', 'blobs', { size: sealed, chunks, ...(old ? {} : { plain }) });
  expect(res.status).toBe(200);
  return await res.json() as BlobTicket;
};
/** Sends a file as the apps do. `old` is an app from before R2. */
async function upload(plain: number, old = false) {
  const ticket = await reserve(plain, old);
  const piece = ticket.pieceBytes ?? CHUNK_BYTES;
  const parts = Array.from({ length: Math.ceil(plain / piece) }, (_, i) => new Uint8Array(randomBytes(Math.min(piece, plain - i * piece) + CHUNK_OVERHEAD)));
  for (const [i, p] of parts.entries()) expect((await s.call('PUT', `blobs/${ticket.blob}/${i}`, p)).status).toBe(200);
  expect((await s.call('POST', `blobs/${ticket.blob}/complete`)).status).toBe(200);
  return { ...ticket, parts };
}
const total = () => s.env.DB_MAIN.prepare('SELECT bytes, files FROM bucket').first();
const names = async () => (await s.env.FILES.list()).objects.map((o: { key: string }) => o.key) as string[];

describe('attachments in R2', () => {
  it('stores a file in large pieces, exactly, and nothing in the databases', async () => {
    const { blob, shard, pieceBytes, parts } = await upload(R2_PIECE_BYTES * 2 + 1234);
    expect({ shard, pieceBytes, count: parts.length }).toEqual({ shard: 0, pieceBytes: R2_PIECE_BYTES, count: 3 });
    for (const [i, p] of parts.entries()) {
      const res = await s.call('GET', `blobs/${blob}/${i}`);
      expect(Buffer.compare(Buffer.from(await res.arrayBuffer()), Buffer.from(p))).toBe(0);
      expect(res.headers.get('Cache-Control')).toContain('private');
    }
    expect((await s.call('GET', `blobs/${blob}/0`, undefined, { token: null })).status).toBe(401);
    expect((await s.call('GET', `blobs/${blob}/3`)).status).toBe(404);
    expect((await s.call('PUT', `blobs/${blob}/0`, randomBytes(10))).status).toBe(409);
    expect((await s.env.DB_FILES_1.prepare('SELECT COUNT(*) AS n FROM chunks').first()).n).toBe(0);
  });

  it('takes files from older apps, in the pieces they send', async () => {
    const { shard, pieceBytes, blob, parts } = await upload(CHUNK_BYTES * 2 + 5, true);
    expect({ shard, pieceBytes, count: parts.length }).toEqual({ shard: 0, pieceBytes: undefined, count: 3 });
    expect((await (await s.call('GET', `blobs/${blob}/2`)).arrayBuffer()).byteLength).toBe(5 + CHUNK_OVERHEAD);
  });

  it('does not accept an incomplete, cut off or oversized upload', async () => {
    const { blob } = await reserve(R2_PIECE_BYTES + 100);
    await s.call('PUT', `blobs/${blob}/0`, new Uint8Array(randomBytes(R2_PIECE_BYTES + CHUNK_OVERHEAD)));
    expect((await s.call('POST', `blobs/${blob}/complete`)).status).toBe(409);
    await s.call('PUT', `blobs/${blob}/1`, new Uint8Array(randomBytes(50)));
    expect((await s.call('POST', `blobs/${blob}/complete`)).status).toBe(409);
    expect((await s.call('PUT', `blobs/${blob}/1`, new Uint8Array(randomBytes(R2_PIECE_BYTES + CHUNK_OVERHEAD + 1)))).status).toBe(413);
    await s.call('PUT', `blobs/${blob}/1`, new Uint8Array(randomBytes(100 + CHUNK_OVERHEAD)));
    expect((await s.call('POST', `blobs/${blob}/complete`)).status).toBe(200);
    expect((await s.call('POST', 'blobs', { size: 10, chunks: 1, plain: 101 * 1024 * 1024 })).status).toBe(413);
    for (const plain of [0, -1, 1.5, 'x']) expect((await s.call('POST', 'blobs', { size: 10, chunks: 1, plain })).status).toBe(400);
  });

  it('removes files that leave the Trash, and abandoned uploads', async () => {
    const before = await total();
    const { blob } = await upload(R2_PIECE_BYTES + 9);
    expect((await total()).files).toBe(before.files + 1);
    await s.save([{ id: 'pic', blob, trashedAt: Date.now() }]);
    await s.call('POST', 'items/purge', { ids: ['pic'] });
    const left = await reserve(50);
    await s.call('PUT', `blobs/${left.blob}/0`, new Uint8Array(randomBytes(50 + CHUNK_OVERHEAD)));
    await s.env.DB_MAIN.prepare('UPDATE blobs SET created_at = 1 WHERE id = ?1').bind(left.blob).run();
    await s.worker.scheduled({ cron: '17 3 * * *' });
    expect((await names()).filter((k) => k.startsWith(`${blob}/`) || k.startsWith(`${left.blob}/`))).toEqual([]);
    expect(await total()).toEqual(before);
    expect((await s.call('GET', `blobs/${blob}/0`)).status).toBe(404);
  });

  it('switched off, new files go to the databases and files in R2 still open', async () => {
    const { blob, parts } = await upload(300);
    await s.env.DB_MAIN.prepare('UPDATE bucket SET enabled = 0').run();
    expect((await upload(300)).shard).toBe(1);
    expect((await upload(300, true)).shard).toBe(1);
    expect(Buffer.compare(Buffer.from(await (await s.call('GET', `blobs/${blob}/0`)).arrayBuffer()), Buffer.from(parts[0]!))).toBe(0);
    expect(((await (await s.call('GET', 'storage')).json()) as StorageResponse).bucket!.enabled).toBe(false);
    await s.env.DB_MAIN.prepare('UPDATE bucket SET enabled = 1').run();
    expect((await upload(300)).shard).toBe(0);
  });

  it('reports what is in R2, and uses the databases before R2 would cost money', async () => {
    const report = await (await s.call('GET', 'storage')).json() as StorageResponse;
    expect(report.bucket).toEqual({ ...await total(), enabled: true });
    expect(report.bucket!.bytes).toBeGreaterThan(8_000_000);
    await s.env.DB_MAIN.prepare('UPDATE bucket SET bytes = ?1').bind(R2_CAP_BYTES - 1000).run();
    const { shard, pieceBytes, blob, parts } = await upload(CHUNK_BYTES + 77);
    expect({ shard, pieceBytes, count: parts.length }).toEqual({ shard: 1, pieceBytes: CHUNK_BYTES, count: 2 });
    expect(Buffer.compare(Buffer.from(await (await s.call('GET', `blobs/${blob}/1`)).arrayBuffer()), Buffer.from(parts[1]!))).toBe(0);
  });
});
