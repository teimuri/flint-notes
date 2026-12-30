import { STORAGE_DB_COUNT } from '../shared/limits';
import type { Live } from './live';

export interface Env {
  ASSETS: Fetcher;
  DB_MAIN: D1Database;
  LIVE: DurableObjectNamespace<Live>;
  /** R2, for attachments. Without it they go to the storage databases. */
  FILES?: R2Bucket;
  /** One-time code that lets the owner, and nobody else, create the vault. Set by `npm run setup`. */
  SETUP_TOKEN?: string;
  /** Extra origins allowed to call the API, for native app shells. */
  ALLOWED_ORIGINS?: string;
  /** Replaced in tests, so they never reach the real services. */
  CLOUDFLARE_API?: string;
  RELEASES?: string;
  [storage: `DB_FILES_${number}`]: D1Database;
}

export function storageDb(env: Env, n: number): D1Database {
  const db = env[`DB_FILES_${n}`];
  if (!Number.isInteger(n) || n < 1 || n > STORAGE_DB_COUNT || !db) throw new HttpError(500, 'Storage database is not configured');
  return db;
}

export class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly retryAfter?: number) {
    super(message);
  }
}

/** Adds up the D1 rows a request used so the client can show real quota use. */
export class Usage {
  reads = 0;
  writes = 0;
  add<T extends { meta?: unknown }>(result: T): T {
    const meta = result.meta as { rows_read?: number; rows_written?: number } | undefined;
    this.reads += meta?.rows_read ?? 0;
    this.writes += meta?.rows_written ?? 0;
    return result;
  }
  addAll<T extends { meta?: unknown }>(results: T[]): T[] {
    for (const r of results) this.add(r);
    return results;
  }
}

export interface Ctx {
  req: Request;
  env: Env;
  url: URL;
  usage: Usage;
  /** Keeps work going after the reply has been sent. */
  after: (work: Promise<unknown>) => void;
}

export function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function readJson<T>(req: Request, maxBytes: number): Promise<T> {
  const declared = Number(req.headers.get('Content-Length') ?? 0);
  if (declared > maxBytes) throw new HttpError(413, 'Request is too large');
  const text = await req.text();
  if (text.length > maxBytes) throw new HttpError(413, 'Request is too large');
  try {
    const value = JSON.parse(text) as unknown;
    if (value === null || typeof value !== 'object') throw new Error();
    return value as T;
  } catch {
    throw new HttpError(400, 'Invalid request');
  }
}

export function requireString(value: unknown, name: string, max: number, min = 1): string {
  if (typeof value !== 'string' || value.length < min || value.length > max) throw new HttpError(400, `Invalid ${name}`);
  return value;
}
