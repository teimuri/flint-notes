/** Tabs and split panes. Saved per device; it stores only random ids, never titles. */
import { create } from 'zustand';
import { cache } from '../lib/idb';
import { startNote } from '../templates/startNote';
import { getIndex } from '../vault/linkIndex';
import { createFromLink } from '../vault/ops';
import { getEntry, getSettings } from '../vault/store';
import type { EditorMode } from '../vault/types';
import { useUi } from './ui';

export type View = { type: 'empty' } | { type: 'note'; id: string; mode: EditorMode } | { type: 'file'; id: string } | { type: 'graph' };
export interface Tab { id: string; view: View; back: View[]; forward: View[] }
export interface Leaf { type: 'leaf'; id: string; tabs: Tab[]; active: string }
export interface Split { type: 'split'; id: string; dir: 'row' | 'col'; children: Layout[]; sizes: number[] }
export type Layout = Leaf | Split;
export type Side = 'left' | 'right' | 'top' | 'bottom';
/** With `write`, the cursor goes to `from` to start typing there, and the page only scrolls if it has to. */
export interface Reveal { sub?: string; from?: number; to?: number; write?: boolean }

const newId = () => Math.random().toString(36).slice(2, 10);
const newTab = (view: View = { type: 'empty' }): Tab => ({ id: newId(), view, back: [], forward: [] });
const newLeaf = (tab = newTab()): Leaf => ({ type: 'leaf', id: newId(), tabs: [tab], active: tab.id });

interface WorkspaceState { root: Layout; focus: string }
const first = newLeaf();
export const useWorkspace = create<WorkspaceState>()(() => ({ root: first, focus: first.id }));

export function leaves(node: Layout = useWorkspace.getState().root): Leaf[] {
  return node.type === 'leaf' ? [node] : node.children.flatMap(leaves);
}
export const focusedLeaf = (s = useWorkspace.getState()): Leaf => leaves(s.root).find((l) => l.id === s.focus) ?? leaves(s.root)[0]!;
export const activeTab = (leaf = focusedLeaf()): Tab => leaf.tabs.find((t) => t.id === leaf.active) ?? leaf.tabs[0]!;
export const activeNoteId = (): string | null => { const v = activeTab().view; return v.type === 'note' ? v.id : null; };
/** For components: id of the note in the focused pane. */
export const useActiveNoteId = (): string | null => useWorkspace((s) => { const v = activeTab(focusedLeaf(s)).view; return v.type === 'note' ? v.id : null; });

function mapLeaf(node: Layout, id: string, fn: (leaf: Leaf) => Layout | null): Layout | null {
  if (node.type === 'leaf') return node.id === id ? fn(node) : node;
  const children: Layout[] = [];
  const sizes: number[] = [];
  node.children.forEach((c, i) => {
    const next = mapLeaf(c, id, fn);
    if (next) { children.push(next); sizes.push(node.sizes[i]!); }
  });
  if (!children.length) return null;
  if (children.length === 1) return children[0]!;
  const sum = sizes.reduce((a, b) => a + b, 0);
  return { ...node, children, sizes: sizes.map((s) => s / sum) };
}
function update(id: string, fn: (leaf: Leaf) => Layout | null, focus?: string): void {
  useWorkspace.setState((s) => {
    const root = mapLeaf(s.root, id, fn) ?? newLeaf();
    const wanted = focus ?? s.focus;
    return { root, focus: leaves(root).some((l) => l.id === wanted) ? wanted : leaves(root)[0]!.id };
  });
}

const sameView = (a: View, b: View) => a.type === b.type && ('id' in a ? a.id : '') === ('id' in b ? b.id : '');

/* A view scrolls to a heading or match once it is on screen. */
const reveals = new Map<string, Reveal>();
const revealListeners = new Set<(tabId: string) => void>();
export const takeReveal = (tabId: string): Reveal | undefined => { const r = reveals.get(tabId); reveals.delete(tabId); return r; };
export const onReveal = (fn: (tabId: string) => void): (() => void) => { revealListeners.add(fn); return () => revealListeners.delete(fn); };
function reveal(tabId: string, r: Reveal): void {
  reveals.set(tabId, r);
  setTimeout(() => { for (const fn of revealListeners) fn(tabId); });
}

export interface OpenOptions { newTab?: boolean; split?: 'row' | 'col'; reveal?: Reveal; leaf?: string; background?: boolean }

