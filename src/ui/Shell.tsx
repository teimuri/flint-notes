import {
  ArrowLeft, AtSign, Bold, CalendarDays, CheckSquare, ChevronDown, Code, Command as CommandIcon, Files, Hash, Heading, Highlighter, IndentDecrease, IndentIncrease, Italic, LayoutTemplate, Link2, List, ListOrdered, ListTree,
  Lock, Menu as MenuIcon, PanelLeft, PanelRight, Paperclip, Pin, Plus, Quote, Redo2, Search, Settings as SettingsIcon, SquareStack, Strikethrough, Tags, Trash2, Undo2, Waypoints, ArrowUpRight, Brackets, Ellipsis, X, Moon, Sun
} from 'lucide-react';
import { type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { redo } from '@codemirror/commands';
import * as edit from '../editor/commands';
import { commitAll, currentEditor } from '../editor/hub';
import { uploadsRunning } from '../markdown/hydrate';
import { countWords } from '../markdown/parse';
import { isForImport } from '../vault/dropped';
import { fileUrl } from '../vault/attachments';
import { useIndex } from '../vault/linkIndex';
import { lock } from '../vault/session';
import { staysUnlocked } from '../vault/stay';
import { getSettings, useVault } from '../vault/store';
import { command, handleShortcut, importDropped, keyLabel, newNote, pickAttachment, withEditor } from './actions';
import { offerUpdate } from './dialogs/Connection';
import { CommandPalette, QuickSwitcher } from './dialogs/Pickers';
import { SettingsDialog } from './dialogs/Settings';
import { TrashDialog } from './dialogs/Trash';
import { GraphView } from './GraphView';
import { Explorer } from './panels/Explorer';
import { PinnedPanel, SearchPanel, TagPanel } from './panels/Left';
import { BacklinksPanel, OutgoingPanel, OutlinePanel } from './panels/Right';
import { type LeftPanel, type RightPanel, closeDialog, dismissToast, isPhone, onPhoneChange, openDialog, openSearch, showLeft, toggleSide, useUi } from './ui';
import { ModeButton, Workspace, noteMenu, tabTitle } from './Panes';
import * as ws from './workspace';

const LEFT: [LeftPanel, string, typeof Files][] = [['files', 'Files', Files], ['search', 'Search', Search], ['pinned', 'Pinned', Pin], ['tags', 'Tags', Tags]];
const RIGHT: [RightPanel, string, typeof Files][] = [['outline', 'Outline', ListTree], ['backlinks', 'Backlinks', AtSign], ['outgoing', 'Outgoing links', ArrowUpRight], ['graph', 'Local graph', Waypoints]];

export function Shell() {
  const phone = useSyncExternalStore(onPhoneChange, isPhone);
  const ui = useUi();
  const entries = useVault((s) => s.entries);
  useAutoLock();
  useEffect(() => {
    window.addEventListener('keydown', handleShortcut, true);
    return () => window.removeEventListener('keydown', handleShortcut, true);
  }, []);
  useEffect(() => ws.closeMissing(), [entries]);
  // A little later, so opening the vault comes first.
  useEffect(() => { const t = setTimeout(() => void offerUpdate().catch(() => {}), 8000); return () => clearTimeout(t); }, []);
  // A file dropped outside an editor would otherwise replace the app with that file. Folders and notes can be dropped anywhere.
  useEffect(() => {
    const block = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); };
    const drop = (e: DragEvent) => {
      const taken = e.defaultPrevented;
      block(e);
      if (!taken && isForImport(e.dataTransfer) && !document.querySelector('dialog[open]')) importDropped(e.dataTransfer!);
    };
    window.addEventListener('dragover', block);
    window.addEventListener('drop', drop);
    return () => { window.removeEventListener('dragover', block); window.removeEventListener('drop', drop); };
  }, []);

  return (
    <>
      {phone ? <PhoneLayout /> : (
        <div className="shell">
          <Ribbon />
          {ui.leftOpen && <SidePanel side="left" width={ui.leftWidth}><LeftSide /></SidePanel>}
          <main className="center"><Workspace single={false} /></main>
          {ui.rightOpen && <SidePanel side="right" width={ui.rightWidth}><RightSide /></SidePanel>}
          <StatusBar />
        </div>
      )}
      {ui.dialog}
      {ui.menu && <ContextMenu />}
      {ui.lightbox && <Lightbox id={ui.lightbox} />}
    </>
  );
}

