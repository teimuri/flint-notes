/** Holds one open connection per device and tells the others at once when something was saved. */
import { DurableObject } from 'cloudflare:workers';
import { type Ctx, type Env, HttpError } from './env';

/**
 * Devices only ever receive the number of the newest change, never any content. They then ask for it as usual.
 * Connections are kept by Cloudflare while this object sleeps, so idle devices use no computing time.
 */
export class Live extends DurableObject<Env> {
  constructor(state: DurableObjectState, env: Env) {
    super(state, env);
    // Answered without waking the object. Lets a device notice that its connection is dead.
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  override async fetch(req: Request): Promise<Response> {
    const device = new URL(req.url).searchParams.get('device')!;
    for (const old of this.ctx.getWebSockets(device)) old.close(1000, 'Replaced');
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server, [device]);
    return new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': 'flint' } });
  }

  announce(rev: number, from: string): void {
    for (const socket of this.ctx.getWebSockets()) {
      if (this.ctx.getTags(socket).includes(from)) continue;
      try { socket.send(String(rev)); } catch { /* already closing; that device catches up when it reconnects */ }
    }
  }

  /** After a password change every device has to prove itself again. */
  dismissAll(): void {
    for (const socket of this.ctx.getWebSockets()) {
      // Said in words too, because a device may not hear about the closing itself until much later.
      try { socket.send('bye'); socket.close(4001, 'Sign in again'); } catch { /* already closing */ }
    }
  }
}

const DEVICE = /^[\w-]{8,64}$/;
const room = (c: Ctx) => c.env.LIVE.get(c.env.LIVE.idFromName('vault'));

export async function connect(c: Ctx): Promise<Response> {
  if (c.req.headers.get('Upgrade')?.toLowerCase() !== 'websocket') throw new HttpError(426, 'Expected a live connection');
  if (!DEVICE.test(c.url.searchParams.get('device') ?? '')) throw new HttpError(400, 'Invalid device');
  return room(c).fetch(c.req);
}

/** Runs after the reply has gone out. If it fails, devices still find the change on their next regular check. */
const quietly = (c: Ctx, work: Promise<unknown>) => c.after(work.catch((err: unknown) => console.error('Live update not sent', err instanceof Error ? err.message : String(err))));
export function announce(c: Ctx, rev: number, from: unknown): void {
  quietly(c, Promise.resolve(room(c).announce(rev, typeof from === 'string' ? from : '')));
}
export function dismissAll(c: Ctx): void {
  quietly(c, Promise.resolve(room(c).dismissAll()));
}
