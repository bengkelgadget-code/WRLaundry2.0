<script setup>
import { ref, computed, onMounted, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useAppStore } from '../stores/useAppStore';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { DEFAULT_CLOUDINARY_CLOUD_NAME, DEFAULT_CLOUDINARY_UPLOAD_PRESET } from '../utils/cloudinary';
import { formatByteSize } from '../utils/photoMigration';
import BluetoothManagerModal from '../components/BluetoothManagerModal.vue';

const store = useAppStore();
const router = useRouter();

const appZoom = computed({
    get: () => store.appZoom,
    set: (val) => store.setAppZoom(parseInt(val))
});

const THEME_STORAGE_KEY = 'waroenk_theme';
const readSavedTheme = () => {
    try {
        return localStorage.getItem(THEME_STORAGE_KEY) === 'kasirlaris' ? 'kasirlaris' : 'tosca';
    } catch (_) {
        return 'tosca';
    }
};
const activeTheme = ref(readSavedTheme());

const selectTheme = (theme) => {
    const normalized = theme === 'kasirlaris' ? 'kasirlaris' : 'tosca';
    activeTheme.value = normalized;
    try {
        localStorage.setItem(THEME_STORAGE_KEY, normalized);
    } catch (_) {}
    if (typeof document !== 'undefined' && document.documentElement) {
        document.documentElement.setAttribute('data-theme', normalized);
    }
};

const formData = ref({
    namaToko: '',
    alamatToko: '',
    noTelp: '',
    logo: '',
    printerMac: '',
    footerText: '',
    cloudinaryCloudName: DEFAULT_CLOUDINARY_CLOUD_NAME,
    cloudinaryUploadPreset: DEFAULT_CLOUDINARY_UPLOAD_PRESET
});

const isSaving = ref(false);
const saveSuccess = ref(false);
const logoError = ref('');
const MAX_LOGO_SIZE_BYTES = 1 * 1024 * 1024; // 1MB

const formatBuildTimestamp = (raw) => {
    if (!raw) return '-';
    const numeric = Number(raw);
    const date = !Number.isNaN(numeric) && String(raw).trim().length >= 10
        ? new Date(numeric)
        : new Date(raw);
    if (Number.isNaN(date.getTime())) return String(raw);
    return date.toLocaleString('id-ID', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        timeZoneName: 'short'
    });
};

const appVersionInfo = ref({
    versionName: import.meta.env.VITE_APP_VERSION || '1.0.0',
    versionCode: import.meta.env.VITE_APP_VERSION_CODE || '-',
    buildDate: formatBuildTimestamp(import.meta.env.VITE_BUILD_DATE),
    otaVersion: localStorage.getItem('app_version') ? formatBuildTimestamp(localStorage.getItem('app_version')) : '',
    platform: Capacitor.isNativePlatform() ? 'Android APK' : 'Web Browser'
});

const loadSettings = () => {
    if (store.appData && store.appData.pengaturan) {
        let p = store.appData.pengaturan;
        if (Array.isArray(p)) {
            p = p[0] || {};
        }
        formData.value = {
            namaToko: p.namaToko || p['Nama Toko'] || '',
            alamatToko: p.alamatToko || p['Alamat Toko'] || '',
            noTelp: p.noTelp || p['No Telp'] || '',
            logo: p.logo || '',
            printerMac: p.printerMac || '',
            footerText: p.footerText || '',
            cloudinaryCloudName: p.cloudinaryCloudName || p['Cloudinary Cloud Name'] || DEFAULT_CLOUDINARY_CLOUD_NAME,
            cloudinaryUploadPreset: p.cloudinaryUploadPreset || p['Cloudinary Upload Preset'] || DEFAULT_CLOUDINARY_UPLOAD_PRESET
        };
    }
};

watch(() => store.appData.pengaturan, () => {
    if (!isSaving.value) loadSettings();
}, { deep: true });

onMounted(async () => {
    loadSettings();

    if (Capacitor.isNativePlatform()) {
        try {
            const info = await CapacitorApp.getInfo();
            if (info?.version) appVersionInfo.value.versionName = info.version;
            if (info?.build) appVersionInfo.value.versionCode = info.build;
        } catch (e) {
            console.warn('Gagal mengambil informasi versi aplikasi:', e);
        }
    }

    if (!import.meta.env.VITE_BUILD_DATE) {
        try {
            const res = await fetch('./version.json', { cache: 'no-store' });
            const contentType = res.headers.get('content-type') || '';
            if (res.ok && contentType.includes('application/json')) {
                const data = await res.json();
                if (data?.version) {
                    appVersionInfo.value.buildDate = formatBuildTimestamp(data.version);
                }
            }
        } catch (e) {
            // Abaikan bila version.json belum tersedia di mode dev
        }
    }
});

