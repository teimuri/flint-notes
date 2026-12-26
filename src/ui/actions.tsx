/** Every named action. The command palette, shortcuts, menus and toolbars all run these. */
import { openSearchPanel } from '@codemirror/search';
import { redo } from '@codemirror/commands';
import type { StateCommand } from '@codemirror/state';
import type { Command, EditorView } from '@codemirror/view';
import { native } from '../lib/native';
import * as edit from '../editor/commands';
import { noteEditor } from '../editor/context';
import { commitAll, currentEditor, editBody, editorFor } from '../editor/hub';
import { setProperty } from '../markdown/properties';
import { formatDate } from '../lib/dates';
import { readDrop } from '../vault/dropped';
import { addAttachment } from '../vault/attachments';
import { splitFrontmatter } from '../markdown/parse';
import { askFor, startNote } from '../templates/startNote';
import { applyTemplate, dailyNote, templateNotes } from '../templates/templates';
import { goToEnd, insertTable } from '../tables/view';
import { getIndex } from '../vault/linkIndex';
import * as ops from '../vault/ops';
import { lock } from '../vault/session';
import { getEntry, getSettings, updateSettings } from '../vault/store';
import type { Entry, Note } from '../vault/types';
import { ConfirmDialog } from './dialogs/Confirm';
import { ImportDialog } from './dialogs/Import';
import { CommandPalette, MovePicker, QuickSwitcher, TemplatePicker } from './dialogs/Pickers';
import { SettingsDialog } from './dialogs/Settings';
import { TrashDialog } from './dialogs/Trash';
import { runExport } from './dialogs/export';
import { openDialog, openSearch, showLeft, showRight, toast, toggleSide, useUi } from './ui';
import * as ws from './workspace';

export const isMac = /Mac|iP(hone|ad|od)/.test(navigator.platform);

export interface AppCommand { id: string; name: string; keys?: string; run: () => void; needsNote?: boolean }

export function withEditor(command: StateCommand | Command): void {
  const id = ws.activeNoteId();
  const view = currentEditor() ?? (id ? editorFor(id) : undefined);
  if (!view) { toast('Open a note in an editing view first'); return; }
  (command as Command)(view as EditorView & Parameters<StateCommand>[0]);
  view.focus();
}

/** Shows what was dragged in from the computer, and imports it into a folder. */
export const importDropped = (data: DataTransfer, into = ''): void => openDialog(<ImportDialog dropped={readDrop(data)} into={into} />);

/** Folder a new note should go in: next to the current one. When new notes start from a template, looking at that template does not make its folder the place for them. */
function currentFolder(): string | null {
  const id = ws.activeNoteId();
  if (getSettings().noteTemplate && templateNotes().some((n) => n.id === id)) return null;
  return id ? (getIndex().parent.get(id) ?? null) : null;
}

/** Without a name the title is ready to type in, unless a template already asked for it. */
export function newNote(folder: string | null = currentFolder(), o: ws.OpenOptions = {}, wanted?: string): void {
  startNote({ name: wanted, folder, from: ws.activeNoteId() }, (name, body, filled) => {
    const note = ops.createNote({ name, folder, body });
    const start = filled && name ? { from: splitFrontmatter(note.body)?.to ?? 0, write: true } : undefined;
    ws.openEntry(note.id, { ...o, reveal: start, mode: getSettings().defaultMode === 'read' ? 'live' : undefined });
    if (!name) useUi.setState({ renaming: `title:${note.id}` });
  });
}
export function newFolder(parent: string | null = null): void {
  const folder = ops.createFolder('New folder', parent);
  showLeft('files');
  useUi.setState({ leftOpen: true, left: 'files', renaming: folder.id });
}
export function openDaily(date = new Date()): void {
  const { note, created } = dailyNote(date);
  ws.openEntry(note.id);
  if (created) toast(`Created ${note.name}`);
}
export function stepDaily(days: number): void {
  const id = ws.activeNoteId();
  const { dailyFormat } = getSettings();
  const name = id ? getEntry(id)?.name : undefined;
  // Find the day this note is for by comparing names, which works with any date format.
  const base = new Date();
  for (let i = 0; name && i < 1500; i++) {
    for (const sign of [1, -1]) {
      const d = new Date();
      d.setDate(d.getDate() + i * sign);
      if (ops.cleanName(formatDate(d, dailyFormat)) === name) { d.setDate(d.getDate() + days); openDaily(d); return; }
    }
  }
  base.setDate(base.getDate() + days);
  openDaily(base);
}

