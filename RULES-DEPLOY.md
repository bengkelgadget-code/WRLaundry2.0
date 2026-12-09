# Panduan Deploy Rules Firebase Realtime Database (`kasirwaroeng-laundry`)

> [!IMPORTANT]
> File [`database.rules.json`](database.rules.json) di repository **TIDAK otomatis aktif** hanya dengan `git commit` / `git push`. Anda harus mem-publish-nya ke Firebase Console atau lewat Firebase CLI.

---

## Ringkasan Aturan Keamanan

- **Tanpa login (`auth == null`)**: Baca dan tulis ke seluruh database **DITOLAK**.
- **Indeks Role (`appData/userRoles/$uid`)**: Karena node `appData/users` di-key berdasarkan ID user (`USR-0001`, `4819A229`, dst.) bukan `auth.uid`, RTDB Rules memeriksa role lewat `root.child('appData/userRoles').child(auth.uid).child('role').val()`.
- **Role `ADMIN`**: Bisa membaca dan menulis seluruh node di `appData` (`produksi`, `pelanggan`, `waktu`, `kiloan`, `satuan`, `pewangi`, `member`, `users`, `userRoles`, `pengaturan`).
- **Role `STAFF`**: Bisa membaca data master & produksi, serta boleh **menulis node `produksi` dan `pelanggan`** *(karena POS Staff membuat pelanggan baru dan memotong kuota member langsung ke node `pelanggan`)*. Staff **TETAP TIDAK BOLEH** menulis ke `users`, `userRoles`, `pengaturan`, maupun master data/harga lainnya (`waktu`, `kiloan`, `satuan`, `pewangi`, `member`).

---

## Langkah Wajib SEBELUM Mengaktifkan Rules (Agar Admin Tidak Terkunci)

Node `appData/userRoles` harus sudah terisi sebelum `database.rules.json` di-publish:

1. **Cara Otomatis (Paling Mudah)**:
   - Update aplikasi versi Fase 3 (web/APK) terlebih dahulu, lalu login sekali menggunakan akun Admin (`zainal`) **sebelum** mengganti Rules di Firebase Console.
   - Aplikasi akan otomatis membuatkan node `appData/userRoles` untuk semua user aktif yang sudah punya `UID` (`zainal`, `fitra`, `laundry`).
2. **Atau Cara Manual di Firebase Console**:
   - Buka [Firebase Console → Realtime Database → Data (`kasirwaroeng-laundry`)](https://console.firebase.google.com/project/kasirwaroeng-laundry/database/kasirwaroeng-laundry-default-rtdb/data).
   - Pastikan di bawah `appData` sudah ada node `userRoles`. Jika belum, buat node `appData/userRoles` dengan data UID user saat ini (cek UID masing-masing di tab **Authentication → Users**), contoh struktur per `$uid`:
     ```json
     {
       "<UID_ADMIN>": { "userId": "4819A229", "role": "ADMIN" },
       "<UID_STAFF_1>": { "userId": "16DC4E91", "role": "STAFF" },
       "<UID_STAFF_2>": { "userId": "USR-001", "role": "STAFF" }
     }
     ```

---

## Cara Deploy Rules

### Opsi A — Lewat Firebase Console (Tanpa Install CLI)
1. Buka [Firebase Console → Realtime Database → Rules](https://console.firebase.google.com/project/kasirwaroeng-laundry/database/kasirwaroeng-laundry-default-rtdb/rules).
2. Salin seluruh isi file [`database.rules.json`](database.rules.json) di repo ini dan tempel ke editor Rules di Firebase Console.
3. Klik **Rules Playground** (Simulator) di editor Console untuk menguji:
   - **Read** `/appData` dengan `Authenticated: false` → harus **Simulated read denied**.
   - **Write** `/appData/users/USR-001` dengan UID milik Staff → harus **Simulated write denied**.
   - **Write** `/appData/pengaturan` dengan UID milik Staff → harus **Simulated write denied**.
   - **Write** `/appData/produksi/TX-TEST` dan `/appData/pelanggan/PLG-TEST` dengan UID milik Staff → harus **Simulated write allowed**.
4. Klik **Publish**.

### Opsi B — Lewat Firebase CLI
```bash
npm install -g firebase-tools
firebase login
firebase use kasirwaroeng-laundry
firebase deploy --only database
```
*(Jika diminta inisialisasi `firebase.json`, arahkan `database.rules` ke `database.rules.json`).*

---

## Tentang `apiKey` Firebase di Kode Web
Nilai `apiKey`, `projectId`, dan `databaseURL` di [`src/stores/useAppStore.js`](src/stores/useAppStore.js) **memang bersifat publik secara desain (*public by design*)** — siapa pun memang bisa melihatnya di bundel aplikasi web maupun APK. Yang melindungi seluruh data Anda dari akses ilegal adalah kombinasi **Firebase Authentication (Fase 2) + RTDB Security Rules (`database.rules.json`)** yang telah dipublikasikan di server Firebase, bukan menyembunyikan `apiKey`.
