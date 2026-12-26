import { Annotation, Facet, StateEffect, StateField } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import type { HydrateContext } from '../markdown/hydrate';

/** What an editor needs to know about the note it shows. */
export const noteContext = Facet.define<HydrateContext, HydrateContext>({ combine: (v) => v[0] ?? { noteId: '', openLink: () => {}, openTag: () => {} } });

/** For the editor in a table cell: the editor of the note around it. */
export const noteEditor = Facet.define<EditorView, EditorView | null>({ combine: (v) => v[0] ?? null });

/** Typing that goes on in the same table cell. Undo takes it back together, also where it does not touch the letters before it. */
export const sameCell = Annotation.define<boolean>();

/** Sent when notes elsewhere changed, so links can switch between existing and missing. */
export const vaultChanged = StateEffect.define<null>();

const setFocused = StateEffect.define<null>();
/** Until the editor is first focused its cursor sits unseen at the top, and should not reveal any syntax. */
export const hasFocused = StateField.define<boolean>({
  create: () => false,
  update: (value, tr) => value || tr.effects.some((e) => e.is(setFocused)) || tr.isUserEvent('select') || tr.isUserEvent('input'),
});

export const setPointerDown = StateEffect.define<boolean>();
/** While the mouse is held, syntax stays as it is; revealing it mid-drag would move text under the pointer. */
export const pointerDown = StateField.define<boolean>({
  create: () => false,
  update: (value, tr) => { for (const e of tr.effects) if (e.is(setPointerDown)) value = e.value; return value; },
});

const focusTracker = EditorView.focusChangeEffect.of((_state, focusing) => (focusing ? setFocused.of(null) : null));

const pointerTracker = ViewPlugin.define((view) => {
  const down = (e: MouseEvent) => { if (e.button === 0) view.dispatch({ effects: setPointerDown.of(true) }); };
  const up = () => { if (view.state.field(pointerDown)) setTimeout(() => view.dispatch({ effects: setPointerDown.of(false) })); };
  view.contentDOM.addEventListener('mousedown', down);
  window.addEventListener('mouseup', up);
  window.addEventListener('dragend', up);
  return { destroy() { view.contentDOM.removeEventListener('mousedown', down); window.removeEventListener('mouseup', up); window.removeEventListener('dragend', up); } };
});

export const editorTracking = [hasFocused, pointerDown, focusTracker, pointerTracker];
