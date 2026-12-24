/* stock-list API — Cloudflare Worker + D1.
 *
 * Public (no auth):  GET /api/items        -> [{id,name,qty,stock}]
 * Protected (EDIT_KEY): 
 *   GET    /api/items?mine=1  (same as public, but includes deleted? no)
 *   POST   /api/items         create
 *   PATCH  /api/items/:id     update qty/stock/name
 *   DELETE /api/items/:id     soft delete
 *
 * Every write requires:  Authorization: Bearer <EDIT_KEY>
 * Set EDIT_KEY with: wrangler secret put EDIT_KEY
 */
const ORIGIN = '*'; // static page may be on any github.io host / custom domain

const CORS = {
  'Access-Control-Allow-Origin': ORIGIN,
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400',
};

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS },
  });

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

function ownerKey(env) {
  return typeof env.EDIT_KEY === 'string' ? env.EDIT_KEY.trim() : '';
}

function authed(req, env) {
  const expected = ownerKey(env);
  if (!expected) return false;
  const h = req.headers.get('Authorization') || '';
  if (!h.startsWith('Bearer ')) return false;
  return safeEqual(h.slice(7).trim(), expected);
}

const ITEM_COLS = 'id,name,qty,stock,updated_at';

export default {
  async fetch(req, env) {
    const url = new URL(req.url);

    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (url.pathname === '/api/health') return json({ ok: true });
    if (url.pathname === '/api/check') {
      if (!ownerKey(env)) return json({ error: 'owner password not set on server' }, 503);
      return authed(req, env) ? json({ ok: true }) : json({ error: 'unauthorized' }, 401);
    }

    try {
      // ---- public read ----
      if (req.method === 'GET' && url.pathname === '/api/items') {
        const { results } = await env.DB.prepare(
          `SELECT ${ITEM_COLS} FROM hermes_items WHERE deleted = 0 ORDER BY name COLLATE NOCASE LIMIT 500`
        ).all();
        return json({ items: results });
      }

      // ---- everything below requires EDIT_KEY ----
      if (!ownerKey(env)) return json({ error: 'owner password not set on server' }, 503);
      if (!authed(req, env)) return json({ error: 'unauthorized' }, 401);

      // ---- create ----
      if (req.method === 'POST' && url.pathname === '/api/items') {
        const body = await req.json().catch(() => null);
        const name = String(body?.name ?? '').trim();
        if (!name) return json({ error: 'name is required' }, 400);
        const qty = Number.isFinite(+body?.qty) ? Math.trunc(+body.qty) : 0;
        const stock = Number.isFinite(+body?.stock) ? Math.trunc(+body.stock) : 0;
        const r = await env.DB.prepare(
          `INSERT INTO hermes_items (name, qty, stock) VALUES (?, ?, ?) RETURNING ${ITEM_COLS}`
        ).bind(name, qty, stock).first();
        return json({ item: r }, 201);
      }

      // ---- update ----
      const m = url.pathname.match(/^\/api\/items\/(\d+)$/);
      if (req.method === 'PATCH' && m) {
        const body = await req.json().catch(() => null);
        if (!body) return json({ error: 'invalid body' }, 400);
        const sets = [];
        const vals = [];
        if (body.name !== undefined) { sets.push('name = ?'); vals.push(String(body.name).trim()); }
        if (body.qty !== undefined)   { sets.push('qty = ?');   vals.push(Number.isFinite(+body.qty) ? Math.trunc(+body.qty) : 0); }
        if (body.stock !== undefined){ sets.push('stock = ?');  vals.push(Number.isFinite(+body.stock) ? Math.trunc(+body.stock) : 0); }
        if (!sets.length) return json({ error: 'nothing to update' }, 400);
        sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");
        vals.push(Number(m[1]));
        const r = await env.DB.prepare(
          `UPDATE hermes_items SET ${sets.join(', ')} WHERE id = ? AND deleted = 0 RETURNING ${ITEM_COLS}`
        ).bind(...vals).first();
        if (!r) return json({ error: 'not found' }, 404);
        return json({ item: r });
      }

      // ---- delete (soft) ----
      if (req.method === 'DELETE' && m) {
        const r = await env.DB.prepare(
          `UPDATE hermes_items SET deleted = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND deleted = 0`
        ).bind(Number(m[1])).run();
        if (!r?.meta?.changes) return json({ error: 'not found' }, 404);
        return json({ ok: true });
      }

      return json({ error: 'not found' }, 404);
    } catch (e) {
      return json({ error: 'server error', message: String(e) }, 500);
    }
  },
};
