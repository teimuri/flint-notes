import type { BlobRequest, BlobTicket, StorageResponse } from '../shared/api';
import {
  CHUNK_BYTES, CHUNK_KEY_STRIDE, CHUNK_OVERHEAD, CHUNK_PAGE_SLACK, MAX_FILE_BYTES, R2_CAP_BYTES, R2_PIECE_BYTES, SHARD_SOFT_CAP_BYTES, STORAGE_DB_COUNT, piecesOf,
} from '../shared/limits';
import { type Ctx, type Env, HttpError, type Usage, json, readJson, storageDb } from './env';

interface BlobRow {
  id: number;
  shard: number;
  chunks: number;
  bytes: number;
  state: number;
}

/** Shard and chunk count per stored blob never change, so an isolate can remember them. */
const known = new Map<number, BlobRow>();

/** Attachments in R2. The number stands where others have the number of their storage database. */
const IN_BUCKET = 0;
const bucketKey = (blob: number, index: number): string => `${blob}/${index}`;
function bucketOf(env: Env): R2Bucket {
  if (!env.FILES) throw new HttpError(503, 'This file is stored in R2, but this server is not connected to R2 at the moment');
  return env.FILES;
}

/** Reserves room for a new attachment: in R2 if there is any, otherwise in the first storage database that has space. */
export async function createBlob(c: Ctx): Promise<Response> {
  const asked = await readJson<BlobRequest>(c.req, 1000);
  const { plain } = asked;
  if ([asked.size, asked.chunks, ...(plain === undefined ? [] : [plain])].some((n) => !Number.isSafeInteger(n) || n <= 0)) throw new HttpError(400, 'Invalid attachment');
  const most = piecesOf(MAX_FILE_BYTES, CHUNK_BYTES);
  if (asked.size > most.sealed || asked.chunks > most.chunks || (plain ?? 0) > MAX_FILE_BYTES) throw new HttpError(413, 'This attachment is too large');

  if (c.env.FILES) {
    const { chunks, sealed } = plain === undefined ? { chunks: asked.chunks, sealed: asked.size } : piecesOf(plain, R2_PIECE_BYTES);
    const row = c.usage.add(
      await c.env.DB_MAIN.prepare(
        `INSERT INTO blobs (shard, chunks, bytes, state, created_at)
         SELECT ${IN_BUCKET}, ?1, ?2, 0, ?3 FROM bucket WHERE enabled = 1 AND bytes + ?2 <= ?4 RETURNING id`,
      ).bind(chunks, sealed, Date.now(), R2_CAP_BYTES).all<{ id: number }>(),
    ).results[0];
    if (row) return json({ blob: row.id, shard: IN_BUCKET, ...(plain === undefined ? {} : { pieceBytes: R2_PIECE_BYTES }) } satisfies BlobTicket);
  }

  const { chunks, sealed } = plain === undefined ? { chunks: asked.chunks, sealed: asked.size } : piecesOf(plain, CHUNK_BYTES);
  const row = c.usage.add(
    await c.env.DB_MAIN.prepare(
      `INSERT INTO blobs (shard, chunks, bytes, state, created_at)
       SELECT n, ?1, ?2, 0, ?3 FROM shards WHERE bytes + ?2 <= ?4 ORDER BY n LIMIT 1
       RETURNING id, shard`,
    ).bind(chunks, sealed + chunks * CHUNK_PAGE_SLACK, Date.now(), SHARD_SOFT_CAP_BYTES).all<{ id: number; shard: number }>(),
  ).results[0];
  if (!row) throw new HttpError(507, 'Attachment storage is full. Empty the Trash or remove attachments to free space.');
  return json({ blob: row.id, shard: row.shard, ...(plain === undefined ? {} : { pieceBytes: CHUNK_BYTES }) } satisfies BlobTicket);
}

async function findBlob(c: Ctx, id: number): Promise<BlobRow> {
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(404, 'Attachment not found');
  const hit = known.get(id);
  if (hit) return hit;
  const row = c.usage.add(await c.env.DB_MAIN.prepare('SELECT id, shard, chunks, bytes, state FROM blobs WHERE id = ?1').bind(id).all<BlobRow>()).results[0];
  if (!row || row.state === 2) throw new HttpError(404, 'Attachment not found');
  if (known.size > 500) known.clear();
  known.set(id, row);
  return row;
}

