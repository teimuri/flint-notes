/** Connects open editors with the vault: keeps panes showing the same note identical and applies outside changes. */
import { Annotation, type ChangeSet, Transaction } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { setBody } from '../vault/ops';
import { getEntry, useVault } from '../vault/store';
import { holdEdit } from '../vault/sync';
import type { Note } from '../vault/types';
import { vaultChanged } from './context';

/** Marks changes that did not come from typing in this editor. */
export const external = Annotation.define<boolean>();
const COMMIT_DELAY = 350;

const views = new Map<string, Set<EditorView>>();
const pending = new Map<string, ReturnType<typeof setTimeout>>();
let focused: EditorView | null = null;

export function register(noteId: string, view: EditorView): () => void {
  const set = views.get(noteId) ?? new Set();
  views.set(noteId, set.add(view));
  return () => {
    commit(noteId);
    set.delete(view);
    if (!set.size) views.delete(noteId);
    if (focused === view) focused = null;
  };
}

/** The editor that toolbar buttons and palette commands act on. */
export const currentEditor = (): EditorView | null => (focused && focused.dom.isConnected ? focused : null);
export const setCurrentEditor = (view: EditorView): void => { focused = view; };
export const editorFor = (noteId: string): EditorView | undefined => [...(views.get(noteId) ?? [])][0];

export function onEdit(noteId: string, view: EditorView, changes: ChangeSet): void {
  holdEdit(noteId);
  for (const other of views.get(noteId) ?? []) {
    if (other !== view) other.dispatch({ changes, annotations: [external.of(true), Transaction.addToHistory.of(false)] });
  }
  clearTimeout(pending.get(noteId));
  pending.set(noteId, setTimeout(() => commit(noteId), COMMIT_DELAY));
}

/** Copies the editor text into the vault, which also queues it for saving. */
export function commit(noteId: string): void {
  if (!pending.has(noteId)) return;
  clearTimeout(pending.get(noteId));
  pending.delete(noteId);
  const view = editorFor(noteId);
  if (view) setBody(noteId, view.state.doc.toString());
}
export function commitAll(): void { for (const id of [...pending.keys()]) commit(id); }

function replaceText(view: EditorView, text: string): void {
  const old = view.state.doc.toString();
  if (old === text) return;
  let from = 0;
  const max = Math.min(old.length, text.length);
  while (from < max && old[from] === text[from]) from++;
  let end = 0;
  while (end < max - from && old[old.length - 1 - end] === text[text.length - 1 - end]) end++;
  view.dispatch({ changes: { from, to: old.length - end, insert: text.slice(from, text.length - end) }, annotations: external.of(true) });
}

/** Applies a change made outside the editor, such as an edited property or a ticked task, as an undoable step. */
export function editBody(noteId: string, change: (body: string) => string): void {
  commit(noteId);
  const note = getEntry(noteId);
  if (note?.kind !== 'note') return;
  setBody(noteId, change(note.body));
}

let refresh: ReturnType<typeof setTimeout> | undefined;
useVault.subscribe((state, before) => {
  if (state.entries === before.entries) return;
  for (const [id, set] of views) {
    const note = state.entries.get(id) as Note | undefined;
    if (!note || pending.has(id) || note.body === (before.entries.get(id) as Note | undefined)?.body) continue;
    for (const view of set) replaceText(view, note.body);
  }
  clearTimeout(refresh);
  refresh = setTimeout(() => { for (const set of views.values()) for (const view of set) view.dispatch({ effects: vaultChanged.of(null) }); }, 150);
});
