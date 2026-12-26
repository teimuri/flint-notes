/**
 * Staying unlocked, in the Mac and Android apps only. The app keeps the vault key on this device, in the Mac's Keychain or
 * under Android's Keystore, until the person locks the vault. The password is never stored, and nothing here is sent anywhere.
 */
import { ask, native, shell } from '../lib/native';

/** `auth` proves to the server that this is the owner. It is derived from the password, which can't be read back from it. */
export interface Kept { vaultId: string; key: string; auth: string }

const CHOICE = 'flint.stayUnlocked';
/** Apps from before 1.6 can't keep a key. A browser has no safe place for one. */
export const canStay = !!native && shell >= 2;
/** On unless the person turned it off on this device. */
export const staysUnlocked = (): boolean => canStay && localStorage.getItem(CHOICE) !== 'no';
export async function setStaysUnlocked(on: boolean): Promise<void> {
  localStorage.setItem(CHOICE, on ? 'yes' : 'no');
  if (!on) await forgetKey();
}

export async function keepKey(kept: Kept): Promise<void> { if (staysUnlocked()) await ask('keep', { text: JSON.stringify(kept) }).catch(() => {}); }
export async function forgetKey(): Promise<void> { if (canStay) await ask('forget').catch(() => {}); }
/** The app answers this once per start. */
export async function keptKey(): Promise<Kept | null> {
  if (!staysUnlocked()) return null;
  try {
    const kept = JSON.parse(await ask<string>('kept') ?? 'null') as Partial<Kept> | null;
    return kept?.vaultId && kept.key && kept.auth ? kept as Kept : null;
  } catch { return null; }
}
