const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'stiker-pr-test-'));
const app = require('../server');
const { classifyPackaging } = require('../src/catalogParser');

const SIG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
let server, base;
test.before(() => new Promise(r => { server = app.listen(0, () => { base = `http://localhost:${server.address().port}`; r(); }); }));
test.after(() => server.close());

async function login(username, password = 'ganti123') {
  const res = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
  const cookie = res.headers.get('set-cookie').split(';')[0];
  return async (p, body, method) => {
    const r = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { cookie, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const type = r.headers.get('content-type') || '';
    return { status: r.status, data: type.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  };
}

// Design team must process every item (batch number, or printed without batch) before ACC.
async function prep(id) {
  const a = await login('admin', 'admin123');
  const r = (await a('/api/requests/' + id)).data;
  for (const it of r.items) await a('/api/request-items/' + it.id, { batch_number: '0011226A01', exp_code: '01-2030' }, 'PUT');
}

test('packaging type is recognised from the file / folder names', () => {
  const cases = [
    ['M141. Perfumed shampoo - baccarat - 8,5 x 7 cm.pdf', [], 'sticker'],
    ["D001. Dotty's Lab - ROBOT VACUUM 250mL - 15x10cm (LABEL).pdf", [], 'sticker'],
    ['M185-10x5cm - Lebel 2liter Baby Softener Maskit', ['Lebel Pouch 2 Liter'], 'sticker'],
    ['I001. Indogredient - Minuman Serbuk 1Kg - 20x30cm (POUCH).pdf', [], 'flexible'],
    ['M227. MASKIT - CALCARE 20g - 9x14cm (SACHET).pdf', [], 'flexible'],
    ['(Layout 10x12cm) - Baby Laundry Detergent 20mL SACHET 12x4cm (Three Side Seal).pdf', [], 'flexible'],
    ['T009. FIX_KEMASAN TWINBI Burnas Bumbu Rasa Sayur Asem.pdf', [], 'flexible'],
    ['T061. Nastan Bumbu Rasa Ayam & Telur Asin - 14x23cm.pdf', [], 'flexible'],
    ['M227. MASKIT - CALCARE 20g - 7,5x4x14cm (BOX).pdf', [], 'box'],
    ['6.2x4.3cm - (Final Rev) Skin Renewal Serum Concentrate.pdf', ['Stiker untuk Box'], 'sticker'],
    ['Brocure Suntikan Cetak.pdf', [], 'other'],
  ];
  for (const [file, sub, want] of cases) assert.strictEqual(classifyPackaging(file, sub), want, file);
});

test('catalog can be filtered by packaging type; admin override survives', async () => {
  const u = await login('user');
  const flex = (await u('/api/products?package_type=flexible&limit=500')).data;
  assert.ok(flex.length > 10);
  assert.ok(flex.every(p => p.package_types.split(',').includes('flexible')));
  const admin = await login('admin', 'admin123');
  const p = (await u('/api/products/' + (await u('/api/products?q=M141')).data[0].id)).data;
  assert.strictEqual(p.variants[0].package_type, 'sticker');
  await admin('/api/variants/' + p.variants[0].id, { package_type: 'flexible' }, 'PUT');
  const p2 = (await u('/api/products/' + p.id)).data;
  assert.strictEqual(p2.variants[0].package_type, 'flexible');
  assert.strictEqual(p2.variants[0].package_type_manual, 1);
  await admin('/api/variants/' + p.variants[0].id, { package_type: 'sticker' }, 'PUT');
});

test('purchase request: only after approval, numbered, formal PDF', async () => {
  const u = await login('user');
  const flexProd = (await u('/api/products?package_type=flexible&q=Nastan')).data[0];
  const fv = (await u('/api/products/' + flexProd.id)).data.variants.find(v => v.package_type === 'flexible');
  const r = (await u('/api/requests', { request_date: '2026-11-23', needed_date: '2026-12-01', items: [
    { variant_id: fv.id, qty: 5000, supplier: 'Juke Sachet & Pouch' },
  ] })).data;
  assert.strictEqual(r.items[0].package_type, 'flexible');

  const admin = await login('admin', 'admin123');
  const early = await admin(`/api/requests/${r.id}/purchase-requests`, { supplier: 'Juke Sachet & Pouch' });
  assert.strictEqual(early.status, 400);
  assert.strictEqual((await u(`/api/requests/${r.id}/purchase-requests`, { supplier: 'Juke Sachet & Pouch' })).status, 403);

  await prep(r.id);

  for (const who of ['desainer', 'purchasing']) await (await login(who))(`/api/requests/${r.id}/approve`, { decision: 'approved', signature: SIG });

  const draft = (await admin(`/api/requests/${r.id}/purchase-requests/draft?supplier=${encodeURIComponent('Juke Sachet & Pouch')}`)).data;
  assert.strictEqual(draft.vendor.name, 'Juke Sachet & Pouch');
  assert.strictEqual(draft.delivery_date, '2026-12-01');
  const pr = (await admin(`/api/requests/${r.id}/purchase-requests`, {
    supplier: 'Juke Sachet & Pouch', vendor_contact: 'Ibu Rina', vendor_address: 'Bekasi', pr_date: '2026-11-23',
    items: [{ id: draft.items[0].id, qty: 4500, unit: 'pcs', unit_price: '1250' }],
  })).data;
  assert.strictEqual(pr.number, 'PR/SKI/2026/11/0001');
  assert.strictEqual(pr.items[0].qty, 4500);
  assert.strictEqual(pr.items[0].unit_price, undefined, 'harga tidak disimpan / dicetak');
  assert.strictEqual(draft.delivery_address, 'Jl. Raya Pasir Putih No. 147, Sawangan, Depok');
  const pdf = await admin(pr.pdf_url);
  assert.strictEqual(pdf.status, 200);
  assert.strictEqual(pdf.data.slice(0, 5).toString(), '%PDF-');

  // vendor details are remembered for the next PR
  const again = (await admin(`/api/requests/${r.id}/purchase-requests/draft?supplier=${encodeURIComponent('Juke Sachet & Pouch')}`)).data;
  assert.strictEqual(again.vendor.contact_person, 'Ibu Rina');
  // the same design cannot be put in a second Purchase Request
  const second = await (await login('purchasing'))(`/api/requests/${r.id}/purchase-requests`, { supplier: 'Juke Sachet & Pouch', pr_date: '2026-11-24' });
  assert.strictEqual(second.status, 400);
  const detail = (await admin(`/api/requests/${r.id}`)).data;
  assert.strictEqual(detail.purchase_requests.length, 1);
  assert.strictEqual(detail.items[0].pr_number, 'PR/SKI/2026/11/0001');
});

test('one Purchase Request per vendor combines designs from several requests', async () => {
  const pur = await login('purchasing');
  const admin = await login('admin', 'admin123');
  const mk = async (who, code, qty) => {
    const c = await login(who);
    const p = (await c('/api/products?q=' + code)).data[0];
    const v = (await c('/api/products/' + p.id)).data.variants[0];
    const r = (await c('/api/requests', { request_date: '2026-12-10', needed_date: '2026-12-20', items: [{ variant_id: v.id, qty, supplier: 'Kame' }], confirm_duplicates: true })).data;
    await prep(r.id);
    for (const w of ['desainer', 'purchasing']) await (await login(w))(`/api/requests/${r.id}/approve`, { decision: 'approved', signature: SIG });
    return r;
  };
  const r1 = await mk('user', 'M141', 1000);
  const r2 = await mk('desainer', 'W057', 500);
  const pending = (await pur('/api/purchase-requests/pending?supplier=Kame')).data;
  const kame = pending.groups.find(g => g.supplier === 'Kame');
  const ids = kame.items.filter(i => [r1.id, r2.id].includes(i.request_id)).map(i => i.id);
  assert.strictEqual(ids.length, 2);
  const pr = (await pur('/api/purchase-requests', { supplier: 'Kame', item_ids: ids, vendor_contact: 'Ibu Sari', pr_date: '2026-12-11' })).data;
  assert.strictEqual(pr.items.length, 2);
  assert.deepStrictEqual(new Set(pr.items.map(i => i.request_number)), new Set([r1.number, r2.number]));
  // both requests are now "Naik Cetak" and the items are no longer pending
  for (const r of [r1, r2]) assert.strictEqual((await admin('/api/requests/' + r.id)).data.status, 'sent');
  const after = (await pur('/api/purchase-requests/pending?supplier=Kame')).data.groups.flatMap(g => g.items).map(i => i.id);
  assert.ok(!after.some(id => ids.includes(id)));
  const list = (await pur('/api/purchase-requests')).data.find(x => x.id === pr.id);
  assert.strictEqual(list.item_count, 2);
  assert.match(list.request_numbers, new RegExp(r2.number));
  const pdf = await pur(pr.pdf_url);
  assert.strictEqual(pdf.status, 200);
  // deleting the PR frees the designs again
  assert.strictEqual((await pur('/api/purchase-requests/' + pr.id, null, 'DELETE')).status, 200);
  const again = (await pur('/api/purchase-requests/pending?supplier=Kame')).data.groups.flatMap(g => g.items).map(i => i.id);
  assert.ok(ids.every(id => again.includes(id)));
});

test('designs can be edited, deleted or rejected one by one', async () => {
  const u = await login('user');
  const prod = async code => { const p = (await u('/api/products?q=' + code)).data[0]; return (await u('/api/products/' + p.id)).data.variants[0]; };
  const r = (await u('/api/requests', { request_date: '2026-12-12', items: [
    { variant_id: (await prod('M141')).id, qty: 100, supplier: 'PWD' },
    { variant_id: (await prod('W057')).id, qty: 200, supplier: 'Kame' },
    { variant_id: (await prod('D001')).id, qty: 300, supplier: 'Kame' },
  ], confirm_duplicates: true })).data;
  const [a, b, c] = r.items;
  // requester edits and deletes one design before any ACC
  assert.strictEqual((await u(`/api/request-items/${a.id}/edit`, { qty: 150, notes: 'revisi' }, 'PUT')).status, 200);
  assert.strictEqual((await u(`/api/request-items/${c.id}`, null, 'DELETE')).status, 200);
  let d = (await u('/api/requests/' + r.id)).data;
  assert.strictEqual(d.items.length, 2);
  assert.strictEqual(d.items.find(i => i.id === a.id).qty, 150);
  // design team rejects one design only
  const des = await login('desainer');
  assert.strictEqual((await des(`/api/request-items/${b.id}/reject`, {}, 'POST')).status, 400, 'reason required');
  assert.strictEqual((await des(`/api/request-items/${b.id}/reject`, { note: 'File lama, tunggu revisi' }, 'POST')).status, 200);
  d = (await u('/api/requests/' + r.id)).data;
  assert.strictEqual(d.status, 'pending', 'other designs continue');
  assert.strictEqual(d.items.find(i => i.id === b.id).item_status, 'rejected');
  // rejected designs do not block ACC and are left out of the PR
  await prep(r.id);
  for (const w of ['desainer', 'purchasing']) assert.strictEqual((await (await login(w))(`/api/requests/${r.id}/approve`, { decision: 'approved', signature: SIG })).status, 200);
  const pend = (await (await login('purchasing'))('/api/purchase-requests/pending')).data.groups.flatMap(g => g.items).map(i => i.id);
  assert.ok(pend.includes(a.id) && !pend.includes(b.id));
  // after ACC the requester can no longer change it alone
  assert.strictEqual((await u(`/api/request-items/${a.id}/edit`, { qty: 10 }, 'PUT')).status, 403);
  // purchasing may still adjust a quantity
  assert.strictEqual((await (await login('purchasing'))(`/api/request-items/${a.id}/edit`, { qty: 120 }, 'PUT')).status, 200);
  // rejecting the last active design rejects the request
  const r2 = (await u('/api/requests', { request_date: '2026-12-12', items: [{ variant_id: (await prod('M141')).id, qty: 10, supplier: 'PWD' }], confirm_duplicates: true })).data;
  await des(`/api/request-items/${r2.items[0].id}/reject`, { note: 'Tidak perlu' }, 'POST');
  assert.strictEqual((await u('/api/requests/' + r2.id)).data.status, 'rejected');
  // the requester fixes it → back to pending
  assert.strictEqual((await u(`/api/request-items/${r2.items[0].id}/edit`, { qty: 20 }, 'PUT')).status, 200);
  d = (await u('/api/requests/' + r2.id)).data;
  assert.strictEqual(d.status, 'pending');
  assert.strictEqual(d.items[0].item_status, '');
});

test('company letterhead settings', async () => {
  const admin = await login('admin', 'admin123');
  const c = (await admin('/api/settings/company')).data;
  assert.strictEqual(c.company_name, 'PT SAINSGO KARYA INDONESIA');
  assert.strictEqual(c.company_email, 'admin@sainsgo.com');
  assert.strictEqual(c.pr_city, 'Depok');
  assert.ok(c.logo_is_default && c.company_logo.startsWith('data:image/png;base64,'), 'logo Sainsgo bawaan');
  const bad = await admin('/api/settings/company', { company_logo: 'data:text/html;base64,AAAA' }, 'PUT');
  assert.strictEqual(bad.status, 400);
  const ok = (await admin('/api/settings/company', { company_address: 'Jakarta', company_logo: SIG }, 'PUT')).data;
  assert.strictEqual(ok.company_address, 'Jakarta');
  assert.strictEqual((await (await login('user'))('/api/settings/company', { company_name: 'X' }, 'PUT')).status, 403);
});
