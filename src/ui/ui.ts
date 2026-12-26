/** Short-lived interface state: dialogs, messages, side panels, menus. */
import type { ReactNode } from 'react';
import { create } from 'zustand';

export interface Toast { id: number; message: string; tone: 'info' | 'error'; action?: { label: string; run: () => void } }
export type LeftPanel = 'files' | 'search' | 'pinned' | 'tags';
export type RightPanel = 'outline' | 'backlinks' | 'outgoing' | 'graph';
export interface MenuItem { label: string; icon?: ReactNode; run?: () => void; danger?: boolean; separator?: boolean; checked?: boolean }
export interface Menu { x: number; y: number; items: MenuItem[] }

interface UiState {
  toasts: Toast[];
  dialog: ReactNode | null;
  menu: Menu | null;
  lightbox: string | null;
  left: LeftPanel;
  right: RightPanel;
  leftOpen: boolean;
  rightOpen: boolean;
  leftWidth: number;
  rightWidth: number;
  /** On phones the side panels slide over the note instead. */
  drawer: 'left' | 'right' | null;
  searchText: string;
  searchFocus: number;
  renaming: string | null;
}

const LAYOUT_KEY = 'flint.panels';
const saved = (() => { try { return JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '{}') as Partial<UiState>; } catch { return {}; } })();

export const useUi = create<UiState>()(() => ({
  toasts: [], dialog: null, menu: null, lightbox: null, left: 'files', right: 'outline', leftOpen: true, rightOpen: true, leftWidth: 270, rightWidth: 270, drawer: null, searchText: '', searchFocus: 0, renaming: null,
  ...saved,
}));
useUi.subscribe((s, p) => {
  if (s.left === p.left && s.right === p.right && s.leftOpen === p.leftOpen && s.rightOpen === p.rightOpen && s.leftWidth === p.leftWidth && s.rightWidth === p.rightWidth) return;
  const { left, right, leftOpen, rightOpen, leftWidth, rightWidth } = s;
  localStorage.setItem(LAYOUT_KEY, JSON.stringify({ left, right, leftOpen, rightOpen, leftWidth, rightWidth }));
});

/** Narrow windows, and phones turned sideways. The screen's height is used because the window's shrinks when the keyboard opens. Keep in step with app.css. */
const phone = window.matchMedia('(max-width: 760px), (pointer: coarse) and (max-device-height: 500px)');
export const isPhone = (): boolean => phone.matches;
export const onPhoneChange = (fn: () => void): (() => void) => { phone.addEventListener('change', fn); return () => phone.removeEventListener('change', fn); };

let toastId = 0;
export function toast(message: string, o: { tone?: Toast['tone']; action?: Toast['action']; ms?: number } = {}): void {
  const id = ++toastId;
  useUi.setState((s) => ({ toasts: [...s.toasts.slice(-3), { id, message, tone: o.tone ?? 'info', action: o.action }] }));
  setTimeout(() => dismissToast(id), o.ms ?? (o.action || o.tone === 'error' ? 9000 : 3500));
}
export const dismissToast = (id: number): void => useUi.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
export function copyText(text: string, what: string): void {
  void navigator.clipboard.writeText(text).then(() => toast(`${what} copied`), () => toast('Copying was blocked', { tone: 'error' }));
}
export const openDialog = (dialog: ReactNode): void => useUi.setState({ dialog, menu: null, drawer: null });
export const closeDialog = (): void => useUi.setState({ dialog: null });

export function showMenu(at: { clientX: number; clientY: number }, items: (MenuItem | false | null | undefined)[]): void {
  useUi.setState({ menu: { x: at.clientX, y: at.clientY, items: items.filter((i): i is MenuItem => !!i) } });
}

export function showLeft(panel: LeftPanel): void {
  if (isPhone()) useUi.setState({ left: panel, drawer: 'left' });
  else useUi.setState((s) => ({ left: panel, leftOpen: !(s.leftOpen && s.left === panel) || panel === 'search' }));
}
export function showRight(panel: RightPanel): void {
  if (isPhone()) useUi.setState({ right: panel, drawer: 'right' });
  else useUi.setState({ right: panel, rightOpen: true });
}
export function toggleSide(side: 'left' | 'right'): void {
  if (isPhone()) useUi.setState((s) => ({ drawer: s.drawer === side ? null : side }));
  else useUi.setState((s) => (side === 'left' ? { leftOpen: !s.leftOpen } : { rightOpen: !s.rightOpen }));
}

export function openSearch(text?: string): void {
  useUi.setState((s) => ({ left: 'search', leftOpen: true, drawer: isPhone() ? 'left' : null, searchText: text ?? s.searchText, searchFocus: s.searchFocus + 1 }));
}
export const openTag = (tag: string): void => openSearch(`tag:#${tag}`);
