# Sistem Request Cetak Sticker Kemasan

Web app admin & user untuk mengajukan cetak sticker kemasan, langsung dari database sticker di Google Drive.

![Sampel ganti batch & expired](docs/sampel-batch-exp.png)

## Fitur

**User / tim**
- Pilih **brand** → **cari nama sticker** (nama / kode / nama file) → pilih **variasi** (volume, label/box, transparan, halal, dll).
- Setiap variasi menampilkan **gambar visual** (thumbnail dari Drive, bisa diperbesar) dan **ukuran dimensi** yang diambil dari nama file (mis. `8,5 x 7 cm`).
- Produk/brand yang **belum ada di database** bisa diisi manual — tombol *Input manual* baru terbuka setelah user mencari di database, wajib centang konfirmasi, dan aplikasi menampilkan produk mirip agar tidak dobel (nama brand, nama produk, jenis kemasan, ukuran, link referensi opsional). Isi **jumlah cetak**, **supplier** — untuk **sticker/label wajib PWD atau Kame**; untuk **flexible packaging & box** tersedia Kame, PWD, Jawara Pouch, Flexypack Sachet & Pouch, Juke Sachet & Pouch, Lainnya, atau *Belum tahu — dipilih Purchasing* (tim Purchasing wajib memilih suppliernya sebelum membuat PR / menandai Naik Cetak), **tanggal request**; satu request bisa berisi banyak sticker.

**Jenis desain** — setiap file otomatis dikenali sebagai **Sticker / Label**, **Flexible Packaging** (pouch, standing pouch, sachet, three side seal, spout), atau **Box / Karton**, dari nama file & folder (`(LABEL)`, `Lebel`, `(POUCH)`, `SACHET`, `KEMASAN`, `(BOX)`, ukuran 3 dimensi, dan ukuran pouch standar ≥ 13×19 cm). Label jenis tampil di setiap visual, di form request, di PDF, dan bisa dipakai sebagai filter. Admin dapat mengoreksi jenis per file di *Kelola Katalog*; koreksi manual tidak tertimpa saat sinkron.

**Riwayat & progress bersama** — semua user bisa melihat seluruh request tim (*Semua Request*) dan riwayat per sticker (*Riwayat Pemesanan*), lengkap dengan filter tim/tanggal/status. Saat memilih sticker muncul info *terakhir dipesan* dan peringatan bila desain yang sama sudah dipesan dalam 30 hari terakhir; saat kirim request, user wajib konfirmasi bila terdeteksi kemungkinan order ganda. Progress tiap request: **Diajukan → ACC Desainer → ACC Purchasing → Naik Cetak → Terkirim** (Naik Cetak & Terkirim diisi tim Purchasing/Admin, dengan tanggal & catatan).

**Persetujuan** — **Desainer dan Purchasing** wajib **ACC + tanda tangan digital** (Manager Desain dapat memantau semua request) (digambar di layar, bisa disimpan). Request baru bisa ditandai *Naik Cetak* setelah keduanya menyetujui; satu penolakan (dengan alasan) menghentikan request.

**Admin**
- **Generator nomor batch & expired**: admin mengetik batch & expired baru → aplikasi mengunduh PDF asli dari Drive, mengganti teks `BN.xxxx` / `EXP.MM-YYYY` (font Courier New) di posisi, ukuran, warna, dan stroke yang sama, lalu memberi **link download PDF siap cetak**. Bisa dari detail request (per item) atau dari menu *Generator Batch & Exp*.
- **Ringkasan PDF request** untuk vendor: visual sticker, ukuran, jumlah, supplier, batch/exp, **link file mentah Google Drive** + link file siap cetak, dan kotak tanda tangan 3 pihak. Bisa juga dipecah **per supplier**.
- **Purchase Request ke vendor** (PDF formal ber-kop & logo **PT SAINSGO KARYA INDONESIA**, Jl. Raya Pasir Putih No. 147, Sawangan, Depok · admin@sainsgo.com): dibuat **per vendor** lewat menu **Purchase Request**: semua desain yang sudah disetujui dan belum masuk PR dikelompokkan per vendor, sehingga desain dari beberapa request/tim ke vendor yang sama cukup jadi **satu PR** (tiap baris mencantumkan referensi nomor request & pemohon). Tombol **+ PR <vendor>** di detail request membuka form yang sama. Menghapus PR mengembalikan desainnya ke daftar menunggu PR. Berisi nomor `PR/SKI/YYYY/MM/NNNN`, data vendor (tersimpan untuk PR berikutnya), tabel barang (jenis kemasan, ukuran, batch/exp, jumlah — tanpa harga), Pengiriman (alamat kirim), File Cetak (link file siap cetak + file master Drive), Ketentuan, tanda tangan (Dibuat · Diperiksa Desainer · Disetujui Purchasing · Konfirmasi Vendor), dan lampiran visual desain. Bisa dibuat oleh Admin atau Purchasing.
- **Kelola per desain**: pemohon dapat mengedit (qty, vendor, catatan) atau menghapus satu desain selama request belum di-ACC; Desainer/Manager Desain/Purchasing/Admin dapat mengedit, **menolak**, atau memulihkan satu desain saja tanpa menolak seluruh request. Desain yang ditolak tidak ikut ACC, PR, maupun data batch.
- **Kop Surat & PR**: nama, alamat, email, kota, alamat kirim default, dan logo (bawaan: logo Sainsgo, bisa diganti).
- **Laporan PDF** rekap per periode/status.
- **Kelola katalog**: tambah produk baru (nama, kode, detail, link Drive) → langsung tampil di sisi user. Atau tombol **Sinkron dari Google Drive** untuk membaca ulang folder database.
- Kelola pengguna & role, dengan pilihan divisi/tim: Tim Produksi, **Tim Packing**, **Tim Gudang**, Desain, Purchasing, Marketing (atau ketik sendiri).

