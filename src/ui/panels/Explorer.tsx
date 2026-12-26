import { ArrowDownAZ, ChevronRight, ChevronsDownUp, FilePlus2, FileText, FolderPlus, Image, Paperclip, Pin } from 'lucide-react';
import { type DragEvent, type KeyboardEvent, type MouseEvent, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { type VaultIndex, byName, useIndex } from '../../vault/linkIndex';
import { canMove, cleanName, duplicateNote, togglePin } from '../../vault/ops';
import { useVault } from '../../vault/store';
import type { Entry } from '../../vault/types';
import { copyText, importDropped, move, newFolder, newNote, rename, trash } from '../actions';
import { MovePicker } from '../dialogs/Pickers';
import { type MenuItem, openDialog, showMenu, useUi } from '../ui';
import * as ws from '../workspace';

type Sort = 'name' | 'name-desc' | 'modified' | 'created';
const SORTS: [Sort, string][] = [['name', 'Name (A to Z)'], ['name-desc', 'Name (Z to A)'], ['modified', 'Recently edited'], ['created', 'Recently created']];
const KEY = 'flint.explorer';
const saved = (() => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') as { open?: string[]; sort?: Sort }; } catch { return {}; } })();
const useExplorer = create<{ open: ReadonlySet<string>; sort: Sort }>()(() => ({ open: new Set(saved.open ?? []), sort: saved.sort ?? 'name' }));
useExplorer.subscribe((s) => localStorage.setItem(KEY, JSON.stringify({ open: [...s.open], sort: s.sort })));

const setOpen = (id: string, on: boolean) => useExplorer.setState((s) => { const open = new Set(s.open); if (on) open.add(id); else open.delete(id); return { open }; });

/** Opens the folders around an item so it can be seen. */
export function revealInExplorer(id: string, index: VaultIndex): void {
  useExplorer.setState((s) => { const open = new Set(s.open); for (let p = index.parent.get(id); p; p = index.parent.get(p)) open.add(p); return { open }; });
}

interface RowData { entry: Entry; depth: number }
const ROW = 28;
const DND = 'application/x-flint-entry';

export function entryMenu(e: { clientX: number; clientY: number }, entry: Entry, index: VaultIndex): void {
  const pinned = useVault.getState().settings.pinned.includes(entry.id);
  const items: (MenuItem | false)[] = [
    entry.kind === 'folder' && { label: 'New note here', run: () => { setOpen(entry.id, true); newNote(entry.id); } },
    entry.kind === 'folder' && { label: 'New folder here', run: () => { setOpen(entry.id, true); newFolder(entry.id); } },
    entry.kind !== 'folder' && { label: 'Open in new tab', run: () => ws.openEntry(entry.id, { newTab: true }) },
    entry.kind !== 'folder' && { label: 'Open to the right', run: () => ws.openEntry(entry.id, { split: 'row' }) },
    { label: '', separator: true },
    { label: 'Rename', run: () => { revealInExplorer(entry.id, index); useUi.setState({ renaming: entry.id }); } },
    { label: 'Move to…', run: () => openDialog(<MovePicker id={entry.id} />) },
    entry.kind === 'note' && { label: 'Duplicate', run: () => { const n = duplicateNote(entry.id); if (n) ws.openEntry(n.id); } },
    entry.kind === 'note' && { label: pinned ? 'Unpin' : 'Pin', run: () => togglePin(entry.id) },
    entry.kind !== 'folder' && { label: 'Copy link', run: () => copyText(`${entry.kind === 'file' ? '!' : ''}[[${index.linkText(entry)}]]`, 'Link') },
    { label: '', separator: true },
    { label: 'Move to Trash', danger: true, run: () => trash(entry.id) },
  ];
  showMenu(e, items);
}

const Row = memo(function Row({ entry, depth, top, open, active, pinned, renaming, dropping, index, onDrag }: RowData & { top: number; open: boolean; active: boolean; pinned: boolean; renaming: boolean; dropping: boolean; index: VaultIndex; onDrag: (id: string | null) => void }) {
  const folder = entry.kind === 'folder';
  const activate = (e: MouseEvent | KeyboardEvent) => {
    if (folder) setOpen(entry.id, !open);
    else ws.openEntry(entry.id, ws.eventOptions(e));
  };
  const Icon = entry.kind === 'note' ? FileText : entry.kind === 'file' ? (entry.mime.startsWith('image/') ? Image : Paperclip) : null;
  return (
    <div className={`tree-row${active ? ' is-active' : ''}${dropping ? ' is-drop' : ''}${folder ? ' is-folder' : ''}`} style={{ top, paddingLeft: 8 + depth * 16 }}
      role="treeitem" aria-level={depth + 1} aria-expanded={folder ? open : undefined} aria-selected={active} tabIndex={active ? 0 : -1} data-id={entry.id}
      draggable={!renaming}
      onDragStart={(e) => {
        e.dataTransfer.setData(DND, entry.id);
        if (entry.kind !== 'folder') e.dataTransfer.setData('text/plain', `${entry.kind === 'file' ? '!' : ''}[[${index.linkText(entry)}]]`);
        e.dataTransfer.effectAllowed = 'copyMove';
        onDrag(entry.id);
      }}
      onDragEnd={() => onDrag(null)}
      onClick={(e) => { if (!renaming) activate(e); }}
      onAuxClick={(e) => { if (e.button === 1 && !folder) ws.openEntry(entry.id, { newTab: true, background: true }); }}
      onContextMenu={(e) => { e.preventDefault(); entryMenu(e, entry, index); }}
      onKeyDown={(e) => {
        if (renaming) return;
        const go = (el: Element | null | undefined) => { if (el) { e.preventDefault(); (el as HTMLElement).focus(); } };
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(e); }
        else if (e.key === 'ArrowDown') go(e.currentTarget.nextElementSibling);
        else if (e.key === 'ArrowUp') go(e.currentTarget.previousElementSibling);
        else if (e.key === 'ArrowRight' && folder && !open) setOpen(entry.id, true);
        else if (e.key === 'ArrowLeft' && folder && open) setOpen(entry.id, false);
        else if (e.key === 'F2') { e.preventDefault(); e.stopPropagation(); useUi.setState({ renaming: entry.id }); }
        else if (e.key === 'Delete' || (e.key === 'Backspace' && e.metaKey)) { e.preventDefault(); trash(entry.id); }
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

export function Explorer() {
  const index = useIndex();
  const { open, sort } = useExplorer();
  const renaming = useUi((s) => s.renaming);
  const pinned = useVault((s) => s.settings.pinned);
  const activeId = ws.useWorkspace((s) => { const v = ws.activeTab(ws.focusedLeaf(s)).view; return 'id' in v ? v.id : null; });
  const [view, setView] = useState({ top: 0, height: 600 });
  const [drop, setDrop] = useState<string | null>(null);
  const dragging = useRef<string | null>(null);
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

  useLayoutEffect(() => {
    const el = scroller.current!;
    const measure = () => setView({ top: el.scrollTop, height: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Follow the open note, but only when it changes, so the user can still collapse its folder.
  useEffect(() => { if (activeId) revealInExplorer(activeId, index); }, [activeId]);
  useEffect(() => {
    const id = renaming && !renaming.includes(':') ? renaming : activeId;
    const at = rows.findIndex((r) => r.entry.id === id);
    const el = scroller.current!;
    if (at >= 0 && (at * ROW < el.scrollTop || (at + 1) * ROW > el.scrollTop + el.clientHeight)) el.scrollTop = Math.max(0, at * ROW - el.clientHeight / 2);
  }, [activeId, renaming]);

  const onDrag = useCallback((id: string | null) => { dragging.current = id; if (!id) setDrop(null); }, []);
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
    if (inside && dragging.current && !canMove(dragging.current, target || null)) { setDrop(null); return; }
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
          const id = e.dataTransfer.getData(DND);
          const target = targetOf(e);
          clearTimeout(hoverTimer.current);
          if (id) { e.preventDefault(); move(id, target || null); }
          else if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); importDropped(e.dataTransfer, target && index.path(target)); }
          setDrop(null);
        }}
        onContextMenu={(e) => { if ((e.target as Element).closest('.tree-row')) return; e.preventDefault(); showMenu(e, [{ label: 'New note', run: () => newNote(null) }, { label: 'New folder', run: () => newFolder() }]); }}>
        {!rows.length && <div className="empty-note"><p>No notes yet. You can drop a folder with notes here.</p><button className="button is-primary" onClick={() => newNote(null)}>Create a note</button></div>}
        <div role="tree" aria-label="Files" style={{ height: rows.length * ROW, position: 'relative' }}>
          {rows.slice(from, to).map((r, i) => (
            <Row key={r.entry.id} {...r} top={(from + i) * ROW} open={open.has(r.entry.id)} active={r.entry.id === activeId} pinned={pinned.includes(r.entry.id)} renaming={renaming === r.entry.id} dropping={drop === r.entry.id} index={index} onDrag={onDrag} />
          ))}
        </div>
      </div>
    </section>
  );
}
