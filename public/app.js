/* Sistem Request Cetak Sticker — single page app (no build step) */
'use strict';

// ---------------- utilities ----------------
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtNum = n => Number(n || 0).toLocaleString('id-ID');
const todayStr = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
function fmtDate(s, time = false) {
  if (!s) return '-';
  const d = new Date(s.length <= 10 ? s + 'T00:00:00' : s.replace(' ', 'T') + (/[zZ+]/.test(s.slice(10)) ? '' : 'Z'));
  if (isNaN(d)) return s;
  const o = { day: '2-digit', month: 'short', year: 'numeric' };
  if (time) Object.assign(o, { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleString('id-ID', o);
}
const thumbUrl = (id, sz = 600) => id ? `/api/thumb/${encodeURIComponent(id)}?sz=${sz}` : '';
// Thumbnails load only when they scroll into view (data-bg → background-image), so a long list of
// stickers does not fire dozens of image requests at once.
const bgThumb = (id, sz) => id ? `data-bg="${thumbUrl(id, sz)}"` : '';
const thumbIO = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
  for (const e of entries) if (e.isIntersecting) { const el = e.target; el.style.backgroundImage = `url('${el.dataset.bg}')`; el.removeAttribute('data-bg'); thumbIO.unobserve(el); }
}, { rootMargin: '300px' }) : null;
function watchThumbs(root = document) {
  for (const el of root.querySelectorAll('[data-bg]')) {
    if (thumbIO) thumbIO.observe(el); else { el.style.backgroundImage = `url('${el.dataset.bg}')`; el.removeAttribute('data-bg'); }
  }
}
new MutationObserver(muts => { for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1) { if (n.dataset && n.dataset.bg) watchThumbs(n.parentNode || document); else watchThumbs(n); } })
  .observe(document.documentElement, { childList: true, subtree: true });
const ICON = {
  ruler: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M3 17 17 3l4 4L7 21z"/><path d="m7 13 2 2m1-5 2 2m1-5 2 2"/></svg>',
  search: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  drive: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 3h8l6 10-4 7H6l-4-7z"/><path d="M8 3 14 13H2m20 0H10l-4 7"/></svg>',
  pdf: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/></svg>',
  logo: '<svg width="18" height="18" viewBox="0 0 24 24" fill="#fff"><path d="M5 4h10l4 4v12H5z"/><path d="M15 4v4h4" fill="#99f6e4"/></svg>',
};
const STATUS = {
  pending: 'Menunggu Persetujuan', approved: 'Disetujui', rejected: 'Ditolak', sent: 'Naik Cetak', done: 'Terkirim', cancelled: 'Dibatalkan',
};
const ROLE = { admin: 'Admin', user: 'User / Tim', manager_desain: 'Manager Desain', purchasing: 'Purchasing', desainer: 'Desainer', rnd: 'R&D' };
const BATCH_DATA_ROLES = ['admin', 'rnd', 'desainer', 'manager_desain', 'purchasing'];
const CATALOG_ROLES = ['admin', 'desainer', 'manager_desain'];
const APPROVERS = ['desainer', 'purchasing'];
const badge = s => `<span class="badge ${esc(s)}">${esc(STATUS[s] || s)}</span>`;
const UNDECIDED = 'Belum ditentukan';
const supOption = sp => (sp === UNDECIDED ? 'Belum tahu — biar Purchasing yang pilih' : sp);
const STICKER_SUPPLIERS = ['PWD', 'Kame'];
const suppliersFor = pkg => (pkg === 'sticker' ? STICKER_SUPPLIERS : state.suppliers);
const supHtml = sp => (sp === UNDECIDED ? '<span class="badge pending" title="Supplier akan dipilih tim Purchasing">Belum ditentukan · dipilih Purchasing</span>' : esc(sp));

// Progress: Diajukan → ACC Desainer → ACC Purchasing → Naik Cetak → Terkirim
function progressSteps(r) {
  const ap = r.approvals ? Object.fromEntries(r.approvals.map(a => [a.role, a]))
    : Object.fromEntries((r.approval_summary || '').split(',').filter(Boolean).map(x => { const [role, decision] = x.split(':'); return [role, { decision }]; }));
  const st = a => (a?.decision === 'approved' ? 'done' : a?.decision === 'rejected' ? 'fail' : '');
  const steps = [
    { label: 'Diajukan', state: 'done', date: r.created_at || r.request_date, who: r.requester_name },
    { label: 'ACC Desainer', state: st(ap.desainer), date: ap.desainer?.signed_at, who: ap.desainer?.user_name },
    { label: 'ACC Purchasing', state: st(ap.purchasing), date: ap.purchasing?.signed_at, who: ap.purchasing?.user_name },
    { label: 'Naik Cetak', state: r.printed_at || ['sent', 'done'].includes(r.status) ? 'done' : '', date: r.printed_at, who: r.printed_by },
    { label: 'Terkirim', state: r.delivered_at || r.status === 'done' ? 'done' : '', date: r.delivered_at, who: r.delivered_by },
  ];
  const blocked = ['cancelled', 'rejected'].includes(r.status);
  const i = steps.findIndex(x => !x.state);
  if (i >= 0 && !blocked) steps[i].state = 'current';
  if (blocked) steps.forEach(x => { if (!x.state) x.state = 'skip'; });
  return steps;
}
function progressText(r) {
  if (r.status === 'cancelled') return 'Dibatalkan';
  if (r.status === 'rejected') return 'Ditolak';
  if (r.status === 'done') return 'Terkirim';
  const cur = progressSteps(r).find(x => x.state === 'current');
  if (!cur) return STATUS[r.status] || r.status;
  return { 'ACC Desainer': 'Menunggu ACC Desainer', 'ACC Purchasing': 'Menunggu ACC Purchasing', 'Naik Cetak': 'Siap naik cetak', 'Terkirim': 'Sedang dicetak' }[cur.label] || cur.label;
}
const progressMini = r => `<div class="pmini"><span class="pm-dots">${progressSteps(r).map(x => `<span class="pm ${x.state}" title="${esc(x.label)}"></span>`).join('')}</span><span class="pm-l">${esc(progressText(r))}</span></div>`;
const progressFull = r => `<ol class="pfull">${progressSteps(r).map(x => `<li class="${x.state}"><span class="pf-dot">${x.state === 'done' ? '✓' : x.state === 'fail' ? '✕' : ''}</span>
  <span class="pf-t"><b>${esc(x.label)}</b>${x.date && x.state !== 'skip' ? `<small>${fmtDate(x.date, x.date.length > 10)}</small>` : ''}${x.who && x.state === 'done' ? `<small>${esc(x.who)}</small>` : ''}</span></li>`).join('')}</ol>`;
const PKG = { sticker: 'Sticker / Label', flexible: 'Flexible Packaging', box: 'Box / Karton', other: 'Lainnya' };
const PKG_SHORT = { sticker: 'Sticker', flexible: 'Flexible', box: 'Box', other: 'Lainnya' };
const pkgBadge = (t, short = false) => t ? `<span class="pkg ${esc(t)}" title="${esc(PKG[t] || t)}">${esc((short ? PKG_SHORT : PKG)[t] || t)}</span>` : '';