function RibbonButton({ icon: Icon, label, keys, on, run }: { icon: typeof Files; label: string; keys?: string; on?: boolean; run: () => void }) {
  return <button className={`ribbon-button${on ? ' is-on' : ''}`} aria-label={label} title={keys ? `${label} (${keyLabel(keys)})` : label} onClick={run}><Icon size={18} strokeWidth={1.75} /></button>;
}

/** Light or dark in one click. Settings > Appearance can also follow the device. */
function ThemeButton({ render }: { render: (icon: typeof Files, label: string, run: () => void) => ReactNode }) {
  const theme = useVault((s) => s.settings.theme);
  const dark = theme === 'system' ? !window.matchMedia('(prefers-color-scheme: light)').matches : theme === 'dark';
  return render(dark ? Sun : Moon, dark ? 'Switch to light mode' : 'Switch to dark mode', () => command('theme').run());
}

function Ribbon() {
  const { left, leftOpen } = useUi();
  const run = (id: string) => () => command(id).run();
  return (
    <nav className="ribbon" aria-label="Main">
      <RibbonButton icon={PanelLeft} label="Toggle left sidebar" keys="Mod+Alt+B" run={() => toggleSide('left')} />
      {LEFT.map(([id, label, icon]) => <RibbonButton key={id} icon={icon} label={label} on={leftOpen && left === id} keys={id === 'search' ? 'Mod+Shift+F' : undefined} run={() => (id === 'search' ? openSearch() : showLeft(id))} />)}
      <hr />
      <RibbonButton icon={CalendarDays} label="Today's daily note" keys="Alt+D" run={run('daily')} />
      <RibbonButton icon={LayoutTemplate} label="Insert template" keys="Alt+T" run={run('template')} />
      <RibbonButton icon={Waypoints} label="Graph view" keys="Alt+G" run={run('graph')} />
      <RibbonButton icon={CommandIcon} label="Command palette" keys="Mod+P" run={run('palette')} />
      <span className="push" />
      <RibbonButton icon={Trash2} label="Trash" run={run('trash')} />
      <ThemeButton render={(Icon, label, run) => <RibbonButton icon={Icon} label={label} run={run} />} />
      <RibbonButton icon={SettingsIcon} label="Settings" keys="Mod+," run={run('settings')} />
      <RibbonButton icon={Lock} label="Lock vault" keys="Mod+Shift+L" run={run('lock')} />
      <RibbonButton icon={PanelRight} label="Toggle right sidebar" keys="Mod+Alt+R" run={() => toggleSide('right')} />
    </nav>
  );
}

function SidePanel({ side, width, children }: { side: 'left' | 'right'; width: number; children: ReactNode }) {
  const resize = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const start = e.clientX;
    const onMove = (m: PointerEvent) => {
      const next = Math.round(Math.max(190, Math.min(560, width + (side === 'left' ? m.clientX - start : start - m.clientX))));
      useUi.setState(side === 'left' ? { leftWidth: next } : { rightWidth: next });
    };
    const stop = () => { handle.removeEventListener('pointermove', onMove); handle.removeEventListener('lostpointercapture', stop); };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('lostpointercapture', stop);
  };
  return <aside className={`side is-${side}`} style={{ width }} aria-label={side === 'left' ? 'Left sidebar' : 'Right sidebar'}>{children}<div className="side-handle" onPointerDown={resize} onDoubleClick={() => useUi.setState(side === 'left' ? { leftWidth: 270 } : { rightWidth: 270 })} /></aside>;
}

function LeftSide() {
  const left = useUi((s) => s.left);
  return left === 'search' ? <SearchPanel /> : left === 'tags' ? <TagPanel /> : left === 'pinned' ? <PinnedPanel /> : <Explorer />;
}

function RightSide() {
  const right = useUi((s) => s.right);
  const noteId = ws.useActiveNoteId();
  return (
    <section className="panel">
      <div className="panel-tabs" role="tablist">{RIGHT.map(([id, label, Icon]) => <button key={id} role="tab" aria-selected={right === id} aria-label={label} title={label} className={right === id ? 'is-on' : ''} onClick={() => useUi.setState({ right: id })}><Icon size={16} /></button>)}</div>
      {right === 'graph' ? (noteId ? <GraphView key="local" center={noteId} /> : <p className="empty-note">Open a note to see its connections.</p>)
        : <div className="panel-scroll">{right === 'outline' ? <OutlinePanel /> : right === 'backlinks' ? <BacklinksPanel /> : <OutgoingPanel />}</div>}
    </section>
  );
}

