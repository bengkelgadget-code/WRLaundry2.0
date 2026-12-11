<script setup>
import { ref, computed, watch, onMounted } from 'vue';
import { useAppStore, parseWaktuMasukDate, sortProduksiListByWaktuDesc } from '../stores/useAppStore';

const store = useAppStore();

const formatYmdLocal = (d) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
};

const ID_MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const ID_MONTHS_LONG = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

const formatIdDateShort = (d) => {
    const day = String(d.getDate()).padStart(2, '0');
    const mon = ID_MONTHS_SHORT[d.getMonth()] || '';
    return `${day} ${mon} ${d.getFullYear()}`;
};

const formatIdDateRangeShort = (startD, endD) => {
    const sDay = String(startD.getDate()).padStart(2, '0');
    const eDay = String(endD.getDate()).padStart(2, '0');
    const sMon = ID_MONTHS_SHORT[startD.getMonth()] || '';
    const eMon = ID_MONTHS_SHORT[endD.getMonth()] || '';
    if (startD.getFullYear() === endD.getFullYear()) {
        if (startD.getMonth() === endD.getMonth()) {
            return `${sDay}\u2013${eDay} ${eMon} ${endD.getFullYear()}`;
        }
        return `${sDay} ${sMon}\u2013${eDay} ${eMon} ${endD.getFullYear()}`;
    }
    return `${sDay} ${sMon} ${startD.getFullYear()}\u2013${eDay} ${eMon} ${endD.getFullYear()}`;
};

const formatIdMonthYear = (year, monthIndex0) => {
    const mon = ID_MONTHS_LONG[monthIndex0] || '';
    return `${mon} ${year}`;
};

const parseYmdLocal = (ymdStr, fallbackDate = new Date()) => {
    if (ymdStr && /^\d{4}-\d{2}-\d{2}$/.test(ymdStr)) {
        const [y, m, d] = ymdStr.split('-').map(n => parseInt(n, 10));
        if (!Number.isNaN(y) && !Number.isNaN(m) && !Number.isNaN(d)) {
            return new Date(y, m - 1, d);
        }
    }
    return new Date(fallbackDate.getFullYear(), fallbackDate.getMonth(), fallbackDate.getDate());
};

const initDate = new Date();
const initTodayYmd = formatYmdLocal(initDate);
const initMonthStr = String(initDate.getMonth() + 1).padStart(2, '0');

const selectedDailyDate = ref(initTodayYmd);
const selectedWeekEndDate = ref(initTodayYmd);
const selectedMonth = ref(`${initDate.getFullYear()}-${initMonthStr}`);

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
    if (!item) return { isBatal: true, omzet: 0, piutang: 0, dpMasuk: 0, total: 0 };
    const status = store.normalizeTxStatus(item['Status']);
    if (status === 'Batal') {
        return { isBatal: true, omzet: 0, piutang: 0, dpMasuk: 0, total: 0 };
    }
    const total = Math.max(0, parseRupiah(item['Total Harga']));
    const pmb = store.normalizePaymentStatus(item['Pembayaran'], {
        hasQuotaUsed: parseFloat(item['Kg Terpakai']) > 0,
        totalHarga: total
    });
    if (pmb === 'Lunas') {
        return { isBatal: false, omzet: total, piutang: 0, dpMasuk: 0, total };
    }
    if (pmb === 'DP') {
        const dp = Math.min(Math.max(0, parseRupiah(item['DP'])), total);
        const sisa = Math.max(0, total - dp);
        return { isBatal: false, omzet: 0, piutang: sisa, dpMasuk: dp, total: dp + sisa };
    }
    if (pmb === 'Potong Kuota') {
        const sisaKuota = total > 0 ? total : 0;
        return { isBatal: false, omzet: 0, piutang: sisaKuota, dpMasuk: 0, total: sisaKuota };
    }
    return { isBatal: false, omzet: 0, piutang: total, dpMasuk: 0, total };
};

