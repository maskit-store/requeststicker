const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

process.removeAllListeners('warning');
process.on('warning', w => { if (w.name !== 'ExperimentalWarning') console.warn(w); });
let DatabaseSync;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (e) {
  throw new Error(`Modul database bawaan Node.js (node:sqlite) tidak tersedia di Node ${process.versions.node}. ` +
    'Gunakan Node.js 22.13+ / 24, atau tambahkan NODE_OPTIONS=--experimental-sqlite untuk Node 22.5–22.12.');
}

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'app.db');

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','user','manager_desain','purchasing','desainer','rnd')),
  division TEXT DEFAULT '',
  signature TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS brands (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  drive_folder_id TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  brand_id INTEGER NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  code TEXT DEFAULT '',
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  volume TEXT DEFAULT '',
  drive_key TEXT UNIQUE,
  drive_link TEXT DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_products_brand ON products(brand_id);
CREATE TABLE IF NOT EXISTS variants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  dimension TEXT DEFAULT '',
  volume TEXT DEFAULT '',
  tags TEXT DEFAULT '[]',
  drive_file_id TEXT UNIQUE,
  drive_link TEXT DEFAULT '',
  file_name TEXT DEFAULT '',
  file_type TEXT DEFAULT '',
  alt_files TEXT DEFAULT '[]',
  source TEXT NOT NULL DEFAULT 'manual',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_variants_product ON variants(product_id);
CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL UNIQUE,
  requester_id INTEGER REFERENCES users(id),
  requester_name TEXT NOT NULL,
  division TEXT DEFAULT '',
  request_date TEXT NOT NULL,
  needed_date TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected','sent','done','cancelled')),
  status_note TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS generated_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uuid TEXT NOT NULL UNIQUE,
  variant_id INTEGER REFERENCES variants(id) ON DELETE SET NULL,
  source_file_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  batch_number TEXT DEFAULT '',
  exp_code TEXT DEFAULT '',
  replaced TEXT DEFAULT '[]',
  size INTEGER DEFAULT 0,
  created_by INTEGER REFERENCES users(id),
  created_by_name TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS request_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  variant_id INTEGER REFERENCES variants(id) ON DELETE SET NULL,
  brand TEXT NOT NULL,
  product_code TEXT DEFAULT '',
  product_name TEXT NOT NULL,
  variant_name TEXT DEFAULT '',
  dimension TEXT DEFAULT '',
  volume TEXT DEFAULT '',
  drive_file_id TEXT DEFAULT '',
  drive_link TEXT DEFAULT '',
  qty INTEGER NOT NULL CHECK (qty > 0),
  supplier TEXT NOT NULL,
  notes TEXT DEFAULT '',
  batch_number TEXT DEFAULT '',
  exp_code TEXT DEFAULT '',
  generated_id INTEGER REFERENCES generated_files(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_items_request ON request_items(request_id);
CREATE TABLE IF NOT EXISTS approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id),
  user_name TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approved','rejected')),
  signature TEXT,
  note TEXT DEFAULT '',
  signed_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (request_id, role)
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS vendors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  address TEXT DEFAULT '',
  contact_person TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  email TEXT DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS purchase_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL UNIQUE,
  request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  supplier TEXT NOT NULL,
  vendor_name TEXT NOT NULL,
  vendor_address TEXT DEFAULT '',
  vendor_contact TEXT DEFAULT '',
  vendor_phone TEXT DEFAULT '',
  vendor_email TEXT DEFAULT '',
  pr_date TEXT NOT NULL,
  delivery_date TEXT DEFAULT '',
  delivery_address TEXT DEFAULT '',
  payment_terms TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  tax_percent REAL DEFAULT 0,
  items TEXT NOT NULL DEFAULT '[]',
  created_by INTEGER REFERENCES users(id),
  created_by_name TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pr_request ON purchase_requests(request_id);
`);

// Lightweight migrations for databases created by earlier versions.
// Older databases: the users.role CHECK constraint predates the R&D role — rebuild the table to allow it.
{
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").get()?.sql || '';
  if (sql && !sql.includes("'rnd'")) {
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      db.exec('BEGIN');
      db.exec(sql.replace(/CREATE TABLE (IF NOT EXISTS )?"?users"?/i, 'CREATE TABLE users_new').replace("'desainer')", "'desainer','rnd')"));
      db.exec('INSERT INTO users_new SELECT * FROM users; DROP TABLE users; ALTER TABLE users_new RENAME TO users;');
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; } finally { db.exec('PRAGMA foreign_keys = ON'); }
  }
}

function ensureColumn(table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
  if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}
ensureColumn('variants', 'package_type', "TEXT NOT NULL DEFAULT 'sticker'");
ensureColumn('variants', 'package_type_manual', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('request_items', 'package_type', "TEXT DEFAULT ''");
ensureColumn('request_items', 'is_manual', 'INTEGER NOT NULL DEFAULT 0');
// progress tracking: naik cetak (printed) & terkirim (delivered)
ensureColumn('requests', 'printed_at', "TEXT DEFAULT ''");
ensureColumn('requests', 'printed_by', "TEXT DEFAULT ''");
ensureColumn('requests', 'delivered_at', "TEXT DEFAULT ''");
ensureColumn('requests', 'delivered_by', "TEXT DEFAULT ''");
ensureColumn('requests', 'delivered_note', "TEXT DEFAULT ''");
// batch numbering (POB/KO/PD/001.01): SKU code per product, shelf life, and the register of issued batch numbers
ensureColumn('products', 'sku_code', "TEXT DEFAULT ''");
ensureColumn('products', 'shelf_months', 'INTEGER DEFAULT 0');
ensureColumn('products', 'shelf_category', "TEXT DEFAULT ''");
// Packaging printed without batch / expiry (remembered per product as the generator's default)
ensureColumn('products', 'no_batch', 'INTEGER DEFAULT 0');
// '' = not decided yet, 'batch' = batch & expiry printed, 'none' = printed without batch & expiry
ensureColumn('request_items', 'batch_mode', "TEXT DEFAULT ''");
// split production: one request item → several batch numbers, each with its own qty & print file
ensureColumn('request_items', 'batch_parts', 'INTEGER DEFAULT 0');
// Design-team edits on a request item (do not touch the catalog / Drive file)
ensureColumn('request_items', 'vendor_note', "TEXT DEFAULT ''");
ensureColumn('request_items', 'final_link', "TEXT DEFAULT ''");
ensureColumn('request_items', 'orig_dimension', "TEXT DEFAULT ''");
ensureColumn('request_items', 'design_edited_by', "TEXT DEFAULT ''");
ensureColumn('request_items', 'design_edited_at', "TEXT DEFAULT ''");
db.exec(`
CREATE TABLE IF NOT EXISTS batch_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch TEXT NOT NULL,
  exp TEXT NOT NULL,
  sku_code TEXT NOT NULL,
  prod_month TEXT NOT NULL,          -- YYYY-MM
  seq INTEGER NOT NULL,
  prod_date TEXT DEFAULT '',
  shelf_months INTEGER DEFAULT 0,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  variant_id INTEGER REFERENCES variants(id) ON DELETE SET NULL,
  request_id INTEGER REFERENCES requests(id) ON DELETE SET NULL,
  request_item_id INTEGER REFERENCES request_items(id) ON DELETE SET NULL,
  generated_id INTEGER REFERENCES generated_files(id) ON DELETE SET NULL,
  created_by_name TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_batch_month ON batch_records(prod_month);
CREATE TABLE IF NOT EXISTS sheet_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',   -- pending | sent | error
  error TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at TEXT DEFAULT ''
);`);
db.exec('CREATE INDEX IF NOT EXISTS idx_items_variant ON request_items(variant_id)');
ensureColumn('batch_records', 'qty', 'INTEGER');   // pcs printed with this batch number (split production)
ensureColumn('batch_records', 'part', 'INTEGER');  // 1..N within a request item
// Per-design decisions on a request: one item can be rejected without rejecting the whole request.
ensureColumn('request_items', 'item_status', "TEXT DEFAULT ''");   // '' = active, 'rejected'
ensureColumn('request_items', 'reject_note', "TEXT DEFAULT ''");
ensureColumn('request_items', 'rejected_by', "TEXT DEFAULT ''");
ensureColumn('request_items', 'rejected_at', "TEXT DEFAULT ''");
// master data from the Google Sheets "Numerik" + "ID PRODUK" (src/masterSheet.js)
for (const c of ['master_code', 'master_id_produk', 'master_category', 'master_group', 'size_primary', 'size_secondary', 'packaging', 'master_note', 'master_full_name'])
  ensureColumn('products', c, "TEXT DEFAULT ''");
// generator reference file per variant (src/genTemplates.js)
ensureColumn('variants', 'gen_source_id', "TEXT DEFAULT ''");
ensureColumn('variants', 'gen_template', "TEXT DEFAULT ''");
ensureColumn('variants', 'gen_source_manual', 'INTEGER DEFAULT 0');
// One Purchase Request per vendor may combine items from several requests.
db.exec(`CREATE TABLE IF NOT EXISTS pr_items (
  pr_id INTEGER NOT NULL REFERENCES purchase_requests(id) ON DELETE CASCADE,
  request_item_id INTEGER NOT NULL,
  request_id INTEGER NOT NULL,
  PRIMARY KEY (pr_id, request_item_id)
);
CREATE INDEX IF NOT EXISTS idx_pr_items_item ON pr_items(request_item_id);
CREATE INDEX IF NOT EXISTS idx_pr_items_request ON pr_items(request_id);`);
// back-fill links for Purchase Requests made before pr_items existed
if (!db.prepare('SELECT 1 FROM pr_items LIMIT 1').get()) {
  const ins = db.prepare('INSERT OR IGNORE INTO pr_items(pr_id, request_item_id, request_id) VALUES(?,?,?)');
  for (const pr of db.prepare('SELECT id, request_id, items FROM purchase_requests').all()) {
    let items = [];
    try { items = JSON.parse(pr.items || '[]'); } catch {}
    for (const it of items) if (it.id) ins.run(pr.id, it.id, pr.request_id);
  }
}
// lookups used on every page load / generator refresh
db.exec(`CREATE INDEX IF NOT EXISTS idx_items_request ON request_items(request_id);
CREATE INDEX IF NOT EXISTS idx_batch_item ON batch_records(request_item_id);
CREATE INDEX IF NOT EXISTS idx_batch_sku ON batch_records(sku_code, prod_month);
CREATE INDEX IF NOT EXISTS idx_approvals_request ON approvals(request_id);
CREATE INDEX IF NOT EXISTS idx_variants_product ON variants(product_id, active);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);`);

// ---- helpers ----
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pw, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function verifyPassword(pw, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const test = crypto.scryptSync(pw, salt, 64);
  const buf = Buffer.from(hash, 'hex');
  return buf.length === test.length && crypto.timingSafeEqual(buf, test);
}

function getSetting(key, def = null) {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return r ? r.value : def;
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value));
}

function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

module.exports = { db, hashPassword, verifyPassword, getSetting, setSetting, tx, DATA_DIR };
