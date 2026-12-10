<script setup>
import { ref, computed, watch, onMounted } from 'vue';
import { useAppStore, parseWaktuMasukDate, sortProduksiListByWaktuDesc } from '../stores/useAppStore';

const store = useAppStore();
const selectedMonth = ref('');

// Initialize month filter to current month (YYYY-MM)
const initDate = new Date();
const initMonthStr = String(initDate.getMonth() + 1).padStart(2, '0');
selectedMonth.value = `${initDate.getFullYear()}-${initMonthStr}`;

const parseTxDate = (dateStr) => parseWaktuMasukDate(dateStr);

const getTransactionKg = (tx) => {
    if (!tx) return 0;
    let totalKg = 0;

    // 1. Try parsing from Detail Layanan JSON
    if (tx['Detail Layanan JSON']) {
        try {
            const parsed = JSON.parse(tx['Detail Layanan JSON']);
            const items = parsed.items || (Array.isArray(parsed) ? parsed : []);
            let foundInJson = false;
            items.forEach(item => {
                const satuan = String(item.satuan || '').toLowerCase();
                if (satuan === 'kg') {
                    totalKg += parseFloat(item.qty) || 0;
                    foundInJson = true;
                }
            });
            if (foundInJson && totalKg > 0) return Math.round(totalKg * 10) / 10;
        } catch (e) {
            // ignore JSON errors
        }
    }

    // 2. Try regex matching on "Layanan" text field (e.g., "Cuci Kering x 5Kg" atau "2,5Kg")
    if (tx['Layanan']) {
        const regex = /x?\s*([\d.,]+)\s*kg/gi;
        let match;
        let foundInText = false;
        while ((match = regex.exec(tx['Layanan'])) !== null) {
            const parsedNum = parseFloat(String(match[1]).replace(',', '.'));
            if (!Number.isNaN(parsedNum)) {
                totalKg += parsedNum;
                foundInText = true;
            }
        }
        if (foundInText && totalKg > 0) return Math.round(totalKg * 10) / 10;
    }

    // 3. Fallback to Kg Terpakai if present
    if (tx['Kg Terpakai'] && parseFloat(tx['Kg Terpakai']) > 0) {
        return Math.round(parseFloat(tx['Kg Terpakai']) * 10) / 10;
    }

    return Math.round(totalKg * 10) / 10;
};

const getTxFinanceBreakdown = (item) => {
    if (!item) return { isBatal: true, omzet: 0, piutang: 0, dpMasuk: 0 };
    const status = store.normalizeTxStatus(item['Status']);
    if (status === 'Batal') {
        return { isBatal: true, omzet: 0, piutang: 0, dpMasuk: 0 };
    }
    const total = Math.max(0, parseRupiah(item['Total Harga']));
    const pmb = store.normalizePaymentStatus(item['Pembayaran'], {
        hasQuotaUsed: parseFloat(item['Kg Terpakai']) > 0,
        totalHarga: total
    });
    if (pmb === 'Lunas') {
        return { isBatal: false, omzet: total, piutang: 0, dpMasuk: 0 };
    }
    if (pmb === 'DP') {
        const dp = Math.min(Math.max(0, parseRupiah(item['DP'])), total);
        return { isBatal: false, omzet: 0, piutang: Math.max(0, total - dp), dpMasuk: dp };
    }
    if (pmb === 'Potong Kuota') {
        return { isBatal: false, omzet: 0, piutang: total > 0 ? total : 0, dpMasuk: 0 };
    }
    return { isBatal: false, omzet: 0, piutang: total, dpMasuk: 0 };
};

const requiredCoverageStartMs = computed(() => {
    const today = new Date();
    const weekStart = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6, 0, 0, 0, 0).getTime();

    let selY = today.getFullYear();
    let selM = today.getMonth() + 1;
    if (selectedMonth.value && selectedMonth.value.includes('-')) {
        const parts = selectedMonth.value.split('-');
        const y = parseInt(parts[0], 10);
        const m = parseInt(parts[1], 10);
        if (!Number.isNaN(y) && !Number.isNaN(m) && m >= 1 && m <= 12) {
            selY = y;
            selM = m;
        }
    }
    const monthStart = new Date(selY, selM - 1, 1, 0, 0, 0, 0).getTime();
    return Math.min(weekStart, monthStart);
});

const ensureDashboardPeriodData = () => {
    if (!store.firebaseUser) return;
    store.ensureProduksiCoveredSince(requiredCoverageStartMs.value);
};

onMounted(() => {
    ensureDashboardPeriodData();
});

watch(
    [requiredCoverageStartMs, () => store.hasFreshSync],
    ([, fresh]) => {
        if (fresh) {
            ensureDashboardPeriodData();
        }
    }
);

const dashboardStats = computed(() => {
    let masuk = 0, proses = 0, selesai = 0, batal = 0, batalTotal = 0, pendapatan = 0, dpMasuk = 0, piutang = 0;
    const produksi = store.appData.produksi || [];
    
    const today = new Date();
    const todayY = today.getFullYear();
    const todayM = today.getMonth();
    const todayD = today.getDate();

    produksi.forEach(item => {
        if (!item) return;
        const status = store.normalizeTxStatus(item['Status']);
        const txDate = parseTxDate(item['Waktu Masuk']);
        const isToday = Boolean(txDate && txDate.getFullYear() === todayY && txDate.getMonth() === todayM && txDate.getDate() === todayD);

        if (status === 'Batal') {
            batalTotal++;
            if (isToday) batal++;
            return; // Kecualikan transaksi Batal dari pesanan aktif & omzet/DP/piutang
        }

        if (status === 'Proses') {
            proses++;
        } else if (status === 'Selesai' || status === 'Diambil') {
            selesai++;
        }

        if (isToday) {
            const fin = getTxFinanceBreakdown(item);
            masuk++;
            pendapatan += fin.omzet;
            dpMasuk += fin.dpMasuk;
            piutang += fin.piutang;
        }
    });

    return { masuk, proses, selesai, batal, batalTotal, pendapatan, dpMasuk, piutang };
});