function chunkKey(blob: BlobRow, index: number): number {
  if (!Number.isSafeInteger(index) || index < 0 || index >= blob.chunks) throw new HttpError(404, 'Attachment not found');
  return blob.id * CHUNK_KEY_STRIDE + index;
}

/**
 * Stores one encrypted chunk. R2 takes it as it is. For the databases, the bytes travel to D1 as hex text and SQLite turns them back into a BLOB.
 * D1 would otherwise serialize a BLOB as a JSON array of numbers, which costs more than the free plan's 10 ms CPU.
 */
export async function putChunk(c: Ctx, id: number, index: number): Promise<Response> {
  const blob = await findBlob(c, id);
  if (blob.state !== 0) throw new HttpError(409, 'This attachment is already stored');
  const key = chunkKey(blob, index);
  const declared = Number(c.req.headers.get('Content-Length') ?? 0);
  if (blob.shard === IN_BUCKET) {
    const most = R2_PIECE_BYTES + CHUNK_OVERHEAD;
    if (declared > most) throw new HttpError(413, 'Chunk is too large');
    // Passed on as it arrives, which costs next to no CPU time. That needs a length known in advance.
    const data = declared && c.req.body ? c.req.body : await c.req.arrayBuffer();
    if (data instanceof ArrayBuffer && (!data.byteLength || data.byteLength > most)) throw new HttpError(413, 'Chunk is too large');
    await bucketOf(c.env).put(bucketKey(id, index), data);
    return json({ ok: true });
  }
  if (declared > CHUNK_BYTES + CHUNK_OVERHEAD) throw new HttpError(413, 'Chunk is too large');
  const body = Buffer.from(await c.req.arrayBuffer());
  if (!body.length || body.length > CHUNK_BYTES + CHUNK_OVERHEAD) throw new HttpError(413, 'Chunk is too large');
  c.usage.add(await storageDb(c.env, blob.shard).prepare('INSERT OR REPLACE INTO chunks (k, data) VALUES (?1, unhex(?2))').bind(key, body.toString('hex')).run());
  return json({ ok: true });
}

export async function getChunk(c: Ctx, id: number, index: number): Promise<Response> {
  const blob = await findBlob(c, id);
  const key = chunkKey(blob, index);
  let data: ReadableStream | Buffer;
  if (blob.shard === IN_BUCKET) {
    const found = await bucketOf(c.env).get(bucketKey(id, index));
    if (!found) throw new HttpError(404, 'Attachment not found');
    data = found.body;
  } else {
    const row = c.usage.add(await storageDb(c.env, blob.shard).prepare('SELECT hex(data) AS h FROM chunks WHERE k = ?1').bind(key).all<{ h: string }>()).results[0];
    if (!row) throw new HttpError(404, 'Attachment not found');
    data = Buffer.from(row.h, 'hex');
  }
  return new Response(data, {
    headers: {
      'Content-Type': 'application/octet-stream',
      // Stored chunks never change, so the browser keeps the ciphertext and repeat views cost nothing.
      'Cache-Control': 'private, max-age=31536000, immutable',
    },
  });
}

async function isWholeInBucket(env: Env, blob: BlobRow): Promise<boolean> {
  // A file has at most 134 pieces, so one page of the list is always enough.
  const { objects } = await bucketOf(env).list({ prefix: `${blob.id}/` });
  return objects.length === blob.chunks && objects.reduce((n, o) => n + o.size, 0) === blob.bytes;
}
async function isWholeInDatabase(c: Ctx, blob: BlobRow): Promise<boolean> {
  const first = blob.id * CHUNK_KEY_STRIDE;
  const { results } = c.usage.add(
    await storageDb(c.env, blob.shard).prepare('SELECT COUNT(*) AS n FROM chunks WHERE k BETWEEN ?1 AND ?2').bind(first, first + blob.chunks - 1).all<{ n: number }>(),
  );
  return results[0]!.n === blob.chunks;
}