export function openView(view: View, o: OpenOptions = {}): void {
  useUi.setState({ drawer: null });
  let leaf = o.leaf ? (leaves().find((l) => l.id === o.leaf) ?? focusedLeaf()) : focusedLeaf();
  if (o.split) {
    const fresh = newLeaf(newTab(view));
    placeBeside(leaf.id, fresh, o.split === 'row' ? 'right' : 'bottom');
    if (o.reveal) reveal(fresh.active, o.reveal);
    return;
  }
  const open = o.newTab ? undefined : leaf.tabs.find((t) => sameView(t.view, view));
  const current = activeTab(leaf);
  let target = open ?? current;
  if (open) update(leaf.id, (l) => ({ ...l, active: open.id }), leaf.id);
  else if (o.newTab && current.view.type !== 'empty') {
    target = newTab(view);
    update(leaf.id, (l) => {
      const at = l.tabs.findIndex((t) => t.id === l.active) + 1;
      return { ...l, tabs: [...l.tabs.slice(0, at), target, ...l.tabs.slice(at)], active: o.background ? l.active : target.id };
    }, leaf.id);
  } else {
    update(leaf.id, (l) => ({
      ...l,
      tabs: l.tabs.map((t) => (t.id === current.id ? { ...t, view, back: t.view.type === 'empty' ? t.back : [...t.back, t.view].slice(-50), forward: [] } : t)),
    }), leaf.id);
  }
  leaf = focusedLeaf();
  if (o.reveal) reveal(target.id, o.reveal);
}

export function openEntry(id: string, o: OpenOptions & { mode?: EditorMode } = {}): void {
  const entry = getEntry(id);
  if (entry?.kind === 'note') openView({ type: 'note', id, mode: o.mode ?? getSettings().defaultMode }, o);
  else if (entry?.kind === 'file') openView({ type: 'file', id }, o);
}

/** Follows a [[link]]: opens the target, creating the note if it does not exist yet. */
export function openLink(href: string, fromId: string, o: OpenOptions = {}): void {
  const hash = href.indexOf('#');
  const target = (hash < 0 ? href : href.slice(0, hash)).trim();
  const sub = hash < 0 ? '' : href.slice(hash);
  const index = getIndex();
  const entry = target ? index.resolve(target, fromId) : getEntry(fromId);
  if (entry) openEntry(entry.id, { ...o, reveal: sub ? { sub } : undefined });
  else createLinked(target, fromId, o);
}
/** Creates the note a link asks for, from the template for new notes if there is one. */
export function createLinked(target: string, fromId?: string, o: OpenOptions = {}): void {
  const name = target.replace(/\.md$/i, '').split('/').pop();
  startNote({ name, from: fromId }, (_, body) => openEntry(createFromLink(target, fromId, body).id, o));
}
export const eventOptions = (e: { metaKey?: boolean; ctrlKey?: boolean; button?: number; altKey?: boolean; shiftKey?: boolean }): OpenOptions =>
  (e.metaKey || e.ctrlKey) && e.altKey ? { split: 'row' } : e.metaKey || e.ctrlKey || e.button === 1 ? { newTab: true } : {};

export function setFocus(leafId: string): void { if (useWorkspace.getState().focus !== leafId) useWorkspace.setState({ focus: leafId }); }
export const activateTab = (leafId: string, tabId: string): void => update(leafId, (l) => ({ ...l, active: tabId }), leafId);

export function closeTab(leafId: string, tabId: string): void {
  update(leafId, (l) => {
    const at = l.tabs.findIndex((t) => t.id === tabId);
    const tabs = l.tabs.filter((t) => t.id !== tabId);
    if (!tabs.length) return null;
    return { ...l, tabs, active: l.active === tabId ? tabs[Math.min(at, tabs.length - 1)]!.id : l.active };
  });
}
export const closeOthers = (leafId: string, tabId: string): void => update(leafId, (l) => ({ ...l, tabs: l.tabs.filter((t) => t.id === tabId), active: tabId }));
export const addTab = (leafId = focusedLeaf().id): void => update(leafId, (l) => { const t = newTab(); return { ...l, tabs: [...l.tabs, t], active: t.id }; }, leafId);
export function stepTab(step: number): void {
  const l = focusedLeaf();
  const at = l.tabs.findIndex((t) => t.id === l.active);
  activateTab(l.id, l.tabs[(at + step + l.tabs.length) % l.tabs.length]!.id);
}

function placeBeside(leafId: string, fresh: Leaf, side: Side): void {
  const dir = side === 'left' || side === 'right' ? 'row' : 'col';
  const before = side === 'left' || side === 'top';
  const insert = (node: Layout): Layout => {
    if (node.type === 'leaf') return node.id !== leafId ? node : { type: 'split', id: newId(), dir, children: before ? [fresh, node] : [node, fresh], sizes: [0.5, 0.5] };
    const at = node.children.findIndex((c) => c.type === 'leaf' && c.id === leafId);
    if (at >= 0 && node.dir === dir) {
      const children = [...node.children];
      const sizes = [...node.sizes];
      const half = sizes[at]! / 2;
      sizes[at] = half;
      children.splice(before ? at : at + 1, 0, fresh);
      sizes.splice(before ? at : at + 1, 0, half);
      return { ...node, children, sizes };
    }
    return { ...node, children: node.children.map(insert) };
  };
  useWorkspace.setState((s) => ({ root: insert(s.root), focus: fresh.id }));
}

export function splitPane(dir: 'row' | 'col', leafId = focusedLeaf().id): void {
  const leaf = leaves().find((l) => l.id === leafId);
  if (leaf) placeBeside(leafId, newLeaf(newTab(activeTab(leaf).view)), dir === 'row' ? 'right' : 'bottom');
}
export const resizeSplit = (id: string, sizes: number[]): void => {
  const apply = (n: Layout): Layout => (n.type === 'leaf' ? n : n.id === id ? { ...n, sizes } : { ...n, children: n.children.map(apply) });
  useWorkspace.setState((s) => ({ root: apply(s.root) }));
};

