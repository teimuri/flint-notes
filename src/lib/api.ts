import type {
  BlobRequest, BlobTicket, ChangesResponse, ItemOp, ItemResult, PasswordRequest, RecoveryKeyRequest, SessionResponse, SetupRequest, StatusResponse, StorageResponse,
} from '@shared/api';
import { CHUNK_BYTES, piecesOf } from '@shared/limits';

import type { HttpReply, HttpRequest } from './cloudflare';
import { serverAddress } from './native';
/** Where the API lives. In a browser it is the page's own address. The apps are told it when they are set up. */
export const apiBase = (): string => serverAddress;

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
  /** True when the request never reached a decision, so retrying later makes sense. */
  get transient(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

let token: string | null = null;
export const setToken = (value: string | null): void => { token = value; };
export const hasToken = (): boolean => token !== null;

/* D1 rows used today by this device, from the counters the Worker attaches to each response. */
const USAGE_KEY = 'flint.usage';
export interface DayUsage { day: string; reads: number; writes: number }
const today = () => new Date().toISOString().slice(0, 10);
export function usageToday(): DayUsage {
  try {
    const u = JSON.parse(localStorage.getItem(USAGE_KEY) ?? 'null') as DayUsage | null;
    if (u?.day === today()) return u;
  } catch { /* start over */ }
  return { day: today(), reads: 0, writes: 0 };
}
function recordUsage(header: string | null): void {
  if (!header) return;
  const [reads = 0, writes = 0] = header.split(',').map(Number);
  const u = usageToday();
  localStorage.setItem(USAGE_KEY, JSON.stringify({ day: u.day, reads: u.reads + reads, writes: u.writes + writes }));
}

interface CallOptions { body?: unknown; type?: string; headers?: Record<string, string>; keepalive?: boolean; signal?: AbortSignal }

async function call(method: string, path: string, opts: CallOptions = {}): Promise<Response> {
  const headers: Record<string, string> = { ...opts.headers };
  if (token) headers.Authorization = `Bearer ${token}`;
  let body: BodyInit | undefined;
  if (opts.body instanceof Uint8Array) {
    body = opts.body as Uint8Array<ArrayBuffer>;
    headers['Content-Type'] = 'application/octet-stream';
  } else if (opts.type) {
    body = opts.body as string;
    headers['Content-Type'] = opts.type;
  } else if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers['Content-Type'] = 'application/json';
  }
  // A stalled connection must fail, so the next attempt can go out. Repeating a save that did arrive is harmless.
  const limit = AbortSignal.timeout(/^(blobs|cloudflare|release)\//.test(path) ? 120_000 : 30_000);
  const signal = opts.signal ? AbortSignal.any([opts.signal, limit]) : limit;
  let res: Response;
  try {
    res = await fetch(`${apiBase()}/api/${path}`, { method, headers, body, keepalive: opts.keepalive, signal, credentials: 'omit' });
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    throw new ApiError(0, "Can't reach the server");
  }
  recordUsage(res.headers.get('X-D1-Usage'));
  if (!res.ok) {
    const message = await res.json().then((b: { error?: string }) => b.error, () => undefined);
    throw new ApiError(res.status, message ?? `The server returned an error (${res.status})`);
  }
  return res;
}

const get = async <T>(path: string): Promise<T> => (await call('GET', path)).json() as Promise<T>;
const post = async <T>(path: string, body?: unknown, keepalive?: boolean): Promise<T> => (await call('POST', path, { body, keepalive })).json() as Promise<T>;

/** Tells this open app apart from the others, so it is not told about its own changes. New every time, and says nothing about the device. */
const device = crypto.randomUUID();
/** Opens the connection on which the server says at once that something changed. */
export function openLive(): WebSocket {
  const base = (apiBase() || location.origin).replace(/^http/, 'ws');
  return new WebSocket(`${base}/api/live?device=${device}`, ['flint', token ?? '']);
}

export const api = {
  status: () => get<StatusResponse>('status'),
  setup: (r: SetupRequest) => post<SessionResponse>('setup', r),
  login: (proof: { auth: string } | { recoveryAuth: string }) => post<SessionResponse>('login', proof),
  logout: () => post<{ ok: true }>('logout', undefined, true),
  changePassword: (r: PasswordRequest) => post<SessionResponse>('password', r),
  changeRecoveryKey: (r: RecoveryKeyRequest) => post<{ ok: true }>('recovery-key', r),
  changes: (since: number) => get<ChangesResponse>(`items?since=${since}`),
  save: async (ops: ItemOp[]) => (await post<{ results: ItemResult[] }>('items', { ops, from: device })).results,
  purge: async (ids: string[]) => (await post<{ purged: string[] }>('items/purge', { ids, from: device })).purged,
  createBlob: (plain: number) => {
    const { sealed, chunks } = piecesOf(plain, CHUNK_BYTES);
    return post<BlobTicket>('blobs', { size: sealed, chunks, plain } satisfies BlobRequest);
  },
  putChunk: async (blob: number, index: number, data: Uint8Array) => { await call('PUT', `blobs/${blob}/${index}`, { body: data }); },
  completeBlob: (blob: number) => post<{ ok: true }>(`blobs/${blob}/complete`),
  getChunk: async (blob: number, index: number, signal?: AbortSignal) =>
    new Uint8Array(await (await call('GET', `blobs/${blob}/${index}`, { signal })).arrayBuffer()),
  storage: () => get<StorageResponse>('storage'),
  /** For updates in a browser. The server passes these on, see worker/update.ts. */
  release: async (path: string) => new Uint8Array(await (await call('GET', `release/${path}`)).arrayBuffer()),
  cloudflare: async (r: HttpRequest): Promise<HttpReply> => {
    try {
      const res = await call(r.method, `cloudflare${r.path}`, { body: r.body, type: r.type, headers: { 'X-Cloudflare-Key': r.token } });
      return { status: Number(res.headers.get('X-Cloudflare-Status')), body: await res.text() };
    } catch (err) {
      if (err instanceof ApiError && err.transient) return { status: err.status, body: '' };
      throw err;
    }
  },
};
