// Lightweight speed-ups without extra dependencies:
//  - compression(): gzip JSON / HTML / text responses larger than 1 KB when the browser accepts it
//  - staticCache(dir): serves app.js / app.css / index.html pre-gzipped from memory, with ETag revalidation
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const COMPRESSIBLE = /^(application\/json|text\/|application\/javascript|image\/svg\+xml)/;

function compression() {
  return (req, res, next) => {
    if (!/\bgzip\b/.test(req.headers['accept-encoding'] || '')) return next();
    const send = res.send.bind(res);
    res.send = body => {
      const type = String(res.get('Content-Type') || '');
      if (res.get('Content-Encoding') || !COMPRESSIBLE.test(type) || body == null) return send(body);
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
      if (buf.length < 1024) return send(body);
      const gz = zlib.gzipSync(buf, { level: 6 });
      res.set('Content-Encoding', 'gzip');
      res.set('Vary', 'Accept-Encoding');
      res.removeHeader('Content-Length');
      return send(gz);
    };
    next();
  };
}

const TYPES = { '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8' };
function staticCache(dir) {
  const cache = new Map(); // file -> { mtime, raw, gz, etag }
  const load = file => {
    const st = fs.statSync(file);
    const hit = cache.get(file);
    if (hit && hit.mtime === st.mtimeMs) return hit;
    const raw = fs.readFileSync(file);
    const entry = { mtime: st.mtimeMs, raw, gz: zlib.gzipSync(raw, { level: 9 }), etag: `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"` };
    cache.set(file, entry);
    return entry;
  };
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const rel = req.path === '/' ? '/index.html' : req.path;
    const ext = path.extname(rel);
    if (!TYPES[ext] || rel.includes('..')) return next();
    const file = path.join(dir, rel);
    let e;
    try { e = load(file); } catch { return next(); }
    res.set('Content-Type', TYPES[ext]);
    res.set('ETag', e.etag);
    res.set('Vary', 'Accept-Encoding');
    // the app shell must always be revalidated so an update is picked up right away (304 when unchanged)
    res.set('Cache-Control', 'no-cache');
    if (req.headers['if-none-match'] === e.etag) return res.status(304).end();
    if (/\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
      res.set('Content-Encoding', 'gzip');
      return res.end(req.method === 'HEAD' ? undefined : e.gz);
    }
    return res.end(req.method === 'HEAD' ? undefined : e.raw);
  };
}

module.exports = { compression, staticCache };
