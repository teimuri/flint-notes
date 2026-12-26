import { ArrowLeft, ArrowRight, BookOpen, Code2, Download, Ellipsis, FilePlus2, PenLine, Plus, Search, Waypoints, X, CalendarDays } from 'lucide-react';
import { type DragEvent, type PointerEvent, useEffect, useRef, useState } from 'react';
import { fileUrl, isImage, isPdf, loadFile } from '../vault/attachments';
import { formatBytes } from '../lib/dates';
import { getIndex, useIndex } from '../vault/linkIndex';
import { saveAs } from '../vault/portability';
import { getEntry, useVault } from '../vault/store';
import type { Attachment } from '../vault/types';
import { mountPdf } from '../markdown/pdf';
import { command, keyLabel, newNote, openDaily } from './actions';
import { MovePicker, QuickSwitcher } from './dialogs/Pickers';
import { GraphView } from './GraphView';
import { NoteView } from './NoteView';
import { entryMenu } from './panels/Explorer';
import { openDialog, openSearch, showMenu, useUi } from './ui';
import * as ws from './workspace';

const TAB_DND = 'application/x-flint-tab';

export function tabTitle(view: ws.View): string {
  if (view.type === 'empty') return 'New tab';
  if (view.type === 'graph') return 'Graph';
  return getEntry(view.id)?.name ?? 'Missing';
}

export function Workspace({ single }: { single: boolean }) {
  const { root, focus } = ws.useWorkspace();
  useVault((s) => s.entries);
  if (single) return <Pane leaf={ws.focusedLeaf({ root, focus })} focused single />;
  return <LayoutNode node={root} focus={focus} />;
}

function LayoutNode({ node, focus }: { node: ws.Layout; focus: string }) {
  const box = useRef<HTMLDivElement>(null);
  if (node.type === 'leaf') return <Pane leaf={node} focused={node.id === focus} />;
  const drag = (i: number) => (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const rect = box.current!.getBoundingClientRect();
    const total = node.dir === 'row' ? rect.width : rect.height;
    const start = node.dir === 'row' ? e.clientX : e.clientY;
    const sizes = node.sizes;
    const onMove = (m: globalThis.PointerEvent) => {
      const delta = ((node.dir === 'row' ? m.clientX : m.clientY) - start) / total;
      const pair = sizes[i]! + sizes[i + 1]!;
      const a = Math.max(Math.min(0.12, pair / 2), Math.min(pair - Math.min(0.12, pair / 2), sizes[i]! + delta));
      ws.resizeSplit(node.id, sizes.map((s, j) => (j === i ? a : j === i + 1 ? pair - a : s)));
    };
    const stop = () => { handle.removeEventListener('pointermove', onMove); handle.removeEventListener('lostpointercapture', stop); };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('lostpointercapture', stop);
  };
  return (
    <div className={`split is-${node.dir}`} ref={box}>
      {node.children.map((c, i) => (
        <div key={c.id} className="split-item" style={{ flexGrow: node.sizes[i], flexBasis: 0 }}>
          <LayoutNode node={c} focus={focus} />
          {i < node.children.length - 1 && <div className="split-handle" role="separator" aria-orientation={node.dir === 'row' ? 'vertical' : 'horizontal'} onPointerDown={drag(i)} onDoubleClick={() => ws.resizeSplit(node.id, node.sizes.map(() => 1 / node.sizes.length))} />}
        </div>
      ))}
    </div>
  );
}

function edgeOf(e: DragEvent<HTMLElement>): ws.Side | 'center' {
  const r = e.currentTarget.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width;
  const y = (e.clientY - r.top) / r.height;
  const [side, d] = ([['left', x], ['right', 1 - x], ['top', y], ['bottom', 1 - y]] as [ws.Side, number][]).sort((a, b) => a[1] - b[1])[0]!;
  return d < 0.25 ? side : 'center';
}

