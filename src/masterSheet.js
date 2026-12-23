// Master produk dari Google Sheet: "Numerik (All Brand)" + "ID PRODUK (All Category)".
// The sheets are the source of truth for product code (Numerik), name, volume, sizes (primer / sekunder),
// category and packaging. Drive keeps supplying the design files; after every Drive sync the master data
// is applied again on top, so a sync never brings back old names or codes.
const fs = require('fs');
const path = require('path');
const { db, tx, getSetting, setSetting } = require('./db');
const { CATEGORIES } = require('./shelfLife');

const NUMERIK_SHEET = '1UROsGQ7trBLxnOaMcq9vXiuZpzxwsMp5HL27jRQKJe8';
const IDPRODUK_SHEET = '1x6I7YkwinSJa0nNQ3LVaYwdEa2RT7SUCXDeXkMSdLl8';
const SNAPSHOT = path.join(__dirname, '..', 'seed', 'master-sheet.json');

const sheetIds = () => ({
  numerik: getSetting('master_numerik_sheet', '') || process.env.MASTER_NUMERIK_SHEET || NUMERIK_SHEET,
  idproduk: getSetting('master_idproduk_sheet', '') || process.env.MASTER_IDPRODUK_SHEET || IDPRODUK_SHEET,
});

// ---------- fetching ----------
function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
const unesc = s => s.replace(/\\x([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\\//g, '/');

async function get(url) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`Google Sheet tidak bisa dibaca (HTTP ${res.status}). Pastikan sheet dibagikan "Siapa saja yang memiliki link".`);
  return res.text();
}
// Every tab of a link-shared spreadsheet: [{ title, gid }]
async function listTabs(id) {
  const html = await get(`https://docs.google.com/spreadsheets/d/${id}/htmlview`);
  const tabs = [];
  const re = /\{name: "((?:[^"\\]|\\.)*)", pageUrl: "[^"]*", gid: "(\d+)"/g;
  let m;
  while ((m = re.exec(html))) tabs.push({ title: unesc(m[1]), gid: m[2] });
  if (!tabs.length) throw new Error('Daftar tab Google Sheet tidak terbaca.');
  return tabs;
}
async function fetchSheet(id) {
  const tabs = await listTabs(id);
  for (const t of tabs) t.rows = parseCsv(await get(`https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=${t.gid}`));
  return tabs;
}

// ---------- normalising rows ----------
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
const fold = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const CODE_RE = /^[A-Z]{1,3}\d{3,4}$/;

function headerMap(rows) {
  for (let i = 0; i < Math.min(rows.length, 6); i++) {
    const h = rows[i].map(c => clean(c).toUpperCase());
    if (h.includes('NUMERIK') && h.includes('NAMA PRODUK')) {
      const col = {};
      h.forEach((name, j) => { if (name && col[name] === undefined) col[name] = j; });
      return { start: i + 1, col };
    }
  }
  return null;
}

function normSize(s) {
  s = clean(s);
  if (!s || s === '-') return '';
  const d = s.match(/[⌀Ø]\s*(\d+(?:[.,]\d+)?)\s*(cm|mm)?/);
  if (d) return '⌀ ' + d[1].replace('.', ',') + ' ' + (d[2] || 'cm').toLowerCase();
  const m = s.match(/(\d+(?:[.,]\d+)?)\s*[x×X]\s*(\d+(?:[.,]\d+)?)(?:\s*[x×X]\s*(\d+(?:[.,]\d+)?))?\s*(cm|mm)?/i);
  if (!m) return s;
  return [m[1], m[2], m[3]].filter(Boolean).map(v => v.replace('.', ',')).join(' x ') + ' ' + (m[4] || 'cm').toLowerCase();
}
function normVolume(s) {
  s = clean(s);
  const m = s.match(/(\d+(?:[.,]\d+)?)\s*(ml|l|liter|gr|g|gram|kg|pcs|pc|sachet|s)\b/i);
  if (!m) return { field: s, short: s };
  const u = m[2].toLowerCase();
  const unit = u === 'ml' ? 'mL' : (u === 'l' || u === 'liter') ? 'L' : (u === 'gr' || u === 'g' || u === 'gram') ? 'g' : u === 'kg' ? 'Kg' : u === 's' || u === 'sachet' ? 'sachet' : 'pcs';
  const shortUnit = unit === 'g' && /gr/i.test(m[2]) ? 'gr' : unit;
  return { field: `${m[1]} ${unit}`, short: `${m[1]}${shortUnit === 'pcs' || shortUnit === 'sachet' ? ' ' + shortUnit : shortUnit}` };
}
const NOTE_RE = /\s*\((DESAIN TIDAK TERPAKAI|SUDAH TIDAK PRODUKSI|TIDAK PRODUKSI|DISCONTINUE[D]?)\)\s*/i;

