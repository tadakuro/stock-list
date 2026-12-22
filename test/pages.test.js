// Harness: run site/index.html and site/edit.html against a stubbed fetch/DOM.
const fs = require('fs');
const path = require('path');
const SITE = '/root/stock-list/site';

function makeEl(tag) {
  const classes = new Set();
  const el = {
    tagName: (tag || 'div').toUpperCase(), children: [], _text: '',
    value: '', hidden: false, style: {}, dataset: {}, listeners: {},
    classList: {
      add: (...c) => c.forEach(x => classes.add(x)),
      remove: (...c) => c.forEach(x => classes.delete(x)),
      toggle: (c, f) => { const on = f === undefined ? !classes.has(c) : f; on ? classes.add(c) : classes.delete(c); return on; },
      contains: c => classes.has(c),
    },
    addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
    appendChild(c) { el.children.push(c); return c; },
    append(...n) { n.forEach(x => el.children.push(x)); },
    set textContent(v) { el._text = String(v); el.children = []; },
    get textContent() { return el._text + el.children.map(c => c.textContent).join(''); },
    set innerHTML(v) {
      el._html = String(v); el.children = [];
      // parse top-level simple tags: <tr>..</tr>, <td>..</td>, <span>..</span>, <p>..</p>
      const re = /<(\w+)([^>]*)>(.*?)<\/\1>/g;
      let m;
      while ((m = re.exec(el._html))) {
        const node = makeEl(m[1]);
        const cm = m[2].match(/class="([^"]*)"/);
        if (cm) node.className = cm[1];
        node.textContent = stripTags(m[3]);
        el.children.push(node);
      }
    },
    get innerHTML() { return el._html || ''; },
    click() { (el.listeners.click || []).forEach(fn => fn({ target: el, stopPropagation() {}, preventDefault() {} })); },
    focus() {},
    querySelector(sel) { return findFirst(el, sel); },
    querySelectorAll(sel) { return findAll(el, sel); },
  };
  Object.defineProperty(el, 'className', {
    get: () => [...classes].join(' '),
    set: v => { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach(c => classes.add(c)); },
  });
  return el;
}
function stripTags(s) { return String(s).replace(/<[^>]+>/g, ''); }
function findAll(root, sel) {
  const out = [];
  const cls = sel.startsWith('.') ? sel.slice(1) : null;
  const tag = sel.startsWith('.') || sel.startsWith('#') ? null : sel;
  (function walk(n) {
    for (const c of n.children) {
      const ok = (cls ? c.className.split(/\s+/).includes(cls) : tag ? c.tagName.toLowerCase() === tag : true);
      if (ok) out.push(c);
      walk(c);
    }
  })(root);
  return out;
}
function findFirst(root, sel) { return findAll(root, sel)[0] || null; }

