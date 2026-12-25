import { create } from 'zustand';
import { type ConfigItem, DEFAULT_SETTINGS, type Entry, type EntryMap, type Item, type Settings } from './types';

export type SyncStatus = 'saved' | 'pending' | 'saving' | 'offline' | 'error';

interface VaultState {
  entries: EntryMap;
  settings: Settings;
  sync: SyncStatus;
  syncMessage: string;
}

export const useVault = create<VaultState>()(() => ({ entries: new Map(), settings: DEFAULT_SETTINGS, sync: 'saved', syncMessage: '' }));

export const getEntries = (): EntryMap => useVault.getState().entries;
export const getSettings = (): Settings => useVault.getState().settings;
export const getItem = (id: string): Item | undefined => getEntries().get(id);
export function getEntry(id: string | null | undefined): Entry | undefined {
  const item = id ? getEntries().get(id) : undefined;
  return item && item.kind !== 'config' ? item : undefined;
}

type ChangeListener = (ids: string[]) => void;
let onLocalChange: ChangeListener = () => {};
/** The sync engine registers here to learn which items need saving. */
export const setLocalChangeListener = (fn: ChangeListener): void => { onLocalChange = fn; };

/** Replaces items in memory. `local` edits are queued for saving; others came from the server. */
export function putItems(items: Item[], origin: 'local' | 'server'): void {
  if (!items.length) return;
  const entries = new Map(getEntries());
  let settings: Settings | undefined;
  for (const given of items) {
    // Always later than the version it replaces, even if this device's clock runs behind.
    const item = origin === 'local' ? { ...given, edited: Math.max(Date.now(), (entries.get(given.id)?.edited ?? 0) + 1) } : given;
    entries.set(item.id, item);
    if (item.kind === 'config') settings = item.settings;
  }
  useVault.setState(settings ? { entries, settings } : { entries });
  if (origin === 'local') onLocalChange(items.map((i) => i.id));
}

export function removeItems(ids: string[]): void {
  const entries = new Map(getEntries());
  for (const id of ids) entries.delete(id);
  useVault.setState({ entries });
}

export function updateSettings(patch: Partial<Settings>): void {
  const current = getItem('config') as ConfigItem | undefined;
  const settings = { ...getSettings(), ...patch };
  putItems([{ kind: 'config', id: 'config', rev: current?.rev ?? 0, trashedAt: null, settings }], 'local');
}