function packagingTypes(s) {
  const out = new Set();
  for (const t of clean(s).split(/\s*,\s*/).filter(Boolean)) {
    if (/box/i.test(t)) out.add('box');
    else if (/pouch|sachet|spout|renceng/i.test(t)) out.add('flexible');
    else if (/brosur|leaflet/i.test(t)) out.add('other');
    else out.add('sticker');            // Label, Label Spray, Label Transparan, Tube
  }
  return out;
}
function categoryId(label) {
  const f = fold(label).replace(/\s+/g, ' ').trim();
  if (!f) return '';
  if (/pkrt|home care/.test(f)) return 'pkrt';
  const c = CATEGORIES.find(c => fold(c.label) === f) || CATEGORIES.find(c => f.startsWith(fold(c.label)) || fold(c.label).startsWith(f));
  return c ? c.id : '';
}

// Parse both spreadsheets into one list of master rows keyed by Numerik.
function buildMaster(numTabs, idTabs) {
  const rows = new Map();
  for (const t of numTabs) {
    const hm = headerMap(t.rows); if (!hm) continue;
    const g = n => hm.col[n];
    for (const r of t.rows.slice(hm.start)) {
      const code = clean(r[g('NUMERIK')]).toUpperCase();
      if (!CODE_RE.test(code)) continue;
      let name = clean(r[g('NAMA PRODUK')]);
      if (!name) continue;
      const note = (name.match(NOTE_RE) || [])[1] || '';
      name = name.replace(NOTE_RE, ' ').trim();
      rows.set(code, {
        code, full_name: name, brand: clean(r[g('BRAND')]), tab: clean(t.title).replace(/^\d+\.\s*/, ''),
        size_primary: normSize(r[g('SIZE PRIMER')]), size_secondary: normSize(r[g('SIZE SEKUNDER')]),
        volume: clean(r[g('VOLUME')]), category: clean(r[g('KATEGORI')]), packaging: clean(r[g('PACKAGING')]),
        id_produk: clean(r[g('ID PRODUK')]), category_group: '', note: note ? note.replace(/\b\w/g, c => c.toUpperCase()).replace(/\B\w/g, c => c.toLowerCase()) : '',
      });
    }
  }
  for (const t of idTabs || []) {
    if (/batch/i.test(t.title)) continue;
    const hm = headerMap(t.rows); if (!hm || hm.col['ID PRODUK'] === undefined) continue;
    const group = clean((t.rows[0] || [])[0]) || clean(t.title).replace(/^\d+\.\s*/, '');
    for (const r of t.rows.slice(hm.start)) {
      const code = clean(r[hm.col['NUMERIK']]).toUpperCase();
      const row = rows.get(code);
      if (!row) continue;
      row.id_produk = clean(r[hm.col['ID PRODUK']]) || row.id_produk;
      row.category_group = group;
      if (!row.category && hm.col['KATEGORI'] !== undefined) row.category = clean(r[hm.col['KATEGORI']]);
    }
  }
  return [...rows.values()];
}

async function fetchMaster() {
  const ids = sheetIds();
  const [numTabs, idTabs] = await Promise.all([fetchSheet(ids.numerik), fetchSheet(ids.idproduk).catch(() => [])]);
  const rows = buildMaster(numTabs, idTabs);
  if (rows.length < 10) throw new Error('Sheet Numerik terbaca, tetapi hampir tidak ada baris produk (kolom NUMERIK / NAMA PRODUK tidak ditemukan).');
  return { fetched_at: new Date().toISOString(), rows };
}

