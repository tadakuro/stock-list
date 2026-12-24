// Exercises the real worker.js logic with a fake D1 and fake Request/Response.
const fs = require('fs');

const rows = [];
let seq = 1;

const DB = {
  prepare(sql) {
    const s = String(sql);
    return {
      bind(...vals) {
        return {
          async first() {
            if (s.includes('INSERT INTO hermes_items')) {
              const row = { id: seq++, name: vals[0], qty: vals[1], stock: vals[2], updated_at: 'now', deleted: 0 };
              rows.push(row);
              return { id: row.id, name: row.name, qty: row.qty, stock: row.stock, updated_at: row.updated_at };
            }
            if (s.includes('UPDATE hermes_items SET') && !s.includes('deleted = 1')) {
              const id = Number(vals[vals.length - 1]);
              const r = rows.find(x => x.id === id);
              if (!r) return null;
              // columns appear in the SET clause in the same order as the binds (minus id)
              const cols = ['name', 'qty', 'stock'].filter(c => new RegExp('\\b' + c + ' = \\?').test(s));
              cols.forEach((c, i) => { r[c] = vals[i]; });
              return { id: r.id, name: r.name, qty: r.qty, stock: r.stock, updated_at: 'now' };
            }
            return null;
          },
          async all() {
            if (s.includes('SELECT ') && s.includes('FROM hermes_items')) {
              return { results: rows.filter(r => !r.deleted).map(r => ({ id: r.id, name: r.name, qty: r.qty, stock: r.stock, updated_at: r.updated_at })).sort((a, b) => a.name.localeCompare(b.name)) };
            }
            return { results: [] };
          },
          async run() {
            if (s.includes('deleted = 1')) {
              const id = Number(vals[0]);
              const r = rows.find(x => x.id === id);
              if (r) r.deleted = 1;
              return { meta: { changes: r ? 1 : 0 } };
            }
            return { meta: { changes: 1 } };
          },
        };
      },
      async all() {
        if (s.includes('SELECT ') && s.includes('FROM hermes_items')) {
          return { results: rows.filter(r => !r.deleted).map(r => ({ id: r.id, name: r.name, qty: r.qty, stock: r.stock, updated_at: r.updated_at })).sort((a, b) => a.name.localeCompare(b.name)) };
        }
        return { results: [] };
      },
      async run() { return { meta: { changes: 1 } }; },
    };
  },
};

function pick(row, cols) {
  return cols.split(',').reduce((o, c) => { o[c.trim()] = row[c.trim()]; return o; }, {});
}

const handlerSrc = fs.readFileSync('/root/stock-list/worker/worker.js', 'utf8')
  .replace('export default {', 'const handler = {')
  .replace(/\n\};\n$/, '\n};\n');

class Resp {
  constructor(body, opts = {}) { this._body = body; this.status = opts.status || 200; this._h = opts.headers || {}; }
  async json() { if (DEBUG) console.log('RESP', this.status, this._body.slice(0,200)); return JSON.parse(this._body); }
  async text() { return this._body; }
  get headers() { return new Map(Object.entries(this._h)); }
}

const worker = new Function('Response', 'URL', handlerSrc + '\nreturn handler;')(Resp, URL);
const DEBUG = !!process.env.DEBUG;

const env = { DB, EDIT_KEY: 's3cret-pass' };

