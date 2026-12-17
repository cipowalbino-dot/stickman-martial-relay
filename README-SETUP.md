# Server Relay Event TikTok LIVE — Stickman Martial Live

Server kecil ini membaca event live publik TikTok dari username saja
(komentar, gift, like, follow, share) lalu meneruskannya ke aplikasi
Stickman Martial Live di HP lewat WebSocket. HP tidak dibebani kerja
membaca event; HP hanya me-render arena dan menyiarkan layar.

Jalur ini TIDAK RESMI (tiktok-live-connector). TikTok bisa mengubah
sistemnya sewaktu-waktu dan koneksi bisa berhenti sampai library
diperbarui. Live privat / teman saja / orang tertentu kemungkinan
tidak terbaca; tes koneksi wajib live publik.

## Yang dibutuhkan

1. API key gratis EulerStream (sign server). Tanpa key, koneksi ditolak
   401 "Anonymous access is not available" — sudah terbukti saat dites
   17 Des 2026. Buat akun gratis di https://www.eulerstream.com
   (tanpa kartu kredit), salin API key dari dashboard.
   Tier gratis sangat terbatas rate limit-nya: jangan pencet tes
   berulang-ulang, dan satu server cukup untuk satu live.
2. Tempat menjalankan server yang bisa dijangkau HP lewat internet
   (alamat `wss://...`). VM Muse tidak menyediakan endpoint publik,
   jadi server perlu di-host di layanan Node.js mana pun yang memberi
   alamat HTTPS/WSS publik, atau dijalankan di komputer sendiri lalu
   diekspos lewat tunnel HTTPS yang aman.
3. Token relay buatan sendiri (kata sandi acak panjang) agar orang lain
   tidak bisa memakai servermu. Token yang sama diisi di aplikasi.

JANGAN pernah mengisi password TikTok, cookie sesi, atau stream key
di server maupun aplikasi. Server hanya butuh username publik.

## Menjalankan

```bash
cd server
npm install
PORT=8787 EULER_API_KEY=xxx RELAY_TOKEN=tokenrahasia npm start
```

Cek sehat: buka `https://alamat-server/health` -> `{"ok":true,...}`.

Tes lokal tanpa TikTok (event contoh berlabel simulasi):

```bash
npm run simulate
npm test
```

## Mengisi di aplikasi

Di layar awal aplikasi Stickman Martial Live:

- Username TikTok: `@usernamekamu`
- Alamat server: `wss://alamat-server` (tanpa path tambahan)
- Token server: token yang sama dengan `RELAY_TOKEN`
- Ketuk **TES KONEK TIKTOK LIVE** saat live publik sedang berjalan.

Status di aplikasi akan menunjukkan: menyambung, tersambung ke room,
belum live/offline, kena rate limit, atau error beserta sebabnya.