/** Moves a dragged tab to a position in a tab bar, or to a new pane at the edge of an existing one. */
export function moveTab(tabId: string, toLeaf: string, where: number | Side): void {
  const from = leaves().find((l) => l.tabs.some((t) => t.id === tabId));
  const tab = from?.tabs.find((t) => t.id === tabId);
  if (!from || !tab) return;
  if (typeof where === 'number') {
    if (from.id === toLeaf) {
      const old = from.tabs.indexOf(tab);
      const at = where > old ? where - 1 : where;
      update(toLeaf, (l) => { const tabs = l.tabs.filter((t) => t.id !== tabId); tabs.splice(at, 0, tab); return { ...l, tabs, active: tabId }; }, toLeaf);
      return;
    }
    update(toLeaf, (l) => { const tabs = [...l.tabs]; tabs.splice(where, 0, tab); return { ...l, tabs, active: tabId }; }, toLeaf);
    update(from.id, (l) => {
      const tabs = l.tabs.filter((t) => t.id !== tabId);
      return tabs.length ? { ...l, tabs, active: l.active === tabId ? tabs[0]!.id : l.active } : null;
    }, toLeaf);
    return;
  }
  if (from.id === toLeaf && from.tabs.length === 1) return;
  closeTab(from.id, tabId);
  placeBeside(toLeaf, newLeaf(tab), where);
}

export function setMode(tabId: string, mode: EditorMode): void {
  const leaf = leaves().find((l) => l.tabs.some((t) => t.id === tabId));
  if (leaf) update(leaf.id, (l) => ({ ...l, tabs: l.tabs.map((t) => (t.id === tabId && t.view.type === 'note' ? { ...t, view: { ...t.view, mode } } : t)) }));
}
let lastEdit: EditorMode = 'live';
/** Switches between reading and the last used editing mode. */
export function toggleReading(): void {
  const tab = activeTab();
  if (tab.view.type !== 'note') return;
  if (tab.view.mode !== 'read') lastEdit = tab.view.mode;
  setMode(tab.id, tab.view.mode === 'read' ? lastEdit : 'read');
}
export function toggleSource(): void {
  const tab = activeTab();
  if (tab.view.type === 'note') setMode(tab.id, tab.view.mode === 'source' ? 'live' : 'source');
}

/** False for views of notes that were deleted or are in the Trash. */
const isLive = (v: View): boolean => !('id' in v) || getEntry(v.id)?.trashedAt === null;

export function navigate(step: -1 | 1, leafId = focusedLeaf().id): void {
  update(leafId, (l) => ({
    ...l,
    tabs: l.tabs.map((t) => {
      if (t.id !== l.active) return t;
      const [from, to] = step < 0 ? [t.back, t.forward] : [t.forward, t.back];
      const rest = [...from];
      let next = rest.pop();
      while (next && !isLive(next)) next = rest.pop();
      if (!next) return t;
      const grown = [...to, t.view];
      return step < 0 ? { ...t, view: next, back: rest, forward: grown } : { ...t, view: next, forward: rest, back: grown };
    }),
  }));
}

/** Closes tabs whose note or file is gone. */
export function closeMissing(): void {
  for (const leaf of leaves()) {
    for (const tab of leaf.tabs) {
      if (!isLive(tab.view)) closeTab(leaf.id, tab.id);
    }
  }
}

const KEY = 'flint.workspace';
type Saved = WorkspaceState & { at?: number };
const snapshot = (): Saved => { const { root, focus } = useWorkspace.getState(); return { root, focus, at: Date.now() }; };
export function storeWorkspace(): void { localStorage.setItem(KEY, JSON.stringify(snapshot())); }
/** For quitting: Apple's engine writes localStorage to the disk a moment later, which can be too late. This is stored when it returns. */
export async function storeWorkspaceNow(): Promise<void> {
  storeWorkspace();
  await cache.set(KEY, snapshot()).catch(() => {});
}
/** Runs before restoreWorkspace, and brings back what the last quit stored if localStorage missed it. */
export async function recoverWorkspace(): Promise<void> {
  try {
    const kept = await cache.get<Saved>(KEY);
    const known = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Saved | null;
    if (kept && (kept.at ?? 0) > (known?.at ?? 0)) localStorage.setItem(KEY, JSON.stringify(kept));
  } catch { /* the tabs from before that open instead */ }
}
export function restoreWorkspace(): void {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Saved | null;
    if (saved?.root && leaves(saved.root).length) useWorkspace.setState({ root: saved.root, focus: saved.focus });
  } catch { /* start with one empty pane */ }
  closeMissing();
  let timer: ReturnType<typeof setTimeout>;
  useWorkspace.subscribe(() => { clearTimeout(timer); timer = setTimeout(storeWorkspace, 300); });
  window.addEventListener('pagehide', storeWorkspace);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') storeWorkspace(); });
}