async function req(method, path, body, key) {
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = 'Bearer ' + key;
  const r = new Request('https://x' + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const res = await worker.fetch(r, env);
  let data = null;
  try { data = await res.json(); } catch (e) {}
  if (DEBUG) console.log('REQ', method, path, '->', res.status, JSON.stringify(data));
  return { status: res.status, data };
}

const results = [];
const check = (n, c, x) => { results.push(!c); console.log((c ? 'PASS' : 'FAIL') + ' | ' + n + (x !== undefined ? '  -> ' + JSON.stringify(x) : '')); };

(async () => {
  let r = await req('GET', '/api/items');
  check('public read returns 200 with empty list', r.status === 200 && r.data.items.length === 0, r.status);

  r = await req('POST', '/api/items', { name: 'Tea', qty: 1, stock: 10 });
  check('write without key rejected (401)', r.status === 401, r.status);

  r = await req('POST', '/api/items', { name: 'Tea', qty: 1, stock: 10 }, 'wrong');
  check('write with wrong key rejected (401)', r.status === 401, r.status);

  r = await req('POST', '/api/items', { name: 'Tea', qty: 1, stock: 10 }, 's3cret-pass');
  check('create with key works (201)', r.status === 201 && r.data.item && r.data.item.name === 'Tea', r.status);

  r = await req('POST', '/api/items', { name: 'Coffee', qty: 0, stock: 0 }, 's3cret-pass');
  check('create second item (201)', r.status === 201 && r.data.item.stock === 0, r.status);

  r = await req('GET', '/api/items');
  check('public read lists 2 items', r.data.items.length === 2, r.data.items.length);
  check('public read sorted A-Z', r.data.items[0].name === 'Coffee' && r.data.items[1].name === 'Tea', r.data.items.map(i => i.name));

  const tea = r.data.items.find(i => i.name === 'Tea');
  r = await req('PATCH', '/api/items/' + tea.id, { stock: 0 }, 's3cret-pass');
  check('patch stock to 0 works', r.status === 200 && r.data.item.stock === 0, r.status);

  r = await req('GET', '/api/items');
  const tea2 = r.data.items.find(i => i.name === 'Tea');
  check('public read shows updated stock', tea2.stock === 0, tea2.stock);

  r = await req('DELETE', '/api/items/' + r.data.items.find(i => i.name === 'Coffee').id, null, 's3cret-pass');
  check('delete with key works (200)', r.status === 200, r.status);

  r = await req('GET', '/api/items');
  check('public read hides deleted', r.data.items.length === 1 && r.data.items[0].name === 'Tea', r.data.items.length);

  r = await req('DELETE', '/api/items/999', null, undefined);
  check('delete without key rejected (401)', r.status === 401, r.status);

  r = await req('GET', '/api/check', null, 's3cret-pass');
  check('/check accepts valid key', r.status === 200, r.status);
  r = await req('GET', '/api/check', null, 'bad');
  check('/check rejects bad key (401)', r.status === 401, r.status);

  r = await req('POST', '/api/items', { name: '   ', qty: 0, stock: 0 }, 's3cret-pass');
  check('create with blank name rejected (400)', r.status === 400, r.status);

  r = await req('POST', '/api/items', { name: 'Milk' }, 's3cret-pass');
  check('create defaults qty/stock to 0', r.status === 201 && r.data.item.qty === 0 && r.data.item.stock === 0, r.data.item && [r.data.item.qty, r.data.item.stock]);

  const savedKey = env.EDIT_KEY;
  env.EDIT_KEY = '';
  r = await req('GET', '/api/check', null, 's3cret-pass');
  check('/check reports 503 when owner secret is missing', r.status === 503, r.status);
  r = await req('POST', '/api/items', { name: 'Nope', qty: 0, stock: 0 }, 's3cret-pass');
  check('write rejected when owner secret is missing (503)', r.status === 503, r.status);
  env.EDIT_KEY = 's3cret-pass\n';
  r = await req('GET', '/api/check', null, 's3cret-pass');
  check('trailing newline in secret tolerated', r.status === 200, r.status);
  env.EDIT_KEY = savedKey;

  env.EDIT_KEY = '';
  env.EDIT_KEY_SALT = 'Mn237KObpCuJsgiNYffmCw==';
  env.EDIT_KEY_HASH = '2jMF8oDNAk7sp+8Ofsyx/ZKZsmGTG5ZxMk5eC7rN5ds=';
  env.EDIT_KEY_ITERATIONS = '2000';
  r = await req('GET', '/api/check', null, 'stl885452');
  check('hashed owner password accepted', r.status === 200, r.status);
  r = await req('GET', '/api/check', null, 'wrong');
  check('wrong password rejected with hash config (401)', r.status === 401, r.status);
  r = await req('POST', '/api/items', { name: 'Hashed', qty: 0, stock: 1 }, 'stl885452');
  check('write works with hashed password (201)', r.status === 201, r.status);
  delete env.EDIT_KEY_SALT;
  delete env.EDIT_KEY_HASH;
  delete env.EDIT_KEY_ITERATIONS;

  const fails = results.filter(Boolean).length;
  console.log('\n' + (fails === 0 ? 'ALL CHECKS PASSED' : fails + ' FAILED'));
  process.exit(fails ? 1 : 0);
})();