const SYNC_TEXT = { saved: 'Saved', pending: 'Editing', saving: 'Saving…', offline: 'Offline, kept on this device', error: 'Not saved yet' } as const;
function SyncState() {
  const { sync, syncMessage } = useVault();
  return <span className={`sync is-${sync}`} role="status" title={syncMessage || undefined}><i aria-hidden />{SYNC_TEXT[sync]}{sync === 'error' && syncMessage && <small>{syncMessage}</small>}</span>;
}

function StatusBar() {
  const index = useIndex();
  const id = ws.useActiveNoteId();
  const note = id ? index.entries.get(id) : undefined;
  const body = note?.kind === 'note' ? note.body : '';
  const words = useMemo(() => countWords(body), [body]);
  const back = id ? (index.back.get(id)?.size ?? 0) : 0;
  return (
    <footer className="status-bar">
      <SyncState />
      <span className="push" />
      {id && <><button onClick={() => useUi.setState({ right: 'backlinks', rightOpen: true })}>{back} {back === 1 ? 'backlink' : 'backlinks'}</button><span>{words.toLocaleString()} {words === 1 ? 'word' : 'words'}</span><span>{body.length.toLocaleString()} characters</span></>}
    </footer>
  );
}

/* ---- Phone layout ---- */

function PhoneLayout() {
  const { drawer, left } = useUi();
  const { root, focus } = ws.useWorkspace();
  const tab = ws.activeTab(ws.focusedLeaf({ root, focus }));
  const tabs = ws.leaves(root).flatMap((l) => l.tabs);
  const shell = useRef<HTMLDivElement>(null);
  const editing = useEditorFocus();
  useVisibleHeight();
  useDrawerSwipe(shell, drawer);
  useBackToClose(drawer !== null, () => useUi.setState({ drawer: null }));
  const noteId = tab.view.type === 'note' ? tab.view.id : null;
  return (
    <div className={`phone${drawer ? ` has-${drawer}` : ''}`} ref={shell}>
      <header className="phone-head">
        <button className="icon-button" aria-label="Open files" onClick={() => useUi.setState({ drawer: 'left' })}><MenuIcon size={20} /></button>
        <span className="phone-title">{tabTitle(tab.view)}</span>
        <ModeButton tab={tab} />
        {noteId && <button className="icon-button" aria-label="More options" onClick={(e) => noteMenu(e, noteId)}><Ellipsis size={20} /></button>}
        <button className="icon-button" aria-label="Open outline and links" onClick={() => useUi.setState({ drawer: 'right' })}><PanelRight size={20} /></button>
      </header>
      <main className="phone-main"><Workspace single /></main>
      {editing ? <TouchToolbar /> : (
        <nav className="phone-nav" aria-label="Main">
          <button aria-label="Go back" disabled={!tab.back.length} onClick={() => ws.navigate(-1)}><ArrowLeft size={20} /></button>
          <button aria-label="Find a note" onClick={() => openDialog(<QuickSwitcher />)}><Search size={20} /></button>
          <button aria-label="New note" className="is-main" onClick={() => newNote()}><Plus size={22} /></button>
          <button aria-label={`Open tabs: ${tabs.length}`} onClick={() => openDialog(<TabSheet />)}><SquareStack size={20} /><b>{tabs.length}</b></button>
          <button aria-label="Commands" onClick={() => openDialog(<CommandPalette />)}><CommandIcon size={20} /></button>
        </nav>
      )}
      <div className="scrim" onClick={() => useUi.setState({ drawer: null })} />
      <aside className="drawer is-left" aria-label="Files and search" inert={drawer !== 'left'}>
        <div className="panel-tabs">{LEFT.map(([id, label, Icon]) => <button key={id} aria-label={label} aria-pressed={left === id} className={left === id ? 'is-on' : ''} onClick={() => useUi.setState({ left: id })}><Icon size={19} /></button>)}</div>
        <LeftSide />
        <div className="drawer-foot">
          <button aria-label="Today's daily note" onClick={() => { useUi.setState({ drawer: null }); command('daily').run(); }}><CalendarDays size={19} /></button>
          <button aria-label="Graph view" onClick={() => { useUi.setState({ drawer: null }); command('graph').run(); }}><Waypoints size={19} /></button>
          <button aria-label="Trash" onClick={() => openDialog(<TrashDialog />)}><Trash2 size={19} /></button>
          <ThemeButton render={(Icon, label, run) => <button aria-label={label} onClick={run}><Icon size={19} /></button>} />
          <button aria-label="Settings" onClick={() => openDialog(<SettingsDialog />)}><SettingsIcon size={19} /></button>
          <button aria-label="Lock vault" onClick={() => command('lock').run()}><Lock size={19} /></button>
        </div>
        <div className="drawer-sync"><SyncState /></div>
      </aside>
      <aside className="drawer is-right" aria-label="Outline and links" inert={drawer !== 'right'}>{drawer === 'right' && <RightSide />}</aside>
    </div>
  );
}

