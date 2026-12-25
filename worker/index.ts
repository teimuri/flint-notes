import * as auth from './auth';
import * as blobs from './blobs';
import { type Ctx, type Env, HttpError, Usage, json } from './env';
import * as items from './items';
import * as live from './live';
import * as update from './update';

export { Live } from './live';

async function route(c: Ctx): Promise<Response> {
  const path = c.url.pathname.slice('/api/'.length);
  switch (`${c.req.method} ${path}`) {
    case 'GET status': return auth.status(c);
    case 'POST setup': return auth.setup(c);
    case 'POST login': return auth.login(c);
    case 'POST logout': return auth.logout(c);
    case 'POST password': return auth.changePassword(c);
    case 'POST recovery-key': return auth.changeRecoveryKey(c);
  }

  await auth.requireSession(c);
  switch (`${c.req.method} ${path}`) {
    case 'GET live': return live.connect(c);
    case 'GET items': return items.listChanges(c);
    case 'POST items': return items.saveItems(c);
    case 'POST items/purge': return items.purgeItems(c);
    case 'POST blobs': return blobs.createBlob(c);
    case 'GET storage': return blobs.storageReport(c);
  }
  const chunk = /^blobs\/(\d{1,12})\/(\d{1,4})$/.exec(path);
  if (chunk && c.req.method === 'GET') return blobs.getChunk(c, Number(chunk[1]), Number(chunk[2]));
  if (chunk && c.req.method === 'PUT') return blobs.putChunk(c, Number(chunk[1]), Number(chunk[2]));
  const complete = /^blobs\/(\d{1,12})\/complete$/.exec(path);
  if (complete && c.req.method === 'POST') return blobs.completeBlob(c, Number(complete[1]));
  if (c.req.method === 'GET' && path.startsWith('release/')) return update.release(c, path.slice('release/'.length));
  if (/^(GET|POST|PUT)$/.test(c.req.method) && path.startsWith('cloudflare/')) return update.cloudflare(c, path.slice('cloudflare/'.length));
  throw new HttpError(404, 'Not found');
}

function corsHeaders(req: Request, env: Env): Record<string, string> {
  const origin = req.headers.get('Origin');
  if (!origin || !(env.ALLOWED_ORIGINS ?? '').split(',').some((o) => o.trim() === origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, PUT',
    'Access-Control-Expose-Headers': 'X-D1-Usage, Retry-After',
    'Access-Control-Max-Age': '86400',
  };
}

function errorResponse(err: unknown): Response {
  if (err instanceof HttpError) {
    const res = json({ error: err.message }, err.status);
    if (err.retryAfter) res.headers.set('Retry-After', String(err.retryAfter));
    return res;
  }
  const detail = err instanceof Error ? err.message : String(err);
  console.error('Unhandled error', detail);
  if (/daily (row )?(read|write)|limit exceeded|exceeded its (daily|free)/i.test(detail)) {
    return json({ error: "Cloudflare's free daily database limit was reached. It resets at midnight UTC. Your changes are kept on this device until then." }, 503);
  }
  return json({ error: 'The server ran into a problem' }, 500);
}

export default {
  async fetch(req, env, ctx): Promise<Response> {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req as never) as unknown as Promise<Response>;
    const cors = corsHeaders(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    const usage = new Usage();
    let res: Response;
    try {
      res = await route({ req, env, url, usage, after: (work) => ctx.waitUntil(work) });
      if (res.status === 101) return res;
    } catch (err) {
      res = errorResponse(err);
    }
    for (const [name, value] of Object.entries(cors)) res.headers.set(name, value);
    res.headers.set('Vary', 'Origin');
    res.headers.set('X-Content-Type-Options', 'nosniff');
    res.headers.set('X-D1-Usage', `${usage.reads},${usage.writes}`);
    return res;
  },

  async scheduled(_event, env): Promise<void> {
    await items.purgeExpired(env);
    await blobs.cleanUnsettledBlobs(env, new Usage());
    await auth.cleanAuthTables(env);
  },
} satisfies ExportedHandler<Env>;