async function api(path, opts = {}) {
  const o = { method: 'GET', headers: {}, ...opts };
  if (o.body && !(o.body instanceof Blob) && typeof o.body !== 'string') { o.body = JSON.stringify(o.body); o.headers['Content-Type'] = 'application/json'; }
  const res = await fetch(path, o);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/login') { state.user = null; render(); }
  if (!res.ok) throw new Error(data.error || `Gagal (${res.status})`);
  return data;
}
let toastTimer;
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast show' + (err ? ' err' : '');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.className = 'toast'), 3800);
}
async function busy(btn, fn) {
  const html = btn.innerHTML; btn.disabled = true; btn.innerHTML = '<span class="spin"></span> ' + html;
  try { return await fn(); } catch (e) { toast(e.message, true); } finally { btn.disabled = false; btn.innerHTML = html; }
}
function modal(title, body, { wide = false, foot = '' } = {}) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
    <div class="modal-head"><h2>${title}</h2><button class="btn ghost sm" data-close aria-label="Tutup">✕</button></div>
    <div class="modal-body">${body}</div>${foot ? `<div class="modal-foot">${foot}</div>` : ''}</div>`;
  const close = () => { bg.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = e => { if (e.key === 'Escape' && [...document.querySelectorAll('.modal-bg')].pop() === bg) { e.stopImmediatePropagation(); close(); } };
  bg.addEventListener('click', e => { if (e.target === bg || e.target.closest('[data-close]')) close(); });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(bg);
  return { el: bg, close };
}
function lightbox(fileId, caption = '') {
  modal(esc(caption || 'Pratinjau sticker'), `<div class="lightbox"><img src="${thumbUrl(fileId, 1600)}" alt="${esc(caption)}"></div>
    <div class="row"><a class="btn sm" target="_blank" rel="noopener" href="https://drive.google.com/file/d/${esc(fileId)}/view">${ICON.drive} Buka di Google Drive</a></div>`, { wide: true });
}
document.addEventListener('click', e => {
  const z = e.target.closest('[data-zoom]');
  if (z) { e.preventDefault(); e.stopPropagation(); lightbox(z.dataset.zoom, z.dataset.caption); }
});

// signature pad
function signaturePad(canvas) {
  const ctx = canvas.getContext('2d');
  let drawing = false, dirty = false, last = null;
  const fit = () => {
    const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    canvas.width = r.width * dpr; canvas.height = r.height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#0b1f4d';
  };
  fit();
  const pos = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  canvas.addEventListener('pointerdown', e => { drawing = true; last = pos(e); canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', e => {
    if (!drawing) return;
    const p = pos(e);
    ctx.beginPath(); ctx.moveTo(...last); ctx.lineTo(...p); ctx.stroke();
    last = p; dirty = true;
  });
  const end = () => { drawing = false; };
  canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);
  return {
    clear() { ctx.clearRect(0, 0, canvas.width, canvas.height); dirty = false; },
    isEmpty: () => !dirty,
    load(dataUrl) {
      if (!dataUrl) return;
      const img = new Image();
      img.onload = () => { const r = canvas.getBoundingClientRect(); const s = Math.min(r.width / img.width, r.height / img.height); ctx.drawImage(img, (r.width - img.width * s) / 2, (r.height - img.height * s) / 2, img.width * s, img.height * s); dirty = true; };
      img.src = dataUrl;
    },
    toDataURL() {
      // trim to the drawn area
      const { width, height } = canvas, d = ctx.getImageData(0, 0, width, height).data;
      let x0 = width, y0 = height, x1 = 0, y1 = 0;
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (d[(y * width + x) * 4 + 3]) { if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y; }
      if (x1 <= x0) return '';
      const pad = 8, c = document.createElement('canvas');
      c.width = x1 - x0 + pad * 2; c.height = y1 - y0 + pad * 2;
      c.getContext('2d').drawImage(canvas, x0 - pad, y0 - pad, c.width, c.height, 0, 0, c.width, c.height);
      return c.toDataURL('image/png');
    },
  };
}

// ---------------- state & routing ----------------
const state = { user: undefined, suppliers: [], brands: null, stats: null };
const ROUTES = {
  '': { title: 'Beranda', view: viewHome },
  'baru': { title: 'Buat Request', view: viewNewRequest },
  'request': { title: 'Semua Request', view: viewRequests },
  'riwayat': { title: 'Riwayat Pemesanan', view: viewHistory },
  'persetujuan': { title: 'Persetujuan', view: viewApprovals, roles: APPROVERS },
  'generator': { title: 'Generator Batch & Exp', view: viewGenerator, roles: ['admin', 'desainer'] },
  'katalog': { title: 'Katalog Sticker', view: viewCatalog },
  'laporan': { title: 'Laporan PDF', view: viewReports, roles: ['admin', ...APPROVERS] },
  'data-batch': { title: 'Data Batch & ACC', view: viewBatchData, roles: BATCH_DATA_ROLES },
  'pr': { title: 'Purchase Request', view: viewPurchase, roles: ['admin', 'purchasing'] },
  'pengguna': { title: 'Pengguna', view: viewUsers, roles: ['admin'] },
  'profil': { title: 'Profil & Tanda Tangan', view: viewProfile },
  'kop': { title: 'Kop Surat & Purchase Request', view: viewCompany, roles: ['admin'] },
};
const route = () => location.hash.replace(/^#\/?/, '').split('?')[0].split('/');
window.addEventListener('hashchange', () => {
  for (const m of $$('.modal-bg')) m.parentNode.removeChild(m); // close open dialogs when navigating
  render();
});

async function boot() {
  try { const me = await api('/api/me'); state.user = me.user; state.suppliers = me.suppliers; state.divisions = me.divisions || []; state.dupDays = me.duplicate_days || 30; state.version = me.version; }
  catch { state.user = null; }
  render();
}

async function render() {
  const app = $('#app');
  if (!state.user) return renderLogin(app);
  const [name, ...rest] = route();
  const r = ROUTES[name] || ROUTES[''];
  if (r.roles && !r.roles.includes(state.user.role)) { location.hash = '#/'; return; }
  if (!$('.shell', app)) renderShell(app);
  $$('.nav a').forEach(a => a.classList.toggle('active', a.dataset.r === (ROUTES[name] ? name : '')));
  $('.side').classList.remove('open'); $('#scrim')?.classList.remove('show');
  document.title = `${r.title} · Request Cetak Sticker`;
  const main = $('.main');
  main.innerHTML = '<div class="muted">Memuat…</div>';
  try { await r.view(main, rest); } catch (e) { main.innerHTML = `<div class="callout err">${esc(e.message)}</div>`; }
  refreshCounts();
}

const NAV_ICON = {
  riwayat: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  '': '<path d="M3 11.5 12 4l9 7.5"/><path d="M5 10v10h14V10"/>',
  baru: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8v8M8 12h8"/>',
  request: '<path d="M8 6h12M8 12h12M8 18h12"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>',
  persetujuan: '<path d="M4 17c3-1 4-6 7-6s2 5 5 5 3-2 4-3"/><path d="M4 21h16"/>',
  generator: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 10h2M7 14h6M15 10h2"/>',
  katalog: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
  laporan: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 14h8M8 17h5"/>',
  pr: '<path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4M9 12h7M9 16h7M9 8h3"/>',
  'data-batch': '<ellipse cx="12" cy="6" rx="7.5" ry="2.8"/><path d="M4.5 6v6c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8V6"/><path d="M4.5 12v6c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8v-6"/>',
  pengguna: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18.5 14.8c1.6.8 2.6 2.6 3 5.2"/>',
  kop: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  profil: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4.5 4.2-7 8-7s7 2.5 8 7"/>',
};
const navIcon = k => `<svg class="ni" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${NAV_ICON[k] || ''}</svg>`;
const LOGO_ICON = '<img src="/brand/sainsgo-icon.png" alt="" class="logo-img">';

function renderShell(app) {
  const u = state.user;
  const links = [
    ['', 'Beranda'], ['baru', 'Buat Request'], ['request', 'Semua Request'], ['riwayat', 'Riwayat Pemesanan'],
    ...(APPROVERS.includes(u.role) ? [['persetujuan', 'Persetujuan <span class="count hidden" id="cnt-ap"></span>']] : []),
    ...(['admin', 'desainer'].includes(u.role) ? [['generator', 'Generator Batch & Exp']] : []),
    ['katalog', CATALOG_ROLES.includes(u.role) ? 'Kelola Katalog' : 'Katalog Sticker'],
    ...(['admin', 'purchasing'].includes(u.role) ? [['pr', 'Purchase Request']] : []),
    ...(BATCH_DATA_ROLES.includes(u.role) ? [['data-batch', 'Data Batch & ACC']] : []),
    ...(u.role === 'admin' || APPROVERS.includes(u.role) ? [['laporan', 'Laporan PDF']] : []),
    ...(u.role === 'admin' ? [['pengguna', 'Pengguna']] : []),
    ...(u.role === 'admin' ? [['kop', 'Kop Surat & PR']] : []),
    ['profil', 'Profil & TTD'],
  ];
  const initials = u.name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
  app.innerHTML = `<header class="topbar">
      <button aria-label="Buka menu" id="menu" class="icon-btn"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button>
      <span class="tb-brand">${LOGO_ICON}<b>Request Cetak</b></span>
      <a class="tb-new" href="#/baru" aria-label="Buat request">+</a>
    </header>
  <div class="shell">
    <aside class="side" id="side">
      <div class="brand">${LOGO_ICON}<span>Request Cetak<small>Sticker & Kemasan · Sainsgo</small></span></div>
      <nav class="nav">${links.map(([r, t]) => `<a href="#/${r}" data-r="${r}">${navIcon(r)}<span>${t}</span></a>`).join('')}</nav>
      <div class="who"><span class="avatar">${esc(initials)}</span><div><b>${esc(u.name)}</b><span>${esc(ROLE[u.role])}${u.division ? ' · ' + esc(u.division) : ''}</span><small class="ver">Versi ${esc(state.version || '-')}</small></div>
        <button id="logout" class="icon-btn" title="Keluar" aria-label="Keluar"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l5-5-5-5M15 12H4"/></svg></button></div>
    </aside>
    <div class="scrim" id="scrim"></div>
    <main class="main"></main>
  </div>`;
  $('#logout').onclick = async () => { await api('/api/logout', { method: 'POST' }); state.user = null; state.brands = null; location.hash = '#/'; render(); };
  const toggle = open => { $('#side').classList.toggle('open', open); $('#scrim').classList.toggle('show', open); };
  $('#menu').onclick = () => toggle(!$('#side').classList.contains('open'));
  $('#scrim').onclick = () => toggle(false);
}
async function refreshCounts() {
  try {
    state.stats = await api('/api/stats');
    const c = $('#cnt-ap');
    if (c) { c.textContent = state.stats.awaiting_me; c.classList.toggle('hidden', !state.stats.awaiting_me); }
  } catch {}
}

function renderLogin(app) {
  app.innerHTML = `<div class="login">
    <div class="art">
      <div class="art-logo"><img src="/brand/sainsgo-logo.png" alt="Sainsgo"></div>
      <div><h1>Request cetak sticker & kemasan, rapi dari permintaan sampai vendor.</h1>
      <p>Pilih desain langsung dari database Google Drive, cek visual & ukurannya, lalu ajukan. Purchase Request ke vendor siap setelah disetujui.</p></div>
      <div class="flow"><div><b>1</b>Tim memilih desain, variasi, jumlah & supplier</div><div><b>2</b>Admin mengisi nomor batch & expired — file cetak otomatis dibuat</div>
      <div><b>3</b>Desainer & Purchasing ACC + tanda tangan</div><div><b>4</b>Purchase Request ber-kop dikirim ke vendor</div></div>
    </div>
    <form id="lf">
      <img src="/brand/sainsgo-icon.png" alt="" class="lf-logo">
      <div><h1>Selamat datang 👋</h1><p class="muted" style="margin:4px 0 0">Masuk untuk membuat atau meninjau request cetak.</p></div>
      <label class="f">Username<input class="input" name="username" autocomplete="username" autocapitalize="none" required autofocus></label>
      <label class="f">Password<input class="input" name="password" type="password" autocomplete="current-password" required></label>
      <button class="btn primary lg">Masuk</button>
      <p class="muted small">Belum punya akun? Hubungi admin.</p>
    </form></div>`;
  $('#lf').onsubmit = async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await busy(e.submitter || $('#lf button'), async () => {
      const r = await api('/api/login', { method: 'POST', body: Object.fromEntries(fd) });
      state.user = r.user;
      const me = await api('/api/me'); state.suppliers = me.suppliers; state.divisions = me.divisions || []; state.version = me.version;
      app.innerHTML = ''; render();
    });
  };
}

async function getBrands(force) {
  if (!state.brands || force) state.brands = await api('/api/brands');
  return state.brands;
}

// ---------------- home ----------------
const STAT_ICON = {
  pending: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
  approved: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  sent: '<path d="M3 12h11M10 6l6 6-6 6"/><path d="M20 5v14"/>',
  done: '<path d="M4 12l5 5L20 6"/><path d="M4 18h16" opacity=".5"/>',
};
async function viewHome(main) {
  const [stats, reqs] = await Promise.all([api('/api/stats'), api('/api/requests?limit=8')]);
  const s = stats.byStatus || {};
  const u = state.user;
  const hour = new Date().getHours();
  const greet = hour < 11 ? 'Selamat pagi' : hour < 15 ? 'Selamat siang' : hour < 18 ? 'Selamat sore' : 'Selamat malam';
  main.innerHTML = `
  <section class="hero">
    <div><p class="hero-k">${new Date().toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</p>
      <h1>${greet}, ${esc(u.name.split(' ')[0])}!</h1>
      <p>${esc(ROLE[u.role])} · ${fmtNum(stats.brands)} brand · ${fmtNum(stats.products)} produk · ${fmtNum(stats.variants)} file desain siap dipesan.</p></div>
    <a class="btn accent lg" href="#/baru">+ Buat Request Cetak</a>
  </section>
  ${stats.awaiting_me ? `<div class="callout warn" style="margin-bottom:16px"><b>${stats.awaiting_me} request</b> menunggu ACC & tanda tangan Anda. <a href="#/persetujuan">Tinjau sekarang →</a></div>` : ''}
  <div class="stats">
    ${[['pending', 'Menunggu persetujuan'], ['approved', 'Disetujui, siap ke vendor'], ['sent', 'Dikirim ke vendor'], ['done', 'Selesai']]
      .map(([k, l]) => `<a class="card stat st-${k}" href="#/request?status=${k}"><span class="st-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${STAT_ICON[k]}</svg></span>
        <span><span class="n">${fmtNum(s[k] || 0)}</span><span class="l">${l}</span></span></a>`).join('')}
  </div>
  <div class="card">
    <div class="card-head"><h2>Request terbaru</h2><a href="#/request" class="small">Lihat semua →</a></div>
    ${requestTable(reqs)}
  </div>`;
  bindRequestRows(main);
}

function requestTable(rows, { showRequester = true } = {}) {
  if (!rows.length) return '<div class="empty">Belum ada request.</div>';
  return `<div class="table-wrap"><table class="t cards-sm"><thead><tr><th>No. Request</th><th>Tanggal</th>${showRequester ? '<th>Pemohon</th>' : ''}<th>Isi</th><th>Supplier</th><th>Progress</th></tr></thead><tbody>
  ${rows.map(r => {
    return `<tr class="click" data-id="${r.id}" tabindex="0">
      <td class="cell-head"><b class="mono">${esc(r.number)}</b> <span class="only-sm">${badge(r.status)}</span></td>
      <td data-label="Tanggal">${fmtDate(r.request_date)}</td>
      ${showRequester ? `<td data-label="Pemohon">${esc(r.requester_name)}<div class="muted small">${esc(r.division || '')}</div></td>` : ''}
      <td data-label="Isi">${fmtNum(r.item_count)} item · ${fmtNum(r.total_qty)} pcs<div class="muted small">${esc((r.brands || '').replace(/,/g, ', '))}</div></td>
      <td data-label="Supplier" class="small">${esc((r.suppliers || '').replace(/,/g, ', '))}</td>
      <td data-label="Progress">${progressMini(r)}</td></tr>`;
  }).join('')}</tbody></table></div>`;
}
function bindRequestRows(root) {
  $$('tr[data-id]', root).forEach(tr => {
    tr.onclick = () => openRequest(tr.dataset.id);
    tr.onkeydown = e => { if (e.key === 'Enter') openRequest(tr.dataset.id); };
  });
}

// ---------------- sticker picker (shared) ----------------
const daysAgo = d => Math.round((new Date(todayStr()) - new Date(String(d).slice(0, 10))) / 864e5);
function lastOrderInfo(lo) {
  if (!lo) return '<div class="small muted">Belum pernah dipesan lewat aplikasi.</div>';
  const n = daysAgo(lo.request_date);
  const when = n <= 0 ? 'hari ini' : n === 1 ? 'kemarin' : `${n} hari lalu`;
  return `<div class="last-order ${n <= 30 ? 'recent' : ''}">🕑 Terakhir dipesan <b>${when}</b> (${fmtDate(lo.request_date)}) · ${fmtNum(lo.qty)} pcs · ${esc(lo.requester_name)}${lo.division ? ' · ' + esc(lo.division) : ''} · <span class="badge ${esc(lo.status)}">${esc(STATUS[lo.status] || lo.status)}</span></div>`;
}
function dupList(matches) {
  return matches.map(m => `<li><a href="#" data-open-req="${m.request_id}"><b class="mono">${esc(m.number)}</b></a> · ${fmtDate(m.request_date)} (${daysAgo(m.request_date) <= 0 ? 'hari ini' : daysAgo(m.request_date) + ' hari lalu'})
    · ${fmtNum(m.qty)} pcs · ${esc(m.requester_name)}${m.division ? ' · ' + esc(m.division) : ''} · <b>${esc(progressText(m))}</b></li>`).join('');
}
document.addEventListener('click', e => {
  const a = e.target.closest('[data-open-req]');
  if (a) { e.preventDefault(); openRequest(a.dataset.openReq); }
});
/**
 * Renders brand chips → search → product grid → variant cards into `root`.
 * Calls onPick({product, variant}) whenever the selected variant changes.
 */
// Autosuggest under a search box: typo-tolerant suggestions + "Mungkin maksud Anda" (deterjen → detergent).
const reEscape = w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function attachSuggest(input, { params = () => ({}), onPick, onCorrect }) {
  const box = document.createElement('div');
  box.className = 'suggest hidden';
  input.parentElement.appendChild(box);
  let timer = 0, seq = 0, active = -1, items = [];
  const close = () => { box.classList.add('hidden'); active = -1; };
  const mark = (text, q) => {
    let out = esc(text);
    for (const w of q.toLowerCase().split(/\s+/).filter(x => x.length > 1)) out = out.replace(new RegExp(`(${reEscape(esc(w))})`, 'ig'), '<mark>$1</mark>');
    return out;
  };
  async function run() {
    const q = input.value.trim();
    if (q.length < 2) return close();
    const my = ++seq;
    let d;
    try { d = await api('/api/products/suggest?' + new URLSearchParams({ q, ...params() })); } catch { return; }
    if (my !== seq || input.value.trim() !== q || document.activeElement !== input) return;
    items = d.items;
    const dym = d.did_you_mean && d.did_you_mean.toLowerCase() !== q.toLowerCase() ? d.did_you_mean : '';
    if (!items.length && !dym) {
      box.innerHTML = `<div class="sg-empty">Tidak ada yang mirip dengan “${esc(q)}”.</div>`;
      box.classList.remove('hidden');
      return;
    }
    box.innerHTML = (dym ? `<button type="button" class="sg-dym" data-dym="${esc(dym)}">Mungkin maksud Anda: <b>${esc(dym)}</b></button>` : '') +
      items.map((p, i) => `<button type="button" class="sg-item" data-i="${i}">
        <span class="thumb" ${bgThumb(p.thumb_file_id, 300)}></span>
        <span class="sg-t"><b>${mark(p.name, dym || q)}</b><small>${esc(p.code ? p.code + ' · ' : '')}${esc(p.brand_name)}${p.dimensions ? ' · ' + esc(p.dimensions.split(' | ')[0]) : ''}</small></span></button>`).join('');
    box.classList.remove('hidden');
    active = -1;
    $$('.sg-item', box).forEach(b => b.onmousedown = e => { e.preventDefault(); close(); onPick && onPick(items[+b.dataset.i]); });
    const dymBtn = $('.sg-dym', box);
    if (dymBtn) dymBtn.onmousedown = e => {
      e.preventDefault();
      input.value = dymBtn.dataset.dym;
      close();
      input.dispatchEvent(new Event('input', { bubbles: true }));
      onCorrect && onCorrect(input.value);
    };
  }
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 180); });
  input.addEventListener('focus', () => { if (input.value.trim().length >= 2) run(); });
  input.addEventListener('blur', () => setTimeout(close, 120));
  input.addEventListener('keydown', e => {
    const btns = $$('.sg-item', box);
    if (box.classList.contains('hidden') || !btns.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + btns.length) % btns.length;
      btns.forEach((b, i) => b.classList.toggle('on', i === active));
    } else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); close(); onPick && onPick(items[active]); }
    else if (e.key === 'Escape') close();
  });
}

async function stickerPicker(root, onPick, opts = {}) {
  const brands = await getBrands();
  const st = { brand: '', q: '', product: null, variant: null, timer: null, seq: 0 };
  root.innerHTML = `
    <div class="step"><span class="num">1</span><h3>Pilih brand</h3></div>
    <div class="chips" id="pk-brands">
      <button class="chip on" data-b="">Semua</button>
      ${brands.filter(b => b.product_count > 0).map(b => `<button class="chip" data-b="${b.id}">${esc(b.name)}<small>${b.product_count}</small></button>`).join('')}
    </div>
    <div class="row" id="pk-types"><span class="small muted">Jenis desain:</span>
      <button class="chip on" data-t="">Semua</button>${Object.entries(PKG).filter(([k]) => k !== 'other').map(([k, v]) => `<button class="chip" data-t="${k}">${v}</button>`).join('')}</div>
    <div class="step"><span class="num">2</span><h3>Cari nama sticker / kemasan</h3></div>
    <div class="search">${ICON.search}<input class="input" id="pk-q" placeholder="Ketik nama produk atau kode, mis. “baby wash”, “M141”, “abon”…" autocomplete="off"></div>
    <div class="results" id="pk-results"></div>
    <div id="pk-variants"></div>`;
  const resultsEl = $('#pk-results', root), varEl = $('#pk-variants', root);

  async function load() {
    const my = ++st.seq;
    resultsEl.innerHTML = '<div class="muted small">Mencari…</div>';
    const params = new URLSearchParams({ limit: 80 });
    if (st.brand) params.set('brand_id', st.brand);
    if (st.q) params.set('q', st.q);
    if (st.type) params.set('package_type', st.type);
    const res = await fetch('/api/products?' + params);
    const rows = await res.json();
    if (my !== st.seq) return;
    if (opts.onSearch) opts.onSearch(st.q, rows.length);
    const dym = decodeURIComponent(res.headers.get('X-Did-You-Mean') || '');
    resultsEl.innerHTML = (dym && st.q && dym.toLowerCase() !== st.q.toLowerCase() && rows.length
      ? `<div class="small muted" style="grid-column:1/-1">Menampilkan hasil yang mirip dengan “<b>${esc(dym)}</b>” (Anda mengetik “${esc(st.q)}”).</div>` : '') +
      (rows.length ? rows.map(p => `
      <button class="pcard ${st.product?.id === p.id ? 'on' : ''}" data-p="${p.id}" type="button">
        <div class="img" ${bgThumb(p.thumb_file_id, 300)}><span class="pkgs">${(p.package_types || '').split(',').filter(Boolean).map(t => pkgBadge(t, true)).join('')}</span></div>
        <div class="b"><span class="code">${esc(p.code || p.brand_name)}</span><span class="nm">${esc(p.name)}</span>
        <span class="sz">${esc((p.dimensions || '').split(' | ').slice(0, 2).join(' · ') || '—')}${p.variant_count > 1 ? ` · ${p.variant_count} variasi` : ''}</span></div>
      </button>`).join('') : `<div class="callout warn small" style="grid-column:1/-1">Tidak ada yang cocok dengan “${esc(st.q)}”. Coba kata kunci lain (nama produk, kode, rasa/aroma) atau brand lain.${opts.manualHint ? ' Jika memang belum ada di database, gunakan <b>Input manual</b> di atas.' : ''}</div>`);
  }
  async function showProduct(id) {
    const p = await api('/api/products/' + id);
    st.product = p; st.variant = p.variants.length === 1 ? p.variants[0] : null;
    $$('.pcard', resultsEl).forEach(c => c.classList.toggle('on', +c.dataset.p === p.id));
    varEl.innerHTML = `
      <div class="step" style="margin-top:6px"><span class="num">3</span><h3>Pilih variasi — cek visual & ukuran</h3></div>
      <div class="muted small" style="margin:4px 0 10px">${esc(p.brand_name)} · <b>${esc(p.code ? p.code + '. ' : '')}${esc(p.name)}</b>
        ${p.drive_link ? ` · <a href="${esc(p.drive_link)}" target="_blank" rel="noopener">folder Drive</a>` : ''}${p.description ? `<br>${esc(p.description)}` : ''}</div>
      <div class="variants">${p.variants.map(v => `
        <div class="vcard ${st.variant?.id === v.id ? 'on' : ''}" data-v="${v.id}" role="button" tabindex="0">
          <div class="img" ${bgThumb(v.drive_file_id, 600)}>${v.drive_file_id ? `<button class="zoom" type="button" data-zoom="${esc(v.drive_file_id)}" data-caption="${esc(v.name)}">Perbesar</button>` : ''}</div>
          <div class="info">
            <div class="row"><span class="radio"></span>${pkgBadge(v.package_type)}</div>
            <b>${esc(v.name)}</b>
            <div class="row">${v.dimension ? `<span class="dim">${ICON.ruler} ${esc(v.dimension)}</span>` : '<span class="badge pending">Ukuran belum tercatat</span>'}
              ${v.volume ? `<span class="badge">${esc(v.volume)}</span>` : ''}${v.tags.map(t => `<span class="tag">${esc(t)}</span>`).join(' ')}</div>
            <div class="fname">${ICON.pdf} ${esc(v.file_name || '-')}</div>
            ${lastOrderInfo(v.last_order)}
            ${v.drive_link ? `<div><a class="small" href="${esc(v.drive_link)}" target="_blank" rel="noopener">${ICON.drive} Buka file mentah</a></div>` : ''}
          </div>
        </div>`).join('') || '<div class="callout warn">Produk ini belum memiliki file sticker.</div>'}</div>`;
    $$('.vcard', varEl).forEach(c => {
      const pick = () => { st.variant = p.variants.find(v => v.id === +c.dataset.v); $$('.vcard', varEl).forEach(x => x.classList.toggle('on', x === c)); onPick({ product: p, variant: st.variant }); };
      c.onclick = pick; c.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } };
    });
    onPick({ product: p, variant: st.variant });
  }
  $('#pk-types', root).onclick = e => {
    const c = e.target.closest('.chip'); if (!c) return;
    st.type = c.dataset.t; $$('#pk-types .chip', root).forEach(x => x.classList.toggle('on', x === c)); load();
  };
  $('#pk-brands', root).onclick = e => {
    const c = e.target.closest('.chip'); if (!c) return;
    st.brand = c.dataset.b; $$('#pk-brands .chip', root).forEach(x => x.classList.toggle('on', x === c)); load();
  };
  $('#pk-q', root).oninput = e => { clearTimeout(st.timer); st.timer = setTimeout(() => { st.q = e.target.value.trim(); load(); }, 220); };
  resultsEl.onclick = e => { const c = e.target.closest('.pcard'); if (c) showProduct(c.dataset.p).catch(err => toast(err.message, true)); };
  attachSuggest($('#pk-q', root), {
    params: () => ({ ...(st.brand ? { brand_id: st.brand } : {}), ...(st.type ? { package_type: st.type } : {}) }),
    onPick: p => showProduct(p.id).then(() => varEl.scrollIntoView({ behavior: 'smooth', block: 'start' })).catch(err => toast(err.message, true)),
  });
  await load();
  return {
    reset() { st.product = null; st.variant = null; varEl.innerHTML = ''; $$('.pcard', resultsEl).forEach(c => c.classList.remove('on')); onPick({}); },
    open(id) { return showProduct(id).then(() => varEl.scrollIntoView({ behavior: 'smooth', block: 'start' })); },
  };
}

// ---------------- new request ----------------
async function viewNewRequest(main) {
  const u = state.user;
  const cart = [];
  let sel = {};
  let mode = 'db';
  const brands = await getBrands();
  const divisionList = `<datalist id="dl-div">${(state.divisions || []).map(d => `<option value="${esc(d)}">`).join('')}</datalist>`;
  main.innerHTML = `
  <div class="page-head"><div><h1>Buat Request Cetak</h1><p>Pilih desain dari database, atau isi manual bila produk/brand belum ada di daftar.</p></div></div>
  <div class="split">
    <div class="stack">
      <div class="seg" role="tablist" aria-label="Cara memilih produk">
        <button type="button" role="tab" class="on" data-mode="db" aria-selected="true">Pilih dari database</button>
        <button type="button" role="tab" data-mode="manual" aria-selected="false" disabled title="Cari dulu di database">🔒 Input manual</button>
      </div>
      <div class="small muted" id="seg-hint">Wajib cari dulu di database. <b>Input manual</b> terbuka setelah Anda mencari dan produknya memang tidak ada.</div>
      <div class="card card-pad stack" id="picker"></div>
      <div class="card card-pad stack hidden" id="manual">
        <div class="step"><span class="num">1</span><h3>Produk yang belum ada di database</h3></div>
        <div class="callout warn small"><b>Hanya untuk produk yang TIDAK ADA di database.</b> Pastikan sudah mencari dengan beberapa kata kunci (nama produk, kode, aroma/rasa).
          Produk dari database lebih cepat diproses karena file cetak & batch/expired-nya otomatis. Admin/desainer akan menyiapkan file untuk input manual.</div>
        <div class="grid2">
          <label class="f">Nama brand<input class="input" id="m-brand" list="dl-brand" placeholder="mis. Maskit, atau brand baru" autocomplete="off"></label>
          <label class="f">Nama produk<input class="input" id="m-name" placeholder="mis. Baby Body Wash Calamine 500mL" autocomplete="off"></label>
          <label class="f">Jenis kemasan<select class="input" id="m-type">${Object.entries(PKG).filter(([k]) => k !== 'other').map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>
          <label class="f">Ukuran <span class="hint">(opsional)</span><input class="input" id="m-dim" placeholder="mis. 8,5 x 7 cm"></label>
          <label class="f">Variasi / volume <span class="hint">(opsional)</span><input class="input" id="m-var" placeholder="mis. 500 mL, rasa vanilla"></label>
          <label class="f">Link file / referensi <span class="hint">(opsional)</span><input class="input" id="m-link" placeholder="Link Google Drive bila ada"></label>
        </div>
        <div id="m-sugg"></div>
        <label class="confirm"><input type="checkbox" id="m-confirm"><span>Saya sudah mencari di database dan produk ini <b>tidak ada</b>.</span></label>
        <datalist id="dl-brand">${brands.map(b => `<option value="${esc(b.name)}">`).join('')}</datalist>
      </div>
      <div class="card card-pad stack" id="item-form">
        <div class="step"><span class="num" id="qty-step">4</span><h3>Jumlah & supplier</h3></div>
        <div id="sel-summary" class="callout">Belum ada sticker dipilih.</div>
        <div id="dup-warn"></div>
        <div class="grid3">
          <label class="f">Jumlah cetak (pcs)<input class="input" id="qty" type="number" min="1" step="1" inputmode="numeric" placeholder="mis. 1000"></label>
          <label class="f">Supplier <span class="hint" id="sup-hint"></span><select class="input" id="supplier"><option value="">— Pilih supplier —</option>${state.suppliers.map(sp => `<option value="${esc(sp)}">${esc(supOption(sp))}</option>`).join('')}</select></label>
          <label class="f hidden" id="sup-other-wrap">Nama supplier lainnya<input class="input" id="sup-other" placeholder="Nama vendor"></label>
        </div>
        <label class="f">Catatan item <span class="hint">(opsional)</span><input class="input" id="item-note" placeholder="mis. bahan transparan, finishing glossy"></label>
        <div><button class="btn primary" id="add" disabled>+ Tambahkan ke daftar request</button></div>
      </div>
    </div>
    <div class="stack sticky">
      <div class="card">
        <div class="card-head"><h2>Daftar request <span class="muted" id="cart-count"></span></h2></div>
        <div id="cart"></div>
      </div>
      <form class="card card-pad stack" id="req-form">
        <h2>Detail request</h2>
        <div class="grid2">
          <label class="f">Nama pemohon<input class="input" name="requester_name" value="${esc(u.name)}" required></label>
          <label class="f">Divisi / tim<input class="input" name="division" list="dl-div" value="${esc(u.division || '')}" placeholder="mis. Tim Packing"></label>
          <label class="f">Tanggal request<input class="input" type="date" name="request_date" value="${todayStr()}" required></label>
          <label class="f">Dibutuhkan tanggal <span class="hint">(opsional)</span><input class="input" type="date" name="needed_date"></label>
        </div>
        ${divisionList}
        <label class="f">Catatan untuk admin <span class="hint">(opsional)</span><textarea class="input" name="notes"></textarea></label>
        <button class="btn primary lg" id="submit" disabled>Kirim Request</button>
      </form>
    </div>
  </div>`;
  let searched = false;
  const picker = await stickerPicker($('#picker'), s => { sel = s; refreshSel(); checkDup(); }, {
    manualHint: true,
    onSearch: (q, count) => {
      if (searched || q.length < 3) return;
      searched = true;
      const mb = $('.seg button[data-mode=manual]');
      mb.disabled = false; mb.removeAttribute('title'); mb.textContent = '✍️ Input manual (tidak ada di database)';
      $('#seg-hint').innerHTML = count ? 'Produk ditemukan? Pilih dari hasil di bawah. Input manual hanya bila benar-benar tidak ada.' : 'Tidak ditemukan? Coba kata kunci lain, atau gunakan <b>Input manual</b>.';
    },
  });
  const supplier = $('#supplier');
  // warn about earlier orders of the same design (avoid double order)
  let dupSeq = 0;
  async function checkDup() {
    const box = $('#dup-warn');
    const item = mode === 'manual' ? (() => { const m = manualVals(); return m.brand && m.product_name ? { brand: m.brand, product_name: m.product_name } : null; })()
      : sel.variant ? { variant_id: sel.variant.id } : null;
    if (!item) { box.innerHTML = ''; return; }
    const my = ++dupSeq;
    const r = await api('/api/requests/check-duplicates', { method: 'POST', body: { items: [item] } }).catch(() => null);
    if (my !== dupSeq || !r) return;
    const m = r.results[0].matches;
    box.innerHTML = m.length ? `<div class="callout warn"><b>⚠️ Desain ini sudah pernah dipesan dalam ${r.days} hari terakhir.</b> Cek dulu agar tidak order ganda:<ul class="dup">${dupList(m.slice(0, 4))}</ul></div>` : '';
  }
  const manualVals = () => ({
    brand: $('#m-brand').value.trim(), product_name: $('#m-name').value.trim(), package_type: $('#m-type').value,
    dimension: $('#m-dim').value.trim(), variant_name: $('#m-var').value.trim(), drive_link: $('#m-link').value.trim(),
  });
  $$('.seg button').forEach(b => b.onclick = () => {
    if (b.disabled) return;
    mode = b.dataset.mode;
    $$('.seg button').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', x === b); });
    $('#picker').classList.toggle('hidden', mode !== 'db');
    $('#manual').classList.toggle('hidden', mode !== 'manual');
    $('#qty-step').textContent = mode === 'db' ? '4' : '2';
    refreshSel(); checkDup();
  });
  // While typing a manual product, suggest similar catalog products so the user picks those instead.
  let sugT;
  const suggest = () => {
    clearTimeout(sugT);
    sugT = setTimeout(async () => {
      const m = manualVals();
      const q = m.product_name.split(/\s+/).filter(w => w.length > 2).slice(0, 3).join(' ');
      if (q.length < 3) { $('#m-sugg').innerHTML = ''; return; }
      const rows = await api('/api/products?limit=6&q=' + encodeURIComponent(q)).catch(() => []);
      $('#m-sugg').innerHTML = rows.length ? `<div class="sugg"><div class="small"><b>Mirip dengan produk di database</b> — pilih salah satu bila sama:</div>
        <div class="sugg-list">${rows.map(p => `<button type="button" class="sugg-item" data-sp="${p.id}"><span class="thumb" ${bgThumb(p.thumb_file_id, 300)}></span>
          <span><span class="small muted">${esc(p.brand_name)}</span><b>${esc(p.code ? p.code + '. ' : '')}${esc(p.name)}</b></span></button>`).join('')}</div></div>` : '';
      $$('[data-sp]', $('#m-sugg')).forEach(b => b.onclick = () => {
        $('.seg button[data-mode=db]').click();
        picker.open(b.dataset.sp);
      });
    }, 300);
  };
  ['m-brand', 'm-name', 'm-type', 'm-dim', 'm-var', 'm-confirm'].forEach(id => { $('#' + id).oninput = refreshSel; $('#' + id).onchange = refreshSel; });
  $('#m-name').addEventListener('input', suggest);
  $('#m-name').addEventListener('change', checkDup);
  $('#m-brand').addEventListener('change', checkDup);
  supplier.onchange = () => { $('#sup-other-wrap').classList.toggle('hidden', supplier.value !== 'Lainnya'); refreshSel(); };
  $('#qty').oninput = refreshSel;
  $('#sup-other').oninput = refreshSel;
  function refreshSel() {
    let ready = false;
    if (mode === 'manual') {
      const m = manualVals();
      ready = !!(m.brand && m.product_name && $('#m-confirm').checked);
      $('#sel-summary').innerHTML = ready ? `<div><span class="tag manual">Input manual</span> <b>${esc(m.brand)} · ${esc(m.product_name)}</b>
        <div class="row" style="margin-top:4px">${pkgBadge(m.package_type)}${m.dimension ? `<span class="dim">${ICON.ruler} ${esc(m.dimension)}</span>` : ''}${m.variant_name ? `<span class="badge">${esc(m.variant_name)}</span>` : ''}</div></div>`
        : m.brand && m.product_name ? 'Centang konfirmasi bahwa produk ini tidak ada di database.' : 'Isi nama brand dan nama produk di atas.';
    } else {
      const v = sel.variant, p = sel.product;
      ready = !!v;
      $('#sel-summary').innerHTML = v ? `<div class="row"><span class="thumb" ${bgThumb(v.drive_file_id, 300)} data-zoom="${esc(v.drive_file_id)}" data-caption="${esc(v.name)}"></span>
        <div><b>${esc(p.brand_name)} · ${esc(p.code ? p.code + '. ' : '')}${esc(p.name)}</b><div class="small">${esc(v.name)}</div>
        <div class="row" style="margin-top:4px">${pkgBadge(v.package_type)}${v.dimension ? `<span class="dim">${ICON.ruler} ${esc(v.dimension)}</span>` : ''}${v.volume ? `<span class="badge">${esc(v.volume)}</span>` : ''}</div></div></div>`
        : p ? 'Pilih salah satu variasi di atas.' : 'Belum ada sticker dipilih. Tidak ketemu? Gunakan “Input manual”.';
    }
    syncSuppliers(mode === 'manual' ? manualVals().package_type : sel.variant?.package_type);
    $('#add').disabled = !(ready && +$('#qty').value > 0 && supplier.value && (supplier.value !== 'Lainnya' || $('#sup-other').value.trim()));
  }
  // Sticker/label: hanya PWD atau Kame. Flexible & box: semua supplier termasuk "belum tahu".
  let supFor = null;
  function syncSuppliers(pkg) {
    const key = pkg === 'sticker' ? 'sticker' : pkg ? 'other' : 'none';
    if (key === supFor) return;
    supFor = key;
    const list = key === 'sticker' ? STICKER_SUPPLIERS : state.suppliers;
    const keep = list.includes(supplier.value) ? supplier.value : '';
    supplier.innerHTML = `<option value="">— Pilih supplier —</option>${list.map(sp => `<option value="${esc(sp)}">${esc(supOption(sp))}</option>`).join('')}`;
    supplier.value = keep;
    $('#sup-other-wrap').classList.toggle('hidden', keep !== 'Lainnya');
    $('#sup-hint').textContent = key === 'sticker' ? 'Sticker/label wajib dicetak di PWD atau Kame.' : key === 'other' ? 'Tidak yakin? Pilih “Belum tahu”, nanti tim Purchasing yang menentukan.' : '';
  }
  $('#add').onclick = () => {
    const common = { qty: +$('#qty').value, supplier: supplier.value, supplier_other: $('#sup-other').value.trim(), notes: $('#item-note').value.trim() };
    if (mode === 'manual') {
      const m = manualVals();
      cart.push({ ...common, manual: true, manual_confirmed: true, ...m,
        _v: { name: m.variant_name || 'Desain baru', dimension: m.dimension, package_type: m.package_type, drive_file_id: '' },
        _p: { brand_name: m.brand, code: '', name: m.product_name }, _manual: true });
      ['m-name', 'm-dim', 'm-var', 'm-link'].forEach(id => ($('#' + id).value = ''));
      $('#m-confirm').checked = false; $('#m-sugg').innerHTML = '';
    } else {
      cart.push({ ...common, variant_id: sel.variant.id, _v: sel.variant, _p: sel.product });
      picker.reset();
    }
    $('#qty').value = ''; $('#item-note').value = ''; $('#dup-warn').innerHTML = '';
    refreshSel(); renderCart(); toast('Ditambahkan ke daftar request');
    $('#cart').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };
  function renderCart() {
    $('#cart-count').textContent = cart.length ? `(${cart.length})` : '';
    $('#cart').innerHTML = cart.length ? cart.map((c, i) => `
      <div class="cart-item">${c._manual ? '<span class="thumb thumb-manual">✍️</span>'
        : `<span class="thumb" ${bgThumb(c._v.drive_file_id, 300)} data-zoom="${esc(c._v.drive_file_id)}" data-caption="${esc(c._v.name)}"></span>`}
        <div><div class="small muted">${esc(c._p.brand_name)} ${c._manual ? '<span class="tag manual">Input manual</span>' : ''}</div><b>${esc(c._p.code ? c._p.code + '. ' : '')}${esc(c._p.name)}</b>
          <div class="small">${pkgBadge(c._v.package_type, true)} ${esc(c._v.name)}</div>
          <div class="row small" style="margin-top:4px">${c._v.dimension ? `<span class="dim">${esc(c._v.dimension)}</span>` : ''}<b>${fmtNum(c.qty)} pcs</b> · ${c.supplier === 'Lainnya' ? esc(c.supplier_other) : supHtml(c.supplier)}</div>
          ${c.notes ? `<div class="small muted">${esc(c.notes)}</div>` : ''}</div>
        <button class="btn ghost sm danger" data-rm="${i}" title="Hapus" aria-label="Hapus item">✕</button></div>`).join('')
      : '<div class="empty">Belum ada item. Pilih dari database atau isi manual, lalu klik “Tambahkan”.</div>';
    $$('[data-rm]').forEach(b => b.onclick = () => { cart.splice(+b.dataset.rm, 1); renderCart(); });
    $('#submit').disabled = !cart.length;
  }
  renderCart();
  $('#req-form').onsubmit = async e => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    body.items = cart.map(({ _v, _p, _manual, ...rest }) => rest);
    await busy($('#submit'), async () => {
      const chk = await api('/api/requests/check-duplicates', { method: 'POST', body: { items: body.items } });
      const hits = chk.results.filter(x => x.matches.length);
      if (hits.length) {
        const ok = await new Promise(resolve => {
          const mm = modal('⚠️ Kemungkinan order ganda', `
            <p style="margin:0">Desain berikut sudah dipesan dalam ${chk.days} hari terakhir. Pastikan tidak memesan dua kali.</p>
            ${hits.map(h => { const c = cart[h.index]; return `<div class="card card-pad"><b>${esc(c._p.brand_name)} · ${esc(c._p.code ? c._p.code + '. ' : '')}${esc(c._p.name)}</b>
              <div class="small muted">${esc(c._v.name)} · ${fmtNum(c.qty)} pcs</div><ul class="dup">${dupList(h.matches.slice(0, 4))}</ul></div>`; }).join('')}
            <label class="confirm"><input type="checkbox" id="dup-ok"><span>Saya sudah mengecek, ini <b>bukan order ganda</b>.</span></label>`,
          { wide: true, foot: '<button class="btn" data-close id="dup-cancel">Kembali & cek ulang</button><button class="btn primary" id="dup-go" disabled>Tetap kirim request</button>' });
          $('#dup-ok', mm.el).onchange = e => ($('#dup-go', mm.el).disabled = !e.target.checked);
          $('#dup-go', mm.el).onclick = () => { mm.close(); resolve(true); };
          mm.el.addEventListener('click', e => { if (e.target === mm.el || e.target.closest('[data-close]')) resolve(false); });
        });
        if (!ok) return;
        body.notes = [body.notes, '(Sudah dicek: bukan order ganda)'].filter(Boolean).join(' ');
      }
      const r = await api('/api/requests', { method: 'POST', body });
      toast(`Request ${r.number} terkirim`);
      location.hash = '#/request';
      setTimeout(() => openRequest(r.id), 300);
    });
  };
}

// ---------------- shared order history ----------------
async function viewHistory(main) {
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  main.innerHTML = `
  <div class="page-head"><div><h1>Riwayat Pemesanan</h1><p>Semua sticker & kemasan yang dipesan oleh seluruh tim. Cek di sini sebelum memesan agar tidak order ganda.</p></div>
    <a class="btn primary" href="#/baru">+ Buat Request</a></div>
  <div class="card">
    <div class="card-head"><div class="row">
      <div class="search" style="min-width:260px">${ICON.search}<input class="input" id="h-q" placeholder="Cari produk, kode, brand, pemesan…" value="${esc(params.get('q') || '')}"></div>
      <select class="input" id="h-status" style="width:auto"><option value="">Semua (aktif)</option>
        <option value="pending">Menunggu ACC</option><option value="approved">Disetujui, siap cetak</option><option value="sent">Naik Cetak</option><option value="done">Terkirim</option>
        <option value="rejected">Ditolak</option><option value="cancelled">Dibatalkan</option></select>
      <select class="input" id="h-division" style="width:auto"><option value="">Semua tim</option>${(state.divisions || []).map(d => `<option>${esc(d)}</option>`).join('')}</select>
      <input class="input" type="date" id="h-from" style="width:auto" title="Dari tanggal"><input class="input" type="date" id="h-to" style="width:auto" title="Sampai tanggal">
    </div></div>
    <div id="h-list"></div>
  </div>`;
  let t;
  const load = async () => {
    const p = new URLSearchParams();
    for (const [k, id] of [['q', 'h-q'], ['status', 'h-status'], ['division', 'h-division'], ['from', 'h-from'], ['to', 'h-to']]) if ($('#' + id).value) p.set(k, $('#' + id).value);
    const rows = await api('/api/history?' + p);
    $('#h-list').innerHTML = rows.length ? `<div class="table-wrap"><table class="t cards-sm"><thead><tr><th>Tanggal</th><th>Sticker / Kemasan</th><th>Jumlah</th><th>Dipesan oleh</th><th>Supplier</th><th>Progress</th></tr></thead><tbody>
      ${rows.map(h => `<tr class="click" data-id="${h.request_id}" tabindex="0">
        <td class="cell-head"><span><b>${fmtDate(h.request_date)}</b><div class="small muted mono" style="white-space:nowrap">${esc(h.number)}</div></span>${daysAgo(h.request_date) <= 7 ? `<span class="badge pending">${daysAgo(h.request_date) <= 0 ? 'Hari ini' : daysAgo(h.request_date) + ' hari lalu'}</span>` : ''}</td>
        <td data-label="Produk"><div class="row" style="flex-wrap:nowrap;align-items:flex-start">${h.drive_file_id ? `<span class="thumb" ${bgThumb(h.drive_file_id, 300)}></span>` : '<span class="thumb thumb-manual">✍️</span>'}
          <div><div class="small muted">${esc(h.brand)} ${pkgBadge(h.package_type, true)} ${h.is_manual ? '<span class="tag manual">Manual</span>' : ''}</div>
          <b>${esc(h.product_code ? h.product_code + '. ' : '')}${esc(h.product_name)}</b><div class="small">${esc(h.variant_name || '')}${h.dimension ? ' · ' + esc(h.dimension) : ''}</div></div></div></td>
        <td data-label="Jumlah"><b>${fmtNum(h.qty)}</b> pcs</td>
        <td data-label="Dipesan oleh">${esc(h.requester_name)}<div class="small muted">${esc(h.division || '')}</div></td>
        <td data-label="Supplier" class="small">${supHtml(h.supplier)}</td>
        <td data-label="Progress">${progressMini(h)}</td></tr>`).join('')}</tbody></table></div>
      ${rows.length >= 300 ? '<div class="small muted" style="padding:10px 14px">Menampilkan 300 baris terbaru — persempit pencarian.</div>' : ''}`
      : '<div class="empty">Tidak ada riwayat yang cocok.</div>';
    bindRequestRows($('#h-list'));
  };
  ['h-status', 'h-division', 'h-from', 'h-to'].forEach(id => ($('#' + id).onchange = load));
  $('#h-q').oninput = () => { clearTimeout(t); t = setTimeout(load, 250); };
  await load();
}

// ---------------- requests list ----------------
async function viewRequests(main) {
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  main.innerHTML = `
  <div class="page-head"><div><h1>Semua Request Tim</h1><p>Semua tim bisa melihat request dan progresnya, supaya tidak terjadi order ganda. Klik baris untuk detail.</p></div>
    <a class="btn primary" href="#/baru">+ Buat Request</a></div>
  <div class="card">
    <div class="card-head">
      <div class="row">
        <div class="search" style="min-width:260px">${ICON.search}<input class="input" id="f-q" placeholder="Cari no. request, produk, pemohon…" value="${esc(params.get('q') || '')}"></div>
        <select class="input" id="f-status" style="width:auto"><option value="">Semua status</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${params.get('status') === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
        <select class="input" id="f-division" style="width:auto"><option value="">Semua tim</option>${(state.divisions || []).map(d => `<option>${esc(d)}</option>`).join('')}</select>
        <input class="input" type="date" id="f-from" style="width:auto" title="Dari tanggal"><input class="input" type="date" id="f-to" style="width:auto" title="Sampai tanggal">
        <label class="row small"><input type="checkbox" id="f-mine"> Hanya request saya</label>
      </div>
    </div>
    <div id="list"></div>
  </div>`;
  let t;
  const load = async () => {
    const p = new URLSearchParams();
    for (const [k, id] of [['q', 'f-q'], ['status', 'f-status'], ['from', 'f-from'], ['to', 'f-to'], ['division', 'f-division']]) if ($('#' + id).value) p.set(k, $('#' + id).value);
    if ($('#f-mine').checked) p.set('mine', 1);
    const rows = await api('/api/requests?' + p);
    $('#list').innerHTML = requestTable(rows);
    bindRequestRows($('#list'));
  };
  ['f-status', 'f-from', 'f-to', 'f-division', 'f-mine'].forEach(id => $('#' + id).onchange = load);
  $('#f-q').oninput = () => { clearTimeout(t); t = setTimeout(load, 250); };
  await load();
}

async function viewApprovals(main) {
  const [awaiting, all] = await Promise.all([api('/api/requests?awaiting=1'), api('/api/requests?limit=30')]);
  main.innerHTML = `
  <div class="page-head"><div><h1>Persetujuan</h1><p>Request yang perlu Anda ACC dan tanda tangani sebagai <b>${esc(ROLE[state.user.role])}</b>.</p></div></div>
  <div class="card" style="margin-bottom:18px"><div class="card-head"><h2>Menunggu tanda tangan Anda (${awaiting.length})</h2></div><div id="aw">${requestTable(awaiting)}</div></div>
  <div class="card"><div class="card-head"><h2>Riwayat terbaru</h2></div><div id="hist">${requestTable(all)}</div></div>`;
  bindRequestRows(main);
}

// ---------------- request detail ----------------
async function openRequest(id) {
  const m = modal('Memuat…', '<div class="muted">Memuat…</div>', { wide: true });
  const reload = async () => {
    const r = await api('/api/requests/' + id);
    renderRequestModal(m, r, reload);
  };
  try { await reload(); } catch (e) { m.close(); toast(e.message, true); }
}

function renderRequestModal(m, r, reload) {
  const u = state.user;
  const isAdmin = u.role === 'admin';
  const canGen = isAdmin || u.role === 'desainer';
  const canDesign = canGen || u.role === 'manager_desain';
  const mine = r.approvals.find(a => a.role === u.role);
  const canSign = APPROVERS.includes(u.role) && (r.status === 'pending' || r.status === 'rejected');
  const suppliers = [...new Set(r.items.map(i => i.supplier))].filter(sp => sp !== UNDECIDED);
  const undecided = r.items.filter(i => i.supplier === UNDECIDED).length;
  const editable = !['sent', 'done', 'cancelled'].includes(r.status);
  const canPR = ['admin', 'purchasing'].includes(u.role);
  const staffItem = ['admin', 'desainer', 'manager_desain', 'purchasing'].includes(u.role);
  const ownOpen = r.requester_id === u.id && ['pending', 'rejected'].includes(r.status) && !r.approvals.some(a => a.decision === 'approved');
  const itemOpen = it => editable && !it.pr_id;
  const canEditItem = it => itemOpen(it) && (staffItem || ownOpen);
  const canDeleteItem = it => itemOpen(it) && (isAdmin || ownOpen) && r.items.length > 1;
  const actCol = editable && ((canGen || canDesign) || r.items.some(it => canEditItem(it) || canDeleteItem(it)));
  $('.modal-head h2', m.el).innerHTML = `${esc(r.number)} ${badge(r.status)}`;
  $('.modal-body', m.el).innerHTML = `
    ${progressFull(r)}
    ${r.delivered_note ? `<div class="callout ok small"><b>Catatan pengiriman:</b> ${esc(r.delivered_note)}</div>` : ''}
    <dl class="kv">
      <dt>Pemohon</dt><dd>${esc(r.requester_name)}${r.division ? ` · ${esc(r.division)}` : ''}</dd>
      <dt>Tanggal request</dt><dd>${fmtDate(r.request_date)}</dd>
      ${r.needed_date ? `<dt>Dibutuhkan</dt><dd>${fmtDate(r.needed_date)}</dd>` : ''}
      ${r.notes ? `<dt>Catatan</dt><dd style="font-weight:400">${esc(r.notes)}</dd>` : ''}
      ${r.status_note ? `<dt>Catatan status</dt><dd style="font-weight:400">${esc(r.status_note)}</dd>` : ''}
    </dl>
    <div class="card"><div class="table-wrap"><table class="t cards-sm items-t"><thead><tr><th></th><th>Sticker</th><th>Ukuran</th><th>Jumlah</th><th>Supplier</th><th>Batch / Exp</th>${actCol ? '<th></th>' : ''}</tr></thead><tbody>
    ${r.items.map(it => `<tr class="${it.item_status === 'rejected' ? 'item-rejected' : ''}">
      <td class="cell-thumb">${it.drive_file_id ? `<span class="thumb lg" ${bgThumb(it.drive_file_id, 300)} data-zoom="${esc(it.drive_file_id)}" data-caption="${esc(it.variant_name)}"></span>` : '<span class="thumb lg thumb-manual">✍️</span>'}</td>
      <td class="cell-main"><div class="small muted">${esc(it.brand)} ${pkgBadge(it.package_type)} ${it.is_manual ? '<span class="tag manual">Input manual</span>' : ''}</div><b>${esc(it.product_code ? it.product_code + '. ' : '')}${esc(it.product_name)}</b><div class="small">${esc(it.variant_name)}${it.volume ? ' · ' + esc(it.volume) : ''}</div>
        ${it.item_status === 'rejected' ? `<div class="rejnote"><b>Desain ditolak</b>${it.rejected_by ? ` oleh ${esc(it.rejected_by)}` : ''}: ${esc(it.reject_note || '-')}${ownOpen ? '<br><span class="small">Perbaiki lewat <b>Ubah</b> untuk mengajukan desain ini lagi, atau <b>Hapus</b>.</span>' : ''}</div>` : ''}
        ${it.pr_number ? `<div class="small"><span class="tag">PR ${esc(it.pr_number)}</span></div>` : ''}
        ${it.notes ? `<div class="small muted">Catatan pemohon: ${esc(it.notes)}</div>` : ''}
        ${it.vendor_note ? `<div class="vnote"><b>Catatan desain untuk vendor:</b> ${esc(it.vendor_note)}</div>` : ''}
        <div class="row small" style="margin-top:4px">${it.drive_link ? `<a href="${esc(it.drive_link)}" target="_blank" rel="noopener">${ICON.drive} File mentah</a>` : ''}
        ${it.final_link ? `<a href="${esc(it.final_link)}" target="_blank" rel="noopener"><b>${ICON.pdf} File siap cetak</b> <span class="muted">(link dari desainer)</span></a>`
          : (it.batches || []).length > 1 ? `<span><b>${ICON.pdf} ${it.batches.length} file siap cetak</b> <span class="muted">(lihat kolom Batch)</span></span>`
          : it.generated_uuid ? `<a href="/files/${esc(it.generated_uuid)}/${encodeURIComponent(it.generated_name)}" target="_blank" rel="noopener"><b>${ICON.pdf} File siap cetak</b></a>` : ''}</div>
        ${it.design_edited_by ? `<div class="small muted">Diedit tim desain: ${esc(it.design_edited_by)} · ${fmtDate(it.design_edited_at, true)}</div>` : ''}</td>
      <td data-label="Ukuran">${it.dimension ? `<span class="dim">${esc(it.dimension)}</span>` : '-'}${it.orig_dimension && it.orig_dimension !== it.dimension ? `<div class="small muted">semula: <s>${esc(it.orig_dimension)}</s></div>` : ''}</td>
      <td data-label="Jumlah"><b>${fmtNum(it.qty)}</b> pcs</td><td data-label="Supplier"><div>${supHtml(it.supplier)}</div>${canPR && editable ? `<button class="btn sm ${it.supplier === UNDECIDED ? 'accent' : 'ghost'}" data-sup="${it.id}" style="margin-top:4px">${it.supplier === UNDECIDED ? 'Pilih supplier' : 'Ubah'}</button>` : ''}</td>
      <td data-label="Batch / Exp" class="mono small" style="white-space:nowrap">${it.batch_mode === 'none' ? '<span class="tag nobatch" style="font-family:inherit">Tanpa batch & expired</span>'
        : (it.batches || []).length > 1 ? `<div style="font-family:inherit" class="small"><b>${it.batches.length} batch</b></div>${it.batches.map(b => `<div>${esc(b.batch)} · ${esc(b.exp)} · <span style="font-family:inherit">${fmtNum(b.qty || 0)} pcs</span>${b.uuid ? ` <a href="/files/${esc(b.uuid)}" target="_blank" rel="noopener" style="font-family:inherit">PDF</a>` : ''}</div>`).join('')}`
        : it.batch_number || it.exp_code ? `BN ${esc(it.batch_number || '-')}<br>EXP ${esc(it.exp_code || '-')}`
        : `<span class="${it.design_ready ? 'muted' : 'tag warn'}" style="font-family:inherit">Belum diproses desain</span>`}</td>
      ${actCol ? `<td><div class="stack" style="gap:6px">${canGen ? (it.variant_id && it.file_type === 'pdf' ? `<button class="btn sm ${it.design_ready ? '' : 'primary'}" data-gen="${it.id}">${it.generated_uuid ? 'Ubah' : 'Proses'} Batch & File Cetak</button>`
        : `<button class="btn sm ${it.design_ready ? '' : 'primary'}" data-bn="${it.id}">Catat Batch/Exp</button>${it.batch_mode === 'none' ? '' : `<button class="btn sm" data-nb="${it.id}">Tanpa batch & expired</button>`}`) : ''}
        ${canDesign ? `<button class="btn sm" data-ded="${it.id}">Edit detail & catatan</button>` : ''}
        ${canEditItem(it) ? `<button class="btn sm" data-iedit="${it.id}">Ubah ${ownOpen && !staffItem ? '' : 'jumlah'}</button>` : ''}
        ${canDeleteItem(it) ? `<button class="btn sm danger" data-idel="${it.id}">Hapus desain</button>` : ''}
        ${staffItem && itemOpen(it) ? (it.item_status === 'rejected' ? `<button class="btn sm" data-irestore="${it.id}">Aktifkan lagi</button>` : `<button class="btn sm danger ghost" data-irej="${it.id}">Tolak desain ini</button>`) : ''}</div></td>` : ''}
    </tr>`).join('')}</tbody></table></div></div>
    <div><h3 style="margin-bottom:8px">Persetujuan & tanda tangan</h3>
      <div class="approvals">${APPROVERS.map(role => {
        const a = r.approvals.find(x => x.role === role);
        return `<div class="ap ${a ? a.decision : ''}"><div class="role">${ROLE[role]}</div>
          <div style="display:grid;place-items:center">${a?.decision === 'approved' && a.signature ? `<img src="${a.signature}" alt="Tanda tangan ${esc(a.user_name)}">`
            : a?.decision === 'rejected' ? `<div style="color:var(--danger);font-weight:700">DITOLAK</div><div class="small">${esc(a.note)}</div>` : '<span class="muted small">Belum ditandatangani</span>'}</div>
          <div class="nm">${a ? esc(a.user_name) : '—'}<div class="small muted" style="font-weight:400">${a ? fmtDate(a.signed_at, true) : ''}${a?.decision === 'approved' && a.note ? ' · ' + esc(a.note) : ''}</div></div></div>`;
      }).join('')}</div>
    </div>
    ${r.status === 'approved' && canPR ? '<div class="callout ok">Desainer & Purchasing sudah ACC. Buat <b>Purchase Request</b> untuk tiap vendor di bawah, kirim ke vendor, lalu tandai <b>Naik Cetak</b>.</div>' : ''}
    ${undecided ? `<div class="callout warn">${undecided} item belum punya supplier (pemohon memilih “belum tahu”). ${canPR ? 'Klik <b>Pilih supplier</b> pada item tersebut sebelum membuat Purchase Request / menandai Naik Cetak.' : 'Tim Purchasing akan memilih suppliernya.'}</div>` : ''}
    ${canPR ? `<div class="card card-pad stack">
      <div class="row between"><h3>Purchase Request ke vendor</h3>
        ${['approved', 'sent', 'done'].includes(r.status) ? `<div class="row">${suppliers.map(sp => `<button class="btn sm primary" data-pr="${esc(sp)}">+ PR ${esc(sp.replace(/^Lainnya:\s*/, ''))}</button>`).join('')}</div>`
          : '<span class="small muted">Tersedia setelah request disetujui 3 pihak.</span>'}</div>
      ${r.purchase_requests.length ? `<div class="table-wrap"><table class="t"><tbody>${r.purchase_requests.map(p => `<tr>
        <td><b class="mono">${esc(p.number)}</b><div class="small muted">${fmtDate(p.pr_date)} · dibuat ${esc(p.created_by_name)}</div></td>
        <td>${esc(p.vendor_name)}</td>
        <td style="text-align:right"><a class="btn sm" href="/api/purchase-requests/${p.id}/pdf" target="_blank" rel="noopener">${ICON.pdf} Lihat PDF</a>
          <a class="btn sm" href="/api/purchase-requests/${p.id}/pdf?download=1">Download</a></td></tr>`).join('')}</tbody></table></div>`
        : '<div class="small muted">Belum ada Purchase Request.</div>'}
    </div>` : ''}
    ${r.items.some(i => i.is_manual) ? '<div class="callout warn">Ada item <b>input manual</b> (produk/brand belum ada di database). Siapkan file cetaknya dan tambahkan produknya ke katalog bila perlu.</div>' : ''}
    ${['pending', 'rejected'].includes(r.status) && r.items.some(i => !i.design_ready) ? `<div class="callout warn"><b>${r.items.filter(i => !i.design_ready).length} sticker belum diproses tim desain.</b>
      ${canGen ? 'Untuk setiap sticker, klik <b>Proses Batch & File Cetak</b>: buat nomor batch & expired, atau hilangkan centang bila kemasan dicetak <b>tanpa</b> batch & expired (tulisan BN/EXP akan dihapus dari file). ACC baru bisa dilakukan setelah semua sticker diproses.'
        : 'ACC Desainer & Purchasing baru bisa dilakukan setelah tim desain membuat nomor batch & expired, atau menandai sticker yang dicetak tanpa batch & expired.'}</div>` : ''}`;
  const foot = [];
  foot.push(`<a class="btn" href="/api/requests/${r.id}/pdf" target="_blank" rel="noopener">${ICON.pdf} Ringkasan PDF</a>`);
  if (suppliers.length > 1) foot.push(`<select class="input" id="pdf-sup" style="width:auto"><option value="">PDF per supplier…</option>${suppliers.map(s => `<option>${esc(s)}</option>`).join('')}</select>`);
  if (canSign) foot.push(`<button class="btn danger" id="rej">Tolak</button><button class="btn primary" id="sign">${mine ? 'Ubah' : 'ACC &'} Tanda Tangan</button>`);
  if (canPR && r.status === 'approved') foot.push('<button class="btn primary" data-st="sent">Tandai Naik Cetak</button>');
  if (canPR && ['sent', 'approved'].includes(r.status)) foot.push(`<button class="btn ${r.status === 'sent' ? 'accent' : ''}" data-st="done">Tandai Terkirim</button>`);
  if (isAdmin && ['rejected', 'approved'].includes(r.status)) foot.push('<button class="btn" id="reopen">Ajukan Ulang Persetujuan</button>');
  if ((isAdmin || r.requester_id === u.id) && r.status === 'pending') foot.push('<button class="btn danger" id="cancel">Batalkan Request</button>');
  let footEl = $('.modal-foot', m.el);
  if (!footEl) { footEl = document.createElement('div'); footEl.className = 'modal-foot'; $('.modal', m.el).appendChild(footEl); }
  footEl.style.flexWrap = 'wrap';
  footEl.innerHTML = foot.join('');

  $('#pdf-sup', m.el)?.addEventListener('change', e => { if (e.target.value) window.open(`/api/requests/${r.id}/pdf?supplier=${encodeURIComponent(e.target.value)}`, '_blank'); e.target.value = ''; });
  $$('[data-ded]', m.el).forEach(b => b.onclick = () => openDesignEdit(r.items.find(x => x.id === +b.dataset.ded), reload));
  $$('[data-iedit]', m.el).forEach(b => b.onclick = () => openItemEdit(r.items.find(x => x.id === +b.dataset.iedit), { own: ownOpen && !staffItem, canSupplier: ownOpen || canPR }, reload));
  $$('[data-idel]', m.el).forEach(b => b.onclick = () => {
    const it = r.items.find(x => x.id === +b.dataset.idel);
    if (!confirm(`Hapus desain "${it.product_name}" dari request ini? Desain lain tetap diproses.`)) return;
    busy(b, async () => { await api('/api/request-items/' + it.id, { method: 'DELETE' }); toast('Desain dihapus dari request'); await reload(); refreshList(); });
  });
  $$('[data-irej]', m.el).forEach(b => b.onclick = () => {
    const it = r.items.find(x => x.id === +b.dataset.irej);
    const mm = modal('Tolak satu desain', `<div><b>${esc(it.product_code ? it.product_code + '. ' : '')}${esc(it.product_name)}</b><div class="small muted">${esc(it.variant_name)} · ${fmtNum(it.qty)} pcs</div></div>
      <div class="callout small">Hanya desain ini yang ditolak — desain lain di request tetap diproses. Pemohon melihat alasannya dan bisa memperbaiki lalu mengajukannya lagi.</div>
      <label class="f">Alasan penolakan<textarea class="input" id="rj-note" placeholder="mis. file belum revisi, ukuran salah, stok masih ada"></textarea></label>`,
    { foot: '<button class="btn" data-close>Batal</button><button class="btn danger" id="rj-ok">Tolak desain ini</button>' });
    $('#rj-ok', mm.el).onclick = e => busy(e.target, async () => {
      const res = await api(`/api/request-items/${it.id}/reject`, { method: 'POST', body: { note: $('#rj-note', mm.el).value } });
      mm.close(); toast(res.all_rejected ? 'Semua desain ditolak — request ditolak' : 'Desain ditolak'); await reload(); refreshList();
    });
  });
  $$('[data-irestore]', m.el).forEach(b => b.onclick = () => busy(b, async () => {
    await api(`/api/request-items/${b.dataset.irestore}/restore`, { method: 'POST' }); toast('Desain diaktifkan lagi'); await reload(); refreshList();
  }));
  $$('[data-gen]', m.el).forEach(b => b.onclick = () => {
    const it = r.items.find(x => x.id === +b.dataset.gen);
    if (!it.variant_id) return toast('Sticker asli sudah tidak ada di katalog.', true);
    openGenerator({ variantId: it.variant_id, title: `${it.product_code ? it.product_code + '. ' : ''}${it.product_name} — ${it.variant_name}`, itemId: it.id, qty: it.qty, batches: it.batches, onDone: reload });
  });
  $('#sign', m.el)?.addEventListener('click', () => {
    const pendingItems = r.items.filter(i => !i.design_ready);
    if (pendingItems.length) return toast(`Belum bisa ACC: ${pendingItems.length} sticker belum diproses (batch & expired / tanpa batch).`, true);
    openSign(r, reload);
  });
  $$('[data-nb]', m.el).forEach(b => b.onclick = () => {
    const it = r.items.find(x => x.id === +b.dataset.nb);
    if (!confirm(`Tandai "${it.product_name}" dicetak TANPA nomor batch & expired?`)) return;
    busy(b, async () => { await api(`/api/request-items/${it.id}/batch-mode`, { method: 'PUT', body: { mode: 'none' } }); toast('Ditandai tanpa batch & expired'); await reload(); });
  });
  $$('[data-bn]', m.el).forEach(b => b.onclick = () => {
    const it = r.items.find(x => x.id === +b.dataset.bn);
    const mm = modal('Catat Batch & Expired', `<div class="callout small">Item ini tidak punya file PDF di database, jadi nomor hanya dicatat (tidak di-generate ke file). Format: <span class="mono">NNN BB TT SKU</span>, mis. <span class="mono">0011226A28</span>.</div>
      <div class="grid2"><label class="f">Nomor batch<input class="input mono" id="mb" value="${esc(it.batch_number || '')}"></label>
      <label class="f">Kode expired<input class="input mono" id="me" value="${esc(it.exp_code || '')}"></label></div>`,
    { foot: '<button class="btn" data-close>Batal</button><button class="btn primary" id="ok">Simpan</button>' });
    $('#ok', mm.el).onclick = e => busy(e.target, async () => {
      await api('/api/request-items/' + it.id, { method: 'PUT', body: { batch_number: $('#mb', mm.el).value, exp_code: $('#me', mm.el).value } });
      mm.close(); toast('Tersimpan'); await reload();
    });
  });
  $$('[data-pr]', m.el).forEach(b => b.onclick = () => openVendorPR(b.dataset.pr, { focusRequest: r.id }, reload));
  $$('[data-sup]', m.el).forEach(b => b.onclick = () => {
    const it = r.items.find(x => x.id === +b.dataset.sup);
    const cur = it.supplier.startsWith('Lainnya: ') ? 'Lainnya' : it.supplier;
    const mm = modal('Pilih supplier', `
      <div><div class="small muted">${esc(it.brand)}</div><b>${esc(it.product_code ? it.product_code + '. ' : '')}${esc(it.product_name)}</b>
        <div class="small">${pkgBadge(it.package_type, true)} ${esc(it.variant_name || '')} · ${fmtNum(it.qty)} pcs</div></div>
      <label class="f">Supplier<select class="input" id="sp-sel">${suppliersFor(it.package_type || 'sticker').filter(sp => sp !== UNDECIDED).map(sp => `<option ${sp === cur ? 'selected' : ''}>${esc(sp)}</option>`).join('')}</select></label>
      <label class="f ${cur === 'Lainnya' ? '' : 'hidden'}" id="sp-other-w">Nama supplier lainnya<input class="input" id="sp-other" value="${esc(it.supplier.replace(/^Lainnya:\s*/, '') !== it.supplier ? it.supplier.replace(/^Lainnya:\s*/, '') : '')}"></label>`,
    { foot: '<button class="btn" data-close>Batal</button><button class="btn primary" id="sp-ok">Simpan supplier</button>' });
    $('#sp-sel', mm.el).onchange = e => $('#sp-other-w', mm.el).classList.toggle('hidden', e.target.value !== 'Lainnya');
    $('#sp-ok', mm.el).onclick = e => busy(e.target, async () => {
      await api('/api/request-items/' + it.id, { method: 'PUT', body: { supplier: $('#sp-sel', mm.el).value, supplier_other: $('#sp-other', mm.el).value } });
      mm.close(); toast('Supplier disimpan'); await reload(); refreshList();
    });
  });
  $('#rej', m.el)?.addEventListener('click', () => openReject(r, reload));
  $$('[data-st]', footEl).forEach(b => b.onclick = () => {
    const done = b.dataset.st === 'done';
    const mm = modal(done ? 'Tandai Terkirim' : 'Tandai Naik Cetak', `
      <p class="muted" style="margin:0">${done ? 'Isi bila barang hasil cetak sudah dikirim / diterima.' : 'Isi bila request sudah diteruskan ke vendor dan mulai dicetak.'}</p>
      <div class="grid2"><label class="f">${done ? 'Tanggal terkirim' : 'Tanggal naik cetak'}<input class="input" type="date" id="st-date" value="${todayStr()}"></label>
      <label class="f">Catatan <span class="hint">(opsional)</span><input class="input" id="st-note" placeholder="${done ? 'mis. diterima Tim Gudang, 2 koli' : 'mis. PR dikirim via WA'}"></label></div>`,
    { foot: `<button class="btn" data-close>Batal</button><button class="btn primary" id="st-ok">${done ? 'Tandai Terkirim' : 'Tandai Naik Cetak'}</button>` });
    $('#st-ok', mm.el).onclick = e => busy(e.target, async () => {
      await api(`/api/requests/${r.id}/status`, { method: 'POST', body: { status: b.dataset.st, date: $('#st-date', mm.el).value, note: $('#st-note', mm.el).value } });
      mm.close(); toast('Progress diperbarui'); await reload(); refreshList();
    });
  });
  $('#reopen', m.el)?.addEventListener('click', e => { if (confirm('Hapus semua tanda tangan dan ajukan ulang persetujuan?')) busy(e.target, async () => { await api(`/api/requests/${r.id}/reopen`, { method: 'POST' }); await reload(); refreshList(); }); });
  $('#cancel', m.el)?.addEventListener('click', e => { if (confirm('Batalkan request ini?')) busy(e.target, async () => { await api(`/api/requests/${r.id}/cancel`, { method: 'POST' }); await reload(); refreshList(); }); });
}
function refreshList() {
  const n = route()[0];
  if (['request', 'persetujuan', '', 'riwayat'].includes(n)) ROUTES[n].view($('.main')).then(refreshCounts).catch(() => {});
}

// Design team edits one request item: details (size etc.), note to vendor, replacement final-file link.
// Only this request is changed — the catalog and the original Google Drive file are not touched.
function openDesignEdit(it, reload) {
  const m = modal('Edit detail sticker untuk request ini', `
    <div><div class="muted small">${esc(it.brand)}</div><b>${esc(it.product_code ? it.product_code + '. ' : '')}${esc(it.product_name)}</b></div>
    <div class="callout small">Perubahan di sini hanya berlaku untuk request ini (ringkasan PDF & Purchase Request ke vendor). Katalog dan file asli di Google Drive <b>tidak</b> diubah.</div>
    <div class="grid2">
      <label class="f">Nama variasi / keterangan<input class="input" id="d-var" value="${esc(it.variant_name)}"></label>
      <label class="f">Ukuran sticker<input class="input mono" id="d-dim" value="${esc(it.dimension)}" placeholder="mis. 8,5 x 7 cm"></label>
      <label class="f">Volume / isi<input class="input" id="d-vol" value="${esc(it.volume || '')}"></label>
    </div>
    ${it.orig_dimension && it.orig_dimension !== it.dimension ? `<div class="small muted">Ukuran semula dari katalog: ${esc(it.orig_dimension)}</div>` : ''}
    <label class="f">Catatan untuk vendor <span class="hint">tercetak di Purchase Request</span><textarea class="input" id="d-note" placeholder="mis. bahan vinyl glossy, potong kiss-cut, warna mengikuti proof terakhir">${esc(it.vendor_note || '')}</textarea></label>
    <label class="f">Link file siap cetak <span class="hint">isi bila file jadi diganti / diperbaiki — kosongkan untuk memakai file hasil generator</span>
      <input class="input mono" id="d-link" value="${esc(it.final_link || '')}" placeholder="https://drive.google.com/file/d/…/view"></label>
    ${it.generated_uuid ? `<div class="small muted">File hasil generator saat ini: <a href="/files/${esc(it.generated_uuid)}" target="_blank" rel="noopener">${location.origin}/files/${esc(it.generated_uuid)}</a></div>` : ''}
    <div class="small muted">Pastikan link Google Drive dibagikan “Siapa saja yang memiliki link” agar vendor bisa membukanya.</div>`,
  { wide: true, foot: '<button class="btn" data-close>Batal</button><button class="btn primary" id="d-save">Simpan</button>' });
  $('#d-save', m.el).onclick = e => busy(e.target, async () => {
    await api(`/api/request-items/${it.id}/design`, { method: 'PUT', body: {
      variant_name: $('#d-var', m.el).value, dimension: $('#d-dim', m.el).value, volume: $('#d-vol', m.el).value,
      vendor_note: $('#d-note', m.el).value, final_link: $('#d-link', m.el).value.trim(),
    } });
    toast('Detail item disimpan'); m.close(); reload();
  });
}

async function openSign(r, reload) {
  const saved = (await api('/api/me/signature')).signature;
  const isDesignRole = ['desainer', 'manager_desain', 'admin'].includes(state.user.role);
  const m = modal(`ACC & tanda tangan — ${esc(ROLE[state.user.role])}`, `
    <p class="muted" style="margin:0">Dengan menandatangani, Anda menyetujui request <b>${esc(r.number)}</b> (${r.items.length} item, ${fmtNum(r.items.reduce((a, b) => a + b.qty, 0))} pcs) untuk diteruskan ke vendor.</p>
    <canvas class="sigpad" id="pad"></canvas>
    <div class="row between"><button class="btn sm" id="clr" type="button">Hapus</button>
      <label class="row small"><input type="checkbox" id="save" ${saved ? '' : 'checked'}> Simpan sebagai tanda tangan saya</label></div>
    ${isDesignRole ? `<div class="stack" style="gap:8px"><h3 style="margin:4px 0 0">Catatan per sticker untuk vendor <span class="hint">(opsional)</span></h3>
      ${r.items.map(it => `<label class="f"><span><b>${esc(it.product_code ? it.product_code + '. ' : '')}${esc(it.product_name)}</b> <span class="muted small">${esc(it.variant_name)} · ${esc(it.dimension || '-')}</span></span>
        <textarea class="input" data-vn-item="${it.id}" rows="2" placeholder="mis. bahan vinyl glossy, kiss-cut, warna sesuai proof">${esc(it.vendor_note || '')}</textarea></label>`).join('')}
      <div class="small muted">Ukuran / link file jadi bisa diedit lewat tombol <b>Edit detail & catatan</b> pada tiap sticker.</div></div>` : ''}
    <label class="f">Catatan persetujuan <span class="hint">(opsional)</span><input class="input" id="note"></label>`,
  { wide: isDesignRole, foot: '<button class="btn" data-close>Batal</button><button class="btn primary" id="ok">Setujui & Tanda Tangani</button>' });
  const pad = signaturePad($('#pad', m.el));
  if (saved) pad.load(saved);
  $('#clr', m.el).onclick = () => pad.clear();
  $('#ok', m.el).onclick = e => busy(e.target, async () => {
    if (pad.isEmpty()) throw new Error('Silakan buat tanda tangan terlebih dahulu.');
    for (const ta of $$('[data-vn-item]', m.el)) {
      const it = r.items.find(x => x.id === +ta.dataset.vnItem);
      if (it && ta.value.trim() !== (it.vendor_note || '')) await api(`/api/request-items/${it.id}/design`, { method: 'PUT', body: { vendor_note: ta.value.trim() } });
    }
    await api(`/api/requests/${r.id}/approve`, { method: 'POST', body: { decision: 'approved', signature: pad.toDataURL(), save_signature: $('#save', m.el).checked, note: $('#note', m.el).value } });
    m.close(); toast('Request disetujui & ditandatangani'); await reload(); refreshList();
  });
}
function openReject(r, reload) {
  const m = modal('Tolak request', `<label class="f">Alasan penolakan<textarea class="input" id="note" placeholder="mis. ukuran sticker salah, jumlah terlalu banyak"></textarea></label>`,
    { foot: '<button class="btn" data-close>Batal</button><button class="btn danger" id="ok">Tolak Request</button>' });
  $('#ok', m.el).onclick = e => busy(e.target, async () => {
    await api(`/api/requests/${r.id}/approve`, { method: 'POST', body: { decision: 'rejected', note: $('#note', m.el).value } });
    m.close(); toast('Request ditolak'); await reload(); refreshList();
  });
}

// ---------------- batch / exp generator (POB/KO/PD/001.01) ----------------
function addMonthsLabel(prodDate, months) {
  const m = /^(\d{4})-(\d{2})/.exec(prodDate || ''); const n = parseInt(months, 10);
  if (!m || !(n > 0)) return '';
  const t = +m[1] * 12 + (+m[2] - 1) + n + 1;
  return `${String(t % 12 + 1).padStart(2, '0')}-${Math.floor(t / 12)}`;
}
function openGenerator({ variantId, title, itemId, qty = 0, batches = [], onDone }) {
  const isAdmin = state.user.role === 'admin';
  const todayStr = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const m = modal('Nomor Batch & File Cetak', `
    <div><div class="muted small">Sticker</div><b>${esc(title)}</b></div>
    <div class="callout" id="g-detect"><span class="spin"></span> Membaca nomor batch & expired yang ada di file sticker…</div>
    <label class="usebatch"><input type="checkbox" id="g-use" checked>
      <span><b>Sticker / kemasan ini mencantumkan nomor batch & expired</b><br><span class="small muted">Hilangkan centang bila kemasan ini dicetak <b>tanpa</b> nomor batch & expired.</span></span></label>
    <div class="callout warn hidden" id="g-nbinfo"><b>Tanpa nomor batch & expired.</b> Semua tulisan nomor batch & expired di file sticker — termasuk label seperti “BN.” dan “EXP.” — akan <b>dihapus</b> dari file siap cetak. File asli di Google Drive tidak berubah. Pilihan ini diingat untuk produk ini.</div>
    <div id="g-batchwrap">
    ${itemId && qty ? `<div class="splitbox">
      <div class="row between"><b>Pembagian batch</b><span class="small muted">Jumlah request: <b>${fmtNum(qty)} pcs</b></span></div>
      <div class="small muted">Satu request bisa dicetak dengan beberapa nomor batch (mis. ${fmtNum(qty)} pcs → beberapa batch). Isi jumlah batch, atau pcs per batch lalu klik <b>Bagi rata</b>; jumlah pcs, tanggal produksi & urutan tiap batch tetap bisa diubah.</div>
      <div class="row" style="align-items:flex-end">
        <label class="f" style="max-width:150px">Jumlah batch<input class="input" type="number" id="g-nparts" min="1" max="50" value="1"></label>
        <label class="f" style="max-width:180px">atau pcs per batch<input class="input" type="number" id="g-per" min="1" placeholder="mis. 1000"></label>
        <button class="btn sm" type="button" id="g-even">Bagi rata</button>
      </div>
      <div id="g-parts"></div>
    </div>` : ''}
    <div class="callout small">Format nomor batch: <span class="mono">NNN·BB·TT·SKU</span> — <b>3 digit urutan produksi</b>, 2 digit bulan, 2 digit tahun produksi, lalu kode SKU (mis. <span class="mono">0011126A28</span>).
      Cukup isi <b>tanggal produksi</b> dan <b>masa simpan (bulan)</b>; expired = tanggal produksi + masa simpan + 1 bulan cadangan. Urutan produksi berlanjut sepanjang tahun dan kembali ke 001 di tahun baru.</div>
    <div class="grid2">
      <label class="f">Tanggal produksi<input class="input" type="date" id="g-date" value="${todayStr}"></label>
      <label class="f">Kategori produk <span class="hint">ketentuan masa simpan</span><select class="input" id="g-cat"><option value="">Memuat…</option></select></label>
      <label class="f">Masa simpan <span class="hint">bulan — bisa diubah</span><input class="input" type="number" min="1" max="120" id="g-shelf" placeholder="36"></label>
      <div class="callout small" id="g-catnote" style="grid-column:1/-1;display:none"></div>
      <label class="f">Urutan produksi (tahun berjalan) <span class="hint" id="g-seqhint">otomatis</span><input class="input" type="number" min="1" max="999" id="g-seq"></label>
      <label class="f">Kode SKU produk <span class="hint" id="g-skuhint">dari Google Sheet</span><input class="input mono" id="g-sku" maxlength="3" placeholder="mis. A01" autocomplete="off"></label>
      <div class="seqinfo" id="g-seqinfo" style="grid-column:1/-1"></div>
    </div>
    <div class="plan" id="g-plan"><span class="spin"></span></div>
    ${isAdmin ? `<details class="small"><summary>Isi manual (khusus admin, di luar aturan POB)</summary>
      <div class="grid2" style="margin-top:8px">
        <label class="f">Nomor batch<input class="input mono" id="g-mbatch" autocomplete="off"></label>
        <label class="f">Kode expired<input class="input mono" id="g-mexp" autocomplete="off"></label></div>
      <button class="btn sm" type="button" id="g-mgo">Generate dengan isian manual</button></details>` : ''}
    </div>
    <div id="g-result"></div>`,
  { wide: true, foot: '<button class="btn" data-close>Tutup</button><button class="btn primary" id="g-go">Generate File Siap Cetak</button>' });
  api(`/api/variants/${variantId}/detect`, { method: 'POST', body: {} }).then(d => {
    const el = $('#g-detect', m.el);
    if (!d.found.length) { el.className = 'callout warn'; el.innerHTML = 'Teks batch / expired tidak terdeteksi di file ini (kemungkinan sudah di-outline atau sticker ini tidak memiliki nomor batch). Generate tetap bisa dicoba.'; return; }
    el.className = 'found';
    const ref = d.reference ? `<div class="small" style="margin-bottom:6px">📌 Memakai <a href="https://drive.google.com/file/d/${esc(d.reference.file_id)}/view" target="_blank" rel="noopener">file contoh</a> — posisi BN/EXP mengikuti file contoh persis${d.reference.template ? ' (BN/EXP berupa outline, diganti di area yang sama)' : ''}.</div>` : '';
    el.innerHTML = ref + `<div class="muted small">Terdeteksi di file (akan diganti):</div>` + d.found.map(f => `<div class="ln"><span class="k">${f.kind === 'batch' ? 'BATCH' : 'EXPIRED'}</span>${esc(f.text)}<span class="k" style="margin-left:auto">${esc((f.font || '').replace(/^[A-Z]{6}\+/, ''))}</span></div>`).join('');
  }).catch(e => { const el = $('#g-detect', m.el); el.className = 'callout err'; el.textContent = e.message; });

  let plan = null, seqTouched = false, timer = 0, reqNo = 0, catChosen = '', catFilled = false, useInit = false;
  const applyUse = () => {
    const use = $('#g-use', m.el).checked;
    $('#g-batchwrap', m.el).classList.toggle('hidden', !use);
    $('#g-nbinfo', m.el).classList.toggle('hidden', use);
    $('#g-go', m.el).textContent = use ? 'Generate File Siap Cetak' : 'Generate File Tanpa Batch & Expired';
  };
  $('#g-use', m.el).onchange = applyUse;
  const q = () => {
    const p = new URLSearchParams({ prod_date: $('#g-date', m.el).value, shelf_months: $('#g-shelf', m.el).value, sku_code: $('#g-sku', m.el).value.trim() });
    if (catChosen) p.set('shelf_category', catChosen);
    if (seqTouched && $('#g-seq', m.el).value) p.set('seq', $('#g-seq', m.el).value);
    if (itemId) p.set('request_item_id', itemId);
    return p;
  };
  async function refresh() {
    const my = ++reqNo;
    const el = $('#g-plan', m.el);
    try {
      const p = await api(`/api/variants/${variantId}/batch-plan?` + q());
      if (my !== reqNo) return;
      plan = p;
      if (!useInit) {
        useInit = true;
        const off = p.item_mode === 'none' || (!p.item_mode && p.no_batch);
        $('#g-use', m.el).checked = !off;
        applyUse();
      }
      if (!$('#g-shelf', m.el).value) $('#g-shelf', m.el).value = p.shelf_months;
      if (!catFilled && p.categories) {
        catFilled = true;
        const groups = [...new Set(p.categories.map(c => c.group))];
        $('#g-cat', m.el).innerHTML = groups.map(g => `<optgroup label="${esc(g)}">${p.categories.filter(c => c.group === g)
          .map(c => `<option value="${c.id}" ${c.id === p.category ? 'selected' : ''}>${esc(c.label)} — ${c.years} thn</option>`).join('')}</optgroup>`).join('');
      }
      const cat = p.categories?.find(c => c.id === p.category);
      const note = $('#g-catnote', m.el);
      if (cat) {
        note.style.display = '';
        const sug = p.suggestion;
        note.innerHTML = (p.category_source === 'suggested'
          ? `<b>Saran sistem:</b> ${esc(sug.label)} → masa simpan <b>${sug.years} tahun (${sug.years * 12} bulan)</b> <span class="muted">(${esc(sug.reason)})</span>.`
          : p.category_source === 'saved'
            ? `Kategori tersimpan untuk produk ini: <b>${esc(cat.label)}</b> — ketentuan ${cat.years} tahun (${cat.years * 12} bulan).`
            : `Kategori dipilih: <b>${esc(cat.label)}</b> — ketentuan ${cat.years} tahun (${cat.years * 12} bulan).`) +
          `<br>Mohon <b>konfirmasi</b> kategori & masa simpan di atas sebelum generate. Keduanya bisa diubah.` +
          (+$('#g-shelf', m.el).value !== cat.years * 12 ? `<br><span style="color:var(--danger)">Masa simpan yang diisi (${esc($('#g-shelf', m.el).value)} bulan) berbeda dari ketentuan kategori (${cat.years * 12} bulan).</span>` : '');
      }
      if (!seqTouched) $('#g-seq', m.el).value = p.seq;
      $('#g-seqhint', m.el).textContent = p.seq_suggestion ? `saran: ${p.seq_suggestion.seq}` : '';
      const pad2 = n => String(n).padStart(3, '0');
      const h = p.history || [], last = h[0], yl = p.year_last;
      $('#g-seqinfo', m.el).innerHTML = `
        <div class="seq-cards">
          <div class="seq-card"><div class="k">Produk ini terakhir diproduksi</div>
            ${last ? `<div class="v mono">BN. ${esc(last.batch)}</div><div class="s">Produksi ke-<b>${pad2(last.seq)}</b> · ${esc(last.month_label)}${last.qty ? ' · ' + esc(last.qty) : ''}</div>`
              : `<div class="v">Belum ada</div><div class="s">${p.sku_code ? 'Belum pernah diberi nomor batch untuk SKU ' + esc(p.sku_code) : 'Isi Kode SKU dulu'}</div>`}</div>
          <div class="seq-card"><div class="k">Urutan terakhir ${p.seq_scope === 'global' ? 'semua produk' : 'produk ini'} di tahun ${esc(p.year || '')}</div>
            <div class="v mono">${yl ? pad2(yl.seq) : '—'}</div><div class="s">${yl ? 'BN. ' + esc(yl.batch) + ' · ' + esc(yl.month_label) + ' · ' + esc(yl.source) : 'Belum ada produksi di tahun ' + esc(p.year || '') + ' → mulai dari 001'}</div></div>
          <div class="seq-card hl"><div class="k">Saran urutan berikutnya</div>
            <div class="v mono">${p.seq_suggestion ? pad2(p.seq_suggestion.seq) : '—'}</div><div class="s">${esc(p.seq_suggestion?.reason || '')}</div></div>
        </div>
        ${h.length ? `<details class="small seq-hist"${h.length ? '' : ''}><summary>Riwayat nomor batch produk ini (${h.length} terakhir)</summary>
          <table class="t mini"><thead><tr><th>Batch</th><th>Expired</th><th>Bulan produksi</th><th>Ke-</th><th>Jumlah</th><th>Sumber</th></tr></thead><tbody>
          ${h.map(x => `<tr><td class="mono">${esc(x.batch)}</td><td class="mono">${esc(x.exp || '-')}</td><td>${esc(x.month_label)}</td><td class="mono">${pad2(x.seq)}</td><td>${esc(x.qty || '-')}</td><td class="muted">${esc(x.source)}</td></tr>`).join('')}
          </tbody></table></details>` : ''}`;
      if (!$('#g-sku', m.el).value && p.sku_code) $('#g-sku', m.el).value = p.sku_code;
      $('#g-skuhint', m.el).innerHTML = p.sku_missing ? '<span style="color:var(--danger)">belum ada — isi kode SKU</span>' : 'dari Google Sheet';
      el.innerHTML = p.error ? `<div class="callout err">${esc(p.error)}</div>` : `
        <div class="plan-box"><div><div class="muted small">Nomor batch</div><div class="big mono">BN. ${esc(p.batch)}</div></div>
          <div><div class="muted small">Expired</div><div class="big mono">EXP. ${esc(p.exp)}</div></div></div>
        <div class="small muted">${esc(p.batch.slice(0, 3))} = produksi ke-${+p.batch.slice(0, 3)} ${p.seq_scope === 'global' ? 'semua produk' : 'produk ini'} di tahun ${esc(p.prod_date.slice(0, 4))} · ${esc(p.batch.slice(3, 5))} = bulan produksi · ${esc(p.batch.slice(5, 7))} = tahun · ${esc(p.batch.slice(7))} = kode SKU.
          Expired = ${esc(p.prod_date.slice(5, 7))}-${esc(p.prod_date.slice(0, 4))} + ${p.shelf_months} bulan + 1 bulan cadangan.</div>
        ${p.duplicate ? `<div class="callout warn">Nomor batch ini <b>sudah pernah dipakai</b> (tercatat di ${esc(p.duplicate)}). Ganti urutan produksi bila ini produksi yang berbeda.</div>` : ''}`;
    } catch (e) { if (my === reqNo) el.innerHTML = `<div class="callout err">${esc(e.message)}</div>`; }
  }
  const later = () => { clearTimeout(timer); timer = setTimeout(refresh, 250); };
  $('#g-date', m.el).oninput = () => { seqTouched = false; later(); };
  $('#g-shelf', m.el).oninput = later;
  $('#g-cat', m.el).onchange = e => {
    catChosen = e.target.value;
    const c = plan?.categories?.find(x => x.id === catChosen);
    if (c) $('#g-shelf', m.el).value = c.years * 12;
    later();
  };
  $('#g-seq', m.el).oninput = () => { seqTouched = true; later(); };
  $('#g-sku', m.el).oninput = e => { e.target.value = e.target.value.toUpperCase(); later(); };
  refresh();

  // ---- split production into several batches ----
  const p3 = n => String(n).padStart(3, '0');
  let parts = [];           // [{ qty, date, seq, touchedDate, touchedSeq }]
  const buildBN = (date, seq) => {
    const sku = $('#g-sku', m.el).value.trim().toUpperCase();
    const mm = (date || '').slice(5, 7), yy = (date || '').slice(2, 4);
    return /^[A-Z]\d{2}$/.test(sku) && mm && +seq > 0 ? `${p3(+seq)}${mm}${yy}${sku}` : '—';
  };
  function splitEven(n) {
    n = Math.max(1, Math.min(50, parseInt(n, 10) || 1));
    const base = Math.floor(qty / n), rest = qty - base * n;
    const old = parts;
    parts = Array.from({ length: n }, (_, i) => ({ qty: base + (i < rest ? 1 : 0), date: old[i]?.touchedDate ? old[i].date : '', seq: old[i]?.touchedSeq ? old[i].seq : '', touchedDate: !!old[i]?.touchedDate, touchedSeq: !!old[i]?.touchedSeq }));
    renderParts();
  }
  function renderParts() {
    const box = $('#g-parts', m.el);
    if (!box) return;
    if (parts.length <= 1) { box.innerHTML = ''; return; }
    const d0 = $('#g-date', m.el).value, s0 = +$('#g-seq', m.el).value || 1, shelf = $('#g-shelf', m.el).value;
    parts.forEach((pt, i) => { if (!pt.touchedDate) pt.date = d0; if (!pt.touchedSeq) pt.seq = s0 + i; });
    const total = parts.reduce((a, pt) => a + (+pt.qty || 0), 0);
    const bns = parts.map(pt => buildBN(pt.date, pt.seq));
    const dup = bns.filter((b, i) => b !== '—' && bns.indexOf(b) !== i).length;
    box.innerHTML = `<div class="table-wrap"><table class="t mini parts-t"><thead><tr><th>#</th><th>Jumlah (pcs)</th><th>Tanggal produksi</th><th>Urutan</th><th>Nomor batch</th><th>Expired</th></tr></thead><tbody>
      ${parts.map((pt, i) => `<tr><td>${i + 1}</td>
        <td><input class="input" type="number" min="1" data-pq="${i}" value="${esc(pt.qty)}"></td>
        <td><input class="input" type="date" data-pd="${i}" value="${esc(pt.date)}"></td>
        <td><input class="input" type="number" min="1" max="999" data-ps="${i}" value="${esc(pt.seq)}"></td>
        <td class="mono"><b>${esc(bns[i])}</b></td><td class="mono">${esc(addMonthsLabel(pt.date, shelf) || '—')}</td></tr>`).join('')}
      </tbody></table></div>
      <div class="row between small"><span>Total: <b style="color:${total === qty ? 'var(--ok)' : 'var(--danger)'}">${fmtNum(total)}</b> / ${fmtNum(qty)} pcs${total === qty ? ' ✓' : ` — ${total > qty ? 'kelebihan' : 'kurang'} ${fmtNum(Math.abs(qty - total))} pcs`}</span>
        ${dup ? '<span style="color:var(--danger)">Ada nomor batch yang sama — ubah urutan/tanggal.</span>' : `<span class="muted">${parts.length} file siap cetak akan dibuat (satu per batch).</span>`}</div>`;
    $$('[data-pq]', box).forEach(inp => inp.onchange = () => { parts[+inp.dataset.pq].qty = inp.value; renderParts(); });
    $$('[data-pd]', box).forEach(inp => inp.onchange = () => { Object.assign(parts[+inp.dataset.pd], { date: inp.value, touchedDate: true }); renderParts(); });
    $$('[data-ps]', box).forEach(inp => inp.onchange = () => { Object.assign(parts[+inp.dataset.ps], { seq: inp.value, touchedSeq: true }); renderParts(); });
  }
  if ($('#g-nparts', m.el)) {
    $('#g-nparts', m.el).onchange = e => splitEven(e.target.value);
    $('#g-even', m.el).onclick = () => {
      const per = parseInt($('#g-per', m.el).value, 10);
      const n = per > 0 ? Math.ceil(qty / per) : (parseInt($('#g-nparts', m.el).value, 10) || 1);
      $('#g-nparts', m.el).value = n;
      if (per > 0) {
        parts = Array.from({ length: n }, (_, i) => ({ qty: i < n - 1 ? per : qty - per * (n - 1), date: '', seq: '' }));
        renderParts();
      } else splitEven(n);
    };
    for (const id of ['#g-date', '#g-seq', '#g-shelf', '#g-sku']) $(id, m.el).addEventListener('input', () => setTimeout(renderParts, 0));
    if (batches && batches.length > 1) { // re-open an item that was already split
      parts = batches.map(b => ({ qty: b.qty, date: b.prod_date || '', seq: parseInt(String(b.batch).slice(0, 3), 10) || '', touchedDate: true, touchedSeq: true }));
      $('#g-nparts', m.el).value = parts.length;
      setTimeout(renderParts, 0);
    }
  }

  function showResult(r) {
    if (r.parts && r.parts.length > 1) {
      $('#g-result', m.el).innerHTML = `
        <div class="callout ok"><b>${r.parts.length} file siap cetak berhasil dibuat</b> — total ${fmtNum(r.parts.reduce((a, x) => a + (x.qty || 0), 0))} pcs.
          <br><span class="small">✅ Kualitas cetak tiap file dicek otomatis (gambar & ukuran halaman identik dengan file asli).</span></div>
        <div class="table-wrap"><table class="t mini"><thead><tr><th>#</th><th>Nomor batch</th><th>Expired</th><th>Jumlah</th><th>File</th></tr></thead><tbody>
          ${r.parts.map((x, i) => `<tr><td>${i + 1}</td><td class="mono"><b>${esc(x.batch)}</b></td><td class="mono">${esc(x.exp)}</td><td>${fmtNum(x.qty)} pcs</td>
            <td><a class="btn sm" href="/files/${esc(x.uuid)}?download=1">${ICON.pdf} Download</a> <a class="small" href="/files/${esc(x.uuid)}" target="_blank" rel="noopener">buka</a></td></tr>`).join('')}
        </tbody></table></div>`;
      toast(`${r.parts.length} file siap cetak dibuat`);
      onDone && onDone();
      return;
    }
    const q = r.quality;
    $('#g-result', m.el).innerHTML = `
      <div class="callout ok"><b>${r.batch || r.exp ? 'File siap cetak berhasil dibuat.' : 'File siap cetak TANPA nomor batch & expired berhasil dibuat.'}</b>
        ${r.replaced.map(x => x.removed ? `<br><s class="mono">${esc(x.before)}</s> → <b>dihapus</b>` : `<br><span class="mono">${esc(x.before)}</span> → <b class="mono">${esc(x.after)}</b>${x.stroke ? ' <span class="small">(stroke dipertahankan)</span>' : ''}`).join('')}
        ${q && q.original ? '<br><span class="small">Desain ini tidak memuat tulisan batch / expired — file asli dipakai apa adanya.</span>'
          : q ? `<br><span class="small">✅ Kualitas cetak terjaga: ${q.images ? `${q.images} gambar identik byte-per-byte dengan file asli (resolusi & warna tidak diubah)` : 'desain vektor tidak diubah (tidak ada gambar raster)'}, ukuran halaman sama dengan file asli.</span>` : ''}</div>
      <div class="row"><a class="btn primary" href="/files/${esc(r.uuid)}?download=1">${ICON.pdf} Download PDF</a><a class="btn" href="/files/${esc(r.uuid)}" target="_blank" rel="noopener">Buka di tab baru</a>
        <button class="btn" type="button" id="g-copy">Salin link</button><span class="muted small">${(r.size / 1024 / 1024).toFixed(2)} MB</span></div>
      <div class="mono small" style="word-break:break-all">${esc(r.url)}</div>
      <div id="g-prev"><button class="btn sm" type="button" id="g-prevbtn">Tampilkan pratinjau PDF</button></div>`;
    $('#g-prevbtn', m.el).onclick = () => { $('#g-prev', m.el).innerHTML = `<iframe class="preview-frame" src="/files/${esc(r.uuid)}#view=FitH" title="Pratinjau PDF"></iframe>`; };
    $('#g-copy', m.el).onclick = () => navigator.clipboard.writeText(r.url).then(() => toast('Link disalin'));
    toast('File siap cetak dibuat');
    onDone && onDone();
  }
  $('#g-go', m.el).onclick = e => busy(e.target, async () => {
    if (!$('#g-use', m.el).checked) {
      showResult(await api(`/api/variants/${variantId}/generate`, { method: 'POST', body: { mode: 'nobatch', request_item_id: itemId } }));
      return;
    }
    const body = { prod_date: $('#g-date', m.el).value, shelf_months: $('#g-shelf', m.el).value, seq: $('#g-seq', m.el).value, shelf_category: $('#g-cat', m.el).value,
      sku_code: $('#g-sku', m.el).value.trim(), request_item_id: itemId };
    if (parts.length > 1) {
      const total = parts.reduce((a, pt) => a + (+pt.qty || 0), 0);
      if (total !== qty) throw new Error(`Total pembagian ${fmtNum(total)} pcs harus sama dengan jumlah request ${fmtNum(qty)} pcs.`);
      body.parts = parts.map(pt => ({ qty: +pt.qty, prod_date: pt.date, seq: +pt.seq }));
      const r = await api(`/api/variants/${variantId}/generate`, { method: 'POST', body });
      showResult(r);
      return;
    }
    if (plan?.duplicate) {
      if (!confirm(`Nomor batch ${plan.batch} sudah pernah dipakai (${plan.duplicate}). Tetap gunakan nomor yang sama?`)) return;
      body.allow_duplicate = true;
    }
    showResult(await api(`/api/variants/${variantId}/generate`, { method: 'POST', body }));
    refresh();
  });
  $('#g-mgo', m.el)?.addEventListener('click', e => busy(e.target, async () => {
    showResult(await api(`/api/variants/${variantId}/generate`, { method: 'POST', body: { mode: 'manual', batch: $('#g-mbatch', m.el).value, exp: $('#g-mexp', m.el).value, request_item_id: itemId } }));
  }));
}

async function viewGenerator(main) {
  let sel = {};
  main.innerHTML = `
  <div class="page-head"><div><h1>Generator Nomor Batch & Expired</h1>
    <p>Pilih sticker, isi tanggal produksi & masa simpan — nomor batch dan expired dibuat otomatis sesuai POB, lalu teks di file PDF asli diganti (font Courier New) tanpa menurunkan kualitas gambar.</p></div></div>
  <div class="split">
    <div class="card card-pad stack" id="picker"></div>
    <div class="stack sticky">
      <div class="card card-pad stack"><h2>Sticker terpilih</h2><div id="gsel" class="muted">Belum ada sticker dipilih.</div>
        <button class="btn primary" id="gopen" disabled>Isi Batch & Exp →</button></div>
      <div class="card"><div class="card-head"><h2>Riwayat file yang dibuat</h2></div><div id="ghist"></div></div>
      <div class="card card-pad stack ${state.user.role === 'admin' ? '' : 'hidden'}"><h3>Font pengganti</h3><div id="gfont" class="small muted"></div>
        <div class="small muted">Upload file Courier New (C:\\Windows\\Fonts\\courbd.ttf untuk Bold, cour.ttf untuk Regular) agar hasil identik 100% dengan desain.</div>
        <div class="row"><label class="btn sm">Upload Courier New Bold<input type="file" accept=".ttf,.otf" data-w="bold" hidden></label>
          <label class="btn sm">Upload Courier New Regular<input type="file" accept=".ttf,.otf" data-w="regular" hidden></label></div></div>
    </div>
  </div>`;
  await stickerPicker($('#picker'), s => {
    sel = s;
    $('#gsel').innerHTML = s.variant ? `<div class="row"><span class="thumb lg" ${bgThumb(s.variant.drive_file_id, 300)} data-zoom="${esc(s.variant.drive_file_id)}"></span><div><b>${esc(s.product.code ? s.product.code + '. ' : '')}${esc(s.product.name)}</b><div class="small">${esc(s.variant.name)}</div>${s.variant.dimension ? `<span class="dim">${esc(s.variant.dimension)}</span>` : ''}</div></div>` : 'Pilih variasi sticker.';
    $('#gopen').disabled = !(s.variant && s.variant.file_type === 'pdf');
    if (s.variant && s.variant.file_type !== 'pdf') $('#gsel').insertAdjacentHTML('beforeend', '<div class="callout warn" style="margin-top:8px">Generator hanya untuk file PDF.</div>');
  });
  $('#gopen').onclick = () => openGenerator({ variantId: sel.variant.id, title: `${sel.product.code ? sel.product.code + '. ' : ''}${sel.product.name} — ${sel.variant.name}`, onDone: loadHist });
  const showFont = f => $('#gfont').innerHTML = f.isCourierNew ? `✅ Menggunakan Courier New (<span class="mono">${esc(f.bold)}</span>, <span class="mono">${esc(f.regular)}</span>)` : `Saat ini memakai <b>FreeMono</b> (mirip Courier New, gratis & bebas lisensi).`;
  if (state.user.role === 'admin') api('/api/generator/font').then(showFont);
  $$('input[type=file][data-w]').forEach(inp => inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    try { showFont(await api('/api/generator/font?weight=' + inp.dataset.w, { method: 'POST', body: f, headers: { 'Content-Type': 'application/octet-stream' } })); toast('Font tersimpan'); }
    catch (e) { toast(e.message, true); }
  });
  async function loadHist() {
    const rows = await api('/api/generated');
    $('#ghist').innerHTML = rows.length ? `<div class="table-wrap"><table class="t"><tbody>${rows.slice(0, 30).map(g => `<tr><td><b class="small">${esc(g.product_code ? g.product_code + '. ' : '')}${esc(g.product_name || g.file_name)}</b>
      <div class="mono small">BN ${esc(g.batch_number || '-')} · EXP ${esc(g.exp_code || '-')}</div><div class="muted small">${fmtDate(g.created_at, true)} · ${esc(g.created_by_name)}</div></td>
      <td><a class="btn sm" href="${esc(g.url)}?download=1">Download</a></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Belum ada.</div>';
  }
  loadHist();
}

// ---------------- catalog ----------------
async function viewCatalog(main) {
  const isAdmin = CATALOG_ROLES.includes(state.user.role); // boleh kelola katalog
  const brands = await getBrands(true);
  const sync = await api('/api/sync');
  main.innerHTML = `
  <div class="page-head"><div><h1>${isAdmin ? 'Kelola Katalog Sticker' : 'Katalog Sticker'}</h1>
    <p>Sumber: database Google Drive. ${sync.last_sync ? 'Sinkron terakhir ' + fmtDate(sync.last_sync, true) : ''}</p></div>
    ${isAdmin ? '<div class="row"><button class="btn" id="msync">⟳ Sinkron Master (Google Sheet)</button><button class="btn" id="sync">⟳ Sinkron dari Google Drive</button><button class="btn primary" id="addp">+ Tambah Produk Baru</button></div>' : ''}</div>
  ${isAdmin ? `<div class="callout" style="margin-bottom:16px">Sticker produk baru bisa ditambahkan dengan dua cara: <b>(1)</b> upload ke folder brand di Google Drive dengan format nama
    <span class="mono">KODE. Nama Produk</span> → klik <b>Sinkron</b>, atau <b>(2)</b> klik <b>Tambah Produk Baru</b> dan isi detail + link Google Drive-nya. Produk langsung muncul di sisi user.</div>
    <div id="sync-status"></div>` : ''}
  <div class="card">
    <div class="card-head"><div class="row">
      <select class="input" id="c-brand" style="width:auto"><option value="">Semua brand</option>${brands.map(b => `<option value="${b.id}">${esc(b.name)} (${b.product_count})</option>`).join('')}</select>
      <div class="search" style="min-width:280px">${ICON.search}<input class="input" id="c-q" placeholder="Cari produk / kode / nama file"></div>
      ${isAdmin ? '<label class="row small"><input type="checkbox" id="c-empty"> tampilkan produk tanpa file</label>' : ''}</div></div>
    <div id="master-status"></div><div id="c-list"></div>
  </div>`;
  let t;
  const load = async () => {
    const p = new URLSearchParams({ limit: 300 });
    if ($('#c-brand').value) p.set('brand_id', $('#c-brand').value);
    if ($('#c-q').value.trim()) p.set('q', $('#c-q').value.trim());
    if ($('#c-empty')?.checked) p.set('include_empty', 1);
    const rows = await api('/api/products?' + p);
    $('#c-list').innerHTML = rows.length ? `<div class="table-wrap"><table class="t"><thead><tr><th></th><th>Kode</th><th>Produk</th><th>Brand</th><th>Jenis</th><th>Ukuran</th><th>Variasi</th><th>Sumber</th></tr></thead><tbody>
      ${rows.map(p => `<tr class="click" data-p="${p.id}"><td><span class="thumb" ${bgThumb(p.thumb_file_id, 300)}></span></td><td class="mono"><b>${esc(p.code)}</b></td>
        <td><b>${esc(p.name)}</b>${p.master_category ? `<div class="small muted">${esc(p.master_category)}${p.master_id_produk ? ' · ID ' + esc(p.master_id_produk) : ''}</div>` : ''}${p.description ? `<div class="small muted">${esc(p.description)}</div>` : ''}</td><td>${esc(p.brand_name)}</td>
        <td>${(p.package_types || '').split(',').filter(Boolean).map(t => pkgBadge(t, true)).join(' ')}</td>
        <td class="mono small">${esc(p.dimensions || p.size_primary || '-')}</td><td>${p.variant_count}</td>
        <td><span class="badge">${p.source === 'drive' ? 'Drive' : p.source === 'sheet' ? 'Sheet' : 'Manual'}</span>${p.master_note ? `<div class="small" style="color:var(--warn,#b45309)">${esc(p.master_note)}</div>` : ''}</td></tr>`).join('')}</tbody></table></div>
      ${rows.length >= 300 ? '<div class="muted small" style="padding:10px 14px">Menampilkan 300 hasil pertama — persempit pencarian.</div>' : ''}` : '<div class="empty">Tidak ada produk.</div>';
    $$('tr[data-p]').forEach(tr => tr.onclick = () => openProduct(tr.dataset.p, load));
  };
  $('#c-brand').onchange = load; $('#c-empty') && ($('#c-empty').onchange = load);
  $('#c-q').oninput = () => { clearTimeout(t); t = setTimeout(load, 250); };
  attachSuggest($('#c-q'), { params: () => ($('#c-brand').value ? { brand_id: $('#c-brand').value } : {}), onPick: p => openProduct(p.id, load) });
  if (isAdmin) {
    $('#addp').onclick = () => openAddProduct(load);
    const showSync = s => {
      $('#sync-status').innerHTML = s.running ? '<div class="callout" style="margin-bottom:16px"><span class="spin"></span> Sinkronisasi dari Google Drive sedang berjalan…</div>'
        : s.last_error ? `<div class="callout err" style="margin-bottom:16px">Sinkron gagal: ${esc(s.last_error)}</div>`
        : s.stats ? `<div class="callout ok" style="margin-bottom:16px">Sinkron terakhir ${fmtDate(s.last_sync, true)}: ${s.stats.brands} brand, ${s.stats.products} produk, ${s.stats.variants} file (${s.stats.newProducts} produk baru, ${s.stats.newVariants} file baru).</div>` : '';
    };
    showSync(sync);
    const showMaster = m => {
      const r = m.report;
      const list = (title, arr) => arr && arr.length ? `<details><summary>${title} (${arr.length})</summary><ul class="small">${arr.slice(0, 300).map(x => `<li>${esc(x)}</li>`).join('')}</ul></details>` : '';
      $('#master-status').innerHTML = m.error ? `<div class="callout err" style="margin-bottom:16px">Sinkron master gagal: ${esc(m.error)}</div>` : r ? `<div class="callout ok" style="margin-bottom:16px">
        Master produk (Google Sheet <a href="${esc(m.numerik_url)}" target="_blank" rel="noopener">Numerik</a> &amp; <a href="${esc(m.idproduk_url)}" target="_blank" rel="noopener">ID PRODUK</a>) diterapkan ${fmtDate(r.at, true)}:
        ${r.matched} produk cocok, ${r.updated} diperbarui, ${r.variantsUpdated} file disesuaikan, ${r.created.length} produk baru dari sheet.
        ${list('Kode numerik berubah', r.codeChanged)}${list('Ukuran file diganti mengikuti sheet', r.sizeChanged)}${list('Ukuran tidak diubah (periksa manual)', r.sizeKept)}${list('Produk baru dari sheet (belum ada file desain)', r.created)}${list('Produk aplikasi yang tidak ditemukan di sheet', r.unmatchedProducts)}</div>` : '';
    };
    api('/api/master').then(showMaster).catch(() => {});
    $('#msync').onclick = e => busy(e.target, async () => {
      const r = await api('/api/master/sync', { method: 'POST', body: {} });
      showMaster(await api('/api/master'));
      toast(`Master produk diperbarui: ${r.report.matched} produk cocok`); load();
    });
    $('#sync').onclick = e => busy(e.target, async () => {
      await api('/api/sync', { method: 'POST', body: {} });
      let s;
      do { await new Promise(r => setTimeout(r, 1500)); s = await api('/api/sync'); showSync(s); } while (s.running);
      if (!s.last_error) { toast('Katalog diperbarui dari Google Drive'); await getBrands(true); viewCatalog(main); }
    });
  }
  await load();
}

async function openProduct(id, reload) {
  const isAdmin = CATALOG_ROLES.includes(state.user.role); // boleh kelola katalog
  const p = await api('/api/products/' + id);
  const m = modal(`${esc(p.code ? p.code + '. ' : '')}${esc(p.name)}`, `
    <div class="muted">${esc(p.brand_name)}${p.drive_link ? ` · <a href="${esc(p.drive_link)}" target="_blank" rel="noopener">Folder Google Drive</a>` : ''}</div>
    ${p.master_code ? `<div class="master-box">
      <div class="small muted">Data master dari Google Sheet <b>Numerik</b> &amp; <b>ID PRODUK</b>${isAdmin ? ' — perubahan nama/kode/ukuran sebaiknya dilakukan di sheet, lalu klik <b>Sinkron Master</b>' : ''}</div>
      <div class="master-grid">
        <div><span>Numerik</span><b class="mono">${esc(p.master_code)}</b></div>
        ${p.master_id_produk ? `<div><span>ID Produk</span><b class="mono">${esc(p.master_id_produk)}</b>${p.master_group ? ` <span class="small muted">(${esc(p.master_group)})</span>` : ''}</div>` : ''}
        ${p.master_category ? `<div><span>Kategori</span><b>${esc(p.master_category)}</b></div>` : ''}
        ${p.size_primary ? `<div><span>Size primer</span><b class="mono">${esc(p.size_primary)}</b></div>` : ''}
        ${p.size_secondary ? `<div><span>Size sekunder</span><b class="mono">${esc(p.size_secondary)}</b></div>` : ''}
        ${p.packaging ? `<div><span>Packaging</span><b>${esc(p.packaging)}</b></div>` : ''}
        ${p.volume ? `<div><span>Volume</span><b>${esc(p.volume)}</b></div>` : ''}
      </div>
      ${p.master_note ? `<div class="callout warn" style="margin-top:8px">${esc(p.master_note)}</div>` : ''}
      ${!p.variants.length ? '<div class="small muted" style="margin-top:6px">Belum ada file desain di Google Drive untuk produk ini.</div>' : ''}
    </div>` : ''}
    ${isAdmin ? `<div class="grid3">
      <label class="f">Kode<input class="input mono" id="e-code" value="${esc(p.code)}"></label>
      <label class="f" style="grid-column:span 2">Nama produk<input class="input" id="e-name" value="${esc(p.name)}"></label></div>
      <div class="grid2"><label class="f">Volume / isi<input class="input" id="e-vol" value="${esc(p.volume)}"></label>
      <label class="f">Link folder Drive<input class="input" id="e-link" value="${esc(p.drive_link)}"></label></div>
      <div class="grid2"><label class="f">Kode SKU <span class="hint">untuk nomor batch (POB), mis. A01</span><input class="input mono" id="e-sku" maxlength="3" value="${esc(p.sku_code || '')}"></label>
      <label class="f">Masa simpan default <span class="hint">bulan</span><input class="input" type="number" min="0" max="120" id="e-shelf" value="${esc(p.shelf_months || '')}" placeholder="36"></label></div>
      <label class="f">Detail / deskripsi<textarea class="input" id="e-desc">${esc(p.description)}</textarea></label>` : p.description ? `<p>${esc(p.description)}</p>` : ''}
    <h3>File sticker / variasi (${p.variants.length})</h3>
    <div class="variants">${p.variants.map(v => `<div class="vcard" style="cursor:default"><div class="img" ${bgThumb(v.drive_file_id, 600)}>${v.drive_file_id ? `<button class="zoom" data-zoom="${esc(v.drive_file_id)}" data-caption="${esc(v.name)}">Perbesar</button>` : ''}</div>
      <div class="info">${isAdmin ? `<label class="f">Nama variasi<input class="input" data-vn="${v.id}" value="${esc(v.name)}"></label>
        <div class="grid3"><label class="f">Jenis desain <span class="hint">${v.package_type_manual ? '(diatur manual)' : '(deteksi otomatis)'}</span><select class="input" data-vt="${v.id}">${Object.entries(PKG).map(([k, l]) => `<option value="${k}" ${v.package_type === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
          <label class="f">Ukuran (dimensi)<input class="input mono" data-vd="${v.id}" value="${esc(v.dimension)}"></label><label class="f">Volume<input class="input" data-vv="${v.id}" value="${esc(v.volume)}"></label></div>
        <label class="f">File contoh untuk generator BN/EXP <span class="hint">opsional — link PDF Google Drive; posisi BN/EXP hasil generate mengikuti file ini${v.gen_template ? ' · outline (template posisi)' : ''}</span><input class="input" data-vsrc="${v.id}" value="${v.gen_source_id ? esc('https://drive.google.com/file/d/' + v.gen_source_id + '/view') : ''}" placeholder="kosongkan = pakai file katalog"></label>`
        : `<b>${esc(v.name)}</b><div class="row">${pkgBadge(v.package_type)}${v.dimension ? `<span class="dim">${ICON.ruler} ${esc(v.dimension)}</span>` : ''}${v.volume ? `<span class="badge">${esc(v.volume)}</span>` : ''}</div>`}
        <div class="fname">${esc(v.file_name)}</div><div class="row">${v.drive_link ? `<a class="small" href="${esc(v.drive_link)}" target="_blank" rel="noopener">${ICON.drive} File mentah</a>` : ''}
        ${isAdmin ? `<button class="btn sm danger" data-vdel="${v.id}">Sembunyikan</button>` : ''}</div></div></div>`).join('') || '<div class="muted">Belum ada file.</div>'}</div>
    ${isAdmin ? `<details><summary class="btn sm">+ Tambah file / variasi</summary><div class="stack" style="margin-top:10px">${variantFields('nv')}<button class="btn" id="nv-add">Tambah variasi</button></div></details>` : ''}`,
  { wide: true, foot: isAdmin ? '<button class="btn danger" id="p-del">Sembunyikan produk</button><button class="btn" data-close>Tutup</button><button class="btn primary" id="p-save">Simpan</button>' : '' });
  if (!isAdmin) return;
  bindVariantFields(m.el, 'nv');
  $('#p-save', m.el).onclick = e => busy(e.target, async () => {
    await api('/api/products/' + p.id, { method: 'PUT', body: { code: $('#e-code', m.el).value, name: $('#e-name', m.el).value, volume: $('#e-vol', m.el).value, drive_link: $('#e-link', m.el).value, description: $('#e-desc', m.el).value, sku_code: $('#e-sku', m.el).value.trim(), shelf_months: $('#e-shelf', m.el).value } });
    for (const v of p.variants) {
      await api('/api/variants/' + v.id, { method: 'PUT', body: { name: $(`[data-vn="${v.id}"]`, m.el).value, dimension: $(`[data-vd="${v.id}"]`, m.el).value, volume: $(`[data-vv="${v.id}"]`, m.el).value, package_type: $(`[data-vt="${v.id}"]`, m.el).value, gen_source: $(`[data-vsrc="${v.id}"]`, m.el).value.trim() } });
    }
    toast('Produk disimpan'); m.close(); reload();
  });
  $('#p-del', m.el).onclick = e => { if (confirm('Sembunyikan produk ini dari katalog?')) busy(e.target, async () => { await api('/api/products/' + p.id, { method: 'DELETE' }); m.close(); reload(); }); };
  $$('[data-vdel]', m.el).forEach(b => b.onclick = () => { if (confirm('Sembunyikan file ini?')) busy(b, async () => { await api('/api/variants/' + b.dataset.vdel, { method: 'DELETE' }); m.close(); openProduct(id, reload); }); });
  $('#nv-add', m.el).onclick = e => busy(e.target, async () => {
    await api(`/api/products/${p.id}/variants`, { method: 'POST', body: readVariantFields(m.el, 'nv') });
    toast('Variasi ditambahkan'); m.close(); openProduct(id, reload); reload();
  });
}

function variantFields(px) {
  return `<div class="grid2">
    <label class="f">Link file sticker di Google Drive<input class="input" id="${px}-link" placeholder="https://drive.google.com/file/d/…/view"></label>
    <label class="f">Nama variasi / nama file<input class="input" id="${px}-name" placeholder="mis. Label 250mL - 8,5 x 7 cm"></label>
    <label class="f">Ukuran (dimensi) <span class="hint">otomatis dari nama jika ada</span><input class="input mono" id="${px}-dim" placeholder="mis. 8,5 x 7 cm"></label>
    <label class="f">Volume / variasi<input class="input" id="${px}-vol" placeholder="mis. 250 mL"></label>
    <label class="f">Jenis desain<select class="input" id="${px}-type"><option value="">Otomatis dari nama file</option>${Object.entries(PKG).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label></div>
    <div id="${px}-prev"></div>`;
}
function bindVariantFields(root, px) {
  const upd = () => {
    const link = $(`#${px}-link`, root).value;
    const m = link.match(/\/file\/d\/([A-Za-z0-9_-]{10,})/) || link.match(/[?&]id=([A-Za-z0-9_-]{10,})/);
    $(`#${px}-prev`, root).innerHTML = m ? `<div class="row"><span class="thumb lg" ${bgThumb(m[1], 300)}></span><span class="small muted">Pratinjau dari Google Drive (file harus dibagikan “Siapa saja yang memiliki link”).</span></div>` : link ? '<div class="callout warn small">Gunakan link <b>file</b> (…/file/d/…), bukan link folder.</div>' : '';
    const name = $(`#${px}-name`, root).value;
    const dm = name.match(/(\d+(?:[.,]\d+)?)\s*(?:cm)?\s*[x×X]\s*(\d+(?:[.,]\d+)?)\s*(cm|mm)?/);
    if (dm && !$(`#${px}-dim`, root).dataset.touched) $(`#${px}-dim`, root).value = `${dm[1].replace('.', ',')} x ${dm[2].replace('.', ',')} ${dm[3] || 'cm'}`;
  };
  $(`#${px}-link`, root).oninput = upd; $(`#${px}-name`, root).oninput = upd;
  $(`#${px}-dim`, root).oninput = e => (e.target.dataset.touched = 1);
}
const readVariantFields = (root, px) => ({ drive_link: $(`#${px}-link`, root).value, name: $(`#${px}-name`, root).value, dimension: $(`#${px}-dim`, root).value, volume: $(`#${px}-vol`, root).value, package_type: $(`#${px}-type`, root).value || undefined });

async function openAddProduct(reload) {
  const brands = await getBrands(true);
  const m = modal('Tambah produk / sticker baru', `
    <div class="grid3">
      <label class="f">Brand<select class="input" id="a-brand"><option value="">— pilih —</option>${brands.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join('')}<option value="__new">+ Brand baru…</option></select></label>
      <label class="f hidden" id="a-nb-wrap">Nama brand baru<input class="input" id="a-nb"></label>
      <label class="f">Kode produk <span class="hint">otomatis</span><input class="input mono" id="a-code" placeholder="pilih brand dulu"></label>
      <label class="f">Kode SKU <span class="hint">otomatis, untuk nomor batch</span><input class="input mono" id="a-sku" maxlength="3"></label>
      <label class="f hidden" id="a-prefix-wrap">Awalan kode brand baru <span class="hint">mis. X → X001</span><input class="input mono" id="a-prefix" maxlength="3"></label>
    </div>
    <div class="small muted" id="a-codes-note">Kode produk & Kode SKU dibuat otomatis oleh sistem (melanjutkan nomor terakhir di Google Sheet) dan langsung ditulis ke Google Sheet. Biarkan apa adanya kecuali perlu diubah.</div>
    <label class="f">Nama produk<input class="input" id="a-name" placeholder="mis. Baby Body Wash Calamine 250mL"></label>
    <div class="grid2"><label class="f">Volume / isi<input class="input" id="a-vol" placeholder="mis. 250 mL"></label>
      <label class="f">Link folder produk di Drive <span class="hint">(opsional)</span><input class="input" id="a-folder"></label></div>
    <label class="f">Detail produk<textarea class="input" id="a-desc" placeholder="Bahan sticker, finishing, catatan cetak, dll."></textarea></label>
    <h3>File sticker</h3>
    ${variantFields('av')}
    <div class="callout small">Setelah disimpan, produk langsung tampil di form request user. Variasi lain dapat ditambahkan dari detail produk.</div>`,
  { wide: true, foot: '<button class="btn" data-close>Batal</button><button class="btn primary" id="a-save">Simpan Produk</button>' });
  bindVariantFields(m.el, 'av');
  const codes = { code: '', sku: '' };
  async function suggest() {
    const b = $('#a-brand', m.el).value;
    const qs = new URLSearchParams({ brand_id: b === '__new' ? '' : b, prefix: $('#a-prefix', m.el).value.trim() });
    try {
      const d = await api('/api/products/next-codes?' + qs);
      const ci = $('#a-code', m.el), si = $('#a-sku', m.el);
      if (!ci.value || ci.value === codes.code) ci.value = d.code || '';
      if (!si.value || si.value === codes.sku) si.value = d.sku_code || '';
      codes.code = d.code || ''; codes.sku = d.sku_code || '';
      $('#a-prefix-wrap', m.el).classList.toggle('hidden', !(b === '__new' || d.needs_prefix));
    } catch {}
  }
  $('#a-brand', m.el).onchange = e => { $('#a-nb-wrap', m.el).classList.toggle('hidden', e.target.value !== '__new'); suggest(); };
  $('#a-prefix', m.el).oninput = e => { e.target.value = e.target.value.toUpperCase(); suggest(); };
  suggest();
  $('#a-save', m.el).onclick = e => busy(e.target, async () => {
    let brandId = $('#a-brand', m.el).value;
    if (brandId === '__new') brandId = (await api('/api/brands', { method: 'POST', body: { name: $('#a-nb', m.el).value } })).id;
    const r = await api('/api/products', { method: 'POST', body: {
      brand_id: brandId, code: $('#a-code', m.el).value, sku_code: $('#a-sku', m.el).value === codes.sku ? '' : $('#a-sku', m.el).value, prefix: $('#a-prefix', m.el).value, name: $('#a-name', m.el).value, volume: $('#a-vol', m.el).value,
      drive_link: $('#a-folder', m.el).value, description: $('#a-desc', m.el).value, variants: [readVariantFields(m.el, 'av')],
    } });
    state.brands = null;
    toast(`Produk baru ditambahkan — kode ${r.code}, SKU ${r.sku_code}${r.sheet === 'queued' ? ' (ditulis ke Google Sheet)' : ' · Google Sheet belum terhubung (lihat menu Kop Surat & PR)'}`);
    m.close(); reload();
  });
}

// ---------------- purchase request ----------------
// Change one design of a submitted request (quantity / supplier / note).
function openItemEdit(it, { own, canSupplier }, reload) {
  const opts = suppliersFor(it.package_type || 'sticker');
  const cur = it.supplier.startsWith('Lainnya: ') ? 'Lainnya' : it.supplier;
  const m = modal('Ubah desain di request', `
    <div><div class="small muted">${esc(it.brand)}</div><b>${esc(it.product_code ? it.product_code + '. ' : '')}${esc(it.product_name)}</b><div class="small">${esc(it.variant_name)}</div></div>
    ${it.item_status === 'rejected' && own ? '<div class="callout small">Setelah disimpan, desain ini <b>diajukan lagi</b> untuk diperiksa tim desain.</div>' : ''}
    ${(it.batches || []).length > 1 ? '<div class="callout warn small">Desain ini sudah dibagi ke beberapa batch. Bila jumlah diubah, pembagian batch dihapus dan tim desain perlu membaginya lagi.</div>' : ''}
    <div class="grid2">
      <label class="f">Jumlah cetak (pcs)<input class="input" type="number" min="1" id="ie-qty" value="${it.qty}"></label>
      ${canSupplier ? `<label class="f">Supplier<select class="input" id="ie-sup">${opts.map(sp => `<option value="${esc(sp)}" ${sp === cur ? 'selected' : ''}>${esc(supOption(sp))}</option>`).join('')}</select></label>` : ''}
    </div>
    ${canSupplier ? `<label class="f ${cur === 'Lainnya' ? '' : 'hidden'}" id="ie-other-w">Nama supplier lainnya<input class="input" id="ie-other" value="${esc(it.supplier.replace(/^Lainnya:\s*/, ''))}"></label>` : ''}
    <label class="f">Catatan <span class="hint">(opsional)</span><input class="input" id="ie-note" value="${esc(it.notes || '')}"></label>`,
  { foot: '<button class="btn" data-close>Batal</button><button class="btn primary" id="ie-ok">Simpan</button>' });
  $('#ie-sup', m.el)?.addEventListener('change', e => $('#ie-other-w', m.el).classList.toggle('hidden', e.target.value !== 'Lainnya'));
  $('#ie-ok', m.el).onclick = e => busy(e.target, async () => {
    const body = { qty: $('#ie-qty', m.el).value, notes: $('#ie-note', m.el).value };
    if ($('#ie-sup', m.el)) { body.supplier = $('#ie-sup', m.el).value; body.supplier_other = $('#ie-other', m.el)?.value; }
    const res = await api(`/api/request-items/${it.id}/edit`, { method: 'PUT', body });
    m.close(); toast(res.split_reset ? 'Disimpan — pembagian batch dihapus, tim desain perlu membagi ulang' : 'Desain diperbarui'); await reload(); refreshList();
  });
}

// One Purchase Request per vendor: every approved design not yet in a PR, from any request / requester.
async function openVendorPR(supplier, { focusRequest = null, group = null } = {}, reload) {
  const d = await api('/api/purchase-requests/pending?supplier=' + encodeURIComponent(supplier));
  const g = group || d.groups.find(x => x.supplier === supplier);
  if (!g || !g.items.length) return toast('Semua desain untuk vendor ini sudah masuk Purchase Request.', true);
  const v = g.vendor || {};
  const reqs = [...new Set(g.items.map(i => i.request_number))];
  const needed = g.items.map(i => i.needed_date).filter(Boolean).sort()[0] || '';
  const m = modal(`Purchase Request — ${esc(supplier.replace(/^Lainnya:\s*/, ''))}`, `
    <div class="callout small">Satu PR untuk vendor ini berisi <b>${g.items.length} desain</b> dari <b>${reqs.length} request</b> yang sudah di-ACC dan belum dibuatkan PR. Hilangkan centang pada desain yang belum ingin dipesan.
      Kop surat & alamat kirim diatur di menu <a href="#/kop">Kop Surat & PR</a>.</div>
    <h3>Vendor</h3>
    <div class="grid2">
      <label class="f">Nama vendor<input class="input" id="pr-vname" value="${esc(v.name || '')}"></label>
      <label class="f">Up. (contact person)<input class="input" id="pr-vcontact" value="${esc(v.contact_person || '')}"></label>
      <label class="f">Telepon / WA<input class="input" id="pr-vphone" value="${esc(v.phone || '')}"></label>
      <label class="f">Email<input class="input" id="pr-vemail" value="${esc(v.email || '')}"></label>
    </div>
    <label class="f">Alamat vendor<textarea class="input" id="pr-vaddr" style="min-height:52px">${esc(v.address || '')}</textarea></label>
    <h3>Detail PR</h3>
    <div class="grid2">
      <label class="f">Tanggal PR<input class="input" type="date" id="pr-date" value="${esc(d.pr_date)}"></label>
      <label class="f">Tanggal dibutuhkan <span class="hint">paling awal dari request</span><input class="input" type="date" id="pr-deliv" value="${esc(needed)}"></label>
    </div>
    <label class="f">Alamat pengiriman<textarea class="input" id="pr-daddr" style="min-height:52px">${esc(d.delivery_address || '')}</textarea></label>
    <h3>Desain yang dipesan</h3>
    <div class="table-wrap"><table class="t cards-sm"><thead><tr><th style="width:34px"><input type="checkbox" id="pr-all" checked></th><th>Desain</th><th>Request</th><th style="width:110px">Jumlah</th><th style="width:90px">Satuan</th><th>Spesifikasi / bahan</th></tr></thead><tbody>
    ${g.items.map(it => `<tr data-item="${it.id}" class="${focusRequest && it.request_id === focusRequest ? 'pr-focus' : ''}">
      <td><input type="checkbox" data-pick checked></td>
      <td data-label="Desain"><div class="row"><span class="thumb" ${bgThumb(it.drive_file_id, 300)} data-zoom="${esc(it.drive_file_id)}"></span><div><b class="small">${esc(it.product_code ? it.product_code + '. ' : '')}${esc(it.product_name)}</b>
        <div class="small">${pkgBadge(it.package_type, true)} <span class="mono">${esc(it.dimension || '-')}</span></div>
        <div class="small muted mono">${it.batch_mode === 'none' ? 'Tanpa batch & expired' : (it.batches || []).length > 1 ? `${it.batches.length} batch` : it.batch_number ? `BN ${esc(it.batch_number)} · EXP ${esc(it.exp_code || '-')}` : 'Batch/exp belum diisi'}</div></div></div></td>
      <td data-label="Request" class="small"><b class="mono">${esc(it.request_number)}</b><div class="muted">${esc(it.requester_name)}${it.division ? ' · ' + esc(it.division) : ''}</div>${it.needed_date ? `<div class="muted">Butuh ${fmtDate(it.needed_date)}</div>` : ''}</td>
      <td data-label="Jumlah"><input class="input" type="number" min="1" data-f="qty" value="${it.qty}"></td>
      <td data-label="Satuan"><input class="input" data-f="unit" value="pcs"></td>
      <td data-label="Spesifikasi"><input class="input" data-f="spec" value="${esc(it.notes || '')}" placeholder="mis. vinyl glossy, die-cut"></td></tr>`).join('')}</tbody></table></div>
    <label class="row small"><input type="checkbox" id="pr-sent" checked> Tandai request terkait <b>Naik Cetak</b> bila semua desainnya sudah masuk PR</label>
    <label class="f">Catatan untuk vendor <span class="hint">(opsional)</span><input class="input" id="pr-notes"></label>`,
  { wide: true, foot: '<span class="small muted" id="pr-count"></span><button class="btn" data-close>Batal</button><button class="btn primary" id="pr-go">Buat Purchase Request (PDF)</button>' });
  const count = () => { $('#pr-count', m.el).textContent = `${$$('[data-pick]:checked', m.el).length} desain dipilih`; };
  $('#pr-all', m.el).onchange = e => { $$('[data-pick]', m.el).forEach(c => (c.checked = e.target.checked)); count(); };
  $$('[data-pick]', m.el).forEach(c => (c.onchange = count));
  count();
  $('#pr-go', m.el).onclick = e => busy(e.target, async () => {
    const rows = $$('tr[data-item]', m.el).filter(tr => $('[data-pick]', tr).checked);
    if (!rows.length) throw new Error('Pilih minimal satu desain.');
    const items = rows.map(tr => ({ id: +tr.dataset.item, qty: $('[data-f=qty]', tr).value, unit: $('[data-f=unit]', tr).value, spec: $('[data-f=spec]', tr).value }));
    const pr = await api('/api/purchase-requests', { method: 'POST', body: {
      supplier, item_ids: items.map(i => i.id), items, mark_sent: $('#pr-sent', m.el).checked,
      vendor_name: $('#pr-vname', m.el).value, vendor_contact: $('#pr-vcontact', m.el).value, vendor_phone: $('#pr-vphone', m.el).value,
      vendor_email: $('#pr-vemail', m.el).value, vendor_address: $('#pr-vaddr', m.el).value, pr_date: $('#pr-date', m.el).value,
      delivery_date: $('#pr-deliv', m.el).value, delivery_address: $('#pr-daddr', m.el).value, notes: $('#pr-notes', m.el).value,
    } });
    m.close();
    toast(`Purchase Request ${pr.number} dibuat (${pr.items.length} desain)`);
    window.open(pr.pdf_url, '_blank');
    reload && await reload();
    refreshList();
  });
}

// Purchasing page: designs waiting for a PR, per vendor, and the PRs already made.
async function viewPurchase(main) {
  main.innerHTML = `
  <div class="page-head"><div><h1>Purchase Request</h1>
    <p>Satu PR per vendor: semua desain dari request yang sudah di-ACC Desainer & Purchasing dan belum dibuatkan PR, dari tim mana pun, digabung per vendor.</p></div></div>
  <div id="prp-pending"><div class="empty"><span class="spin"></span></div></div>
  <div class="card" style="margin-top:18px"><div class="card-head"><h2>PR yang sudah dibuat</h2></div><div id="prp-list"></div></div>`;
  const load = async () => {
    const [d, list] = await Promise.all([api('/api/purchase-requests/pending'), api('/api/purchase-requests')]);
    $('#prp-pending').innerHTML = d.groups.length ? d.groups.map(g => {
      const reqs = [...new Set(g.items.map(i => i.request_number))];
      return `<div class="card" style="margin-bottom:14px"><div class="card-head"><div class="row between" style="width:100%">
        <div><h2 style="margin:0">${esc(g.supplier.replace(/^Lainnya:\s*/, ''))}</h2><div class="small muted">${g.items.length} desain · ${reqs.length} request · ${fmtNum(g.items.reduce((a, i) => a + i.qty, 0))} pcs</div></div>
        <button class="btn primary" data-vpr="${esc(g.supplier)}">Buat PR untuk vendor ini</button></div></div>
        <div class="table-wrap"><table class="t cards-sm"><thead><tr><th>Desain</th><th>Request</th><th>Jumlah</th><th>Batch</th></tr></thead><tbody>
        ${g.items.map(it => `<tr><td class="cell-main"><div class="row"><span class="thumb" ${bgThumb(it.drive_file_id, 300)}></span><div><b class="small">${esc(it.product_code ? it.product_code + '. ' : '')}${esc(it.product_name)}</b><div class="small muted">${esc(it.variant_name)} · <span class="mono">${esc(it.dimension || '-')}</span></div></div></div></td>
          <td data-label="Request" class="small"><a href="#" data-open-req="${it.request_id}" class="mono">${esc(it.request_number)}</a><div class="muted">${esc(it.requester_name)}${it.division ? ' · ' + esc(it.division) : ''}</div></td>
          <td data-label="Jumlah"><b>${fmtNum(it.qty)}</b> pcs</td>
          <td data-label="Batch" class="small mono">${it.batch_mode === 'none' ? 'Tanpa batch' : (it.batches || []).length > 1 ? `${it.batches.length} batch` : esc(it.batch_number || '-')}</td></tr>`).join('')}
        </tbody></table></div></div>`;
    }).join('') : '<div class="card card-pad"><div class="empty">Tidak ada desain yang menunggu Purchase Request. Desain muncul di sini setelah request di-ACC Desainer & Purchasing.</div></div>';
    $('#prp-list').innerHTML = list.length ? `<div class="table-wrap"><table class="t cards-sm"><thead><tr><th>No. PR</th><th>Vendor</th><th>Tanggal</th><th>Request</th><th>Desain</th><th></th></tr></thead><tbody>
      ${list.map(p => `<tr><td class="mono"><b>${esc(p.number)}</b></td><td data-label="Vendor">${esc(p.vendor_name)}</td><td data-label="Tanggal">${fmtDate(p.pr_date)}</td>
        <td data-label="Request" class="small mono">${esc((p.request_numbers || p.request_number || '').split(',').join(', '))}</td><td data-label="Desain">${p.item_count || p.items_len || '-'}</td>
        <td><div class="row"><a class="btn sm" href="/api/purchase-requests/${p.id}/pdf" target="_blank" rel="noopener">${ICON.pdf} PDF</a><button class="btn sm danger ghost" data-prdel="${p.id}" data-prno="${esc(p.number)}">Hapus</button></div></td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">Belum ada.</div>';
    $$('[data-vpr]').forEach(b => b.onclick = () => openVendorPR(b.dataset.vpr, {}, load));
    $$('[data-prdel]').forEach(b => b.onclick = () => {
      if (!confirm(`Hapus ${b.dataset.prno}? Desain di dalamnya kembali ke daftar "menunggu PR". Request yang ditandai Naik Cetak oleh PR ini kembali ke Disetujui.`)) return;
      busy(b, async () => { await api('/api/purchase-requests/' + b.dataset.prdel, { method: 'DELETE' }); toast('PR dihapus'); load(); });
    });
  };
  load().catch(e => { $('#prp-pending').innerHTML = `<div class="callout err">${esc(e.message)}</div>`; });
}

async function openPurchaseRequest(r, supplier, reload) {
  const d = await api(`/api/requests/${r.id}/purchase-requests/draft?supplier=${encodeURIComponent(supplier)}`);
  const v = d.vendor || {};
  const m = modal(`Purchase Request — ${esc(supplier.replace(/^Lainnya:\s*/, ''))}`, `
    <div class="callout small">Dokumen formal ber-kop <b>PT SAINSGO KARYA INDONESIA</b> untuk dikirim ke vendor. Data vendor tersimpan otomatis untuk PR berikutnya.
      Kop surat dan alamat kirim bisa diatur di menu <a href="#/kop">Kop Surat & PR</a>.</div>
    <h3>Vendor</h3>
    <div class="grid2">
      <label class="f">Nama vendor<input class="input" id="pr-vname" value="${esc(v.name || '')}"></label>
      <label class="f">Up. (contact person)<input class="input" id="pr-vcontact" value="${esc(v.contact_person || '')}"></label>
      <label class="f">Telepon / WA<input class="input" id="pr-vphone" value="${esc(v.phone || '')}"></label>
      <label class="f">Email<input class="input" id="pr-vemail" value="${esc(v.email || '')}"></label>
    </div>
    <label class="f">Alamat vendor<textarea class="input" id="pr-vaddr" style="min-height:52px">${esc(v.address || '')}</textarea></label>
    <h3>Detail PR</h3>
    <div class="grid2">
      <label class="f">Tanggal PR<input class="input" type="date" id="pr-date" value="${esc(d.pr_date)}"></label>
      <label class="f">Tanggal dibutuhkan<input class="input" type="date" id="pr-deliv" value="${esc(d.delivery_date || '')}"></label>
    </div>
    <label class="f">Alamat pengiriman<textarea class="input" id="pr-daddr" style="min-height:52px">${esc(d.delivery_address || '')}</textarea></label>
    <h3>Item</h3>
    <div class="table-wrap"><table class="t cards-sm"><thead><tr><th>Item</th><th style="width:120px">Jumlah</th><th style="width:100px">Satuan</th><th>Spesifikasi / bahan</th></tr></thead><tbody>
    ${d.items.map(it => `<tr data-item="${it.id}">
      <td data-label="Item"><div class="row"><span class="thumb" ${bgThumb(it.drive_file_id, 300)} data-zoom="${esc(it.drive_file_id)}"></span><div><b class="small">${esc(it.product_code ? it.product_code + '. ' : '')}${esc(it.product_name)}</b>
        <div class="small">${pkgBadge(it.package_type, true)} <span class="mono">${esc(it.dimension || '-')}</span></div>
        <div class="small muted mono">${it.batch_number || it.exp_code ? `BN ${esc(it.batch_number || '-')} · EXP ${esc(it.exp_code || '-')}` : 'Batch/exp belum diisi'}</div></div></div></td>
      <td data-label="Jumlah"><input class="input" type="number" min="1" data-f="qty" value="${it.qty}"></td>
      <td data-label="Satuan"><input class="input" data-f="unit" value="pcs"></td>
      <td data-label="Spesifikasi"><input class="input" data-f="spec" value="${esc(it.notes || '')}" placeholder="mis. vinyl glossy, die-cut"></td></tr>`).join('')}</tbody></table></div>
    ${d.items.some(i => !i.generated_uuid) ? '<div class="callout warn small">Sebagian item belum punya file siap cetak (batch/exp belum di-generate). PR tetap bisa dibuat; link file master Google Drive akan dicantumkan.</div>' : ''}
    <label class="f">Catatan untuk vendor <span class="hint">(opsional)</span><input class="input" id="pr-notes"></label>`,
  { wide: true, foot: '<button class="btn" data-close>Batal</button><button class="btn primary" id="pr-go">Buat Purchase Request (PDF)</button>' });
  $('#pr-go', m.el).onclick = e => busy(e.target, async () => {
    const items = $$('tr[data-item]', m.el).map(tr => ({
      id: +tr.dataset.item, qty: $('[data-f=qty]', tr).value, unit: $('[data-f=unit]', tr).value, spec: $('[data-f=spec]', tr).value,
    }));
    const pr = await api(`/api/requests/${r.id}/purchase-requests`, { method: 'POST', body: {
      supplier, vendor_name: $('#pr-vname', m.el).value, vendor_contact: $('#pr-vcontact', m.el).value, vendor_phone: $('#pr-vphone', m.el).value,
      vendor_email: $('#pr-vemail', m.el).value, vendor_address: $('#pr-vaddr', m.el).value, pr_date: $('#pr-date', m.el).value,
      delivery_date: $('#pr-deliv', m.el).value, delivery_address: $('#pr-daddr', m.el).value, notes: $('#pr-notes', m.el).value, items,
    } });
    m.close();
    toast(`Purchase Request ${pr.number} dibuat`);
    window.open(pr.pdf_url, '_blank');
    await reload();
  });
}

async function viewCompany(main) {
  const c = await api('/api/settings/company');
  main.innerHTML = `
  <div class="page-head"><div><h1>Kop Surat & Purchase Request</h1><p>Data perusahaan yang tercetak di kop Purchase Request ke vendor.</p></div></div>
  <div class="split">
    <form class="card card-pad stack" id="cf">
      <label class="f">Nama perusahaan<input class="input" name="company_name" value="${esc(c.company_name)}"></label>
      <label class="f">Alamat kantor<textarea class="input" name="company_address" style="min-height:56px">${esc(c.company_address)}</textarea></label>
      <div class="grid2">
        <label class="f">Email<input class="input" type="email" name="company_email" value="${esc(c.company_email)}"></label>
        <label class="f">Kota (untuk tanggal surat)<input class="input" name="pr_city" value="${esc(c.pr_city)}"></label>
      </div>
      <label class="f">Alamat pengiriman default <span class="hint">(kosong = pakai alamat kantor)</span><textarea class="input" name="pr_delivery_address" style="min-height:56px">${esc(c.pr_delivery_address)}</textarea></label>
      <div><button class="btn primary">Simpan</button></div>
    </form>
    <div class="card card-pad stack sticky">
      <h2>Logo</h2>
      <div class="logo-prev"><img src="${c.company_logo}" alt="Logo perusahaan"></div>
      <div class="small muted">${c.logo_is_default ? 'Logo Sainsgo (bawaan).' : 'Logo yang di-upload.'}</div>
      <div class="row"><label class="btn sm">Ganti logo (PNG/JPG)<input type="file" accept="image/png,image/jpeg" id="logo" hidden></label>
        ${c.logo_is_default ? '' : '<button class="btn sm" id="logo-del" type="button">Kembalikan logo bawaan</button>'}</div>
      <p class="small muted" style="margin:0">Buat Purchase Request dari detail request yang sudah disetujui → tombol <b>+ PR</b>.</p>
    </div>
  </div>
  <div class="card card-pad stack" style="margin-top:16px" id="bs"></div>
  <div class="card card-pad stack" style="margin-top:16px" id="gs"></div>`;
  loadBatchSettings();
  loadSheetCard();
  $('#cf').onsubmit = async e => {
    e.preventDefault();
    await busy(e.submitter, async () => { await api('/api/settings/company', { method: 'PUT', body: Object.fromEntries(new FormData(e.target)) }); toast('Kop surat disimpan'); });
  };
  $('#logo').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    if (f.size > 1.4e6) return toast('Logo maksimal ±1,4 MB', true);
    const dataUrl = await new Promise(res => { const rd = new FileReader(); rd.onload = () => res(rd.result); rd.readAsDataURL(f); });
    try { await api('/api/settings/company', { method: 'PUT', body: { company_logo: dataUrl } }); toast('Logo disimpan'); viewCompany(main); }
    catch (err) { toast(err.message, true); }
  };
  const del = $('#logo-del');
  if (del) del.onclick = async () => { await api('/api/settings/company', { method: 'PUT', body: { company_logo: '' } }); viewCompany(main); };
}

async function loadBatchSettings() {
  const el = $('#bs'); if (!el) return;
  const d = await api('/api/settings/batch');
  el.innerHTML = `<h2>Penomoran batch</h2>
    <p class="small muted" style="margin:0">Format: <span class="mono">NNN·BB·TT·SKU</span> — 3 digit urutan produksi, 2 digit bulan, 2 digit tahun produksi, kode SKU (mis. <span class="mono">0011126A28</span>). Urutan berlanjut sepanjang tahun dan kembali ke 001 di tahun baru.</p>
    <div class="stack" style="gap:6px">
      <label class="row"><input type="radio" name="scope" value="product" ${d.seq_scope === 'product' ? 'checked' : ''}> <span><b>Per produk</b> — tiap produk (Kode SKU) punya urutan sendiri: produksi ke-1 produk A = 001, produksi ke-1 produk B juga 001.</span></label>
      <label class="row"><input type="radio" name="scope" value="global" ${d.seq_scope === 'global' ? 'checked' : ''}> <span><b>Semua produk</b> — satu urutan untuk seluruh produksi dalam setahun: produksi berikutnya (produk apa pun) melanjutkan nomor terakhir.</span></label>
    </div>`;
  $$('input[name=scope]', el).forEach(r => r.onchange = async () => {
    try { await api('/api/settings/batch', { method: 'PUT', body: { seq_scope: r.value } }); toast('Pengaturan urutan produksi disimpan'); } catch (e) { toast(e.message, true); }
  });
}
const OUTBOX_LABEL = { appendSku: 'Kode SKU baru', appendProduct: 'Produk baru', appendBatch: 'Nomor batch' };
async function loadSheetCard() {
  const el = $('#gs'); if (!el) return;
  const d = await api('/api/settings/sheet');
  el.innerHTML = `
    <h2>Koneksi Google Sheet (Kode SKU & Nomor Batch)</h2>
    <p class="small muted" style="margin:0">Aplikasi <b>membaca</b> kode SKU & nomor batch dari <a href="https://docs.google.com/spreadsheets/d/${esc(d.sheet_id)}/edit" target="_blank" rel="noopener">Google Sheet Numerik Sticker</a> secara otomatis.
      Agar aplikasi juga bisa <b>menulis</b> (kode produk baru ke tab brand & KODE SKU, nomor batch ke tab Nomor Batch), pasang Apps Script dari file
      <span class="mono">google-apps-script/Code.gs</span> (panduan ada di <span class="mono">PANDUAN-GOOGLE-SHEET.md</span>), lalu tempel URL Web App-nya di sini.</p>
    <form class="grid2" id="gs-f">
      <label class="f">URL Web App Apps Script<input class="input mono" name="url" value="${esc(d.url)}" placeholder="https://script.google.com/macros/s/…/exec"></label>
      <label class="f">Token rahasia <span class="hint">${d.has_token ? 'sudah diatur — kosongkan bila tidak diubah' : 'samakan dengan TOKEN di Code.gs'}</span><input class="input mono" name="token" type="password" autocomplete="off"></label>
      <div class="row"><button class="btn primary">Simpan</button><button class="btn" type="button" id="gs-test">Tes koneksi</button>
        <button class="btn" type="button" id="gs-flush">Kirim ulang antrean (${d.pending})</button></div>
    </form>
    ${d.outbox.length ? `<div class="table-wrap"><table class="t cards-sm"><thead><tr><th>Waktu</th><th>Jenis</th><th>Isi</th><th>Status</th></tr></thead><tbody>
      ${d.outbox.slice(0, 15).map(o => `<tr><td data-label="Waktu" class="small">${fmtDate(o.created_at, true)}</td><td data-label="Jenis">${esc(OUTBOX_LABEL[o.action] || o.action)}</td>
        <td data-label="Isi" class="small mono">${esc(o.payload.batch || o.payload.sku || '')} ${esc(o.payload.kode_numerik || '')} ${esc(o.payload.product || o.payload.name || '')}</td>
        <td data-label="Status">${o.status === 'sent' ? '<span class="badge approved">Terkirim</span>' : o.status === 'error' ? `<span class="badge rejected" title="${esc(o.error)}">Gagal</span> <span class="small muted">${esc(o.error)}</span>` : '<span class="badge pending">Menunggu</span>'}</td></tr>`).join('')}
    </tbody></table></div>` : ''}`;
  $('#gs-f').onsubmit = async e => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    if (!body.token) delete body.token;
    await busy(e.submitter, async () => { await api('/api/settings/sheet', { method: 'PUT', body }); toast('Koneksi Google Sheet disimpan'); loadSheetCard(); });
  };
  $('#gs-test').onclick = e => busy(e.target, async () => { const r = await api('/api/settings/sheet/test', { method: 'POST', body: {} }); toast('Terhubung ke: ' + (r.result.spreadsheet || 'Google Sheet')); });
  $('#gs-flush').onclick = e => busy(e.target, async () => { const r = await api('/api/settings/sheet/flush', { method: 'POST', body: {} }); toast(r.pending ? `${r.pending} masih gagal — cek pesan error` : 'Semua antrean terkirim'); loadSheetCard(); });
}

// ---------------- batch & expiry history (R&D) ----------------
async function viewBatchData(main) {
  const brands = await getBrands(true);
  const iso = x => { x = new Date(x); x.setMinutes(x.getMinutes() - x.getTimezoneOffset()); return x.toISOString().slice(0, 10); };
  main.innerHTML = `
  <div class="page-head"><div><h1>Data Batch & ACC</h1>
    <p>Riwayat seluruh sticker yang sudah diberi nomor batch & expired, lengkap dengan status ACC Desainer & Purchasing, jumlah, tanggal, dan vendor cetak.</p></div>
    <div class="row"><button class="btn primary" id="bd-xlsx">${ICON.pdf} Download Excel</button></div></div>
  <div class="card card-pad" style="margin-bottom:14px"><div class="row" style="align-items:flex-end;gap:12px">
    <label class="f" style="min-width:220px;flex:1">Cari<div class="search">${ICON.search}<input class="input" id="bd-q" placeholder="Produk, kode, nomor batch, vendor, no. request"></div></label>
    <label class="f">Brand<select class="input" id="bd-brand"><option value="">Semua brand</option>${brands.map(b => `<option>${esc(b.name)}</option>`).join('')}</select></label>
    <label class="f">Request dari<input class="input" type="date" id="bd-from"></label>
    <label class="f">sampai<input class="input" type="date" id="bd-to"></label>
    <label class="row small" style="margin-bottom:10px"><input type="checkbox" id="bd-arch" checked> sertakan arsip Google Sheet di Excel</label>
  </div></div>
  <div class="stats" id="bd-stats"></div>
  <div class="card"><div id="bd-list"><div class="empty"><span class="spin"></span></div></div></div>`;
  const params = () => {
    const p = new URLSearchParams();
    for (const [k, id] of [['q', 'bd-q'], ['brand', 'bd-brand'], ['from', 'bd-from'], ['to', 'bd-to']]) if ($('#' + id).value.trim()) p.set(k, $('#' + id).value.trim());
    return p;
  };
  const acc = (d, by, at) => d ? `<span class="badge ${d === 'approved' ? 'approved' : 'rejected'}">${d === 'approved' ? 'Disetujui' : 'Ditolak'}</span><div class="small muted">${esc(by || '')}${at ? ' · ' + fmtDate(at, true) : ''}</div>` : '<span class="badge pending">Belum</span>';
  let timer = 0;
  async function load() {
    const rows = await api('/api/batch-data?' + params());
    const viaReq = rows.filter(r => r.source === 'request');
    const both = viaReq.filter(r => r.des_decision === 'approved' && r.pur_decision === 'approved').length;
    $('#bd-stats').innerHTML = `
      <div class="card stat"><span><span class="n">${fmtNum(rows.length)}</span><span class="l">sticker dengan nomor batch</span></span></div>
      <div class="card stat"><span><span class="n">${fmtNum(both)}</span><span class="l">sudah ACC Desainer & Purchasing</span></span></div>
      <div class="card stat"><span><span class="n">${fmtNum(viaReq.reduce((a, r) => a + (r.qty || 0), 0))}</span><span class="l">total pcs dipesan</span></span></div>
      <div class="card stat"><span><span class="n">${fmtNum(rows.length - viaReq.length)}</span><span class="l">dibuat di luar request</span></span></div>`;
    $('#bd-list').innerHTML = rows.length ? `<div class="table-wrap"><table class="t cards-sm"><thead><tr>
      <th>Produk</th><th>Batch / Exp</th><th>Qty</th><th>Vendor</th><th>Request</th><th>ACC Desainer</th><th>ACC Purchasing</th><th>File</th></tr></thead><tbody>
      ${rows.map(r => `<tr>
        <td class="cell-main"><div class="small muted">${esc(r.brand || '')}</div><b>${esc(r.product_code ? r.product_code + '. ' : '')}${esc(r.product_name || '')}</b>
          <div class="small">${esc(r.variant_name || '')}${r.volume ? ' · ' + esc(r.volume) : ''}${r.dimension ? ` · <span class="dim">${esc(r.dimension)}</span>` : ''}</div></td>
        <td data-label="Batch / Exp" class="mono small" style="white-space:nowrap">${r.batch_mode === 'none' ? '<span class="tag nobatch" style="font-family:inherit">Tanpa batch & expired</span>' : `BN ${esc(r.batch_number || '-')}<br>EXP ${esc(r.exp_code || '-')}`}${r.prod_date ? `<div class="muted" style="font-family:inherit">Produksi ${fmtDate(r.prod_date)}</div>` : ''}${r.part_label ? `<div class="muted" style="font-family:inherit">Batch ${esc(r.part_label)} dari ${fmtNum(r.item_qty)} pcs</div>` : ''}</td>
        <td data-label="Qty">${r.source === 'request' ? `<b>${fmtNum(r.qty)}</b> pcs` : '-'}</td>
        <td data-label="Vendor">${r.source === 'request' ? esc(r.supplier || '-') : '-'}</td>
        <td data-label="Request">${r.source === 'request' ? `<a href="#" data-open-req="${r.request_id}" class="mono">${esc(r.number)}</a><div class="small muted">${fmtDate(r.request_date)} · ${esc(r.requester_name || '')}</div>` : '<span class="small muted">Tanpa request (menu Generator)</span>'}</td>
        <td data-label="ACC Desainer">${r.source === 'request' ? acc(r.des_decision, r.des_by, r.des_at) : '-'}</td>
        <td data-label="ACC Purchasing">${r.source === 'request' ? acc(r.pur_decision, r.pur_by, r.pur_at) : '-'}</td>
        <td data-label="File">${r.file_url ? `<a class="btn sm" href="${esc(r.file_url)}" target="_blank" rel="noopener">${ICON.pdf} Buka</a>` : '-'}</td>
      </tr>`).join('')}</tbody></table></div>` : '<div class="empty">Belum ada sticker yang diberi nomor batch untuk filter ini.</div>';
  }
  for (const id of ['bd-brand', 'bd-from', 'bd-to']) $('#' + id).onchange = load;
  $('#bd-q').oninput = () => { clearTimeout(timer); timer = setTimeout(load, 250); };
  $('#bd-xlsx').onclick = () => {
    const p = params();
    if (!$('#bd-arch').checked) p.set('archive', '0');
    location.href = '/api/batch-data/export?' + p;
  };
  load().catch(e => { $('#bd-list').innerHTML = `<div class="callout err">${esc(e.message)}</div>`; });
}

// ---------------- reports ----------------
async function viewReports(main) {
  const d = new Date(); const first = new Date(d.getFullYear(), d.getMonth(), 1);
  const iso = x => { x = new Date(x); x.setMinutes(x.getMinutes() - x.getTimezoneOffset()); return x.toISOString().slice(0, 10); };
  main.innerHTML = `
  <div class="page-head"><div><h1>Laporan PDF</h1><p>Rekap semua request dalam periode tertentu. Untuk ringkasan per request (dengan tanda tangan & link file), buka detail request lalu klik “Ringkasan PDF”.</p></div></div>
  <div class="card card-pad stack" style="max-width:720px">
    <div class="grid3">
      <label class="f">Dari tanggal<input class="input" type="date" id="r-from" value="${iso(first)}"></label>
      <label class="f">Sampai tanggal<input class="input" type="date" id="r-to" value="${iso(d)}"></label>
      <label class="f">Status<select class="input" id="r-st"><option value="">Semua</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
    </div>
    <div class="row"><button class="btn primary" id="r-go">${ICON.pdf} Buat Laporan PDF</button></div>
  </div>
  <div class="card" style="margin-top:18px"><div class="card-head"><h2>Request disetujui — siap diteruskan ke vendor</h2></div><div id="r-ready"></div></div>`;
  $('#r-go').onclick = () => {
    const p = new URLSearchParams({ from: $('#r-from').value, to: $('#r-to').value });
    if ($('#r-st').value) p.set('status', $('#r-st').value);
    window.open('/api/reports/pdf?' + p, '_blank');
  };
  $('#r-ready').innerHTML = requestTable(await api('/api/requests?status=approved'));
  bindRequestRows($('#r-ready'));
}

// ---------------- users ----------------
async function viewUsers(main) {
  const users = await api('/api/users');
  main.innerHTML = `
  <div class="page-head"><div><h1>Pengguna</h1><p>Role menentukan akses: <b>User</b> membuat request · <b>Desainer & Purchasing</b> ACC & tanda tangan · <b>Manager Desain</b> memantau · <b>Admin</b> mengelola katalog, batch/exp, dan laporan.</p></div>
    <button class="btn primary" id="u-add">+ Tambah Pengguna</button></div>
  <div class="card"><div class="table-wrap"><table class="t"><thead><tr><th>Nama</th><th>Username</th><th>Role</th><th>Divisi</th><th>TTD</th><th>Status</th><th></th></tr></thead><tbody>
  ${users.map(u => `<tr><td><b>${esc(u.name)}</b></td><td class="mono">${esc(u.username)}</td><td>${esc(ROLE[u.role])}</td><td>${esc(u.division || '')}</td>
    <td>${u.has_signature ? '✅' : '—'}</td><td>${u.active ? '<span class="badge approved">Aktif</span>' : '<span class="badge cancelled">Nonaktif</span>'}</td>
    <td><button class="btn sm" data-u="${u.id}">Ubah</button></td></tr>`).join('')}</tbody></table></div></div>`;
  const form = (u = {}) => `<div class="grid2">
    <label class="f">Nama lengkap<input class="input" id="u-name" value="${esc(u.name || '')}"></label>
    <label class="f">Username<input class="input mono" id="u-username" value="${esc(u.username || '')}" ${u.id ? 'disabled' : ''}></label>
    <label class="f">Role<select class="input" id="u-role">${Object.entries(ROLE).map(([k, v]) => `<option value="${k}" ${u.role === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
    <label class="f">Divisi / tim<input class="input" id="u-div" list="dl-div-u" value="${esc(u.division || '')}" placeholder="pilih atau ketik"><datalist id="dl-div-u">${(state.divisions || []).map(d => `<option value="${esc(d)}">`).join('')}</datalist></label>
    <label class="f">${u.id ? 'Reset password <span class="hint">(kosongkan jika tidak diubah)</span>' : 'Password'}<input class="input" id="u-pw" type="password" autocomplete="new-password"></label>
    ${u.id ? `<label class="f">Status<select class="input" id="u-active"><option value="1" ${u.active ? 'selected' : ''}>Aktif</option><option value="0" ${u.active ? '' : 'selected'}>Nonaktif</option></select></label>` : ''}</div>`;
  const read = el => ({ name: $('#u-name', el).value, username: $('#u-username', el).value, role: $('#u-role', el).value, division: $('#u-div', el).value, password: $('#u-pw', el).value || undefined, active: $('#u-active', el) ? $('#u-active', el).value === '1' : undefined });
  $('#u-add').onclick = () => {
    const m = modal('Tambah pengguna', form({ role: 'user' }), { foot: '<button class="btn" data-close>Batal</button><button class="btn primary" id="ok">Simpan</button>' });
    $('#ok', m.el).onclick = e => busy(e.target, async () => { await api('/api/users', { method: 'POST', body: read(m.el) }); m.close(); toast('Pengguna ditambahkan'); viewUsers(main); });
  };
  $$('[data-u]').forEach(b => b.onclick = () => {
    const u = users.find(x => x.id === +b.dataset.u);
    const m = modal('Ubah pengguna', form(u), { foot: '<button class="btn" data-close>Batal</button><button class="btn primary" id="ok">Simpan</button>' });
    $('#ok', m.el).onclick = e => busy(e.target, async () => { await api('/api/users/' + u.id, { method: 'PUT', body: read(m.el) }); m.close(); toast('Tersimpan'); viewUsers(main); });
  });
}

// ---------------- profile ----------------
async function viewProfile(main) {
  const u = state.user;
  const { signature } = await api('/api/me/signature');
  main.innerHTML = `
  <div class="page-head"><div><h1>Profil & Tanda Tangan</h1><p>${esc(u.name)} · ${esc(ROLE[u.role])}</p></div></div>
  <div class="grid2">
    <div class="card card-pad stack"><h2>Tanda tangan digital</h2>
      <p class="muted small" style="margin:0">Dipakai otomatis saat Anda ACC request dan dicetak pada ringkasan PDF.</p>
      <canvas class="sigpad" id="pad"></canvas>
      <div class="row"><button class="btn" id="clr">Hapus</button><button class="btn primary" id="save">Simpan Tanda Tangan</button></div></div>
    <form class="card card-pad stack" id="pw"><h2>Ganti password</h2>
      <label class="f">Password lama<input class="input" type="password" name="old_password" required autocomplete="current-password"></label>
      <label class="f">Password baru<input class="input" type="password" name="new_password" required minlength="6" autocomplete="new-password"></label>
      <button class="btn primary">Simpan Password</button></form>
  </div>`;
  const pad = signaturePad($('#pad'));
  pad.load(signature);
  $('#clr').onclick = () => pad.clear();
  $('#save').onclick = e => busy(e.target, async () => { await api('/api/me/signature', { method: 'PUT', body: { signature: pad.isEmpty() ? '' : pad.toDataURL() } }); toast('Tanda tangan disimpan'); });
  $('#pw').onsubmit = async e => {
    e.preventDefault();
    await busy(e.submitter, async () => { await api('/api/me/password', { method: 'PUT', body: Object.fromEntries(new FormData(e.target)) }); e.target.reset(); toast('Password diganti'); });
  };
}

boot();
