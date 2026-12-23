require('./src/env'); // .env file + Node.js version check — must run before anything reads process.env
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { PassThrough } = require('stream');
const { db, hashPassword, verifyPassword, getSetting, setSetting, tx, DATA_DIR } = require('./src/db');
const { syncFromDrive, seedIfEmpty, driveFileLink, driveFolderLink, isSyncing, DEFAULT_ROOT } = require('./src/catalogSync');
const { getThumbnail } = require('./src/thumbs');
const { requestPdf, recapPdf, APPROVER_ROLES, STATUS_LABEL } = require('./src/reportPdf');
const { fontInfo, UPLOAD_FONT_DIR: FONT_DIR } = require('./src/batchReplace');
// PDF parsing / rewriting runs on worker threads so the app stays responsive for other users.
const { detectAsync: detect, replaceAsync: replaceBatchExp } = require('./src/pdfWorker');
const { compression, staticCache } = require('./src/perf');
const { parseDimension, parseVolume, classifyPackaging, PACKAGING_TYPES } = require('./src/catalogParser');
const { purchasePdf } = require('./src/purchasePdf');
const sku = require('./src/sku');
const search = require('./src/search');
const shelfLife = require('./src/shelfLife');

const PORT = process.env.PORT || 3000;
const SESSION_DAYS = 14;
// "Belum ditentukan": pemohon tidak tahu pasti suppliernya — dipilih tim Purchasing sebelum PR / naik cetak.
const SUPPLIER_UNDECIDED = 'Belum ditentukan';
const SUPPLIERS = ['Kame', 'PWD', 'Jawara Pouch', 'Flexypack Sachet & Pouch', 'Juke Sachet & Pouch', 'Lainnya', SUPPLIER_UNDECIDED];
const DUPLICATE_WINDOW_DAYS = 30;
// Sticker / label hanya dicetak di PWD atau Kame. Flexible packaging & box boleh semua supplier (termasuk "Belum ditentukan").
const STICKER_SUPPLIERS = ['PWD', 'Kame'];
const allowedSuppliers = pkg => (pkg === 'sticker' ? STICKER_SUPPLIERS : SUPPLIERS);
function assertSupplierFor(pkg, rawSupplier, label) {
  if (!allowedSuppliers(pkg).includes(rawSupplier)) {
    if (pkg === 'sticker') throw bad(`${label}supplier untuk sticker/label wajib dipilih: PWD atau Kame.`);
    throw bad(`${label}pilih supplier.`);
  }
}
const DIVISIONS = ['Tim Produksi', 'Tim Packing', 'Tim Gudang', 'Desain', 'Purchasing', 'Marketing', 'R&D'];
const ROLES = ['admin', 'user', 'manager_desain', 'purchasing', 'desainer', 'rnd'];
// Roles that may view & download the batch / expiry history (R&D needs it for traceability).
const BATCH_DATA_ROLES = ['admin', 'rnd', 'desainer', 'manager_desain', 'purchasing'];
const GEN_DIR = path.join(DATA_DIR, 'generated');
const SRC_DIR = path.join(DATA_DIR, 'sources');
fs.mkdirSync(GEN_DIR, { recursive: true });
fs.mkdirSync(SRC_DIR, { recursive: true });

// Roles allowed to manage the sticker catalog (add/edit products, sync from Drive).
const CATALOG_ROLES = ['admin', 'desainer', 'manager_desain'];

// ---------- bootstrap ----------
if (db.prepare('SELECT COUNT(*) n FROM users').get().n === 0) {
  const pw = process.env.DEFAULT_PASSWORD || 'ganti123';
  const ins = db.prepare('INSERT INTO users(username,name,password_hash,role,division) VALUES(?,?,?,?,?)');
  ins.run('admin', 'Administrator', hashPassword(process.env.ADMIN_PASSWORD || 'admin123'), 'admin', 'Desain');
  ins.run('desainer', 'Desainer', hashPassword(pw), 'desainer', 'Desain');
  ins.run('manager', 'Manager Desain', hashPassword(pw), 'manager_desain', 'Desain');
  ins.run('purchasing', 'Purchasing', hashPassword(pw), 'purchasing', 'Purchasing');
  ins.run('user', 'Tim Produksi', hashPassword(pw), 'user', 'Produksi');
  console.log(process.env.ADMIN_PASSWORD || process.env.DEFAULT_PASSWORD
    ? 'Akun awal dibuat: admin, desainer, manager, purchasing, user (password dari ADMIN_PASSWORD / DEFAULT_PASSWORD).'
    : 'Akun awal dibuat: admin/admin123 dan desainer, manager, purchasing, user (password: ganti123). SEGERA ganti password!');
}
// Darurat: lupa password admin → isi RESET_ADMIN_PASSWORD di .env, restart, login, lalu hapus baris itu.
if (process.env.RESET_ADMIN_PASSWORD) {
  const pw = String(process.env.RESET_ADMIN_PASSWORD);
  if (pw.length < 6) console.error('RESET_ADMIN_PASSWORD minimal 6 karakter — diabaikan.');
  else {
    const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
    if (admin) db.prepare("UPDATE users SET password_hash = ?, active = 1, role = 'admin' WHERE id = ?").run(hashPassword(pw), admin.id);
    else db.prepare("INSERT INTO users(username,name,password_hash,role,division) VALUES('admin','Administrator',?,'admin','Desain')").run(hashPassword(pw));
    db.prepare('DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE username = ?)').run('admin');
    console.log('Password akun "admin" di-reset dari RESET_ADMIN_PASSWORD. Hapus baris itu dari .env setelah berhasil login.');
  }
}
// One-time R&D account (username "rnd", password = DEFAULT_PASSWORD from .env) — only when that password is configured.
if (process.env.DEFAULT_PASSWORD && !getSetting('rnd_account_seeded', '') && !db.prepare("SELECT 1 FROM users WHERE username = 'rnd'").get()) {
  db.prepare("INSERT INTO users(username,name,password_hash,role,division) VALUES('rnd','Tim R&D',?,'rnd','R&D')").run(hashPassword(process.env.DEFAULT_PASSWORD));
  setSetting('rnd_account_seeded', '1');
  console.log('Akun R&D dibuat: username "rnd" (password = DEFAULT_PASSWORD). Segera ganti password.');
}
const seeded = seedIfEmpty();
// Warm the thumbnail cache in the background so the sticker picker shows images quickly.
if (process.env.NODE_ENV !== 'test') setTimeout(() => require('./src/thumbs').prewarmAll().catch(() => {}), 15000).unref();
if (seeded) console.log('Katalog awal dimuat dari seed:', seeded);
{ const n = sku.applySeedSkuMap(); if (n) console.log(`Kode SKU dari Google Sheet diterapkan ke ${n} produk.`); }
// One-time: classify packaging type for catalogs imported before this feature existed.
if (!getSetting('pkg_classified')) {
  tx(() => {
    const rows = db.prepare(`SELECT v.id, v.file_name, v.name, p.name AS product_name FROM variants v JOIN products p ON p.id = v.product_id
                             WHERE v.package_type_manual = 0`).all();
    const upd = db.prepare('UPDATE variants SET package_type = ? WHERE id = ?');
    for (const r of rows) upd.run(classifyPackaging(r.file_name || r.name, [], r.product_name), r.id);
  });
  setSetting('pkg_classified', '1');
}
// Master produk (Google Sheet Numerik + ID PRODUK): apply the bundled snapshot once, then refresh from the live sheets.
const master = require('./src/masterSheet');
try { const r = master.applySnapshotIfNew(); if (r) console.log(`Master produk diterapkan: ${r.matched} produk cocok, ${r.created.length} produk baru, ${r.codeChanged.length} kode berubah.`); }
catch (e) { console.error('Master produk gagal diterapkan:', e.message); }
const { applyTemplates } = require('./src/genTemplates');
try { applyTemplates(); } catch (e) { console.error('Template generator gagal diterapkan:', e.message); }
if (process.env.NODE_ENV !== 'test') setTimeout(() => master.syncMaster().catch(e => console.error('Sinkron master produk gagal:', e.message)), 20000).unref();
// Approval now needs Desainer + Purchasing only: re-evaluate requests still waiting.
setImmediate(() => {
  for (const r of db.prepare("SELECT id FROM requests WHERE status = 'pending'").all()) recomputeStatus(r.id);
});
// Request items created before packaging types existed: copy the type from the catalog.
db.exec(`UPDATE request_items SET package_type = (SELECT v.package_type FROM variants v WHERE v.id = request_items.variant_id)
         WHERE (package_type IS NULL OR package_type = '') AND variant_id IS NOT NULL`);

const app = express();
app.set('trust proxy', true);
app.use(compression());
app.use(express.json({ limit: '5mb' }));

// ---------- helpers ----------
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = msg => new HttpError(400, msg);
const baseUrl = req => (process.env.BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
const str = (v, max = 500) => (v == null ? '' : String(v)).trim().slice(0, max);
const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10); // WIB

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function publicUser(u) {
  return u && { id: u.id, username: u.username, name: u.name, role: u.role, division: u.division, has_signature: !!u.signature, active: !!u.active };
}
function extractDriveId(link) {
  const s = str(link, 1000);
  const m = s.match(/\/(?:file\/d|folders|document\/d|spreadsheets\/d|presentation\/d)\/([A-Za-z0-9_-]{10,})/) || s.match(/[?&]id=([A-Za-z0-9_-]{10,})/);
  if (m) return m[1];
  return /^[A-Za-z0-9_-]{20,}$/.test(s) ? s : '';
}

// Render a PDF fully in memory first, so a rendering error becomes a clear JSON error instead of a broken file.
async function sendPdf(res, render) {
  const out = new PassThrough();
  const chunks = [];
  out.on('data', c => chunks.push(c));
  const finished = new Promise((ok, fail) => { out.on('end', ok); out.on('error', fail); });
  await render(out);
  await finished;
  res.send(Buffer.concat(chunks));
}

// ---------- auth ----------
app.use((req, res, next) => {
  const token = parseCookies(req).sid;
  if (token) {
    const row = db.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
                            WHERE s.token = ? AND s.expires_at > ? AND u.active = 1`).get(token, Date.now());
    if (row) req.user = row;
  }
  next();
});
const auth = (...roles) => (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Silakan login terlebih dahulu.' });
  if (roles.length && !roles.includes(req.user.role)) return res.status(403).json({ error: 'Anda tidak memiliki akses.' });
  next();
};

app.post('/api/login', (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE username = ? AND active = 1').get(str(req.body.username, 100));
  if (!u || !verifyPassword(String(req.body.password || ''), u.password_hash)) return res.status(401).json({ error: 'Username atau password salah.' });
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions(token,user_id,expires_at) VALUES(?,?,?)').run(token, u.id, Date.now() + SESSION_DAYS * 864e5);
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  const secure = req.secure ? '; Secure' : '';
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure}`);
  res.json({ user: publicUser(u) });
});
app.post('/api/logout', (req, res) => {
  const token = parseCookies(req).sid;
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; Path=/; Max-Age=0');
  res.json({ ok: true });
});
const APP_VERSION = require('./package.json').version;
app.get('/api/me', (req, res) => res.json({ version: APP_VERSION, user: publicUser(req.user) || null, suppliers: SUPPLIERS, supplier_undecided: SUPPLIER_UNDECIDED, divisions: DIVISIONS, duplicate_days: DUPLICATE_WINDOW_DAYS, sticker_suppliers: STICKER_SUPPLIERS }));
app.get('/api/me/signature', auth(), (req, res) => res.json({ signature: req.user.signature || null }));
app.put('/api/me/signature', auth(), (req, res) => {
  const sig = String(req.body.signature || '');
  if (sig && !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(sig)) throw bad('Format tanda tangan tidak valid.');
  db.prepare('UPDATE users SET signature = ? WHERE id = ?').run(sig || null, req.user.id);
  res.json({ ok: true });
});
app.put('/api/me/password', auth(), (req, res) => {
  const { old_password, new_password } = req.body;
  if (!verifyPassword(String(old_password || ''), req.user.password_hash)) throw bad('Password lama salah.');
  if (String(new_password || '').length < 6) throw bad('Password baru minimal 6 karakter.');
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(String(new_password)), req.user.id);
  res.json({ ok: true });
});

// ---------- users (admin) ----------
app.get('/api/users', auth('admin'), (req, res) => {
  res.json(db.prepare('SELECT * FROM users ORDER BY role, name').all().map(publicUser));
});
app.post('/api/users', auth('admin'), (req, res) => {
  const username = str(req.body.username, 50), name = str(req.body.name, 100), role = str(req.body.role, 30);
  if (!/^[A-Za-z0-9._-]{3,50}$/.test(username)) throw bad('Username 3-50 karakter (huruf, angka, titik, strip).');
  if (!name) throw bad('Nama wajib diisi.');
  if (!ROLES.includes(role)) throw bad('Role tidak valid.');
  if (String(req.body.password || '').length < 6) throw bad('Password minimal 6 karakter.');
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw bad('Username sudah dipakai.');
  const r = db.prepare('INSERT INTO users(username,name,password_hash,role,division) VALUES(?,?,?,?,?)')
    .run(username, name, hashPassword(String(req.body.password)), role, str(req.body.division, 100));
  res.json({ id: Number(r.lastInsertRowid) });
});
app.put('/api/users/:id', auth('admin'), (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!u) throw new HttpError(404, 'User tidak ditemukan.');
  const role = req.body.role !== undefined ? str(req.body.role, 30) : u.role;
  if (!ROLES.includes(role)) throw bad('Role tidak valid.');
  const active = req.body.active !== undefined ? (req.body.active ? 1 : 0) : u.active;
  if (u.id === req.user.id && (role !== 'admin' || !active)) throw bad('Tidak bisa menonaktifkan / mengubah role akun sendiri.');
  db.prepare('UPDATE users SET name=?, role=?, division=?, active=? WHERE id=?')
    .run(str(req.body.name ?? u.name, 100) || u.name, role, str(req.body.division ?? u.division, 100), active, u.id);
  if (req.body.password) {
    if (String(req.body.password).length < 6) throw bad('Password minimal 6 karakter.');
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(String(req.body.password)), u.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
  }
  if (!active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
  res.json({ ok: true });
});

