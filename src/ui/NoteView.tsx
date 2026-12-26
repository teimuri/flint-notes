import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { pressAndroidKeysOnce } from '../editor/androidKeys';
import { toggleTaskOnLine } from '../editor/widgets';
import * as hub from '../editor/hub';
import { editorExtensions, modeExtension, modeSlot, optionExtension, optionSlot } from '../editor/setup';
import { type HydrateContext, hydrate } from '../markdown/hydrate';
import { sectionRange, splitFrontmatter } from '../markdown/parse';
import { renderMarkdown } from '../markdown/render';
import { isForImport } from '../vault/dropped';
import { getIndex } from '../vault/linkIndex';
import { cleanName, isValidName } from '../vault/ops';
import { getEntry, getSettings, useVault } from '../vault/store';
import type { EditorMode, Note } from '../vault/types';
import { offerInsert } from '../editor/rightClick';
import { cellSetup, goToEnd } from '../tables/view';
import { attachFiles, importDropped, rename } from './actions';
import { Properties } from './Properties';
import { openTag, useUi } from './ui';
import * as ws from './workspace';

/** Cursor and scroll position per tab and note, so switching tabs returns to the same spot. */
const memory = new Map<string, { anchor: number; scroll: number }>();
const ENTRY_DND = 'application/x-flint-entry';

export function toggleTaskInNote(noteId: string, line: number): void {
  hub.editBody(noteId, (body) => {
    const change = toggleTaskOnLine(EditorState.create({ doc: body }), line + 1);
    return change ? body.slice(0, change.from) + change.insert + body.slice(change.to) : body;
  });
}

function contextFor(noteId: string): HydrateContext {
  return {
    noteId,
    openLink: (href, e) => { hub.commitAll(); ws.openLink(href, noteId, ws.eventOptions(e)); },
    openTag,
    onEmbedTask: toggleTaskInNote,
    onImage: (id) => useUi.setState({ lightbox: id }),
  };
}

export function NoteView({ tabId, leafId, noteId, mode }: { tabId: string; leafId: string; noteId: string; mode: EditorMode }) {
  const note = useVault((s) => s.entries.get(noteId)) as Note | undefined;
  const scroller = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const key = `${tabId}:${noteId}`;

  const applyReveal = useCallback(() => {
    const r = ws.takeReveal(tabId);
    const current = getEntry(noteId);
    if (!r || current?.kind !== 'note') return;
    const from = r.from ?? (r.sub ? sectionRange(current.body, getIndex().parsed.get(noteId)!, r.sub)?.from : undefined);
    if (from === undefined) return;
    const view = editor.current;
    if (view) {
      const max = view.state.doc.length;
      const anchor = Math.min(from, max);
      const head = Math.min(r.to ?? from, max);
      const y = r.to ? 'center' : r.write ? 'nearest' : 'start';
      view.dispatch({ selection: { anchor: head, head: anchor }, effects: EditorView.scrollIntoView(anchor, { y, yMargin: 24 }), userEvent: 'select.reveal' });
      view.focus();
      // Blocks above may still be measured or loading, so settle once more.
      setTimeout(() => { if (editor.current === view && view.state.selection.main.head === anchor) view.dispatch({ effects: EditorView.scrollIntoView(anchor, { y, yMargin: 24 }) }); }, 120);
      return;
    }
    const line = current.body.slice(0, from).split('\n').length - 1;
    const blocks = [...(scroller.current?.querySelectorAll<HTMLElement>('.reading > [data-line], .reading [data-line]') ?? [])].filter((b) => !b.closest('.embed-note'));
    const hit = blocks.filter((b) => Number(b.dataset.line) <= line).at(-1);
    hit?.scrollIntoView({ block: r.to ? 'center' : 'start' });
    hit?.classList.add('flash');
    setTimeout(() => hit?.classList.remove('flash'), 1600);
  }, [tabId, noteId]);

  useLayoutEffect(() => {
    const saved = memory.get(key);
    if (saved && scroller.current) scroller.current.scrollTop = saved.scroll;
    const stop = ws.onReveal((id) => { if (id === tabId) applyReveal(); });
    applyReveal();
    return () => { stop(); };
  }, [key, applyReveal]);

  if (!note) return null;
  return (
    <div className="note-scroll" ref={scroller} onScroll={(e) => { const s = memory.get(key); memory.set(key, { anchor: s?.anchor ?? -1, scroll: e.currentTarget.scrollTop }); }}
      onMouseDown={(e) => {
        // Clicking the empty area below the text puts the cursor at the end.
        const target = e.target as Element;
        if (mode === 'read' || (target !== e.currentTarget && !target.classList.contains('note-sizer'))) return;
        const view = editor.current;
        if (view && e.button === 0 && e.clientY > view.contentDOM.getBoundingClientRect().bottom) { e.preventDefault(); goToEnd(view); }
      }}
      onContextMenu={(e) => {
        const target = e.target as Element;
        const view = editor.current;
        if (mode === 'read' || !view || (target !== e.currentTarget && !target.classList.contains('note-sizer')) || !matchMedia('(hover: hover)').matches) return;
        goToEnd(view);
        offerInsert(view, e.nativeEvent, true);
      }}>
      <div className="note-sizer">
        <Title note={note} onDone={() => editor.current?.focus()} />
        {mode !== 'source' && <Properties note={note} />}
        {mode === 'read' ? <Reading note={note} /> : <Editor key={key} memoryKey={key} noteId={noteId} leafId={leafId} mode={mode} editor={editor} scroller={scroller} onReady={applyReveal} />}
      </div>
    </div>
  );
}