function TabSheet() {
  useBackToClose(true, closeDialog);
  const { root, focus } = ws.useWorkspace();
  const leaf = ws.focusedLeaf({ root, focus });
  return (
    <div className="sheet" onClick={closeDialog}>
      <div className="sheet-body" onClick={(e) => e.stopPropagation()}>
        <h2>Open tabs</h2>
        <ul className="plain-list">
          {ws.leaves(root).flatMap((l) => l.tabs.map((t) => (
            <li key={t.id} className={l.id === leaf.id && t.id === l.active ? 'is-active' : ''}>
              <button className="list-link" onClick={() => { ws.activateTab(l.id, t.id); closeDialog(); }}>{tabTitle(t.view)}</button>
              <button className="icon-button" aria-label={`Close ${tabTitle(t.view)}`} onClick={() => ws.closeTab(l.id, t.id)}><X size={16} /></button>
            </li>
          )))}
        </ul>
        <button className="button is-wide" onClick={() => { ws.addTab(); closeDialog(); }}><Plus size={16} /> New tab</button>
      </div>
    </div>
  );
}

/** Formatting buttons that sit right above the on-screen keyboard. */
function TouchToolbar() {
  const items: [typeof Files, string, () => void][] = [
    [Undo2, 'Undo', () => withEditor(edit.undoStep)], [Redo2, 'Redo', () => withEditor(redo)],
    [Brackets, 'Link to a note', () => withEditor(edit.insertWikiLink)], [Hash, 'Tag', () => withEditor(edit.insertTag)], [Heading, 'Heading', () => withEditor(edit.cycleHeading)],
    [Bold, 'Bold', () => withEditor(edit.toggleWrap('**'))], [Italic, 'Italic', () => withEditor(edit.toggleWrap('*'))], [Highlighter, 'Highlight', () => withEditor(edit.toggleWrap('=='))],
    [CheckSquare, 'Task', () => withEditor(edit.toggleTask)], [List, 'Bulleted list', () => withEditor(edit.toggleBullets)], [ListOrdered, 'Numbered list', () => withEditor(edit.toggleNumbers)],
    [IndentIncrease, 'Indent', () => withEditor(edit.indent)], [IndentDecrease, 'Outdent', () => withEditor(edit.outdent)], [Paperclip, 'Attach a file', () => pickAttachment()],
    [Strikethrough, 'Strikethrough', () => withEditor(edit.toggleWrap('~~'))], [Code, 'Code', () => withEditor(edit.toggleWrap('`'))], [Quote, 'Quote', () => withEditor(edit.toggleQuote)], [Link2, 'Web link', () => withEditor(edit.insertLink)],
  ];
  return (
    // Preventing the default on pointer down keeps the keyboard open.
    <div className="touch-toolbar" role="toolbar" aria-label="Formatting" onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()} data-no-swipe>
      <div className="touch-scroll">{items.map(([Icon, label, run]) => <button key={label} aria-label={label} onClick={run}><Icon size={19} /></button>)}</div>
      <button className="touch-done" aria-label="Hide keyboard" onClick={() => currentEditor()?.contentDOM.blur()}><ChevronDown size={20} /></button>
    </div>
  );
}

