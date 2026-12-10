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
    <div class="fade-in p-4 sm:p-6 w-full flex-1 flex flex-col min-h-0 min-w-0 items-center overflow-y-auto">
        <div class="w-full max-w-4xl space-y-6 pb-20">
            <!-- Header -->
            <div class="bg-white rounded-[2rem] p-6 shadow-sm border border-slate-100 flex items-center justify-between">
                <div>
                    <h2 class="text-2xl font-black text-slate-800 tracking-tight flex items-center">
                        <div class="w-10 h-10 rounded-xl bg-teal-50 text-teal-600 flex items-center justify-center mr-3 shadow-inner">
                            <i class="ph-bold ph-gear text-xl"></i>
                        </div>
                        Pengaturan Sistem
                    </h2>
                    <p class="text-slate-500 font-medium text-sm mt-1 ml-[52px]">Sesuaikan informasi toko, koneksi printer, dan preferensi struk aplikasi Anda.</p>
                </div>
            </div>

            <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
                <!-- Col 1: Informasi Toko -->
                <div class="space-y-6">
                    <div class="bg-white rounded-[2rem] p-6 sm:p-8 shadow-sm border border-slate-100 relative overflow-hidden">
                        <div class="absolute top-0 right-0 w-32 h-32 bg-gradient-to-br from-indigo-50 to-white rounded-bl-full -z-10 opacity-60"></div>
                        
                        <h3 class="text-lg font-bold text-slate-800 mb-6 flex items-center">
                            <i class="ph-fill ph-storefront text-indigo-500 mr-2 text-xl"></i> Informasi Toko
                        </h3>
                        
                        <div class="space-y-4">
                            <div>
                                <label class="block text-[0.6875rem] font-extrabold text-slate-500 mb-1.5 uppercase tracking-wide">Nama Laundry</label>
                                <input type="text" v-model="formData.namaToko" placeholder="Masukkan nama toko..." class="w-full px-4 py-3 rounded-xl bg-slate-50 border border-slate-200 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-50 outline-none transition-all text-sm font-bold text-slate-800">
                            </div>
                            <div>
                                <label class="block text-[0.6875rem] font-extrabold text-slate-500 mb-1.5 uppercase tracking-wide">Nomor Telepon / WA</label>
                                <input type="text" v-model="formData.noTelp" placeholder="Contoh: 08123456789" class="w-full px-4 py-3 rounded-xl bg-slate-50 border border-slate-200 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-50 outline-none transition-all text-sm font-bold text-slate-800">
                            </div>
                            <div>
                                <label class="block text-[0.6875rem] font-extrabold text-slate-500 mb-1.5 uppercase tracking-wide">Alamat Toko</label>
                                <textarea rows="3" v-model="formData.alamatToko" placeholder="Alamat lengkap toko..." class="w-full px-4 py-3 rounded-xl bg-slate-50 border border-slate-200 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-50 outline-none transition-all text-sm font-medium text-slate-700 resize-none"></textarea>
                            </div>
                        </div>
                    </div>

                    <!-- Col 1: Logo Upload -->
                    <div class="bg-white rounded-[2rem] p-6 sm:p-8 shadow-sm border border-slate-100 relative overflow-hidden">
                        <div class="absolute top-0 right-0 w-32 h-32 bg-gradient-to-br from-fuchsia-50 to-white rounded-bl-full -z-10 opacity-60"></div>
                        
                        <h3 class="text-lg font-bold text-slate-800 mb-6 flex items-center">
                            <i class="ph-fill ph-image text-fuchsia-500 mr-2 text-xl"></i> Logo Toko
                        </h3>

                        <div class="flex items-center gap-6">
                            <div class="w-24 h-24 bg-slate-50 rounded-2xl border-2 border-dashed border-slate-200 flex items-center justify-center shrink-0 overflow-hidden shadow-inner group relative">
                                <template v-if="formData.logo">
                                    <img :src="formData.logo" class="w-full h-full object-contain p-2" />
                                    <div class="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                                        <button @click="clearLogo" class="w-8 h-8 bg-red-500 text-white rounded-full flex items-center justify-center shadow-lg transform hover:scale-110 transition-transform" title="Hapus Logo">
                                            <i class="ph-bold ph-trash"></i>
                                        </button>
                                    </div>
                                </template>
                                <template v-else>
                                    <i class="ph-bold ph-image text-4xl text-slate-300"></i>
                                </template>
                            </div>
                            
                            <div class="flex-1">
                                <input type="file" id="logo-upload" accept="image/png, image/jpeg" class="hidden" @change="handleImageUpload">
                                <label for="logo-upload" class="cursor-pointer inline-flex items-center px-5 py-2.5 bg-gradient-to-r from-fuchsia-50 to-fuchsia-100 hover:from-fuchsia-100 hover:to-fuchsia-200 border border-fuchsia-200 text-fuchsia-700 rounded-xl text-sm font-bold shadow-sm active:scale-95 transition-all">
                                    <i class="ph-bold ph-upload-simple mr-2 text-lg"></i> Pilih Gambar
                                </label>
                                <p class="text-[0.6875rem] font-semibold text-slate-400 mt-3 bg-slate-50 p-2 rounded-lg inline-block border border-slate-100">Format: JPG, PNG. Max: 1MB.</p>
                                <p v-if="logoError" class="text-xs font-bold text-rose-600 mt-2 flex items-start gap-1.5">
                                    <i class="ph-bold ph-warning-circle text-sm shrink-0 mt-0.5"></i>
                                    <span>{{ logoError }}</span>
                                </p>
                            </div>
                        </div>
                    </div>

                    <!-- Col 1: Cloudinary Unsigned Foto Transaksi -->
                    <div class="bg-white rounded-[2rem] p-6 sm:p-8 shadow-sm border border-slate-100 relative overflow-hidden">
                        <div class="absolute top-0 right-0 w-32 h-32 bg-gradient-to-br from-sky-50 to-white rounded-bl-full -z-10 opacity-60"></div>

                        <h3 class="text-lg font-bold text-slate-800 mb-2 flex items-center">
                            <i class="ph-fill ph-cloud-arrow-up text-sky-500 mr-2 text-xl"></i> Cloudinary Foto Transaksi
                        </h3>
                        <p class="text-[0.6875rem] font-medium text-slate-500 mb-5 leading-relaxed">
                            Foto transaksi menggunakan <strong>Unsigned Upload Preset</strong> Cloudinary ke folder <code class="px-1 py-0.5 bg-slate-100 rounded text-slate-700 font-mono">wrlaundry/transaksi</code> (tanpa API key/secret). Tersinkron ke semua HP kasir.
                        </p>

                        <div class="space-y-4">
                            <div>
                                <label class="block text-[0.6875rem] font-extrabold text-slate-500 mb-1.5 uppercase tracking-wide">Cloud Name</label>
                                <input type="text" v-model="formData.cloudinaryCloudName" placeholder="lk35nfxx" class="w-full px-4 py-3 rounded-xl bg-slate-50 border border-slate-200 focus:border-sky-400 focus:ring-2 focus:ring-sky-50 outline-none transition-all text-sm font-bold text-slate-800 font-mono">
                            </div>
                            <div>
                                <label class="block text-[0.6875rem] font-extrabold text-slate-500 mb-1.5 uppercase tracking-wide">Unsigned Upload Preset</label>
                                <input type="text" v-model="formData.cloudinaryUploadPreset" placeholder="WRLaundry_transaksi" class="w-full px-4 py-3 rounded-xl bg-slate-50 border border-slate-200 focus:border-sky-400 focus:ring-2 focus:ring-sky-50 outline-none transition-all text-sm font-bold text-slate-800 font-mono">
                            </div>
                        </div>
                    </div>

                    <!-- Col 1: Tampilan Aplikasi -->
                    <div class="bg-white rounded-[2rem] p-6 sm:p-8 shadow-sm border border-slate-100 relative overflow-hidden">
                        <div class="absolute top-0 right-0 w-32 h-32 bg-gradient-to-br from-emerald-50 to-white rounded-bl-full -z-10 opacity-60"></div>
                        
                        <h3 class="text-lg font-bold text-slate-800 mb-6 flex items-center">
                            <i class="ph-fill ph-monitor text-emerald-500 mr-2 text-xl"></i> Tampilan Aplikasi
                        </h3>

                        <div class="space-y-4">
                            <div>
                                <label class="block text-[0.6875rem] font-extrabold text-slate-500 mb-2 uppercase tracking-wide">Ukuran Tampilan (Zoom)</label>
                                <div class="flex items-center gap-4">
                                    <span class="text-xs font-bold text-slate-400">A-</span>
                                    <input type="range" min="14" max="20" step="2" v-model="appZoom" class="w-full accent-emerald-500 h-2 bg-slate-200 rounded-lg appearance-none cursor-pointer">
                                    <span class="text-lg font-bold text-slate-600">A+</span>
                                </div>
                                <div class="flex justify-between text-[0.625rem] font-bold text-slate-400 mt-2 px-1">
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
                    <div class="bg-white rounded-[2rem] p-6 sm:p-8 shadow-sm border border-slate-100 relative overflow-hidden">
                        <div class="absolute top-0 right-0 w-32 h-32 bg-gradient-to-br from-blue-50 to-white rounded-bl-full -z-10 opacity-60"></div>
                        
                        <h3 class="text-lg font-bold text-slate-800 mb-6 flex items-center">
                            <i class="ph-fill ph-printer text-blue-500 mr-2 text-xl"></i> Printer Bluetooth
                        </h3>
                        
                        <div class="space-y-4">
                            <!-- Printer selection uses global modal -->
                            <div v-if="store.connectedPrinter" class="p-4 bg-teal-50 border border-teal-100 rounded-xl flex items-center justify-between">
                                <div>
                                    <p class="text-[0.625rem] font-bold text-teal-600 uppercase tracking-wider mb-1">Terkoneksi Saat Ini</p>
                                    <p class="font-bold text-slate-800">{{ store.connectedPrinter.name }}</p>
                                    <p class="text-xs text-slate-500">{{ store.connectedPrinter.address }}</p>
                                </div>
                                <div class="w-10 h-10 rounded-full bg-teal-100 text-teal-600 flex items-center justify-center">
                                    <i class="ph-fill ph-check-circle text-2xl"></i>
                                </div>
                            </div>
                            <div v-else class="p-4 bg-slate-50 border border-slate-200 rounded-xl flex items-center gap-3">
                                <div class="w-10 h-10 rounded-full bg-slate-200 text-slate-400 flex items-center justify-center shrink-0">
                                    <i class="ph-bold ph-printer-slash text-xl"></i>
                                </div>
                                <div>
                                    <p class="font-bold text-slate-700 text-sm">Belum Ada Printer</p>
                                    <p class="text-[0.6875rem] text-slate-500 mt-0.5">Silakan cari dan hubungkan printer Anda.</p>
                                </div>
                            </div>
                            
                            <button @click="store.isBluetoothModalOpen = true" type="button" class="w-full py-3.5 px-4 bg-blue-50 hover:bg-blue-100 text-blue-600 font-bold rounded-xl text-sm transition-colors border border-blue-200 flex justify-center items-center shadow-sm">
                                <i class="ph-bold ph-magnifying-glass mr-2 text-lg"></i> Cari Printer Bluetooth
                            </button>
                        </div>
                    </div>

                    <div class="bg-white rounded-[2rem] p-6 sm:p-8 shadow-sm border border-slate-100 relative overflow-hidden">
                        <div class="absolute top-0 right-0 w-32 h-32 bg-gradient-to-br from-amber-50 to-white rounded-bl-full -z-10 opacity-60"></div>
                        
                        <h3 class="text-lg font-bold text-slate-800 mb-6 flex items-center">
                            <i class="ph-fill ph-receipt text-amber-500 mr-2 text-xl"></i> Ketentuan Struk
                        </h3>
                        
                        <div class="space-y-4">
                            <div>
                                <label class="block text-[0.6875rem] font-extrabold text-slate-500 mb-1.5 uppercase tracking-wide">Pesan / Syarat & Ketentuan di Bawah Struk</label>
                                <textarea rows="4" v-model="formData.footerText" placeholder="Contoh:&#10;1. Cucian luntur bukan tanggung jawab kami.&#10;2. Terima kasih atas kunjungannya!" class="w-full px-4 py-3 rounded-xl bg-slate-50 border border-slate-200 focus:border-amber-400 focus:ring-2 focus:ring-amber-50 outline-none transition-all text-sm font-medium text-slate-700 resize-none leading-relaxed"></textarea>
                                <p class="text-[0.6875rem] text-slate-400 font-medium mt-2 leading-relaxed">
                                    Teks ini akan dicetak otomatis di bagian paling bawah pada setiap struk pelanggan.
                                </p>
                            </div>
                        </div>
                    </div>

                    <!-- Versi Aplikasi -->
                    <div class="bg-white rounded-[2rem] p-6 sm:p-8 shadow-sm border border-slate-100 relative overflow-hidden">
                        <div class="absolute top-0 right-0 w-32 h-32 bg-gradient-to-br from-teal-50 to-white rounded-bl-full -z-10 opacity-60"></div>

                        <div class="flex items-center justify-between gap-2 mb-5">
                            <h3 class="text-lg font-bold text-slate-800 flex items-center">
                                <i class="ph-fill ph-info text-teal-500 mr-2 text-xl"></i> Versi Aplikasi
                            </h3>
                            <span class="px-2.5 py-1 rounded-full text-[0.625rem] font-extrabold uppercase tracking-wider bg-teal-50 text-teal-700 border border-teal-200">
                                {{ appVersionInfo.platform }}
                            </span>
                        </div>

                        <div class="grid grid-cols-2 gap-3 text-sm">
                            <div class="bg-slate-50 border border-slate-100 rounded-xl p-3">
                                <p class="text-[0.625rem] font-extrabold text-slate-400 uppercase tracking-wider mb-1">Version Name</p>
                                <p class="font-black text-slate-800 font-mono">v{{ appVersionInfo.versionName }}</p>
                            </div>
                            <div class="bg-slate-50 border border-slate-100 rounded-xl p-3">
                                <p class="text-[0.625rem] font-extrabold text-slate-400 uppercase tracking-wider mb-1">Version Code</p>
                                <p class="font-black text-slate-800 font-mono">{{ appVersionInfo.versionCode }}</p>
                            </div>
                            <div class="col-span-2 bg-slate-50 border border-slate-100 rounded-xl p-3">
                                <p class="text-[0.625rem] font-extrabold text-slate-400 uppercase tracking-wider mb-1">Tanggal Build</p>
                                <p class="font-bold text-slate-700 text-xs sm:text-sm">{{ appVersionInfo.buildDate }}</p>
                                <p v-if="appVersionInfo.otaVersion" class="text-[0.6875rem] font-semibold text-teal-600 mt-1">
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
                    'px-8 py-3.5 rounded-2xl font-black text-sm shadow-xl flex items-center justify-center transition-all active:scale-95',
                    saveSuccess ? 'bg-green-500 hover:bg-green-600 text-white shadow-green-500/30' : 
                    (isSaving ? 'bg-slate-300 text-slate-500 cursor-not-allowed shadow-none' : 'bg-gradient-to-r from-teal-400 to-teal-500 hover:from-teal-500 hover:to-teal-600 text-white shadow-teal-500/30')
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
.fade-in { animation: fadeIn 0.3s ease-out forwards; }
@keyframes fadeIn {
    from { opacity: 0; transform: translateY(10px); }
    to { opacity: 1; transform: translateY(0); }
}
</style>
