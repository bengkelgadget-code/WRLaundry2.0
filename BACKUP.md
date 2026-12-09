# Panduan Backup & Restore Firebase Realtime Database (`kasirwaroeng-laundry`)

Karena aplikasi **WR Laundry** sekarang menjadikan **Firebase Realtime Database** sebagai satu-satunya sumber kebenaran (tanpa Google Apps Script / Google Sheets), backup rutin database sangat penting untuk mencegah kehilangan data akibat kesalahan edit/hapus atau insiden perangkat.

---

## 1. Cara Export (Backup) Manual dari Firebase Console

1. Buka [Firebase Console → Realtime Database → Data (`kasirwaroeng-laundry`)](https://console.firebase.google.com/project/kasirwaroeng-laundry/database/kasirwaroeng-laundry-default-rtdb/data).
2. Klik node **`appData`** (atau biarkan di root database bila ingin mem-backup seluruh isi database).
3. Klik ikon **titik tiga (`⋮`)** di pojok kanan panel data.
4. Pilih **Export JSON**.
5. Browser akan mengunduh file bernama `kasirwaroeng-laundry-default-rtdb-appData-export.json`.
6. Ganti nama file dengan tanggal backup, misalnya:
   `backup-wrlaundry-2026-12-09.json`
7. Simpan file ke **Google Drive pribadi** dan/atau folder cadangan di komputer (di luar repo Git agar data pelanggan tidak masuk ke GitHub publik).

### Jadwal Backup yang Disarankan
- **Rutin**: Minimal **1x setiap minggu** (mis. setiap hari Minggu malam setelah tutup toko).
- **Wajib Insidental**: Selalu export backup **sesaat sebelum** melakukan update aplikasi versi besar, migrasi data, atau penghapusan massal di Master Data / Transaksi.

### Batasan Backup Manual
- Backup manual mengandalkan kedisiplinan operator/Admin untuk menekan **Export JSON** sesuai jadwal.
- Jika di masa depan ingin backup otomatis terjadwal tanpa biaya tambahan (selama masuk kuota gratis GitHub Actions), Anda dapat membuat workflow cron mingguan terpisah di GitHub Actions yang mengambil `https://kasirwaroeng-laundry-default-rtdb.asia-southeast1.firebasedatabase.app/appData.json` menggunakan credential Service Account/Database Secret yang disimpan di GitHub Secrets, lalu menyimpannya sebagai Artifact privat. *(Belum diaktifkan otomatis di fase ini karena workflow CI belum disentuh).*

---

## 2. Cara Restore (Import JSON) ke Firebase

> [!CAUTION]
> **PERINGATAN KERAS:** Proses **Import JSON** di Firebase Console **MENIMPA SELURUH DATA** di bawah node yang sedang dipilih! Selalu export kondisi database saat ini dulu sebelum me-restore file lama, dan pastikan Anda berada di node yang **persis sama** dengan saat export dilakukan.

1. Buka [Firebase Console → Realtime Database → Data](https://console.firebase.google.com/project/kasirwaroeng-laundry/database/kasirwaroeng-laundry-default-rtdb/data).
2. **Cocokkan path export dengan target import**:
   - Jika saat export Anda memilih node **`appData`**, maka saat restore klik terlebih dahulu node **`appData`**.
   - Jika saat export Anda berada di root (`kasirwaroeng-laundry-default-rtdb`), tetaplah di root.
3. Klik ikon **titik tiga (`⋮`)** di pojok kanan → pilih **Import JSON**.
4. Pilih file `.json` cadangan yang sudah terverifikasi valid (buka sebentar dengan text editor untuk memastikan file tidak kosong / korup).
5. Konfirmasi proses import, tunggu hingga selesai, lalu buka aplikasi WR Laundry untuk memastikan transaksi, pelanggan, master data, dan `userRoles` terbaca normal.

---

## 3. Langkah Penghapusan Project Google Apps Script & Pengarsipan Sheets

> [!WARNING]
> **JANGAN HAPUS PROJECT APPS SCRIPT SEBELUM VERIFIKASI SELESAI!**
> Aplikasi versi lama yang mungkin masih terbuka di HP kasir lain atau browser yang belum ter-update masih memanggil URL Apps Script lama. Hapus project Apps Script **HANYA SETELAH** seluruh perangkat kasir/Admin sudah ter-update ke versi Fase 3 (web + APK) dan terbukti berjalan normal hanya dengan Firebase.

### Urutan yang Aman:
1. Pastikan **Fase 3** sudah ter-deploy ke Vercel dan APK baru (hasil build CI setelah Fase 3) sudah terpasang di seluruh HP operasional.
2. Pastikan `database.rules.json` sudah di-publish di Firebase Console dan seluruh user (`ADMIN` & `STAFF`) bisa login, membuat transaksi, mengubah pengaturan, dan membaca data tanpa error.
3. Lakukan **1x Export JSON** dari Firebase Console (Langkah 1 di atas) untuk memastikan cadangan terbaru sudah aman di luar Google Sheets.
4. **Biarkan file Google Sheets tetap ada dalam kondisi beku (arsip)** sampai backup JSON Firebase terbukti berjalan lancar minimal beberapa minggu operasional. **Jangan langsung menghapus file Sheet-nya.**
5. Setelah yakin tidak ada perangkat lama yang masih memakai kode GAS, barulah nonaktifkan/hapus Web App Apps Script:
   - Buka [Google Apps Script Dashboard (`script.google.com`)](https://script.google.com/).
   - Buka project Apps Script WR Laundry → klik **Deploy** → **Manage deployments** → klik ikon **Archive deployment** (atau tutup akses *Who has access* / **Delete project** bila sudah tidak dipakai).