// ---------- matching app products to master rows ----------
const brandKey = s => fold(s).replace(/maklon\s*go/g, '').replace(/[^a-z0-9]+/g, '');
function brandCompatible(prodBrand, row) {
  const a = brandKey(prodBrand);
  if (!a) return false;
  const b = brandKey(row.brand), tab = brandKey(row.tab);
  return (b && (a === b || a.includes(b) || b.includes(a))) || (tab && tab.includes(a));
}
const tokens = s => fold(s).replace(/\d+(?:[.,]\d+)?\s*(ml|l|gr|g|kg|cm|mm|pcs)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').split(' ')
  .filter(w => w.length > 1 && !/^(dan|and|the|for|fix|new|cmyk|lebel|label|layout|redesign|final|rev|maskit|wonderpaw|twinbi|series)$/.test(w));
function bigrams(s) { const t = fold(s).replace(/[^a-z0-9]/g, ''); const out = new Set(); for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2)); return out; }
function similarity(a, b) {
  const ta = new Set(tokens(a)), tb = new Set(tokens(b));
  if (!ta.size || !tb.size) return 0;
  let inter = 0; for (const w of ta) if (tb.has(w)) inter++;
  const contain = inter / ta.size;
  const ba = bigrams([...ta].join('')), bb = bigrams([...tb].join(''));
  let bi = 0; for (const x of ba) if (bb.has(x)) bi++;
  const dice = ba.size + bb.size ? 2 * bi / (ba.size + bb.size) : 0;
  return 0.5 * contain + 0.5 * dice;
}
const volNum = s => { const v = normVolume(s).field.toLowerCase().replace(/\s/g, ''); return v; };
function score(p, row) {
  let s = similarity(p.name, row.full_name.replace(/^[^-]+ - /, ''));
  if (p.code && p.code.toUpperCase() === row.code) s += 0.5;
  if (p.volume && row.volume && volNum(p.volume) === volNum(row.volume)) s += 0.2;
  return s;
}

function withVolume(row) {
  const vol = normVolume(row.volume).short;
  let name = row.full_name;
  if (vol && !fold(name).replace(/\s/g, '').endsWith(fold(vol).replace(/\s/g, ''))) name += ' ' + vol;
  return name.replace(/\s{2,}/g, ' ').trim();
}
function displayName(row, brand) {
  let name = row.full_name;
  const parts = name.split(/\s+-\s+/);
  if (parts.length > 1) {
    const first = brandKey(parts[0]), b = brandKey(brand);
    if (!/\sx\s/i.test(parts[0]) && first && b && (first === b || first.startsWith(b) || b.startsWith(first))) parts.shift();
    name = parts.join(' - ');
  }
  const vol = normVolume(row.volume).short;
  if (vol && !fold(name).replace(/\s/g, '').endsWith(fold(vol).replace(/\s/g, ''))) name += ' ' + vol;
  return name.replace(/\s{2,}/g, ' ').trim();
}

// ---------- applying ----------
const dims = s => (String(s).match(/\d+(?:[.,]\d+)?/g) || []).map(v => parseFloat(v.replace(',', '.'))).sort((a, b) => a - b);
function dimDistance(a, b) {
  const x = dims(a), y = dims(b);
  if (!x.length || !y.length || x.length !== y.length) return Infinity;
  return Math.max(...x.map((v, i) => Math.abs(v - y[i])));
}
const TYPE_LABEL = { sticker: 'LABEL', flexible: 'POUCH', box: 'BOX', other: 'BROSUR' };

function variantTitle(code, row, brand, v) {
  const tags = JSON.parse(v.tags || '[]');
  let type = TYPE_LABEL[v.package_type] || 'LABEL';
  if (v.package_type === 'flexible' && /sachet/i.test(row.packaging)) type = 'SACHET';
  if (v.package_type === 'sticker' && tags.includes('Transparan')) type = 'LABEL TRANSPARAN';
  const extra = tags.filter(t => !['Transparan', 'Box', 'LABEL', 'BOX', 'POUCH', 'SACHET', 'STIKER', 'STICKER'].includes(t));
  return `${code}. ${withVolume(row)}${v.dimension ? ' - ' + v.dimension.replace(/\s/g, '').replace(/x/g, 'x') : ''} (${type})${extra.length ? ' · ' + extra.join(' · ') : ''}`;
}