const requiredCoverageStartMs = computed(() => {
    const dailyObj = parseYmdLocal(selectedDailyDate.value);
    const dailyStart = new Date(dailyObj.getFullYear(), dailyObj.getMonth(), dailyObj.getDate(), 0, 0, 0, 0).getTime();

    const weekEndObj = parseYmdLocal(selectedWeekEndDate.value);
    const weekStart = new Date(weekEndObj.getFullYear(), weekEndObj.getMonth(), weekEndObj.getDate() - 6, 0, 0, 0, 0).getTime();

    const today = new Date();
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
    return Math.min(dailyStart, weekStart, monthStart);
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
    let masuk = 0, proses = 0, selesai = 0, batal = 0, batalTotal = 0, pendapatan = 0, dpMasuk = 0, piutang = 0, total = 0;
    const produksi = store.appData.produksi || [];
    
    const selDay = parseYmdLocal(selectedDailyDate.value);
    const selY = selDay.getFullYear();
    const selM = selDay.getMonth();
    const selD = selDay.getDate();

    produksi.forEach(item => {
        if (!item) return;
        const status = store.normalizeTxStatus(item['Status']);
        const txDate = parseTxDate(item['Waktu Masuk']);
        const isSelectedDay = Boolean(txDate && txDate.getFullYear() === selY && txDate.getMonth() === selM && txDate.getDate() === selD);

        if (status === 'Batal') {
            batalTotal++;
            if (isSelectedDay) batal++;
            return; // Kecualikan transaksi Batal dari pesanan aktif & omzet/DP/piutang/total
        }

        if (status === 'Proses') {
            proses++;
        } else if (status === 'Selesai' || status === 'Diambil') {
            selesai++;
        }

        if (isSelectedDay) {
            const fin = getTxFinanceBreakdown(item);
            masuk++;
            pendapatan += fin.omzet;
            dpMasuk += fin.dpMasuk;
            piutang += fin.piutang;
            total += fin.total;
        }
    });

    const isTodaySelected = formatYmdLocal(selDay) === formatYmdLocal(new Date());
    const dateShort = formatIdDateShort(selDay);
    const periodLabel = isTodaySelected ? `Hari Ini (${dateShort})` : dateShort;

    return { masuk, proses, selesai, batal, batalTotal, pendapatan, dpMasuk, piutang, total, dateShort, periodLabel, isTodaySelected };
});

const laporanKg = computed(() => {
    const produksi = store.appData.produksi || [];
    const selDay = parseYmdLocal(selectedDailyDate.value);
    const dayY = selDay.getFullYear();
    const dayM = selDay.getMonth();
    const dayD = selDay.getDate();

    // 7 days rolling period ending on selectedWeekEndDate
    const weekEndDay = parseYmdLocal(selectedWeekEndDate.value);
    const weekStart = new Date(weekEndDay.getFullYear(), weekEndDay.getMonth(), weekEndDay.getDate() - 6, 0, 0, 0, 0);
    const weekEnd = new Date(weekEndDay.getFullYear(), weekEndDay.getMonth(), weekEndDay.getDate(), 23, 59, 59, 999);

    // Selected month parsing
    let selY = new Date().getFullYear();
    let selM = new Date().getMonth() + 1;
    if (selectedMonth.value && selectedMonth.value.includes('-')) {
        const parts = selectedMonth.value.split('-');
        selY = parseInt(parts[0], 10);
        selM = parseInt(parts[1], 10);
    }

    let harian = { kg: 0, trx: 0, pendapatan: 0, dpMasuk: 0, piutang: 0, total: 0, batal: 0 };
    let mingguan = { kg: 0, trx: 0, pendapatan: 0, dpMasuk: 0, piutang: 0, total: 0, batal: 0 };
    let bulanan = { kg: 0, trx: 0, pendapatan: 0, dpMasuk: 0, piutang: 0, total: 0, batal: 0 };

    produksi.forEach(item => {
        if (!item) return;
        const txDate = parseTxDate(item['Waktu Masuk']);
        if (!txDate) return;

        const fin = getTxFinanceBreakdown(item);
        const kg = fin.isBatal ? 0 : getTransactionKg(item);

        // Harian (mengikuti selectedDailyDate)
        if (txDate.getFullYear() === dayY && txDate.getMonth() === dayM && txDate.getDate() === dayD) {
            if (fin.isBatal) {
                harian.batal += 1;
            } else {
                harian.kg += kg;
                harian.trx += 1;
                harian.pendapatan += fin.omzet;
                harian.dpMasuk += fin.dpMasuk;
                harian.piutang += fin.piutang;
                harian.total += fin.total;
            }
        }

        // Mingguan (7 hari berakhir pada selectedWeekEndDate)
        if (txDate >= weekStart && txDate <= weekEnd) {
            if (fin.isBatal) {
                mingguan.batal += 1;
            } else {
                mingguan.kg += kg;
                mingguan.trx += 1;
                mingguan.pendapatan += fin.omzet;
                mingguan.dpMasuk += fin.dpMasuk;
                mingguan.piutang += fin.piutang;
                mingguan.total += fin.total;
            }
        }

        // Bulanan (mengikuti selectedMonth)
        if (txDate.getFullYear() === selY && (txDate.getMonth() + 1) === selM) {
            if (fin.isBatal) {
                bulanan.batal += 1;
            } else {
                bulanan.kg += kg;
                bulanan.trx += 1;
                bulanan.pendapatan += fin.omzet;
                bulanan.dpMasuk += fin.dpMasuk;
                bulanan.piutang += fin.piutang;
                bulanan.total += fin.total;
            }
        }
    });

    const isTodayDaily = formatYmdLocal(selDay) === formatYmdLocal(new Date());
    const dailyDateStr = formatIdDateShort(selDay);
    const dailyLabel = isTodayDaily ? `Hari Ini (${dailyDateStr})` : dailyDateStr;
    const weekStartStr = formatIdDateShort(weekStart);
    const weekEndStr = formatIdDateShort(weekEndDay);
    const weekRangeStr = formatIdDateRangeShort(weekStart, weekEndDay);
    const monthLabel = formatIdMonthYear(selY, selM - 1);

    return {
        harian: {
            kg: Math.round(harian.kg * 10) / 10,
            trx: harian.trx,
            pendapatan: harian.pendapatan,
            dpMasuk: harian.dpMasuk,
            piutang: harian.piutang,
            total: harian.total,
            batal: harian.batal,
            periodLabel: dailyLabel
        },
        mingguan: {
            kg: Math.round(mingguan.kg * 10) / 10,
            trx: mingguan.trx,
            pendapatan: mingguan.pendapatan,
            dpMasuk: mingguan.dpMasuk,
            piutang: mingguan.piutang,
            total: mingguan.total,
            batal: mingguan.batal,
            startDateStr: weekStartStr,
            endDateStr: weekEndStr,
            periodLabel: `7 Hari (${weekRangeStr})`
        },
        bulanan: {
            kg: Math.round(bulanan.kg * 10) / 10,
            trx: bulanan.trx,
            pendapatan: bulanan.pendapatan,
            dpMasuk: bulanan.dpMasuk,
            piutang: bulanan.piutang,
            total: bulanan.total,
            batal: bulanan.batal,
            periodLabel: monthLabel
        }
    };
});

