import { ArrowDownAZ, ChevronRight, ChevronsDownUp, FilePlus2, FileText, FolderInput, FolderPlus, Image, Paperclip, Pin, Trash2, X } from 'lucide-react';
import { type DragEvent, type MouseEvent, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { type VaultIndex, byName, useIndex } from '../../vault/linkIndex';
import { canMove, cleanName, duplicateNote, togglePin } from '../../vault/ops';
import { useVault } from '../../vault/store';
import type { Entry } from '../../vault/types';
import { importDropped, moveAll, newFolder, newNote, rename, trash, trashAll } from '../actions';
import { MovePicker } from '../dialogs/Pickers';
import { type MenuItem, copyText, openDialog, showMenu, useUi } from '../ui';
import * as ws from '../workspace';
import { NOTHING, type Selection, chosen, range, toggle } from './selection';

type Sort = 'name' | 'name-desc' | 'modified' | 'created';
const SORTS: [Sort, string][] = [['name', 'Name (A to Z)'], ['name-desc', 'Name (Z to A)'], ['modified', 'Recently edited'], ['created', 'Recently created']];
const KEY = 'flint.explorer';
const saved = (() => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') as { open?: string[]; sort?: Sort }; } catch { return {}; } })();
const useExplorer = create<{ open: ReadonlySet<string>; sort: Sort }>()(() => ({ open: new Set(saved.open ?? []), sort: saved.sort ?? 'name' }));
useExplorer.subscribe((s) => localStorage.setItem(KEY, JSON.stringify({ open: [...s.open], sort: s.sort })));

const setOpen = (id: string, on: boolean) => useExplorer.setState((s) => { const open = new Set(s.open); if (on) open.add(id); else open.delete(id); return { open }; });

const useSelection = create<Selection>()(() => NOTHING);
const clearSelection = () => useSelection.setState(NOTHING);
/** The rows as they are listed now, for ranges and for what an action applies to. */
let listed: string[] = [];
const picked = (index: VaultIndex): string[] => chosen(useSelection.getState(), listed, (id) => index.parent.get(id));

/** Opens the folders around an item so it can be seen. */
export function revealInExplorer(id: string, index: VaultIndex): void {
  useExplorer.setState((s) => { const open = new Set(s.open); for (let p = index.parent.get(id); p; p = index.parent.get(p)) open.add(p); return { open }; });
}

interface RowData { entry: Entry; depth: number }
const ROW = 28;
const DND = 'application/x-flint-entry';

export function entryMenu(e: { clientX: number; clientY: number }, entry: Entry, index: VaultIndex, select = false): void {
  const pinned = useVault.getState().settings.pinned.includes(entry.id);
  const items: (MenuItem | false)[] = [
    entry.kind === 'folder' && { label: 'New note here', run: () => { setOpen(entry.id, true); newNote(entry.id); } },
    entry.kind === 'folder' && { label: 'New folder here', run: () => { setOpen(entry.id, true); newFolder(entry.id); } },
    entry.kind !== 'folder' && { label: 'Open in new tab', run: () => ws.openEntry(entry.id, { newTab: true }) },
    entry.kind !== 'folder' && { label: 'Open to the right', run: () => ws.openEntry(entry.id, { split: 'row' }) },
    { label: '', separator: true },
    { label: 'Rename', run: () => { revealInExplorer(entry.id, index); useUi.setState({ renaming: entry.id }); } },
    { label: 'Move to…', run: () => openDialog(<MovePicker ids={[entry.id]} />) },
    entry.kind === 'note' && { label: 'Duplicate', run: () => { const n = duplicateNote(entry.id); if (n) ws.openEntry(n.id); } },
    entry.kind === 'note' && { label: pinned ? 'Unpin' : 'Pin', run: () => togglePin(entry.id) },
    entry.kind !== 'folder' && { label: 'Copy link', run: () => copyText(`${entry.kind === 'file' ? '!' : ''}[[${index.linkText(entry)}]]`, 'Link') },
    { label: '', separator: true },
    select && { label: 'Select', run: () => useSelection.setState({ ids: new Set([entry.id]), anchor: entry.id, sticky: true }) },
    { label: 'Move to Trash', danger: true, run: () => trash(entry.id) },
  ];
  showMenu(e, items);
}

/** The menu for several selected items. */
function selectionMenu(e: { clientX: number; clientY: number }, ids: string[], index: VaultIndex): void {
  const files = ids.map((id) => index.entries.get(id) as Entry).filter((x) => x.kind !== 'folder');
  showMenu(e, [
    ...(files.length ? [
      { label: 'Open in new tabs', run: () => { for (const f of files) ws.openEntry(f.id, { newTab: true }); clearSelection(); } },
      { label: 'Copy links', run: () => copyText(linksTo(files, index), 'Links') },
      { label: '', separator: true },
    ] : []),
    { label: `Move ${ids.length} items to…`, run: () => openDialog(<MovePicker ids={ids} onMoved={clearSelection} />) },
    { label: `Move ${ids.length} items to Trash`, danger: true, run: () => trashAll(ids, clearSelection) },
  ]);
}
const linksTo = (files: Entry[], index: VaultIndex) => files.flatMap((f) => (f.kind === 'folder' ? [] : [`${f.kind === 'file' ? '!' : ''}[[${index.linkText(f)}]]`])).join('\n');

/** Shown next to the pointer while several items are dragged. */
function dragCount(e: DragEvent, n: number): void {
  const badge = document.createElement('div');
  badge.className = 'drag-count';
  badge.textContent = `${n} items`;
  document.body.append(badge);
  e.dataTransfer.setDragImage(badge, -12, -8);
  setTimeout(() => badge.remove());
}

const Row = memo(function Row({ entry, depth, top, open, active, selected, pinned, renaming, dropping, index, onDrag }: RowData & { top: number; open: boolean; active: boolean; selected: boolean; pinned: boolean; renaming: boolean; dropping: boolean; index: VaultIndex; onDrag: (ids: string[] | null) => void }) {
  const folder = entry.kind === 'folder';
  const activate = () => {
    if (folder) setOpen(entry.id, !open);
    else ws.openEntry(entry.id);
  };
  const click = (e: MouseEvent<HTMLElement>) => {
    const s = useSelection.getState();
    const current = activeId();
    if (e.shiftKey) useSelection.setState(range(s, entry.id, listed, current, e.metaKey || e.ctrlKey));
    else if (e.metaKey || e.ctrlKey || e.altKey || s.sticky) useSelection.setState(toggle(s, entry.id, listed, current));
    else { useSelection.setState({ ...NOTHING, anchor: entry.id }); activate(); return; }
    e.currentTarget.focus();
  };
  const Icon = entry.kind === 'note' ? FileText : entry.kind === 'file' ? (entry.mime.startsWith('image/') ? Image : Paperclip) : null;
  return (
    <div className={`tree-row${active ? ' is-active' : ''}${selected ? ' is-selected' : ''}${dropping ? ' is-drop' : ''}${folder ? ' is-folder' : ''}`} style={{ top, paddingLeft: 8 + depth * 16 }}
      role="treeitem" aria-level={depth + 1} aria-expanded={folder ? open : undefined} aria-selected={selected || active} tabIndex={active ? 0 : -1} data-id={entry.id}
      draggable={!renaming}
      onDragStart={(e) => {
        if (!selected) clearSelection();
        const ids = selected ? picked(index) : [entry.id];
        const links = linksTo(ids.map((id) => index.entries.get(id) as Entry), index);
        e.dataTransfer.setData(DND, ids.join(' '));
        if (links) e.dataTransfer.setData('text/plain', links);
        if (ids.length > 1) dragCount(e, ids.length);
        e.dataTransfer.effectAllowed = 'copyMove';
        onDrag(ids);
      }}
      onDragEnd={() => onDrag(null)}
      onClick={(e) => { if (!renaming) click(e); }}
      onAuxClick={(e) => { if (e.button === 1 && !folder) ws.openEntry(entry.id, { newTab: true, background: true }); }}
      onContextMenu={(e) => {
        e.preventDefault();
        const ids = selected ? picked(index) : [];
        if (ids.length > 1) { selectionMenu(e, ids, index); return; }
        clearSelection();
        entryMenu(e, entry, index, true);
      }}
      onKeyDown={(e) => {
        if (renaming) return;
        const go = (el: Element | null | undefined) => {
          if (!el) return;
          e.preventDefault();
          (el as HTMLElement).focus();
          const id = (el as HTMLElement).dataset.id;
          const s = useSelection.getState();
          if (e.shiftKey && id) useSelection.setState(range(s.anchor ? s : { ...s, anchor: entry.id }, id, listed, null));
        };
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); clearSelection(); activate(); }
        else if (e.key === 'Escape' && useSelection.getState().ids.size) { e.preventDefault(); e.stopPropagation(); clearSelection(); }
        else if (e.key === 'a' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); useSelection.setState({ ids: new Set(listed), anchor: entry.id, sticky: false }); }
        else if (e.key === 'ArrowDown') go(e.currentTarget.nextElementSibling);
        else if (e.key === 'ArrowUp') go(e.currentTarget.previousElementSibling);
        else if (e.key === 'ArrowRight' && folder && !open) setOpen(entry.id, true);
        else if (e.key === 'ArrowLeft' && folder && open) setOpen(entry.id, false);
        else if (e.key === 'F2') { e.preventDefault(); e.stopPropagation(); useUi.setState({ renaming: entry.id }); }
        else if (e.key === 'Delete' || (e.key === 'Backspace' && e.metaKey)) { e.preventDefault(); if (selected) trashAll(picked(index), clearSelection); else trash(entry.id); }
      }}>
      {folder ? <ChevronRight size={14} className={`chevron${open ? ' is-open' : ''}`} aria-hidden /> : Icon && <Icon size={14} className="tree-icon" aria-hidden />}
      {renaming ? <RenameInput entry={entry} /> : <span className="tree-name">{entry.name}</span>}
      {pinned && <Pin size={12} className="tree-pin" aria-label="Pinned" />}
    </div>
  );
});

