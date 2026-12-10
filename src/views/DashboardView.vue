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
    <div class="p-4 sm:p-6 w-full h-full flex-1 flex flex-col overflow-y-auto min-h-0">
        <!-- TOP KPI OVERVIEW CARDS (2 COLS ON MOBILE -> 2 ROWS TOTAL) -->
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4 lg:gap-5 mb-5 sm:mb-7 shrink-0">
            <div class="rounded-2xl p-3.5 sm:p-5 bg-surface border border-line shadow-sm flex items-center">
                <div class="w-10 h-10 sm:w-12 sm:h-12 rounded-xl bg-brand-50 border border-brand-200 text-brand-700 flex items-center justify-center text-xl sm:text-2xl mr-3 sm:mr-4 shrink-0">
                    <i class="ph-fill ph-download-simple"></i>
                </div>
                <div class="min-w-0">
                    <p class="text-[0.6875rem] font-extrabold text-muted uppercase tracking-wider mb-0.5 truncate">Pesanan Hari Ini</p>
                    <h3 class="text-xl sm:text-2xl lg:text-3xl font-black text-ink leading-tight num-tabular">{{ dashboardStats.masuk }}</h3>
                </div>
            </div>
            <div class="rounded-2xl p-3.5 sm:p-5 bg-surface border border-line shadow-sm flex items-center">
                <div class="w-10 h-10 sm:w-12 sm:h-12 rounded-xl bg-warning-50 border border-warning-200 text-warning-800 flex items-center justify-center text-xl sm:text-2xl mr-3 sm:mr-4 shrink-0">
                    <i class="ph-fill ph-spinner-gap animate-spin-slow"></i>
                </div>
                <div class="min-w-0">
                    <p class="text-[0.6875rem] font-extrabold text-muted uppercase tracking-wider mb-0.5 truncate">Sedang Proses</p>
                    <h3 class="text-xl sm:text-2xl lg:text-3xl font-black text-ink leading-tight num-tabular">{{ dashboardStats.proses }}</h3>
                </div>
            </div>
            <div class="rounded-2xl p-3.5 sm:p-5 bg-surface border border-line shadow-sm flex items-center">
                <div class="w-10 h-10 sm:w-12 sm:h-12 rounded-xl bg-success-50 border border-success-200 text-success-700 flex items-center justify-center text-xl sm:text-2xl mr-3 sm:mr-4 shrink-0">
                    <i class="ph-fill ph-check-circle"></i>
                </div>
                <div class="min-w-0">
                    <p class="text-[0.6875rem] font-extrabold text-muted uppercase tracking-wider mb-0.5 truncate">Selesai / Diambil</p>
                    <h3 class="text-xl sm:text-2xl lg:text-3xl font-black text-ink leading-tight num-tabular">{{ dashboardStats.selesai }}</h3>
                </div>
            </div>
            <div class="rounded-2xl p-3.5 sm:p-5 bg-brand-700 border border-brand-800 shadow-sm flex items-center text-white">
                <div class="w-10 h-10 sm:w-12 sm:h-12 rounded-xl bg-brand-800 border border-brand-600 text-white flex items-center justify-center text-xl sm:text-2xl mr-3 sm:mr-4 shrink-0">
                    <i class="ph-fill ph-wallet"></i>
                </div>
                <div class="overflow-hidden min-w-0 w-full">
                    <p class="text-[0.6875rem] font-extrabold text-brand-50 uppercase tracking-wider mb-0.5 truncate">Omzet Lunas Hari Ini</p>
                    <h3 class="text-base sm:text-xl lg:text-2xl font-black truncate leading-tight num-tabular text-white">{{ formatRupiah(dashboardStats.pendapatan) }}</h3>
                    <p class="text-[0.625rem] text-brand-50 font-semibold truncate">Hanya transaksi Lunas</p>
                </div>
            </div>
        </div>

        <!-- DP MASUK, PIUTANG & TRANSAKSI BATAL HARI INI (TERPISAH DARI OMZET LUNAS) -->
        <div class="grid grid-cols-2 lg:grid-cols-3 gap-2.5 sm:gap-4 mb-5 sm:mb-7 shrink-0">
            <div class="bg-surface border border-line rounded-2xl p-3 sm:px-5 sm:py-3.5 flex items-center justify-between gap-2 shadow-xs">
                <div class="min-w-0">
                    <p class="text-[0.6875rem] font-extrabold uppercase tracking-wider text-info-700 truncate">DP Masuk Hari Ini</p>
                    <p class="text-sm sm:text-lg font-black text-ink truncate num-tabular">{{ formatRupiah(dashboardStats.dpMasuk) }}</p>
                    <p class="text-[0.625rem] text-muted font-semibold truncate">Uang muka diterima (belum lunas)</p>
                </div>
                <div class="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-info-50 border border-info-200 text-info-700 flex items-center justify-center shrink-0">
                    <i class="ph-bold ph-money text-lg"></i>
                </div>
            </div>
            <div class="bg-surface border border-line rounded-2xl p-3 sm:px-5 sm:py-3.5 flex items-center justify-between gap-2 shadow-xs">
                <div class="min-w-0">
                    <p class="text-[0.6875rem] font-extrabold uppercase tracking-wider text-warning-800 truncate">Piutang Hari Ini</p>
                    <p class="text-sm sm:text-lg font-black text-ink truncate num-tabular">{{ formatRupiah(dashboardStats.piutang) }}</p>
                    <p class="text-[0.625rem] text-muted font-semibold truncate">Belum Lunas & sisa tagihan DP</p>
                </div>
                <div class="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-warning-50 border border-warning-200 text-warning-800 flex items-center justify-center shrink-0">
                    <i class="ph-bold ph-hand-coins text-lg"></i>
                </div>
            </div>
            <div class="col-span-2 lg:col-span-1 bg-surface border border-line rounded-2xl p-3 sm:px-5 sm:py-3.5 flex items-center justify-between gap-2 shadow-xs">
                <div class="min-w-0">
                    <p class="text-[0.6875rem] font-extrabold uppercase tracking-wider text-danger-700 truncate">Dibatalkan (Hari Ini / Total)</p>
                    <p class="text-sm sm:text-lg font-black text-ink truncate num-tabular">{{ dashboardStats.batal }} / {{ dashboardStats.batalTotal }} Pesanan</p>
                    <p class="text-[0.625rem] text-muted font-semibold truncate">Dikecualikan dari omzet & piutang</p>
                </div>
                <div class="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-danger-50 border border-danger-200 text-danger-700 flex items-center justify-center shrink-0">
                    <i class="ph-bold ph-prohibit text-lg"></i>
                </div>
            </div>
        </div>

        <!-- INDIKATOR KELENGKAPAN PERIODE / ANTREAN -->
        <div v-if="store.isLoadingPeriodCoverage || store.pendingSyncCount > 0 || store.periodCoverageNotice" class="mb-5 px-4 py-2.5 rounded-2xl bg-surface-muted border border-line text-ink-body flex flex-wrap items-center justify-between gap-2 text-xs font-bold shrink-0">
            <div class="flex items-center gap-2 min-w-0">
                <i v-if="store.isLoadingPeriodCoverage" class="ph-bold ph-spinner animate-spin text-brand-700 text-base shrink-0"></i>
                <i v-else class="ph-bold ph-info text-info-700 text-base shrink-0"></i>
                <span class="truncate num-tabular">
                    <template v-if="store.isLoadingPeriodCoverage">Melengkapi seluruh transaksi pada periode terpilih...</template>
                    <template v-else-if="store.pendingSyncCount > 0">{{ store.pendingSyncCount }} transaksi lokal menunggu sinkronisasi ke server</template>
                    <template v-else>{{ store.periodCoverageNotice }}</template>
                </span>
            </div>
            <button v-if="store.pendingSyncCount > 0 && !store.isLoadingPeriodCoverage" @click="store.flushSyncQueue(true)" :disabled="store.isFlushingSyncQueue" class="min-h-[44px] px-3.5 py-2 rounded-xl bg-warning-700 hover:bg-warning-800 text-white font-bold text-xs shrink-0 active:scale-[0.98] transition-[background-color,transform] duration-150 disabled:opacity-60">
                {{ store.isFlushingSyncQueue ? 'Menyinkronkan...' : 'Sinkronkan sekarang' }}
            </button>
        </div>

        <!-- NEW SECTION: LAPORAN LAUNDRY MASUK (KG) & PENDAPATAN -->
        <div class="mb-5 sm:mb-7 shrink-0">
            <div class="flex flex-col sm:flex-row justify-between sm:items-end gap-1.5 sm:gap-2 mb-3 sm:mb-4">
                <div>
                    <h2 class="text-base sm:text-xl font-black text-ink flex items-center gap-2 sm:gap-2.5">
                        <span class="w-1.5 sm:w-2 h-5 sm:h-6 bg-brand-600 rounded-full inline-block"></span>
                        Laporan Beban Masuk (KG) & Omzet Pendapatan
                    </h2>
                    <p class="text-[0.6875rem] sm:text-xs font-semibold text-muted mt-0.5 sm:mt-1 ml-3.5 sm:ml-4.5">Pantau performa beban cucian dan total pendapatan secara real-time untuk Harian, Mingguan, dan Bulanan</p>
                </div>
            </div>

            <div class="grid grid-cols-1 md:grid-cols-3 gap-3.5 sm:gap-5">
                <!-- CARD 1: HARIAN -->
                <div class="ui-card p-4 sm:p-5 hover:border-brand-300 transition-[border-color] duration-150 flex flex-col justify-between">
                    <div>
                        <!-- Header -->
                        <div class="flex items-center justify-between mb-3.5 sm:mb-4 gap-2">
                            <div class="flex items-center gap-2.5 sm:gap-3">
                                <div class="w-10 h-10 sm:w-11 sm:h-11 rounded-xl bg-brand-50 border border-brand-200 text-brand-700 flex items-center justify-center text-xl">
                                    <i class="ph-bold ph-sun"></i>
                                </div>
                                <div>
                                    <span class="badge-chip badge-success text-[0.625rem] mb-0.5">Harian</span>
                                    <h4 class="text-xs sm:text-sm font-extrabold text-ink">Hari Ini</h4>
                                </div>
                            </div>
                            <span class="text-[0.6875rem] font-bold text-muted bg-surface-subtle px-2.5 py-1 rounded-lg border border-line num-tabular">{{ new Date().toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }) }}</span>
                        </div>

                        <!-- Dual Hero Metrics -->
                        <div class="space-y-2.5 sm:space-y-3 my-2">
                            <!-- Metric 1: Beban Laundry -->
                            <div class="report-metric">
                                <div>
                                    <p class="text-[0.6875rem] font-extrabold uppercase tracking-wider text-muted mb-1 flex items-center gap-1.5">
                                        <i class="ph-bold ph-scales text-sm text-brand-600"></i> Beban Laundry Masuk
                                    </p>
                                    <div class="flex items-baseline gap-2">
                                        <span class="text-2xl sm:text-3xl font-black text-ink tracking-tight leading-none num-tabular">{{ laporanKg.harian.kg }}</span>
                                        <span class="text-xs font-black text-brand-700 uppercase bg-brand-50 px-2 py-0.5 rounded-md border border-brand-200">KG</span>
                                    </div>
                                </div>
                                <div class="w-10 h-10 rounded-xl bg-surface text-brand-600 shadow-xs flex items-center justify-center text-xl border border-line shrink-0">
                                    <i class="ph-fill ph-barbell"></i>
                                </div>
                            </div>

                            <!-- Metric 2: Total Pendapatan -->
                            <div class="report-hero">
                                <div class="overflow-hidden w-full mr-3">
                                    <p class="text-[0.6875rem] font-extrabold uppercase tracking-wider text-brand-50 mb-1 flex items-center gap-1.5">
                                        <i class="ph-bold ph-wallet text-sm text-white"></i> Omzet Lunas (Hanya Lunas)
                                    </p>
                                    <div class="text-lg sm:text-2xl font-black truncate text-white tracking-tight leading-tight num-tabular">
                                        {{ formatRupiah(laporanKg.harian.pendapatan) }}
                                    </div>
                                </div>
                                <div class="w-10 h-10 rounded-xl bg-brand-800 text-white shrink-0 flex items-center justify-center text-xl border border-brand-600">
                                    <i class="ph-fill ph-coins"></i>
                                </div>
                            </div>
                        </div>
                    </div>

                    <!-- Footer Details -->
                    <div class="mt-3 pt-3 border-t border-line flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-muted">
                        <span class="flex items-center gap-1.5 bg-surface-subtle px-2.5 py-1 rounded-lg border border-line text-ink-body num-tabular">
                            <i class="ph-fill ph-receipt text-brand-600 text-sm"></i>
                            Volume: <strong class="text-ink font-black">{{ laporanKg.harian.trx }} Pesanan</strong>
                        </span>
                        <span v-if="laporanKg.harian.dpMasuk > 0" class="badge-chip badge-info num-tabular">
                            DP Masuk: {{ formatRupiah(laporanKg.harian.dpMasuk) }}
                        </span>
                        <span class="badge-chip badge-warning num-tabular">
                            Piutang: {{ formatRupiah(laporanKg.harian.piutang) }}
                        </span>
                        <span v-if="laporanKg.harian.batal > 0" class="badge-chip badge-danger num-tabular">
                            Batal: {{ laporanKg.harian.batal }}
                        </span>
                    </div>
                </div>

                <!-- CARD 2: MINGGUAN -->
                <div class="ui-card p-4 sm:p-5 hover:border-brand-300 transition-[border-color] duration-150 flex flex-col justify-between">
                    <div>
                        <!-- Header -->
                        <div class="flex items-center justify-between mb-3.5 sm:mb-4 gap-2">
                            <div class="flex items-center gap-2.5 sm:gap-3">
                                <div class="w-10 h-10 sm:w-11 sm:h-11 rounded-xl bg-info-50 border border-info-200 text-info-700 flex items-center justify-center text-xl">
                                    <i class="ph-bold ph-calendar-check"></i>
                                </div>
                                <div>
                                    <span class="badge-chip badge-info text-[0.625rem] mb-0.5">Mingguan</span>
                                    <h4 class="text-xs sm:text-sm font-extrabold text-ink">7 Hari Terakhir</h4>
                                </div>
                            </div>
                            <span class="text-[0.6875rem] font-bold text-info-700 bg-info-50 px-2.5 py-1 rounded-lg border border-info-200 num-tabular">{{ laporanKg.mingguan.startDateStr }} - {{ laporanKg.mingguan.endDateStr }}</span>
                        </div>

                        <!-- Dual Hero Metrics -->
                        <div class="space-y-2.5 sm:space-y-3 my-2">
                            <!-- Metric 1: Beban Laundry -->
                            <div class="report-metric">
                                <div>
                                    <p class="text-[0.6875rem] font-extrabold uppercase tracking-wider text-muted mb-1 flex items-center gap-1.5">
                                        <i class="ph-bold ph-scales text-sm text-brand-600"></i> Beban Laundry Masuk
                                    </p>
                                    <div class="flex items-baseline gap-2">
                                        <span class="text-2xl sm:text-3xl font-black text-ink tracking-tight leading-none num-tabular">{{ laporanKg.mingguan.kg }}</span>
                                        <span class="text-xs font-black text-brand-700 uppercase bg-brand-50 px-2 py-0.5 rounded-md border border-brand-200">KG</span>
                                    </div>
                                </div>
                                <div class="w-10 h-10 rounded-xl bg-surface text-brand-600 shadow-xs flex items-center justify-center text-xl border border-line shrink-0">
                                    <i class="ph-fill ph-barbell"></i>
                                </div>
                            </div>

                            <!-- Metric 2: Total Pendapatan -->
                            <div class="report-hero">
                                <div class="overflow-hidden w-full mr-3">
                                    <p class="text-[0.6875rem] font-extrabold uppercase tracking-wider text-brand-50 mb-1 flex items-center gap-1.5">
                                        <i class="ph-bold ph-wallet text-sm text-white"></i> Omzet Lunas (Hanya Lunas)
                                    </p>
                                    <div class="text-lg sm:text-2xl font-black truncate text-white tracking-tight leading-tight num-tabular">
                                        {{ formatRupiah(laporanKg.mingguan.pendapatan) }}
                                    </div>
                                </div>
                                <div class="w-10 h-10 rounded-xl bg-brand-800 text-white shrink-0 flex items-center justify-center text-xl border border-brand-600">
                                    <i class="ph-fill ph-coins"></i>
                                </div>
                            </div>
                        </div>
                    </div>

                    <!-- Footer Details -->
                    <div class="mt-3 pt-3 border-t border-line flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-muted">
                        <span class="flex items-center gap-1.5 bg-surface-subtle px-2.5 py-1 rounded-lg border border-line text-ink-body num-tabular">
                            <i class="ph-fill ph-receipt text-brand-600 text-sm"></i>
                            Volume: <strong class="text-ink font-black">{{ laporanKg.mingguan.trx }} Pesanan</strong>
                        </span>
                        <span v-if="laporanKg.mingguan.dpMasuk > 0" class="badge-chip badge-info num-tabular">
                            DP Masuk: {{ formatRupiah(laporanKg.mingguan.dpMasuk) }}
                        </span>
                        <span class="badge-chip badge-warning num-tabular">
                            Piutang: {{ formatRupiah(laporanKg.mingguan.piutang) }}
                        </span>
                        <span v-if="laporanKg.mingguan.batal > 0" class="badge-chip badge-danger num-tabular">
                            Batal: {{ laporanKg.mingguan.batal }}
                        </span>
                    </div>
                </div>

                <!-- CARD 3: BULANAN DENGAN FILTER -->
                <div class="ui-card p-4 sm:p-5 hover:border-brand-300 transition-[border-color] duration-150 flex flex-col justify-between">
                    <div>
                        <!-- Header & Month Filter -->
                        <div class="flex items-center justify-between gap-2 mb-3.5 sm:mb-4">
                            <div class="flex items-center gap-2.5 sm:gap-3 shrink-0">
                                <div class="w-10 h-10 sm:w-11 sm:h-11 rounded-xl bg-brand-50 border border-brand-200 text-brand-700 flex items-center justify-center text-xl">
                                    <i class="ph-bold ph-chart-bar"></i>
                                </div>
                                <div>
                                    <span class="badge-chip badge-brand text-[0.625rem] mb-0.5">Bulanan</span>
                                    <h4 class="text-xs sm:text-sm font-extrabold text-ink">Filter Bulan</h4>
                                </div>
                            </div>
                            <div class="relative flex items-center z-10">
                                <input 
                                    type="month" 
                                    v-model="selectedMonth" 
                                    class="min-h-[44px] bg-surface-subtle hover:bg-surface focus:bg-surface text-ink text-xs font-extrabold px-2.5 py-1.5 rounded-xl border border-line focus:border-brand-500 focus:ring-2 focus:ring-brand-100 transition-[background-color,border-color,box-shadow] duration-150 outline-none cursor-pointer num-tabular"
                                    title="Pilih Bulan untuk Analisa"
                                />
                            </div>
                        </div>

                        <!-- Dual Hero Metrics -->
                        <div class="space-y-2.5 sm:space-y-3 my-2">
                            <!-- Metric 1: Beban Laundry -->
                            <div class="report-metric">
                                <div>
                                    <p class="text-[0.6875rem] font-extrabold uppercase tracking-wider text-muted mb-1 flex items-center gap-1.5">
                                        <i class="ph-bold ph-scales text-sm text-brand-600"></i> Beban Laundry Masuk
                                    </p>
                                    <div class="flex items-baseline gap-2">
                                        <span class="text-2xl sm:text-3xl font-black text-ink tracking-tight leading-none num-tabular">{{ laporanKg.bulanan.kg }}</span>
                                        <span class="text-xs font-black text-brand-700 uppercase bg-brand-50 px-2 py-0.5 rounded-md border border-brand-200">KG</span>
                                    </div>
                                </div>
                                <div class="w-10 h-10 rounded-xl bg-surface text-brand-600 shadow-xs flex items-center justify-center text-xl border border-line shrink-0">
                                    <i class="ph-fill ph-barbell"></i>
                                </div>
                            </div>

                            <!-- Metric 2: Total Pendapatan -->
                            <div class="report-hero">
                                <div class="overflow-hidden w-full mr-3">
                                    <p class="text-[0.6875rem] font-extrabold uppercase tracking-wider text-brand-50 mb-1 flex items-center gap-1.5">
                                        <i class="ph-bold ph-wallet text-sm text-white"></i> Omzet Lunas (Hanya Lunas)
                                    </p>
                                    <div class="text-lg sm:text-2xl font-black truncate text-white tracking-tight leading-tight num-tabular">
                                        {{ formatRupiah(laporanKg.bulanan.pendapatan) }}
                                    </div>
                                </div>
                                <div class="w-10 h-10 rounded-xl bg-brand-800 text-white shrink-0 flex items-center justify-center text-xl border border-brand-600">
                                    <i class="ph-fill ph-coins"></i>
                                </div>
                            </div>
                        </div>
                    </div>

                    <!-- Footer Details -->
                    <div class="mt-3 pt-3 border-t border-line flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-muted">
                        <span class="flex items-center gap-1.5 bg-surface-subtle px-2.5 py-1 rounded-lg border border-line text-ink-body num-tabular">
                            <i class="ph-fill ph-receipt text-brand-600 text-sm"></i>
                            Volume: <strong class="text-ink font-black">{{ laporanKg.bulanan.trx }} Pesanan</strong>
                        </span>
                        <span v-if="laporanKg.bulanan.dpMasuk > 0" class="badge-chip badge-info num-tabular">
                            DP Masuk: {{ formatRupiah(laporanKg.bulanan.dpMasuk) }}
                        </span>
                        <span class="badge-chip badge-warning num-tabular">
                            Piutang: {{ formatRupiah(laporanKg.bulanan.piutang) }}
                        </span>
                        <span v-if="laporanKg.bulanan.batal > 0" class="badge-chip badge-danger num-tabular">
                            Batal: {{ laporanKg.bulanan.batal }}
                        </span>
                    </div>
                </div>
            </div>
        </div>

        <!-- RECENT TRANSACTIONS TABLE WITH KG EXPIRED VALUE -->
        <div class="bg-surface rounded-2xl shadow-sm border border-line flex flex-col flex-1 overflow-hidden min-h-[350px] shrink-0">
            <div class="p-4 sm:p-5 border-b border-line flex justify-between items-center bg-surface-subtle z-10 shrink-0">
                <div class="flex items-center gap-3">
                    <div class="w-10 h-10 rounded-xl bg-surface text-brand-700 flex items-center justify-center text-lg font-bold border border-line">
                        <i class="ph-bold ph-list-numbers"></i>
                    </div>
                    <div>
                        <h3 class="text-base font-extrabold text-ink">10 Transaksi Terakhir</h3>
                        <p class="text-xs font-medium text-muted">Daftar aktivitas cucian terbaru beserta rincian berat dan harga</p>
                    </div>
                </div>
            </div>
            <div class="overflow-auto flex-1 relative bg-surface min-h-0">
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
                        <tr v-for="tx in recentTransactions" :key="tx.ID" class="hover:bg-brand-50/70 transition-colors duration-150">
                            <td>
                                <span class="font-black text-ink block text-sm num-tabular">{{ tx.ID }}</span>
                                <span class="text-[0.7rem] text-muted font-medium flex items-center gap-1 mt-0.5 num-tabular"><i class="ph-fill ph-clock text-muted"></i>{{ formatWaktu(tx['Waktu Masuk']) }}</span>
                            </td>
                            <td>
                                <span class="font-extrabold text-ink text-sm">{{ getCustomerName(tx) }}</span>
                            </td>
                            <td>
                                <div class="flex items-center gap-2">
                                    <span class="font-bold text-ink-body text-xs">{{ tx['Layanan'] }}</span>
                                    <span v-if="getTransactionKg(tx) > 0" class="badge-chip badge-brand text-[0.6875rem] rounded-lg num-tabular">
                                        {{ getTransactionKg(tx) }} KG
                                    </span>
                                </div>
                            </td>
                            <td>
                                <span class="font-extrabold text-ink text-sm num-tabular">{{ formatRupiah(tx['Total Harga']) }}</span>
                            </td>
                            <td class="text-right">
                                <span :class="['badge-chip', 
                                    tx.Status === 'Proses' ? 'badge-warning' : 
                                    tx.Status === 'Selesai' ? 'badge-success' : 
                                    tx.Status === 'Diambil' ? 'badge-info' : 
                                    tx.Status === 'Batal' ? 'badge-danger' :
                                    'bg-surface-muted text-muted border-line']">
                                    {{ tx.Status }}
                                </span>
                            </td>
                        </tr>
                        <tr v-if="recentTransactions.length === 0">
                            <td colspan="5" class="text-center py-12 text-muted font-medium">
                                <div class="flex flex-col items-center justify-center">
                                    <i class="ph-bold ph-inbox text-4xl text-line-strong mb-2"></i>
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