const kpiSummaryCards = computed(() => [
    { key: 'masuk', title: 'Pesanan', sub: dashboardStats.value.dateShort, val: dashboardStats.value.masuk, icon: 'ph-download-simple', cardCls: 'bg-info-50 border-info-200', titleCls: 'text-info-700', iconBg: 'bg-info-700' },
    { key: 'proses', title: 'Sedang Proses', sub: 'Aktif saat ini', val: dashboardStats.value.proses, icon: 'ph-spinner-gap animate-spin-slow', cardCls: 'bg-warning-50 border-warning-200', titleCls: 'text-warning-800', iconBg: 'bg-warning-800' },
    { key: 'selesai', title: 'Selesai / Diambil', sub: 'Pesanan termuat', val: dashboardStats.value.selesai, icon: 'ph-check-circle', cardCls: 'bg-success-50 border-success-200', titleCls: 'text-success-700', iconBg: 'bg-success-700' }
]);

const getFinanceColumns = (stats) => [
    { key: 'lunas', label: 'Lunas', desc: 'Pembayaran lunas', val: stats.pendapatan, dot: 'bg-success-600' },
    { key: 'dp', label: 'DP Masuk', desc: 'Uang muka diterima', val: stats.dpMasuk, dot: 'bg-info-600' },
    { key: 'piutang', label: 'Piutang', desc: 'Belum lunas / sisa DP', val: stats.piutang, dot: 'bg-warning-600' }
];

const reportCards = computed(() => [
    {
        id: 'harian',
        name: 'Harian',
        heroTitle: 'Total Masuk Periode',
        icon: 'ph-sun',
        stats: laporanKg.value.harian,
        inputType: 'date',
        inputValue: selectedDailyDate.value,
        inputTitle: 'Pilih tanggal harian'
    },
    {
        id: 'mingguan',
        name: 'Mingguan',
        heroTitle: 'Total Masuk Periode',
        icon: 'ph-calendar-check',
        stats: laporanKg.value.mingguan,
        inputType: 'date',
        inputValue: selectedWeekEndDate.value,
        inputTitle: 'Pilih tanggal akhir 7 hari'
    },
    {
        id: 'bulanan',
        name: 'Bulanan',
        heroTitle: 'Total Masuk Periode',
        icon: 'ph-chart-bar',
        stats: laporanKg.value.bulanan,
        inputType: 'month',
        inputValue: selectedMonth.value,
        inputTitle: 'Pilih Bulan untuk Analisa'
    }
]);