function RenameInput({ entry }: { entry: Entry }) {
  const dot = entry.kind === 'file' ? entry.name.lastIndexOf('.') : -1;
  const [stem, ext] = dot > 0 ? [entry.name.slice(0, dot), entry.name.slice(dot)] : [entry.name, ''];
  const [text, setText] = useState(stem);
  const cancelled = useRef(false);
  const done = () => { useUi.setState({ renaming: null }); if (!cancelled.current && cleanName(text)) rename(entry.id, text.trim() + ext); };
  return <input className="tree-rename" aria-label="New name" value={text} autoFocus spellCheck={false} onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)} onBlur={done} onClick={(e) => e.stopPropagation()}
    onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { cancelled.current = true; e.currentTarget.blur(); } }} />;
}

const activeId = () => { const v = ws.activeTab(ws.focusedLeaf(ws.useWorkspace.getState())).view; return 'id' in v ? v.id : null; };

/** What can be done with the selected items. On a phone this is the only way to reach it. */
function SelectionBar({ ids }: { ids: string[] }) {
  return (
    <div className="select-bar" role="toolbar" aria-label="Selected items">
      <span aria-live="polite">{ids.length} selected</span>
      <button className="icon-button" title="Move to…" aria-label="Move the selected items" onClick={() => openDialog(<MovePicker ids={ids} onMoved={clearSelection} />)}><FolderInput size={16} /></button>
      <button className="icon-button" title="Move to Trash" aria-label="Move the selected items to the Trash" onClick={() => trashAll(ids, clearSelection)}><Trash2 size={16} /></button>
      <button className="icon-button" title="Clear the selection" aria-label="Clear the selection" onClick={clearSelection}><X size={16} /></button>
    </div>
  );
}

