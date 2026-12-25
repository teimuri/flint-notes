import type { Argon2Request } from './kdf.worker';

/** Runs Argon2id in a Web Worker so the unlock screen stays responsive. */
export async function argon2(req: Argon2Request): Promise<Uint8Array> {
  if (typeof Worker === 'undefined') return (await import('./kdf.worker')).derive(req);
  const worker = new Worker(new URL('./kdf.worker.ts', import.meta.url), { type: 'module' });
  try {
    return await new Promise<Uint8Array>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<Uint8Array | { error: string }>) =>
        e.data instanceof Uint8Array ? resolve(e.data) : reject(new Error(e.data.error));
      worker.onerror = () => reject(new Error('Key derivation failed to start. Reload the page and try again.'));
      worker.postMessage(req);
    });
  } finally {
    worker.terminate();
  }
}
