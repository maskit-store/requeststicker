const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PDFDocument, StandardFonts } = require('pdf-lib');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'stiker-pob-test-'));
process.env.SKU_SHEET_OFFLINE = '1';
const app = require('../server');
const sku = require('../src/sku');
const { replaceBatchExp, verifyPrintQuality } = require('../src/batchReplace');

let server, base;
test.before(() => new Promise(r => { server = app.listen(0, () => { base = `http://localhost:${server.address().port}`; r(); }); }));
test.after(() => server.close());
async function login(username, password = 'ganti123') {
  const res = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
  const cookie = res.headers.get('set-cookie').split(';')[0];
  return async (p, body, method) => {
    const r = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { cookie, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
}

// Design team must process every item (batch number, or printed without batch) before ACC.
async function prep(id) {
  const a = await login('admin', 'admin123');
  const r = (await a('/api/requests/' + id)).data;
  for (const it of r.items) await a('/api/request-items/' + it.id, { batch_number: '0011226A01', exp_code: '01-2030' }, 'PUT');
}

test('batch number and expiry follow POB/KO/PD/001.01', () => {
  assert.strictEqual(sku.buildBatch({ prodDate: '2026-04-15', seq: 2, sku: 'A01' }), '0020426A01');
  assert.strictEqual(sku.buildBatch({ prodDate: '2026-11-03', seq: 11, sku: 'B24' }), '0111126B24');
  assert.strictEqual(sku.buildExp('2026-11-20', 36), '12-2029');   // +36 months +1 reserve
  assert.strictEqual(sku.buildExp('2026-01-01', 11), '01-2027');
  assert.strictEqual(sku.buildExp('2026-12-31', 24), '01-2029');
  assert.throws(() => sku.buildBatch({ prodDate: '2026-04-01', seq: 1, sku: 'A1' }));
  assert.throws(() => sku.buildExp('2026-04-01', 0));
  assert.strictEqual(sku.intToSku(sku.skuToInt('A99') + 1), 'B01');
  assert.strictEqual(sku.intToSku(sku.skuToInt('E72') + 1), 'E73');
});

test('seeded catalog gets SKU codes from the sheet mapping', async () => {
  const a = await login('admin', 'admin123');
  const p = (await a('/api/products?q=M141')).data[0];
  assert.strictEqual((await a('/api/products/' + p.id)).data.sku_code, 'B24');
});

test('batch plan suggests sequence and builds batch/exp; desainer allowed, user not', async () => {
  const d = await login('desainer');
  const u = await login('user');
  const p = (await d('/api/products?q=M141')).data[0];
  const v = (await d('/api/products/' + p.id)).data.variants[0];
  const plan = (await d(`/api/variants/${v.id}/batch-plan?prod_date=2026-11-20&shelf_months=36`)).data;
  assert.strictEqual(plan.batch, '0011126B24');
  assert.strictEqual(plan.exp, '12-2029');
  assert.strictEqual(plan.sku_code, 'B24');
  assert.strictEqual((await d(`/api/variants/${v.id}/batch-plan?prod_date=2026-11-20&shelf_months=36&seq=4`)).data.batch, '0041126B24');
  assert.strictEqual((await u(`/api/variants/${v.id}/batch-plan?prod_date=2026-11-20`)).status, 403);
  const manual = await d(`/api/variants/${v.id}/generate`, { mode: 'manual', batch: 'X', exp: 'Y' });
  assert.strictEqual(manual.status, 403);
});

test('new product gets next product code + SKU automatically and is queued for the sheet', async () => {
  const a = await login('admin', 'admin123');
  const brand = (await a('/api/brands')).data.find(b => b.name === 'Maskit');
  const next = (await a('/api/products/next-codes?brand_id=' + brand.id)).data;
  assert.match(next.code, /^M\d{3}$/);
  assert.match(next.sku_code, /^[A-Z]\d{2}$/);
  const r = await a('/api/products', { brand_id: brand.id, name: 'Produk Uji POB', volume: '100 mL',
    variants: [{ drive_link: 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUv/view', name: 'Label 100mL - 8 x 5 cm' }] });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.code, next.code);
  assert.strictEqual(r.data.sku_code, next.sku_code);
  const s = (await a('/api/settings/sheet')).data;
  assert.deepStrictEqual(s.outbox.map(o => o.action).sort(), ['appendProduct', 'appendSku']);
  assert.strictEqual(s.outbox.find(o => o.action === 'appendProduct').payload.tab, 'Maskit');
  // codes continue after the one just used
  assert.notStrictEqual((await a('/api/products/next-codes?brand_id=' + brand.id)).data.code, next.code);
});

test('print quality guard: images and page boxes stay byte-identical, tampering is rejected', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 150]);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMAAAA0aAQHx7vVpAAAAAElFTkSuQmCC', 'base64');
  page.drawImage(await doc.embedPng(png), { x: 10, y: 60, width: 80, height: 80 });
  const courier = await doc.embedFont(StandardFonts.CourierBold);
  page.drawText('BN.102603B24', { x: 10, y: 30, size: 8, font: courier });
  page.drawText('EXP.10-2029', { x: 10, y: 20, size: 8, font: courier });
  const src = Buffer.from(await doc.save());
  const out = await replaceBatchExp(src, { batch: '112601B24', exp: '12-2029' });
  assert.strictEqual(out.quality.identical, true);
  assert.strictEqual(out.quality.images, 1);
  // a downscaled copy must be detected
  const bad = await PDFDocument.load(out.pdf);
  bad.getPages()[0].setMediaBox(0, 0, 100, 75);
  await assert.rejects(verifyPrintQuality(src, Buffer.from(await bad.save())), e => e.code === 'QUALITY');
});

test('desainer and manager can manage the catalog; regular user cannot', async () => {
  const brand = (await (await login('admin', 'admin123'))('/api/brands')).data.find(b => b.name === 'Wonderpaw');
  const body = name => ({ brand_id: brand.id, name, variants: [{ drive_link: 'https://drive.google.com/file/d/1ZyXwVuTsRqPoNmLkJiHgFe/view', name: 'Label - 10 x 5 cm' }] });
  for (const who of ['desainer', 'manager']) {
    const c = await login(who);
    const r = await c('/api/products', body('Produk Uji ' + who));
    assert.strictEqual(r.status, 200, who);
    assert.match(r.data.code, /^W\d{3}$/);
    assert.strictEqual((await c('/api/products/' + r.data.id, { name: 'Produk Uji ' + who + ' (edit)' }, 'PUT')).status, 200);
    assert.strictEqual((await c('/api/products/next-codes?brand_id=' + brand.id)).status, 200);
  }
  const u = await login('user');
  assert.strictEqual((await u('/api/products', body('Tidak boleh'))).status, 403);
  assert.strictEqual((await u('/api/sync', {})).status, 403);
});

test('search tolerates Indonesian spelling and typos (deterjen → Detergent)', async () => {
  const u = await login('user');
  const hits = async q => (await u('/api/products?limit=20&q=' + encodeURIComponent(q))).data.map(p => p.name.toLowerCase());
  assert.ok((await hits('deterjen')).some(n => n.includes('detergent')));
  assert.ok((await hits('sampo')).some(n => n.includes('shampoo')));
  assert.ok((await hits('sunskrin')).some(n => n.includes('sunscreen')));
  assert.strictEqual((await u('/api/products?q=M141')).data[0].code, 'M141');
  const s = (await u('/api/products/suggest?q=deterjen')).data;
  assert.strictEqual(s.did_you_mean, 'detergent');
  assert.ok(s.items.length > 0 && s.items.length <= 8);
});

test('generator suggests shelf-life category; choice is remembered per product', async () => {
  const d = await login('desainer');
  const ids = async q => { const p = (await d('/api/products?q=' + q)).data[0]; return (await d('/api/products/' + p.id)).data.variants[0].id; };
  const plan = async (v, extra = '') => (await d(`/api/variants/${v}/batch-plan?prod_date=2026-11-20${extra}`)).data;
  const wonderShampoo = await plan(await ids('W067'));
  assert.strictEqual(wonderShampoo.category, 'kosmetik_hewan');
  assert.strictEqual(wonderShampoo.shelf_months, 36);
  const syrup = await plan(await ids('T022'));
  assert.strictEqual(syrup.category, 'md_cair');
  assert.strictEqual(syrup.shelf_months, 24);
  assert.strictEqual(syrup.exp, '12-2028');
  const chosen = await plan(await ids('T022'), '&shelf_category=hewan_cair');
  assert.strictEqual(chosen.shelf_months, 12);
  assert.strictEqual(chosen.category_source, 'chosen');
  assert.strictEqual(syrup.categories.length, 15);
});

test('design team edits item details, vendor note and final link without touching the catalog', async () => {
  const u = await login('user');
  const prod = (await u('/api/products?q=M141')).data[0];
  const v = (await u('/api/products/' + prod.id)).data.variants[0];
  const r = (await u('/api/requests', { request_date: '2026-11-24', items: [{ variant_id: v.id, qty: 100, supplier: 'PWD' }] })).data;
  const it = r.items[0];
  const d = await login('desainer');
  assert.strictEqual((await u(`/api/request-items/${it.id}/design`, { vendor_note: 'x' }, 'PUT')).status, 403);
  assert.strictEqual((await d(`/api/request-items/${it.id}/design`, { final_link: 'bukan-link' }, 'PUT')).status, 400);
  const ok = await d(`/api/request-items/${it.id}/design`, { dimension: '9 x 7 cm', vendor_note: 'Bahan vinyl glossy, kiss-cut',
    final_link: 'https://drive.google.com/file/d/1FinalFileAbcdefghij/view' }, 'PUT');
  assert.strictEqual(ok.status, 200);
  const m = await login('manager');
  assert.strictEqual((await m(`/api/request-items/${it.id}/design`, { volume: '250 mL' }, 'PUT')).status, 200);
  const after = (await d('/api/requests/' + r.id)).data.items[0];
  assert.strictEqual(after.dimension, '9 x 7 cm');
  assert.strictEqual(after.orig_dimension, v.dimension);
  assert.strictEqual(after.vendor_note, 'Bahan vinyl glossy, kiss-cut');
  assert.strictEqual(after.volume, '250 mL');
  // catalog untouched
  assert.strictEqual((await u('/api/products/' + prod.id)).data.variants[0].dimension, v.dimension);
  // PR carries the note and the replacement link
  await prep(r.id);
  for (const who of ['desainer', 'purchasing']) await (await login(who))(`/api/requests/${r.id}/approve`, { decision: 'approved', signature: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==' });
  const a = await login('admin', 'admin123');
  const pr = (await a(`/api/requests/${r.id}/purchase-requests`, { supplier: 'PWD' })).data;
  assert.strictEqual(pr.items[0].vendor_note, 'Bahan vinyl glossy, kiss-cut');
  assert.strictEqual(pr.items[0].final_link, 'https://drive.google.com/file/d/1FinalFileAbcdefghij/view');
});

test('R&D role: batch history page data + Excel export; generator shows production-sequence history', async () => {
  const a = await login('admin', 'admin123');
  const created = await a('/api/users', { username: 'rnd1', name: 'Tim R&D', role: 'rnd', division: 'R&D', password: 'rahasia123' });
  assert.strictEqual(created.status, 200);
  const r = await login('rnd1', 'rahasia123');
  const rows = (await r('/api/batch-data')).data;
  assert.ok(Array.isArray(rows));
  const res = await fetch(base + '/api/batch-data/export?archive=0', { headers: { cookie: (await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'rnd1', password: 'rahasia123' }) })).headers.get('set-cookie').split(';')[0] } });
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /spreadsheetml/);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.strictEqual(buf.slice(0, 2).toString(), 'PK');
  assert.ok(buf.includes(Buffer.from('xl/worksheets/sheet1.xml')));
  // regular users cannot download it
  assert.strictEqual((await (await login('user'))('/api/batch-data')).status, 403);
  // batch plan carries last-sequence info
  const d = await login('desainer');
  const p = (await d('/api/products?q=M141')).data[0];
  const v = (await d('/api/products/' + p.id)).data.variants[0];
  const plan = (await d(`/api/variants/${v.id}/batch-plan?prod_date=2026-12-01`)).data;
  assert.ok(Array.isArray(plan.history));
  assert.strictEqual(plan.year, '2026');
  assert.ok('year_last' in plan);
  // sequence is per product and continues through the year: generating once makes the next suggestion 02
  assert.strictEqual(plan.seq, 1);
});