export function Explorer() {
  const index = useIndex();
  const { open, sort } = useExplorer();
  const renaming = useUi((s) => s.renaming);
  const pinned = useVault((s) => s.settings.pinned);
  const openId = ws.useWorkspace((s) => { const v = ws.activeTab(ws.focusedLeaf(s)).view; return 'id' in v ? v.id : null; });
  const [view, setView] = useState({ top: 0, height: 600 });
  const [drop, setDrop] = useState<string | null>(null);
  const dragging = useRef<string[] | null>(null);
  const selection = useSelection();
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const scroller = useRef<HTMLDivElement>(null);

  const rows = useMemo(() => {
    const compare = (a: Entry, b: Entry) => {
      if ((a.kind === 'folder') !== (b.kind === 'folder')) return a.kind === 'folder' ? -1 : 1;
      if (a.kind === 'folder' || b.kind === 'folder' || sort === 'name') return byName(a, b);
      if (sort === 'name-desc') return byName(b, a);
      const at = (e: typeof a) => (sort === 'modified' && e.kind === 'note' ? e.modified : e.created);
      return at(b) - at(a) || byName(a, b);
    };
    const out: RowData[] = [];
    const walk = (parent: string | null, depth: number) => {
      for (const entry of [...(index.children.get(parent) ?? [])].sort(compare)) {
        out.push({ entry, depth });
        if (entry.kind === 'folder' && open.has(entry.id)) walk(entry.id, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  }, [index, open, sort]);
  listed = useMemo(() => rows.map((r) => r.entry.id), [rows]);
  const chosenIds = useMemo(() => picked(index), [index, selection, rows]);

  useLayoutEffect(() => {
    const el = scroller.current!;
    const measure = () => setView({ top: el.scrollTop, height: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Follow the open note, but only when it changes, so the user can still collapse its folder.
  useEffect(() => { if (openId) revealInExplorer(openId, index); }, [openId]);
  // Leaving the list ends the selection.
  useEffect(() => clearSelection, []);
  useEffect(() => {
    const id = renaming && !renaming.includes(':') ? renaming : openId;
    const at = rows.findIndex((r) => r.entry.id === id);
    const el = scroller.current!;
    if (at >= 0 && (at * ROW < el.scrollTop || (at + 1) * ROW > el.scrollTop + el.clientHeight)) el.scrollTop = Math.max(0, at * ROW - el.clientHeight / 2);
  }, [openId, renaming]);

  const onDrag = useCallback((ids: string[] | null) => { dragging.current = ids; if (!ids) setDrop(null); }, []);
  /** Folder that a drop at this spot would go into. "" stands for the top level. */
  const targetOf = (e: DragEvent): string => {
    const id = (e.target as Element).closest<HTMLElement>('.tree-row')?.dataset.id;
    const row = rows.find((r) => r.entry.id === id)?.entry;
    return !row ? '' : row.kind === 'folder' ? row.id : (index.parent.get(row.id) ?? '');
  };
  const over = (e: DragEvent) => {
    const inside = e.dataTransfer.types.includes(DND);
    if (!inside && !e.dataTransfer.types.includes('Files')) return;
    const target = targetOf(e);
    if (inside && dragging.current?.some((id) => !canMove(id, target || null))) { setDrop(null); return; }
    e.preventDefault();
    e.dataTransfer.dropEffect = inside ? 'move' : 'copy';
    if (target !== drop) {
      setDrop(target);
      clearTimeout(hoverTimer.current);
      if (target) hoverTimer.current = setTimeout(() => setOpen(target, true), 700);
    }
  };

  const from = Math.max(0, Math.floor(view.top / ROW) - 10);
  const to = Math.ceil((view.top + view.height) / ROW) + 10;
  return (
    <section className="panel" aria-label="Files">
      <header className="panel-tools">
        <button className="icon-button" title="New note" aria-label="New note" onClick={() => newNote()}><FilePlus2 size={16} /></button>
        <button className="icon-button" title="New folder" aria-label="New folder" onClick={() => newFolder()}><FolderPlus size={16} /></button>
        <button className="icon-button" title="Sort" aria-label="Sort" onClick={(e) => showMenu(e, SORTS.map(([id, label]) => ({ label, checked: id === sort, run: () => useExplorer.setState({ sort: id }) })))}><ArrowDownAZ size={16} /></button>
        <button className="icon-button" title="Collapse all folders" aria-label="Collapse all folders" onClick={() => useExplorer.setState({ open: new Set() })}><ChevronsDownUp size={16} /></button>
      </header>
      <div className={`panel-scroll${drop === '' ? ' is-drop' : ''}`} ref={scroller} onScroll={(e) => setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}
        onDragOver={over} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) { setDrop(null); clearTimeout(hoverTimer.current); } }}
        onDrop={(e) => {
          const ids = e.dataTransfer.getData(DND).split(' ').filter(Boolean);
          const target = targetOf(e);
          clearTimeout(hoverTimer.current);
          if (ids.length) { e.preventDefault(); moveAll(ids, target || null); clearSelection(); }
          else if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); importDropped(e.dataTransfer, target && index.path(target)); }
          setDrop(null);
        }}
        onClick={(e) => { if (!(e.target as Element).closest('.tree-row')) clearSelection(); }}
        onContextMenu={(e) => { if ((e.target as Element).closest('.tree-row')) return; e.preventDefault(); showMenu(e, [{ label: 'New note', run: () => newNote(null) }, { label: 'New folder', run: () => newFolder() }]); }}>
        {!rows.length && <div className="empty-note"><p>No notes yet. You can drop a folder with notes here.</p><button className="button is-primary" onClick={() => newNote(null)}>Create a note</button></div>}
        <div role="tree" aria-label="Files" aria-multiselectable style={{ height: rows.length * ROW, position: 'relative' }}>
          {rows.slice(from, to).map((r, i) => (
            <Row key={r.entry.id} {...r} top={(from + i) * ROW} open={open.has(r.entry.id)} active={r.entry.id === openId} selected={selection.ids.has(r.entry.id)} pinned={pinned.includes(r.entry.id)} renaming={renaming === r.entry.id} dropping={drop === r.entry.id} index={index} onDrag={onDrag} />
          ))}
        </div>
      </div>
      {chosenIds.length > 0 && <SelectionBar ids={chosenIds} />}
    </section>
  );
}
