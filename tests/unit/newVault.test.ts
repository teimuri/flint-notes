import { describe, expect, it } from 'vitest';
import type { SetupRequest } from '@shared/api';
import { secretsFromPassword, secretsFromRecoveryKey, unwrapVaultKey } from '@/lib/crypto';
import { toBase64 } from '@/lib/bytes';
import { AlreadyMade, VaultMaker } from '../../obsidian-plugin/src/setup/newVault';

const PASSWORD = 'an invented pass phrase';
const RECOVERY = 'ABCD-EFGH-JKMN-PQRS-TVWX-YZ01-2345-6789';
/** A server that keeps what it is sent. `lose` drops that many answers after the vault was made. */
function server(lose = 0) {
  let made: SetupRequest | null = null; const paths: string[] = [];
  const reply = (status: number, body: unknown) => ({ status, body: new TextEncoder().encode(JSON.stringify(body)).buffer as ArrayBuffer });
  return {
    get made() { return made; }, paths,
    http: async (r: { url: string; body?: string | ArrayBuffer }) => {
      const path = r.url.split('/api/')[1]!; paths.push(path);
      if (path === 'status') return reply(200, made ? { initialized: true, vaultId: 'v', kdf: made.kdf } : { initialized: false });
      if (path === 'login') return (JSON.parse(r.body as string) as { auth: string }).auth === made!.auth ? reply(200, { token: 't2', vaultId: 'v', wrappedKey: made!.wrappedKey }) : reply(403, { error: 'no' });
      made = JSON.parse(r.body as string) as SetupRequest;
      if (lose-- > 0) throw new Error('lost');
      return reply(200, { token: 't', vaultId: 'v', wrappedKey: made.wrappedKey });
    },
  };
}
const at = { url: 'https://flint-notes.sara.workers.dev', code: 'one-time', notBefore: 0 };

describe('a vault made by the Obsidian plugin', () => {
  it('opens with the password and with the recovery key, and neither is sent', async () => {
    const s = server();
    const account = (await new VaultMaker(s.http, at, PASSWORD, RECOVERY).make(() => true))!;
    const sent = s.made!;
    expect(sent.setupToken).toBe('one-time');
    expect(JSON.stringify(sent)).not.toMatch(/invented|ABCD/);
    expect(JSON.stringify(sent)).not.toContain(account.key);
    const [a, b] = [await secretsFromPassword(PASSWORD, sent.kdf), await secretsFromRecoveryKey(RECOVERY)];
    expect(toBase64(await unwrapVaultKey(sent.wrappedKey, a.wrapKey))).toBe(account.key);
    expect(toBase64(await unwrapVaultKey(sent.recoveryWrappedKey, b.wrapKey))).toBe(account.key);
    expect(b.auth).toBe(sent.recoveryAuth);
  });
  it('continues if only the answer was lost, and never takes over a vault made by someone else', async () => {
    const s = server(1);
    const maker = new VaultMaker(s.http, at, PASSWORD, RECOVERY);
    await expect(maker.make(() => true)).rejects.toThrow(/reach the server/);
    expect((await maker.make(() => true))!.token).toBe('t2');
    expect(s.paths.filter((p) => p === 'setup')).toHaveLength(1);
    await expect(new VaultMaker(s.http, at, PASSWORD, RECOVERY).make(() => true)).rejects.toThrow(AlreadyMade);
  });
});
