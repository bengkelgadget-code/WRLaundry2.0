<script setup>
import { ref, computed, onMounted, watch } from 'vue';
import { useAppStore } from '../stores/useAppStore';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { DEFAULT_CLOUDINARY_CLOUD_NAME, DEFAULT_CLOUDINARY_UPLOAD_PRESET } from '../utils/cloudinary';

const store = useAppStore();

const appZoom = computed({
    get: () => store.appZoom,
    set: (val) => store.setAppZoom(parseInt(val))
});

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
    formData.value.logo = '';
    logoError.value = '';
};

const saveSettings = async () => {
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
            <div class="bg-surface rounded-2xl p-6 shadow-sm border border-line flex items-center justify-between">
                <div>
                    <h2 class="text-xl sm:text-2xl font-black text-ink tracking-tight flex items-center">
                        <div class="w-10 h-10 rounded-xl bg-brand-50 border border-brand-200 text-brand-700 flex items-center justify-center mr-3 shrink-0">
                            <i class="ph-bold ph-gear text-xl"></i>
                        </div>
                        Pengaturan Sistem
                    </h2>
                    <p class="text-muted font-medium text-sm mt-1 ml-[52px]">Sesuaikan informasi toko, koneksi printer, dan preferensi struk aplikasi Anda.</p>
                </div>
            </div>

            <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
                <!-- Col 1: Informasi Toko -->
                <div class="space-y-6">
                    <div class="bg-surface rounded-2xl p-6 sm:p-7 shadow-sm border border-line">
                        <h3 class="text-lg font-bold text-ink mb-5 flex items-center">
                            <i class="ph-fill ph-storefront text-brand-600 mr-2 text-xl"></i> Informasi Toko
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
                    <div class="bg-surface rounded-2xl p-6 sm:p-7 shadow-sm border border-line">
                        <h3 class="text-lg font-bold text-ink mb-5 flex items-center">
                            <i class="ph-fill ph-image text-brand-600 mr-2 text-xl"></i> Logo Toko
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
                    <div class="bg-surface rounded-2xl p-6 sm:p-7 shadow-sm border border-line">
                        <h3 class="text-lg font-bold text-ink mb-2 flex items-center">
                            <i class="ph-fill ph-cloud-arrow-up text-brand-600 mr-2 text-xl"></i> Cloudinary Foto Transaksi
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
                    <div class="bg-surface rounded-2xl p-6 sm:p-7 shadow-sm border border-line">
                        <h3 class="text-lg font-bold text-ink mb-5 flex items-center">
                            <i class="ph-fill ph-monitor text-brand-600 mr-2 text-xl"></i> Tampilan Aplikasi
                        </h3>

                        <div class="space-y-4">
                            <div>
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

                <!-- Col 2: Printer & Footer -->
                <div class="space-y-6">
                    <div class="bg-surface rounded-2xl p-6 sm:p-7 shadow-sm border border-line">
                        <h3 class="text-lg font-bold text-ink mb-5 flex items-center">
                            <i class="ph-fill ph-printer text-brand-600 mr-2 text-xl"></i> Printer Bluetooth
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
                            
                            <button @click="store.isBluetoothModalOpen = true" type="button" class="w-full min-h-[44px] py-3 px-4 bg-brand-50 hover:bg-brand-100 text-brand-700 font-bold rounded-xl text-sm transition-[background-color,transform] duration-150 active:scale-[0.98] border border-brand-200 flex justify-center items-center shadow-xs">
                                <i class="ph-bold ph-magnifying-glass mr-2 text-lg"></i> Cari Printer Bluetooth
                            </button>
                        </div>
                    </div>

                    <div class="bg-surface rounded-2xl p-6 sm:p-7 shadow-sm border border-line">
                        <h3 class="text-lg font-bold text-ink mb-5 flex items-center">
                            <i class="ph-fill ph-receipt text-brand-600 mr-2 text-xl"></i> Ketentuan Struk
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
                    <div class="bg-surface rounded-2xl p-6 sm:p-7 shadow-sm border border-line">
                        <div class="flex items-center justify-between gap-2 mb-5">
                            <h3 class="text-lg font-bold text-ink flex items-center">
                                <i class="ph-fill ph-info text-brand-600 mr-2 text-xl"></i> Versi Aplikasi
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
            
            <!-- Save Action -->
            <div class="flex justify-end pt-4 pb-12">
                <button @click="saveSettings" :disabled="isSaving" :class="[
                    'min-h-[48px] px-8 py-3.5 rounded-xl font-black text-sm shadow-sm flex items-center justify-center transition-[background-color,transform] duration-150 ease-smooth active:scale-[0.98]',
                    saveSuccess ? 'bg-success-700 hover:bg-success-800 text-white' : 
                    (isSaving ? 'bg-line text-muted cursor-not-allowed shadow-none' : 'bg-brand-700 hover:bg-brand-800 text-white')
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
    </div>
</template>

<style scoped>
</style>