// ---------- catalog ----------
app.get('/api/brands', auth(), (req, res) => {
  res.json(db.prepare(`SELECT b.id, b.name, b.drive_folder_id,
      (SELECT COUNT(*) FROM products p WHERE p.brand_id = b.id AND p.active = 1
         AND EXISTS (SELECT 1 FROM variants v WHERE v.product_id = p.id AND v.active = 1)) AS product_count
    FROM brands b WHERE b.active = 1 ORDER BY b.name`).all());
});

function productRow(p) {
  return { ...p, drive_link: p.drive_link || (p.drive_key?.startsWith('folder:') ? driveFolderLink(p.drive_key.slice(7)) : '') };
}
function variantRow(v) {
  return { ...v, tags: JSON.parse(v.tags || '[]'), alt_files: JSON.parse(v.alt_files || '[]') };
}

function searchProducts(req, limitDefault = 60) {
  const where = ['p.active = 1', 'b.active = 1'];
  const args = [];
  if (req.query.brand_id) { where.push('p.brand_id = ?'); args.push(Number(req.query.brand_id)); }
  if (PACKAGING_TYPES.includes(req.query.package_type)) {
    where.push('EXISTS (SELECT 1 FROM variants v WHERE v.product_id = p.id AND v.active = 1 AND v.package_type = ?)');
    args.push(req.query.package_type);
  }
  if (!req.query.include_empty) where.push('EXISTS (SELECT 1 FROM variants v WHERE v.product_id = p.id AND v.active = 1)');
  const q = str(req.query.q, 100);
  const limit = Math.min(Number(req.query.limit) || limitDefault, 500);
  const rows = db.prepare(`SELECT p.*, b.name AS brand_name,
      (SELECT COUNT(*) FROM variants v WHERE v.product_id = p.id AND v.active = 1) AS variant_count,
      (SELECT v.drive_file_id FROM variants v WHERE v.product_id = p.id AND v.active = 1 AND v.drive_file_id IS NOT NULL ORDER BY v.id LIMIT 1) AS thumb_file_id,
      (SELECT group_concat(d, ' | ') FROM (SELECT DISTINCT v.dimension AS d FROM variants v WHERE v.product_id = p.id AND v.active = 1 AND v.dimension <> '')) AS dimensions,
      (SELECT group_concat(t) FROM (SELECT DISTINCT v.package_type AS t FROM variants v WHERE v.product_id = p.id AND v.active = 1)) AS package_types
      ${q ? ", (SELECT group_concat(v.name || ' ' || v.file_name, ' ') FROM variants v WHERE v.product_id = p.id AND v.active = 1) AS search_text" : ''}
    FROM products p JOIN brands b ON b.id = p.brand_id
    WHERE ${where.join(' AND ')}
    ORDER BY b.name, CASE WHEN p.code = '' THEN 1 ELSE 0 END, length(p.code), p.code, p.name ${q ? '' : 'LIMIT ?'}`).all(...args, ...(q ? [] : [limit]));
  if (!q) return { items: rows.map(productRow), did_you_mean: '' };
  // Typo-tolerant ranking: "deterjen" → Detergent, "sampo" → Shampoo, "sunskrin" → Sunscreen.
  const scored = [];
  for (const r of rows) {
    const doc = search.makeDoc([r.code, r.name, r.brand_name, r.volume, r.description, r.search_text]);
    const m = search.scoreDoc(q, doc);
    if (m) scored.push({ r, ...m });
  }
  scored.sort((a, b) => b.score - a.score);
  const items = scored.slice(0, limit).map(x => { delete x.r.search_text; return productRow(x.r); });
  return { items, did_you_mean: search.didYouMean(q, scored) };
}
app.get('/api/products', auth(), (req, res) => {
  const { items, did_you_mean } = searchProducts(req);
  if (did_you_mean) res.set('X-Did-You-Mean', encodeURIComponent(did_you_mean));
  res.json(items);
});
// Suggestions while typing (search box dropdown).
app.get('/api/products/suggest', auth(), (req, res) => {
  const { items, did_you_mean } = searchProducts(req, 8);
  res.json({ did_you_mean, items: items.map(p => ({ id: p.id, code: p.code, name: p.name, brand_id: p.brand_id, brand_name: p.brand_name, thumb_file_id: p.thumb_file_id, dimensions: p.dimensions })) });
});

// Codes a new product would get (shown in the form before saving).
app.get('/api/products/next-codes', auth(...CATALOG_ROLES), wrap(async (req, res) => {
  const brand = db.prepare('SELECT * FROM brands WHERE id = ?').get(Number(req.query.brand_id));
  const code = brand ? await sku.nextProductCode(brand.id, brand.name, str(req.query.prefix, 3)) : null;
  res.json({ code, sku_code: await sku.nextSkuCode(), needs_prefix: !!brand && !code });
}));

app.get('/api/products/:id', auth(), (req, res) => {
  const p = db.prepare(`SELECT p.*, b.name AS brand_name FROM products p JOIN brands b ON b.id = p.brand_id WHERE p.id = ?`).get(req.params.id);
  if (!p) throw new HttpError(404, 'Produk tidak ditemukan.');
  const lastOrder = db.prepare(`SELECT r.number, r.request_date, r.requester_name, r.division, r.status, i.qty, i.request_id
    FROM request_items i JOIN requests r ON r.id = i.request_id
    WHERE i.variant_id = ? AND r.status IN ('pending','approved','sent','done') AND COALESCE(i.item_status, '') <> 'rejected' ORDER BY r.request_date DESC, r.id DESC LIMIT 1`);
  const variants = db.prepare('SELECT * FROM variants WHERE product_id = ? AND active = 1 ORDER BY name').all(p.id)
    .map(v => ({ ...variantRow(v), last_order: lastOrder.get(v.id) || null }));
  res.json({ ...productRow(p), variants });
});

// Admin catalog management
app.post('/api/brands', auth(...CATALOG_ROLES), (req, res) => {
  const name = str(req.body.name, 100);
  if (!name) throw bad('Nama brand wajib diisi.');
  const ex = db.prepare('SELECT * FROM brands WHERE name = ?').get(name);
  if (ex) { db.prepare('UPDATE brands SET active = 1 WHERE id = ?').run(ex.id); return res.json({ id: ex.id }); }
  const r = db.prepare('INSERT INTO brands(name, drive_folder_id) VALUES(?, ?)').run(name, extractDriveId(req.body.drive_link) || null);
  res.json({ id: Number(r.lastInsertRowid) });
});

function variantInput(body) {
  const link = str(body.drive_link, 1000);
  const fileId = extractDriveId(link);
  const name = str(body.name, 300);
  const fileName = str(body.file_name, 300);
  return {
    name: name || fileName || 'Standar',
    dimension: str(body.dimension, 50) || parseDimension(name + ' ' + fileName),
    volume: str(body.volume, 50) || parseVolume(name + ' ' + fileName),
    tags: JSON.stringify(Array.isArray(body.tags) ? body.tags.map(t => str(t, 30)).filter(Boolean) : []),
    drive_file_id: fileId || null,
    drive_link: fileId ? driveFileLink(fileId) : link,
    file_name: fileName,
    file_type: str(body.file_type, 10) || 'pdf',
    package_type: PACKAGING_TYPES.includes(body.package_type) ? body.package_type : classifyPackaging(fileName || name, [], ''),
    package_type_manual: PACKAGING_TYPES.includes(body.package_type) ? 1 : 0,
  };
}

app.post('/api/products', auth(...CATALOG_ROLES), wrap(async (req, res) => {
  const brand = db.prepare('SELECT * FROM brands WHERE id = ?').get(Number(req.body.brand_id));
  if (!brand) throw bad('Pilih brand.');
  const name = str(req.body.name, 300);
  if (!name) throw bad('Nama produk wajib diisi.');
  const variants = Array.isArray(req.body.variants) ? req.body.variants : [];
  if (!variants.length) throw bad('Tambahkan minimal 1 file sticker (variasi) beserta link Google Drive-nya.');
  // Kode Numerik (mis. M243) & Kode SKU (mis. E73) dibuat otomatis bila tidak diisi.
  let code = str(req.body.code, 20).toUpperCase();
  if (!code) code = await sku.nextProductCode(brand.id, brand.name, str(req.body.prefix, 3));
  if (!code) throw bad(`Brand ${brand.name} belum punya pola kode. Isi awalan kode (mis. "X" untuk X001).`);
  if (db.prepare('SELECT 1 FROM products WHERE code = ? AND active = 1').get(code)) throw bad(`Kode ${code} sudah dipakai produk lain.`);
  let skuCode = str(req.body.sku_code, 3).toUpperCase();
  if (skuCode && !sku.SKU_RE.test(skuCode)) throw bad('Kode SKU harus 1 huruf + 2 angka, mis. E73.');
  const newSku = !skuCode;
  if (!skuCode) skuCode = await sku.nextSkuCode();
  const volume = str(req.body.volume, 50);
  const id = tx(() => {
    const r = db.prepare(`INSERT INTO products(brand_id, code, name, description, volume, drive_link, source, sku_code) VALUES(?,?,?,?,?,?,'manual',?)`)
      .run(brand.id, code, name, str(req.body.description, 2000), volume, str(req.body.drive_link, 1000), skuCode);
    const pid = Number(r.lastInsertRowid);
    for (const v of variants) insertVariant(pid, v);
    return pid;
  });
  const dim = db.prepare("SELECT dimension FROM variants WHERE product_id = ? AND dimension <> '' LIMIT 1").get(id)?.dimension || '';
  const pkg = db.prepare('SELECT package_type FROM variants WHERE product_id = ? LIMIT 1').get(id)?.package_type || '';
  sku.queueSheet('appendProduct', { tab: sku.BRAND_TAB[brand.name] || '', brand: brand.name, kode_numerik: code, name, size: dim, volume, package_type: pkg });
  if (newSku) sku.queueSheet('appendSku', { name, size: dim, volume, sku: skuCode, kode_numerik: code, brand: brand.name });
  res.json({ id, code, sku_code: skuCode, sheet: sku.sheetWebhook().url ? 'queued' : 'not_configured' });
}));

function insertVariant(pid, body) {
  const v = variantInput(body);
  if (!v.drive_file_id) throw bad(`Link Google Drive file untuk variasi "${v.name}" tidak valid. Gunakan link file (bukan folder).`);
  const ex = db.prepare('SELECT id, product_id FROM variants WHERE drive_file_id = ?').get(v.drive_file_id);
  if (ex) {
    db.prepare(`UPDATE variants SET product_id=?, name=?, dimension=?, volume=?, tags=?, drive_link=?, file_name=?, file_type=?,
      package_type=?, package_type_manual=?, active=1 WHERE id=?`)
      .run(pid, v.name, v.dimension, v.volume, v.tags, v.drive_link, v.file_name, v.file_type, v.package_type, v.package_type_manual, ex.id);
    return ex.id;
  }
  return Number(db.prepare(`INSERT INTO variants(product_id, name, dimension, volume, tags, drive_file_id, drive_link, file_name, file_type,
    package_type, package_type_manual, source) VALUES(?,?,?,?,?,?,?,?,?,?,?,'manual')`)
    .run(pid, v.name, v.dimension, v.volume, v.tags, v.drive_file_id, v.drive_link, v.file_name, v.file_type, v.package_type, v.package_type_manual).lastInsertRowid);
}

app.put('/api/products/:id', auth(...CATALOG_ROLES), (req, res) => {
  const p = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
  if (!p) throw new HttpError(404, 'Produk tidak ditemukan.');
  const b = req.body;
  const skuCode = b.sku_code !== undefined ? str(b.sku_code, 3).toUpperCase() : p.sku_code;
  if (skuCode && !sku.SKU_RE.test(skuCode)) throw bad('Kode SKU harus 1 huruf + 2 angka, mis. A01.');
  const shelf = b.shelf_months !== undefined ? Math.max(0, Math.min(120, parseInt(b.shelf_months, 10) || 0)) : p.shelf_months;
  db.prepare('UPDATE products SET sku_code = ?, shelf_months = ? WHERE id = ?').run(skuCode || '', shelf || 0, p.id);
  db.prepare(`UPDATE products SET brand_id=?, code=?, name=?, description=?, volume=?, drive_link=?, active=?, updated_at=datetime('now') WHERE id=?`).run(
    b.brand_id ? Number(b.brand_id) : p.brand_id, b.code !== undefined ? str(b.code, 20).toUpperCase() : p.code,
    str(b.name ?? p.name, 300) || p.name, b.description !== undefined ? str(b.description, 2000) : p.description,
    b.volume !== undefined ? str(b.volume, 50) : p.volume, b.drive_link !== undefined ? str(b.drive_link, 1000) : p.drive_link,
    b.active !== undefined ? (b.active ? 1 : 0) : p.active, p.id);
  res.json({ ok: true });
});
app.delete('/api/products/:id', auth(...CATALOG_ROLES), (req, res) => {
  db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});