test('production sequence continues per product through the year and restarts in a new year', async () => {
  const { db } = require('../src/db');
  const ins = db.prepare('INSERT INTO batch_records(batch, exp, sku_code, prod_month, seq, prod_date, shelf_months) VALUES(?,?,?,?,?,?,?)');
  ins.run('032603Z99', '04-2029', 'Z99', '2026-03', 3, '2026-03-10', 36);
  ins.run('062601Z98', '07-2029', 'Z98', '2026-06', 1, '2026-06-10', 36); // other product does not count
  assert.strictEqual((await sku.nextSeq('2026-12-01', 'Z99')).seq, 4);
  assert.strictEqual((await sku.nextSeq('2026-03-20', 'Z99')).seq, 4);
  assert.strictEqual((await sku.nextSeq('2027-01-05', 'Z99')).seq, 1);
  assert.strictEqual((await sku.nextSeq('2026-12-01', 'Z98')).seq, 2);
  assert.strictEqual((await sku.nextSeq('2026-12-01', 'Z97')).seq, 1);
});

test('new batch format NNN MM YY SKU; old 9-character numbers are still read', () => {
  assert.strictEqual(sku.buildBatch({ prodDate: '2026-11-03', seq: 125, sku: 'A28' }), '1251126A28');
  assert.throws(() => sku.buildBatch({ prodDate: '2026-11-03', seq: 1000, sku: 'A28' }));
  const t = sku.parseBatchTokens('BN.0011126A28 EXP.12-2029 · BN: 112602C91');
  assert.deepStrictEqual(t.map(x => [x.batch, x.prod_month, x.seq, x.sku, x.format]),
    [['0011126A28', '2026-11', 1, 'A28', 'baru'], ['112602C91', '2026-11', 2, 'C91', 'lama']]);
});

