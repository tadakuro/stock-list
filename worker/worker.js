/* stock-list API — Cloudflare Worker + D1.
 *
 * Public (no auth):  GET /api/items        -> [{id,name,stock}]
 * Protected (EDIT_KEY): 
 *   GET    /api/items?mine=1  (same as public, but includes deleted? no)
 *   POST   /api/items         create
 *   PATCH  /api/items/:id     update stock/name
 *   DELETE /api/items/:id     soft delete
 *
 * Every write requires:  Authorization: Bearer <EDIT_KEY>
 * Set EDIT_KEY with: wrangler secret put EDIT_KEY
 * Or set EDIT_KEY_SALT + EDIT_KEY_HASH (+ EDIT_KEY_ITERATIONS, optional) as
 * plain vars holding a salted PBKDF2-SHA256 hash of the owner password.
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

function hashConfig(env) {
  const hash = typeof env.EDIT_KEY_HASH === 'string' ? env.EDIT_KEY_HASH.trim() : '';
  const salt = typeof env.EDIT_KEY_SALT === 'string' ? env.EDIT_KEY_SALT.trim() : '';
  const iterations = Math.max(1, parseInt(env.EDIT_KEY_ITERATIONS, 10) || 2000);
  return hash && salt ? { hash, salt, iterations } : null;
}

function authConfigured(env) {
  return Boolean(ownerKey(env) || hashConfig(env));
}

const enc = new TextEncoder();
const toB64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function hashToken(token, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(token), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: fromB64(salt), iterations, hash: 'SHA-256' },
    key,
    256
  );
  return toB64(bits);
}

async function verifyKey(token, env) {
  const expected = ownerKey(env);
  if (expected) return safeEqual(token, expected);
  const cfg = hashConfig(env);
  if (!cfg) return false;
  const got = await hashToken(token, cfg.salt, cfg.iterations);
  return safeEqual(got, cfg.hash);
}

async function authed(req, env) {
  if (!authConfigured(env)) return false;
  const h = req.headers.get('Authorization') || '';
  if (!h.startsWith('Bearer ')) return false;
  return verifyKey(h.slice(7).trim(), env);
}

const ITEM_COLS = 'id,name,stock,updated_at';

// Products live in the shared sales-notes tables (same D1 database).
// Seed any catalog product that is not yet tracked in hermes_items.
async function syncCatalogProducts(env) {
  try {
    await env.DB.prepare(
      `INSERT INTO hermes_items (name, stock)
       SELECT TRIM(p.name), 0 FROM products p
       WHERE p.deleted = 0 AND TRIM(p.name) <> ''
         AND NOT EXISTS (
           SELECT 1 FROM hermes_items h
           WHERE LOWER(TRIM(h.name)) = LOWER(TRIM(p.name))
         )`
    ).run();
  } catch (e) {
    // sales-notes schema not present — keep the standalone stock list working.
  }
}

// Total sold per item name from sales-notes entries (soft-deleted rows excluded).
async function soldTotals(env) {
  try {
    const { results } = await env.DB.prepare(
      `SELECT LOWER(TRIM(item)) AS k, SUM(qty) AS sold
       FROM entries WHERE deleted = 0 GROUP BY k`
    ).all();
    const map = {};
    for (const r of results || []) map[r.k] = Number(r.sold) || 0;
    return map;
  } catch (e) {
    return {};
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);

    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (url.pathname === '/api/health') return json({ ok: true });
    if (url.pathname === '/api/check') {
      if (!authConfigured(env)) return json({ error: 'owner password not set on server' }, 503);
      return (await authed(req, env)) ? json({ ok: true }) : json({ error: 'unauthorized' }, 401);
    }

    try {
      // ---- public read ----
      if (req.method === 'GET' && url.pathname === '/api/items') {
        await syncCatalogProducts(env);
        const { results } = await env.DB.prepare(
          `SELECT ${ITEM_COLS} FROM hermes_items WHERE deleted = 0 ORDER BY name COLLATE NOCASE LIMIT 500`
        ).all();
        const sold = await soldTotals(env);
        const items = (results || []).map((r) => ({
          ...r,
          sold: sold[String(r.name || '').trim().toLowerCase()] || 0,
        }));
        return json({ items });
      }

      // ---- everything below requires EDIT_KEY ----
      if (!authConfigured(env)) return json({ error: 'owner password not set on server' }, 503);
      if (!(await authed(req, env))) return json({ error: 'unauthorized' }, 401);

      // ---- create ----
      if (req.method === 'POST' && url.pathname === '/api/items') {
        const body = await req.json().catch(() => null);
        const name = String(body?.name ?? '').trim();
        if (!name) return json({ error: 'name is required' }, 400);
        const stock = Number.isFinite(+body?.stock) ? Math.trunc(+body.stock) : 0;
        const r = await env.DB.prepare(
          `INSERT INTO hermes_items (name, stock) VALUES (?, ?) RETURNING ${ITEM_COLS}`
        ).bind(name, stock).first();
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
        if (body.stock !== undefined){ sets.push('stock = ?'); vals.push(Number.isFinite(+body.stock) ? Math.trunc(+body.stock) : 0); }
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
