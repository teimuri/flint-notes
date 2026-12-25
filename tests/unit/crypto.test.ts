import { describe, expect, it } from 'vitest';
import {
  WrongKeyError, decryptChunk, decryptItem, encryptChunk, encryptItem, importFileKey, importVaultKey, newFileKey, newKdf, newRecoveryKey, newVaultKey,
  normalizeRecoveryKey, passwordStrength, secretsFromPassword, secretsFromRecoveryKey, unwrapVaultKey, wrapVaultKey,
} from '@/lib/crypto';
import { randomBytes } from '@/lib/bytes';

const key = () => importVaultKey(newVaultKey());

describe('key envelopes', () => {
  it('opens the same vault key with the password or the recovery key, and nothing else', async () => {
    const raw = newVaultKey();
    const kdf = newKdf();
    const recovery = newRecoveryKey();
    const [pw, wrong, rk] = await Promise.all([secretsFromPassword('correct horse battery', kdf), secretsFromPassword('correct horse batterz', kdf), secretsFromRecoveryKey(recovery)]);
    const byPassword = await wrapVaultKey(raw, pw.wrapKey);
    const byRecovery = await wrapVaultKey(raw, rk.wrapKey);
    expect(await unwrapVaultKey(byPassword, pw.wrapKey)).toEqual(raw);
    expect(await unwrapVaultKey(byRecovery, rk.wrapKey)).toEqual(raw);
    await expect(unwrapVaultKey(byPassword, wrong.wrapKey)).rejects.toThrow(WrongKeyError);
    expect(new Set([pw.auth, wrong.auth, rk.auth]).size).toBe(3);
  });

  it('derives the same secrets every time and different ones for a new salt', async () => {
    const kdf = newKdf();
    const [a, b, c] = await Promise.all([secretsFromPassword('pässword', kdf), secretsFromPassword('pa\u0308ssword', kdf), secretsFromPassword('pässword', newKdf())]);
    expect(a.auth).toBe(b.auth);
    expect(a.auth).not.toBe(c.auth);
  });

  it('refuses weakened key settings from a tampered server', async () => {
    await expect(secretsFromPassword('x', { ...newKdf(), m: 1024 })).rejects.toThrow('unsafe');
    await expect(secretsFromPassword('x', { ...newKdf(), t: 1 })).rejects.toThrow('unsafe');
  });

  it('keeps the working key unreadable by scripts', async () => {
    await expect(crypto.subtle.exportKey('raw', await key())).rejects.toThrow();
  });

  it('accepts recovery keys typed loosely', () => {
    const k = newRecoveryKey();
    expect(k).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(normalizeRecoveryKey(k.toLowerCase().replace(/-/g, ' '))).toBe(k.replace(/-/g, ''));
    expect(normalizeRecoveryKey('OIL0'.repeat(8))).toBe('0110'.repeat(8));
    expect(normalizeRecoveryKey('too short')).toBeNull();
  });
});

describe('items and attachments', () => {
  it('round-trips and never repeats ciphertext', async () => {
    const k = await key();
    const value = { name: 'Secret plan', body: '# Héllo 🌍\n'.repeat(500) };
    const a = await encryptItem(k, 'id1', value);
    expect(await decryptItem(k, 'id1', a)).toEqual(value);
    expect(await encryptItem(k, 'id1', value)).not.toBe(a);
    expect(a.length).toBeLessThan(2000);
  });

  it('detects tampering, swapped rows and the wrong key', async () => {
    const k = await key();
    const data = await encryptItem(k, 'id1', { a: 1 });
    await expect(decryptItem(k, 'id2', data)).rejects.toThrow(WrongKeyError);
    await expect(decryptItem(await key(), 'id1', data)).rejects.toThrow(WrongKeyError);
    const flipped = data.slice(0, 60) + (data[60] === 'A' ? 'B' : 'A') + data.slice(61);
    await expect(decryptItem(k, 'id1', flipped)).rejects.toThrow(WrongKeyError);
  });

  it('hides exact length by padding', async () => {
    const k = await key();
    const sizes = await Promise.all(['a', 'ab', 'abcdefgh'].map(async (s) => (await encryptItem(k, 'x', s)).length));
    expect(new Set(sizes).size).toBe(1);
  });

  it('rejects reordered or truncated attachment chunks', async () => {
    const k = await importFileKey(newFileKey());
    const plain = randomBytes(5000);
    const sealed = await encryptChunk(k, plain, 0, 3);
    expect(await decryptChunk(k, sealed, 0, 3)).toEqual(plain);
    await expect(decryptChunk(k, sealed, 1, 3)).rejects.toThrow(WrongKeyError);
    await expect(decryptChunk(k, sealed, 0, 2)).rejects.toThrow(WrongKeyError);
  });

  it('rates passwords sensibly', () => {
    expect(passwordStrength('password').score).toBe(0);
    expect(passwordStrength('aaaaaaaaaaaaaaaa').score).toBe(0);
    expect(passwordStrength('correct horse battery staple').score).toBeGreaterThanOrEqual(2);
  });
});