const handleImageUpload = (event) => {
    if (!isAdminUser.value) return;
    const inputEl = event.target;
    const file = inputEl?.files?.[0];
    if (!file) return;

    logoError.value = '';

    if (!file.type.startsWith('image/')) {
        logoError.value = 'File harus berupa gambar (JPG/PNG).';
        alert(logoError.value);
        inputEl.value = '';
        return;
    }

    if (file.size > MAX_LOGO_SIZE_BYTES) {
        const sizeMb = (file.size / (1024 * 1024)).toFixed(2);
        logoError.value = `Ukuran file (${sizeMb} MB) melebihi batas maksimal 1 MB. Pilih gambar yang lebih kecil.`;
        alert(logoError.value);
        inputEl.value = '';
        return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
        formData.value.logo = e.target.result;
    };
    reader.readAsDataURL(file);
};

const clearLogo = () => {
    if (!isAdminUser.value) return;
    formData.value.logo = '';
    logoError.value = '';
};

const isAdminUser = computed(() => store.normalizeUserRole(store.currentUser?.Role) === 'ADMIN');
const goBackToPos = () => {
    router.push('/admin/staff');
};
const migration = computed(() => store.photoMigration || {});
const migrationActionError = ref('');

const migrationPercent = computed(() => {
    const total = Number(migration.value.totalRecords) || 0;
    const scanned = Number(migration.value.scannedCount) || 0;
    if (total <= 0) {
        return migration.value.status === 'completed' ? 100 : 0;
    }
    return Math.min(100, Math.round((scanned / total) * 100));
});

const migrationStatusMeta = computed(() => {
    const st = migration.value.status;
    if (st === 'running') return { text: 'Sedang Berjalan', cls: 'badge-brand' };
    if (st === 'paused') return { text: 'Dijeda', cls: 'badge-warning' };
    if (st === 'completed') return { text: 'Selesai', cls: 'badge-success' };
    if (st === 'error') return { text: 'Terhenti / Error', cls: 'badge-danger' };
    return { text: 'Siap', cls: 'bg-surface-muted text-muted border-line' };
});

const handleStartOrResumeMigration = async (resume = true) => {
    if (!isAdminUser.value) return;
    migrationActionError.value = '';
    try {
        await store.startPhotoMigration({ resume });
    } catch (err) {
        migrationActionError.value = err?.message || 'Gagal menjalankan migrasi foto.';
    }
};

const handlePauseMigration = () => {
    if (!isAdminUser.value) return;
    migrationActionError.value = '';
    store.pausePhotoMigration();
};

const handleRetryFailedMigration = async () => {
    if (!isAdminUser.value) return;
    migrationActionError.value = '';
    try {
        await store.retryFailedPhotoMigrations();
    } catch (err) {
        migrationActionError.value = err?.message || 'Gagal mengulang foto yang gagal.';
    }
};

const saveSettings = async () => {
    if (!isAdminUser.value) return;
    isSaving.value = true;
    saveSuccess.value = false;
    
    try {
        await store.updateSettings({
            ...formData.value,
            cloudinaryCloudName: String(formData.value.cloudinaryCloudName || '').trim() || DEFAULT_CLOUDINARY_CLOUD_NAME,
            cloudinaryUploadPreset: String(formData.value.cloudinaryUploadPreset || '').trim() || DEFAULT_CLOUDINARY_UPLOAD_PRESET
        });
        saveSuccess.value = true;
        setTimeout(() => {
            saveSuccess.value = false;
        }, 3000);
    } catch (error) {
        console.error("Error saving settings:", error);
        alert("Gagal menyimpan pengaturan.");
    } finally {
        isSaving.value = false;
    }
};

</script>

