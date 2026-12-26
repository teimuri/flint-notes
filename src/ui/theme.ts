import { tell } from '../lib/native';
import { type Settings, completeSettings } from '../vault/types';

const KEY = 'flint.look';
type Look = Pick<Settings, 'theme' | 'accent' | 'interfaceFont' | 'textFont' | 'monoFont' | 'fontSize' | 'lineHeight' | 'lineWidth'>;
const light = window.matchMedia('(prefers-color-scheme: light)');
let current: Look | null = null;

/** Picks black or white text for use on the accent color. */
function readableOn(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const channel = (v: number) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const lum = 0.2126 * channel(n >> 16) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
  return 1.05 / (lum + 0.05) >= (lum + 0.05) / 0.05 ? '#ffffff' : '#111113';
}

/** The colour around the interface: the title bar, the status bar. The same as --bg-side. */
const EDGE = { dark: '#0b0b0b', light: '#f5f5f5' };

export function applyLook(look: Look): void {
  const s = completeSettings(look);
  current = s;
  const root = document.documentElement;
  const theme = s.theme === 'system' ? (light.matches ? 'light' : 'dark') : s.theme;
  root.dataset.theme = theme;
  const set = (name: string, value: string) => (value ? root.style.setProperty(name, value) : root.style.removeProperty(name));
  const accent = /^#[\da-f]{6}$/i.test(s.accent) ? s.accent : '#ff8a3d';
  const font = (f: string) => (f.trim() ? f.trim().replace(/[;{}]/g, '') : '');
  set('--accent', accent);
  set('--on-accent', readableOn(accent));
  set('--font-ui', font(s.interfaceFont) && `${font(s.interfaceFont)}, var(--font-system)`);
  set('--font-text', font(s.textFont) && `${font(s.textFont)}, var(--font-system)`);
  set('--font-mono', font(s.monoFont) && `${font(s.monoFont)}, var(--font-code)`);
  set('--text-size', `${s.fontSize}px`);
  set('--text-leading', String(s.lineHeight));
  set('--measure', s.lineWidth ? `${s.lineWidth}ch` : '100vw');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', EDGE[theme]);
  tell('theme', { dark: theme === 'dark', color: EDGE[theme] });
  // Kept outside the vault so the unlock screen matches. Contains only appearance.
  const { accent: a, interfaceFont, textFont, monoFont, fontSize, lineHeight, lineWidth } = s;
  localStorage.setItem(KEY, JSON.stringify({ theme: s.theme, accent: a, interfaceFont, textFont, monoFont, fontSize, lineHeight, lineWidth }));
}

export function applySavedLook(fallback: Look): void {
  try { applyLook({ ...fallback, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Look>) }); } catch { applyLook(fallback); }
}
light.addEventListener('change', () => { if (current) applyLook(current); });
