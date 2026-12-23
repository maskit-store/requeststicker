// Refresh seed/master-sheet.json from the two Google Sheets: node scripts/snapshot-master.js
process.env.DATA_DIR = process.env.DATA_DIR || require('os').tmpdir() + '/rs-snapshot';
const fs = require('fs');
const { fetchMaster, SNAPSHOT } = require('../src/masterSheet');
fetchMaster().then(m => { fs.writeFileSync(SNAPSHOT, JSON.stringify(m)); console.log(`${m.rows.length} baris master → ${SNAPSHOT}`); })
  .catch(e => { console.error(e.message); process.exit(1); });