function applyMaster(master, { createMissing = true } = {}) {
  const rows = master.rows;
  const byCode = new Map(rows.map(r => [r.code, r]));
  const report = { at: new Date().toISOString(), source: master.fetched_at, rows: rows.length, matched: 0, updated: 0, codeChanged: [], created: [],
    unmatchedProducts: [], sizeKept: [], sizeChanged: [], variantsUpdated: 0 };
  tx(() => {
    const products = db.prepare(`SELECT p.*, b.name AS brand FROM products p JOIN brands b ON b.id = p.brand_id WHERE p.active = 1`).all();
    const linked = new Map();          // product id → row
    const used = new Set();
    // 1) keep existing links
    for (const p of products) if (p.master_code && byCode.has(p.master_code)) { linked.set(p.id, byCode.get(p.master_code)); used.add(p.master_code); }
    // 2) match the rest: best compatible row per product
    for (const p of products) {
      if (linked.has(p.id) || p.source === 'sheet') continue;
      let best = null, bestS = 0;
      for (const r of rows) {
        if (!brandCompatible(p.brand, r)) continue;
        const s = score(p, r);
        if (s > bestS) { bestS = s; best = r; }
      }
      if (best && bestS >= 0.7) { linked.set(p.id, best); used.add(best.code); }
      else report.unmatchedProducts.push(`${p.code ? p.code + '. ' : ''}${p.brand} - ${p.name}`);
    }
    const updP = db.prepare(`UPDATE products SET code=?, name=?, volume=?, shelf_category=?, master_code=?, master_id_produk=?, master_category=?,
      master_group=?, size_primary=?, size_secondary=?, packaging=?, master_note=?, master_full_name=?, updated_at=datetime('now') WHERE id=?`);
    const varsOf = db.prepare('SELECT * FROM variants WHERE product_id = ? AND active = 1');
    const updV = db.prepare('UPDATE variants SET name=?, dimension=?, package_type=? WHERE id=?');
    for (const p of products) {
      const row = linked.get(p.id);
      if (!row) continue;
      report.matched++;
      const cat = categoryId(row.category) || p.shelf_category || '';
      const name = displayName(row, p.brand);
      const vol = normVolume(row.volume).field || p.volume;
      if (p.code && p.code !== row.code) report.codeChanged.push(`${p.code} → ${row.code} (${p.brand} - ${name})`);
      const before = [p.code, p.name, p.volume, p.shelf_category, p.size_primary, p.size_secondary, p.packaging, p.master_note].join('|');
      updP.run(row.code, name, vol, cat, row.code, row.id_produk, row.category, row.category_group, row.size_primary, row.size_secondary,
        row.packaging, row.note, row.full_name, p.id);
      if (before !== [row.code, name, vol, cat, row.size_primary, row.size_secondary, row.packaging, row.note].join('|')) report.updated++;
      // variants: sizes, packaging type and a clean title
      const vs = varsOf.all(p.id);
      const types = packagingTypes(row.packaging);
      const isBox = v => v.package_type === 'box' || JSON.parse(v.tags || '[]').includes('Box');
      const nonBox = vs.filter(v => !isBox(v));
      const sameDim = nonBox.length > 0 && nonBox.every(v => v.dimension === nonBox[0].dimension);
      const secondaryIsLabel = row.size_secondary && !types.has('box');
      for (const v of vs) {
        const tags = JSON.parse(v.tags || '[]');
        let pt = v.package_type;
        if (!v.package_type_manual) {
          if (isBox(v) && types.has('box')) pt = 'box';
          else if (types.size === 1) pt = [...types][0];
          else if (!isBox(v) && !types.has(v.package_type)) { const nb = [...types].filter(t => t !== 'box'); if (nb.length === 1) pt = nb[0]; }
        }
        let dim = v.dimension;
        if (!tags.includes('Size Lama')) {
          if (isBox(v)) { if (row.size_secondary) dim = row.size_secondary; }
          else if (row.size_primary) {
            if (nonBox.length === 1 || sameDim) dim = row.size_primary;
            else {
              const cands = [row.size_primary, secondaryIsLabel ? row.size_secondary : ''].filter(Boolean);
              const near = cands.map(c => [c, dimDistance(v.dimension, c)]).sort((a, b) => a[1] - b[1])[0];
              if (near && near[1] <= 3) dim = near[0];
              else if (v.dimension !== row.size_primary) report.sizeKept.push(`${row.code}: ${v.file_name} (${v.dimension || 'tanpa ukuran'}; sheet ${row.size_primary})`);
            }
          }
        }
        if (dim !== v.dimension && v.dimension && dimDistance(v.dimension, dim) > 1) report.sizeChanged.push(`${row.code}: ${v.dimension} → ${dim} (${v.file_name})`);
        const nv = { ...v, dimension: dim, package_type: pt };
        const title = variantTitle(row.code, row, p.brand, nv);
        if (title !== v.name || dim !== v.dimension || pt !== v.package_type) { updV.run(title, dim, pt, v.id); report.variantsUpdated++; }
      }
    }
    // sheet-only products: hide when a Drive product now carries the same Numerik
    const driveCodes = new Set([...linked.entries()].filter(([id]) => products.find(p => p.id === id)?.source !== 'sheet').map(([, r]) => r.code));
    db.prepare(`SELECT id, master_code FROM products WHERE source = 'sheet' AND active = 1`).all()
      .forEach(p => { if (driveCodes.has(p.master_code)) db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(p.id); });
    // 3) rows without any product → new products (no design file yet)
    if (createMissing) {
      const brands = db.prepare('SELECT id, name FROM brands').all();
      const insB = db.prepare('INSERT INTO brands(name) VALUES(?)');
      const insP = db.prepare(`INSERT INTO products(brand_id, code, name, volume, source, shelf_category, master_code, master_id_produk, master_category,
        master_group, size_primary, size_secondary, packaging, master_note, master_full_name) VALUES(?,?,?,?,'sheet',?,?,?,?,?,?,?,?,?,?)`);
      const existing = new Set(db.prepare(`SELECT master_code FROM products WHERE active = 1 AND master_code <> ''`).all().map(r => r.master_code));
      for (const row of rows) {
        if (used.has(row.code) || existing.has(row.code)) continue;
        const sheetBrand = row.brand || row.tab;
        let b = brands.find(b => brandKey(b.name) === brandKey(sheetBrand)) || brands.find(b => brandCompatible(b.name, row) && brandKey(b.name).length > 3);
        if (!b) {
          const nm = /maklon/i.test(sheetBrand) ? 'MaklonGo - ' + sheetBrand.replace(/\s*-?\s*maklon\s*go\s*-?\s*/i, '').trim() : sheetBrand;
          b = { id: Number(insB.run(nm).lastInsertRowid), name: nm }; brands.push(b);
        }
        const revived = db.prepare(`SELECT id FROM products WHERE source = 'sheet' AND master_code = ?`).get(row.code);
        if (revived) { db.prepare('UPDATE products SET active = 1 WHERE id = ?').run(revived.id); continue; }
        insP.run(b.id, row.code, displayName(row, b.name), normVolume(row.volume).field, categoryId(row.category), row.code, row.id_produk,
          row.category, row.category_group, row.size_primary, row.size_secondary, row.packaging, row.note, row.full_name);
        report.created.push(`${row.code}. ${b.name} - ${displayName(row, b.name)}`);
      }
    }
  });
  setSetting('master_last', JSON.stringify(report));
  try { require('./genTemplates').applyTemplates(); } catch {}
  return report;
}

