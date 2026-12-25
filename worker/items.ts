import type { ChangesResponse, ItemOp, ItemResult, ItemRow } from '../shared/api';
import { MAX_BATCH_OPS, MAX_ITEM_CHARS, TARGET_BATCH_CHARS, TRASH_DAYS } from '../shared/limits';
import { deleteBlobs } from './blobs';
import { type Ctx, type Env, HttpError, Usage, json, readJson } from './env';
import { announce } from './live';

const PAGE_ROWS = 400;
const NEXT_REV = '(SELECT COALESCE(MAX(rev), 0) + 1 FROM items)';

interface DbItem {
  id: string;
  rev: number;
  blob: number | null;
  trashed_at: number | null;
  deleted: number;
  data: string;
}

function toRow(r: DbItem): ItemRow {
  return { id: r.id, rev: r.rev, blob: r.blob, trashedAt: r.trashed_at, deleted: r.deleted === 1, data: r.data };
}

/** Everything that changed after `since`, in pages small enough for the free plan's CPU limit. */
export async function listChanges(c: Ctx): Promise<Response> {
  const since = Number(c.url.searchParams.get('since') ?? 0);
  if (!Number.isSafeInteger(since) || since < 0) throw new HttpError(400, 'Invalid cursor');
  const heads = c.usage.add(
    await c.env.DB_MAIN.prepare('SELECT rev, size FROM items WHERE rev > ?1 ORDER BY rev LIMIT ?2').bind(since, PAGE_ROWS).all<{ rev: number; size: number }>(),
  ).results;
  if (!heads.length) return json({ items: [], cursor: since, more: false } satisfies ChangesResponse);

  let end = 0;
  let total = 0;
  while (end < heads.length && (end === 0 || total + heads[end]!.size <= TARGET_BATCH_CHARS)) total += heads[end++]!.size;
  const cursor = heads[end - 1]!.rev;
  const rows = c.usage.add(
    await c.env.DB_MAIN.prepare('SELECT id, rev, blob, trashed_at, deleted, data FROM items WHERE rev > ?1 AND rev <= ?2 ORDER BY rev').bind(since, cursor).all<DbItem>(),
  ).results;
  const more = end < heads.length || heads.length === PAGE_ROWS;
  return json({ items: rows.map(toRow), cursor, more } satisfies ChangesResponse);
}

function checkOp(op: ItemOp): void {
  const time = (v: unknown) => v === null || (Number.isSafeInteger(v) && (v as number) > 0);
  if (!op || typeof op.id !== 'string' || !/^[\w-]{1,64}$/.test(op.id)) throw new HttpError(400, 'Invalid item id');
  if (!Number.isSafeInteger(op.base) || op.base < 0) throw new HttpError(400, 'Invalid revision');
  if (typeof op.data !== 'string' || !op.data) throw new HttpError(400, 'Invalid item data');
  if (op.data.length > MAX_ITEM_CHARS) throw new HttpError(413, 'This note is too large to save');
  if (!time(op.trashedAt) || !time(op.blob)) throw new HttpError(400, 'Invalid item');
}