test('items without a catalog PDF can be marked "without batch"; approval waits until every item is processed', async () => {
  const u = await login('user');
  const r = (await u('/api/requests', { request_date: '2026-12-01', items: [
    { manual: true, manual_confirmed: true, brand: 'Maskit', product_name: 'Sticker Uji Tanpa Batch', package_type: 'box', qty: 100, supplier: 'Lainnya', supplier_other: 'Vendor X' },
  ] })).data;
  const d = await login('desainer');
  const SIGN = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  assert.strictEqual((await d(`/api/requests/${r.id}/approve`, { decision: 'approved', signature: SIGN })).status, 400);
  assert.strictEqual((await u(`/api/request-items/${r.items[0].id}/batch-mode`, { mode: 'none' }, 'PUT')).status, 403);
  assert.strictEqual((await d(`/api/request-items/${r.items[0].id}/batch-mode`, { mode: 'none' }, 'PUT')).status, 200);
  const it = (await d('/api/requests/' + r.id)).data.items[0];
  assert.strictEqual(it.batch_mode, 'none');
  assert.strictEqual(it.design_ready, true);
  assert.strictEqual((await d(`/api/requests/${r.id}/approve`, { decision: 'approved', signature: SIGN })).status, 200);
});

test('design team splits one request item into several batches (own number, qty and print file each)', async () => {
  const { PDFDocument, StandardFonts } = require('pdf-lib');
  // a cached source PDF so the test does not need Google Drive
  const u = await login('user');
  const prod = (await u('/api/products?q=M141')).data[0];
  const v = (await u('/api/products/' + prod.id)).data.variants[0];
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 120]);
  const f = await doc.embedFont(StandardFonts.CourierBold);
  page.drawText('BN.102603B24', { x: 10, y: 30, size: 8, font: f });
  page.drawText('EXP.10-2029', { x: 10, y: 20, size: 8, font: f });
  fs.mkdirSync(path.join(process.env.DATA_DIR, 'sources'), { recursive: true });
  fs.writeFileSync(path.join(process.env.DATA_DIR, 'sources', v.drive_file_id + '.pdf'), Buffer.from(await doc.save()));

  const r = (await u('/api/requests', { request_date: '2026-12-02', items: [{ variant_id: v.id, qty: 10000, supplier: 'PWD' }] })).data;
  const itemId = r.items[0].id;
  const d = await login('desainer');
  const base = { request_item_id: itemId, shelf_months: 36, sku_code: 'B24' };
  // totals must match the requested qty, and every batch needs its own sequence
  const bad1 = await d(`/api/variants/${v.id}/generate`, { ...base, parts: [{ qty: 6000, prod_date: '2026-12-02', seq: 501 }, { qty: 3000, prod_date: '2026-12-02', seq: 502 }] });
  assert.strictEqual(bad1.status, 400);
  assert.match(bad1.data.error, /belum sama/);
  const bad2 = await d(`/api/variants/${v.id}/generate`, { ...base, parts: [{ qty: 5000, prod_date: '2026-12-02', seq: 501 }, { qty: 5000, prod_date: '2026-12-02', seq: 501 }] });
  assert.strictEqual(bad2.status, 400);
  // 10.000 pcs → 3 batches
  const ok = await d(`/api/variants/${v.id}/generate`, { ...base, parts: [
    { qty: 4000, prod_date: '2026-12-02', seq: 501 }, { qty: 4000, prod_date: '2026-12-02', seq: 502 }, { qty: 2000, prod_date: '2027-01-05', seq: 1 },
  ] });
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.data));
  assert.deepStrictEqual(ok.data.parts.map(x => [x.batch, x.exp, x.qty]),
    [['5011226B24', '01-2030', 4000], ['5021226B24', '01-2030', 4000], ['0010127B24', '02-2030', 2000]]);
  const it = (await d('/api/requests/' + r.id)).data.items[0];
  assert.strictEqual(it.batches.length, 3);
  assert.strictEqual(it.batch_parts, 3);
  assert.strictEqual(it.design_ready, true);
  assert.ok(it.batches.every(b => b.uuid));
  // every print file carries its own batch number
  const { detect } = require('../src/batchReplace');
  for (const b of it.batches) {
    const pdf = fs.readFileSync(path.join(process.env.DATA_DIR, 'generated', b.uuid + '.pdf'));
    assert.ok((await detect(pdf)).some(x => x.value === b.batch));
  }
  // next suggestion for this product continues after 502 in 2026
  assert.strictEqual((await sku.nextSeq('2026-12-20', 'B24')).seq, 503);
  // R&D export lists one row per batch
  const a = await login('admin', 'admin123');
  const rows = (await a('/api/batch-data')).data.filter(x => x.number === r.number);
  assert.deepStrictEqual(rows.map(x => [x.batch_number, x.qty, x.part_label]), [['5011226B24', 4000, '1/3'], ['5021226B24', 4000, '2/3'], ['0010127B24', 2000, '3/3']]);
});