function Title({ note, onDone }: { note: Note; onDone: () => void }) {
  const wanted = useUi((s) => s.renaming === `title:${note.id}`);
  const [text, setText] = useState(note.name);
  const [bad, setBad] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setText(note.name), [note.name]);
  useEffect(() => { if (wanted) { input.current?.focus(); input.current?.select(); useUi.setState({ renaming: null }); } }, [wanted]);
  const save = () => {
    setBad(false);
    const name = cleanName(text);
    if (name && name !== note.name) rename(note.id, name);
    setText(getEntry(note.id)?.name ?? note.name);
  };
  return (
    <div className="note-title-wrap" data-value={text}>
      <textarea ref={input} className="note-title" aria-label="Note title" rows={1} value={text} spellCheck={false}
        onChange={(e) => { const v = e.target.value.replace(/\n/g, ''); setText(v); setBad(v.trim() !== '' && !isValidName(v.trim())); }} onBlur={save}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); e.currentTarget.blur(); onDone(); }
          if (e.key === 'Escape') { setText(note.name); setBad(false); setTimeout(() => input.current?.blur()); }
        }} />
      {bad && <p className="form-error">These characters can't be used in a title: \ / : * ? " &lt; &gt; | # ^ [ ]</p>}
    </div>
  );
}

function Editor({ memoryKey, noteId, leafId, mode, editor, scroller, onReady }: {
  memoryKey: string; noteId: string; leafId: string; mode: EditorMode; editor: React.RefObject<EditorView | null>; scroller: React.RefObject<HTMLDivElement | null>; onReady: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const settings = useVault((s) => s.settings);
  const first = useRef(true);

  useLayoutEffect(() => {
    const body = (getEntry(noteId) as Note).body;
    const start = splitFrontmatter(body)?.to ?? 0;
    const saved = memory.get(memoryKey)?.anchor ?? -1;
    /** Pasted and dropped files. Works the same in a table cell. */
    const files = EditorView.domEventHandlers({
      paste(e, v) {
        const files = [...(e.clipboardData?.files ?? [])];
        if (!files.length) return false;
        e.preventDefault();
        void attachFiles(v, files);
        return true;
      },
      drop(e, v) {
        if (isForImport(e.dataTransfer)) { e.preventDefault(); importDropped(e.dataTransfer!); return true; }
        const files = [...(e.dataTransfer?.files ?? [])];
        const dragged = (e.dataTransfer?.getData(ENTRY_DND) ?? '').split(' ').flatMap((id) => getEntry(id) ?? []);
        const links = dragged.flatMap((x) => (x.kind === 'folder' ? [] : [`${x.kind === 'file' ? '!' : ''}[[${getIndex().linkText(x)}]]`]));
        if (!files.length && !links.length) return dragged.length > 0;
        e.preventDefault();
        const pos = v.posAtCoords({ x: e.clientX, y: e.clientY }) ?? v.state.doc.length;
        v.dispatch({ selection: { anchor: Math.max(pos, splitFrontmatter(v.state.doc.toString())?.to ?? 0) } });
        v.focus();
        if (files.length) void attachFiles(v, files);
        else v.dispatch(v.state.replaceSelection(links.join('\n')), { userEvent: 'input.drop' });
        return true;
      },
    });
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: body,
        selection: { anchor: Math.min(saved >= 0 ? saved : start, body.length) },
        extensions: [
          editorExtensions(contextFor(noteId), mode, getSettings()),
          EditorView.contentAttributes.of({ 'aria-label': 'Note text' }),
          EditorView.updateListener.of((u) => {
            if (u.selectionSet) memory.set(memoryKey, { anchor: u.state.selection.main.head, scroll: scroller.current?.scrollTop ?? 0 });
            if (u.focusChanged && u.view.hasFocus) { hub.setCurrentEditor(u.view); ws.setFocus(leafId); }
            if (!u.docChanged) return;
            for (const tr of u.transactions) if (tr.docChanged && !tr.annotation(hub.external)) hub.onEdit(noteId, u.view, tr.changes);
          }),
          files,
          cellSetup.of(() => files),
        ],
      }),
    });
    pressAndroidKeysOnce(view);
    editor.current = view;
    const stop = hub.register(noteId, view);
    if (memory.get(memoryKey) && scroller.current) scroller.current.scrollTop = memory.get(memoryKey)!.scroll;
    onReady();
    return () => { stop(); editor.current = null; view.destroy(); };
  }, [memoryKey]);

  useEffect(() => {
    if (first.current) { first.current = false; return; }
    editor.current?.dispatch({ effects: modeSlot.reconfigure(modeExtension(mode)) });
  }, [mode]);
  useEffect(() => { editor.current?.dispatch({ effects: optionSlot.reconfigure(optionExtension(settings)) }); }, [settings.spellcheck, settings.lineNumbers]);
  return <div className="editor-host" ref={host} />;
}

function Reading({ note }: { note: Note }) {
  const host = useRef<HTMLDivElement>(null);
  const strict = useVault((s) => s.settings.strictLineBreaks);
  const remote = useVault((s) => s.settings.loadRemoteImages);
  const look = useVault((s) => `${s.settings.theme}${s.settings.accent}`);
  const empty = !note.body.slice(splitFrontmatter(note.body)?.to ?? 0).trim();
  useLayoutEffect(() => {
    const el = host.current!;
    el.innerHTML = renderMarkdown(note.body, { strictLineBreaks: strict, loadRemoteImages: remote });
    return hydrate(el, { ...contextFor(note.id), onTask: (line) => toggleTaskInNote(note.id, line) });
  }, [note.id, note.body, strict, remote, look]);
  return <><div className="reading markdown" ref={host} />{empty && <p className="empty-note">This note is empty.</p>}</>;
}