## Tampilan

Tema tosca + kuning mengikuti warna logo Sainsgo. Responsif untuk ponsel, tablet, dan laptop/PC: di ponsel menu menjadi laci samping, tabel berubah menjadi kartu, dan dialog tampil layar penuh. Ditujukan untuk browser modern (Chrome, Edge, Firefox, Safari/iOS, Samsung Internet — versi 2020 ke atas).

## Menjalankan

Butuh Node.js 22.5+.

```bash
npm install
npm start   # menjalankan app.js; pengaturan bisa lewat file .env (lihat .env.example)
```

Buka http://localhost:3000. Akun awal (segera ganti password di menu *Profil*):

| Username | Password | Role |
|---|---|---|
| admin | admin123 | Admin |
| desainer | ganti123 | Desainer |
| manager | ganti123 | Manager Desain |
| purchasing | ganti123 | Purchasing |
| user | ganti123 | User / tim |

Variabel lingkungan opsional: `PORT`, `DATA_DIR` (database SQLite, thumbnail, file hasil generate), `BASE_URL` (URL publik untuk link di PDF), `ADMIN_PASSWORD`, `DEFAULT_PASSWORD`.

Upload ke hosting Niagahoster (cPanel/hPanel Node.js): **[PANDUAN-NIAGAHOSTER.md](PANDUAN-NIAGAHOSTER.md)**. Panduan deploy lengkap (Railway, VPS, komputer kantor) + checklist & backup: lihat **[DEPLOY.md](DEPLOY.md)**.

Docker:

```bash
docker build -t request-sticker .
docker run -p 3000:3000 -v sticker-data:/data -e BASE_URL=https://sticker.domainanda.com request-sticker
```

## Database sticker (Google Drive)

Katalog dibaca dari folder Drive `1GsGIB3-t1CGPKtiqNj7ImMG6Xfj3iPPx` (harus dibagikan *Siapa saja yang memiliki link*), tanpa API key. Konvensi yang dibaca:

```
! Brand/                         ← folder brand diawali "!"
  M141. Nama Produk/             ← kode + nama produk
    [subfolder opsional: HALAL, Stiker untuk Box, (Transparan) …]
    M141. Nama - 8,5 x 7 cm.pdf  ← ukuran diambil dari nama file
```

Folder arsip vendor (`1. Vendor - …`) diabaikan. Snapshot awal ada di `seed/drive-tree.json` agar aplikasi langsung jalan; perbarui dengan tombol *Sinkron* atau `npm run sync`.

## Master produk (Google Sheet)

Nama produk, **kode numerik**, volume, **size primer / sekunder**, kategori, ID produk dan jenis packaging mengikuti dua Google Sheet (dibagikan "Siapa saja yang memiliki link"):

- **Numerik (All Brand)** `1UROsGQ7trBLxnOaMcq9vXiuZpzxwsMp5HL27jRQKJe8`: satu tab per brand (kolom NUMERIK, NAMA PRODUK, BRAND, SIZE PRIMER, SIZE SEKUNDER, VOLUME, KATEGORI, PACKAGING).
- **ID PRODUK (All Category)** `1x6I7YkwinSJa0nNQ3LVaYwdEa2RT7SUCXDeXkMSdLl8`: satu tab per kategori (KOSMETIK, PKRT, PANGAN, …) berisi ID PRODUK per numerik.