const laporanKg = computed(() => {
    const produksi = store.appData.produksi || [];
    const today = new Date();
    const todayY = today.getFullYear();
    const todayM = today.getMonth();
    const todayD = today.getDate();

    // 7 days rolling period (6 days ago + today)
    const weekStart = new Date(todayY, todayM, todayD - 6, 0, 0, 0);
    const weekEnd = new Date(todayY, todayM, todayD, 23, 59, 59);

    // Selected month parsing
    let selY = todayY;
    let selM = todayM + 1;
    if (selectedMonth.value && selectedMonth.value.includes('-')) {
        const parts = selectedMonth.value.split('-');
        selY = parseInt(parts[0], 10);
        selM = parseInt(parts[1], 10);
    }

    let harian = { kg: 0, trx: 0, pendapatan: 0, dpMasuk: 0, piutang: 0, batal: 0 };
    let mingguan = { kg: 0, trx: 0, pendapatan: 0, dpMasuk: 0, piutang: 0, batal: 0 };
    let bulanan = { kg: 0, trx: 0, pendapatan: 0, dpMasuk: 0, piutang: 0, batal: 0 };

    produksi.forEach(item => {
        if (!item) return;
        const txDate = parseTxDate(item['Waktu Masuk']);
        if (!txDate) return;

        const fin = getTxFinanceBreakdown(item);
        const kg = fin.isBatal ? 0 : getTransactionKg(item);

        // Harian
        if (txDate.getFullYear() === todayY && txDate.getMonth() === todayM && txDate.getDate() === todayD) {
            if (fin.isBatal) {
                harian.batal += 1;
            } else {
                harian.kg += kg;
                harian.trx += 1;
                harian.pendapatan += fin.omzet;
                harian.dpMasuk += fin.dpMasuk;
                harian.piutang += fin.piutang;
            }
        }

        // Mingguan (7 Hari Terakhir)
        if (txDate >= weekStart && txDate <= weekEnd) {
            if (fin.isBatal) {
                mingguan.batal += 1;
            } else {
                mingguan.kg += kg;
                mingguan.trx += 1;
                mingguan.pendapatan += fin.omzet;
                mingguan.dpMasuk += fin.dpMasuk;
                mingguan.piutang += fin.piutang;
            }
        }

        // Bulanan (Filter)
        if (txDate.getFullYear() === selY && (txDate.getMonth() + 1) === selM) {
            if (fin.isBatal) {
                bulanan.batal += 1;
            } else {
                bulanan.kg += kg;
                bulanan.trx += 1;
                bulanan.pendapatan += fin.omzet;
                bulanan.dpMasuk += fin.dpMasuk;
                bulanan.piutang += fin.piutang;
            }
        }
    });

    const formatShortDate = (d) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;

    return {
        harian: {
            kg: Math.round(harian.kg * 10) / 10,
            trx: harian.trx,
            pendapatan: harian.pendapatan,
            dpMasuk: harian.dpMasuk,
            piutang: harian.piutang,
            batal: harian.batal
        },
        mingguan: {
            kg: Math.round(mingguan.kg * 10) / 10,
            trx: mingguan.trx,
            pendapatan: mingguan.pendapatan,
            dpMasuk: mingguan.dpMasuk,
            piutang: mingguan.piutang,
            batal: mingguan.batal,
            startDateStr: formatShortDate(weekStart),
            endDateStr: formatShortDate(today)
        },
        bulanan: {
            kg: Math.round(bulanan.kg * 10) / 10,
            trx: bulanan.trx,
            pendapatan: bulanan.pendapatan,
            dpMasuk: bulanan.dpMasuk,
            piutang: bulanan.piutang,
            batal: bulanan.batal
        }
    };
});

