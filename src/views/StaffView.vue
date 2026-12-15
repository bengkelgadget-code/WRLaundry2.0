<script setup>
import { ref, computed, defineAsyncComponent, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { BarcodeScanner } from '@capacitor-mlkit/barcode-scanning';
import { useAppStore, PAYMENT_STATUSES, TX_STATUSES } from '../stores/useAppStore';
import { generateReceiptHTML, actionPrintReceipt, actionSendWA, actionSharePDF, actionShareJPG } from '../utils/posUtils';
import { ensureCameraPermission, CAMERA_PERMISSION_DENIED_MESSAGE } from '../utils/appPermissions';
import { getDatabase, ref as dbRef, update } from 'firebase/database';
const TransactionFormModal = defineAsyncComponent(() => import('../components/TransactionFormModal.vue'));
const BluetoothManagerModal = defineAsyncComponent(() => import('../components/BluetoothManagerModal.vue'));

const store = useAppStore();
const router = useRouter();

const searchQuery = ref('');
const filterStatus = ref('Proses');
const filterDate = ref('');

const isDetailModalOpen = ref(false);
const selectedTx = ref(null);

const openDetailModal = (tx) => {
    selectedTx.value = {
        ...tx,
        Status: store.normalizeTxStatus(tx.Status),
        Pembayaran: store.normalizePaymentStatus(tx.Pembayaran, {
            hasQuotaUsed: parseFloat(tx['Kg Terpakai']) > 0,
            totalHarga: tx['Total Harga']
        })
    };
    isDetailModalOpen.value = true;
};

const closeDetailModal = () => {
    isDetailModalOpen.value = false;
    selectedTx.value = null;
};

const saveDetailStatus = async () => {
    if (!selectedTx.value) return;
    try {
        await store.updateTransactionWithQuota(selectedTx.value.ID, {
            Status: selectedTx.value.Status,
            Pembayaran: selectedTx.value.Pembayaran
        });
        // Success
        closeDetailModal();
    } catch (e) {
        alert("Gagal menyimpan status: " + e.message);
    }
};

const getNormalizedBayar = (tx) => {
    return store.normalizePaymentStatus(tx?.Pembayaran, {
        hasQuotaUsed: parseFloat(tx?.['Kg Terpakai']) > 0,
        totalHarga: tx?.['Total Harga']
    });
};

const isTxFormOpen = ref(false);
const txFormInitialData = ref(null);

const openAddTransaction = () => {
    txFormInitialData.value = null;
    isTxFormOpen.value = true;
};

const openEditRincian = () => {
    txFormInitialData.value = { ...selectedTx.value };
    isTxFormOpen.value = true;
    closeDetailModal();
};

const isSuccessModalOpen = ref(false);
const savedTxPreview = ref(null);

const handleTxSaved = (payload) => {
    isTxFormOpen.value = false;
    if (payload) {
        savedTxPreview.value = payload;
        isSuccessModalOpen.value = true;
    }
};

const closeSuccessModal = () => {
    isSuccessModalOpen.value = false;
    savedTxPreview.value = null;
};

const filteredTransactions = computed(() => {
    let data = store.appData.produksi || [];

    if (searchQuery.value) {
        const q = searchQuery.value.toLowerCase();
        data = data.filter(d => 
            String(d['Nama Pelanggan']||'').toLowerCase().includes(q) || 
            String(d['No Nota']||'').toLowerCase().includes(q) ||
            String(d['Layanan']||'').toLowerCase().includes(q)
        );
    }
    if (filterStatus.value) {
        data = data.filter(d => (d.Status || 'Proses') === filterStatus.value);
    }
    if (filterDate.value) {
        data = data.filter(d => {
            if (!d['Waktu Masuk']) return false;
            // Assuming Waktu Masuk is in DD/MM/YYYY format or similar
            // This might need adjustment based on exact date format
            return d['Waktu Masuk'].includes(filterDate.value) || d['Waktu Masuk'].includes(filterDate.value.split('-').reverse().join('/'));
        });
    }
    
    return data;
});

const currentPage = ref(1);
const itemsPerPage = ref(15);

const totalPages = computed(() => {
    return Math.max(1, Math.ceil(filteredTransactions.value.length / itemsPerPage.value));
});

const transactions = computed(() => {
    const start = (currentPage.value - 1) * itemsPerPage.value;
    const end = start + itemsPerPage.value;
    return filteredTransactions.value.slice(start, end);
});

const totalTransaksiHariIni = computed(() => {
    const todayId = new Intl.DateTimeFormat('id-ID', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date());
    const todayIso = new Date().toISOString().split('T')[0];
    return (store.appData.produksi || []).filter(d => {
        if (!d['Waktu Masuk']) return false;
        const w = String(d['Waktu Masuk']);
        return w.includes(todayId) || w.includes(todayIso);
    }).length;
});

const parseRupiah = (val) => {
    if (typeof val === 'number') return Math.round(val);
    if (!val) return 0;
    if (typeof val === 'string') {
        if (val.includes('.') && !val.includes('Rp') && val.split('.')[1].length !== 3) {
            return Math.round(parseFloat(val)) || 0;
        }
        return parseInt(val.replace(/[^0-9]/g, '')) || 0;
    }
    return Math.round(parseFloat(val)) || 0;
};

const formatRupiah = (angka) => {
    return new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', minimumFractionDigits: 0 }).format(parseRupiah(angka));
};

const getCustomerName = (tx) => {
    if (tx['Nama Pelanggan']) return tx['Nama Pelanggan'];
    if (tx['ID Pelanggan']) {
        const cust = store.appData.pelanggan?.find(p => p.ID === tx['ID Pelanggan']);
        if (cust) return cust['Nama Pelanggan'] || cust.nama;
    }
    return 'Tanpa Nama';
};

const getEstimasiSelesai = (tx) => {
    let est = '+1 Hari';
    try {
        const parsed = JSON.parse(tx['Detail Layanan JSON'] || '{}');
        const items = Array.isArray(parsed) ? parsed : (parsed.items || []);
        if (items.length > 0) {
            est = items[0].estimasiSelesai ? String(items[0].estimasiSelesai).split(' - ')[0].split(' ')[0] : '+1 Hari';
            for(let i=1; i<items.length; i++){
                const currEst = items[i].estimasiSelesai ? String(items[i].estimasiSelesai).split(' - ')[0].split(' ')[0] : '+1 Hari';
                if(currEst !== est){ est = "Bervariasi"; break; }
            }
        }
    } catch(e) {}
    return est;
};

const logout = () => {
    localStorage.removeItem('zettbotUserAuth');
    store.currentUser = null;
    router.push('/');
};

const goAdmin = () => {
    router.push('/admin');
};

// Pull to refresh logic
const scrollContainer = ref(null);
const isPulling = ref(false);
const pullDistance = ref(0);
const isRefreshing = ref(false);
let startY = 0;

const handleTouchStart = (e) => {
    if (scrollContainer.value && scrollContainer.value.scrollTop <= 5) {
        startY = e.touches[0].clientY;
        isPulling.value = true;
    } else {
        isPulling.value = false;
    }
};

const handleTouchMove = (e) => {
    if (!isPulling.value || isRefreshing.value) return;
    const currentY = e.touches[0].clientY;
    const diff = currentY - startY;
    
    if (diff > 0 && scrollContainer.value.scrollTop <= 5) {
        if (e.cancelable) e.preventDefault(); // Prevent native pull-to-refresh
        pullDistance.value = Math.min(diff * 0.4, 80);
    } else {
        pullDistance.value = 0;
    }
};

const handleTouchEnd = async () => {
    if (!isPulling.value || isRefreshing.value) return;
    
    if (pullDistance.value > 50) {
        forceRefresh();
    } else {
        pullDistance.value = 0;
        isPulling.value = false;
    }
};

const forceRefresh = async () => {
    isRefreshing.value = true;
    pullDistance.value = 50;
    
    // Reset filters
    filterDate.value = '';
    searchQuery.value = '';
    filterStatus.value = 'Proses';
    currentPage.value = 1;

    try {
        const minDelay = new Promise(resolve => setTimeout(resolve, 800));
        await Promise.all([store.softRefresh(), minDelay]);
    } finally {
        isRefreshing.value = false;
        pullDistance.value = 0;
        isPulling.value = false;
    }
};

// Barcode Scanner
const startScan = async () => {
    try {
        const perm = await ensureCameraPermission({ source: 'barcode' });
        if (!perm.granted) {
            alert(CAMERA_PERMISSION_DENIED_MESSAGE);
            return;
        }
        
        // This will launch the native Google ML Kit scanner overlay
        const { barcodes } = await BarcodeScanner.scan();
        if (barcodes && barcodes.length > 0) {
            searchQuery.value = barcodes[0].displayValue;
            currentPage.value = 1;
        }
    } catch (e) {
        console.error("Barcode scan error", e);
        if(e.message && e.message.includes('not implemented')) {
            alert('Fitur scanner hanya tersedia di APK Native Android.');
        } else {
            alert("Gagal scan: " + e.message);
        }
    }
};
</script>

<template>
    <div class="flex-1 flex flex-col h-full w-full overflow-hidden relative bg-surface-subtle">
        <!-- Header POS -->
        <div class="px-4 py-3 bg-brand-700 border-b border-brand-800 text-white flex justify-center items-center z-20 shrink-0 shadow-xs w-full">
            <div class="w-full max-w-3xl flex items-center justify-between gap-2">
                <div class="flex items-center gap-2.5 min-w-0">
                    <div class="w-9 h-9 bg-brand-800 border border-brand-600 rounded-xl flex items-center justify-center overflow-hidden shrink-0"><i class="ph-bold ph-washing-machine text-white text-lg"></i></div>
                    <h1 class="font-black text-white tracking-tight text-lg truncate">Waroenk Laundry POS</h1>
                </div>
                <div class="flex items-center gap-2 shrink-0">
                    <button
                        v-if="String(store.currentUser?.Role || '').toUpperCase() === 'ADMIN'"
                        @click="goAdmin"
                        title="Dashboard Admin"
                        class="ui-btn-icon bg-brand-800 border border-brand-600 text-white hover:bg-brand-800"
                    >
                        <i class="ph-bold ph-squares-four text-lg"></i>
                    </button>
                    <button
                        id="btn-pos-printer"
                        @click="store.isBluetoothModalOpen = true"
                        :title="store.connectedPrinter ? `Printer Terhubung: ${store.connectedPrinter.name}` : 'Hubungkan Printer Bluetooth'"
                        class="relative ui-btn-icon bg-brand-800 border border-brand-600 text-white hover:bg-brand-800"
                    >
                        <i class="ph-bold ph-printer text-lg"></i>
                        <div v-if="store.connectedPrinter" class="absolute -top-1 -right-1 w-3.5 h-3.5 bg-success-500 border-2 border-brand-700 rounded-full"></div>
                    </button>
                    <button
                        v-if="String(store.currentUser?.Role || '').toUpperCase() === 'ADMIN'"
                        id="btn-pos-settings"
                        @click="router.push('/admin/pengaturan')"
                        title="Pengaturan Aplikasi"
                        class="ui-btn-icon bg-brand-800 border border-brand-600 text-white hover:bg-brand-800"
                    >
                        <i class="ph-bold ph-gear text-lg"></i>
                    </button>
                    <button @click="logout" title="Logout" class="ui-btn-icon bg-danger-700 border border-danger-700 text-white hover:bg-danger-700"><i class="ph-bold ph-power text-lg"></i></button>
                </div>
            </div>
        </div>

        <!-- Static Filters (Tabs & Search) -->
        <div class="w-full bg-brand-50 flex flex-col items-center pt-3.5 px-4 shrink-0 z-10 border-b border-brand-200 pb-3">
            <div class="w-full max-w-3xl">
                <!-- Banner Antrean Sinkronisasi Offline -->
                <div v-if="store.pendingSyncCount > 0 || store.lastSyncQueueError" class="mb-3 px-3.5 py-2.5 rounded-2xl bg-warning-50 border border-warning-200 text-warning-800 flex flex-wrap items-center justify-between gap-2 text-xs font-bold shadow-xs">
                    <div class="flex items-center gap-2 min-w-0">
                        <i :class="['ph-bold text-base shrink-0', store.isFlushingSyncQueue ? 'ph-spinner animate-spin text-brand-700' : 'ph-cloud-slash text-warning-800']"></i>
                        <span class="truncate num-tabular">
                            <template v-if="store.pendingSyncCount > 0">{{ store.pendingSyncCount }} transaksi belum tersinkron</template>
                            <template v-else>{{ store.lastSyncQueueError }}</template>
                        </span>
                    </div>
                    <button v-if="store.pendingSyncCount > 0" @click="store.flushSyncQueue(true)" :disabled="store.isFlushingSyncQueue" class="min-h-[44px] px-3.5 py-2 rounded-xl bg-warning-800 hover:bg-warning-700 text-white font-bold text-xs shrink-0 active:scale-[0.98] transition-[background-color,transform] duration-150 disabled:opacity-60">
                        {{ store.isFlushingSyncQueue ? 'Menyinkronkan...' : 'Sinkronkan sekarang' }}
                    </button>
                </div>

                <!-- Tabs Filter Pengerjaan -->
                <div class="flex w-full bg-surface rounded-2xl shadow-xs border border-brand-200 overflow-hidden mb-3 p-1.5 gap-2 shrink-0">
                    <button @click="filterStatus = 'Proses'; currentPage = 1" :class="filterStatus === 'Proses' ? 'bg-warning-800 text-white shadow-xs' : 'text-muted hover:bg-surface-muted'" class="flex-1 min-h-[44px] py-2 rounded-xl text-[0.6875rem] font-black uppercase tracking-wider transition-[background-color,color,transform] duration-150 active:scale-[0.98]">Proses</button>
                    <button @click="filterStatus = 'Selesai'; currentPage = 1" :class="filterStatus === 'Selesai' ? 'bg-success-700 text-white shadow-xs' : 'text-muted hover:bg-surface-muted'" class="flex-1 min-h-[44px] py-2 rounded-xl text-[0.6875rem] font-black uppercase tracking-wider transition-[background-color,color,transform] duration-150 active:scale-[0.98]">Selesai</button>
                    <button @click="filterStatus = 'Diambil'; currentPage = 1" :class="filterStatus === 'Diambil' ? 'bg-info-700 text-white shadow-xs' : 'text-muted hover:bg-surface-muted'" class="flex-1 min-h-[44px] py-2 rounded-xl text-[0.6875rem] font-black uppercase tracking-wider transition-[background-color,color,transform] duration-150 active:scale-[0.98]">Diambil</button>
                    <button @click="filterStatus = 'Batal'; currentPage = 1" :class="filterStatus === 'Batal' ? 'bg-danger-700 text-white shadow-xs' : 'text-muted hover:bg-surface-muted'" class="flex-1 min-h-[44px] py-2 rounded-xl text-[0.6875rem] font-black uppercase tracking-wider transition-[background-color,color,transform] duration-150 active:scale-[0.98]">Batal</button>
                </div>
                
                <div class="flex gap-2 w-full items-center">
                    <!-- Simplified Date Filter -->
                    <div class="relative w-[46px] h-[46px] shrink-0 bg-surface border border-line rounded-xl flex items-center justify-center text-muted hover:bg-surface-muted transition-colors duration-150 shadow-xs cursor-pointer" :class="{'ring-2 ring-brand-200 border-brand-500 bg-brand-50 text-brand-700': filterDate}">
                        <input type="date" v-model="filterDate" @change="currentPage = 1" title="Pilih Tanggal" class="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10">
                        <i class="ph-bold ph-calendar-blank text-xl"></i>
                        <div v-if="filterDate" class="absolute top-1.5 right-1.5 w-2 h-2 bg-danger-600 rounded-full border border-surface"></div>
                    </div>
                    
                    <!-- Search Field -->
                    <div class="relative flex-1 min-w-0 h-[46px]">
                        <i class="ph-bold ph-magnifying-glass absolute left-3.5 top-1/2 transform -translate-y-1/2 text-muted"></i>
                        <input type="text" v-model="searchQuery" @input="currentPage = 1" placeholder="Cari nota, nama, hp..." class="w-full h-full pl-10 pr-12 py-2 text-[0.8125rem] font-bold border border-line rounded-xl shadow-xs focus:border-brand-500 focus:ring-2 focus:ring-brand-100 bg-surface outline-none transition-[border-color,box-shadow] duration-150 placeholder-muted-subtle text-ink">
                        <button @click="startScan" class="absolute right-1 top-1/2 transform -translate-y-1/2 w-10 h-10 bg-brand-50 text-brand-700 rounded-lg flex items-center justify-center hover:bg-brand-100 active:scale-[0.98] transition-[background-color,transform] duration-150" title="Scan Barcode Resi">
                            <i class="ph-bold ph-barcode text-lg"></i>
                        </button>
                    </div>
                </div>
            </div>
        </div>

        <!-- Body POS (Scrollable Data) -->
        <div class="flex-1 overflow-y-auto overflow-x-hidden pb-6 w-full flex flex-col items-center bg-surface-subtle relative overscroll-y-contain" ref="scrollContainer" @touchstart="handleTouchStart" @touchmove="handleTouchMove" @touchend="handleTouchEnd">
            
            <!-- PTR Indicator -->
            <div class="w-full flex justify-center items-end overflow-hidden z-10 shrink-0" :class="[!isPulling || isRefreshing ? 'transition-[height,opacity] duration-200 ease-smooth' : '']" :style="{ height: pullDistance + 'px', opacity: pullDistance / 50 }">
                <div class="bg-surface rounded-full p-2 mb-2 shadow-sm border border-line flex items-center justify-center" :class="{ 'animate-spin': isRefreshing }">
                    <i class="ph-bold ph-arrow-clockwise text-brand-700 text-lg" :style="{ transform: `rotate(${pullDistance * 5}deg)` }"></i>
                </div>
            </div>

            <div class="w-full max-w-3xl px-4 pt-3 pb-24 shrink-0 flex-1">
                
                <div class="w-full">
                    <div v-for="(tx, index) in transactions" :key="tx.ID" @click="openDetailModal(tx)"
                         class="bg-surface px-4 py-3.5 border border-line rounded-2xl hover:border-brand-300 active:bg-surface-muted active:scale-[0.99] transition-[background-color,border-color,transform] duration-150 cursor-pointer relative shadow-xs mb-3 flex items-stretch gap-3">
                        <span :class="['w-1.5 rounded-full shrink-0', tx.Status === 'Proses' ? 'bg-warning-500' : tx.Status === 'Selesai' ? 'bg-success-600' : tx.Status === 'Batal' ? 'bg-danger-600' : 'bg-info-600']"></span>
                        <div class="flex-1 min-w-0">
                        <div class="flex justify-between items-center mb-1 gap-2">
                            <h3 class="text-[0.8125rem] font-black text-ink uppercase tracking-tight truncate">{{ getCustomerName(tx) }}</h3>
                            <span class="text-[0.6875rem] font-bold text-brand-700 bg-brand-50 border border-brand-200 px-2 py-0.5 rounded-md font-mono tracking-wider num-tabular shrink-0">{{ tx['No Nota'] || tx.ID }}</span>
                        </div>
                        <div class="flex justify-between items-start mb-2 gap-2">
                            <p class="text-xs font-semibold text-muted leading-snug w-2/3 truncate">{{ (tx['Layanan'] || '').replace(/\+/g, ', ') }}</p>
                            <p class="text-xs sm:text-sm font-black text-brand-700 whitespace-nowrap w-1/3 text-right num-tabular">{{ formatRupiah(tx['Total Harga']) }}</p>
                        </div>
                        <div class="flex justify-between items-center gap-2">
                            <p class="text-[0.6875rem] font-semibold text-muted num-tabular">
                                <i class="ph-fill ph-calendar-check text-brand-600 mr-1"></i> Est: {{ getEstimasiSelesai(tx) }}
                            </p>
                            <div class="flex gap-1.5 items-center">
                                <span v-if="tx.Status === 'Batal'" class="badge-chip badge-danger text-[0.625rem] rounded-md">BATAL</span>
                                <span v-if="getNormalizedBayar(tx) === 'Lunas'" class="badge-chip badge-success text-[0.625rem] rounded-md">LUNAS</span>
                                <span v-else-if="getNormalizedBayar(tx) === 'DP'" class="badge-chip badge-warning text-[0.625rem] rounded-md">DP</span>
                                <span v-else-if="getNormalizedBayar(tx) === 'Potong Kuota'" class="badge-chip badge-brand text-[0.625rem] rounded-md">KUOTA</span>
                                <span v-else class="badge-chip badge-danger text-[0.625rem] rounded-md">BELUM LUNAS</span>
                            </div>
                        </div>
                        </div>
                    </div>
                    
                    <!-- Pagination Controls -->
                    <div class="w-full mt-4 mb-2 bg-surface rounded-2xl p-3 sm:p-4 flex justify-between items-center text-[0.8125rem] text-muted shadow-xs border border-line" v-if="totalPages > 1">
                        <div class="flex items-center gap-3">
                            <span class="font-bold text-muted num-tabular">HAL <span class="text-brand-700">{{ currentPage }}</span> / {{ totalPages }}</span>
                            <select v-model="itemsPerPage" @change="currentPage = 1" class="min-h-[44px] border border-line bg-surface-subtle rounded-xl px-2.5 py-1.5 outline-none font-bold text-ink-body hover:border-brand-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-100 shadow-xs cursor-pointer appearance-none pr-8 relative bg-[url('data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIGZpbGw9Im5vbmUiIHZpZXdCb3g9IjAgMCAyNCAyNCIgc3Ryb2tlPSIjMGY3NjZlIj48cGF0aCBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIHN0cm9rZS13aWR0aD0iMiIgZD0iTTE5IDlsLTcgNy03LTciLz48L3N2Zz4=')] bg-[length:14px_14px] bg-[right_8px_center] bg-no-repeat text-[0.8125rem] num-tabular">
                                <option :value="10">10</option>
                                <option :value="15">15</option>
                                <option :value="25">25</option>
                                <option :value="50">50</option>
                            </select>
                        </div>
                        <div class="flex gap-2">
                            <button @click="currentPage--" :disabled="currentPage === 1" class="w-11 h-11 flex items-center justify-center rounded-xl bg-surface-subtle border border-line text-ink-body hover:bg-brand-50 hover:text-brand-700 disabled:opacity-40 transition-[background-color,color,transform] duration-150 active:scale-[0.98]">
                                <i class="ph-bold ph-caret-left"></i>
                            </button>
                            <button @click="currentPage++" :disabled="currentPage === totalPages" class="w-11 h-11 flex items-center justify-center rounded-xl bg-surface-subtle border border-line text-ink-body hover:bg-brand-50 hover:text-brand-700 disabled:opacity-40 transition-[background-color,color,transform] duration-150 active:scale-[0.98]">
                                <i class="ph-bold ph-caret-right"></i>
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>

        <!-- Footer POS -->
        <div class="fixed bottom-0 left-0 w-full bg-surface border-t-2 border-brand-200 pt-2.5 px-4 shadow-sm z-30 flex justify-center" style="padding-bottom: max(0.625rem, env(safe-area-inset-bottom, 0px));">
            <div class="w-full max-w-3xl">
                <button @click="openAddTransaction" class="w-full min-h-[48px] bg-brand-700 hover:bg-brand-800 text-white font-black tracking-wide py-3 rounded-xl shadow-xs flex items-center justify-center text-sm transition-[background-color,transform] duration-150 ease-smooth active:scale-[0.98]"><i class="ph-bold ph-plus-circle text-lg mr-2"></i> TAMBAH TRX BARU</button>
            </div>
        </div>

        <!-- MODAL UPDATE TRANSAKSI -->
        <Transition name="modal-fade">
        <div v-if="isDetailModalOpen" class="fixed inset-0 bg-ink/60 z-[9999] flex items-end sm:items-center justify-center sm:p-4">
            <div class="modal-panel bg-surface rounded-t-2xl sm:rounded-2xl shadow-md border border-line w-full max-w-md flex flex-col overflow-hidden max-h-[90vh] mx-auto">
                <div class="px-5 py-4 border-b border-brand-200 flex justify-between items-center bg-brand-50 z-20 shrink-0">
                    <h3 class="text-lg font-black text-ink tracking-tight flex items-center gap-2"><span class="w-8 h-8 rounded-lg bg-brand-700 text-white flex items-center justify-center text-base"><i class="ph-bold ph-receipt"></i></span> Edit / Update Transaksi</h3>
                    <button type="button" @click="closeDetailModal" class="w-11 h-11 bg-surface text-muted border border-line rounded-full flex items-center justify-center hover:bg-danger-50 hover:text-danger-700 active:scale-[0.98] transition-[background-color,color,transform] duration-150"><i class="ph-bold ph-x text-lg"></i></button>
                </div>
                
                <div class="p-5 overflow-y-auto bg-surface-subtle flex-1 w-full flex justify-center items-start" v-if="selectedTx">
                    <!-- Aman dengan v-html karena seluruh nilai data di generateReceiptHTML telah di-escape via escapeHtml() -->
                    <div class="w-full max-w-[300px] bg-surface p-4 shadow-xs border border-line" v-html="generateReceiptHTML(selectedTx, store)"></div>
                </div>

                <div class="p-5 bg-surface border-t border-line shrink-0" v-if="selectedTx">
                    <div class="grid grid-cols-2 gap-3 mb-4">
                        <div>
                            <label class="block text-[0.6875rem] font-extrabold text-muted mb-1.5 uppercase tracking-wider truncate">Status Pembayaran</label>
                            <select v-model="selectedTx.Pembayaran" class="w-full min-h-[44px] px-3 py-2.5 rounded-xl bg-surface-subtle border border-line outline-none text-sm font-bold text-ink-body focus:border-brand-500 focus:ring-2 focus:ring-brand-100">
                                <option v-for="pOpt in PAYMENT_STATUSES.filter(x => x !== 'Potong Kuota' || selectedTx.Pembayaran === 'Potong Kuota')" :key="pOpt" :value="pOpt">{{ pOpt }}</option>
                            </select>
                        </div>
                        <div>
                            <label class="block text-[0.6875rem] font-extrabold text-muted mb-1.5 uppercase tracking-wider truncate">Status Transaksi</label>
                            <select v-model="selectedTx.Status" class="w-full min-h-[44px] px-3 py-2.5 rounded-xl bg-surface-subtle border border-line outline-none text-sm font-bold text-ink-body focus:border-brand-500 focus:ring-2 focus:ring-brand-100">
                                <option v-for="sOpt in TX_STATUSES" :key="sOpt" :value="sOpt">{{ sOpt }}</option>
                            </select>
                        </div>
                    </div>
                    
                    <div class="flex items-center gap-2 w-full">
                        <button type="button" @click="actionPrintReceipt(selectedTx, store)" title="Print Nota" class="w-12 h-12 rounded-xl flex items-center justify-center shrink-0 border border-line bg-surface-muted text-ink-body hover:bg-line active:scale-[0.98] transition-[background-color,transform] duration-150">
                            <i class="ph-bold ph-printer text-xl"></i>
                        </button>
                        <button type="button" @click="actionSendWA(selectedTx, store)" title="Kirim WA" class="w-12 h-12 rounded-xl flex items-center justify-center shrink-0 border border-success-200 bg-success-50 text-success-700 hover:bg-success-100 active:scale-[0.98] transition-[background-color,transform] duration-150">
                            <i class="ph-bold ph-whatsapp-logo text-xl"></i>
                        </button>
                        <button type="button" @click="actionSharePDF(selectedTx, store)" title="Share PDF" class="w-12 h-12 rounded-xl flex items-center justify-center shrink-0 border border-danger-200 bg-danger-50 text-danger-700 hover:bg-danger-100 active:scale-[0.98] transition-[background-color,transform] duration-150">
                            <i class="ph-bold ph-file-pdf text-xl"></i>
                        </button>
                        <button type="button" @click="actionShareJPG(selectedTx, store)" title="Share JPG" class="w-12 h-12 rounded-xl flex items-center justify-center shrink-0 border border-info-200 bg-info-50 text-info-700 hover:bg-info-100 active:scale-[0.98] transition-[background-color,transform] duration-150">
                            <i class="ph-bold ph-image text-xl"></i>
                        </button>
                        <button type="button" @click="saveDetailStatus" class="ui-btn-brand flex-1 h-12 font-black text-xs">
                            <i class="ph-bold ph-floppy-disk mr-1.5 text-lg"></i> SIMPAN
                        </button>
                    </div>
                    
                    <button @click="openEditRincian" class="w-full min-h-[44px] mt-3 py-2.5 rounded-xl border border-line text-ink-body font-bold text-sm hover:bg-surface-muted active:scale-[0.98] transition-[background-color,transform] duration-150 flex items-center justify-center gap-2">
                        <i class="ph-bold ph-pencil-simple"></i> UBAH RINCIAN LAYANAN
                    </button>
                </div>
            </div>
        </div>
        </Transition>
        
        <!-- Modals -->
        <TransactionFormModal v-if="isTxFormOpen" :isOpen="isTxFormOpen" :initialData="txFormInitialData" @close="isTxFormOpen = false" @saved="handleTxSaved" />
        
        <BluetoothManagerModal :is-open="store.isBluetoothModalOpen" @close="store.isBluetoothModalOpen = false" />
        
        <!-- Success Modal (After Save) -->
        <Transition name="modal-fade">
        <div v-if="isSuccessModalOpen" class="fixed inset-0 bg-ink/70 z-[9999] flex items-center justify-center p-4">
            <div class="modal-panel bg-surface rounded-2xl shadow-md border border-line w-full max-w-sm flex flex-col relative overflow-hidden max-h-[85vh]">
                <div class="px-5 py-4 border-b border-brand-200 flex justify-between items-center bg-brand-50 z-20 shrink-0">
                    <h3 class="text-lg font-black text-ink tracking-tight flex items-center gap-2"><span class="w-8 h-8 rounded-lg bg-brand-700 text-white flex items-center justify-center text-base"><i class="ph-bold ph-check-circle"></i></span> Preview Nota</h3>
                    <button type="button" @click="closeSuccessModal" class="w-11 h-11 bg-surface border border-line text-muted rounded-full flex items-center justify-center hover:bg-danger-50 hover:text-danger-700 active:scale-[0.98] transition-[background-color,color,transform] duration-150">
                        <i class="ph-bold ph-x text-lg"></i>
                    </button>
                </div>
                
                <div class="p-5 overflow-y-auto bg-surface-subtle flex-1 w-full flex justify-center items-start" v-if="savedTxPreview">
                    <!-- Aman dengan v-html karena seluruh nilai data di generateReceiptHTML telah di-escape via escapeHtml() -->
                    <div class="w-full max-w-[300px] bg-surface p-4 shadow-xs border border-line" v-html="generateReceiptHTML(savedTxPreview, store)"></div>
                </div>

                <div class="p-4 bg-surface border-t border-line shrink-0 flex gap-2" v-if="savedTxPreview">
                    <button type="button" @click="actionPrintReceipt(savedTxPreview, store)" class="flex-1 min-h-[48px] bg-surface-muted border border-line text-ink-body font-black py-3 rounded-xl shadow-xs hover:bg-line flex items-center justify-center transition-[background-color,transform] duration-150 active:scale-[0.98] text-xs">
                        <i class="ph-bold ph-printer text-lg mr-1"></i> PRINT
                    </button>
                    <button type="button" @click="actionSendWA(savedTxPreview, store)" class="flex-1 min-h-[48px] bg-success-50 border border-success-200 text-success-700 font-black py-3 rounded-xl shadow-xs hover:bg-success-100 flex items-center justify-center transition-[background-color,transform] duration-150 active:scale-[0.98] text-xs">
                        <i class="ph-bold ph-whatsapp-logo text-lg mr-1"></i> WA
                    </button>
                    <button type="button" @click="actionSharePDF(savedTxPreview, store)" class="w-12 h-12 shrink-0 bg-danger-50 border border-danger-200 text-danger-700 font-black rounded-xl shadow-xs hover:bg-danger-100 flex items-center justify-center transition-[background-color,transform] duration-150 active:scale-[0.98]">
                        <i class="ph-bold ph-file-pdf text-lg"></i>
                    </button>
                    <button type="button" @click="actionShareJPG(savedTxPreview, store)" class="w-12 h-12 shrink-0 bg-info-50 border border-info-200 text-info-700 font-black rounded-xl shadow-xs hover:bg-info-100 flex items-center justify-center transition-[background-color,transform] duration-150 active:scale-[0.98]">
                        <i class="ph-bold ph-image text-lg"></i>
                    </button>
                </div>
            </div>
        </div>
        </Transition>
    </div>
</template>