/** Lets Android's Back gesture close a drawer or overlay instead of leaving the app. Dialogs already do this by themselves. */
function useBackToClose(active: boolean, close: () => void): void {
  const run = useRef(close);
  run.current = close;
  useEffect(() => {
    const Watcher = (window as { CloseWatcher?: new () => { onclose: (() => void) | null; destroy: () => void } }).CloseWatcher;
    if (!active || !Watcher) return;
    const watcher = new Watcher();
    watcher.onclose = () => run.current();
    return () => { watcher.onclose = null; watcher.destroy(); };
  }, [active]);
}

function useEditorFocus(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const check = () => { clearTimeout(timer); timer = setTimeout(() => setOn(!!document.activeElement?.closest('.cm-content')), 30); };
    document.addEventListener('focusin', check);
    document.addEventListener('focusout', check);
    return () => { clearTimeout(timer); document.removeEventListener('focusin', check); document.removeEventListener('focusout', check); };
  }, []);
  return on;
}

/** Follows the space left by the on-screen keyboard, for browsers that do not resize the page themselves. */
function useVisibleHeight(): void {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const apply = () => { document.documentElement.style.setProperty('--visible-height', `${Math.round(vv.height)}px`); if (vv.offsetTop) window.scrollTo(0, 0); };
    apply();
    vv.addEventListener('resize', apply);
    vv.addEventListener('scroll', apply);
    return () => { vv.removeEventListener('resize', apply); vv.removeEventListener('scroll', apply); document.documentElement.style.removeProperty('--visible-height'); };
  }, []);
}

/** Lets either drawer be pulled open or pushed closed with a finger. */
function useDrawerSwipe(shell: RefObject<HTMLDivElement | null>, drawer: 'left' | 'right' | null): void {
  const open = useRef(drawer);
  open.current = drawer;
  useLayoutEffect(() => {
    const root = shell.current!;
    let start: { x: number; y: number; t: number } | null = null;
    let side: 'left' | 'right' | null = null;
    let width = 1;
    const scrollsSideways = (el: Element | null, dx: number): boolean => {
      for (let n = el; n && n !== root; n = n.parentElement) {
        if (n.hasAttribute('data-no-swipe') || n instanceof HTMLInputElement) return true;
        if (n.scrollWidth > n.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(n).overflowX) && (dx < 0 ? n.scrollLeft + n.clientWidth < n.scrollWidth - 1 : n.scrollLeft > 0)) return true;
      }
      return false;
    };
    const begin = (e: TouchEvent) => { start = e.touches.length === 1 ? { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY, t: Date.now() } : null; side = null; };
    const moveBy = (e: TouchEvent) => {
      if (!start) return;
      const dx = e.touches[0]!.clientX - start.x;
      const dy = e.touches[0]!.clientY - start.y;
      if (!side) {
        if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { start = null; return; }
        if (Math.abs(dx) < 14 || Math.abs(dx) < Math.abs(dy) * 1.6) return;
        if ((!open.current && scrollsSideways(e.target as Element, dx)) || (window.getSelection()?.toString() ?? '') !== '') { start = null; return; }
        side = open.current ?? (dx > 0 ? 'left' : 'right');
        width = root.querySelector<HTMLElement>(`.drawer.is-${side}`)!.offsetWidth;
        root.classList.add('is-swiping');
      }
      e.preventDefault();
      const sign = side === 'left' ? 1 : -1;
      const shown = Math.max(0, Math.min(1, (open.current ? 1 : 0) + (dx * sign) / width));
      root.style.setProperty(`--pull-${side}`, String(shown));
      root.style.setProperty('--pull', String(shown));
    };
    const end = (e: TouchEvent) => {
      if (start && side) {
        const dx = e.changedTouches[0]!.clientX - start.x;
        const sign = side === 'left' ? 1 : -1;
        const speed = (dx * sign) / Math.max(1, Date.now() - start.t);
        const shown = (open.current ? 1 : 0) + (dx * sign) / width;
        const wanted = Math.abs(speed) > 0.35 ? speed > 0 : shown > 0.5;
        useUi.setState({ drawer: wanted ? side : null });
      }
      root.classList.remove('is-swiping');
      for (const p of ['--pull-left', '--pull-right', '--pull']) root.style.removeProperty(p);
      start = side = null;
    };
    root.addEventListener('touchstart', begin, { passive: true });
    root.addEventListener('touchmove', moveBy, { passive: false });
    root.addEventListener('touchend', end);
    root.addEventListener('touchcancel', end);
    return () => { root.removeEventListener('touchstart', begin); root.removeEventListener('touchmove', moveBy); root.removeEventListener('touchend', end); root.removeEventListener('touchcancel', end); };
  }, []);
}