const onReportPeriodChange = (cardId, val) => {
    if (!val) return;
    if (cardId === 'harian') selectedDailyDate.value = val;
    else if (cardId === 'mingguan') selectedWeekEndDate.value = val;
    else if (cardId === 'bulanan') selectedMonth.value = val;
};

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
    <div class="p-3.5 sm:p-6 w-full h-full flex-1 flex flex-col overflow-y-auto min-h-0">
        <!-- 1. TOP OPERATIONAL KPI CARDS (3 KOLOM SIMETRIS DI SEMUA UKURAN) -->
        <div class="grid grid-cols-3 gap-2 sm:gap-4 mb-4 sm:mb-6 shrink-0">
            <div v-for="k in kpiSummaryCards" :key="k.key" :class="['rounded-2xl p-2.5 sm:p-4 border shadow-xs flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3.5', k.cardCls]">
                <div :class="['w-9 h-9 sm:w-11 sm:h-11 rounded-xl text-white flex items-center justify-center text-lg sm:text-xl shrink-0', k.iconBg]">
                    <i :class="['ph-fill', k.icon]"></i>
                </div>
                <div class="min-w-0">
                    <p :class="['text-[0.625rem] sm:text-[0.6875rem] font-extrabold uppercase tracking-wider truncate', k.titleCls]">{{ k.title }}</p>
                    <h3 class="text-lg sm:text-2xl font-black text-ink leading-tight num-tabular">{{ k.val }}</h3>
                    <p class="text-[0.5625rem] sm:text-[0.625rem] font-bold text-muted truncate num-tabular">{{ k.sub }}</p>
                </div>
            </div>
        </div>

        <!-- 2. HERO TOTAL NILAI ORDER + RINCIAN 3 KOLOM SIMETRIS (LUNAS, DP MASUK, PIUTANG) -->
        <div class="mb-5 sm:mb-7 shrink-0 space-y-2.5 sm:space-y-3">
            <!-- Hero Block Solid Brand -->
            <div class="rounded-2xl p-4 sm:p-6 bg-brand-700 border border-brand-800 shadow-sm text-white">
                <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-3">
                    <div class="flex items-center gap-3 min-w-0">
                        <div class="w-10 h-10 sm:w-11 sm:h-11 rounded-xl bg-brand-800 border border-brand-600 text-white flex items-center justify-center text-xl shrink-0">
                            <i class="ph-fill ph-wallet"></i>
                        </div>
                        <div class="min-w-0">
                            <span class="inline-block px-2.5 py-0.5 rounded-md bg-brand-800 border border-brand-600 text-[0.6875rem] font-extrabold uppercase tracking-wider text-brand-50 leading-snug num-tabular">
                                {{ dashboardStats.periodLabel }}
                            </span>
                            <h2 class="text-xs sm:text-sm font-extrabold text-brand-50 uppercase tracking-wider mt-1">Total Nilai Order Masuk</h2>
                        </div>
                    </div>
                    <div class="w-full sm:w-44 shrink-0">
                        <input
                            type="date"
                            v-model="selectedDailyDate"
                            class="w-full h-[44px] min-h-[44px] box-border px-3 rounded-xl bg-surface border border-brand-200 text-ink text-xs font-extrabold outline-none focus:ring-2 focus:ring-brand-200 cursor-pointer num-tabular block"
                            title="Pilih tanggal untuk ringkasan harian & hero"
                        />
                    </div>
                </div>
                <div class="text-2xl sm:text-4xl font-black text-white tracking-tight leading-tight num-tabular">
                    {{ formatRupiah(dashboardStats.total) }}
                </div>
                <p class="text-[0.6875rem] sm:text-xs font-semibold text-brand-50 mt-1">
                    Total = total keseluruhan yang masuk pada periode ini (Lunas + DP Masuk + Piutang, non-Batal)
                </p>
            </div>

            <!-- 3 Kartu Rincian Simetris (Lunas, DP Masuk, Piutang) -->
            <div class="grid grid-cols-3 gap-2 sm:gap-4">
                <div v-for="col in getFinanceColumns(dashboardStats)" :key="col.key" class="bg-surface border border-line rounded-2xl p-2.5 sm:p-4 shadow-xs flex flex-col justify-between min-w-0">
                    <div class="flex items-center gap-1.5 mb-1">
                        <span :class="['w-2.5 h-2.5 rounded-full shrink-0', col.dot]"></span>
                        <p class="text-[0.625rem] sm:text-xs font-extrabold uppercase tracking-wider text-muted truncate">{{ col.label }}</p>
                    </div>
                    <p class="text-xs sm:text-lg font-black text-ink truncate num-tabular">{{ formatRupiah(col.val) }}</p>
                    <p class="text-[0.5625rem] sm:text-[0.625rem] font-semibold text-muted truncate mt-0.5">{{ col.desc }}</p>
                </div>
            </div>

            <!-- Catatan kecil Dibatalkan (bukan kartu utama) -->
            <div class="px-3 py-1.5 rounded-xl bg-danger-50 border border-danger-200 text-danger-700 text-[0.6875rem] sm:text-xs font-semibold flex flex-wrap items-center justify-between gap-2 num-tabular">
                <span class="flex items-center gap-1.5">
                    <i class="ph-bold ph-prohibit text-sm shrink-0"></i>
                    Dibatalkan ({{ dashboardStats.dateShort }}): <strong class="font-black">{{ dashboardStats.batal }} pesanan</strong>
                </span>
                <span class="text-muted font-medium">Total batal: {{ dashboardStats.batalTotal }} • Dikecualikan dari Total & rincian</span>
            </div>
        </div>

        <!-- INDIKATOR KELENGKAPAN PERIODE / ANTREAN -->
        <div v-if="store.isLoadingPeriodCoverage || store.pendingSyncCount > 0 || store.periodCoverageNotice" class="mb-5 px-4 py-2.5 rounded-2xl bg-warning-50 border border-warning-200 text-warning-800 flex flex-wrap items-center justify-between gap-2 text-xs font-bold shrink-0">
            <div class="flex items-center gap-2 min-w-0">
                <i v-if="store.isLoadingPeriodCoverage" class="ph-bold ph-spinner animate-spin text-brand-700 text-base shrink-0"></i>
                <i v-else class="ph-bold ph-info text-warning-800 text-base shrink-0"></i>
                <span class="truncate num-tabular">
                    <template v-if="store.isLoadingPeriodCoverage">Melengkapi seluruh transaksi pada periode terpilih...</template>
                    <template v-else-if="store.pendingSyncCount > 0">{{ store.pendingSyncCount }} transaksi lokal menunggu sinkronisasi ke server</template>
                    <template v-else>{{ store.periodCoverageNotice }}</template>
                </span>
            </div>
            <button v-if="store.pendingSyncCount > 0 && !store.isLoadingPeriodCoverage" @click="store.flushSyncQueue(true)" :disabled="store.isFlushingSyncQueue" class="min-h-[44px] px-3.5 py-2 rounded-xl bg-warning-800 hover:bg-warning-700 text-white font-bold text-xs shrink-0 active:scale-[0.98] transition-[background-color,transform] duration-150 disabled:opacity-60">
                {{ store.isFlushingSyncQueue ? 'Menyinkronkan...' : 'Sinkronkan sekarang' }}
            </button>
        </div>

        <!-- 3. LAPORAN LAUNDRY MASUK (KG) & PENDAPATAN (HARIAN / MINGGUAN / BULANAN DENGAN PILIHAN WAKTU) -->
        <div class="mb-5 sm:mb-7 shrink-0">
            <div class="flex flex-col sm:flex-row justify-between sm:items-end gap-1.5 sm:gap-2 mb-3 sm:mb-4">
                <div>
                    <h2 class="text-base sm:text-xl font-black text-ink flex items-center gap-2 sm:gap-2.5">
                        <span class="w-2 h-6 bg-brand-600 rounded-full inline-block"></span>
                        Laporan Beban Masuk (KG) & Omzet Pendapatan
                    </h2>
                    <p class="text-[0.6875rem] sm:text-xs font-semibold text-muted mt-0.5 sm:mt-1 ml-4">Atur tanggal Harian, tanggal akhir 7 Hari, atau Bulan — Total mencakup seluruh nilai order non-Batal</p>
                </div>
            </div>

            <div class="grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-5">
                <div v-for="card in reportCards" :key="card.id" class="ui-card overflow-hidden flex flex-col justify-between">
                    <div>
                        <div class="p-4 border-b border-line bg-surface-subtle flex flex-col gap-3">
                            <div class="flex items-center gap-2.5 min-h-[44px] md:min-h-[52px]">
                                <div class="w-10 h-10 rounded-xl bg-brand-700 text-white flex items-center justify-center text-xl shrink-0">
                                    <i :class="['ph-bold', card.icon]"></i>
                                </div>
                                <div class="min-w-0 flex-1">
                                    <span class="text-[0.625rem] font-black uppercase tracking-wider text-brand-700 block leading-tight">{{ card.name }}</span>
                                    <h4 class="text-xs sm:text-sm md:text-xs xl:text-sm font-extrabold text-ink leading-snug num-tabular">{{ card.stats.periodLabel }}</h4>
                                </div>
                            </div>
                            <input
                                :type="card.inputType"
                                :value="card.inputValue"
                                @input="onReportPeriodChange(card.id, $event.target.value)"
                                class="w-full h-[44px] min-h-[44px] box-border bg-surface text-ink text-xs font-extrabold px-3 rounded-xl border border-line focus:border-brand-500 focus:ring-2 focus:ring-brand-100 outline-none cursor-pointer num-tabular block"
                                :title="card.inputTitle"
                            />
                        </div>

                        <div class="p-4 space-y-3">
                            <div class="report-metric bg-brand-50 border-brand-200">
                                <div>
                                    <p class="text-[0.6875rem] font-extrabold uppercase tracking-wider mb-0.5 text-brand-700">Beban Masuk • {{ card.stats.trx }} Order</p>
                                    <div class="flex items-baseline gap-1.5">
                                        <span class="text-2xl font-black text-ink tracking-tight leading-none num-tabular">{{ card.stats.kg }}</span>
                                        <span class="text-xs font-black uppercase bg-surface px-1.5 py-0.5 rounded border border-brand-200 text-brand-700">KG</span>
                                    </div>
                                </div>
                                <div class="w-10 h-10 rounded-xl bg-surface border border-brand-200 flex items-center justify-center text-xl shrink-0 text-brand-700">
                                    <i class="ph-fill ph-scales"></i>
                                </div>
                            </div>

                            <div class="rounded-xl p-3.5 sm:p-4 border border-brand-800 bg-brand-700 text-white">
                                <p class="text-[0.6875rem] font-extrabold uppercase tracking-wider text-brand-50">{{ card.heroTitle }}</p>
                                <div class="text-xl sm:text-2xl font-black text-white truncate tracking-tight leading-tight num-tabular">
                                    {{ formatRupiah(card.stats.total) }}
                                </div>
                                <p class="text-[0.625rem] font-semibold mt-0.5 text-brand-50">Total keseluruhan yang masuk (Lunas + DP + Piutang)</p>
                            </div>

                            <div class="grid grid-cols-3 gap-1.5">
                                <div v-for="col in getFinanceColumns(card.stats)" :key="card.id + col.key" class="bg-surface-subtle border border-line rounded-xl p-2 min-w-0">
                                    <div class="flex items-center gap-1 min-w-0">
                                        <span :class="['w-2 h-2 rounded-full shrink-0', col.dot]"></span>
                                        <p class="text-[0.625rem] font-extrabold uppercase text-muted truncate">{{ col.label }}</p>
                                    </div>
                                    <p class="text-[0.6875rem] sm:text-xs font-black text-ink truncate num-tabular mt-0.5">{{ formatRupiah(col.val) }}</p>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div v-if="card.stats.batal > 0" class="px-4 py-2 bg-danger-50 border-t border-danger-200 text-[0.6875rem] font-bold text-danger-700 num-tabular">
                        Batal: {{ card.stats.batal }} pesanan (dikecualikan)
                    </div>
                </div>
            </div>
        </div>

        <!-- RECENT TRANSACTIONS TABLE WITH KG EXPIRED VALUE -->
        <div class="bg-surface rounded-2xl shadow-sm border border-line flex flex-col flex-1 overflow-hidden min-h-[350px] shrink-0">
            <div class="p-4 sm:p-5 border-b border-brand-200 flex justify-between items-center bg-brand-50 z-10 shrink-0">
                <div class="flex items-center gap-3">
                    <div class="w-10 h-10 rounded-xl bg-brand-700 text-white flex items-center justify-center text-lg font-bold">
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
