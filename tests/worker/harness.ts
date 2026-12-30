import { mkdirSync } from 'node:fs';
import { createTestHarness } from 'wrangler';
import type { ItemOp, ItemResult, KdfParams } from '../../shared/api';

export const kdf: KdfParams = { alg: 'argon2id', salt: 'c2FsdHNhbHRzYWx0c2FsdA', m: 65536, t: 3, p: 1 };
export const AUTH = 'a'.repeat(43);
export const RECOVERY_AUTH = 'r'.repeat(43);
export const WRAPPED = 'w'.repeat(80);
export const RECOVERY_WRAPPED = 'x'.repeat(80);

export async function startServer(secrets: Record<string, string> = { SETUP_TOKEN: 'code' }, configPath = './wrangler.jsonc') {
  mkdirSync('dist', { recursive: true });
  const server = createTestHarness({ workers: [{ configPath, secrets }] });
  await server.listen();
  const worker = server.getWorker<any>();
  await worker.applyD1Migrations('DB_MAIN');
  await Promise.all(Array.from({ length: 9 }, (_, i) => worker.applyD1Migrations(`DB_FILES_${i + 1}`)));
  const env = await worker.getEnv();

  let token = '';
  const call = async (method: string, path: string, body?: unknown, opts: { token?: string | null; headers?: Record<string, string> } = {}) => {
    const auth = opts.token === undefined ? token : opts.token;
    const raw = body instanceof Uint8Array;
    return (await server.fetch(`/api/${path}`, {
      method,
      headers: { ...(auth ? { Authorization: `Bearer ${auth}` } : {}), ...opts.headers },
      ...(body === undefined ? {} : { body: raw ? body : JSON.stringify(body) }),
    } as any)) as unknown as Response;
  };
  return {
    server, worker, env, call,
    setToken: (t: string) => { token = t; },
    async setup() {
      const res = await call('POST', 'setup', { setupToken: 'code', kdf, auth: AUTH, wrappedKey: WRAPPED, recoveryAuth: RECOVERY_AUTH, recoveryWrappedKey: RECOVERY_WRAPPED });
      const body = (await res.json()) as { token: string };
      token = body.token;
      return { res, body };
    },
    async save(ops: Partial<ItemOp>[]): Promise<ItemResult[]> {
      const res = await call('POST', 'items', { ops: ops.map((o) => ({ base: 0, data: 'data', trashedAt: null, blob: null, ...o })) });
      if (res.status !== 200) throw new Error(`save failed: ${res.status} ${await res.text()}`);
      return ((await res.json()) as { results: ItemResult[] }).results;
    },
  };
}
export type Server = Awaited<ReturnType<typeof startServer>>;