export function applyTemplateTo(noteId: string, template: Note): void {
  const note = getEntry(noteId);
  if (note?.kind !== 'note') return;
  const view = editorFor(noteId);
  const at = view?.state.selection.main.head ?? note.body.length;
  // A note that has no name of its own yet gets asked for one, too.
  askFor(template, { name: /^Untitled( \d+)?$/.test(note.name) ? undefined : note.name, self: noteId }, (name, parent) => {
    if (name && name !== note.name) rename(noteId, name);
    let cursor = 0;
    editBody(noteId, (body) => {
      const r = applyTemplate(body, Math.min(at, body.length), template.body, { title: getEntry(noteId)?.name ?? note.name, parent });
      cursor = r.cursor;
      return r.body;
    });
    if (view?.dom.isConnected) { view.dispatch({ selection: { anchor: Math.min(cursor, view.state.doc.length) }, scrollIntoView: true }); view.focus(); }
  });
}

export function rename(id: string, name: string): void {
  const before = getEntry(id)?.name;
  commitAll();
  const links = ops.renameEntry(id, name);
  if (before !== getEntry(id)?.name && links) toast(`Updated ${links} ${links === 1 ? 'link' : 'links'}`);
}
export function move(id: string, folder: string | null): void {
  commitAll();
  const links = ops.moveEntry(id, folder);
  if (links) toast(`Updated ${links} ${links === 1 ? 'link' : 'links'}`);
}
/** Moves several items, with one Undo for all of them. */
export function moveAll(ids: string[], folder: string | null): void {
  if (ids.length === 1) { move(ids[0]!, folder); return; }
  commitAll();
  const place = (id: string) => ({ id, folder: getIndex().parent.get(id) ?? null, name: getEntry(id)?.name ?? '' });
  const before = ids.map(place).filter((p) => p.folder !== folder && ops.canMove(p.id, folder));
  if (!before.length) return;
  ops.moveEntries(before.map((p) => p.id), folder);
  const given = new Map(before.map((p) => [p.id, getEntry(p.id)?.name]));
  const undo = () => {
    commitAll();
    for (const from of new Set(before.map((p) => p.folder))) ops.moveEntries(before.filter((p) => p.folder === from).map((p) => p.id), from);
    // A name that was taken in the new folder got a number, which goes away again.
    for (const p of before) if (getEntry(p.id)?.name === given.get(p.id)) ops.renameEntry(p.id, p.name);
  };
  toast(`Moved ${count(before.length)} to ${folder ? `"${getEntry(folder)?.name}"` : 'the top level'}`, { action: { label: 'Undo', run: undo } });
}
const count = (n: number) => `${n} ${n === 1 ? 'item' : 'items'}`;
/** Moves several items to the Trash, with one Undo for all of them. */
export function trashAll(ids: string[], done?: () => void): void {
  if (ids.length === 1) { trash(ids[0]!, done); return; }
  const inside = ids.reduce((n, id) => n + (getEntry(id)?.kind === 'folder' ? ops.descendants(getIndex(), id).length : 0), 0);
  const go = () => {
    commitAll();
    for (const id of ids) ops.trashEntry(id);
    ws.closeMissing();
    done?.();
    toast(`Moved ${count(ids.length)} to the Trash`, { action: { label: 'Undo', run: () => ids.forEach(restore) } });
  };
  if (inside) openDialog(<ConfirmDialog title={`Move ${count(ids.length)} to the Trash?`} body={`The ${inside === 1 ? 'item' : `${inside} items`} inside the selected folders will move too. You can restore everything for 30 days.`} action="Move to Trash" danger onConfirm={go} />);
  else go();
}
export function trash(id: string, done?: () => void): void {
  const entry = getEntry(id);
  if (!entry) return;
  const inside = entry.kind === 'folder' ? ops.descendants(getIndex(), id).length : 0;
  const go = () => {
    commitAll();
    ops.trashEntry(id);
    ws.closeMissing();
    done?.();
    toast(`Moved "${entry.name}" to the Trash`, { action: { label: 'Undo', run: () => restore(id) } });
  };
  if (inside) openDialog(<ConfirmDialog title={`Move "${entry.name}" to the Trash?`} body={`The ${inside === 1 ? 'item' : `${inside} items`} inside it will move too. You can restore everything for 30 days.`} action="Move to Trash" danger onConfirm={go} />);
  else go();
}
export function restore(id: string): void { ops.restoreEntry(id, allEntries()); }
export const allEntries = (): Entry[] => [...getIndex().entries.values()].filter((e): e is Entry => e.kind !== 'config');

