const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'stiker-master-'));
const { PDFDocument } = require('pdf-lib');
const { buildMaster, normSize, displayName } = require('../src/masterSheet');
const { replaceOutlinedBatchExp, detect } = require('../src/batchReplace');

test('master rows are read from both sheets by header name', () => {
  const num = [{ title: '1. MASKIT & MAMA EXPERT', rows: [
    ['coo'], ['NO', 'NUMERIK', 'NAMA PRODUK', 'ID PRODUK', 'BRAND', 'SIZE PRIMER', 'SIZE SEKUNDER', 'VOLUME', 'KATEGORI', 'PACKAGING'],
    ['1', 'M092', 'Maskit - Body Scrub Lemon', '', 'Maskit', '18 x 4,2cm', '-', '100ml', 'Baby & Kids Personal Care', 'Label'],
    ['2', 'M060', 'Maskit - Immune Booster Essential Oil (SUDAH TIDAK PRODUKSI)', '', 'Maskit', '16 x 6cm', '-', '10ml', 'PKRT Home Care', 'Label']] }];
  const ids = [{ title: '1. KOSMETIK', rows: [['KOSMETIK'], ['NO', 'ID PRODUK', 'NAMA PRODUK', 'NUMERIK'], ['57', '057', 'Maskit - Body Scrub Lemon', 'M092']] }];
  const rows = buildMaster(num, ids);
  const m092 = rows.find(r => r.code === 'M092');
  assert.strictEqual(m092.size_primary, '18 x 4,2 cm');
  assert.strictEqual(m092.size_secondary, '');
  assert.strictEqual(m092.id_produk, '057');
  assert.strictEqual(m092.category_group, 'KOSMETIK');
  assert.strictEqual(displayName(m092, 'Maskit'), 'Body Scrub Lemon 100mL');
  const m060 = rows.find(r => r.code === 'M060');
  assert.strictEqual(m060.note, 'Sudah Tidak Produksi');
  assert.ok(!/PRODUKSI/.test(m060.full_name));
  assert.strictEqual(normSize('⌀4,8cm'), '⌀ 4,8 cm');
});

test('outlined BN/EXP are replaced inside the template area only', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([510, 119]);
  // fake glyph outlines: line 1 (BN) at y=31, line 2 (EXP) at y=25, pitch 2.7pt; one shape outside the area
  for (let i = 0; i < 12; i++) page.drawRectangle({ x: 365 + i * 2.7, y: 31, width: 2, height: 2.7 });
  for (let i = 0; i < 11; i++) page.drawRectangle({ x: 368 + i * 2.7, y: 25, width: 2, height: 2.7 });
  page.drawRectangle({ x: 420, y: 25, width: 10, height: 10 });
  const src = Buffer.from(await doc.save());
  const r = await replaceOutlinedBatchExp(src, { batch: '0011226A74', exp: '01-2030' }, { area: [364, 22, 398, 35] });
  assert.deepStrictEqual(r.replaced.map(x => x.after), ['BN.0011226A74', 'EXP.01-2030']);
  const found = await detect(r.pdf);
  assert.deepStrictEqual(found.map(f => f.text), ['BN.0011226A74', 'EXP.01-2030']);
  assert.ok(Math.abs(found[0].size - 4.5) < 0.05, 'font size follows the glyph pitch');
  await assert.rejects(replaceOutlinedBatchExp(src, { batch: 'X1' }, { area: [0, 0, 5, 5] }), e => e.code === 'NOT_FOUND');
});
