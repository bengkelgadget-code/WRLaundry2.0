# Panduan Setup Release Keystore (Sekali Saja)

Agar setiap APK hasil build GitHub Actions dapat langsung me-**replace / update** APK yang sudah terpasang di HP tanpa error *"App not installed / signature mismatch"*, seluruh build release **harus** ditandatangani dengan satu keystore yang sama (tetap).

> [!IMPORTANT]
> **Catatan Jujur Migrasi Pertama Kali:**
> APK lama yang terpasang di HP sebelum Fase 1 dibuat menggunakan keystore sementara yang di-generate acak di runner CI dan langsung terhapus setelah build selesai. Karena kunci lamanya tidak tersimpan, pada saat migrasi pertama kali ke keystore tetap ini Anda wajib melakukan **SATU KALI uninstall APK lama lalu install ulang APK baru** di setiap HP. Setelah itu, semua rilis APK berikutnya dapat langsung di-install/update menimpa versi sebelumnya tanpa uninstall.

---

## Langkah 1: Buat File Keystore (Sekali di PC Anda)

Jalankan perintah berikut di PowerShell / Command Prompt (simpan di folder aman di luar repo Git, misalnya `D:\KEYSTORE\`):

```powershell
mkdir D:\KEYSTORE -Force
keytool -genkeypair -v `
  -keystore D:\KEYSTORE\wrlaundry-release.keystore `
  -alias wrlaundry `
  -keyalg RSA `
  -keysize 2048 `
  -validity 10000
```

> Catatan:
> - Isi password keystore dan data identitas (CN, OU, dst.) sesuai keinginan Anda.
> - **Simpan password dan file `D:\KEYSTORE\wrlaundry-release.keystore` di tempat aman (backup ke cloud pribadi/password manager).**
> - **JANGAN pernah commit file `.keystore` atau password asli ke repositori GitHub!**

Jika pada mesin Windows `keytool` belum ada di PATH, gunakan path JDK yang sudah terpasang:
```powershell
& "C:\Program Files\Microsoft\jdk-17.0.20.101-hotspot\bin\keytool.exe" -genkeypair -v -keystore D:\KEYSTORE\wrlaundry-release.keystore -alias wrlaundry -keyalg RSA -keysize 2048 -validity 10000
```

---

## Langkah 2: Encode Keystore ke Base64

Di PowerShell, salin isi file keystore dalam format Base64 ke clipboard (tanpa membuat file di dalam repo):

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("D:\KEYSTORE\wrlaundry-release.keystore")) | Set-Clipboard
```

*(Untuk macOS/Linux: `base64 -w 0 wrlaundry-release.keystore` atau `base64 -i wrlaundry-release.keystore | pbcopy`.)*

---

## Langkah 3: Simpan 4 GitHub Secrets

Buka repositori **bengkelgadget-code/WRLaundry2.0** di GitHub → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**, lalu tambahkan keempat secret berikut:

| Nama Secret | Isi |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | Hasil Base64 dari Langkah 2 (paste dari clipboard) |
| `KEYSTORE_PASSWORD` | Password keystore yang Anda masukkan saat `keytool` |
| `KEY_ALIAS` | Nama alias yang digunakan (mis. `wrlaundry`) |
| `KEY_PASSWORD` | Password key untuk alias tersebut *(untuk format PKCS12 standar Java 17, sama dengan `KEYSTORE_PASSWORD`)* |

---

## Langkah 4: Verifikasi Signature & Version Code CI

1. Setelah keempat secret tersimpan, push commit ke `main` (atau jalankan workflow **Android Build & Release** dua kali berurutan via tab **Actions** → **Run workflow**).
2. Pastikan kedua build berstatus hijau (**Success**) dan periksa pada log CI bahwa `versionCode` naik (mis. `1070`, lalu `1071`) serta `Signer #1 certificate SHA-256 digest` pada kedua APK **identik**.
3. Di Windows (bila Android SDK `apksigner` tersedia) atau langsung dari log CI, fingerprint sertifikat APK dapat diperiksa dengan:
   ```powershell
   apksigner verify --print-certs Waroenk-Laundry-Release.apk
   ```
   Untuk memeriksa fingerprint langsung dari file keystore sumber Anda:
   ```powershell
   keytool -list -v -keystore D:\KEYSTORE\wrlaundry-release.keystore -alias wrlaundry
   ```