export async function completeBlob(c: Ctx, id: number): Promise<Response> {
  const blob = await findBlob(c, id);
  if (blob.state === 1) return json({ ok: true });
  if (!(blob.shard === IN_BUCKET ? await isWholeInBucket(c.env, blob) : await isWholeInDatabase(c, blob))) throw new HttpError(409, 'The upload is incomplete');
  c.usage.add(await c.env.DB_MAIN.prepare('UPDATE blobs SET state = 1 WHERE id = ?1 AND state = 0').bind(id).run());
  known.delete(id);
  return json({ ok: true });
}

/** Removes chunks first and the index row last, so an interrupted delete is retried by the nightly job. */
export async function deleteBlobs(env: Env, usage: Usage, ids: number[]): Promise<void> {
  if (!ids.length) return;
  const marks = ids.map(() => '?').join(',');
  const rows = usage.add(await env.DB_MAIN.prepare(`SELECT id, shard, chunks, bytes, state FROM blobs WHERE id IN (${marks})`).bind(...ids).all<BlobRow>()).results;
  const byShard = new Map<number, BlobRow[]>();
  for (const r of rows) byShard.set(r.shard, [...(byShard.get(r.shard) ?? []), r]);
  for (const [shard, blobs] of byShard) {
    if (shard === IN_BUCKET) {
      // Not connected: the files stay on the list, and the nightly job tries again.
      if (!env.FILES) continue;
      const keys = blobs.flatMap((b) => Array.from({ length: b.chunks }, (_, i) => bucketKey(b.id, i)));
      for (let i = 0; i < keys.length; i += 1000) await env.FILES.delete(keys.slice(i, i + 1000));
    } else {
      const db = storageDb(env, shard);
      const del = db.prepare('DELETE FROM chunks WHERE k BETWEEN ?1 AND ?2');
      usage.addAll(await db.batch(blobs.map((b) => del.bind(b.id * CHUNK_KEY_STRIDE, b.id * CHUNK_KEY_STRIDE + CHUNK_KEY_STRIDE - 1))));
    }
    const drop = env.DB_MAIN.prepare('DELETE FROM blobs WHERE id = ?1');
    usage.addAll(await env.DB_MAIN.batch(blobs.map((b) => drop.bind(b.id))));
    for (const b of blobs) known.delete(b.id);
  }
}

/** Nightly: clears uploads abandoned for a day and finishes interrupted deletes. */
export async function cleanUnsettledBlobs(env: Env, usage: Usage): Promise<void> {
  const { results } = await env.DB_MAIN.prepare('SELECT id FROM blobs WHERE state <> 1 AND created_at < ?1 LIMIT 40')
    .bind(Date.now() - 24 * 60 * 60 * 1000).all<{ id: number }>();
  await deleteBlobs(env, usage, results.map((r) => r.id));
}

/** Real size of all ten databases, as reported by D1 itself, and what is in R2. */
export async function storageReport(c: Ctx): Promise<Response> {
  const sizeOf = async (db: D1Database) => (c.usage.add(await db.prepare('SELECT 1').run()).meta as { size_after?: number }).size_after ?? 0;
  const numbers = Array.from({ length: STORAGE_DB_COUNT }, (_, i) => i + 1);
  const [main, totals, ...sizes] = await Promise.all([
    sizeOf(c.env.DB_MAIN),
    c.env.DB_MAIN.prepare('SELECT n, bytes, files FROM shards ORDER BY n').all<{ n: number; bytes: number; files: number }>(),
    ...numbers.map((n) => sizeOf(storageDb(c.env, n))),
  ]);
  c.usage.add(totals);
  const bucket = c.usage.add(await c.env.DB_MAIN.prepare('SELECT bytes, files, enabled FROM bucket').all<{ bytes: number; files: number; enabled: number }>()).results[0];
  const report: StorageResponse = {
    main: { bytes: main },
    shards: totals.results.map((s) => ({ n: s.n, bytes: sizes[s.n - 1] ?? 0, reserved: s.bytes, files: s.files })),
    // Also if R2 is not connected but files are in it, because then the next update must connect it.
    ...(bucket && (c.env.FILES || bucket.files) ? { bucket: { ...bucket, enabled: !!c.env.FILES && bucket.enabled === 1 } } : {}),
  };
  return json(report);
}