/** Saves items. Each one succeeds only if it was based on the latest revision. */
export async function saveItems(c: Ctx): Promise<Response> {
  const { ops, from } = await readJson<{ ops: ItemOp[]; from?: string }>(c.req, MAX_ITEM_CHARS + TARGET_BATCH_CHARS + 100_000);
  if (!Array.isArray(ops) || !ops.length || ops.length > MAX_BATCH_OPS) throw new HttpError(400, 'Invalid batch');
  for (const op of ops) checkOp(op);

  const db = c.env.DB_MAIN;
  const insert = db.prepare(
    `INSERT INTO items (id, rev, size, blob, trashed_at, deleted, data) VALUES (?1, ${NEXT_REV}, ?2, ?3, ?4, 0, ?5)
     ON CONFLICT (id) DO NOTHING RETURNING rev`,
  );
  const update = db.prepare(
    `UPDATE items SET rev = ${NEXT_REV}, size = ?2, trashed_at = ?3, data = ?4 WHERE id = ?1 AND rev = ?5 AND deleted = 0 RETURNING rev`,
  );
  const saved = c.usage.addAll(
    await db.batch<{ rev: number }>(
      ops.map((op) =>
        op.base === 0
          ? insert.bind(op.id, op.data.length, op.blob, op.trashedAt, op.data)
          : update.bind(op.id, op.data.length, op.trashedAt, op.data, op.base),
      ),
    ),
  );

  const newest = Math.max(0, ...saved.flatMap((r) => r.results.map((x) => x.rev)));
  if (newest) announce(c, newest, from);

  const conflicted = ops.filter((_, i) => !saved[i]!.results.length).map((op) => op.id);
  const current = new Map<string, ItemRow>();
  if (conflicted.length) {
    const marks = conflicted.map(() => '?').join(',');
    const rows = c.usage.add(await db.prepare(`SELECT id, rev, blob, trashed_at, deleted, data FROM items WHERE id IN (${marks})`).bind(...conflicted).all<DbItem>());
    for (const r of rows.results) current.set(r.id, toRow(r));
  }
  const results: ItemResult[] = ops.map((op, i) => {
    const rev = saved[i]!.results[0]?.rev;
    return rev !== undefined ? { id: op.id, ok: true, rev } : { id: op.id, ok: false, current: current.get(op.id) ?? null };
  });
  return json({ results });
}

/** Empties rows but keeps their id and a new revision, so other devices learn about the deletion. */
async function purge(env: Env, usage: Usage, rows: { id: string; blob: number | null }[]): Promise<void> {
  if (!rows.length) return;
  const wipe = env.DB_MAIN.prepare(
    `UPDATE items SET rev = ${NEXT_REV}, size = 0, blob = NULL, trashed_at = NULL, deleted = 1, data = '' WHERE id = ?1 AND trashed_at IS NOT NULL`,
  );
  const blobs = rows.flatMap((r) => (r.blob === null ? [] : [r.blob]));
  const mark = env.DB_MAIN.prepare('UPDATE blobs SET state = 2 WHERE id = ?1');
  usage.addAll(await env.DB_MAIN.batch([...rows.map((r) => wipe.bind(r.id)), ...blobs.map((b) => mark.bind(b))]));
  await deleteBlobs(env, usage, blobs);
}

export async function purgeItems(c: Ctx): Promise<Response> {
  const { ids, from } = await readJson<{ ids: string[]; from?: string }>(c.req, 10_000);
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_BATCH_OPS || ids.some((id) => typeof id !== 'string')) throw new HttpError(400, 'Invalid batch');
  const marks = ids.map(() => '?').join(',');
  const rows = c.usage.add(
    await c.env.DB_MAIN.prepare(`SELECT id, blob FROM items WHERE id IN (${marks}) AND trashed_at IS NOT NULL`).bind(...ids).all<{ id: string; blob: number | null }>(),
  ).results;
  await purge(c.env, c.usage, rows);
  if (rows.length) {
    const top = c.usage.add(await c.env.DB_MAIN.prepare('SELECT MAX(rev) AS rev FROM items').all<{ rev: number }>()).results[0]!;
    announce(c, top.rev, from);
  }
  return json({ purged: rows.map((r) => r.id) });
}

/** Nightly: removes items that have been in the Trash for 30 days. */
export async function purgeExpired(env: Env): Promise<void> {
  const cutoff = Date.now() - TRASH_DAYS * 24 * 60 * 60 * 1000;
  const usage = new Usage();
  for (let round = 0; round < 3; round++) {
    const { results } = await env.DB_MAIN.prepare('SELECT id, blob FROM items WHERE trashed_at IS NOT NULL AND trashed_at < ?1 LIMIT 40').bind(cutoff).all<{ id: string; blob: number | null }>();
    if (!results.length) return;
    await purge(env, usage, results);
  }
}
