// Reference ("file contoh") for the batch / expiry generator, per product.
// For products listed in seed/generator-templates.json the generator always starts from the sample PDF
// (gen_source_id) so BN/EXP stays exactly where the sample has it. When the sample carries BN/EXP as
// outlines, gen_template holds the area of those outlines (see replaceOutlinedBatchExp).
const fs = require('fs');
const path = require('path');
const { db, tx } = require('./db');
const FILE = path.join(__dirname, '..', 'seed', 'generator-templates.json');

function applyTemplates() {
  if (!fs.existsSync(FILE)) return 0;
  const map = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  let n = 0;
  tx(() => {
    for (const [code, t] of Object.entries(map)) {
      if (code.startsWith('_') || !t.source) continue;
      const vs = db.prepare(`SELECT v.id, v.dimension, v.gen_source_manual FROM variants v JOIN products p ON p.id = v.product_id
        WHERE p.active = 1 AND v.active = 1 AND (p.code = ? OR p.master_code = ?) AND v.package_type = 'sticker'`).all(code, code);
      const pick = vs.length > 1 && t.dimension ? vs.filter(v => v.dimension === t.dimension) : vs;
      for (const v of pick) {
        if (v.gen_source_manual) continue;
        n += Number(db.prepare('UPDATE variants SET gen_source_id = ?, gen_template = ? WHERE id = ?')
          .run(t.source, t.outline ? JSON.stringify(t.outline) : '', v.id).changes || 0);
      }
    }
  });
  return n;
}
module.exports = { applyTemplates };