Semua tab dibaca otomatis (tab baru ikut terbaca). Data diterapkan saat aplikasi start (snapshot `seed/master-sheet.json`, perbarui dengan `node scripts/snapshot-master.js`), dibaca ulang dari sheet di latar belakang, dan diterapkan lagi setiap selesai Sinkron Google Drive. Admin dapat menjalankan ulang lewat **Kelola Katalog → Sinkron Master (Google Sheet)** dan melihat laporannya (kode berubah, ukuran file yang diganti, produk baru dari sheet, dll.). Produk yang ada di sheet tetapi belum punya folder Drive dibuat sebagai produk "Sheet" tanpa file.

**File contoh generator**: untuk produk tertentu (`seed/generator-templates.json`, saat ini M092, M093, M094) generator selalu memakai file contoh sehingga posisi BN/EXP sama persis dengan contoh. Jika BN/EXP di file contoh berupa outline (M092), outline di area tersebut dihapus dan diganti teks baru dengan posisi, sudut, ukuran dan ketebalan yang sama. Admin juga dapat mengisi *File contoh untuk generator BN/EXP* pada setiap file di detail produk.

## Catatan generator batch/exp

- **Penomoran sesuai POB/KO/PD/001.01**: desainer cukup mengisi tanggal produksi + masa simpan (bulan). Nomor batch = urutan produksi (3 digit; berlanjut sepanjang tahun, kembali ke 001 di tahun baru; per produk atau semua produk — diatur admin) + `MMYY` + Kode SKU, mis. `0011126A28`; expired = produksi + masa simpan + 1 bulan cadangan. Nomor batch yang sudah dipakai (di aplikasi atau tab Nomor Batch) diperingatkan.
- Kode SKU dibaca dari Google Sheet *Numerik Sticker* (`seed/sku-map.json` sebagai salinan awal). Produk baru otomatis mendapat Kode Numerik & Kode SKU berikutnya dan ditulis ke sheet lewat Apps Script — lihat `PANDUAN-GOOGLE-SHEET.md`.
- **Kualitas cetak dijaga**: setiap file hasil dibandingkan dengan file asli — seluruh gambar harus identik byte-per-byte (resolusi, kompresi, ruang warna) dan ukuran halaman (Media/Trim/Bleed box) sama; jika tidak, file ditolak.
- Purchase Request ke vendor hanya memuat link **file jadi** (URL lengkap, tidak terpotong), tanpa file mentah/master Drive.
- **Pembagian batch**: tim desain dapat membagi satu item request (mis. 10.000 pcs) menjadi beberapa batch (mis. 4 × 2.500 pcs) — tiap batch punya nomor batch, expired, qty, dan file siap cetak sendiri; ikut tercantum di Purchase Request, ringkasan PDF, dan data R&D (satu baris per batch).
- **Kemasan tanpa batch & expired**: hilangkan centang di generator → semua tulisan BN/EXP (termasuk labelnya) dihapus dari file siap cetak. ACC Desainer & Purchasing baru bisa dilakukan setelah setiap sticker diproses (batch atau tanpa batch).
- Generator menampilkan **riwayat urutan produksi**: batch terakhir produk tersebut, urutan terakhir produk itu di tahun produksi, dan 6 nomor batch terakhir produk itu (aplikasi + tab Nomor Batch).
- Role **R&D** (`rnd`): menu **Data Batch & ACC** untuk melihat & mengunduh Excel seluruh sticker yang sudah diberi nomor batch, beserta status/tanggal ACC Desainer & Purchasing, qty, tanggal request, dan vendor. Sheet kedua berisi arsip dari Google Sheet. Akun `rnd` dibuat otomatis sekali bila `DEFAULT_PASSWORD` diisi di `.env`.
- Teks dideteksi otomatis dari pola `BN.` / `BN:` / `No. Batch` dan `EXP.` / `Exp.` / `ED`; awalan asli dipertahankan.
- Stroke yang di-expand Illustrator dibersihkan dan diterapkan ulang ke teks baru, jadi tidak ada "bayangan" angka lama. Data edit Illustrator (PieceInfo) yang masih berisi angka lama dibuang dari PDF hasil.
- Uji pada 40 sticker acak: 31 berhasil, 0 rusak; sisanya tidak punya teks batch hidup (sudah di-outline / tidak ada batch) dan aplikasi menampilkan pesan jelas.
- Lihat `fonts/README.md` untuk memakai Courier New asli.

## Tes

```bash
npm test
```

## Performa

- PDF diproses di *worker thread* (`src/pdfWorker.js`) sehingga generate file besar tidak membuat aplikasi lambat untuk pengguna lain.
- Respons API & aset (app.js, app.css) dikompres gzip; aset divalidasi dengan ETag (304) — `src/perf.js`.
- Thumbnail dimuat saat terlihat di layar (lazy-load), disimpan di cache browser 7 hari, dan dipanaskan di background setelah start/sinkron.
- File PDF sumber dari Google Drive dipakai ulang (≤10 menit) antara deteksi dan generate; hasil deteksi di-cache.