/* ---- Overlays ---- */

function ContextMenu() {
  const menu = useUi((s) => s.menu)!;
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ left: menu.x, top: menu.y, ready: false });
  const close = () => useUi.setState({ menu: null });
  useLayoutEffect(() => {
    const r = ref.current!.getBoundingClientRect();
    setAt({ left: Math.max(6, Math.min(menu.x, innerWidth - r.width - 6)), top: Math.max(6, Math.min(menu.y, innerHeight - r.height - 6)), ready: true });
  }, [menu]);
  // The menu leaves the focus where it is, so that the phone's keyboard stays, and takes these keys from there.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      const items = [...ref.current!.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
      const i = items.indexOf(document.activeElement as HTMLElement);
      if (e.key === 'ArrowDown') items[(i + 1) % items.length]?.focus();
      else if (e.key === 'ArrowUp') items[(Math.max(i, 0) - 1 + items.length) % items.length]?.focus();
      else if (e.key === 'Escape' || e.key === 'Tab') { close(); if (i >= 0) before?.focus(); }
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [menu]);
  return (
    <div className="menu-layer" onPointerDown={(e) => { if (e.target === e.currentTarget) close(); }} onContextMenu={(e) => { e.preventDefault(); close(); }}>
      <div className="menu" role="menu" ref={ref} style={{ left: at.left, top: at.top, visibility: at.ready ? 'visible' : 'hidden' }}>
        {menu.items.map((item, i) => (item.separator ? <hr key={i} /> : (
          <button key={i} role={item.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={item.checked} className={`${item.danger ? 'is-danger' : ''}${item.checked ? ' is-checked' : ''}`} onClick={() => { close(); item.run?.(); }}>{item.label}</button>
        )))}
      </div>
    </div>
  );
}

export function Toasts() {
  const toasts = useUi((s) => s.toasts);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast is-${t.tone}`}><span>{t.message}</span>
          {t.action && <button className="text-button" onClick={() => { dismissToast(t.id); t.action!.run(); }}>{t.action.label}</button>}
          <button className="icon-button" aria-label="Dismiss" onClick={() => dismissToast(t.id)}><X size={14} /></button>
        </div>
      ))}
    </div>
  );
}

function Lightbox({ id }: { id: string }) {
  const [url, setUrl] = useState('');
  const close = () => useUi.setState({ lightbox: null });
  useBackToClose(true, close);
  useEffect(() => { void fileUrl(id).then(setUrl, close); }, [id]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  return <div className="lightbox" role="dialog" aria-label="Image" onClick={close}>{url && <img src={url} alt="" />}<button className="icon-button" aria-label="Close" autoFocus><X size={22} /></button></div>;
}

/** Locks after a period without input. Uses the clock, not a timer, so sleep and background tabs count as idle time. */
function useAutoLock(): void {
  useEffect(() => {
    let last = Date.now();
    const active = () => { last = Date.now(); };
    const check = () => {
      const minutes = staysUnlocked() ? 0 : getSettings().autoLockMinutes;
      if (!minutes || Date.now() - last < minutes * 60_000 || uploadsRunning()) return;
      commitAll();
      void lock(`Locked after ${minutes < 60 ? `${minutes} minute${minutes === 1 ? '' : 's'}` : `${minutes / 60} hour${minutes === 60 ? '' : 's'}`} without activity.`);
    };
    const events = ['pointerdown', 'keydown', 'wheel', 'touchmove'] as const;
    // Check before counting the input that wakes the device as activity.
    const onInput = () => { check(); active(); };
    for (const e of events) window.addEventListener(e, onInput, { passive: true, capture: true });
    document.addEventListener('visibilitychange', check);
    const timer = setInterval(check, 5000);
    return () => { for (const e of events) window.removeEventListener(e, onInput, { capture: true }); document.removeEventListener('visibilitychange', check); clearInterval(timer); };
  }, []);
}