<template>
    <div class="p-4 sm:p-6 w-full flex-1 flex flex-col min-h-0 min-w-0 items-center overflow-y-auto">
        <div class="w-full max-w-4xl space-y-6 pb-20">
            <!-- Header -->
            <div id="pengaturan-hero-banner" class="bg-tosca-glass text-white rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
                <div>
                    <h2 class="text-xl sm:text-2xl font-black text-white tracking-tight flex items-center">
                        <div class="w-10 h-10 rounded-xl bg-white/15 border border-white/25 text-white flex items-center justify-center mr-3 shrink-0">
                            <i class="ph-bold ph-gear text-xl"></i>
                        </div>
                        {{ isAdminUser ? 'Pengaturan Sistem' : 'Pengaturan Perangkat' }}
                    </h2>
                    <p class="text-brand-50 font-medium text-sm mt-1 ml-[52px]">
                        {{ isAdminUser ? 'Sesuaikan informasi toko, koneksi printer, dan preferensi struk aplikasi Anda.' : 'Atur ukuran tampilan aplikasi, koneksi printer Bluetooth, dan cek versi aplikasi.' }}
                    </p>
                </div>
                <button
                    v-if="!isAdminUser"
                    id="btn-pengaturan-back-pos"
                    type="button"
                    @click="goBackToPos"
                    class="min-h-[44px] px-4 py-2.5 bg-surface text-brand-800 hover:bg-brand-50 rounded-xl text-xs font-bold inline-flex items-center gap-2 shadow-xs active:scale-[0.98] transition-[background-color,transform] duration-150 shrink-0"
                >
                    <i class="ph-bold ph-arrow-left text-base"></i>
                    <span>Kembali ke POS</span>
                </button>
            </div>

            <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
                <!-- Col 1: Informasi Toko & Tampilan -->
                <div class="space-y-6">
                    <div v-if="isAdminUser" id="settings-store-info-card" class="ui-card p-6 sm:p-7">
                        <h3 class="text-lg font-bold text-ink mb-5 flex items-center gap-2.5">
                            <span class="ui-icon-chip bg-tosca-glass"><i class="ph-fill ph-storefront"></i></span> Informasi Toko
                        </h3>
                        
                        <div class="space-y-4">
                            <div>
                                <label class="block text-[0.6875rem] font-extrabold text-muted mb-1.5 uppercase tracking-wide">Nama Laundry</label>
                                <input type="text" v-model="formData.namaToko" placeholder="Masukkan nama toko..." class="ui-input">
                            </div>
                            <div>
                                <label class="block text-[0.6875rem] font-extrabold text-muted mb-1.5 uppercase tracking-wide">Nomor Telepon / WA</label>
                                <input type="text" v-model="formData.noTelp" placeholder="Contoh: 08123456789" class="ui-input num-tabular">
                            </div>
                            <div>
                                <label class="block text-[0.6875rem] font-extrabold text-muted mb-1.5 uppercase tracking-wide">Alamat Toko</label>
                                <textarea rows="3" v-model="formData.alamatToko" placeholder="Alamat lengkap toko..." class="ui-input py-3 font-medium text-ink-body resize-none"></textarea>
                            </div>
                        </div>
                    </div>

                    <!-- Col 1: Logo Upload -->
                    <div v-if="isAdminUser" id="settings-logo-card" class="ui-card p-6 sm:p-7">
                        <h3 class="text-lg font-bold text-ink mb-5 flex items-center gap-2.5">
                            <span class="ui-icon-chip bg-info-700"><i class="ph-fill ph-image"></i></span> Logo Toko
                        </h3>

                        <div class="flex items-center gap-5">
                            <div class="w-24 h-24 bg-surface-subtle rounded-2xl border-2 border-dashed border-line-strong flex items-center justify-center shrink-0 overflow-hidden group relative">
                                <template v-if="formData.logo">
                                    <img :src="formData.logo" class="w-full h-full object-contain p-2" />
                                    <div class="absolute inset-0 bg-ink/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity duration-150">
                                        <button @click="clearLogo" class="w-9 h-9 bg-danger-600 text-white rounded-full flex items-center justify-center shadow-sm active:scale-[0.98] transition-transform duration-150" title="Hapus Logo">
                                            <i class="ph-bold ph-trash"></i>
                                        </button>
                                    </div>
                                </template>
                                <template v-else>
                                    <i class="ph-bold ph-image text-4xl text-line-strong"></i>
                                </template>
                            </div>
                            
                            <div class="flex-1">
                                <input type="file" id="logo-upload" accept="image/png, image/jpeg" class="hidden" @change="handleImageUpload">
                                <label for="logo-upload" class="cursor-pointer min-h-[44px] inline-flex items-center px-5 py-2.5 bg-brand-50 hover:bg-brand-100 border border-brand-200 text-brand-700 rounded-xl text-sm font-bold shadow-xs active:scale-[0.98] transition-[background-color,transform] duration-150">
                                    <i class="ph-bold ph-upload-simple mr-2 text-lg"></i> Pilih Gambar
                                </label>
                                <p class="text-[0.6875rem] font-semibold text-muted mt-3 bg-surface-subtle px-2.5 py-1.5 rounded-lg inline-block border border-line">Format: JPG, PNG. Max: 1MB.</p>
                                <p v-if="logoError" class="text-xs font-bold text-danger-700 mt-2 flex items-start gap-1.5">
                                    <i class="ph-bold ph-warning-circle text-sm shrink-0 mt-0.5"></i>
                                    <span>{{ logoError }}</span>
                                </p>
                            </div>
                        </div>
                    </div>

                    <!-- Col 1: Cloudinary Unsigned Foto Transaksi -->
                    <div v-if="isAdminUser" id="settings-cloudinary-card" class="ui-card p-6 sm:p-7">
                        <h3 class="text-lg font-bold text-ink mb-2 flex items-center gap-2.5">
                            <span class="ui-icon-chip bg-info-700"><i class="ph-fill ph-cloud-arrow-up"></i></span> Cloudinary Foto Transaksi
                        </h3>
                        <p class="text-xs font-medium text-muted mb-5 leading-relaxed">
                            Foto transaksi menggunakan <strong>Unsigned Upload Preset</strong> Cloudinary ke folder <code class="px-1.5 py-0.5 bg-surface-muted rounded text-ink font-mono">wrlaundry/transaksi</code> (tanpa API key/secret). Tersinkron ke semua HP kasir.
                        </p>

                        <div class="space-y-4">
                            <div>
                                <label class="block text-[0.6875rem] font-extrabold text-muted mb-1.5 uppercase tracking-wide">Cloud Name</label>
                                <input type="text" v-model="formData.cloudinaryCloudName" placeholder="lk35nfxx" class="ui-input font-mono">
                            </div>
                            <div>
                                <label class="block text-[0.6875rem] font-extrabold text-muted mb-1.5 uppercase tracking-wide">Unsigned Upload Preset</label>
                                <input type="text" v-model="formData.cloudinaryUploadPreset" placeholder="WRLaundry_transaksi" class="ui-input font-mono">
                            </div>
                        </div>
                    </div>

                    <!-- Col 1: Tampilan Aplikasi -->
                    <div id="settings-zoom-card" class="ui-card p-6 sm:p-7">
                        <h3 class="text-lg font-bold text-ink mb-5 flex items-center gap-2.5">
                            <span class="ui-icon-chip bg-success-700"><i class="ph-fill ph-monitor"></i></span> Tampilan Aplikasi
                        </h3>

                        <div class="space-y-5">
                            <!-- Pilihan Tema Tampilan (Per Perangkat — Lokal, Admin & Staff) -->
                            <div>
                                <label class="block text-[0.6875rem] font-extrabold text-muted mb-2 uppercase tracking-wide">Tema Tampilan</label>
                                <div role="radiogroup" aria-label="Pilihan tema tampilan" class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    <!-- Option 1: Tosca Glass (Default) -->
                                    <button
                                        id="theme-option-tosca"
                                        type="button"
                                        role="radio"
                                        :aria-checked="activeTheme === 'tosca'"
                                        @click="selectTheme('tosca')"
                                        :class="[
                                            'theme-picker-card text-left rounded-xl p-3 border-2 transition-[border-color,background-color,transform] duration-150 active:scale-[0.98] min-h-[44px]',
                                            activeTheme === 'tosca' ? 'border-brand-600 bg-brand-50' : 'border-line bg-surface hover:border-line-strong'
                                        ]"
                                    >
                                        <!-- Pratinjau mini mandiri gaya Tosca Glass -->
                                        <div style="background:#F2FAF8;border:1px solid #DFF3EE;border-radius:10px;padding:8px;margin-bottom:8px;">
                                            <div style="height:18px;border-radius:6px;background:linear-gradient(135deg,#065F5B 0%,#0AA79A 55%,#12C2B2 100%);margin-bottom:6px;"></div>
                                            <div style="display:flex;gap:6px;align-items:center;">
                                                <div style="flex:1;height:14px;background:#FFFFFF;border:1px solid #DFF3EE;border-radius:5px;"></div>
                                                <div style="width:28px;height:14px;border-radius:5px;background:linear-gradient(135deg,#065F5B,#12C2B2);box-shadow:0 2px 6px rgba(10,167,154,.30);"></div>
                                            </div>
                                        </div>
                                        <div class="flex items-center justify-between gap-2">
                                            <div class="min-w-0">
                                                <p class="text-xs font-extrabold text-ink leading-tight">Tosca Glass</p>
                                                <p class="text-[0.625rem] font-semibold text-muted mt-0.5">Default • Segar &amp; halus</p>
                                            </div>
                                            <span
                                                class="w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0"
                                                :style="activeTheme === 'tosca' ? 'border-color:#078578;background:#078578;color:#fff;' : 'border-color:#94a3b8;background:#fff;'"
                                            >
                                                <i v-if="activeTheme === 'tosca'" class="ph-bold ph-check text-[10px]"></i>
                                            </span>
                                        </div>
                                    </button>

                                    <!-- Option 2: Kasir Laris (Neo-Brutalist Mint) -->
                                    <button
                                        id="theme-option-kasirlaris"
                                        type="button"
                                        role="radio"
                                        :aria-checked="activeTheme === 'kasirlaris'"
                                        @click="selectTheme('kasirlaris')"
                                        :class="[
                                            'theme-picker-card text-left rounded-xl p-3 border-2 transition-[border-color,background-color,transform] duration-150 active:scale-[0.98] min-h-[44px]',
                                            activeTheme === 'kasirlaris' ? 'border-brand-600 bg-brand-50' : 'border-line bg-surface hover:border-line-strong'
                                        ]"
                                    >
                                        <!-- Pratinjau mini mandiri gaya Kasir Laris (tidak ikut berubah oleh tema aktif) -->
                                        <div style="background-color:#EAF7F0;background-image:linear-gradient(to right,#CFE9DB 1px,transparent 1px),linear-gradient(to bottom,#CFE9DB 1px,transparent 1px);background-size:10px 10px;border:2px solid #0B2E2A;border-radius:10px;padding:7px;margin-bottom:8px;box-shadow:2px 2px 0 #0B2E2A;">
                                            <div style="height:18px;border-radius:5px;background:#047857;border:2px solid #0B2E2A;box-shadow:2px 2px 0 #0B2E2A;margin-bottom:6px;display:flex;align-items:center;padding:0 5px;">
                                                <div style="width:18px;height:6px;border-radius:999px;background:#FDE68A;border:1px solid #0B2E2A;"></div>
                                            </div>
                                            <div style="display:flex;gap:6px;align-items:center;">
                                                <div style="flex:1;height:14px;background:#FFFFFF;border:2px solid #0B2E2A;border-radius:5px;box-shadow:2px 2px 0 #0B2E2A;"></div>
                                                <div style="width:28px;height:14px;border-radius:5px;background:#34D399;border:2px solid #0B2E2A;box-shadow:2px 2px 0 #0B2E2A;"></div>
                                            </div>
                                        </div>
                                        <div class="flex items-center justify-between gap-2">
                                            <div class="min-w-0">
                                                <p class="text-xs font-extrabold text-ink leading-tight">Kasir Laris</p>
                                                <p class="text-[0.625rem] font-semibold text-muted mt-0.5">Neo-brutalist mint &amp; tegas</p>
                                            </div>
                                            <span
                                                class="w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0"
                                                :style="activeTheme === 'kasirlaris' ? 'border-color:#0B2E2A;background:#34D399;color:#0B2E2A;' : 'border-color:#94a3b8;background:#fff;'"
                                            >
                                                <i v-if="activeTheme === 'kasirlaris'" class="ph-bold ph-check text-[10px]"></i>
                                            </span>
                                        </div>
                                    </button>
                                </div>
                                <p class="text-[0.625rem] font-semibold text-muted mt-2">Disimpan lokal di perangkat ini — tidak memengaruhi HP lain.</p>
                            </div>

                            <div class="pt-3 border-t border-line">
                                <label class="block text-[0.6875rem] font-extrabold text-muted mb-2 uppercase tracking-wide">Ukuran Tampilan (Zoom)</label>
                                <div class="flex items-center gap-4 min-h-[44px]">
                                    <span class="text-xs font-bold text-muted">A-</span>
                                    <input type="range" min="14" max="20" step="2" v-model="appZoom" class="w-full accent-brand-600 h-2 bg-line rounded-lg appearance-none cursor-pointer">
                                    <span class="text-lg font-bold text-ink-body">A+</span>
                                </div>
                                <div class="flex justify-between text-[0.6875rem] font-bold text-muted mt-1 px-1">
                                    <span>S</span>
                                    <span>Normal</span>
                                    <span>L</span>
                                    <span>XL</span>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                <!-- Col 2: Printer, Ketentuan Struk & Versi -->
                <div class="space-y-6">
                    <div id="settings-printer-card" class="ui-card p-6 sm:p-7">
                        <h3 class="text-lg font-bold text-ink mb-5 flex items-center gap-2.5">
                            <span class="ui-icon-chip bg-info-700"><i class="ph-fill ph-printer"></i></span> Printer Bluetooth
                        </h3>
                        
                        <div class="space-y-4">
                            <!-- Printer selection uses global modal -->
                            <div v-if="store.connectedPrinter" class="p-4 bg-brand-50 border border-brand-200 rounded-xl flex items-center justify-between gap-3">
                                <div class="min-w-0">
                                    <p class="text-[0.6875rem] font-bold text-brand-700 uppercase tracking-wider mb-1">Terkoneksi Saat Ini</p>
                                    <p class="font-bold text-ink truncate">{{ store.connectedPrinter.name }}</p>
                                    <p class="text-xs text-muted font-mono num-tabular">{{ store.connectedPrinter.address }}</p>
                                </div>
                                <div class="w-10 h-10 rounded-full bg-brand-100 text-brand-700 flex items-center justify-center shrink-0">
                                    <i class="ph-fill ph-check-circle text-2xl"></i>
                                </div>
                            </div>
                            <div v-else class="p-4 bg-surface-subtle border border-line rounded-xl flex items-center gap-3">
                                <div class="w-10 h-10 rounded-full bg-surface-muted text-muted flex items-center justify-center shrink-0">
                                    <i class="ph-bold ph-printer-slash text-xl"></i>
                                </div>
                                <div>
                                    <p class="font-bold text-ink-body text-sm">Belum Ada Printer</p>
                                    <p class="text-xs text-muted mt-0.5">Silakan cari dan hubungkan printer Anda.</p>
                                </div>
                            </div>
                            
                            <button id="btn-settings-bluetooth" @click="store.isBluetoothModalOpen = true" type="button" class="w-full min-h-[44px] py-3 px-4 bg-brand-50 hover:bg-brand-100 text-brand-700 font-bold rounded-xl text-sm transition-[background-color,transform] duration-150 active:scale-[0.98] border border-brand-200 flex justify-center items-center shadow-xs">
                                <i class="ph-bold ph-magnifying-glass mr-2 text-lg"></i> Cari Printer Bluetooth
                            </button>
                        </div>
                    </div>

                    <div v-if="isAdminUser" id="settings-receipt-footer-card" class="ui-card p-6 sm:p-7">
                        <h3 class="text-lg font-bold text-ink mb-5 flex items-center gap-2.5">
                            <span class="ui-icon-chip bg-warning-800"><i class="ph-fill ph-receipt"></i></span> Ketentuan Struk
                        </h3>
                        
                        <div class="space-y-4">
                            <div>
                                <label class="block text-[0.6875rem] font-extrabold text-muted mb-1.5 uppercase tracking-wide">Pesan / Syarat & Ketentuan di Bawah Struk</label>
                                <textarea rows="4" v-model="formData.footerText" placeholder="Contoh:&#10;1. Cucian luntur bukan tanggung jawab kami.&#10;2. Terima kasih atas kunjungannya!" class="w-full px-4 py-3 rounded-xl bg-surface-subtle border border-line focus:border-brand-500 focus:ring-2 focus:ring-brand-100 outline-none transition-[border-color,box-shadow] duration-150 text-sm font-medium text-ink-body resize-none leading-relaxed"></textarea>
                                <p class="text-xs text-muted font-medium mt-2 leading-relaxed">
                                    Teks ini akan dicetak otomatis di bagian paling bawah pada setiap struk pelanggan.
                                </p>
                            </div>
                        </div>
                    </div>

                    <!-- Versi Aplikasi -->
                    <div id="settings-version-card" class="ui-card p-6 sm:p-7">
                        <div class="flex items-center justify-between gap-2 mb-5">
                            <h3 class="text-lg font-bold text-ink flex items-center gap-2.5">
                                <span class="ui-icon-chip bg-tosca-glass"><i class="ph-fill ph-info"></i></span> Versi Aplikasi
                            </h3>
                            <span class="badge-chip badge-brand text-[0.625rem]">
                                {{ appVersionInfo.platform }}
                            </span>
                        </div>

                        <div class="grid grid-cols-2 gap-3 text-sm">
                            <div class="bg-surface-subtle border border-line rounded-xl p-3">
                                <p class="text-[0.6875rem] font-extrabold text-muted uppercase tracking-wider mb-1">Version Name</p>
                                <p class="font-black text-ink font-mono num-tabular">v{{ appVersionInfo.versionName }}</p>
                            </div>
                            <div class="bg-surface-subtle border border-line rounded-xl p-3">
                                <p class="text-[0.6875rem] font-extrabold text-muted uppercase tracking-wider mb-1">Version Code</p>
                                <p class="font-black text-ink font-mono num-tabular">{{ appVersionInfo.versionCode }}</p>
                            </div>
                            <div class="col-span-2 bg-surface-subtle border border-line rounded-xl p-3">
                                <p class="text-[0.6875rem] font-extrabold text-muted uppercase tracking-wider mb-1">Tanggal Build</p>
                                <p class="font-bold text-ink-body text-xs sm:text-sm num-tabular">{{ appVersionInfo.buildDate }}</p>
                                <p v-if="appVersionInfo.otaVersion" class="text-[0.6875rem] font-semibold text-brand-700 mt-1 num-tabular">
                                    OTA Terpasang: {{ appVersionInfo.otaVersion }}
                                </p>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <!-- Migrasi Foto Lama ke Cloudinary (Khusus Admin) -->
            <div v-if="isAdminUser" id="photo-migration-card" class="ui-card p-6 sm:p-7">
                <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
                    <h3 class="text-lg font-bold text-ink flex items-center gap-2.5">
                        <span class="ui-icon-chip bg-tosca-glass"><i class="ph-fill ph-images"></i></span> Migrasi Foto Lama ke Cloudinary
                    </h3>
                    <span :class="['badge-chip text-[0.625rem]', migrationStatusMeta.cls]">
                        {{ migrationStatusMeta.text }}
                    </span>
                </div>
                <p class="text-xs font-medium text-muted leading-relaxed mb-4">
                    Memindahkan foto transaksi lama (format base64) di Firebase ke URL Cloudinary (<code class="px-1.5 py-0.5 bg-surface-muted rounded text-ink font-mono">{{ formData.cloudinaryCloudName }}</code> / <code class="px-1.5 py-0.5 bg-surface-muted rounded text-ink font-mono">{{ formData.cloudinaryUploadPreset }}</code>) per batch kecil tanpa memblokir UI. Record yang sudah berupa URL dilewati otomatis, dan foto gagal tidak akan diubah atau hilang.
                </p>

                <div v-if="migration.totalRecords > 0 || migration.scannedCount > 0 || migration.status !== 'idle'" class="mb-4 space-y-3">
                    <div class="flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-ink-body num-tabular">
                        <span>Dipindai: {{ migration.scannedCount }} dari {{ migration.totalRecords || '?' }} transaksi</span>
                        <span class="text-brand-700">{{ migrationPercent }}%</span>
                    </div>
                    <div class="w-full h-2.5 bg-surface-muted rounded-full overflow-hidden border border-line">
                        <div class="bg-brand-700 h-full transition-[width] duration-200 ease-smooth" :style="{ width: migrationPercent + '%' }"></div>
                    </div>

                    <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                        <div class="bg-surface-subtle border border-line rounded-xl p-2.5">
                            <p class="text-[0.625rem] font-extrabold text-muted uppercase">Dimigrasi</p>
                            <p class="text-base font-black text-brand-700 num-tabular">{{ migration.migratedCount }}</p>
                        </div>
                        <div class="bg-surface-subtle border border-line rounded-xl p-2.5">
                            <p class="text-[0.625rem] font-extrabold text-muted uppercase">Foto Base64</p>
                            <p class="text-base font-black text-ink num-tabular">{{ migration.legacyFoundCount }}</p>
                        </div>
                        <div class="bg-surface-subtle border border-line rounded-xl p-2.5">
                            <p class="text-[0.625rem] font-extrabold text-muted uppercase">URL Dilewati</p>
                            <p class="text-base font-black text-ink-body num-tabular">{{ migration.skippedUrlCount }}</p>
                        </div>
                        <div class="bg-surface-subtle border border-line rounded-xl p-2.5">
                            <p class="text-[0.625rem] font-extrabold text-muted uppercase">Gagal</p>
                            <p :class="['text-base font-black num-tabular', (migration.failedItems || []).length > 0 ? 'text-danger-700' : 'text-ink-body']">
                                {{ (migration.failedItems || []).length }}
                            </p>
                        </div>
                    </div>

                    <div v-if="migration.bytesBefore > 0 || migration.migratedCount > 0" class="px-3.5 py-2.5 rounded-xl bg-brand-50 border border-brand-200 text-xs font-bold text-brand-800 num-tabular flex flex-wrap items-center justify-between gap-2">
                        <span>Penyusutan payload terukur:</span>
                        <span>{{ formatByteSize(migration.bytesBefore) }} → {{ formatByteSize(migration.bytesAfter) }} (Hemat {{ formatByteSize(Math.max(0, migration.bytesBefore - migration.bytesAfter)) }})</span>
                    </div>
                </div>

                <div v-if="migrationActionError || migration.lastError" class="mb-4 p-3 rounded-xl bg-danger-50 border border-danger-200 text-danger-700 text-xs font-bold flex items-start gap-2">
                    <i class="ph-bold ph-warning-circle text-sm shrink-0 mt-0.5"></i>
                    <span>{{ migrationActionError || migration.lastError }}</span>
                </div>

                <div class="flex flex-wrap items-center gap-2.5">
                    <button
                        v-if="migration.status === 'running'"
                        type="button"
                        @click="handlePauseMigration"
                        class="min-h-[44px] px-4 py-2.5 bg-warning-700 hover:bg-warning-800 text-white text-xs font-bold rounded-xl shadow-xs active:scale-[0.98] transition-[background-color,transform] duration-150 inline-flex items-center gap-2"
                    >
                        <i class="ph-bold ph-pause"></i> Jeda Migrasi
                    </button>

                    <button
                        v-else-if="migration.status === 'paused' || (migration.status === 'error' && migration.lastCursorKey)"
                        type="button"
                        @click="handleStartOrResumeMigration(true)"
                        class="min-h-[44px] px-4 py-2.5 bg-tosca-glass hover:brightness-105 text-white text-xs font-bold rounded-xl active:scale-[0.98] transition-[filter,transform] duration-150 inline-flex items-center gap-2"
                    >
                        <i class="ph-bold ph-play"></i> Lanjutkan Migrasi
                    </button>

                    <button
                        v-else
                        id="btn-start-photo-migration"
                        type="button"
                        @click="handleStartOrResumeMigration(false)"
                        class="min-h-[44px] px-4 py-2.5 bg-tosca-glass hover:brightness-105 text-white text-xs font-bold rounded-xl active:scale-[0.98] transition-[filter,transform] duration-150 inline-flex items-center gap-2"
                    >
                        <i class="ph-bold ph-cloud-arrow-up"></i>
                        {{ migration.status === 'completed' ? 'Pindai Ulang (Idempoten)' : 'Migrasi Foto Lama ke Cloudinary' }}
                    </button>

                    <button
                        v-if="migration.status !== 'running' && (migration.status === 'paused' || (migration.status === 'error' && migration.lastCursorKey))"
                        type="button"
                        @click="handleStartOrResumeMigration(false)"
                        class="min-h-[44px] px-4 py-2.5 bg-surface-muted hover:bg-line text-ink-body text-xs font-bold rounded-xl active:scale-[0.98] transition-[background-color,transform] duration-150 inline-flex items-center gap-2"
                    >
                        <i class="ph-bold ph-arrows-clockwise"></i> Pindai Ulang Semua
                    </button>

                    <button
                        v-if="migration.status !== 'running' && (migration.failedItems || []).length > 0"
                        type="button"
                        @click="handleRetryFailedMigration"
                        class="min-h-[44px] px-4 py-2.5 bg-danger-50 hover:bg-danger-100 border border-danger-200 text-danger-700 text-xs font-bold rounded-xl active:scale-[0.98] transition-[background-color,transform] duration-150 inline-flex items-center gap-2"
                    >
                        <i class="ph-bold ph-arrow-counter-clockwise"></i> Coba Ulang Gagal ({{ (migration.failedItems || []).length }})
                    </button>
                </div>
            </div>
            
            <!-- Save Action (Khusus Admin) -->
            <div v-if="isAdminUser" id="settings-save-actions" class="flex justify-end pt-4 pb-12">
                <button id="btn-save-settings" @click="saveSettings" :disabled="isSaving" :class="[
                    'min-h-[48px] px-8 py-3.5 rounded-xl font-black text-sm shadow-sm flex items-center justify-center transition-[background-color,transform] duration-150 ease-smooth active:scale-[0.98]',
                    saveSuccess ? 'bg-success-700 hover:bg-success-800 text-white shadow-sm' : 
                    (isSaving ? 'bg-line text-muted cursor-not-allowed shadow-none' : 'bg-tosca-glass hover:brightness-105 text-white')
                ]">
                    <template v-if="isSaving">
                        <i class="ph-bold ph-spinner animate-spin mr-2 text-xl"></i> MENYIMPAN...
                    </template>
                    <template v-else-if="saveSuccess">
                        <i class="ph-bold ph-check-circle mr-2 text-xl"></i> BERHASIL DISIMPAN!
                    </template>
                    <template v-else>
                        <i class="ph-bold ph-floppy-disk mr-2 text-xl"></i> SIMPAN PENGATURAN
                    </template>
                </button>
            </div>
        </div>

        <!-- Modal Printer Bluetooth untuk role Staff (saat Header Admin tidak dirender) -->
        <BluetoothManagerModal v-if="!isAdminUser" :is-open="store.isBluetoothModalOpen" @close="store.isBluetoothModalOpen = false" />
    </div>
</template>

<style scoped>
</style>
