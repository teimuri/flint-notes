/**
 * Lets the web version update this server. Web pages cannot talk to Cloudflare's own service, so the server passes the requests on.
 * Only someone who is signed in gets here, and only these two places can be reached. The person's Cloudflare key passes through and is not kept.
 */
import { RELEASES, isReleaseFile } from '../shared/release';
import { type Ctx, HttpError } from './env';

const MAX_UPLOAD = 90 * 1024 * 1024;

export async function release(c: Ctx, path: string): Promise<Response> {
  if (!isReleaseFile(path)) throw new HttpError(404, 'Not found');
  const res = await fetch(`${c.env.RELEASES ?? RELEASES}/${path}`, { redirect: 'manual' }).catch(() => null);
  if (!res?.ok) throw new HttpError(502, "Can't reach the place where updates are published");
  return new Response(res.body, { headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' } });
}

export async function cloudflare(c: Ctx, path: string): Promise<Response> {
  const key = c.req.headers.get('X-Cloudflare-Key') ?? '';
  if (!/^[\w.~+/=-]{1,16000}$/.test(key) || path.includes('..')) throw new HttpError(400, 'Invalid request');
  if (Number(c.req.headers.get('Content-Length') ?? 0) > MAX_UPLOAD) throw new HttpError(413, 'Request is too large');
  const headers: Record<string, string> = { Authorization: `Bearer ${key}` };
  const type = c.req.headers.get('Content-Type');
  if (type) headers['Content-Type'] = type;
  const body = c.req.method === 'GET' ? undefined : await c.req.arrayBuffer();
  const res = await fetch(`${c.env.CLOUDFLARE_API ?? 'https://api.cloudflare.com/client/v4'}/${path}${c.url.search}`, { method: c.req.method, headers, body, redirect: 'manual' }).catch(() => null);
  if (!res) throw new HttpError(502, "Can't reach Cloudflare");
  // Cloudflare's own status travels separately, so "wrong key" is never mistaken for "signed out of Flint".
  return new Response(res.body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Cloudflare-Status': String(res.status) } });
}