const recentTransactions = computed(() => {
    return sortProduksiListByWaktuDesc(store.appData.produksi || []).slice(0, 10);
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

const formatWaktu = (val) => {
    if (!val) return '-';
    return String(val);
};
</script>

<template>
    <div class="fade-in p-4 sm:p-6 w-full h-full flex-1 flex flex-col overflow-y-auto min-h-0">
        <!-- TOP KPI OVERVIEW CARDS (2 COLS ON MOBILE -> 2 ROWS TOTAL) -->
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4 lg:gap-6 mb-5 sm:mb-8 shrink-0">
            <div class="relative overflow-hidden rounded-2xl sm:rounded-3xl p-3 sm:p-5 lg:p-6 shadow-md sm:shadow-lg shadow-blue-500/20 bg-gradient-to-br from-cyan-400 to-blue-500 flex items-center text-white group hover:-translate-y-1 transition-transform duration-300">
                <div class="absolute -right-4 -top-4 w-16 h-16 sm:w-24 sm:h-24 rounded-full bg-white/20 blur-[2px] group-hover:scale-110 transition-transform duration-500"></div>
                <div class="absolute -bottom-6 -right-2 w-12 h-12 sm:w-16 sm:h-16 rounded-full bg-white/10 blur-[1px] group-hover:scale-125 transition-transform duration-500"></div>
                <div class="relative z-10 w-9 h-9 sm:w-12 sm:h-12 lg:w-14 lg:h-14 rounded-xl sm:rounded-2xl bg-white/20 backdrop-blur-sm flex items-center justify-center text-xl sm:text-2xl lg:text-3xl mr-2.5 sm:mr-4 lg:mr-5 shadow-inner border border-white/10 shrink-0"><i class="ph-fill ph-download-simple text-white"></i></div>
                <div class="relative z-10 min-w-0"><p class="text-[0.625rem] sm:text-[0.6875rem] font-extrabold text-blue-100 uppercase tracking-wider mb-0.5 sm:mb-1 truncate">Pesanan Hari Ini</p><h3 class="text-xl sm:text-2xl lg:text-3xl font-black leading-tight">{{ dashboardStats.masuk }}</h3></div>
            </div>
            <div class="relative overflow-hidden rounded-2xl sm:rounded-3xl p-3 sm:p-5 lg:p-6 shadow-md sm:shadow-lg shadow-orange-500/20 bg-gradient-to-br from-amber-400 to-orange-500 flex items-center text-white group hover:-translate-y-1 transition-transform duration-300">
                <div class="absolute -right-4 -top-4 w-16 h-16 sm:w-24 sm:h-24 rounded-full bg-white/20 blur-[2px] group-hover:scale-110 transition-transform duration-500"></div>
                <div class="absolute -bottom-6 -right-2 w-12 h-12 sm:w-16 sm:h-16 rounded-full bg-white/10 blur-[1px] group-hover:scale-125 transition-transform duration-500"></div>
                <div class="relative z-10 w-9 h-9 sm:w-12 sm:h-12 lg:w-14 lg:h-14 rounded-xl sm:rounded-2xl bg-white/20 backdrop-blur-sm flex items-center justify-center text-xl sm:text-2xl lg:text-3xl mr-2.5 sm:mr-4 lg:mr-5 shadow-inner border border-white/10 shrink-0"><i class="ph-fill ph-spinner-gap animate-spin-slow text-white"></i></div>
                <div class="relative z-10 min-w-0"><p class="text-[0.625rem] sm:text-[0.6875rem] font-extrabold text-orange-100 uppercase tracking-wider mb-0.5 sm:mb-1 truncate">Sedang Proses</p><h3 class="text-xl sm:text-2xl lg:text-3xl font-black leading-tight">{{ dashboardStats.proses }}</h3></div>
            </div>
            <div class="relative overflow-hidden rounded-2xl sm:rounded-3xl p-3 sm:p-5 lg:p-6 shadow-md sm:shadow-lg shadow-teal-500/20 bg-gradient-to-br from-emerald-400 to-teal-500 flex items-center text-white group hover:-translate-y-1 transition-transform duration-300">
                <div class="absolute -right-4 -top-4 w-16 h-16 sm:w-24 sm:h-24 rounded-full bg-white/20 blur-[2px] group-hover:scale-110 transition-transform duration-500"></div>
                <div class="absolute -bottom-6 -right-2 w-12 h-12 sm:w-16 sm:h-16 rounded-full bg-white/10 blur-[1px] group-hover:scale-125 transition-transform duration-500"></div>
                <div class="relative z-10 w-9 h-9 sm:w-12 sm:h-12 lg:w-14 lg:h-14 rounded-xl sm:rounded-2xl bg-white/20 backdrop-blur-sm flex items-center justify-center text-xl sm:text-2xl lg:text-3xl mr-2.5 sm:mr-4 lg:mr-5 shadow-inner border border-white/10 shrink-0"><i class="ph-fill ph-check-circle text-white"></i></div>
                <div class="relative z-10 min-w-0"><p class="text-[0.625rem] sm:text-[0.6875rem] font-extrabold text-teal-100 uppercase tracking-wider mb-0.5 sm:mb-1 truncate">Selesai / Diambil</p><h3 class="text-xl sm:text-2xl lg:text-3xl font-black leading-tight">{{ dashboardStats.selesai }}</h3></div>
            </div>
            <div class="relative overflow-hidden rounded-2xl sm:rounded-3xl p-3 sm:p-5 lg:p-6 shadow-md sm:shadow-lg shadow-indigo-500/20 bg-gradient-to-br from-purple-400 to-indigo-500 flex items-center text-white group hover:-translate-y-1 transition-transform duration-300">
                <div class="absolute -right-4 -top-4 w-16 h-16 sm:w-24 sm:h-24 rounded-full bg-white/20 blur-[2px] group-hover:scale-110 transition-transform duration-500"></div>
                <div class="absolute -bottom-6 -right-2 w-12 h-12 sm:w-16 sm:h-16 rounded-full bg-white/10 blur-[1px] group-hover:scale-125 transition-transform duration-500"></div>
                <div class="relative z-10 w-9 h-9 sm:w-12 sm:h-12 lg:w-14 lg:h-14 rounded-xl sm:rounded-2xl bg-white/20 backdrop-blur-sm flex items-center justify-center text-xl sm:text-2xl lg:text-3xl mr-2.5 sm:mr-4 lg:mr-5 shadow-inner border border-white/10 shrink-0"><i class="ph-fill ph-wallet text-white"></i></div>
                <div class="relative z-10 overflow-hidden min-w-0 w-full"><p class="text-[0.625rem] sm:text-[0.6875rem] font-extrabold text-indigo-100 uppercase tracking-wider mb-0.5 sm:mb-1 truncate">Omzet Lunas Hari Ini</p><h3 class="text-base sm:text-2xl lg:text-3xl font-black truncate leading-tight">{{ formatRupiah(dashboardStats.pendapatan) }}</h3><p class="text-[0.5625rem] text-indigo-100/90 font-semibold truncate">Hanya transaksi Lunas</p></div>
            </div>
        </div>

        <!-- DP MASUK, PIUTANG & TRANSAKSI BATAL HARI INI (TERPISAH DARI OMZET LUNAS) -->
        <div class="grid grid-cols-2 lg:grid-cols-3 gap-2.5 sm:gap-4 mb-5 sm:mb-8 shrink-0">
            <div class="bg-sky-50/90 border border-sky-200 rounded-2xl p-3 sm:px-5 sm:py-3.5 flex items-center justify-between gap-2 shadow-2xs">
                <div class="min-w-0">
                    <p class="text-[0.625rem] sm:text-xs font-black uppercase tracking-wider text-sky-700 truncate">DP Masuk Hari Ini</p>
                    <p class="text-sm sm:text-lg font-black text-sky-900 truncate">{{ formatRupiah(dashboardStats.dpMasuk) }}</p>
                    <p class="text-[0.5625rem] sm:text-[0.625rem] text-sky-700/80 font-semibold truncate">Uang muka diterima (belum lunas)</p>
                </div>
                <div class="w-8 h-8 sm:w-10 sm:h-10 rounded-xl bg-sky-100 text-sky-700 flex items-center justify-center shrink-0">
                    <i class="ph-bold ph-money text-lg"></i>
                </div>
            </div>
            <div class="bg-amber-50/90 border border-amber-200 rounded-2xl p-3 sm:px-5 sm:py-3.5 flex items-center justify-between gap-2 shadow-2xs">
                <div class="min-w-0">
                    <p class="text-[0.625rem] sm:text-xs font-black uppercase tracking-wider text-amber-700 truncate">Piutang Hari Ini</p>
                    <p class="text-sm sm:text-lg font-black text-amber-900 truncate">{{ formatRupiah(dashboardStats.piutang) }}</p>
                    <p class="text-[0.5625rem] sm:text-[0.625rem] text-amber-700/80 font-semibold truncate">Belum Lunas & sisa tagihan DP</p>
                </div>
                <div class="w-8 h-8 sm:w-10 sm:h-10 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                    <i class="ph-bold ph-hand-coins text-lg"></i>
                </div>
            </div>
            <div class="col-span-2 lg:col-span-1 bg-rose-50/90 border border-rose-200 rounded-2xl p-3 sm:px-5 sm:py-3.5 flex items-center justify-between gap-2 shadow-2xs">
                <div class="min-w-0">
                    <p class="text-[0.625rem] sm:text-xs font-black uppercase tracking-wider text-rose-700 truncate">Dibatalkan (Hari Ini / Total)</p>
                    <p class="text-sm sm:text-lg font-black text-rose-900 truncate">{{ dashboardStats.batal }} / {{ dashboardStats.batalTotal }} Pesanan</p>
                    <p class="text-[0.5625rem] sm:text-[0.625rem] text-rose-700/80 font-semibold truncate">Dikecualikan dari omzet & piutang</p>
                </div>
                <div class="w-8 h-8 sm:w-10 sm:h-10 rounded-xl bg-rose-100 text-rose-700 flex items-center justify-center shrink-0">
                    <i class="ph-bold ph-prohibit text-lg"></i>
                </div>
            </div>
        </div>

        <!-- INDIKATOR KELENGKAPAN PERIODE / ANTREAN -->
        <div v-if="store.isLoadingPeriodCoverage || store.pendingSyncCount > 0 || store.periodCoverageNotice" class="mb-4 px-4 py-2.5 rounded-2xl bg-slate-100 border border-slate-200 text-slate-700 flex flex-wrap items-center justify-between gap-2 text-xs font-bold shrink-0">
            <div class="flex items-center gap-2 min-w-0">
                <i v-if="store.isLoadingPeriodCoverage" class="ph-bold ph-spinner animate-spin text-teal-600 text-base shrink-0"></i>
                <i v-else class="ph-bold ph-info text-sky-600 text-base shrink-0"></i>
                <span class="truncate">
                    <template v-if="store.isLoadingPeriodCoverage">Melengkapi seluruh transaksi pada periode terpilih...</template>
                    <template v-else-if="store.pendingSyncCount > 0">{{ store.pendingSyncCount }} transaksi lokal menunggu sinkronisasi ke server</template>
                    <template v-else>{{ store.periodCoverageNotice }}</template>
                </span>
            </div>
            <button v-if="store.pendingSyncCount > 0 && !store.isLoadingPeriodCoverage" @click="store.flushSyncQueue(true)" :disabled="store.isFlushingSyncQueue" class="px-3 py-1 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-[11px] shrink-0 active:scale-95 transition disabled:opacity-60">
                {{ store.isFlushingSyncQueue ? 'Menyinkronkan...' : 'Sinkronkan sekarang' }}
            </button>
        </div>

        <!-- NEW SECTION: LAPORAN LAUNDRY MASUK (KG) & PENDAPATAN -->
        <div class="mb-5 sm:mb-8 shrink-0">
            <div class="flex flex-col sm:flex-row justify-between sm:items-end gap-1.5 sm:gap-2 mb-3 sm:mb-4">
                <div>
                    <h2 class="text-base sm:text-xl font-black text-slate-800 flex items-center gap-2 sm:gap-2.5">
                        <span class="w-2 sm:w-2.5 h-5 sm:h-7 bg-gradient-to-b from-emerald-500 via-teal-500 to-blue-600 rounded-full inline-block shadow-sm"></span>
                        Laporan Beban Masuk (KG) & Omzet Pendapatan
                    </h2>
                    <p class="text-[0.6875rem] sm:text-xs font-semibold text-slate-500 mt-0.5 sm:mt-1 ml-4 sm:ml-5">Pantau performa beban cucian dan total pendapatan secara real-time untuk Harian, Mingguan, dan Bulanan</p>
                </div>
            </div>

            <div class="grid grid-cols-1 md:grid-cols-3 gap-3.5 sm:gap-6">
                <!-- CARD 1: HARIAN -->
                <div class="bg-white rounded-2xl sm:rounded-3xl p-3.5 sm:p-5 lg:p-6 shadow-sm border border-slate-200/80 hover:shadow-lg hover:border-emerald-400 transition-all duration-300 relative overflow-hidden group flex flex-col justify-between">
                    <div class="absolute top-0 right-0 w-32 h-32 sm:w-40 sm:h-40 bg-gradient-to-bl from-emerald-500/15 via-teal-500/5 to-transparent rounded-bl-[100px] sm:rounded-bl-[120px] pointer-events-none group-hover:scale-110 transition-transform duration-500"></div>
                    <div>
                        <!-- Header -->
                        <div class="flex items-center justify-between mb-3 sm:mb-5">
                            <div class="flex items-center gap-2.5 sm:gap-3">
                                <div class="w-9 h-9 sm:w-12 sm:h-12 rounded-xl sm:rounded-2xl bg-gradient-to-br from-emerald-100 to-teal-100 text-emerald-600 flex items-center justify-center text-xl sm:text-2xl shadow-inner border border-emerald-200/60">
                                    <i class="ph-bold ph-sun"></i>
                                </div>
                                <div>
                                    <span class="inline-block px-2 sm:px-2.5 py-0.5 rounded-full text-[0.6rem] sm:text-[0.65rem] font-black tracking-wider uppercase bg-emerald-100 text-emerald-700 mb-0.5">Harian</span>
                                    <h4 class="text-xs sm:text-sm font-extrabold text-slate-700">Hari Ini</h4>
                                </div>
                            </div>
                            <span class="text-[0.65rem] sm:text-xs font-bold text-slate-600 bg-slate-100 px-2 sm:px-3 py-1 sm:py-1.5 rounded-lg sm:rounded-xl border border-slate-200/60 shadow-2xs">{{ new Date().toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }) }}</span>
                        </div>

                        <!-- Dual Hero Metrics -->
                        <div class="space-y-2 sm:space-y-3 my-2 sm:my-3">
                            <!-- Metric 1: Beban Laundry -->
                            <div class="bg-gradient-to-r from-emerald-50/80 to-teal-50/40 p-2.5 sm:p-4 rounded-xl sm:rounded-2xl border border-emerald-200/60 flex items-center justify-between shadow-2xs">
                                <div>
                                    <p class="text-[0.625rem] sm:text-[0.6875rem] font-black uppercase tracking-wider text-emerald-700 mb-0.5 sm:mb-1 flex items-center gap-1 sm:gap-1.5">
                                        <i class="ph-bold ph-scales text-xs sm:text-sm text-emerald-600"></i> Beban Laundry Masuk
                                    </p>
                                    <div class="flex items-baseline gap-1.5 sm:gap-2">
                                        <span class="text-2xl sm:text-3xl lg:text-4xl font-black text-slate-800 tracking-tight leading-none">{{ laporanKg.harian.kg }}</span>
                                        <span class="text-xs sm:text-sm font-black text-emerald-700 uppercase bg-emerald-100 px-1.5 sm:px-2 py-0.5 rounded-md border border-emerald-300/50">KG</span>
                                    </div>
                                </div>
                                <div class="w-8 h-8 sm:w-11 sm:h-11 rounded-lg sm:rounded-xl bg-white text-emerald-600 shadow-sm flex items-center justify-center text-lg sm:text-2xl border border-emerald-100 shrink-0">
                                    <i class="ph-fill ph-barbell"></i>
                                </div>
                            </div>

                            <!-- Metric 2: Total Pendapatan -->
                            <div class="bg-gradient-to-br from-emerald-500 to-teal-600 p-2.5 sm:p-4 px-3 sm:px-5 rounded-xl sm:rounded-2xl shadow-md shadow-emerald-500/20 text-white flex items-center justify-between group-hover:shadow-lg transition-shadow">
                                <div class="overflow-hidden w-full mr-2 sm:mr-3">
                                    <p class="text-[0.625rem] sm:text-[0.6875rem] font-black uppercase tracking-wider text-emerald-100 mb-0.5 sm:mb-1 flex items-center gap-1 sm:gap-1.5">
                                        <i class="ph-bold ph-wallet text-xs sm:text-sm text-white"></i> Omzet Lunas (Hanya Lunas)
                                    </p>
                                    <div class="text-lg sm:text-2xl lg:text-3xl font-black truncate text-white tracking-tight leading-tight">
                                        {{ formatRupiah(laporanKg.harian.pendapatan) }}
                                    </div>
                                </div>
                                <div class="w-8 h-8 sm:w-11 sm:h-11 rounded-lg sm:rounded-xl bg-white/20 backdrop-blur-md text-white shrink-0 flex items-center justify-center text-lg sm:text-2xl border border-white/30 shadow-inner">
                                    <i class="ph-fill ph-coins"></i>
                                </div>
                            </div>
                        </div>
                    </div>

                    <!-- Footer Details -->
                    <div class="mt-2.5 sm:mt-4 pt-2.5 sm:pt-3.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-1.5 text-[0.6875rem] sm:text-xs font-bold text-slate-500">
                        <span class="flex items-center gap-1 sm:gap-1.5 bg-slate-50 px-2 sm:px-2.5 py-1 sm:py-1.5 rounded-lg sm:rounded-xl border border-slate-100 text-slate-700">
                            <i class="ph-fill ph-receipt text-emerald-500 text-xs sm:text-sm"></i>
                            Volume: <strong class="text-slate-900 font-black">{{ laporanKg.harian.trx }} Pesanan</strong>
                        </span>
                        <span v-if="laporanKg.harian.dpMasuk > 0" class="text-[0.625rem] sm:text-[0.7rem] bg-sky-50 text-sky-800 font-black px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-lg sm:rounded-xl border border-sky-200/80">
                            DP Masuk: {{ formatRupiah(laporanKg.harian.dpMasuk) }}
                        </span>
                        <span class="text-[0.625rem] sm:text-[0.7rem] bg-amber-50 text-amber-800 font-black px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-lg sm:rounded-xl border border-amber-200/80">
                            Piutang: {{ formatRupiah(laporanKg.harian.piutang) }}
                        </span>
                        <span v-if="laporanKg.harian.batal > 0" class="text-[0.625rem] sm:text-[0.7rem] bg-rose-50 text-rose-700 font-black px-2 py-0.5 rounded-lg border border-rose-200">
                            Batal: {{ laporanKg.harian.batal }}
                        </span>
                    </div>
                </div>

                <!-- CARD 2: MINGGUAN -->
                <div class="bg-white rounded-2xl sm:rounded-3xl p-3.5 sm:p-5 lg:p-6 shadow-sm border border-slate-200/80 hover:shadow-lg hover:border-blue-400 transition-all duration-300 relative overflow-hidden group flex flex-col justify-between">
                    <div class="absolute top-0 right-0 w-32 h-32 sm:w-40 sm:h-40 bg-gradient-to-bl from-blue-500/15 via-cyan-500/5 to-transparent rounded-bl-[100px] sm:rounded-bl-[120px] pointer-events-none group-hover:scale-110 transition-transform duration-500"></div>
                    <div>
                        <!-- Header -->
                        <div class="flex items-center justify-between mb-3 sm:mb-5">
                            <div class="flex items-center gap-2.5 sm:gap-3">
                                <div class="w-9 h-9 sm:w-12 sm:h-12 rounded-xl sm:rounded-2xl bg-gradient-to-br from-blue-100 to-cyan-100 text-blue-600 flex items-center justify-center text-xl sm:text-2xl shadow-inner border border-blue-200/60">
                                    <i class="ph-bold ph-calendar-check"></i>
                                </div>
                                <div>
                                    <span class="inline-block px-2 sm:px-2.5 py-0.5 rounded-full text-[0.6rem] sm:text-[0.65rem] font-black tracking-wider uppercase bg-blue-100 text-blue-700 mb-0.5">Mingguan</span>
                                    <h4 class="text-xs sm:text-sm font-extrabold text-slate-700">7 Hari Terakhir</h4>
                                </div>
                            </div>
                            <span class="text-[0.65rem] sm:text-xs font-bold text-blue-700 bg-blue-50/90 px-2 sm:px-3 py-1 sm:py-1.5 rounded-lg sm:rounded-xl border border-blue-200/60 shadow-2xs">{{ laporanKg.mingguan.startDateStr }} - {{ laporanKg.mingguan.endDateStr }}</span>
                        </div>

                        <!-- Dual Hero Metrics -->
                        <div class="space-y-2 sm:space-y-3 my-2 sm:my-3">
                            <!-- Metric 1: Beban Laundry -->
                            <div class="bg-gradient-to-r from-blue-50/80 to-cyan-50/40 p-2.5 sm:p-4 rounded-xl sm:rounded-2xl border border-blue-200/60 flex items-center justify-between shadow-2xs">
                                <div>
                                    <p class="text-[0.625rem] sm:text-[0.6875rem] font-black uppercase tracking-wider text-blue-700 mb-0.5 sm:mb-1 flex items-center gap-1 sm:gap-1.5">
                                        <i class="ph-bold ph-scales text-xs sm:text-sm text-blue-600"></i> Beban Laundry Masuk
                                    </p>
                                    <div class="flex items-baseline gap-1.5 sm:gap-2">
                                        <span class="text-2xl sm:text-3xl lg:text-4xl font-black text-slate-800 tracking-tight leading-none">{{ laporanKg.mingguan.kg }}</span>
                                        <span class="text-xs sm:text-sm font-black text-blue-700 uppercase bg-blue-100 px-1.5 sm:px-2 py-0.5 rounded-md border border-blue-300/50">KG</span>
                                    </div>
                                </div>
                                <div class="w-8 h-8 sm:w-11 sm:h-11 rounded-lg sm:rounded-xl bg-white text-blue-600 shadow-sm flex items-center justify-center text-lg sm:text-2xl border border-blue-100 shrink-0">
                                    <i class="ph-fill ph-barbell"></i>
                                </div>
                            </div>

                            <!-- Metric 2: Total Pendapatan -->
                            <div class="bg-gradient-to-br from-blue-500 to-cyan-600 p-2.5 sm:p-4 px-3 sm:px-5 rounded-xl sm:rounded-2xl shadow-md shadow-blue-500/20 text-white flex items-center justify-between group-hover:shadow-lg transition-shadow">
                                <div class="overflow-hidden w-full mr-2 sm:mr-3">
                                    <p class="text-[0.625rem] sm:text-[0.6875rem] font-black uppercase tracking-wider text-blue-100 mb-0.5 sm:mb-1 flex items-center gap-1 sm:gap-1.5">
                                        <i class="ph-bold ph-wallet text-xs sm:text-sm text-white"></i> Omzet Lunas (Hanya Lunas)
                                    </p>
                                    <div class="text-lg sm:text-2xl lg:text-3xl font-black truncate text-white tracking-tight leading-tight">
                                        {{ formatRupiah(laporanKg.mingguan.pendapatan) }}
                                    </div>
                                </div>
                                <div class="w-8 h-8 sm:w-11 sm:h-11 rounded-lg sm:rounded-xl bg-white/20 backdrop-blur-md text-white shrink-0 flex items-center justify-center text-lg sm:text-2xl border border-white/30 shadow-inner">
                                    <i class="ph-fill ph-coins"></i>
                                </div>
                            </div>
                        </div>
                    </div>

                    <!-- Footer Details -->
                    <div class="mt-2.5 sm:mt-4 pt-2.5 sm:pt-3.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-1.5 text-[0.6875rem] sm:text-xs font-bold text-slate-500">
                        <span class="flex items-center gap-1 sm:gap-1.5 bg-slate-50 px-2 sm:px-2.5 py-1 sm:py-1.5 rounded-lg sm:rounded-xl border border-slate-100 text-slate-700">
                            <i class="ph-fill ph-receipt text-blue-500 text-xs sm:text-sm"></i>
                            Volume: <strong class="text-slate-900 font-black">{{ laporanKg.mingguan.trx }} Pesanan</strong>
                        </span>
                        <span v-if="laporanKg.mingguan.dpMasuk > 0" class="text-[0.625rem] sm:text-[0.7rem] bg-sky-50 text-sky-800 font-black px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-lg sm:rounded-xl border border-sky-200/80">
                            DP Masuk: {{ formatRupiah(laporanKg.mingguan.dpMasuk) }}
                        </span>
                        <span class="text-[0.625rem] sm:text-[0.7rem] bg-amber-50 text-amber-800 font-black px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-lg sm:rounded-xl border border-amber-200/80">
                            Piutang: {{ formatRupiah(laporanKg.mingguan.piutang) }}
                        </span>
                        <span v-if="laporanKg.mingguan.batal > 0" class="text-[0.625rem] sm:text-[0.7rem] bg-rose-50 text-rose-700 font-black px-2 py-0.5 rounded-lg border border-rose-200">
                            Batal: {{ laporanKg.mingguan.batal }}
                        </span>
                    </div>
                </div>

                <!-- CARD 3: BULANAN DENGAN FILTER -->
                <div class="bg-white rounded-2xl sm:rounded-3xl p-3.5 sm:p-5 lg:p-6 shadow-sm border border-slate-200/80 hover:shadow-lg hover:border-purple-400 transition-all duration-300 relative overflow-hidden group flex flex-col justify-between">
                    <div class="absolute top-0 right-0 w-32 h-32 sm:w-40 sm:h-40 bg-gradient-to-bl from-purple-500/15 via-fuchsia-500/5 to-transparent rounded-bl-[100px] sm:rounded-bl-[120px] pointer-events-none group-hover:scale-110 transition-transform duration-500"></div>
                    <div>
                        <!-- Header & Month Filter -->
                        <div class="flex items-center justify-between gap-2 mb-3 sm:mb-5">
                            <div class="flex items-center gap-2.5 sm:gap-3 shrink-0">
                                <div class="w-9 h-9 sm:w-12 sm:h-12 rounded-xl sm:rounded-2xl bg-gradient-to-br from-purple-100 to-fuchsia-100 text-purple-600 flex items-center justify-center text-xl sm:text-2xl shadow-inner border border-purple-200/60">
                                    <i class="ph-bold ph-chart-bar"></i>
                                </div>
                                <div>
                                    <span class="inline-block px-2 sm:px-2.5 py-0.5 rounded-full text-[0.6rem] sm:text-[0.65rem] font-black tracking-wider uppercase bg-purple-100 text-purple-700 mb-0.5">Bulanan</span>
                                    <h4 class="text-xs sm:text-sm font-extrabold text-slate-700">Filter Bulan</h4>
                                </div>
                            </div>
                            <div class="relative flex items-center z-10">
                                <input 
                                    type="month" 
                                    v-model="selectedMonth" 
                                    class="bg-purple-50 hover:bg-purple-100/80 focus:bg-white text-purple-700 text-[0.65rem] sm:text-xs font-black px-2 sm:px-3 py-1 sm:py-1.5 rounded-lg sm:rounded-xl border border-purple-200 focus:border-purple-600 focus:ring-2 focus:ring-purple-200 transition-all outline-none shadow-2xs cursor-pointer"
                                    title="Pilih Bulan untuk Analisa"
                                />
                            </div>
                        </div>

                        <!-- Dual Hero Metrics -->
                        <div class="space-y-2 sm:space-y-3 my-2 sm:my-3">
                            <!-- Metric 1: Beban Laundry -->
                            <div class="bg-gradient-to-r from-purple-50/80 to-fuchsia-50/40 p-2.5 sm:p-4 rounded-xl sm:rounded-2xl border border-purple-200/60 flex items-center justify-between shadow-2xs">
                                <div>
                                    <p class="text-[0.625rem] sm:text-[0.6875rem] font-black uppercase tracking-wider text-purple-700 mb-0.5 sm:mb-1 flex items-center gap-1 sm:gap-1.5">
                                        <i class="ph-bold ph-scales text-xs sm:text-sm text-purple-600"></i> Beban Laundry Masuk
                                    </p>
                                    <div class="flex items-baseline gap-1.5 sm:gap-2">
                                        <span class="text-2xl sm:text-3xl lg:text-4xl font-black text-slate-800 tracking-tight leading-none">{{ laporanKg.bulanan.kg }}</span>
                                        <span class="text-xs sm:text-sm font-black text-purple-700 uppercase bg-purple-100 px-1.5 sm:px-2 py-0.5 rounded-md border border-purple-300/50">KG</span>
                                    </div>
                                </div>
                                <div class="w-8 h-8 sm:w-11 sm:h-11 rounded-lg sm:rounded-xl bg-white text-purple-600 shadow-sm flex items-center justify-center text-lg sm:text-2xl border border-purple-100 shrink-0">
                                    <i class="ph-fill ph-barbell"></i>
                                </div>
                            </div>

                            <!-- Metric 2: Total Pendapatan -->
                            <div class="bg-gradient-to-br from-purple-600 to-indigo-600 p-2.5 sm:p-4 px-3 sm:px-5 rounded-xl sm:rounded-2xl shadow-md shadow-purple-500/20 text-white flex items-center justify-between group-hover:shadow-lg transition-shadow">
                                <div class="overflow-hidden w-full mr-2 sm:mr-3">
                                    <p class="text-[0.625rem] sm:text-[0.6875rem] font-black uppercase tracking-wider text-purple-100 mb-0.5 sm:mb-1 flex items-center gap-1 sm:gap-1.5">
                                        <i class="ph-bold ph-wallet text-xs sm:text-sm text-white"></i> Omzet Lunas (Hanya Lunas)
                                    </p>
                                    <div class="text-lg sm:text-2xl lg:text-3xl font-black truncate text-white tracking-tight leading-tight">
                                        {{ formatRupiah(laporanKg.bulanan.pendapatan) }}
                                    </div>
                                </div>
                                <div class="w-8 h-8 sm:w-11 sm:h-11 rounded-lg sm:rounded-xl bg-white/20 backdrop-blur-md text-white shrink-0 flex items-center justify-center text-lg sm:text-2xl border border-white/30 shadow-inner">
                                    <i class="ph-fill ph-coins"></i>
                                </div>
                            </div>
                        </div>
                    </div>

                    <!-- Footer Details -->
                    <div class="mt-2.5 sm:mt-4 pt-2.5 sm:pt-3.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-1.5 text-[0.6875rem] sm:text-xs font-bold text-slate-500">
                        <span class="flex items-center gap-1 sm:gap-1.5 bg-slate-50 px-2 sm:px-2.5 py-1 sm:py-1.5 rounded-lg sm:rounded-xl border border-slate-100 text-slate-700">
                            <i class="ph-fill ph-receipt text-purple-500 text-xs sm:text-sm"></i>
                            Volume: <strong class="text-slate-900 font-black">{{ laporanKg.bulanan.trx }} Pesanan</strong>
                        </span>
                        <span v-if="laporanKg.bulanan.dpMasuk > 0" class="text-[0.625rem] sm:text-[0.7rem] bg-sky-50 text-sky-800 font-black px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-lg sm:rounded-xl border border-sky-200/80">
                            DP Masuk: {{ formatRupiah(laporanKg.bulanan.dpMasuk) }}
                        </span>
                        <span class="text-[0.625rem] sm:text-[0.7rem] bg-amber-50 text-amber-800 font-black px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-lg sm:rounded-xl border border-amber-200/80">
                            Piutang: {{ formatRupiah(laporanKg.bulanan.piutang) }}
                        </span>
                        <span v-if="laporanKg.bulanan.batal > 0" class="text-[0.625rem] sm:text-[0.7rem] bg-rose-50 text-rose-700 font-black px-2 py-0.5 rounded-lg border border-rose-200">
                            Batal: {{ laporanKg.bulanan.batal }}
                        </span>
                    </div>
                </div>
            </div>
        </div>

        <!-- RECENT TRANSACTIONS TABLE WITH KG EXPIRED VALUE -->
        <div class="bg-white rounded-3xl shadow-sm border border-slate-200/80 flex flex-col flex-1 overflow-hidden min-h-[350px] shrink-0">
            <div class="p-5 border-b border-slate-100 flex justify-between items-center bg-slate-50/50 z-10 shrink-0">
                <div class="flex items-center gap-3">
                    <div class="w-9 h-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center text-lg font-bold border border-slate-200/80">
                        <i class="ph-bold ph-list-numbers"></i>
                    </div>
                    <div>
                        <h3 class="text-md font-extrabold text-slate-800">10 Transaksi Terakhir</h3>
                        <p class="text-[0.7rem] font-medium text-slate-400">Daftar aktivitas cucian terbaru beserta rincian berat dan harga</p>
                    </div>
                </div>
            </div>
            <div class="overflow-auto flex-1 relative bg-white min-h-0">
                <table class="table-modern min-w-max">
                    <thead>
                        <tr>
                            <th>ID & TANGGAL</th>
                            <th>PELANGGAN</th>
                            <th>LAYANAN & BERAT (KG)</th>
                            <th>TOTAL BIAYA</th>
                            <th class="text-right">STATUS</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr v-for="tx in recentTransactions" :key="tx.ID" class="hover:bg-blue-50/40 transition-colors">
                            <td>
                                <span class="font-black text-slate-800 block text-sm">{{ tx.ID }}</span>
                                <span class="text-[0.7rem] text-slate-400 font-medium flex items-center gap-1 mt-0.5"><i class="ph-fill ph-clock text-slate-300"></i>{{ formatWaktu(tx['Waktu Masuk']) }}</span>
                            </td>
                            <td>
                                <span class="font-extrabold text-slate-800 text-sm">{{ getCustomerName(tx) }}</span>
                            </td>
                            <td>
                                <div class="flex items-center gap-2">
                                    <span class="font-bold text-slate-700 text-xs">{{ tx['Layanan'] }}</span>
                                    <span v-if="getTransactionKg(tx) > 0" class="px-2 py-0.5 bg-teal-50 border border-teal-200/80 text-teal-700 font-black text-[0.6875rem] rounded-lg shadow-2xs">
                                        {{ getTransactionKg(tx) }} KG
                                    </span>
                                </div>
                            </td>
                            <td>
                                <span class="font-extrabold text-slate-800 text-sm">{{ formatRupiah(tx['Total Harga']) }}</span>
                            </td>
                            <td class="text-right">
                                <span :class="['px-2.5 py-1 rounded-full text-xs font-black uppercase tracking-wider inline-block shadow-2xs border', 
                                    tx.Status === 'Proses' ? 'bg-orange-50 text-orange-600 border-orange-200/80' : 
                                    tx.Status === 'Selesai' ? 'bg-teal-50 text-teal-600 border-teal-200/80' : 
                                    tx.Status === 'Batal' ? 'bg-rose-50 text-rose-600 border-rose-200/80' :
                                    'bg-slate-50 text-slate-600 border-slate-200/80']">
                                    {{ tx.Status }}
                                </span>
                            </td>
                        </tr>
                        <tr v-if="recentTransactions.length === 0">
                            <td colspan="5" class="text-center py-12 text-slate-400 font-medium">
                                <div class="flex flex-col items-center justify-center">
                                    <i class="ph-bold ph-inbox text-4xl text-slate-300 mb-2"></i>
                                    <span>Belum ada transaksi di dalam sistem</span>
                                </div>
                            </td>
                        </tr>
                    </tbody>
                </table>
            </div>
        </div>
    </div>
</template>