function Pane({ leaf, focused, single }: { leaf: ws.Leaf; focused: boolean; single?: boolean }) {
  const tab = ws.activeTab(leaf);
  const [zone, setZone] = useState<ws.Side | 'center' | null>(null);
  const [slot, setSlot] = useState<number | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const isTab = (e: DragEvent) => e.dataTransfer.types.includes(TAB_DND);
  useEffect(() => { bar.current?.querySelector('.is-active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [leaf.active]);

  return (
    <section className={`pane${focused ? ' is-focused' : ''}`} onPointerDownCapture={() => ws.setFocus(leaf.id)}>
      {!single && (
        <div className="tab-bar" ref={bar} role="tablist" onDragOver={(e) => {
          if (!isTab(e)) return;
          e.preventDefault();
          const tabs = [...e.currentTarget.querySelectorAll('.tab')];
          const at = tabs.findIndex((t) => { const r = t.getBoundingClientRect(); return e.clientX < r.left + r.width / 2; });
          setSlot(at < 0 ? tabs.length : at);
        }} onDragLeave={() => setSlot(null)} onDrop={(e) => { if (isTab(e)) { e.preventDefault(); ws.moveTab(e.dataTransfer.getData(TAB_DND), leaf.id, slot ?? leaf.tabs.length); } setSlot(null); }}>
          {leaf.tabs.map((t, i) => (
            <div key={t.id} className={`tab${t.id === leaf.active ? ' is-active' : ''}${slot === i ? ' is-before' : ''}${slot === leaf.tabs.length && i === leaf.tabs.length - 1 ? ' is-after' : ''}`} draggable
              onDragStart={(e) => { e.dataTransfer.setData(TAB_DND, t.id); e.dataTransfer.effectAllowed = 'move'; }}
              onAuxClick={(e) => { if (e.button === 1) ws.closeTab(leaf.id, t.id); }}
              onContextMenu={(e) => { e.preventDefault(); showMenu(e, [{ label: 'Close', run: () => ws.closeTab(leaf.id, t.id) }, leaf.tabs.length > 1 && { label: 'Close other tabs', run: () => ws.closeOthers(leaf.id, t.id) }, { label: '', separator: true }, { label: 'Split right', run: () => { ws.activateTab(leaf.id, t.id); ws.splitPane('row', leaf.id); } }, { label: 'Split down', run: () => { ws.activateTab(leaf.id, t.id); ws.splitPane('col', leaf.id); } }]); }}>
              <button role="tab" aria-selected={t.id === leaf.active} className="tab-name" title={tabTitle(t.view)} onClick={() => ws.activateTab(leaf.id, t.id)}>{tabTitle(t.view)}</button>
              <button className="tab-close" aria-label={`Close ${tabTitle(t.view)}`} onClick={() => ws.closeTab(leaf.id, t.id)}><X size={13} /></button>
            </div>
          ))}
          <button className="icon-button tab-new" title="New tab" aria-label="New tab" onClick={() => ws.addTab(leaf.id)}><Plus size={16} /></button>
        </div>
      )}
      <div className="pane-body" onDragOver={(e) => { if (isTab(e)) { e.preventDefault(); setZone(edgeOf(e)); } }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setZone(null); }}
        onDrop={(e) => { if (!isTab(e)) return; e.preventDefault(); e.stopPropagation(); const at = edgeOf(e); setZone(null); ws.moveTab(e.dataTransfer.getData(TAB_DND), leaf.id, at === 'center' ? leaf.tabs.length : at); }}>
        {!single && tab.view.type !== 'empty' && <ViewHeader tab={tab} leaf={leaf} />}
        <TabContent key={tab.id} tab={tab} leaf={leaf} />
        {zone && <div className={`drop-preview is-${zone}`} />}
      </div>
    </section>
  );
}

function TabContent({ tab, leaf }: { tab: ws.Tab; leaf: ws.Leaf }) {
  const { view } = tab;
  if (view.type === 'graph') return <GraphView />;
  if (view.type === 'empty') return <EmptyView />;
  const entry = getEntry(view.id);
  if (!entry || entry.trashedAt !== null) return <p className="empty-note">This item is no longer in the vault.</p>;
  if (view.type === 'file') return <FileView file={entry as Attachment} />;
  return <NoteView key={view.id} tabId={tab.id} leafId={leaf.id} noteId={view.id} mode={view.mode} />;
}

export function noteMenu(at: { clientX: number; clientY: number }, id: string): void {
  const pinned = useVault.getState().settings.pinned.includes(id);
  const cmd = (name: string, label: string) => ({ label, run: () => command(name).run() });
  showMenu(at, [
    cmd('source', 'Toggle source mode'), cmd('find', 'Find and replace'), cmd('template', 'Insert template'), cmd('add-property', 'Add property'), { label: '', separator: true },
    cmd('rename', 'Rename'), { label: 'Move to…', run: () => openDialog(<MovePicker ids={[id]} />) }, cmd('pin', pinned ? 'Unpin' : 'Pin'), cmd('duplicate', 'Duplicate'), cmd('copy-link', 'Copy link'), { label: '', separator: true },
    cmd('split-right', 'Split right'), cmd('split-down', 'Split down'), cmd('local-graph', 'Local graph'), { label: '', separator: true }, { ...cmd('trash-note', 'Move to Trash'), danger: true },
  ]);
}

export function ModeButton({ tab }: { tab: ws.Tab }) {
  if (tab.view.type !== 'note') return null;
  const reading = tab.view.mode === 'read';
  const label = reading ? 'Edit' : 'Reading view';
  return <button className="icon-button" title={`${label} (${keyLabel('Mod+E')})`} aria-label={label} onClick={ws.toggleReading}>{reading ? <PenLine size={16} /> : <BookOpen size={16} />}</button>;
}

function ViewHeader({ tab, leaf }: { tab: ws.Tab; leaf: ws.Leaf }) {
  const index = useIndex();
  const { view } = tab;
  const id = 'id' in view ? view.id : null;
  const crumbs = id ? index.path(id).split('/') : ['Graph'];
  return (
    <header className="view-head">
      <button className="icon-button" title="Back" aria-label="Back" disabled={!tab.back.length} onClick={() => ws.navigate(-1, leaf.id)}><ArrowLeft size={16} /></button>
      <button className="icon-button" title="Forward" aria-label="Forward" disabled={!tab.forward.length} onClick={() => ws.navigate(1, leaf.id)}><ArrowRight size={16} /></button>
      <div className="crumbs">{crumbs.map((c, i) => <span key={i} className={i === crumbs.length - 1 ? 'is-last' : ''}>{c}</span>)}</div>
      {view.type === 'note' && view.mode === 'source' && <button className="icon-button is-on" title="Back to Live Preview" aria-label="Back to Live Preview" onClick={ws.toggleSource}><Code2 size={16} /></button>}
      <ModeButton tab={tab} />
      {id && <button className="icon-button" title="More" aria-label="More options" onClick={(e) => (view.type === 'note' ? noteMenu(e, id) : entryMenu(e, getEntry(id)!, getIndex()))}><Ellipsis size={16} /></button>}
    </header>
  );
}

function EmptyView() {
  const actions = [
    { icon: FilePlus2, label: 'New note', keys: command('new-note').keys!, run: () => newNote(null) },
    { icon: Search, label: 'Open a note', keys: 'Mod+O', run: () => openDialog(<QuickSwitcher />) },
    { icon: CalendarDays, label: "Today's daily note", keys: 'Alt+D', run: () => openDaily() },
    { icon: Search, label: 'Search all notes', keys: 'Mod+Shift+F', run: () => openSearch() },
    { icon: Waypoints, label: 'Graph view', keys: 'Alt+G', run: () => ws.openView({ type: 'graph' }) },
  ];
  return <div className="empty-view"><ul>{actions.map((a) => <li key={a.label}><button onClick={a.run}><a.icon size={16} aria-hidden /><span>{a.label}</span><kbd>{keyLabel(a.keys)}</kbd></button></li>)}</ul></div>;
}

function FileView({ file }: { file: Attachment }) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const pages = useRef<HTMLDivElement>(null);
  const pdf = isPdf(file.mime);
  useEffect(() => {
    let gone = false;
    let stop = () => {};
    setError('');
    setUrl('');
    const fail = (e: Error) => { if (!gone) setError(e.message); };
    if (pdf) mountPdf(pages.current!, file.id).then((fn) => { if (gone) fn(); else stop = fn; }, fail);
    else fileUrl(file.id).then((u) => { if (!gone) setUrl(u); }, fail);
    return () => { gone = true; stop(); };
  }, [file.id, attempt]);
  return (
    <div className="file-view">
      <div className="file-bar"><span>{file.name}</span><small>{formatBytes(file.size)}{file.width ? `, ${file.width} × ${file.height}` : ''}</small><button className="button" onClick={() => void loadFile(file.id).then((b) => saveAs(b, file.name)).catch((e: Error) => setError(e.message))}><Download size={14} /> Download</button></div>
      {error && <p className="form-error" role="alert">{error} <button className="text-button" onClick={() => setAttempt(attempt + 1)}>Try again</button></p>}
      {pdf ? <div className="pdf-pages is-full" ref={pages}>{!error && <div className="pdf-page is-loading" />}</div>
        : isImage(file.mime) ? url && <div className="file-image"><img src={url} alt={file.name} onClick={() => useUi.setState({ lightbox: file.id })} /></div>
        : file.mime.startsWith('audio/') ? url && <audio controls src={url} /> : file.mime.startsWith('video/') ? url && <video controls src={url} /> : <p className="empty-note">There is no preview for this type of file. You can download it.</p>}
    </div>
  );
}
