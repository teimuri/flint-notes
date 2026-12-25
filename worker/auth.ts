import { version } from '../package.json';
import { type KdfParams, type PasswordRequest, type RecoveryKeyRequest, SERVER_REVISION, type SessionResponse, type SetupRequest, type StatusResponse } from '../shared/api';
import { type Ctx, type Env, HttpError, json, readJson, requireString } from './env';
import { dismissAll } from './live';

const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_CACHE_MS = 60_000;
const GUARD_WINDOW_MS = 15 * 60 * 1000;
const GUARD_MAX_FAILS = 10;
/** Upper bound on tracked addresses, so failed logins cannot burn the daily write quota. */
const GUARD_MAX_ROWS = 200;
const MAX_BODY = 16_384;

interface VaultRow {
  vault_id: string;
  kdf: string;
  auth_hash: string;
  wrapped_key: string;
  recovery_auth_hash: string;
  recovery_wrapped_key: string;
}

/** Recently verified sessions, so an active client costs at most one session read per minute. */
const sessionCache = new Map<string, number>();
/** Per-isolate failure counts, checked before touching D1. */
const localFails = new Map<string, { fails: number; resetAt: number }>();

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Buffer.from(digest).toString('hex');
}

function sameHash(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function randomToken(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
}

function checkKdf(kdf: unknown): string {
  const k = kdf as KdfParams | null;
  if (!k || k.alg !== 'argon2id' || typeof k.salt !== 'string' || k.salt.length < 20 || k.salt.length > 100) throw new HttpError(400, 'Invalid key settings');
  for (const n of [k.m, k.t, k.p]) if (!Number.isInteger(n) || n < 1 || n > 4_194_304) throw new HttpError(400, 'Invalid key settings');
  return JSON.stringify({ alg: k.alg, salt: k.salt, m: k.m, t: k.t, p: k.p });
}

async function getVault(c: Ctx): Promise<VaultRow | null> {
  const res = c.usage.add(await c.env.DB_MAIN.prepare('SELECT * FROM vault WHERE id = 1').all<VaultRow>());
  return res.results[0] ?? null;
}

/** Groups callers by IPv4 address or IPv6 /64, hashed so no raw address is stored. */
async function callerBucket(req: Request): Promise<string> {
  const ip = req.headers.get('CF-Connecting-IP') ?? 'local';
  const group = ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip;
  return (await sha256(`guard:${group}`)).slice(0, 24);
}

async function assertNotThrottled(c: Ctx, bucket: string): Promise<void> {
  const now = Date.now();
  const local = localFails.get(bucket);
  if (local && local.resetAt > now && local.fails >= GUARD_MAX_FAILS) throw throttled(local.resetAt - now);
  const row = c.usage.add(
    await c.env.DB_MAIN.prepare('SELECT fails, reset_at FROM login_guard WHERE bucket = ?1').bind(bucket).all<{ fails: number; reset_at: number }>(),
  ).results[0];
  if (row && row.reset_at > now && row.fails >= GUARD_MAX_FAILS) throw throttled(row.reset_at - now);
}

function throttled(ms: number): HttpError {
  return new HttpError(429, 'Too many failed attempts. Try again later.', Math.ceil(ms / 1000));
}

async function recordFailure(c: Ctx, bucket: string): Promise<void> {
  const now = Date.now();
  const local = localFails.get(bucket);
  if (localFails.size > 5000) localFails.clear();
  localFails.set(bucket, local && local.resetAt > now ? { fails: local.fails + 1, resetAt: local.resetAt } : { fails: 1, resetAt: now + GUARD_WINDOW_MS });
  c.usage.add(
    await c.env.DB_MAIN.prepare(
      `INSERT INTO login_guard (bucket, fails, reset_at)
       SELECT ?1, 1, ?2 WHERE (SELECT COUNT(*) FROM login_guard) < ?4 OR EXISTS (SELECT 1 FROM login_guard WHERE bucket = ?1)
       ON CONFLICT (bucket) DO UPDATE SET
         fails = CASE WHEN reset_at > ?3 THEN fails + 1 ELSE 1 END,
         reset_at = CASE WHEN reset_at > ?3 THEN reset_at ELSE ?2 END`,
    ).bind(bucket, now + GUARD_WINDOW_MS, now, GUARD_MAX_ROWS).run(),
  );
}

async function clearFailures(c: Ctx, bucket: string): Promise<void> {
  if (!localFails.delete(bucket)) return;
  c.usage.add(await c.env.DB_MAIN.prepare('DELETE FROM login_guard WHERE bucket = ?1').bind(bucket).run());
}

async function openSession(c: Ctx): Promise<{ token: string; expiresAt: number; statement: D1PreparedStatement }> {
  const token = randomToken();
  const expiresAt = Date.now() + SESSION_MS;
  const statement = c.env.DB_MAIN.prepare('INSERT INTO sessions (token_hash, expires_at) VALUES (?1, ?2)').bind(await sha256(token), expiresAt);
  return { token, expiresAt, statement };
}

function bearer(req: Request): string | null {
  // Browsers cannot add headers to a live connection, so it carries the token in its list of protocols.
  if (req.headers.get('Upgrade')) return /^flint, *([\w-]{20,100})$/.exec(req.headers.get('Sec-WebSocket-Protocol') ?? '')?.[1] ?? null;
  const match = /^Bearer ([\w-]{20,100})$/.exec(req.headers.get('Authorization') ?? '');
  return match ? match[1]! : null;
}

export async function requireSession(c: Ctx): Promise<void> {
  const token = bearer(c.req);
  if (!token) throw new HttpError(401, 'Sign-in required');
  const hash = await sha256(token);
  const now = Date.now();
  const cachedAt = sessionCache.get(hash);
  if (cachedAt !== undefined && now - cachedAt < SESSION_CACHE_MS) return;
  const row = c.usage.add(
    await c.env.DB_MAIN.prepare('SELECT expires_at FROM sessions WHERE token_hash = ?1').bind(hash).all<{ expires_at: number }>(),
  ).results[0];
  if (!row || row.expires_at < now) {
    sessionCache.delete(hash);
    throw new HttpError(401, 'Session expired');
  }
  if (sessionCache.size > 100) sessionCache.clear();
  sessionCache.set(hash, now);
}

export async function status(c: Ctx): Promise<Response> {
  const vault = await getVault(c);
  const body: StatusResponse = vault
    ? { server: SERVER_REVISION, version, initialized: true, vaultId: vault.vault_id, kdf: JSON.parse(vault.kdf) as KdfParams }
    : { server: SERVER_REVISION, version, initialized: false };
  return json(body);
}

export async function setup(c: Ctx): Promise<Response> {
  const body = await readJson<SetupRequest>(c.req, MAX_BODY);
  const expected = c.env.SETUP_TOKEN;
  if (!expected) throw new HttpError(403, 'This server has no setup code. Set it up again to finish installing.');
  const bucket = await callerBucket(c.req);
  await assertNotThrottled(c, bucket);
  const given = requireString(body.setupToken, 'setup code', 200, 0);
  if (!sameHash(await sha256(given), await sha256(expected))) {
    await recordFailure(c, bucket);
    throw new HttpError(403, 'That setup code is not correct');
  }
  const vaultId = crypto.randomUUID();
  const now = Date.now();
  const insert = c.env.DB_MAIN.prepare(
    `INSERT INTO vault (id, vault_id, kdf, auth_hash, wrapped_key, recovery_auth_hash, recovery_wrapped_key, created_at, updated_at)
     VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7) ON CONFLICT (id) DO NOTHING`,
  ).bind(
    vaultId,
    checkKdf(body.kdf),
    await sha256(requireString(body.auth, 'credentials', 100, 40)),
    requireString(body.wrappedKey, 'key', 500, 40),
    await sha256(requireString(body.recoveryAuth, 'credentials', 100, 40)),
    requireString(body.recoveryWrappedKey, 'key', 500, 40),
    now,
  );
  const created = c.usage.add(await insert.run());
  if (!created.meta.changes) throw new HttpError(409, 'This vault has already been set up');
  const session = await openSession(c);
  c.usage.add(await session.statement.run());
  const res: SessionResponse = { token: session.token, expiresAt: session.expiresAt, vaultId, wrappedKey: body.wrappedKey };
  return json(res);
}

/** Checks a password or recovery proof, counting failures. Returns the vault row on success. */
async function verify(c: Ctx, proof: { auth?: unknown; recoveryAuth?: unknown }): Promise<VaultRow> {
  const bucket = await callerBucket(c.req);
  await assertNotThrottled(c, bucket);
  const vault = await getVault(c);
  if (!vault) throw new HttpError(409, 'This vault has not been set up yet');
  const viaRecovery = proof?.recoveryAuth !== undefined;
  const given = await sha256(requireString(viaRecovery ? proof.recoveryAuth : proof?.auth, 'credentials', 100, 1));
  if (!sameHash(given, viaRecovery ? vault.recovery_auth_hash : vault.auth_hash)) {
    await recordFailure(c, bucket);
    throw new HttpError(403, viaRecovery ? 'That recovery key is not correct' : 'That password is not correct');
  }
  await clearFailures(c, bucket);
  return vault;
}

export async function login(c: Ctx): Promise<Response> {
  const body = await readJson<{ auth?: string; recoveryAuth?: string }>(c.req, MAX_BODY);
  const vault = await verify(c, body);
  const session = await openSession(c);
  c.usage.add(await session.statement.run());
  const res: SessionResponse = {
    token: session.token,
    expiresAt: session.expiresAt,
    vaultId: vault.vault_id,
    wrappedKey: body.recoveryAuth !== undefined ? vault.recovery_wrapped_key : vault.wrapped_key,
  };
  return json(res);
}

export async function logout(c: Ctx): Promise<Response> {
  const token = bearer(c.req);
  if (token) {
    const hash = await sha256(token);
    sessionCache.delete(hash);
    c.usage.add(await c.env.DB_MAIN.prepare('DELETE FROM sessions WHERE token_hash = ?1').bind(hash).run());
  }
  return json({ ok: true });
}

export async function changePassword(c: Ctx): Promise<Response> {
  const body = await readJson<PasswordRequest>(c.req, MAX_BODY);
  const vault = await verify(c, body.proof);
  const session = await openSession(c);
  const wrappedKey = requireString(body.wrappedKey, 'key', 500, 40);
  c.usage.addAll(
    await c.env.DB_MAIN.batch([
      c.env.DB_MAIN.prepare('UPDATE vault SET kdf = ?1, auth_hash = ?2, wrapped_key = ?3, updated_at = ?4 WHERE id = 1').bind(
        checkKdf(body.kdf),
        await sha256(requireString(body.auth, 'credentials', 100, 40)),
        wrappedKey,
        Date.now(),
      ),
      c.env.DB_MAIN.prepare('DELETE FROM sessions'),
      session.statement,
    ]),
  );
  sessionCache.clear();
  dismissAll(c);
  const res: SessionResponse = { token: session.token, expiresAt: session.expiresAt, vaultId: vault.vault_id, wrappedKey };
  return json(res);
}

export async function changeRecoveryKey(c: Ctx): Promise<Response> {
  const body = await readJson<RecoveryKeyRequest>(c.req, MAX_BODY);
  await verify(c, { auth: body.proof?.auth });
  c.usage.add(
    await c.env.DB_MAIN.prepare('UPDATE vault SET recovery_auth_hash = ?1, recovery_wrapped_key = ?2, updated_at = ?3 WHERE id = 1')
      .bind(await sha256(requireString(body.recoveryAuth, 'credentials', 100, 40)), requireString(body.recoveryWrappedKey, 'key', 500, 40), Date.now())
      .run(),
  );
  return json({ ok: true });
}

export async function cleanAuthTables(env: Env): Promise<void> {
  const now = Date.now();
  await env.DB_MAIN.batch([
    env.DB_MAIN.prepare('DELETE FROM sessions WHERE expires_at < ?1').bind(now),
    env.DB_MAIN.prepare('DELETE FROM login_guard WHERE reset_at < ?1').bind(now),
  ]);
}
