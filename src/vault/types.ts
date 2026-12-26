interface Base {
  id: string;
  /** Last revision confirmed by the server; 0 until first saved. */
  rev: number;
  trashedAt: number | null;
  /** When any part of the item was last changed on a device. Decides which version wins a conflict. */
  edited?: number;
  name: string;
  /** Parent folder id, or null at the top level. */
  folder: string | null;
}
export interface Note extends Base { kind: 'note'; body: string; created: number; modified: number }
export interface Folder extends Base { kind: 'folder' }
export interface Attachment extends Base {
  kind: 'file';
  mime: string;
  size: number;
  created: number;
  blob: number;
  key: string;
  chunks: number;
  width?: number;
  height?: number;
}
export type Entry = Note | Folder | Attachment;
export interface ConfigItem { kind: 'config'; id: 'config'; rev: number; trashedAt: null; edited?: number; settings: Settings }
export type Item = Entry | ConfigItem;
export type EntryMap = ReadonlyMap<string, Item>;

export type EditorMode = 'live' | 'source' | 'read';

export interface Settings {
  theme: 'dark' | 'light' | 'system';
  accent: string;
  interfaceFont: string;
  textFont: string;
  monoFont: string;
  fontSize: number;
  lineHeight: number;
  /** Readable line length in characters; 0 uses the full width. */
  lineWidth: number;
  defaultMode: EditorMode;
  spellcheck: boolean;
  lineNumbers: boolean;
  strictLineBreaks: boolean;
  loadRemoteImages: boolean;
  updateLinks: boolean;
  attachmentFolder: string;
  keepOriginalImages: boolean;
  imageMaxSize: number;
  imageQuality: number;
  dailyFolder: string;
  dailyFormat: string;
  dailyTemplate: string;
  templateFolder: string;
  /** Name of the template new notes start from; empty for none. */
  noteTemplate: string;
  dateFormat: string;
  timeFormat: string;
  autoLockMinutes: number;
  pinned: string[];
  /** Kept only if the person says so, to update the server without asking again. */
  cloudflareKey: string;
}

/** Fills in what is missing. Vaults from before 1.4 have the old standard accent colour written in them, which nobody chose. */
export const completeSettings = (s: Partial<Settings>): Settings => ({ ...DEFAULT_SETTINGS, ...s, accent: !s.accent || s.accent === '#8b7cf6' ? DEFAULT_SETTINGS.accent : s.accent });

export const DEFAULT_SETTINGS: Settings = {
  theme: 'dark',
  accent: '#ff8a3d',
  interfaceFont: '',
  textFont: '',
  monoFont: '',
  fontSize: 16,
  lineHeight: 1.6,
  lineWidth: 72,
  defaultMode: 'live',
  spellcheck: true,
  lineNumbers: false,
  strictLineBreaks: false,
  loadRemoteImages: false,
  updateLinks: true,
  attachmentFolder: 'Attachments',
  keepOriginalImages: false,
  imageMaxSize: 2560,
  imageQuality: 0.82,
  dailyFolder: 'Daily Notes',
  dailyFormat: 'YYYY-MM-DD',
  dailyTemplate: '',
  templateFolder: 'Templates',
  noteTemplate: '',
  dateFormat: 'YYYY-MM-DD',
  timeFormat: 'HH:mm',
  autoLockMinutes: 15,
  pinned: [],
  cloudflareKey: '',
};