export function copyText(text: string, what: string): void {
  void navigator.clipboard.writeText(text).then(() => toast(`${what} copied`), () => toast('Copying was blocked', { tone: 'error' }));
}

/** Uploads files and inserts their embeds at the cursor. */
export async function attachFiles(view: EditorView, files: File[], keepOriginal?: boolean): Promise<void> {
  const around = view.state.facet(noteEditor);
  for (const [i, file] of files.entries()) {
    try {
      const { name } = await addAttachment(file, { keepOriginal, onError: (message, retry) => toast(message, { tone: 'error', action: { label: 'Try again', run: retry } }) });
      // The table cell it was meant for was closed in the meantime.
      if (around?.dom.isConnected && !view.dom.isConnected) { view = around; goToEnd(view, false); }
      // Documents and players get a line of their own, and so does anything placed right after another embed.
      const { state } = view;
      const before = state.sliceDoc(state.doc.lineAt(state.selection.main.from).from, state.selection.main.from).trim();
      const ownLine = before !== '' && (before.endsWith(']]') || !file.type.startsWith('image/'));
      edit.insertText(view, `${ownLine ? '\n\n' : ''}![[${name}]]${i < files.length - 1 ? '\n\n' : ''}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'The file could not be added', { tone: 'error' });
    }
  }
}
export function pickAttachment(keepOriginal?: boolean): void {
  const id = ws.activeNoteId();
  const view = currentEditor() ?? (id ? editorFor(id) : undefined);
  if (!view) { toast('Open a note in an editing view first'); return; }
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = 'image/*,application/pdf,audio/*,video/*';
  input.onchange = () => void attachFiles(view, [...(input.files ?? [])], keepOriginal);
  input.click();
}

export function addPropertyTo(id: string): void {
  const taken = new Set(Object.keys(getIndex().parsed.get(id)?.frontmatter?.data ?? {}));
  let name = 'property';
  for (let i = 1; taken.has(name); i++) name = `property ${i}`;
  editBody(id, (body) => setProperty(body, name, ''));
  useUi.setState({ renaming: `prop:${id}:${name}` });
}

const onNote = (fn: (id: string) => void) => () => { const id = ws.activeNoteId(); if (id) fn(id); else toast('Open a note first'); };
const editor = (id: string, name: string, command: StateCommand | Command, keys?: string): AppCommand => ({ id, name, keys, run: () => withEditor(command), needsNote: true });

export const COMMANDS: AppCommand[] = [
  { id: 'switcher', name: 'Quick switcher: open a note', keys: 'Mod+O', run: () => openDialog(<QuickSwitcher />) },
  { id: 'palette', name: 'Command palette', keys: 'Mod+P', run: () => openDialog(<CommandPalette />) },
  { id: 'search', name: 'Search in all notes', keys: 'Mod+Shift+F', run: () => openSearch() },
  { id: 'new-note', name: 'New note', keys: 'Mod+Alt+N', run: () => newNote() },
  { id: 'new-folder', name: 'New folder', run: () => newFolder() },
  { id: 'daily', name: "Open today's daily note", keys: 'Alt+D', run: () => openDaily() },
  { id: 'daily-prev', name: 'Open previous daily note', run: () => stepDaily(-1) },
  { id: 'daily-next', name: 'Open next daily note', run: () => stepDaily(1) },
  { id: 'template', name: 'Insert template', keys: 'Alt+T', run: onNote((id) => openDialog(<TemplatePicker noteId={id} />)), needsNote: true },
  { id: 'graph', name: 'Open graph view', keys: 'Alt+G', run: () => ws.openView({ type: 'graph' }) },
  { id: 'local-graph', name: 'Show local graph', run: () => showRight('graph') },
  { id: 'reading', name: 'Toggle reading view', keys: 'Mod+E', run: ws.toggleReading, needsNote: true },
  { id: 'source', name: 'Toggle source mode', keys: 'Mod+Shift+E', run: ws.toggleSource, needsNote: true },
  { id: 'find', name: 'Find and replace in this note', keys: 'Mod+F', run: () => { const id = ws.activeNoteId(); const v = id ? editorFor(id) : undefined; if (v) openSearchPanel(v); else toast('Switch to an editing view to use find and replace'); }, needsNote: true },
  { id: 'split-right', name: 'Split right', keys: 'Mod+\\', run: () => ws.splitPane('row') },
  { id: 'split-down', name: 'Split down', keys: 'Mod+Shift+\\', run: () => ws.splitPane('col') },
  { id: 'new-tab', name: 'New tab', keys: 'Alt+Enter', run: () => ws.addTab() },
  { id: 'close-tab', name: 'Close tab', keys: 'Alt+W', run: () => { const l = ws.focusedLeaf(); ws.closeTab(l.id, l.active); } },
  { id: 'next-tab', name: 'Next tab', keys: 'Alt+.', run: () => ws.stepTab(1) },
  { id: 'previous-tab', name: 'Previous tab', keys: 'Alt+,', run: () => ws.stepTab(-1) },
  { id: 'back', name: 'Go back', keys: 'Mod+Alt+ArrowLeft', run: () => ws.navigate(-1) },
  { id: 'forward', name: 'Go forward', keys: 'Mod+Alt+ArrowRight', run: () => ws.navigate(1) },
  { id: 'rename', name: 'Rename this note', keys: 'F2', run: onNote((id) => useUi.setState({ renaming: `title:${id}` })), needsNote: true },
  { id: 'move', name: 'Move this note to a folder', run: onNote((id) => openDialog(<MovePicker ids={[id]} />)), needsNote: true },
  { id: 'pin', name: 'Pin or unpin this note', run: onNote((id) => { ops.togglePin(id); toast(getSettings().pinned.includes(id) ? 'Pinned' : 'Unpinned'); }), needsNote: true },
  { id: 'duplicate', name: 'Duplicate this note', run: onNote((id) => { commitAll(); const n = ops.duplicateNote(id); if (n) ws.openEntry(n.id); }), needsNote: true },
  { id: 'copy-link', name: 'Copy link to this note', run: onNote((id) => copyText(`[[${getIndex().linkText(getEntry(id) as Note)}]]`, 'Link')), needsNote: true },
  { id: 'trash-note', name: 'Move this note to the Trash', run: onNote(trash), needsNote: true },
  { id: 'add-property', name: 'Add property', run: onNote(addPropertyTo), needsNote: true },
  { id: 'attach', name: 'Attach a file', run: () => pickAttachment(), needsNote: true },
  { id: 'attach-original', name: 'Attach an image in original quality', run: () => pickAttachment(true), needsNote: true },
  editor('bold', 'Bold', edit.toggleWrap('**'), 'Mod+B'),
  editor('italic', 'Italic', edit.toggleWrap('*'), 'Mod+I'),
  editor('strike', 'Strikethrough', edit.toggleWrap('~~'), 'Mod+Shift+X'),
  editor('highlight', 'Highlight', edit.toggleWrap('=='), 'Mod+Shift+H'),
  editor('code', 'Inline code', edit.toggleWrap('`'), 'Mod+`'),
  editor('math', 'Inline math', edit.toggleWrap('$')),
  editor('comment', 'Comment', edit.toggleWrap('%%')),
  editor('link', 'Insert web link', edit.insertLink, 'Mod+K'),
  editor('wikilink', 'Insert link to a note', edit.insertWikiLink),
  editor('bullets', 'Bulleted list', edit.toggleBullets),
  editor('numbers', 'Numbered list', edit.toggleNumbers),
  editor('task', 'Toggle task', edit.toggleTask, 'Mod+L'),
  editor('quote', 'Quote', edit.toggleQuote),
  editor('callout', 'Insert callout', edit.insertCallout),
  editor('codeblock', 'Insert code block', edit.insertCodeBlock),
  editor('table', 'Insert table', insertTable),
  editor('mathblock', 'Insert math block', edit.insertMathBlock),
  editor('rule', 'Insert horizontal line', edit.insertRule),
  editor('footnote', 'Insert footnote', edit.insertFootnote),
  ...[1, 2, 3, 4, 5, 6].map((n) => editor(`h${n}`, `Heading ${n}`, edit.setHeading(n), `Mod+Alt+${n}`)),
  editor('undo', 'Undo', edit.undoStep, 'Mod+Z'),
  editor('redo', 'Redo', redo, 'Mod+Shift+Z'),
  { id: 'left', name: 'Toggle left sidebar', keys: 'Mod+Alt+B', run: () => toggleSide('left') },
  { id: 'right', name: 'Toggle right sidebar', keys: 'Mod+Alt+R', run: () => toggleSide('right') },
  { id: 'files', name: 'Show files', run: () => showLeft('files') },
  { id: 'tags', name: 'Show tags', run: () => showLeft('tags') },
  { id: 'pinned', name: 'Show pinned notes', run: () => showLeft('pinned') },
  { id: 'outline', name: 'Show outline', run: () => showRight('outline') },
  { id: 'backlinks', name: 'Show backlinks', run: () => showRight('backlinks') },
  { id: 'outgoing', name: 'Show outgoing links', run: () => showRight('outgoing') },
  { id: 'theme', name: 'Switch between dark and light', run: () => updateSettings({ theme: document.documentElement.dataset.theme === 'light' ? 'dark' : 'light' }) },
  { id: 'settings', name: 'Settings', keys: 'Mod+,', run: () => openDialog(<SettingsDialog />) },
  { id: 'update', name: 'Check for updates', run: () => openDialog(<SettingsDialog section="connection" />) },
  { id: 'trash', name: 'Open the Trash', run: () => openDialog(<TrashDialog />) },
  { id: 'import', name: 'Import a folder, notes or a .zip', run: () => openDialog(<ImportDialog />) },
  { id: 'export', name: 'Export the vault as a .zip', run: () => void runExport() },
  { id: 'lock', name: 'Lock vault', keys: 'Mod+Shift+L', run: () => { commitAll(); void lock(); } },
];
export const command = (id: string): AppCommand => COMMANDS.find((c) => c.id === id)!;

export function keyLabel(keys: string): string {
  const parts = keys.split('+');
  if (!isMac) return parts.map((k) => ({ Mod: 'Ctrl', ArrowLeft: '←', ArrowRight: '→' })[k] ?? k).join('+');
  return parts.map((k) => ({ Mod: '⌘', Shift: '⇧', Alt: '⌥', Enter: '↩', ArrowLeft: '←', ArrowRight: '→' })[k] ?? k).join('');
}

const CODES: Record<string, string> = { ',': 'Comma', '.': 'Period', '\\': 'Backslash', '`': 'Backquote' };
/** Shortcuts that work anywhere. Formatting keys are left to the editor. */
const isApp = !!native || matchMedia('(display-mode: standalone)').matches;
// A browser tab keeps these for itself, but the installed app receives them.
const APP_KEYS: Record<string, string> = { 'new-note': 'Mod+N', 'new-tab': 'Mod+T', 'close-tab': 'Mod+W' };
if (native) for (const c of COMMANDS) if (APP_KEYS[c.id]) [c.keys, APP_KEYS[c.id]] = [APP_KEYS[c.id]!, c.keys!];
const GLOBAL = COMMANDS.filter((c) => c.keys && !['bold', 'italic', 'strike', 'highlight', 'code', 'link', 'task', 'undo', 'redo'].includes(c.id) && !/^h\d$/.test(c.id)).flatMap((c) => [c.keys!, ...(isApp && APP_KEYS[c.id] ? [APP_KEYS[c.id]!] : [])].map((keys) => {
  const parts = keys.split('+');
  const key = parts.pop()!;
  // Match physical keys: with Alt held, macOS reports accented characters instead of letters.
  const code = /^[A-Z]$/.test(key) ? `Key${key}` : (CODES[key] ?? key);
  return { command: c, code, mod: parts.includes('Mod'), shift: parts.includes('Shift'), alt: parts.includes('Alt') };
}));

export function handleShortcut(e: KeyboardEvent): void {
  if (e.isComposing) return;
  const mod = isMac ? e.metaKey : e.ctrlKey;
  // AltGr reports Ctrl+Alt on Windows and is used to type characters.
  if (e.getModifierState('AltGraph')) return;
  const hit = GLOBAL.find((g) => g.code === e.code && g.mod === mod && g.shift === e.shiftKey && g.alt === e.altKey);
  if (!hit) return;
  if (hit.command.id === 'find' && (!ws.activeNoteId() || !editorFor(ws.activeNoteId()!))) return;
  if (useUi.getState().dialog && !['switcher', 'palette', 'lock'].includes(hit.command.id)) return;
  e.preventDefault();
  e.stopPropagation();
  hit.command.run();
}
