import { ask, native } from '../lib/native';
import { toast } from './ui';

interface InstallPrompt extends Event { prompt: () => Promise<void> }
let prompt: InstallPrompt | null = null;

export const canInstall = (): boolean => prompt !== null;
export async function install(): Promise<void> { await prompt?.prompt(); prompt = null; }

/** Loads the version of Flint that is on the server now, or in the apps the one that was just installed. */
export async function restart(): Promise<void> {
  if (native) {
    // It answers with a problem if a new app could not take its place. Otherwise it starts over, or stops.
    const problem = await ask<string>('restart');
    if (problem) throw new Error(problem);
    return;
  }
  const reg = await navigator.serviceWorker.getRegistration();
  await reg?.update().catch(() => {});
  const worker = reg?.waiting ?? reg?.installing;
  if (!worker) { location.reload(); return; }
  if (worker.state === 'installed') worker.postMessage('activate');
  else worker.addEventListener('statechange', () => { if (worker.state === 'installed') worker.postMessage('activate'); });
}

export function setupPwa(): void {
  if (native) return;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); prompt = e as InstallPrompt; });
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  // A part of the app that was not loaded yet is gone from the server because a new version was published.
  let warned = false;
  window.addEventListener('vite:preloadError', () => {
    if (warned || !navigator.onLine) return;
    warned = true;
    toast('This version of the app is out of date', { ms: 120_000, action: { label: 'Update', run: () => void restart() } });
  });
  let hadWorker = !!navigator.serviceWorker.controller;
  void navigator.serviceWorker.register('/sw.js').then((reg) => {
    setInterval(() => void reg.update().catch(() => {}), 60 * 60 * 1000);
    const offer = (worker: ServiceWorker | null) => {
      if (worker && navigator.serviceWorker.controller) toast('An update is ready', { ms: 60_000, action: { label: 'Restart', run: () => worker.postMessage('activate') } });
    };
    offer(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const worker = reg.installing;
      worker?.addEventListener('statechange', () => { if (worker.state === 'installed') offer(worker); });
    });
  }).catch(() => {});
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadWorker) location.reload(); hadWorker = true; });
}
