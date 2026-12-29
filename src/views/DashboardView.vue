<script setup>
import { ref, computed, watch, onMounted } from 'vue';
import { useAppStore, parseWaktuMasukDate } from '../stores/useAppStore';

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
const reportPeriod = ref('harian'); // 'harian' | 'mingguan' | 'bulanan'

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
    let masuk = 0, proses = 0, selesai = 0;
    const produksi = store.appData.produksi || [];
    
    const selDay = parseYmdLocal(selectedDailyDate.value);
    const selY = selDay.getFullYear();
    const selM = selDay.getMonth();
    const selD = selDay.getDate();

    produksi.forEach(item => {
        if (!item) return;
        const status = store.normalizeTxStatus(item['Status']);
        if (status === 'Batal') return;

        if (status === 'Proses') {
            proses++;
        } else if (status === 'Selesai' || status === 'Diambil') {
            selesai++;
        }

        const txDate = parseTxDate(item['Waktu Masuk']);
        const isSelectedDay = Boolean(txDate && txDate.getFullYear() === selY && txDate.getMonth() === selM && txDate.getDate() === selD);
        if (isSelectedDay) {
            masuk++;
        }
    });

    const dateShort = formatIdDateShort(selDay);
    return { masuk, proses, selesai, dateShort };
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
    { key: 'masuk', title: 'Pesanan', sub: dashboardStats.value.dateShort, val: dashboardStats.value.masuk, icon: 'ph-download-simple', cardCls: 'bg-brand-50 border-brand-200', titleCls: 'text-brand-700', iconBg: 'bg-tosca-glass' },
    { key: 'proses', title: 'Sedang Proses', sub: 'Aktif saat ini', val: dashboardStats.value.proses, icon: 'ph-spinner-gap', cardCls: 'bg-warning-50 border-warning-200', titleCls: 'text-warning-800', iconBg: 'bg-warning-800' },
    { key: 'selesai', title: 'Selesai / Diambil', sub: 'Pesanan termuat', val: dashboardStats.value.selesai, icon: 'ph-check-circle', cardCls: 'bg-success-50 border-success-200', titleCls: 'text-success-700', iconBg: 'bg-success-700' }
]);

const getFinanceColumns = (stats) => [
    { key: 'lunas', label: 'Lunas', desc: 'Pembayaran lunas', val: stats.pendapatan, dot: 'bg-success-600', cardCls: 'bg-success-50 border-success-200' },
    { key: 'dp', label: 'DP Masuk', desc: 'Uang muka diterima', val: stats.dpMasuk, dot: 'bg-warning-500', cardCls: 'bg-warning-50 border-warning-200' },
    { key: 'piutang', label: 'Piutang', desc: 'Belum lunas / sisa DP', val: stats.piutang, dot: 'bg-orange-500', cardCls: 'bg-orange-50 border-orange-200' }
];

const REPORT_PERIOD_OPTIONS = [
    { id: 'harian', name: 'Harian', icon: 'ph-sun', inputType: 'date', inputLabel: 'Pilih Tanggal', inputTitle: 'Pilih tanggal harian' },
    { id: 'mingguan', name: 'Mingguan', icon: 'ph-calendar-check', inputType: 'date', inputLabel: 'Akhir Periode 7 Hari', inputTitle: 'Pilih tanggal akhir 7 hari' },
    { id: 'bulanan', name: 'Bulanan', icon: 'ph-chart-bar', inputType: 'month', inputLabel: 'Pilih Bulan', inputTitle: 'Pilih bulan untuk analisa' }
];

const activeReportCard = computed(() => {
    const opt = REPORT_PERIOD_OPTIONS.find(o => o.id === reportPeriod.value) || REPORT_PERIOD_OPTIONS[0];
    const inputValue = opt.id === 'harian'
        ? selectedDailyDate.value
        : (opt.id === 'mingguan' ? selectedWeekEndDate.value : selectedMonth.value);
    return {
        ...opt,
        heroTitle: 'Total Masuk Periode',
        stats: laporanKg.value[opt.id] || laporanKg.value.harian,
        inputValue
    };
});