// Apply the snapshot shipped with the app once per snapshot version (works offline on first start after an update).
function applySnapshotIfNew() {
  if (!fs.existsSync(SNAPSHOT)) return null;
  const snap = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));
  if (getSetting('master_snapshot_applied', '') === snap.fetched_at && getSetting('master_source', '')) return null;
  const r = applyMaster(snap);
  setSetting('master_snapshot_applied', snap.fetched_at);
  if (!getSetting('master_source', '')) setSetting('master_source', JSON.stringify(snap));
  return r;
}
// Re-apply the last known master (after a Drive sync reset names/codes).
function reapplyLast() {
  const raw = getSetting('master_source', '');
  if (!raw) return applySnapshotIfNew();
  try { return applyMaster(JSON.parse(raw)); } catch (e) { console.error('Master produk gagal diterapkan ulang:', e.message); return null; }
}

let running = null;
async function syncMaster() {
  if (running) return running;
  running = (async () => {
    try {
      const master = await fetchMaster();
      setSetting('master_source', JSON.stringify(master));
      setSetting('master_error', '');
      return applyMaster(master);
    } catch (e) { setSetting('master_error', e.message); throw e; }
    finally { running = null; }
  })();
  return running;
}

module.exports = { fetchMaster, buildMaster, applyMaster, applySnapshotIfNew, reapplyLast, syncMaster, parseCsv, normSize, normVolume, displayName,
  sheetIds, isRunning: () => !!running, SNAPSHOT };
