import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { commitAll } from './editor/hub';
import { failedVersion, native, tell } from './lib/native';
import { Gate } from './ui/Gate';
import { Shell, Toasts } from './ui/Shell';
import { command, openDaily } from './ui/actions';
import { setupApp } from './ui/appHooks';
import { setupPwa } from './ui/pwa';
import { applyLook, applySavedLook } from './ui/theme';
import { toast } from './ui/ui';
import { WELCOME } from './ui/welcome';
import { openEntry, recoverWorkspace, restoreWorkspace } from './ui/workspace';
import { createNote } from './vault/ops';
import { setNoticeHandler, start, useSession } from './vault/session';
import { useVault } from './vault/store';
import { DEFAULT_SETTINGS } from './vault/types';
import './styles/app.css';

applySavedLook(DEFAULT_SETTINGS);
setupPwa();
setupApp();
setNoticeHandler((message, noteId) => toast(message, { ms: 20_000, action: noteId ? { label: 'Open', run: () => openEntry(noteId, { newTab: true }) } : undefined }));

function onOpened(): void {
  applyLook(useVault.getState().settings);
  useVault.subscribe((s, p) => { if (s.settings !== p.settings) applyLook(s.settings); });
  restoreWorkspace();
  if (sessionStorage.getItem('flint.new')) {
    sessionStorage.removeItem('flint.new');
    openEntry(createNote({ name: 'Welcome', body: WELCOME }).id);
  }
  // Shortcuts from the installed app's icon menu.
  const action = new URLSearchParams(location.search).get('action');
  if (action) {
    history.replaceState(null, '', location.pathname);
    if (action === 'daily') openDaily();
    else if (action === 'new' || action === 'search') command(action === 'new' ? 'new-note' : 'switcher').run();
  }
}
let opened = false;
useSession.subscribe((s) => { if (s.phase === 'open' && !opened) { opened = true; onOpened(); } });
// Runs before the sync engine's own handler, so the last keystrokes are included in what it saves.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') commitAll(); });
window.addEventListener('beforeunload', commitAll);

const FAILED = 'flint.failedVersion';
/** An update that does not work is undone by the app itself. Says so once. */
function reportFailedUpdate(): void {
  if (!failedVersion || localStorage.getItem(FAILED) === failedVersion) return;
  localStorage.setItem(FAILED, failedVersion);
  toast(`Flint ${failedVersion} did not work on this device, so the app went back to ${import.meta.env.VITE_APP_VERSION as string}. Your notes are fine.`, { ms: 60_000 });
}

function App() {
  const open = useSession((s) => s.phase === 'open');
  useEffect(() => {
    // The first screen is there, so the apps know that this version starts.
    tell('ready');
    reportFailedUpdate();
    void (native ? recoverWorkspace() : Promise.resolve()).then(start);
  }, []);
  return <>{open ? <Shell /> : <Gate />}<Toasts /></>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