function makeWindow() {
  const byId = {};
  const document = {
    getElementById: (id) => byId[id] || (byId[id] = makeEl('div')),
    createElement: (t) => makeEl(t),
    querySelector: (s) => (s.startsWith('#') ? document.getElementById(s.slice(1)) : makeEl('div')),
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const win = {
    STOCK_API: '',
    document, window: null, globalThis: null,
    sessionStorage: { _d: {}, getItem(k) { return k in this._d ? this._d[k] : null; }, setItem(k, v) { this._d[k] = String(v); }, removeItem(k) { delete this._d[k]; } },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    devicePixelRatio: 1,
    setTimeout, clearTimeout,
    setInterval: () => 0, clearInterval,
    addEventListener() {},
    fetch: async () => { throw new Error('no fetch stub'); },
  };
  win.window = win;
  win.globalThis = win;
  return { win, document, byId };
}

function runPage(file, { fetchStub } = {}) {
  const { win, document, byId } = makeWindow();
  if (fetchStub) win.fetch = fetchStub;
  const html = fs.readFileSync(path.join(SITE, file), 'utf8');
  const configSrc = fs.readFileSync(path.join(SITE, 'config.js'), 'utf8');
  const inline = [...html.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n');
  const fn = new Function('window', 'document', 'fetch', 'sessionStorage', 'localStorage', 'setInterval', 'clearInterval', 'console',
    configSrc + '\n' + inline);
  fn(win, document, win.fetch, win.sessionStorage, win.localStorage, win.setInterval, win.clearInterval, console);
  return { win, document, byId };
}

const results = [];
const check = (n, c, x) => { results.push(!c); console.log((c ? 'PASS' : 'FAIL') + ' | ' + n + (x !== undefined ? '  -> ' + (typeof x === 'string' ? x : JSON.stringify(x)) : '')); };
const tick = () => new Promise(r => setTimeout(r, 15));

(async () => {
  console.log('--- index.html (public) ---');
  {
    const items = [
      { id: 1, name: 'Coffee', qty: 2, stock: 5 },
      { id: 2, name: 'Tea', qty: 9, stock: 0 },
      { id: 3, name: 'Milk', qty: 0, stock: 3 },
    ];
    const { byId } = runPage('index.html', { fetchStub: async () => ({ ok: true, status: 200, json: async () => ({ items }), text: async () => '' }) });
    await tick();
    const tbody = byId['tbody'];
    const rows = tbody ? tbody.children : [];
    check('renders 3 rows', rows.length === 3, rows.length);
    if (rows.length === 3) {
      check('row1 Coffee', rows[0].children[0].textContent === 'Coffee', rows[0].children[0].textContent);
      check('row2 Tea', rows[1].children[0].textContent === 'Tea', rows[1].children[0].textContent);
      check('row2 soldout class', rows[1].className.split(/\s+/).includes('soldout'), rows[1].className);
      check('row1 not soldout', !rows[0].className.split(/\s+/).includes('soldout'), rows[0].className);
      check('stock 5', rows[0].children[2].textContent === '5', rows[0].children[2].textContent);
      check('stock 0', rows[1].children[2].textContent === '0', rows[1].children[2].textContent);
    }
    const pills = [];
    rows.forEach(r => findAll(r, 'span').forEach(s => pills.push(s.textContent)));
    check('status pills: 1 Sold out, 2 Low stock (stock<=5)', pills.filter(t => t === 'Sold out').length === 1 && pills.filter(t => t === 'Low stock').length === 2, pills);
  }

  console.log('\n--- edit.html (owner) ---');
  {
    // wrong password
    let { byId } = runPage('edit.html', { fetchStub: async (url) => String(url).endsWith('/api/check')
      ? { ok: false, status: 401, json: async () => ({ error: 'unauthorized' }), text: async () => '' }
      : { ok: true, status: 200, json: async () => ({ items: [] }), text: async () => '' } });
    byId['key'].value = 'wrong';
    byId['unlock'].listeners.click.forEach(fn => fn({}));
    await tick();
    check('wrong pass -> error shown', /wrong/i.test(byId['lockmsg'].textContent), byId['lockmsg'].textContent);
    // correct password + load 2 rows
    ({ byId } = runPage('edit.html', { fetchStub: async (url, opts) => {
      if (String(url).endsWith('/api/check')) return { ok: true, status: 200, json: async () => ({ ok: true }), text: async () => '' };
      if (opts && opts.method === 'POST') return { ok: true, status: 201, json: async () => ({ item: { id: 3, name: 'Sugar', qty: 1, stock: 3 } }), text: async () => '' };
      return { ok: true, status: 200, json: async () => ({ items: [
        { id: 1, name: 'Coffee', qty: 2, stock: 5 },
        { id: 2, name: 'Tea', qty: 9, stock: 0 },
      ] }), text: async () => '' };
    } }));
    byId['key'].value = 'right';
    byId['unlock'].listeners.click.forEach(fn => fn({}));
    await tick();
    check('right pass -> lock hidden', byId['lock'].className.split(/\s+/).includes('hidden'), byId['lock'].className);
    check('right pass -> 2 rows', byId['tbody'].children.length === 2, byId['tbody'].children.length);

    // add item
    byId['newName'] = byId['newName'] || makeEl('input');
    byId['newQty'] = byId['newQty'] || makeEl('input');
    byId['newStock'] = byId['newStock'] || makeEl('input');
    byId['newName'].value = 'Sugar';
    byId['addBtn'].listeners.click.forEach(fn => fn({}));
    await tick();
    check('add -> 3 rows', byId['tbody'].children.length === 3, byId['tbody'].children.length);
  }

  const fails = results.filter(Boolean).length;
  console.log('\n' + (fails === 0 ? 'ALL CHECKS PASSED' : fails + ' FAILED'));
  process.exit(fails ? 1 : 0);
})();