const onReportPeriodChange = (cardId, val) => {
    if (!val) return;
    if (cardId === 'harian') selectedDailyDate.value = val;
    else if (cardId === 'mingguan') selectedWeekEndDate.value = val;
    else if (cardId === 'bulanan') selectedMonth.value = val;
};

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
</script>

<template>
    <div class="p-3.5 sm:p-6 w-full h-full flex-1 flex flex-col overflow-y-auto overflow-x-hidden scroll-container min-h-0">
        <!-- 1. TOP OPERATIONAL KPI CARDS (3 KOLOM SIMETRIS DI SEMUA UKURAN) -->
        <div id="dashboard-kpi-grid" class="grid grid-cols-3 gap-2 sm:gap-4 mb-4 sm:mb-6 shrink-0">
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

        <!-- 2. SATU KARTU LAPORAN BEBAN MASUK & OMZET PENDAPATAN (HARIAN / MINGGUAN / BULANAN) -->
        <div id="dashboard-report-section" class="pb-4 shrink-0">
            <div class="flex flex-col sm:flex-row justify-between sm:items-end gap-1.5 sm:gap-2 mb-3 sm:mb-4">
                <div>
                    <h2 class="text-base sm:text-xl font-black text-ink flex items-center gap-2 sm:gap-2.5">
                        <span class="w-2 h-6 bg-tosca-glass rounded-full inline-block"></span>
                        Laporan Beban Masuk (KG) & Omzet Pendapatan
                    </h2>
                    <p class="text-[0.6875rem] sm:text-xs font-semibold text-muted mt-0.5 sm:mt-1 ml-4">Pilih periode Harian, Mingguan (7 hari), atau Bulanan — Total mencakup seluruh nilai order non-Batal</p>
                </div>
            </div>

            <div id="single-report-card" class="ui-card cv-card overflow-hidden flex flex-col justify-between">
                <div>
                    <div class="p-4 sm:p-5 border-b border-line bg-surface-subtle flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                        <div class="flex items-center gap-3 min-w-0">
                            <div class="w-10 h-10 sm:w-11 sm:h-11 rounded-xl bg-tosca-glass text-white flex items-center justify-center text-xl shrink-0">
                                <i :class="['ph-bold', activeReportCard.icon]"></i>
                            </div>
                            <div class="min-w-0 flex-1 space-y-1">
                                <div class="flex items-center gap-2 flex-wrap">
                                    <select
                                        id="select-report-period"
                                        v-model="reportPeriod"
                                        aria-label="Pilih periode laporan"
                                        class="min-h-[44px] h-[44px] pl-3 pr-8 py-2 rounded-xl bg-brand-50 border border-brand-200 text-xs font-black uppercase tracking-wider text-brand-700 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100 cursor-pointer appearance-none bg-[url('data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIGZpbGw9Im5vbmUiIHZpZXdCb3g9IjAgMCAyNCAyNCIgc3Ryb2tlPSIjMDc4NTc4Ij48cGF0aCBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIHN0cm9rZS13aWR0aD0iMi41IiBkPSJNMTkgOWwtNyA3LTctNyIvPjwvc3ZnPg==')] bg-[length:14px_14px] bg-[right_9px_center] bg-no-repeat"
                                    >
                                        <option v-for="opt in REPORT_PERIOD_OPTIONS" :key="opt.id" :value="opt.id">{{ opt.name }}</option>
                                    </select>
                                    <span v-if="activeReportCard.id === 'mingguan'" id="report-period-badge" class="text-[0.625rem] font-bold text-brand-700 bg-surface border border-brand-200 px-2 py-0.5 rounded-md">Periode 7 Hari</span>
                                </div>
                                <h4 id="report-period-label" class="text-xs sm:text-sm font-extrabold text-ink leading-snug num-tabular">{{ activeReportCard.stats.periodLabel }}</h4>
                            </div>
                        </div>
                        <div class="w-full md:w-64 shrink-0">
                            <label for="input-report-period-value" class="block text-[0.625rem] font-extrabold uppercase tracking-wider text-muted mb-1">{{ activeReportCard.inputLabel }}</label>
                            <input
                                id="input-report-period-value"
                                :type="activeReportCard.inputType"
                                :value="activeReportCard.inputValue"
                                @input="onReportPeriodChange(activeReportCard.id, $event.target.value)"
                                class="w-full h-[44px] min-h-[44px] box-border bg-surface text-ink text-xs font-extrabold px-3 rounded-xl border border-line focus:border-brand-500 focus:ring-2 focus:ring-brand-100 outline-none cursor-pointer num-tabular block"
                                :title="activeReportCard.inputTitle"
                            />
                        </div>
                    </div>

                    <div class="p-4 sm:p-5 space-y-3.5">
                        <div class="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                            <div id="report-total-box" class="rounded-xl p-4 sm:p-5 bg-tosca-glass text-white flex flex-col justify-between">
                                <div>
                                    <p class="text-[0.6875rem] font-extrabold uppercase tracking-wider text-white/90">{{ activeReportCard.heroTitle }}</p>
                                    <div id="report-total-amount" class="text-2xl sm:text-3xl font-black text-white truncate tracking-tight leading-tight num-tabular mt-1">
                                        {{ formatRupiah(activeReportCard.stats.total) }}
                                    </div>
                                </div>
                                <p class="text-[0.625rem] sm:text-[0.6875rem] font-semibold mt-2 text-white/85">Total keseluruhan yang masuk pada periode ini (Lunas + DP + Piutang, non-Batal)</p>
                            </div>

                            <div class="report-metric bg-brand-50 border-brand-200">
                                <div>
                                    <p class="text-[0.6875rem] font-extrabold uppercase tracking-wider mb-1 text-brand-700">Beban Masuk • {{ activeReportCard.stats.trx }} Order</p>
                                    <div class="flex items-baseline gap-1.5">
                                        <span id="report-total-kg" class="text-2xl sm:text-3xl font-black text-ink tracking-tight leading-none num-tabular">{{ activeReportCard.stats.kg }}</span>
                                        <span id="report-kg-pill" class="text-xs font-black uppercase bg-surface px-1.5 py-0.5 rounded border border-brand-200 text-brand-700">KG</span>
                                    </div>
                                    <p class="text-[0.625rem] font-semibold text-muted mt-1.5">Akumulasi berat kiloan aktif pada periode terpilih</p>
                                </div>
                                <div class="w-11 h-11 rounded-xl bg-surface border border-brand-200 flex items-center justify-center text-xl shrink-0 text-brand-700">
                                    <i class="ph-fill ph-scales"></i>
                                </div>
                            </div>
                        </div>

                        <div class="grid grid-cols-3 gap-2 sm:gap-3.5">
                            <div v-for="col in getFinanceColumns(activeReportCard.stats)" :key="activeReportCard.id + col.key" :class="['border rounded-xl p-2.5 sm:p-3.5 min-w-0', col.cardCls]">
                                <div class="flex items-center gap-1.5 min-w-0">
                                    <span :class="['w-2 h-2 rounded-full shrink-0', col.dot]"></span>
                                    <p class="text-[0.625rem] sm:text-xs font-extrabold uppercase text-ink-body truncate">{{ col.label }}</p>
                                </div>
                                <p class="text-xs sm:text-base font-black text-ink truncate num-tabular mt-1">{{ formatRupiah(col.val) }}</p>
                                <p class="hidden sm:block text-[0.625rem] font-medium text-muted truncate mt-0.5">{{ col.desc }}</p>
                            </div>
                        </div>
                    </div>
                </div>

                <div v-if="activeReportCard.stats.batal > 0" class="px-4 sm:px-5 py-2.5 bg-danger-50 border-t border-danger-200 text-[0.6875rem] font-bold text-danger-700 num-tabular">
                    Batal: {{ activeReportCard.stats.batal }} pesanan (dikecualikan dari Total & rincian)
                </div>
            </div>
        </div>
    </div>
</template>