app.post('/api/products/:id/variants', auth(...CATALOG_ROLES), (req, res) => {
  if (!db.prepare('SELECT 1 FROM products WHERE id = ?').get(req.params.id)) throw new HttpError(404, 'Produk tidak ditemukan.');
  res.json({ id: insertVariant(Number(req.params.id), req.body) });
});
app.put('/api/variants/:id', auth(...CATALOG_ROLES), (req, res) => {
  const v = db.prepare('SELECT * FROM variants WHERE id = ?').get(req.params.id);
  if (!v) throw new HttpError(404, 'Variasi tidak ditemukan.');
  const b = req.body;
  const pkgChanged = PACKAGING_TYPES.includes(b.package_type) && b.package_type !== v.package_type;
  if (b.gen_source !== undefined) {
    const raw = str(b.gen_source, 500);
    const id = raw ? extractDriveId(raw) : '';
    if (raw && !id) throw bad('Link file contoh Google Drive tidak valid.');
    if (id !== (v.gen_source_id || '')) db.prepare("UPDATE variants SET gen_source_id = ?, gen_template = '', gen_source_manual = 1 WHERE id = ?").run(id, v.id);
  }
  db.prepare('UPDATE variants SET name=?, dimension=?, volume=?, active=?, package_type=?, package_type_manual=? WHERE id=?').run(
    str(b.name ?? v.name, 300) || v.name, b.dimension !== undefined ? str(b.dimension, 50) : v.dimension,
    b.volume !== undefined ? str(b.volume, 50) : v.volume, b.active !== undefined ? (b.active ? 1 : 0) : v.active,
    pkgChanged ? b.package_type : v.package_type, pkgChanged ? 1 : v.package_type_manual, v.id);
  res.json({ ok: true });
});
app.delete('/api/variants/:id', auth(...CATALOG_ROLES), (req, res) => {
  db.prepare('UPDATE variants SET active = 0 WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

app.get('/api/sync', auth(), (req, res) => {
  res.json({
    running: isSyncing(), last_sync: getSetting('last_sync'), stats: JSON.parse(getSetting('last_sync_stats', 'null')),
    root_id: getSetting('drive_root_id', DEFAULT_ROOT), last_error: getSetting('last_sync_error', ''),
  });
});
app.get('/api/master', auth(), (req, res) => {
  const ids = master.sheetIds();
  res.json({ running: master.isRunning(), report: JSON.parse(getSetting('master_last', 'null')), error: getSetting('master_error', ''),
    numerik_url: `https://docs.google.com/spreadsheets/d/${ids.numerik}/edit`, idproduk_url: `https://docs.google.com/spreadsheets/d/${ids.idproduk}/edit` });
});
app.post('/api/master/sync', auth(...CATALOG_ROLES), wrap(async (req, res) => {
  const r = await master.syncMaster();
  res.json({ ok: true, report: r });
}));
app.post('/api/sync', auth(...CATALOG_ROLES), (req, res) => {
  if (req.body.root_link) {
    const id = extractDriveId(req.body.root_link);
    if (!id) throw bad('Link folder Google Drive tidak valid.');
    setSetting('drive_root_id', id);
  }
  if (!isSyncing()) {
    setSetting('last_sync_error', '');
    syncFromDrive().catch(e => { console.error('Sync gagal', e); setSetting('last_sync_error', e.message); });
  }
  res.json({ started: true });
});

// Thumbnail proxy (Drive "anyone with link" files)
app.get('/api/thumb/:fileId', auth(), wrap(async (req, res) => {
  const buf = await getThumbnail(req.params.fileId, req.query.sz || 600);
  if (!buf) return res.status(404).end();
  res.set('Cache-Control', 'private, max-age=604800, immutable');
  res.type(buf[0] === 0x89 ? 'png' : 'jpeg').send(buf);
}));

// ---------- batch / expiry generator ----------
const srcInflight = new Map();
async function fetchSourcePdf(fileId, { fresh = false, maxAgeMs = 30 * 60e3 } = {}) {
  if (!/^[A-Za-z0-9_-]{10,100}$/.test(fileId)) throw bad('ID file tidak valid.');
  const p = path.join(SRC_DIR, fileId + '.pdf');
  try {
    if (!fresh && Date.now() - fs.statSync(p).mtimeMs < maxAgeMs) return fs.readFileSync(p);
  } catch {}
  // several requests for the same file at once share one download
  if (srcInflight.has(fileId)) return srcInflight.get(fileId);
  const job = downloadSourcePdf(fileId, p).finally(() => srcInflight.delete(fileId));
  srcInflight.set(fileId, job);
  return job;
}
async function downloadSourcePdf(fileId, p) {
  const res = await fetch(`https://drive.usercontent.google.com/download?id=${fileId}&export=download&confirm=t`, {
    headers: { 'User-Agent': 'Mozilla/5.0 StickerRequestApp' }, redirect: 'follow',
  });
  const buf = Buffer.from(await res.arrayBuffer());
  if (!res.ok || buf.slice(0, 5).toString() !== '%PDF-') {
    throw bad('Gagal mengunduh file PDF dari Google Drive. Pastikan file berformat PDF dan dibagikan "Siapa saja yang memiliki link".');
  }
  fs.writeFileSync(p, buf);
  return buf;
}

function variantForGen(id) {
  const v = db.prepare(`SELECT v.*, p.code AS product_code, p.name AS product_name, b.name AS brand
    FROM variants v JOIN products p ON p.id = v.product_id JOIN brands b ON b.id = p.brand_id WHERE v.id = ?`).get(id);
  if (!v) throw new HttpError(404, 'Sticker tidak ditemukan.');
  if (!v.drive_file_id) throw bad('Sticker ini belum memiliki file Google Drive.');
  // a reference sample ("file contoh") replaces the catalog file as the generator's source
  if (v.gen_source_id) { v.catalog_file_id = v.drive_file_id; v.drive_file_id = v.gen_source_id; }
  v.template = v.gen_template ? JSON.parse(v.gen_template) : null;
  return v;
}

app.get('/api/generator/font', auth('admin'), (req, res) => res.json(fontInfo()));
app.post('/api/generator/font', auth('admin'), express.raw({ type: '*/*', limit: '5mb' }), (req, res) => {
  const weight = req.query.weight === 'regular' ? 'regular' : 'bold';
  const buf = req.body;
  if (!Buffer.isBuffer(buf) || buf.length < 1000) throw bad('File font kosong.');
  const sig = buf.slice(0, 4).toString('hex');
  if (!['00010000', '74727565', '4f54544f'].includes(sig)) throw bad('File harus berupa font TrueType/OpenType (.ttf/.otf).');
  fs.mkdirSync(FONT_DIR, { recursive: true });
  fs.writeFileSync(path.join(FONT_DIR, weight === 'bold' ? 'courbd.ttf' : 'cour.ttf'), buf);
  res.json(fontInfo());
});

app.post('/api/variants/:id/detect', auth('admin', 'desainer', 'manager_desain'), wrap(async (req, res) => {
  const v = variantForGen(req.params.id);
  const pdf = await fetchSourcePdf(v.drive_file_id, { fresh: !!req.body.fresh });
  const srcPath = path.join(SRC_DIR, v.drive_file_id + '.pdf');
  const cachePath = srcPath + '.detect.json';
  let found = null;
  try {
    const c = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    if (c.mtime === fs.statSync(srcPath).mtimeMs) found = c.found;
  } catch {}
  if (!found && v.template) {
    // BN/EXP are outlines in the sample: they are found by position, not by text
    found = (v.template.lines || ['batch', 'exp']).map(kind => ({ page: v.template.page || 1, kind, prefix: kind === 'batch' ? 'BN.' : 'EXP.',
      value: '(outline)', text: (kind === 'batch' ? 'BN' : 'EXP') + ' — posisi mengikuti file contoh', template: true }));
  }
  if (!found) {
    found = await detect(pdf);
    try { fs.writeFileSync(cachePath, JSON.stringify({ mtime: fs.statSync(srcPath).mtimeMs, found })); } catch {}
  }
  res.json({ found, file_name: v.file_name, reference: v.gen_source_id ? { file_id: v.gen_source_id, template: !!v.template } : null });
}));

// Batch plan per POB: production date + shelf life → batch (MMYY + seq + SKU) & expiry (+1 month reserve).
app.get('/api/variants/:id/batch-plan', auth('admin', 'desainer'), wrap(async (req, res) => {
  const v = variantForGen(req.params.id);
  const p = db.prepare('SELECT id, name, volume, sku_code, shelf_months, shelf_category, no_batch FROM products WHERE id = ?').get(v.product_id);
  // Shelf-life category: saved on the product, else suggested from brand / name / volume (designer confirms).
  const suggestion = shelfLife.suggestCategory({ brand: v.brand, name: `${v.product_name} ${v.name}`, volume: v.volume || p.volume });
  const qCat = shelfLife.BY_ID[req.query.shelf_category] ? req.query.shelf_category : '';
  const category = qCat || (shelfLife.BY_ID[p.shelf_category] ? p.shelf_category : suggestion.id);
  const categoryMonths = shelfLife.BY_ID[category].years * 12;
  const savedMonths = !qCat && p.shelf_category && p.shelf_months ? p.shelf_months : 0;
  const prodDate = /^\d{4}-\d{2}-\d{2}$/.test(req.query.prod_date || '') ? req.query.prod_date : today();
  const itemId = Number(req.query.request_item_id) || 0;
  const shelf = parseInt(req.query.shelf_months, 10) || savedMonths || categoryMonths;
  const seq = parseInt(req.query.seq, 10) || 0;
  const code = (str(req.query.sku_code, 3).toUpperCase() || p.sku_code || '');
  const sugg = await sku.nextSeq(prodDate, code, itemId); // per product, continuing through the production year
  const useSeq = seq || sugg.seq;
  let batch = '', exp = '', error = '';
  try { exp = sku.buildExp(prodDate, shelf); batch = sku.buildBatch({ prodDate, seq: useSeq, sku: code }); }
  catch (e) { error = e.message; }
  const usedIn = batch ? await sku.batchExists(batch) : null;
  const mine = batch && itemId ? db.prepare('SELECT 1 FROM batch_records WHERE batch = ? AND request_item_id = ?').get(batch, itemId) : null;
  res.json({ sku_code: code, sku_missing: !p.sku_code, shelf_months: shelf, prod_date: prodDate, seq: useSeq, seq_suggestion: sugg,
    categories: shelfLife.CATEGORIES, category, category_months: categoryMonths, category_source: qCat ? 'chosen' : p.shelf_category ? 'saved' : 'suggested',
    suggestion: { ...suggestion, label: shelfLife.BY_ID[suggestion.id].label, years: shelfLife.BY_ID[suggestion.id].years },
    batch, exp, error, duplicate: usedIn && !mine ? usedIn : null,
    history: await sku.productBatchHistory(code, 6), year: prodDate.slice(0, 4), year_last: sugg.last, seq_scope: sugg.scope,
    no_batch: !!p.no_batch, item_mode: itemId ? (db.prepare('SELECT batch_mode FROM request_items WHERE id = ?').get(itemId)?.batch_mode || '') : '' });
}));

app.post('/api/variants/:id/generate', auth('admin', 'desainer'), wrap(async (req, res) => {
  const v = variantForGen(req.params.id);
  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(v.product_id);
  const itemId = Number(req.body.request_item_id) || 0;
  const item = itemId ? db.prepare('SELECT * FROM request_items WHERE id = ?').get(itemId) : null;
  const noBatch = req.body.mode === 'nobatch';
  // jobs: one print file each. A request item can be split by the design team into several batches
  // (e.g. 10.000 pcs → 10 batches × 1.000 pcs), each with its own batch number, expiry and print file.
  const jobs = [];
  if (noBatch) {
    jobs.push({ batch: '', exp: '', record: null, qty: item ? item.qty : null });
  } else if (req.body.mode === 'manual') {
    if (req.user.role !== 'admin') throw new HttpError(403, 'Isi manual hanya untuk admin.');
    const batch = str(req.body.batch, 40), exp = str(req.body.exp, 40);
    if (!batch && !exp) throw bad('Isi nomor batch dan/atau kode expired.');
    if (/[^\x20-\x7e]/.test(batch + exp)) throw bad('Gunakan huruf/angka standar saja.');
    jobs.push({ batch, exp, record: null, qty: item ? item.qty : null });
  } else {
    const shelf = parseInt(req.body.shelf_months, 10);
    const code = str(req.body.sku_code, 3).toUpperCase() || product.sku_code;
    if (!code) throw bad('Produk ini belum punya Kode SKU. Isi Kode SKU (mis. E73) terlebih dahulu.');
    const parts = Array.isArray(req.body.parts) && req.body.parts.length
      ? req.body.parts : [{ qty: item ? item.qty : null, prod_date: req.body.prod_date, seq: req.body.seq }];
    if (parts.length > 1 && !item) throw bad('Pembagian batch hanya bisa dilakukan untuk sticker di dalam request.');
    if (parts.length > 50) throw bad('Maksimal 50 batch per item.');
    const seen = new Set();
    for (const [i, part] of parts.entries()) {
      const label = parts.length > 1 ? `Batch ${i + 1}: ` : '';
      const prodDate = /^\d{4}-\d{2}-\d{2}$/.test(part.prod_date || '') ? part.prod_date : '';
      if (!prodDate) throw bad(`${label}isi tanggal produksi.`);
      const qty = part.qty === null || part.qty === undefined ? null : parseInt(part.qty, 10);
      if (parts.length > 1 && !(qty > 0)) throw bad(`${label}isi jumlah pcs.`);
      let batch, exp;
      try { exp = sku.buildExp(prodDate, shelf); batch = sku.buildBatch({ prodDate, seq: part.seq, sku: code }); }
      catch (e) { throw bad(label + e.message); }
      if (seen.has(batch)) throw bad(`${label}nomor batch ${batch} dipakai dua kali. Setiap batch harus punya urutan produksi berbeda.`);
      seen.add(batch);
      const usedIn = await sku.batchExists(batch);
      const mine = itemId && db.prepare('SELECT 1 FROM batch_records WHERE batch = ? AND request_item_id = ?').get(batch, itemId);
      if (usedIn && !mine && !req.body.allow_duplicate) {
        throw bad(`${label}nomor batch ${batch} sudah pernah dipakai (tercatat di ${usedIn}). Ganti urutan produksi atau tanggal produksi.`);
      }
      jobs.push({ batch, exp, qty, record: { batch, exp, sku_code: code, prod_month: prodDate.slice(0, 7), seq: parseInt(part.seq, 10), prod_date: prodDate, shelf_months: shelf, qty, part: i + 1 } });
    }
    if (parts.length > 1) {
      const total = jobs.reduce((a, j) => a + j.qty, 0);
      if (total !== item.qty) throw bad(`Total pembagian ${total.toLocaleString('id-ID')} pcs belum sama dengan jumlah request ${item.qty.toLocaleString('id-ID')} pcs.`);
    }
  }
  // reuse the copy downloaded when the generator opened (≤ 10 minutes old) instead of downloading again
  const src = await fetchSourcePdf(v.drive_file_id, { maxAgeMs: 10 * 60e3 });
  // file name follows the master title ("M092. Maskit - Body Scrub Lemon 100mL - 18x4,2cm (LABEL)") when there is one
  const titled = v.product_code && String(v.name || '').startsWith(v.product_code + '. ');
  const base = (titled ? v.name : (v.file_name || v.name)).replace(/\.pdf$/i, '').replace(/^(Salinan|Copy of)\s+/i, '');
  for (const job of jobs) {
    try { job.result = await replaceBatchExp(src, { ...(noBatch ? { remove: true } : { batch: job.batch, exp: job.exp }), template: v.template || undefined }); }
    catch (e) {
      // no batch text in the design at all: the original file is already print-ready as is
      if (noBatch && e.code === 'NOT_FOUND') job.result = { pdf: src, replaced: [], verify: [], quality: { images: null, pages: null, identical: true, original: true } };
      else if (e.code === 'NOT_FOUND' || e.code === 'QUALITY') throw bad(e.message);
      else throw e;
    }
    job.uuid = crypto.randomUUID();
    const qtyTag = jobs.length > 1 ? ` (${job.qty} pcs)` : '';
    job.fileName = (noBatch ? `${base} - TANPA BN EXP.pdf` : `${base} - BN ${job.batch || '-'} EXP ${job.exp || '-'}${qtyTag}.pdf`).replace(/[\\/:*?"<>|]/g, '_').slice(0, 200);
    fs.writeFileSync(path.join(GEN_DIR, job.uuid + '.pdf'), job.result.pdf);
  }
  const POB = jobs.some(j => j.record);
  tx(() => {
    for (const job of jobs) {
      job.id = Number(db.prepare(`INSERT INTO generated_files(uuid, variant_id, source_file_id, file_name, batch_number, exp_code, replaced, size, created_by, created_by_name)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).run(job.uuid, v.id, v.drive_file_id, job.fileName, job.batch, job.exp, JSON.stringify(job.result.replaced), job.result.pdf.length, req.user.id, req.user.name).lastInsertRowid);
    }
    const first = jobs[0];
    if (item) {
      db.prepare('UPDATE request_items SET batch_number=?, exp_code=?, generated_id=?, batch_mode=?, batch_parts=? WHERE id=?')
        .run(first.batch, first.exp, first.id, noBatch ? 'none' : 'batch', jobs.length > 1 ? jobs.length : 0, item.id);
      db.prepare(`UPDATE requests SET updated_at=datetime('now') WHERE id=?`).run(item.request_id);
      // a new generation replaces the item's earlier batch numbers (and none are kept for "without batch")
      if (noBatch || POB) db.prepare('DELETE FROM batch_records WHERE request_item_id = ?').run(item.id);
    }
    db.prepare('UPDATE products SET no_batch = ? WHERE id = ?').run(noBatch ? 1 : 0, product.id);
    for (const job of jobs) {
      const rec = job.record;
      if (!rec) continue;
      db.prepare(`INSERT INTO batch_records(batch, exp, sku_code, prod_month, seq, prod_date, shelf_months, product_id, variant_id, request_id, request_item_id, generated_id, created_by_name, qty, part)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(rec.batch, rec.exp, rec.sku_code, rec.prod_month, rec.seq, rec.prod_date, rec.shelf_months,
        product.id, v.id, item?.request_id || null, item?.id || null, job.id, req.user.name, rec.qty, rec.part);
    }
    if (POB) {
      const rec = first.record;
      db.prepare('UPDATE products SET shelf_months = ?, sku_code = CASE WHEN sku_code = \'\' OR sku_code IS NULL THEN ? ELSE sku_code END WHERE id = ?')
        .run(rec.shelf_months, rec.sku_code, product.id);
      if (shelfLife.BY_ID[req.body.shelf_category]) db.prepare('UPDATE products SET shelf_category = ? WHERE id = ?').run(req.body.shelf_category, product.id);
    }
  });
  for (const job of jobs) {
    if (!job.record) continue;
    // POB 4.3: every issued batch number is recorded in the batch register (sheet "Nomor Batch")
    sku.queueSheet('appendBatch', {
      brand: v.brand, product: `${v.product_code ? v.product_code + ' - ' : ''}${v.product_name}`, volume: v.volume || product.volume || '',
      batch: job.batch, exp: job.exp, qty: job.qty ? `${job.qty}pcs` : '', supplier: item ? item.supplier : '', created_by: req.user.name,
    });
  }
  const parts = jobs.map(j => ({ id: j.id, uuid: j.uuid, file_name: j.fileName, url: `${baseUrl(req)}/files/${j.uuid}`, batch: j.batch, exp: j.exp, qty: j.qty,
    replaced: j.result.replaced, quality: j.result.quality, size: j.result.pdf.length }));
  const f = parts[0];
  res.json({ ...f, verify: jobs[0].result.verify, parts });
}));

app.get('/api/generated', auth(), (req, res) => {
  const args = [];
  let where = '1=1';
  if (req.query.variant_id) { where = 'g.variant_id = ?'; args.push(Number(req.query.variant_id)); }
  const rows = db.prepare(`SELECT g.id, g.uuid, g.file_name, g.batch_number, g.exp_code, g.size, g.created_by_name, g.created_at, g.replaced,
      v.name AS variant_name, p.code AS product_code, p.name AS product_name, b.name AS brand
    FROM generated_files g LEFT JOIN variants v ON v.id = g.variant_id LEFT JOIN products p ON p.id = v.product_id LEFT JOIN brands b ON b.id = p.brand_id
    WHERE ${where} ORDER BY g.id DESC LIMIT 100`).all(...args);
  res.json(rows.map(r => ({ ...r, replaced: JSON.parse(r.replaced || '[]'), url: `${baseUrl(req)}/files/${r.uuid}/${encodeURIComponent(r.file_name)}` })));
});

// Public (unguessable) download link for generated print files, so it can be forwarded to the vendor.
app.get('/files/:uuid/:name?', (req, res) => {
  if (!/^[0-9a-f-]{36}$/.test(req.params.uuid)) return res.status(404).send('File tidak ditemukan');
  const g = db.prepare('SELECT * FROM generated_files WHERE uuid = ?').get(req.params.uuid);
  const p = path.join(GEN_DIR, req.params.uuid + '.pdf');
  if (!g || !fs.existsSync(p)) return res.status(404).send('File tidak ditemukan');
  res.type('application/pdf');
  res.set('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(g.file_name)}`);
  res.sendFile(p);
});

// ---------- requests ----------
function nextRequestNumber(date) {
  const ym = date.slice(0, 7).replace('-', '');
  const prefix = `REQ-${ym}-`;
  const last = db.prepare('SELECT number FROM requests WHERE number LIKE ? ORDER BY number DESC LIMIT 1').get(prefix + '%');
  const n = last ? parseInt(last.number.slice(prefix.length), 10) + 1 : 1;
  return prefix + String(n).padStart(4, '0');
}

function loadRequest(id) {
  const r = db.prepare('SELECT * FROM requests WHERE id = ?').get(id);
  if (!r) return null;
  r.items = db.prepare(`SELECT i.*, g.uuid AS generated_uuid, g.file_name AS generated_name, g.created_at AS generated_at, v.file_type
    FROM request_items i LEFT JOIN generated_files g ON g.id = i.generated_id LEFT JOIN variants v ON v.id = i.variant_id
    WHERE i.request_id = ? ORDER BY i.id`).all(r.id);
  const parts = db.prepare(`SELECT b.batch, b.exp, b.qty, b.part, b.prod_date, g.uuid FROM batch_records b
    LEFT JOIN generated_files g ON g.id = b.generated_id WHERE b.request_item_id = ? ORDER BY b.part, b.id`);
  const inPr = db.prepare(`SELECT p.id, p.number FROM pr_items x JOIN purchase_requests p ON p.id = x.pr_id WHERE x.request_item_id = ? ORDER BY p.id DESC LIMIT 1`);
  for (const it of r.items) {
    const pr = inPr.get(it.id);
    it.pr_number = pr ? pr.number : '';
    it.pr_id = pr ? pr.id : null;
    it.design_ready = itemDesignReady(it);
    it.batches = it.batch_mode === 'none' ? [] : parts.all(it.id);
  }
  r.approvals = db.prepare('SELECT id, role, user_id, user_name, decision, note, signed_at, signature FROM approvals WHERE request_id = ?').all(r.id);
  r.purchase_requests = db.prepare(`SELECT id, number, supplier, vendor_name, pr_date, created_by_name, created_at FROM purchase_requests
    WHERE id IN (SELECT pr_id FROM pr_items WHERE request_id = ?) OR request_id = ? ORDER BY id DESC`).all(r.id, r.id);
  return r;
}
// Semua user boleh melihat seluruh request tim agar tidak terjadi order ganda.
function canSee(user, r) {
  return !!user && !!r;
}
function recomputeStatus(requestId) {
  const r = db.prepare('SELECT status FROM requests WHERE id = ?').get(requestId);
  if (!['pending', 'approved', 'rejected'].includes(r.status)) return;
  const ap = db.prepare('SELECT role, decision FROM approvals WHERE request_id = ?').all(requestId);
  const active = db.prepare("SELECT COUNT(*) n FROM request_items WHERE request_id = ? AND COALESCE(item_status, '') <> 'rejected'").get(requestId).n;
  let status = 'pending';
  if (!active) status = 'rejected'; // every design of the request was rejected
  else if (ap.some(a => a.decision === 'rejected')) status = 'rejected';
  else if (APPROVER_ROLES.every(role => ap.some(a => a.role === role && a.decision === 'approved'))) status = 'approved';
  db.prepare(`UPDATE requests SET status = ?, updated_at = datetime('now') WHERE id = ?`).run(status, requestId);
}

app.post('/api/requests', auth(), (req, res) => {
  const b = req.body;
  const items = Array.isArray(b.items) ? b.items : [];
  if (!items.length) throw bad('Tambahkan minimal 1 sticker ke daftar request.');
  if (items.length > 100) throw bad('Maksimal 100 item per request.');
  const requestDate = /^\d{4}-\d{2}-\d{2}$/.test(b.request_date || '') ? b.request_date : today();
  const neededDate = /^\d{4}-\d{2}-\d{2}$/.test(b.needed_date || '') ? b.needed_date : '';
  const rows = items.map((it, i) => {
    const qty = parseInt(it.qty, 10);
    if (!(qty > 0) || qty > 10_000_000) throw bad(`Item #${i + 1}: jumlah cetak tidak valid.`);
    let supplier = str(it.supplier, 100);
    if (!SUPPLIERS.includes(supplier)) throw bad(`Item #${i + 1}: pilih supplier.`);
    if (supplier === 'Lainnya') {
      const other = str(it.supplier_other, 100);
      if (!other) throw bad(`Item #${i + 1}: tuliskan nama supplier lainnya.`);
      supplier = `Lainnya: ${other}`;
    }
    const notes = str(it.notes, 500);
    if (it.manual) {
      // Product / brand typed by the user because it is not in the catalog yet.
      const brand = str(it.brand, 100), productName = str(it.product_name, 200);
      if (!brand) throw bad(`Item #${i + 1}: isi nama brand.`);
      if (!productName) throw bad(`Item #${i + 1}: isi nama produk.`);
      if (!it.manual_confirmed) throw bad(`Item #${i + 1}: input manual hanya untuk produk yang tidak ada di database. Cari dulu di database, lalu centang konfirmasi.`);
      const link = str(it.drive_link, 1000);
      const fileId = extractDriveId(link);
      const v = {
        id: null, brand, product_code: '', product_name: productName, name: str(it.variant_name, 200) || 'Desain baru',
        dimension: str(it.dimension, 50), volume: str(it.volume, 50),
        drive_file_id: fileId && /\/file\/d\/|[?&]id=/.test(link) ? fileId : '', drive_link: link,
        package_type: PACKAGING_TYPES.includes(it.package_type) ? it.package_type : 'sticker',
      };
      assertSupplierFor(v.package_type, str(it.supplier, 100), `Item #${i + 1}: `);
      return { v, qty, supplier, notes, manual: 1 };
    }
    const v = db.prepare(`SELECT v.*, p.code AS product_code, p.name AS product_name, b.name AS brand
      FROM variants v JOIN products p ON p.id = v.product_id JOIN brands b ON b.id = p.brand_id
      WHERE v.id = ? AND v.active = 1 AND p.active = 1`).get(Number(it.variant_id));
    if (!v) throw bad(`Item #${i + 1}: sticker tidak ditemukan.`);
    assertSupplierFor(v.package_type, str(it.supplier, 100), `Item #${i + 1}: `);
    return { v, qty, supplier, notes, manual: 0 };
  });
  const id = tx(() => {
    const number = nextRequestNumber(requestDate);
    const r = db.prepare(`INSERT INTO requests(number, requester_id, requester_name, division, request_date, needed_date, notes)
      VALUES(?,?,?,?,?,?,?)`).run(number, req.user.id, str(b.requester_name, 100) || req.user.name, str(b.division, 100) || req.user.division || '',
      requestDate, neededDate, str(b.notes, 2000));
    const rid = Number(r.lastInsertRowid);
    const ins = db.prepare(`INSERT INTO request_items(request_id, variant_id, brand, product_code, product_name, variant_name, dimension, volume,
      drive_file_id, drive_link, qty, supplier, notes, package_type, is_manual) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const { v, qty, supplier, notes, manual } of rows) {
      ins.run(rid, v.id, v.brand, v.product_code, v.product_name, v.name, v.dimension, v.volume, v.drive_file_id || '', v.drive_link || '', qty, supplier, notes, v.package_type, manual);
    }
    return rid;
  });
  res.json(loadRequest(id));
});

app.get('/api/requests', auth(), (req, res) => {
  const where = [];
  const args = [];
  if (req.query.mine) { where.push('r.requester_id = ?'); args.push(req.user.id); }
  if (req.query.division) { where.push('r.division = ?'); args.push(str(req.query.division, 100)); }
  if (req.query.status) { where.push('r.status = ?'); args.push(str(req.query.status, 20)); }
  if (req.query.from) { where.push('r.request_date >= ?'); args.push(str(req.query.from, 10)); }
  if (req.query.to) { where.push('r.request_date <= ?'); args.push(str(req.query.to, 10)); }
  if (req.query.q) {
    where.push(`(r.number LIKE ? OR r.requester_name LIKE ? OR EXISTS (SELECT 1 FROM request_items i WHERE i.request_id = r.id AND (i.product_name LIKE ? OR i.product_code LIKE ? OR i.brand LIKE ? OR i.supplier LIKE ?)))`);
    const like = `%${str(req.query.q, 100)}%`;
    args.push(like, like, like, like, like, like);
  }
  if (req.query.awaiting && APPROVER_ROLES.includes(req.user.role)) {
    where.push(`r.status = 'pending' AND NOT EXISTS (SELECT 1 FROM approvals a WHERE a.request_id = r.id AND a.role = ?)`);
    args.push(req.user.role);
  }
  const rows = db.prepare(`SELECT r.*,
      (SELECT COUNT(*) FROM request_items i WHERE i.request_id = r.id AND COALESCE(i.item_status, '') <> 'rejected') AS item_count,
      (SELECT COALESCE(SUM(qty),0) FROM request_items i WHERE i.request_id = r.id AND COALESCE(i.item_status, '') <> 'rejected') AS total_qty,
      (SELECT COUNT(*) FROM request_items i WHERE i.request_id = r.id AND i.generated_id IS NOT NULL) AS generated_count,
      (SELECT group_concat(DISTINCT i.brand) FROM request_items i WHERE i.request_id = r.id) AS brands,
      (SELECT group_concat(DISTINCT i.supplier) FROM request_items i WHERE i.request_id = r.id) AS suppliers,
      (SELECT group_concat(a.role || ':' || a.decision) FROM approvals a WHERE a.request_id = r.id) AS approval_summary
    FROM requests r ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY r.id DESC LIMIT ?`).all(...args, Math.min(Number(req.query.limit) || 200, 1000));
  res.json(rows);
});

app.get('/api/requests/:id', auth(), (req, res) => {
  const r = loadRequest(req.params.id);
  if (!r || !canSee(req.user, r)) throw new HttpError(404, 'Request tidak ditemukan.');
  res.json(r);
});

app.post('/api/requests/:id/approve', auth(...APPROVER_ROLES), (req, res) => {
  const r = loadRequest(req.params.id);
  if (!r) throw new HttpError(404, 'Request tidak ditemukan.');
  if (r.status !== 'pending' && r.status !== 'rejected') throw bad('Request ini sudah tidak menunggu persetujuan.');
  const decision = req.body.decision === 'rejected' ? 'rejected' : 'approved';
  const note = str(req.body.note, 500);
  let signature = String(req.body.signature || '') || req.user.signature || '';
  if (decision === 'approved') {
    if (!r.items.some(it => it.item_status !== 'rejected')) throw bad('Semua desain di request ini sudah ditolak.');
    const notReady = r.items.filter(it => !itemDesignReady(it));
    if (notReady.length) {
      const names = notReady.slice(0, 5).map(it => `${it.product_code ? it.product_code + ' ' : ''}${it.product_name}`).join('; ');
      throw bad(req.user.role === 'desainer'
        ? `Belum bisa ACC: ${notReady.length} sticker belum diproses — buat nomor batch & expired, atau pilih "tanpa batch & expired": ${names}.`
        : `Belum bisa ACC: tim desain belum memproses ${notReady.length} sticker (nomor batch & expired / tanpa batch): ${names}.`);
    }
    if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(signature)) throw bad('Tanda tangan wajib dibuat sebelum menyetujui.');
    if (req.body.save_signature) db.prepare('UPDATE users SET signature = ? WHERE id = ?').run(signature, req.user.id);
  } else {
    if (!note) throw bad('Tuliskan alasan penolakan.');
    signature = null;
  }
  db.prepare(`INSERT INTO approvals(request_id, role, user_id, user_name, decision, signature, note) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(request_id, role) DO UPDATE SET user_id=excluded.user_id, user_name=excluded.user_name, decision=excluded.decision,
    signature=excluded.signature, note=excluded.note, signed_at=datetime('now')`).run(r.id, req.user.role, req.user.id, req.user.name, decision, signature, note);
  recomputeStatus(r.id);
  res.json(loadRequest(r.id));
});

// Re-open a rejected request after it was fixed (admin) — clears approvals.
app.post('/api/requests/:id/reopen', auth('admin'), (req, res) => {
  const r = loadRequest(req.params.id);
  if (!r) throw new HttpError(404, 'Request tidak ditemukan.');
  if (!['rejected', 'approved'].includes(r.status)) throw bad('Hanya request yang ditolak / disetujui yang bisa diajukan ulang.');
  tx(() => {
    db.prepare('DELETE FROM approvals WHERE request_id = ?').run(r.id);
    db.prepare(`UPDATE requests SET status='pending', updated_at=datetime('now') WHERE id=?`).run(r.id);
  });
  res.json(loadRequest(r.id));
});

// Progress: approved → sent ("Naik Cetak", admin/purchasing) → done ("Terkirim", purchasing).
app.post('/api/requests/:id/status', auth('admin', 'purchasing'), (req, res) => {
  const r = loadRequest(req.params.id);
  if (!r) throw new HttpError(404, 'Request tidak ditemukan.');
  const status = str(req.body.status, 20);
  const allowed = { sent: ['approved'], done: ['sent', 'approved'], cancelled: ['pending', 'rejected', 'approved'] };
  if (!allowed[status]) throw bad('Status tidak valid.');
  if (status === 'cancelled' && req.user.role !== 'admin') throw new HttpError(403, 'Hanya admin yang bisa membatalkan dari sini.');
  if (!allowed[status].includes(r.status)) {
    if (status === 'sent') throw bad('Request wajib disetujui & ditandatangani Desainer dan Purchasing sebelum naik cetak.');
    throw bad(`Tidak bisa mengubah status dari "${STATUS_LABEL[r.status]}" ke "${STATUS_LABEL[status]}".`);
  }
  if (status === 'sent' && r.items.some(i => i.supplier === SUPPLIER_UNDECIDED)) {
    throw bad('Masih ada item dengan supplier "Belum ditentukan". Purchasing perlu memilih suppliernya dulu.');
  }
  const note = str(req.body.note, 500);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(req.body.date || '') ? req.body.date : today();
  if (status === 'sent') {
    db.prepare(`UPDATE requests SET status='sent', status_note=?, printed_at=?, printed_by=?, updated_at=datetime('now') WHERE id=?`)
      .run(note, date, req.user.name, r.id);
  } else if (status === 'done') {
    db.prepare(`UPDATE requests SET status='done', delivered_at=?, delivered_by=?, delivered_note=?,
      printed_at = CASE WHEN printed_at = '' OR printed_at IS NULL THEN ? ELSE printed_at END,
      printed_by = CASE WHEN printed_by = '' OR printed_by IS NULL THEN ? ELSE printed_by END,
      updated_at=datetime('now') WHERE id=?`).run(date, req.user.name, note, date, req.user.name, r.id);
  } else {
    db.prepare(`UPDATE requests SET status=?, status_note=?, updated_at=datetime('now') WHERE id=?`).run(status, note, r.id);
  }
  res.json(loadRequest(r.id));
});

// ---------- shared order history & double-order check ----------
const ACTIVE_STATUSES = "('pending','approved','sent','done')";
const HISTORY_SELECT = `SELECT i.id AS item_id, i.request_id, i.variant_id, i.brand, i.product_code, i.product_name, i.variant_name, i.dimension,
    i.package_type, i.drive_file_id, i.qty, i.supplier, i.is_manual, i.batch_number, i.exp_code, i.item_status, i.reject_note,
    r.number, r.request_date, r.requester_name, r.division, r.status, r.printed_at, r.delivered_at, r.created_at,
    (SELECT group_concat(a.role || ':' || a.decision) FROM approvals a WHERE a.request_id = r.id) AS approval_summary
  FROM request_items i JOIN requests r ON r.id = i.request_id`;

app.get('/api/history', auth(), (req, res) => {
  const where = [], args = [];
  const q = str(req.query.q, 100);
  if (q) {
    for (const w of q.split(/\s+/).filter(Boolean).slice(0, 6)) {
      where.push('(i.product_name LIKE ? OR i.product_code LIKE ? OR i.brand LIKE ? OR i.variant_name LIKE ? OR r.number LIKE ? OR r.requester_name LIKE ? OR r.division LIKE ?)');
      args.push(...Array(7).fill(`%${w}%`));
    }
  }
  if (req.query.status) { where.push('r.status = ?'); args.push(str(req.query.status, 20)); }
  else if (!req.query.all) where.push(`r.status IN ${ACTIVE_STATUSES}`);
  if (req.query.from) { where.push('r.request_date >= ?'); args.push(str(req.query.from, 10)); }
  if (req.query.to) { where.push('r.request_date <= ?'); args.push(str(req.query.to, 10)); }
  if (req.query.division) { where.push('r.division = ?'); args.push(str(req.query.division, 100)); }
  if (req.query.variant_id) { where.push('i.variant_id = ?'); args.push(Number(req.query.variant_id)); }
  const rows = db.prepare(`${HISTORY_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY r.request_date DESC, r.id DESC, i.id LIMIT ?`).all(...args, Math.min(Number(req.query.limit) || 300, 1000));
  res.json(rows);
});

// Returns, for every item about to be requested, earlier active orders of the same design in the last N days.
function findPreviousOrders(item, days, excludeRequestId = 0) {
  const since = new Date(Date.now() + 7 * 3600e3 - days * 864e5).toISOString().slice(0, 10);
  const cond = [], args = [];
  if (item.variant_id) {
    const v = db.prepare('SELECT drive_file_id FROM variants WHERE id = ?').get(Number(item.variant_id));
    cond.push('i.variant_id = ?'); args.push(Number(item.variant_id));
    if (v?.drive_file_id) { cond.push("(i.drive_file_id <> '' AND i.drive_file_id = ?)"); args.push(v.drive_file_id); }
  } else if (item.product_name) {
    cond.push('(lower(trim(i.product_name)) = lower(trim(?)) AND lower(trim(i.brand)) = lower(trim(?)))');
    args.push(str(item.product_name, 200), str(item.brand, 100));
  }
  if (!cond.length) return [];
  return db.prepare(`${HISTORY_SELECT} WHERE (${cond.join(' OR ')}) AND r.status IN ${ACTIVE_STATUSES} AND COALESCE(i.item_status, '') <> 'rejected' AND r.request_date >= ? AND r.id <> ?
    ORDER BY r.request_date DESC, r.id DESC LIMIT 10`).all(...args, since, excludeRequestId);
}
app.post('/api/requests/check-duplicates', auth(), (req, res) => {
  const days = Math.min(Math.max(parseInt(req.body.days, 10) || DUPLICATE_WINDOW_DAYS, 1), 365);
  const items = Array.isArray(req.body.items) ? req.body.items.slice(0, 100) : [];
  res.json({ days, results: items.map((it, index) => ({ index, matches: findPreviousOrders(it, days) })) });
});

app.post('/api/requests/:id/cancel', auth(), (req, res) => {
  const r = loadRequest(req.params.id);
  if (!r || !canSee(req.user, r)) throw new HttpError(404, 'Request tidak ditemukan.');
  if (r.requester_id !== req.user.id && req.user.role !== 'admin') throw new HttpError(403, 'Hanya pemohon atau admin yang bisa membatalkan.');
  if (r.status !== 'pending') throw bad('Hanya request yang masih menunggu persetujuan yang bisa dibatalkan.');
  db.prepare(`UPDATE requests SET status='cancelled', updated_at=datetime('now') WHERE id=?`).run(r.id);
  res.json(loadRequest(r.id));
});

// Admin / Purchasing can adjust qty/supplier/batch of an item while the request is not yet sent.
app.put('/api/request-items/:id', auth('admin', 'purchasing', 'desainer'), (req, res) => {
  const it = db.prepare('SELECT i.*, r.status FROM request_items i JOIN requests r ON r.id = i.request_id WHERE i.id = ?').get(req.params.id);
  if (!it) throw new HttpError(404, 'Item tidak ditemukan.');
  if (['sent', 'done', 'cancelled'].includes(it.status)) throw bad('Request sudah dikirim/selesai, item tidak bisa diubah.');
  const b = req.body;
  const qty = b.qty !== undefined ? parseInt(b.qty, 10) : it.qty;
  if (!(qty > 0)) throw bad('Jumlah tidak valid.');
  let supplier = b.supplier !== undefined ? str(b.supplier, 100) : it.supplier;
  if (b.supplier !== undefined) {
    if (!SUPPLIERS.includes(supplier)) throw bad('Supplier tidak valid.');
    assertSupplierFor(it.package_type || 'sticker', supplier, '');
    if (supplier === 'Lainnya') { const o = str(b.supplier_other, 100); if (!o) throw bad('Tuliskan nama supplier.'); supplier = `Lainnya: ${o}`; }
  }
  if (req.user.role === 'purchasing' && (b.batch_number !== undefined || b.exp_code !== undefined || b.qty !== undefined)) {
    throw new HttpError(403, 'Purchasing hanya dapat mengubah supplier.');
  }
  if (req.user.role === 'desainer' && (b.supplier !== undefined || b.qty !== undefined)) {
    throw new HttpError(403, 'Desainer hanya dapat mencatat nomor batch & expired.');
  }
  if ((b.batch_number || b.exp_code) && !it.batch_mode) db.prepare("UPDATE request_items SET batch_mode='batch' WHERE id=?").run(it.id);
  db.prepare('UPDATE request_items SET qty=?, supplier=?, batch_number=?, exp_code=? WHERE id=?').run(
    qty, supplier, b.batch_number !== undefined ? str(b.batch_number, 40) : it.batch_number, b.exp_code !== undefined ? str(b.exp_code, 40) : it.exp_code, it.id);
  res.json({ ok: true });
});

// An item is ready for approval when the design team decided about batch & expiry:
// either a batch number was issued (generated file or recorded), or it is printed without one — for a
// catalog PDF that means a generated file with the batch / expiry text removed.
function itemDesignReady(it) {
  if (it.item_status === 'rejected') return true; // rejected designs are left out of the request
  if (it.batch_mode === 'none') return !!it.generated_id || !(it.variant_id && it.file_type === 'pdf');
  return !!(it.batch_number || it.generated_id);
}
// Mark an item that has no catalog PDF (manual input / image file) as printed without batch & expiry.
app.put('/api/request-items/:id/batch-mode', auth('admin', 'desainer'), (req, res) => {
  const it = db.prepare(`SELECT i.*, r.status, v.file_type FROM request_items i JOIN requests r ON r.id = i.request_id
    LEFT JOIN variants v ON v.id = i.variant_id WHERE i.id = ?`).get(req.params.id);
  if (!it) throw new HttpError(404, 'Item tidak ditemukan.');
  if (['sent', 'done', 'cancelled'].includes(it.status)) throw bad('Request sudah naik cetak / selesai.');
  const mode = req.body.mode === 'none' ? 'none' : req.body.mode === 'batch' ? 'batch' : '';
  if (mode === 'none' && it.variant_id && it.file_type === 'pdf') {
    throw bad('Untuk sticker dari katalog, gunakan tombol "Batch & File Cetak" lalu pilih tanpa batch — tulisan batch & expired di file akan dihapus otomatis.');
  }
  if (mode === 'none') {
    db.prepare("UPDATE request_items SET batch_mode='none', batch_number='', exp_code='' WHERE id=?").run(it.id);
    db.prepare('DELETE FROM batch_records WHERE request_item_id = ?').run(it.id);
  } else db.prepare('UPDATE request_items SET batch_mode=? WHERE id=?').run(mode, it.id);
  db.prepare(`UPDATE requests SET updated_at=datetime('now') WHERE id=?`).run(it.request_id);
  res.json({ ok: true });
});

// ---------- per-design actions on a submitted request ----------
const STAFF_ITEM_ROLES = ['admin', 'desainer', 'manager_desain', 'purchasing'];
function loadItemCtx(id) {
  const it = db.prepare(`SELECT i.*, r.status, r.requester_id, r.number AS request_number,
      (SELECT COUNT(*) FROM approvals a WHERE a.request_id = r.id AND a.decision = 'approved') AS approved_count,
      (SELECT COUNT(*) FROM request_items j WHERE j.request_id = r.id AND COALESCE(j.item_status, '') <> 'rejected') AS active_count,
      (SELECT COUNT(*) FROM pr_items x WHERE x.request_item_id = i.id) AS in_pr
    FROM request_items i JOIN requests r ON r.id = i.request_id WHERE i.id = ?`).get(id);
  if (!it) throw new HttpError(404, 'Item tidak ditemukan.');
  return it;
}
// The requester may change their own request until someone has approved it.
const requesterCanEdit = (user, it) => it.requester_id === user.id && ['pending', 'rejected'].includes(it.status) && !it.approved_count;
function assertOpen(it) {
  if (['sent', 'done', 'cancelled'].includes(it.status)) throw bad('Request sudah naik cetak / selesai / dibatalkan, desain tidak bisa diubah lagi.');
  if (it.in_pr) throw bad('Desain ini sudah masuk Purchase Request. Hapus PR-nya dulu bila perlu diubah.');
}
// A new quantity invalidates a split into several batches: the design team splits again.
function resetSplitIfQtyChanged(it, qty) {
  if (qty === it.qty) return false;
  if (it.batch_parts > 1) {
    db.prepare("UPDATE request_items SET batch_parts=0, batch_number='', exp_code='', generated_id=NULL WHERE id=?").run(it.id);
    db.prepare('DELETE FROM batch_records WHERE request_item_id = ?').run(it.id);
    return true;
  }
  db.prepare('UPDATE batch_records SET qty = ? WHERE request_item_id = ?').run(qty, it.id);
  return false;
}
app.put('/api/request-items/:id/edit', auth(), (req, res) => {
  const it = loadItemCtx(req.params.id);
  const staff = STAFF_ITEM_ROLES.includes(req.user.role);
  const own = requesterCanEdit(req.user, it);
  if (!staff && !own) {
    throw new HttpError(403, it.requester_id === req.user.id
      ? 'Request sudah di-ACC, desain tidak bisa diubah sendiri lagi. Hubungi tim desain / purchasing.'
      : 'Anda tidak bisa mengubah desain di request ini.');
  }
  assertOpen(it);
  const b = req.body;
  const qty = b.qty !== undefined ? parseInt(b.qty, 10) : it.qty;
  if (!(qty > 0) || qty > 10_000_000) throw bad('Jumlah tidak valid.');
  let supplier = it.supplier;
  if (b.supplier !== undefined && b.supplier !== it.supplier) {
    if (staff && !['admin', 'purchasing'].includes(req.user.role) && !own) throw new HttpError(403, 'Supplier diubah oleh Purchasing.');
    supplier = str(b.supplier, 100);
    if (!SUPPLIERS.includes(supplier) && !supplier.startsWith('Lainnya: ')) throw bad('Supplier tidak valid.');
    assertSupplierFor(it.package_type || 'sticker', supplier.startsWith('Lainnya: ') ? 'Lainnya' : supplier, '');
    if (supplier === 'Lainnya') { const o = str(b.supplier_other, 100); if (!o) throw bad('Tuliskan nama supplier.'); supplier = `Lainnya: ${o}`; }
  }
  const notes = b.notes !== undefined ? str(b.notes, 500) : it.notes;
  let reset = false;
  tx(() => {
    reset = resetSplitIfQtyChanged(it, qty);
    db.prepare('UPDATE request_items SET qty=?, supplier=?, notes=? WHERE id=?').run(qty, supplier, notes, it.id);
    // the requester fixing a rejected design puts it back into the request
    if (own && it.item_status === 'rejected') {
      db.prepare("UPDATE request_items SET item_status='', reject_note='', rejected_by='', rejected_at='' WHERE id=?").run(it.id);
      if (it.status === 'rejected') db.prepare("DELETE FROM approvals WHERE request_id = ? AND decision = 'rejected'").run(it.request_id);
    }
    db.prepare(`UPDATE requests SET updated_at=datetime('now') WHERE id=?`).run(it.request_id);
    recomputeStatus(it.request_id);
  });
  res.json({ ok: true, split_reset: reset });
});
app.delete('/api/request-items/:id', auth(), (req, res) => {
  const it = loadItemCtx(req.params.id);
  if (!(req.user.role === 'admin' || requesterCanEdit(req.user, it))) {
    throw new HttpError(403, it.requester_id === req.user.id
      ? 'Request sudah di-ACC, desain tidak bisa dihapus sendiri. Minta tim desain / purchasing menolak desain ini.'
      : 'Hanya pemohon (sebelum ACC) atau admin yang bisa menghapus desain.');
  }
  assertOpen(it);
  const total = db.prepare('SELECT COUNT(*) n FROM request_items WHERE request_id = ?').get(it.request_id).n;
  if (total <= 1) throw bad('Ini satu-satunya desain di request. Gunakan "Batalkan Request" untuk membatalkan seluruh request.');
  tx(() => {
    db.prepare('DELETE FROM batch_records WHERE request_item_id = ?').run(it.id);
    db.prepare('DELETE FROM request_items WHERE id = ?').run(it.id);
    db.prepare(`UPDATE requests SET updated_at=datetime('now') WHERE id=?`).run(it.request_id);
    recomputeStatus(it.request_id);
  });
  res.json({ ok: true });
});
app.post('/api/request-items/:id/reject', auth(...STAFF_ITEM_ROLES), (req, res) => {
  const it = loadItemCtx(req.params.id);
  assertOpen(it);
  const note = str(req.body.note, 500);
  if (!note) throw bad('Tuliskan alasan penolakan desain ini.');
  tx(() => {
    db.prepare("UPDATE request_items SET item_status='rejected', reject_note=?, rejected_by=?, rejected_at=datetime('now') WHERE id=?").run(note, req.user.name, it.id);
    db.prepare(`UPDATE requests SET updated_at=datetime('now') WHERE id=?`).run(it.request_id);
    recomputeStatus(it.request_id);
  });
  res.json({ ok: true, all_rejected: it.active_count <= 1 });
});
app.post('/api/request-items/:id/restore', auth(...STAFF_ITEM_ROLES), (req, res) => {
  const it = loadItemCtx(req.params.id);
  assertOpen(it);
  tx(() => {
    db.prepare("UPDATE request_items SET item_status='', reject_note='', rejected_by='', rejected_at='' WHERE id=?").run(it.id);
    db.prepare(`UPDATE requests SET updated_at=datetime('now') WHERE id=?`).run(it.request_id);
    recomputeStatus(it.request_id);
  });
  res.json({ ok: true });
});

// Design team: per-item note to the vendor, replacement link for the final file, and corrected sticker details.
// Only the request item is changed — the catalog and the original Google Drive file stay untouched.
app.put('/api/request-items/:id/design', auth('admin', 'desainer', 'manager_desain'), (req, res) => {
  const it = db.prepare('SELECT i.*, r.status FROM request_items i JOIN requests r ON r.id = i.request_id WHERE i.id = ?').get(req.params.id);
  if (!it) throw new HttpError(404, 'Item tidak ditemukan.');
  if (['sent', 'done', 'cancelled'].includes(it.status)) throw bad('Request sudah naik cetak / selesai, detail item tidak bisa diubah lagi.');
  const b = req.body;
  const pick = (k, max) => (b[k] !== undefined ? str(b[k], max) : it[k]);
  const finalLink = pick('final_link', 1000);
  if (finalLink && !/^https?:\/\/\S+$/i.test(finalLink)) throw bad('Link file jadi harus berupa URL lengkap (diawali https://).');
  const dimension = pick('dimension', 100);
  const orig = it.orig_dimension || (dimension !== it.dimension ? it.dimension : '');
  db.prepare(`UPDATE request_items SET dimension=?, volume=?, variant_name=?, vendor_note=?, final_link=?, orig_dimension=?,
      design_edited_by=?, design_edited_at=datetime('now') WHERE id=?`)
    .run(dimension, pick('volume', 50), pick('variant_name', 300) || it.variant_name, pick('vendor_note', 1000), finalLink, orig, req.user.name, it.id);
  db.prepare(`UPDATE requests SET updated_at=datetime('now') WHERE id=?`).run(it.request_id);
  res.json({ ok: true });
});

// ---------- batch & expiry history (R&D) ----------
// Every sticker that received a batch number: request items (with ACC Desainer / Purchasing) and files
// generated outside a request. Timestamps are converted to WIB (UTC+7).
function batchDataRows(q = {}) {
  const where = ["(i.batch_number <> '' OR i.generated_id IS NOT NULL)", "COALESCE(i.item_status, '') <> 'rejected'"];
  const args = [];
  if (q.from) { where.push('r.request_date >= ?'); args.push(q.from); }
  if (q.to) { where.push('r.request_date <= ?'); args.push(q.to); }
  if (q.brand) { where.push('i.brand = ?'); args.push(q.brand); }
  const items = db.prepare(`SELECT i.id, r.id AS request_id, r.number, r.request_date, r.requester_name, r.division, r.status,
      r.printed_at, r.delivered_at, i.brand, i.product_code, i.product_name, i.variant_name, i.volume, i.dimension,
      i.package_type, i.qty, i.supplier, i.batch_number, i.exp_code, i.vendor_note, i.final_link, i.batch_mode, i.batch_parts,
      g.uuid, datetime(g.created_at, '+7 hours') AS generated_at, g.created_by_name AS generated_by,
      (SELECT prod_date FROM batch_records b WHERE b.request_item_id = i.id ORDER BY b.id DESC LIMIT 1) AS prod_date,
      (SELECT shelf_months FROM batch_records b WHERE b.request_item_id = i.id ORDER BY b.id DESC LIMIT 1) AS shelf_months,
      ad.decision AS des_decision, ad.user_name AS des_by, datetime(ad.signed_at, '+7 hours') AS des_at,
      ap.decision AS pur_decision, ap.user_name AS pur_by, datetime(ap.signed_at, '+7 hours') AS pur_at
    FROM request_items i JOIN requests r ON r.id = i.request_id
    LEFT JOIN generated_files g ON g.id = i.generated_id
    LEFT JOIN approvals ad ON ad.request_id = r.id AND ad.role = 'desainer'
    LEFT JOIN approvals ap ON ap.request_id = r.id AND ap.role = 'purchasing'
    WHERE ${where.join(' AND ')} ORDER BY r.request_date DESC, r.id DESC, i.id`).all(...args);
  const partsOf = db.prepare(`SELECT b.batch, b.exp, b.qty, b.part, b.prod_date, b.shelf_months, g.uuid FROM batch_records b
    LEFT JOIN generated_files g ON g.id = b.generated_id WHERE b.request_item_id = ? ORDER BY b.part, b.id`);
  const rows = [];
  for (const x of items) {
    const parts = x.batch_parts > 1 ? partsOf.all(x.id) : [];
    if (parts.length > 1) {
      for (const p of parts) rows.push({ ...x, source: 'request', batch_number: p.batch, exp_code: p.exp, qty: p.qty, prod_date: p.prod_date,
        shelf_months: p.shelf_months, uuid: p.uuid || x.uuid, final_link: '', part_label: `${p.part}/${parts.length}`, item_qty: x.qty });
    } else rows.push({ ...x, source: 'request', part_label: '' });
  }
  if (!q.noStandalone) {
    // files generated from the Generator menu without a request (no ACC flow)
    const sWhere = ['b.request_item_id IS NULL'];
    const sArgs = [];
    if (q.from) { sWhere.push("date(b.created_at, '+7 hours') >= ?"); sArgs.push(q.from); }
    if (q.to) { sWhere.push("date(b.created_at, '+7 hours') <= ?"); sArgs.push(q.to); }
    if (q.brand) { sWhere.push('br.name = ?'); sArgs.push(q.brand); }
    for (const x of db.prepare(`SELECT b.id, b.batch AS batch_number, b.exp AS exp_code, b.prod_date, b.shelf_months, b.created_by_name AS generated_by,
        datetime(b.created_at, '+7 hours') AS generated_at, g.uuid, br.name AS brand, p.code AS product_code, p.name AS product_name,
        v.name AS variant_name, v.volume, v.dimension, v.package_type
      FROM batch_records b LEFT JOIN generated_files g ON g.id = b.generated_id LEFT JOIN variants v ON v.id = b.variant_id
      LEFT JOIN products p ON p.id = b.product_id LEFT JOIN brands br ON br.id = p.brand_id
      WHERE ${sWhere.join(' AND ')} ORDER BY b.id DESC`).all(...sArgs)) rows.push({ ...x, source: 'generator' });
  }
  const qq = String(q.q || '').toLowerCase().trim();
  return qq ? rows.filter(x => [x.number, x.brand, x.product_code, x.product_name, x.variant_name, x.batch_number, x.exp_code, x.supplier, x.requester_name]
    .some(v => String(v || '').toLowerCase().includes(qq))) : rows;
}
const ACC_LABEL = d => (d === 'approved' ? 'Disetujui' : d === 'rejected' ? 'Ditolak' : 'Belum');
function batchFilters(req) {
  const d = v => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : '');
  return { from: d(req.query.from), to: d(req.query.to), brand: str(req.query.brand, 100), q: str(req.query.q, 100) };
}
app.get('/api/batch-data', auth(...BATCH_DATA_ROLES), (req, res) => {
  const base = baseUrl(req);
  res.json(batchDataRows(batchFilters(req)).map(x => ({ ...x, file_url: x.final_link || (x.uuid ? `${base}/files/${x.uuid}` : '') })));
});
app.get('/api/batch-data/export', auth(...BATCH_DATA_ROLES), wrap(async (req, res) => {
  const f = batchFilters(req);
  const base = baseUrl(req);
  const rows = batchDataRows(f);
  const columns = [
    { header: 'No. Request', width: 18 }, { header: 'Tanggal Request', type: 'date', width: 13 }, { header: 'Pemohon', width: 18 },
    { header: 'Divisi', width: 14 }, { header: 'Brand', width: 14 }, { header: 'Kode Produk', width: 10 },
    { header: 'Nama Produk', width: 40, type: 'wrap' }, { header: 'Variasi / Nama File', width: 44, type: 'wrap' },
    { header: 'Volume', width: 10 }, { header: 'Ukuran Sticker', width: 14 }, { header: 'Jenis Kemasan', width: 14 },
    { header: 'Pakai Batch & Expired?', width: 11 }, { header: 'Batch ke-', width: 9 }, { header: 'Nomor Batch', width: 13 }, { header: 'Expired', width: 10 }, { header: 'Tanggal Produksi', type: 'date', width: 13 },
    { header: 'Masa Simpan (bulan)', type: 'int', width: 11 }, { header: 'Qty (pcs)', type: 'int', width: 11 }, { header: 'Vendor Cetak', width: 20 },
    { header: 'Status ACC Desainer', width: 13 }, { header: 'ACC Desainer oleh', width: 18 }, { header: 'Tanggal ACC Desainer', type: 'datetime', width: 17 },
    { header: 'Status ACC Purchasing', width: 13 }, { header: 'ACC Purchasing oleh', width: 18 }, { header: 'Tanggal ACC Purchasing', type: 'datetime', width: 17 },
    { header: 'Status Request', width: 16 }, { header: 'Tanggal Naik Cetak', type: 'date', width: 13 }, { header: 'Tanggal Terkirim', type: 'date', width: 13 },
    { header: 'Batch dibuat oleh', width: 18 }, { header: 'Batch dibuat pada', type: 'datetime', width: 17 },
    { header: 'Catatan Desain untuk Vendor', width: 36, type: 'wrap' }, { header: 'Link File Siap Cetak', type: 'link', width: 52 },
  ];
  const PKG = { sticker: 'Sticker / Label', flexible: 'Flexible Packaging', box: 'Box / Karton', other: 'Lainnya' };
  const data = rows.map(x => {
    const viaReq = x.source === 'request';
    return [
      viaReq ? x.number : '(tanpa request — menu Generator)', viaReq ? x.request_date : '', x.requester_name || '', x.division || '',
      x.brand || '', x.product_code || '', x.product_name || '', x.variant_name || '', x.volume || '', x.dimension || '', PKG[x.package_type] || '',
      x.batch_mode === 'none' ? 'Tidak' : 'Ya', x.part_label || '', x.batch_mode === 'none' ? '-' : (x.batch_number || ''), x.batch_mode === 'none' ? '-' : (x.exp_code || ''), x.prod_date || '', x.shelf_months || '', viaReq ? x.qty : '', viaReq ? (x.supplier || '') : '',
      viaReq ? ACC_LABEL(x.des_decision) : '-', x.des_by || '', x.des_at || '',
      viaReq ? ACC_LABEL(x.pur_decision) : '-', x.pur_by || '', x.pur_at || '',
      viaReq ? (STATUS_LABEL[x.status] || x.status) : '-', x.printed_at || '', x.delivered_at || '',
      x.generated_by || '', x.generated_at || '', x.vendor_note || '', x.final_link || (x.uuid ? `${base}/files/${x.uuid}` : ''),
    ];
  });
  const sheets = [{ name: 'Data Batch & ACC', columns, rows: data }];
  // Older history from the Google Sheet register (before the app; no ACC data there)
  if (req.query.archive !== '0') {
    const arch = (await sku.sheetBatches().catch(() => []))
      .filter(b => !f.brand || b.brand.toLowerCase() === f.brand.toLowerCase())
      .filter(b => !f.q || [b.brand, b.product, b.batch, b.supplier].some(v => String(v).toLowerCase().includes(f.q.toLowerCase())));
    sheets.push({ name: 'Arsip Google Sheet', columns: [
      { header: 'Brand', width: 14 }, { header: 'Nama Produk', width: 44, type: 'wrap' }, { header: 'Volume', width: 10 },
      { header: 'Nomor Batch', width: 13 }, { header: 'Expired', width: 10 }, { header: 'Bulan Produksi', width: 13 },
      { header: 'Urutan Produksi', type: 'int', width: 10 }, { header: 'Kode SKU', width: 9 }, { header: 'Qty', width: 12 }, { header: 'Vendor Cetak', width: 16 },
    ], rows: arch.map(b => [b.brand, b.product, b.volume, b.batch, b.exp, sku.monthLabel(b.prod_month), b.seq, b.sku, b.qty, b.supplier]) });
  }
  const buf = require('./src/xlsx').buildXlsx(sheets);
  const stamp = today();
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.set('Content-Disposition', `attachment; filename="Data-Batch-Sticker-${stamp}.xlsx"`);
  res.send(buf);
}));

// ---------- company letterhead & vendors ----------
const COMPANY_KEYS = ['company_name', 'company_address', 'company_email', 'pr_city', 'pr_delivery_address'];
const COMPANY_DEFAULTS = {
  company_name: 'PT SAINSGO KARYA INDONESIA',
  company_address: 'Jl. Raya Pasir Putih No. 147, Sawangan, Depok',
  company_email: 'admin@sainsgo.com',
  pr_city: 'Depok',
};
const DEFAULT_LOGO = (() => {
  try { return 'data:image/png;base64,' + fs.readFileSync(path.join(__dirname, 'public', 'brand', 'sainsgo-logo.png')).toString('base64'); }
  catch { return ''; }
})();
function companySettings() {
  const out = {};
  for (const k of COMPANY_KEYS) out[k] = getSetting(k, '') || COMPANY_DEFAULTS[k] || '';
  const custom = getSetting('company_logo', '');
  out.company_logo = custom || DEFAULT_LOGO;
  out.logo_is_default = !custom;
  return out;
}
app.get('/api/settings/company', auth('admin', 'purchasing'), (req, res) => res.json(companySettings()));
app.put('/api/settings/company', auth('admin'), (req, res) => {
  for (const k of COMPANY_KEYS) if (req.body[k] !== undefined) setSetting(k, str(req.body[k], 3000));
  if (req.body.company_logo !== undefined) {
    const logo = String(req.body.company_logo || '');
    if (logo && !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(logo)) throw bad('Logo harus berupa gambar PNG atau JPG.');
    if (logo.length > 2_000_000) throw bad('Ukuran logo maksimal ±1,5 MB.');
    setSetting('company_logo', logo);
  }
  res.json(companySettings());
});
app.get('/api/vendors', auth('admin', 'purchasing'), (req, res) => res.json(db.prepare('SELECT * FROM vendors ORDER BY name').all()));

// ---------- batch numbering settings ----------
app.get('/api/settings/batch', auth('admin'), (req, res) => res.json({ seq_scope: sku.seqScope() }));
app.put('/api/settings/batch', auth('admin'), (req, res) => {
  setSetting('batch_seq_scope', req.body.seq_scope === 'global' ? 'global' : 'product');
  res.json({ seq_scope: sku.seqScope() });
});

// ---------- Google Sheet connection (Apps Script web app) ----------
app.get('/api/settings/sheet', auth('admin'), (req, res) => {
  const w = sku.sheetWebhook();
  res.json({
    url: w.url, has_token: !!w.token, sheet_id: sku.SHEET_ID,
    outbox: db.prepare('SELECT id, action, payload, status, error, created_at, sent_at FROM sheet_outbox ORDER BY id DESC LIMIT 50').all()
      .map(o => ({ ...o, payload: JSON.parse(o.payload) })),
    pending: db.prepare("SELECT COUNT(*) n FROM sheet_outbox WHERE status <> 'sent'").get().n,
  });
});
app.put('/api/settings/sheet', auth('admin'), (req, res) => {
  const url = str(req.body.url, 500);
  if (url && !/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url)) throw bad('URL harus berupa URL Web App Apps Script (https://script.google.com/macros/s/…/exec).');
  setSetting('sheet_webhook_url', url);
  if (req.body.token !== undefined) setSetting('sheet_webhook_token', str(req.body.token, 200));
  res.json({ ok: true });
});
app.post('/api/settings/sheet/test', auth('admin'), wrap(async (req, res) => {
  try { res.json({ ok: true, result: await sku.callWebhook('ping', {}) }); }
  catch (e) { throw bad(e.message); }
}));
app.post('/api/settings/sheet/flush', auth('admin'), wrap(async (req, res) => {
  await sku.flushOutbox();
  res.json({ pending: db.prepare("SELECT COUNT(*) n FROM sheet_outbox WHERE status <> 'sent'").get().n });
}));

// ---------- purchase requests (to vendor) ----------
const supplierToVendor = s => String(s || '').replace(/^Lainnya:\s*/, '');
function nextPrNumber(date) {
  const [y, m] = date.split('-');
  const prefix = `PR/SKI/${y}/${m}/`;
  const last = db.prepare('SELECT number FROM purchase_requests WHERE number LIKE ? ORDER BY number DESC LIMIT 1').get(prefix + '%');
  return prefix + String(last ? parseInt(last.number.slice(prefix.length), 10) + 1 : 1).padStart(4, '0');
}
function loadPr(id) {
  const pr = db.prepare('SELECT * FROM purchase_requests WHERE id = ?').get(id);
  if (!pr) return null;
  pr.items = JSON.parse(pr.items || '[]');
  return pr;
}

// Items of approved requests that are not in any Purchase Request yet, grouped per supplier / vendor.
function pendingPrItems(supplier) {
  // approved requests, plus "Naik Cetak" requests that were partly ordered through a PR (the rest still waits);
  // requests marked Naik Cetak by hand without any PR were handled outside the app and are not offered again
  const where = [`(r.status = 'approved' OR (r.status = 'sent' AND EXISTS (SELECT 1 FROM pr_items y WHERE y.request_id = r.id)))`,
    `COALESCE(i.item_status, '') <> 'rejected'`, `i.supplier <> ?`,
    `NOT EXISTS (SELECT 1 FROM pr_items x WHERE x.request_item_id = i.id)`];
  const args = [SUPPLIER_UNDECIDED];
  if (supplier) { where.push('i.supplier = ?'); args.push(supplier); }
  const rows = db.prepare(`SELECT i.id FROM request_items i JOIN requests r ON r.id = i.request_id
    WHERE ${where.join(' AND ')} ORDER BY i.supplier, r.request_date, r.id, i.id`).all(...args);
  const out = [];
  const cache = new Map();
  for (const { id } of rows) {
    const reqId = db.prepare('SELECT request_id FROM request_items WHERE id = ?').get(id).request_id;
    if (!cache.has(reqId)) cache.set(reqId, loadRequest(reqId));
    const r = cache.get(reqId);
    const it = r.items.find(x => x.id === id);
    out.push({ ...it, request_id: r.id, request_number: r.number, request_date: r.request_date, needed_date: r.needed_date || '',
      requester_name: r.requester_name, division: r.division || '', request_status: r.status });
  }
  return out;
}
app.get('/api/purchase-requests/pending', auth('admin', 'purchasing'), (req, res) => {
  const items = pendingPrItems(str(req.query.supplier, 100));
  const groups = new Map();
  for (const it of items) {
    if (!groups.has(it.supplier)) {
      const vendorName = supplierToVendor(it.supplier);
      groups.set(it.supplier, { supplier: it.supplier, vendor: db.prepare('SELECT * FROM vendors WHERE name = ?').get(vendorName) || { name: vendorName }, items: [] });
    }
    groups.get(it.supplier).items.push(it);
  }
  const c = companySettings();
  res.json({ pr_date: today(), delivery_address: c.pr_delivery_address || c.company_address, groups: [...groups.values()] });
});
// Create one Purchase Request for a vendor from any number of pending items (possibly from several requests).
function createPurchaseRequest(user, b) {
  const supplier = str(b.supplier, 100);
  if (!supplier || supplier === SUPPLIER_UNDECIDED) throw bad('Pilih vendor / supplier.');
  const pending = pendingPrItems(supplier);
  const wanted = Array.isArray(b.item_ids) && b.item_ids.length ? new Set(b.item_ids.map(Number)) : null;
  const srcItems = wanted ? pending.filter(i => wanted.has(i.id)) : pending;
  if (wanted && srcItems.length !== wanted.size) throw bad('Sebagian desain yang dipilih sudah masuk PR lain, ditolak, atau requestnya belum di-ACC. Muat ulang halaman.');
  if (!srcItems.length) throw bad('Tidak ada desain yang menunggu Purchase Request untuk vendor ini (request harus sudah di-ACC Desainer & Purchasing).');
  const vendorName = str(b.vendor_name, 150) || supplierToVendor(supplier);
  const prDate = /^\d{4}-\d{2}-\d{2}$/.test(b.pr_date || '') ? b.pr_date : today();
  const overrides = new Map((Array.isArray(b.items) ? b.items : []).map(x => [Number(x.id), x]));
  const items = srcItems.map(it => {
    const o = overrides.get(it.id) || {};
    const qty = o.qty !== undefined ? parseInt(o.qty, 10) : it.qty;
    if (!(qty > 0)) throw bad(`Jumlah untuk ${it.product_name} tidak valid.`);
    return {
      id: it.id, request_id: it.request_id, request_number: it.request_number, requester_name: it.requester_name, division: it.division,
      brand: it.brand, product_code: it.product_code, product_name: it.product_name, variant_name: it.variant_name,
      package_type: it.package_type, dimension: it.dimension, volume: it.volume, batch_number: it.batch_number, exp_code: it.exp_code,
      drive_link: it.drive_link, drive_file_id: it.drive_file_id, generated_uuid: it.generated_uuid, generated_name: it.generated_name,
      vendor_note: it.vendor_note || '', final_link: it.final_link || '', batch_mode: it.batch_mode || '',
      batches: (it.batches || []).length > 1 ? it.batches.map(x => ({ batch: x.batch, exp: x.exp, qty: x.qty, uuid: x.uuid })) : [],
      is_manual: it.is_manual,
      qty, unit: str(o.unit, 20) || 'pcs', spec: str(o.spec, 300) || it.notes || '',
    };
  });
  const neededDates = srcItems.map(i => i.needed_date).filter(Boolean).sort();
  const deliveryDate = /^\d{4}-\d{2}-\d{2}$/.test(b.delivery_date || '') ? b.delivery_date : (neededDates[0] || '');
  const requestIds = [...new Set(items.map(i => i.request_id))];
  const id = tx(() => {
    const number = nextPrNumber(prDate);
    const rr = db.prepare(`INSERT INTO purchase_requests(number, request_id, supplier, vendor_name, vendor_address, vendor_contact, vendor_phone, vendor_email,
      pr_date, delivery_date, delivery_address, payment_terms, notes, tax_percent, items, created_by, created_by_name)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(number, requestIds[0], supplier, vendorName, str(b.vendor_address, 500), str(b.vendor_contact, 100),
      str(b.vendor_phone, 50), str(b.vendor_email, 100), prDate, deliveryDate,
      str(b.delivery_address, 500), '', str(b.notes, 2000), 0, JSON.stringify(items), user.id, user.name);
    const prId = Number(rr.lastInsertRowid);
    const link = db.prepare('INSERT INTO pr_items(pr_id, request_item_id, request_id) VALUES(?,?,?)');
    for (const it of items) link.run(prId, it.id, it.request_id);
    db.prepare(`INSERT INTO vendors(name, address, contact_person, phone, email) VALUES(?,?,?,?,?)
      ON CONFLICT(name) DO UPDATE SET address=excluded.address, contact_person=excluded.contact_person, phone=excluded.phone,
      email=excluded.email, updated_at=datetime('now')`).run(vendorName, str(b.vendor_address, 500), str(b.vendor_contact, 100), str(b.vendor_phone, 50), str(b.vendor_email, 100));
    // Optionally move requests to "Naik Cetak" once every active design of them is in a Purchase Request.
    if (b.mark_sent !== false) {
      for (const rid of requestIds) {
        const left = db.prepare(`SELECT COUNT(*) n FROM request_items i WHERE i.request_id = ? AND COALESCE(i.item_status, '') <> 'rejected'
          AND NOT EXISTS (SELECT 1 FROM pr_items x WHERE x.request_item_id = i.id)`).get(rid).n;
        const st = db.prepare('SELECT status FROM requests WHERE id = ?').get(rid).status;
        if (!left && st === 'approved') {
          db.prepare(`UPDATE requests SET status='sent', status_note=?, printed_at=?, printed_by=?, updated_at=datetime('now') WHERE id=?`)
            .run(`Purchase Request ${number}`, prDate, user.name, rid);
        }
      }
    }
    return prId;
  });
  const pr = loadPr(id);
  return { ...pr, pdf_url: `/api/purchase-requests/${id}/pdf` };
}
app.post('/api/purchase-requests', auth('admin', 'purchasing'), (req, res) => res.json(createPurchaseRequest(req.user, req.body)));
app.delete('/api/purchase-requests/:id', auth('admin', 'purchasing'), (req, res) => {
  const pr = db.prepare('SELECT id, number FROM purchase_requests WHERE id = ?').get(req.params.id);
  if (!pr) throw new HttpError(404, 'Purchase Request tidak ditemukan.');
  let reverted = 0;
  tx(() => {
    const reqIds = db.prepare('SELECT DISTINCT request_id FROM pr_items WHERE pr_id = ?').all(pr.id).map(x => x.request_id);
    db.prepare('DELETE FROM pr_items WHERE pr_id = ?').run(pr.id);
    db.prepare('DELETE FROM purchase_requests WHERE id = ?').run(pr.id);
    // requests this PR moved to "Naik Cetak" go back to "Disetujui" so their designs can be ordered again
    for (const rid of reqIds) {
      const q = db.prepare('SELECT status, status_note FROM requests WHERE id = ?').get(rid);
      const still = db.prepare('SELECT 1 FROM pr_items WHERE request_id = ? LIMIT 1').get(rid);
      if (q && q.status === 'sent' && q.status_note === `Purchase Request ${pr.number}` && !still) {
        db.prepare(`UPDATE requests SET status='approved', status_note='', printed_at='', printed_by='', updated_at=datetime('now') WHERE id=?`).run(rid);
        reverted++;
      }
    }
  });
  res.json({ ok: true, number: pr.number, reverted });
});

app.get('/api/requests/:id/purchase-requests/draft', auth('admin', 'purchasing'), (req, res) => {
  const r = loadRequest(req.params.id);
  if (!r) throw new HttpError(404, 'Request tidak ditemukan.');
  const supplier = str(req.query.supplier, 100);
  const vendorName = supplierToVendor(supplier);
  const vendor = db.prepare('SELECT * FROM vendors WHERE name = ?').get(vendorName) || { name: vendorName };
  const c = companySettings();
  res.json({
    supplier, vendor, pr_date: today(), delivery_date: r.needed_date || '',
    delivery_address: c.pr_delivery_address || c.company_address,
    items: r.items.filter(i => i.supplier === supplier),
  });
});

app.post('/api/requests/:id/purchase-requests', auth('admin', 'purchasing'), (req, res) => {
  const r = loadRequest(req.params.id);
  if (!r) throw new HttpError(404, 'Request tidak ditemukan.');
  if (!['approved', 'sent', 'done'].includes(r.status)) {
    throw bad('Purchase Request hanya bisa dibuat setelah request disetujui & ditandatangani Desainer dan Purchasing.');
  }
  const ids = r.items.filter(i => i.supplier === str(req.body.supplier, 100) && i.item_status !== 'rejected' && !i.pr_id).map(i => i.id);
  if (!ids.length) throw bad('Semua desain untuk vendor ini di request ini sudah masuk Purchase Request.');
  res.json(createPurchaseRequest(req.user, { ...req.body, item_ids: ids, mark_sent: false }));
});
app.post('/api/requests/:id/purchase-requests-legacy', auth('admin'), (req, res) => {
  const r = loadRequest(req.params.id);
  if (!r) throw new HttpError(404, 'Request tidak ditemukan.');
  const b = req.body;
  const supplier = str(b.supplier, 100);
  const srcItems = r.items.filter(i => i.supplier === supplier);
  if (!srcItems.length) throw bad('Tidak ada item untuk supplier ini.');
  if (supplier === SUPPLIER_UNDECIDED) throw bad('Pilih supplier untuk item yang masih "Belum ditentukan" sebelum membuat Purchase Request.');
  const vendorName = str(b.vendor_name, 150) || supplierToVendor(supplier);
  const prDate = /^\d{4}-\d{2}-\d{2}$/.test(b.pr_date || '') ? b.pr_date : today();
  const overrides = new Map((Array.isArray(b.items) ? b.items : []).map(x => [Number(x.id), x]));
  const items = srcItems.map(it => {
    const o = overrides.get(it.id) || {};
    const qty = o.qty !== undefined ? parseInt(o.qty, 10) : it.qty;
    if (!(qty > 0)) throw bad(`Jumlah untuk ${it.product_name} tidak valid.`);
    return {
      id: it.id, brand: it.brand, product_code: it.product_code, product_name: it.product_name, variant_name: it.variant_name,
      package_type: it.package_type, dimension: it.dimension, volume: it.volume, batch_number: it.batch_number, exp_code: it.exp_code,
      drive_link: it.drive_link, drive_file_id: it.drive_file_id, generated_uuid: it.generated_uuid, generated_name: it.generated_name,
      vendor_note: it.vendor_note || '', final_link: it.final_link || '', batch_mode: it.batch_mode || '',
      batches: (it.batches || []).length > 1 ? it.batches.map(b => ({ batch: b.batch, exp: b.exp, qty: b.qty, uuid: b.uuid })) : [],
      is_manual: it.is_manual,
      qty, unit: str(o.unit, 20) || 'pcs', spec: str(o.spec, 300) || it.notes || '',
    };
  });
  const tax = 0; // harga & pajak tidak dicantumkan di Purchase Request
  const id = tx(() => {
    const number = nextPrNumber(prDate);
    const rr = db.prepare(`INSERT INTO purchase_requests(number, request_id, supplier, vendor_name, vendor_address, vendor_contact, vendor_phone, vendor_email,
      pr_date, delivery_date, delivery_address, payment_terms, notes, tax_percent, items, created_by, created_by_name)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(number, r.id, supplier, vendorName, str(b.vendor_address, 500), str(b.vendor_contact, 100),
      str(b.vendor_phone, 50), str(b.vendor_email, 100), prDate, /^\d{4}-\d{2}-\d{2}$/.test(b.delivery_date || '') ? b.delivery_date : '',
      str(b.delivery_address, 500), '', str(b.notes, 2000), tax, JSON.stringify(items), req.user.id, req.user.name);
    db.prepare(`INSERT INTO vendors(name, address, contact_person, phone, email) VALUES(?,?,?,?,?)
      ON CONFLICT(name) DO UPDATE SET address=excluded.address, contact_person=excluded.contact_person, phone=excluded.phone,
      email=excluded.email, updated_at=datetime('now')`).run(vendorName, str(b.vendor_address, 500), str(b.vendor_contact, 100), str(b.vendor_phone, 50), str(b.vendor_email, 100));
    return Number(rr.lastInsertRowid);
  });
  const pr = loadPr(id);
  res.json({ ...pr, pdf_url: `/api/purchase-requests/${id}/pdf` });
});

app.get('/api/purchase-requests', auth('admin', 'purchasing', 'manager_desain', 'desainer'), (req, res) => {
  res.json(db.prepare(`SELECT pr.id, pr.number, pr.supplier, pr.vendor_name, pr.pr_date, pr.created_by_name, pr.created_at, r.number AS request_number, r.id AS request_id,
      (SELECT group_concat(DISTINCT q.number) FROM pr_items x JOIN requests q ON q.id = x.request_id WHERE x.pr_id = pr.id) AS request_numbers,
      (SELECT COUNT(*) FROM pr_items x WHERE x.pr_id = pr.id) AS item_count,
      json_array_length(pr.items) AS items_len
    FROM purchase_requests pr LEFT JOIN requests r ON r.id = pr.request_id ORDER BY pr.id DESC LIMIT 200`).all());
});

app.get('/api/purchase-requests/:id/pdf', auth('admin', 'purchasing', 'manager_desain', 'desainer'), wrap(async (req, res) => {
  const pr = loadPr(req.params.id);
  if (!pr) throw new HttpError(404, 'Purchase Request tidak ditemukan.');
  const reqIds = [...new Set([...db.prepare('SELECT DISTINCT request_id FROM pr_items WHERE pr_id = ?').all(pr.id).map(x => x.request_id), pr.request_id])];
  const linked = reqIds.map(id => loadRequest(id)).filter(Boolean);
  const r = { ...(linked[0] || {}) };
  if (linked.length > 1) {
    r.number = linked.map(x => x.number).join(', ');
    r.requester_name = [...new Set(linked.map(x => `${x.requester_name}${x.division ? ' (' + x.division + ')' : ''}`))].join(', ');
    r.division = '';
    r.multi = true;
    // signatures: the latest approval per role among the combined requests
    const latest = {};
    for (const x of linked) for (const a of x.approvals || []) if (a.decision === 'approved' && (!latest[a.role] || a.signed_at > latest[a.role].signed_at)) latest[a.role] = a;
    r.approvals = Object.values(latest);
  }
  res.type('application/pdf');
  res.set('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${pr.number.replace(/\//g, '-')}.pdf"`);
  const creator = db.prepare('SELECT signature, role FROM users WHERE id = ?').get(pr.created_by) || {};
  const creatorRole = { admin: 'Admin', purchasing: 'Purchasing', desainer: 'Desainer', manager_desain: 'Manager Desain' }[creator.role] || 'Admin';
  await sendPdf(res, out => purchasePdf(out, { pr, request: r, company: companySettings(), baseUrl: baseUrl(req), creatorSignature: creator.signature || null, creatorRole }));
}));

// ---------- PDF reports ----------
app.get('/api/requests/:id/pdf', auth(), wrap(async (req, res) => {
  const r = loadRequest(req.params.id);
  if (!r || !canSee(req.user, r)) throw new HttpError(404, 'Request tidak ditemukan.');
  const supplier = str(req.query.supplier, 100);
  res.type('application/pdf');
  res.set('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${r.number}${supplier ? '-' + supplier.replace(/[^A-Za-z0-9]+/g, '_') : ''}.pdf"`);
  await sendPdf(res, out => requestPdf(out, { request: r, items: r.items, approvals: r.approvals, baseUrl: baseUrl(req), supplier }));
}));

app.get('/api/reports/pdf', auth('admin', ...APPROVER_ROLES), wrap(async (req, res) => {
  const where = [], args = [];
  const from = str(req.query.from, 10), to = str(req.query.to, 10), status = str(req.query.status, 20);
  if (from) { where.push('request_date >= ?'); args.push(from); }
  if (to) { where.push('request_date <= ?'); args.push(to); }
  if (status) { where.push('status = ?'); args.push(status); }
  const ids = db.prepare(`SELECT id FROM requests ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY request_date, id`).all(...args);
  const requests = ids.map(x => loadRequest(x.id));
  res.type('application/pdf');
  res.set('Content-Disposition', `inline; filename="laporan-request-sticker-${from || 'awal'}-${to || today()}.pdf"`);
  await sendPdf(res, out => recapPdf(out, { requests, from, to, status, baseUrl: baseUrl(req) }));
}));

app.get('/api/stats', auth(), (req, res) => {
  const mine = req.query.mine ? 'WHERE requester_id = ' + Number(req.user.id) : '';
  const byStatus = Object.fromEntries(db.prepare(`SELECT status, COUNT(*) n FROM requests ${mine} GROUP BY status`).all().map(r => [r.status, r.n]));
  res.json({
    byStatus,
    products: db.prepare('SELECT COUNT(*) n FROM products WHERE active=1').get().n,
    variants: db.prepare('SELECT COUNT(*) n FROM variants WHERE active=1').get().n,
    brands: db.prepare('SELECT COUNT(*) n FROM brands WHERE active=1').get().n,
    awaiting_me: APPROVER_ROLES.includes(req.user.role) ? db.prepare(`SELECT COUNT(*) n FROM requests r WHERE r.status='pending'
      AND NOT EXISTS (SELECT 1 FROM approvals a WHERE a.request_id=r.id AND a.role=?)`).get(req.user.role).n : 0,
  });
});

// Health check for hosting platforms / uptime monitors.
app.get('/healthz', (req, res) => {
  db.prepare('SELECT 1').get();
  res.json({ ok: true, version: APP_VERSION });
});

// ---------- static & errors ----------
app.use(staticCache(path.join(__dirname, 'public')));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'], maxAge: '7d' }));
app.use('/api', (req, res) => res.status(404).json({ error: 'Endpoint tidak ditemukan.' }));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  if (res.headersSent) return res.end();
  res.status(status).json({ error: status >= 500 ? 'Terjadi kesalahan server: ' + err.message : err.message });
});

if (require.main === module) {
  app.listen(PORT, () => console.log(`Sistem Request Cetak Sticker berjalan di http://localhost:${PORT}`));
}
module.exports = app;
