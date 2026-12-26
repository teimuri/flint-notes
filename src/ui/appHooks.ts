/** Lets the Mac menu bar, the Android Back button, and quitting reach the interface. */
import { commitAll } from '../editor/hub';
import { type AppHooks, native, reply, tell } from '../lib/native';
import { useSession } from '../vault/session';
import { flush } from '../vault/sync';
import { command } from './actions';
import { closeDialog, isPhone, useUi } from './ui';
import * as ws from './workspace';

function back(): boolean {
  if (useSession.getState().phase !== 'open') return false;
  const { menu, lightbox, dialog, drawer } = useUi.getState();
  if (menu) useUi.setState({ menu: null });
  else if (lightbox) useUi.setState({ lightbox: null });
  else if (dialog) closeDialog();
  else if (drawer) useUi.setState({ drawer: null });
  else {
    const leaf = ws.focusedLeaf();
    if (!leaf.tabs.find((t) => t.id === leaf.active)?.back.length) return false;
    ws.navigate(-1);
  }
  return true;
}

export function setupApp(): void {
  if (!native) return;
  document.documentElement.dataset.app = native;
  const hooks: AppHooks = {
    run: (id) => { if (useSession.getState().phase === 'open' && (!useUi.getState().dialog || ['switcher', 'palette', 'lock', 'settings'].includes(id))) command(id).run(); },
    flush: async () => { if (useSession.getState().phase === 'open') { commitAll(); await Promise.all([ws.storeWorkspaceNow(), flush()]); } },
    back, reply,
  };
  (window as unknown as { flintApp: AppHooks }).flintApp = hooks;
  const report = () => tell('state', { open: useSession.getState().phase === 'open', phone: isPhone() });
  useSession.subscribe((s, p) => { if (s.phase !== p.phase) report(); });
  report();
}
