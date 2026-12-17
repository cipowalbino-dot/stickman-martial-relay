# Deploy Relay Gratis — EulerStream + Render

Jalur gratis yang dipilih:

- **EulerStream Community**: API key gratis, tanpa kartu kredit.
- **Render Free Web Service**: Node.js, WebSocket, 512 MB, 750 jam/bulan,
  tanpa kartu untuk layanan gratis. Layanan tidur setelah ±15 menit tanpa
  trafik dan bangun sekitar semenit saat pertama diakses.

Render Web Service **tidak bisa upload zip langsung**. Kode harus ada di
repo Git (GitHub/GitLab/Bitbucket), repo Git publik, atau Docker image.
Paket zip yang disiapkan adalah isi repo yang tinggal diunggah ke GitHub
dari browser HP.

Jangan kirim API key, token relay, password TikTok, cookie sesi, atau
stream key ke chat. API key dan token hanya diisi di dashboard Render;
token yang sama diisi di aplikasi HP.

## 1. Buat API key EulerStream gratis

1. Buka `https://www.eulerstream.com` di browser HP.
2. Daftar akun gratis / Community. Tidak perlu kartu kredit.
3. Masuk Dashboard, buat API key baru.
4. Salin key saat ditampilkan dan simpan di catatan pribadi. Key hanya
   ditampilkan sekali; kalau hilang, buat/roll key baru.
5. Jangan tempel key ke GitHub, zip, atau chat.

## 2. Unggah paket server ke GitHub dari HP

1. Unduh `stickman-relay-render-gratis.zip`, lalu ekstrak di HP.
2. Buka `https://github.com`, masuk atau buat akun gratis.
3. Ketuk **+ → New repository**.
4. Nama repo bebas, misalnya `stickman-martial-relay`. Pilih **Private**
   bila tersedia. Jangan centang README/.gitignore/license karena file
   sudah ada di paket.
5. Ketuk **Create repository**.
6. Di halaman repo kosong, ketuk **uploading an existing file**.
7. Pilih semua isi hasil ekstrak zip, bukan folder zip-nya. File
   `render.yaml`, `package.json`, `package-lock.json`, dan `server.js`
   harus berada di halaman utama repo, bukan di dalam subfolder.
8. Ketuk **Commit changes**.

Kalau file tersembunyi seperti `.gitignore`, `.env.example`, dan
`.node-version` tidak ikut terpilih dari HP, tidak apa-apa; tiga file
itu bukan syarat jalan. Yang wajib ada: `render.yaml`, `package.json`,
`package-lock.json`, `server.js`.

## 3. Deploy di Render

1. Buka `https://dashboard.render.com`, daftar/masuk. Pakai akun GitHub
   yang sama supaya repo mudah dipilih.
2. Ketuk **New → Blueprint**.
3. Hubungkan GitHub bila diminta, izinkan akses ke repo
   `stickman-martial-relay` saja bila pilihan itu tersedia.
4. Pilih repo tersebut. Render membaca `render.yaml` otomatis:
   Web Service Node, plan **Free**, region Singapore,
   build `npm ci --omit=dev`, start `npm start`, health check `/health`.
5. Saat diminta environment variable, isi:
   - `EULER_API_KEY` = API key EulerStream dari langkah 1.
   - `RELAY_TOKEN` = kata sandi acak panjang buatan sendiri. Simpan;
     token yang sama nanti diisi di aplikasi. Jangan pakai password
     TikTok/email.
6. Ketuk **Apply / Deploy Blueprint**. Tunggu sampai status **Live**.
7. Catat alamat layanan, bentuknya
   `https://stickman-martial-relay.onrender.com` atau dengan akhiran
   acak dari Render.
8. Cek bangunnya server: buka alamat itu ditambah `/health`, contoh
   `https://stickman-martial-relay.onrender.com/health`.
   Hasil sehat berbentuk `{"ok":true,...}`. Akses pertama sesudah tidur
   bisa menunggu sekitar semenit; jangan refresh berulang-ulang.

Kalau menu Blueprint tidak ketemu, pakai **New → Web Service**, pilih
repo yang sama, lalu isi manual: Language **Node**, Build Command
`npm ci --omit=dev`, Start Command `npm start`, Instance Type **Free**,
Health Check Path `/health`, dan dua environment variable di atas.

## 4. Sambungkan aplikasi HP

Di aplikasi Stickman Martial Live v1.2:

- Username TikTok: `@usernamekamu`
- Alamat server: alamat Render diganti `https://` menjadi `wss://`,
  tanpa `/health`. Contoh:
  `wss://stickman-martial-relay.onrender.com`
- Token server: `RELAY_TOKEN` yang sama persis dengan di Render.

Urutan tes:

1. Buka `https://alamat-render/health` dulu buat membangunkan server.
2. Mulai live **publik** Game Mobile di TikTok, pindah ke aplikasi arena.
3. Ketuk **TES KONEK TIKTOK LIVE** sekali saja.
4. Komentar dari penonton, lalu tes mawar satu kali. Nama asli harus
   masuk arena dan status aplikasi menunjukkan event terakhir.

## Batas gratis yang wajib tahu

- Render gratis tidur setelah ±15 menit tanpa trafik. Selalu buka
  `/health` dan tunggu sampai sehat sebelum mulai live.
- EulerStream Community gratis punya batas rate limit. Jangan pencet
  TES KONEK berulang-ulang; kalau kena rate limit, tunggu beberapa menit.
- Live privat, teman saja, atau orang tertentu kemungkinan tidak
  terbaca. Tes koneksi wajib live publik.
- Connector ini tidak resmi. TikTok bisa mengubah sistemnya dan
  koneksi bisa berhenti sampai library diperbarui.
- Server tidak butuh password TikTok, cookie sesi, atau stream key.
  Jangan pernah mengisinya di mana pun.
