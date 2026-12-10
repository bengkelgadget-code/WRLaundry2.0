<script setup>
import { ref, computed, watch, nextTick } from 'vue';
import { useAppStore } from '../stores/useAppStore';
import { Capacitor } from '@capacitor/core';
import { Share } from '@capacitor/share';
import { Filesystem, Directory } from '@capacitor/filesystem';
import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';

const props = defineProps({
    isOpen: { type: Boolean, default: false },
    customerId: { type: String, default: null }
});

const emit = defineEmits(['close', 'view-transaction']);
const store = useAppStore();

const filterType = ref('all');
const filterMonth = ref('');
const filterDate = ref('');
const filterPayment = ref('all');
const isExporting = ref(false);

const customer = computed(() => {
    if (!props.customerId) return null;
    let cust = store.appData.pelanggan?.find(c => String(c.ID) === String(props.customerId));
    if (!cust) {
        let prodCust = store.appData.produksi?.find(t => String(t['ID Pelanggan']) === String(props.customerId));
        if (prodCust) {
            cust = { ID: props.customerId, 'Nama Pelanggan': prodCust['Nama Pelanggan'], 'No Telpon': '' };
        }
    }
    return cust;
});

const customerName = computed(() => customer.value ? customer.value['Nama Pelanggan'] : '');
const customerPhone = computed(() => customer.value ? customer.value['No Telpon'] : '');

// Set default dates if needed
watch(filterType, (newVal) => {
    if (newVal === 'month' && !filterMonth.value) {
        const d = new Date();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        filterMonth.value = `${d.getFullYear()}-${m}`;
    } else if (newVal === 'date' && !filterDate.value) {
        const d = new Date();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const dy = String(d.getDate()).padStart(2, '0');
        filterDate.value = `${d.getFullYear()}-${m}-${dy}`;
    }
});

const txData = computed(() => {
    if (!props.customerId) return [];
    return store.appData.produksi?.filter(tx => String(tx['ID Pelanggan']) === String(props.customerId)) || [];
});

const filteredTransactions = computed(() => {
    return txData.value.filter(tx => {
        // Filter Waktu / Tanggal
        if (filterType.value === 'month' && filterMonth.value) {
            const wktMasuk = tx['Waktu Masuk'] ? String(tx['Waktu Masuk']) : '';
            const fParts = filterMonth.value.split('-');
            if (fParts.length === 2) {
                const formatSlash = `/${fParts[1]}/${fParts[0]}`;
                const formatDash = `-${fParts[1]}-${fParts[0]}`;
                const matchMonth = wktMasuk.includes(formatSlash) || wktMasuk.includes(formatDash) || wktMasuk.includes(filterMonth.value);
                if (!matchMonth) return false;
            }
        } else if (filterType.value === 'date' && filterDate.value) {
            const wktMasuk = tx['Waktu Masuk'] ? String(tx['Waktu Masuk']) : '';
            const fParts = filterDate.value.split('-');
            if (fParts.length === 3) {
                const formatSlash = `${fParts[2]}/${fParts[1]}/${fParts[0]}`;
                const formatDash = `${fParts[2]}-${fParts[1]}-${fParts[0]}`;
                const matchDate = wktMasuk.includes(formatSlash) || wktMasuk.includes(formatDash) || wktMasuk.includes(filterDate.value);
                if (!matchDate) return false;
            }
        }

        // Filter Keterangan Bayar
        if (filterPayment.value !== 'all') {
            const rawBayar = (tx['Pembayaran'] || '').trim();
            const statusBayar = rawBayar || 'Belum Lunas';
            if (statusBayar.toLowerCase() !== filterPayment.value.toLowerCase()) {
                return false;
            }
        }

        return true;
    });
});

const totals = computed(() => {
    let kg = 0;
    let pcs = 0;
    let rp = 0;
    
    filteredTransactions.value.forEach(tx => {
        rp += Number(tx['Total Harga']) || 0;
        let items = [];
        try { 
            const parsed = JSON.parse(tx['Detail Layanan JSON'] || '{}'); 
            items = Array.isArray(parsed) ? parsed : (parsed.items || []); 
        } catch(e) {}
        
        items.forEach(item => {
            if (item.satuan === 'Kg') kg += Number(item.qty) || 0;
            else if (item.satuan === 'Pcs') pcs += Number(item.qty) || 0;
        });
    });
    
    return {
        kg: Math.round(kg * 100) / 100,
        pcs,
        rp
    };
});

const closeModal = () => {
    emit('close');
};

const viewTx = (tx) => {
    emit('view-transaction', tx);
};

// HELPER LOGIC FOR EXPORT
const formatRupiah = (angka) => {
    return new Intl.NumberFormat('id-ID').format(angka || 0);
};

const showToast = (msg) => {
    alert(msg); // fallback toast
};

const exportHistory = async (type) => {
    if (filteredTransactions.value.length === 0) {
        showToast("Tidak ada data transaksi untuk diexport");
        return;
    }

    isExporting.value = true;
    
    try {
        // Tunggu komponen dirender
        await nextTick();

        const container = document.getElementById('report-export-container');
        if (!container) throw new Error("Render container not found");
        
        // Setup hidden container style for rendering
        container.style.display = 'block';
        
        const canvas = await html2canvas(container, { scale: 2, useCORS: true, backgroundColor: '#ffffff' });
        
        // Hide again
        container.style.display = 'none';

        const imgData = canvas.toDataURL('image/jpeg', 0.85);

        if (type === 'wa') {
            const fileName = 'Laporan_' + customerName.value.replace(/ /g, '_') + '.jpg';
            let phone = customerPhone.value || '';
            phone = phone.replace(/\D/g, ''); 
            if (phone.startsWith('0')) phone = '62' + phone.substring(1);
            
            let waMsg = `Halo *${customerName.value}*,\nBerikut adalah lampiran laporan/rekap transaksi Anda. Mohon konfirmasi laporan yang telah kami bagikan ya. Terima kasih! 🙏`;
            if (filterPayment.value === 'Belum Lunas') {
                waMsg = `Halo *${customerName.value}*,\nBerikut adalah lampiran rincian tagihan transaksi yang *Belum Lunas* (Total: Rp ${formatRupiah(totals.value.rp)}). Mohon konfirmasinya ya. Terima kasih! 🙏`;
            }
            
            // 1. PRIORITAS UTAMA: JIKA DI DALAM APLIKASI ANDROID / IOS (CAPACITOR NATIVE)
            if (Capacitor.isNativePlatform()) {
                try {
                    const base64Data = imgData.split(',')[1];
                    const savedFile = await Filesystem.writeFile({
                        path: fileName,
                        data: base64Data,
                        directory: Directory.Cache
                    });
                    await Share.share({
                        title: 'Laporan Transaksi - ' + customerName.value,
                        text: waMsg,
                        url: savedFile.uri,
                        dialogTitle: 'Bagikan Laporan'
                    });
                    showToast("Laporan berhasil dibagikan!");
                    return;
                } catch (err) {
                    console.error('Capacitor Share Error:', err);
                    if (err.message && (err.message.includes('cancel') || err.message.includes('dismiss'))) {
                        return;
                    }
                }
            }

            // 2. PRIORITAS KEDUA: WEB BROWSER DI HP (WEB SHARE API WITH FILES)
            const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85));
            const file = new File([blob], fileName, { type: 'image/jpeg' });

            if (navigator.share) {
                try {
                    await navigator.share({
                        title: 'Laporan Transaksi - ' + customerName.value,
                        text: waMsg,
                        files: [file]
                    });
                    showToast("Laporan berhasil dibagikan!");
                    return;
                } catch (err) {
                    console.log('Web Share canceled/failed:', err);
                    if (err.name === 'AbortError') {
                        return;
                    }
                }
            }

            // 3. FALLBACK: DESKTOP PC OR BROWSERS WITHOUT SHARE MENU
            const a = document.createElement('a');
            a.href = imgData;
            a.download = fileName;
            a.click();
            
            const waUrl = `https://wa.me/${phone}?text=${encodeURIComponent(waMsg)}`;
            showToast("File JPG diunduh ke perangkat. Silakan lampirkan file ke WhatsApp Anda.");
            setTimeout(() => window.open(waUrl, '_blank'), 500);

        } else if (type === 'pdf') {
            const fileName = 'Laporan_' + customerName.value.replace(/ /g, '_') + '.pdf';
            const pdf = new jsPDF('p', 'mm', 'a4');
            const pdfWidth = pdf.internal.pageSize.getWidth();
            const pdfHeight = (canvas.height * pdfWidth) / canvas.width;
            
            pdf.addImage(imgData, 'JPEG', 0, 0, pdfWidth, pdfHeight);

            if (Capacitor.isNativePlatform()) {
                try {
                    const base64Data = pdf.output('datauristring').split(',')[1];
                    const savedFile = await Filesystem.writeFile({
                        path: fileName,
                        data: base64Data,
                        directory: Directory.Cache
                    });
                    await Share.share({
                        title: 'Laporan Transaksi PDF - ' + customerName.value,
                        text: `Laporan transaksi ${customerName.value}`,
                        url: savedFile.uri,
                        dialogTitle: 'Bagikan Laporan PDF'
                    });
                    showToast("PDF berhasil dibagikan!");
                    return;
                } catch (err) {
                    console.error('Capacitor PDF Share Error:', err);
                    if (err.message && (err.message.includes('cancel') || err.message.includes('dismiss'))) {
                        return;
                    }
                }
            }

            pdf.save(fileName);
            showToast("PDF berhasil diunduh!");
        }

    } catch (e) {
        showToast("Gagal memproses laporan: " + e.message);
        console.error(e);
    } finally {
        isExporting.value = false;
    }
};

const resolveLayananName = (nama) => {
    return (nama || '').replace(/\+/g, ', ');
};

</script>

<template>
    <Teleport to="body">
        <Transition name="modal-fade">
        <div v-if="isOpen" class="fixed inset-0 z-[9999] flex items-center justify-center p-2 sm:p-4">
            <!-- Backdrop -->
            <div class="absolute inset-0 bg-ink/60" @click="closeModal"></div>
            
            <!-- Modal Container -->
            <div class="modal-panel relative bg-surface w-full max-w-2xl max-h-[95vh] sm:h-[85vh] rounded-2xl shadow-md flex flex-col overflow-hidden border border-line">
                
                <!-- Header -->
                <div class="px-5 py-4 sm:px-6 sm:py-4 border-b border-brand-200 flex justify-between items-center bg-brand-50 z-20 shrink-0">
                    <h3 class="text-lg font-black text-ink tracking-tight flex items-center truncate gap-2.5">
                        <span class="w-9 h-9 rounded-xl bg-brand-700 text-white flex items-center justify-center text-base shrink-0"><i class="ph-bold ph-clock-counter-clockwise"></i></span>
                        <span class="truncate">History: <span class="text-brand-700">{{ customerName }}</span></span>
                    </h3>
                    <button type="button" @click="closeModal" class="w-11 h-11 bg-surface border border-line text-muted rounded-full flex items-center justify-center hover:bg-danger-50 hover:text-danger-700 active:scale-[0.98] transition-[background-color,color,transform] duration-150 shrink-0">
                        <i class="ph-bold ph-x text-lg"></i>
                    </button>
                </div>

                <!-- Toolbar Filters -->
                <div class="bg-surface px-5 py-3.5 border-b border-line shrink-0 flex flex-row flex-wrap gap-2 items-center justify-between">
                    <div class="flex flex-wrap gap-2 items-center">
                        <select v-model="filterType" class="min-h-[44px] px-3 py-2 rounded-xl bg-surface-subtle border border-line text-xs font-bold text-ink-body outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100 cursor-pointer">
                            <option value="all">Semua</option>
                            <option value="month">Per Bulan</option>
                            <option value="date">Tanggal</option>
                        </select>
                        <input v-if="filterType === 'month'" type="month" v-model="filterMonth" class="min-h-[44px] px-3 py-2 rounded-xl bg-surface-subtle border border-line text-xs font-bold text-ink-body outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100 fade-in">
                        <input v-if="filterType === 'date'" type="date" v-model="filterDate" class="min-h-[44px] px-3 py-2 rounded-xl bg-surface-subtle border border-line text-xs font-bold text-ink-body outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100 fade-in">
                        
                        <select v-model="filterPayment" class="min-h-[44px] px-3 py-2 rounded-xl bg-surface-subtle border border-line text-xs font-bold text-ink-body outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100 cursor-pointer" :class="filterPayment !== 'all' ? 'border-brand-500 bg-brand-50 text-brand-700' : ''">
                            <option value="all">Semua Bayar</option>
                            <option value="Belum Lunas">Belum Lunas</option>
                            <option value="Lunas">Lunas</option>
                            <option value="DP">DP</option>
                            <option value="Potong Kuota">Potong Kuota</option>
                        </select>
                    </div>

                    <div class="flex gap-2 shrink-0">
                        <button type="button" @click="exportHistory('pdf')" :disabled="isExporting" class="min-h-[44px] flex items-center justify-center bg-surface text-danger-700 border border-danger-200 shadow-xs hover:bg-danger-50 rounded-xl px-4 py-2 text-xs font-black transition-[background-color,transform] duration-150 active:scale-[0.98] disabled:opacity-50">
                            <i v-if="isExporting" class="ph-bold ph-spinner animate-spin text-sm mr-1.5"></i>
                            <i v-else class="ph-bold ph-file-pdf text-sm mr-1.5"></i> PDF
                        </button>
                        <button type="button" @click="exportHistory('wa')" :disabled="isExporting" class="min-h-[44px] flex items-center justify-center bg-success-700 text-white shadow-xs hover:bg-success-800 rounded-xl px-4 py-2 text-xs font-black transition-[background-color,transform] duration-150 active:scale-[0.98] disabled:opacity-50">
                            <i v-if="isExporting" class="ph-bold ph-spinner animate-spin text-sm mr-1.5"></i>
                            <i v-else class="ph-bold ph-whatsapp-logo text-sm mr-1.5"></i> WA
                        </button>
                    </div>
                </div>
                
                <!-- List Transactions -->
                <div class="overflow-y-auto flex-1 p-4 sm:p-5 bg-surface-subtle w-full relative space-y-3">
                    <div v-if="filteredTransactions.length === 0" class="flex flex-col items-center justify-center py-12 h-full">
                        <i class="ph-duotone ph-receipt text-6xl mb-3 text-muted"></i>
                        <p class="text-sm font-bold text-muted">Tidak ada transaksi ditemukan.</p>
                    </div>
                    
                    <div v-for="tx in filteredTransactions" :key="tx.ID" @click="viewTx(tx)" class="bg-surface p-4 border border-line rounded-2xl cursor-pointer hover:bg-surface-muted hover:border-brand-300 transition-[background-color,border-color,transform] duration-150 shadow-xs active:scale-[0.98] group">
                        <div class="flex justify-between items-center mb-2">
                            <span class="text-[0.6875rem] font-bold text-muted font-mono tracking-widest num-tabular">{{ tx['No Nota'] || tx.ID }}</span>
                            <span class="text-[0.6875rem] font-bold text-muted group-hover:text-brand-700 transition-colors duration-150 flex items-center num-tabular">
                                <i class="ph-bold ph-calendar-blank mr-1"></i> {{ (tx['Waktu Masuk'] || '-').split(' ')[0] }}
                            </span>
                        </div>
                        <div class="flex justify-between items-start mb-3">
                            <p class="text-xs font-bold text-ink-body leading-snug w-2/3 pr-2">{{ resolveLayananName(tx['Layanan']) }}</p>
                            <p class="text-sm font-black text-ink w-1/3 text-right shrink-0 num-tabular">Rp {{ formatRupiah(tx['Total Harga']) }}</p>
                        </div>
                        <div class="flex justify-between items-center">
                            <div class="flex gap-2 items-center">
                                <!-- Pembayaran Badge -->
                                <span class="badge-chip text-[0.625rem]" 
                                      :class="{
                                          'badge-success': tx['Pembayaran'] === 'Lunas',
                                          'badge-warning': tx['Pembayaran'] === 'DP',
                                          'badge-brand': tx['Pembayaran'] === 'Potong Kuota',
                                          'badge-danger': !['Lunas','DP','Potong Kuota'].includes(tx['Pembayaran'])
                                      }">
                                    {{ tx['Pembayaran'] || 'Belum Lunas' }}
                                </span>
                                <!-- Status Badge -->
                                <span class="badge-chip text-[0.625rem]"
                                      :class="{
                                          'badge-warning': tx.Status === 'Proses',
                                          'badge-success': tx.Status === 'Selesai',
                                          'badge-danger': tx.Status === 'Batal',
                                          'badge-info': !['Proses','Selesai','Batal'].includes(tx.Status)
                                      }">
                                    {{ tx.Status }}
                                </span>
                            </div>
                            <i class="ph-bold ph-caret-right text-muted group-hover:text-brand-700 transition-colors duration-150"></i>
                        </div>
                    </div>
                </div>

                <!-- Footer Stats -->
                <div class="p-4 sm:p-5 bg-surface border-t border-line shrink-0 grid grid-cols-3 gap-2 sm:gap-3">
                    <div class="bg-surface-subtle rounded-xl p-2.5 sm:p-3 border border-line text-center">
                        <p class="text-[0.625rem] font-extrabold text-muted uppercase tracking-widest mb-1 truncate">Berat Kiloan</p>
                        <p class="text-sm sm:text-base font-black text-ink num-tabular">{{ totals.kg }} Kg</p>
                    </div>
                    <div class="bg-surface-subtle rounded-xl p-2.5 sm:p-3 border border-line text-center">
                        <p class="text-[0.625rem] font-extrabold text-muted uppercase tracking-widest mb-1 truncate">Satuan</p>
                        <p class="text-sm sm:text-base font-black text-ink num-tabular">{{ totals.pcs }} Pcs</p>
                    </div>
                    <div class="rounded-xl p-2.5 sm:p-3 border text-center transition-colors duration-150" :class="filterPayment === 'Belum Lunas' ? 'bg-danger-50 border-danger-200' : 'bg-brand-50 border-brand-200'">
                        <p class="text-[0.625rem] font-extrabold uppercase tracking-widest mb-1 truncate" :class="filterPayment === 'Belum Lunas' ? 'text-danger-700' : 'text-brand-700'">{{ filterPayment === 'Belum Lunas' ? 'Total Tagihan' : 'Total Biaya' }}</p>
                        <p class="text-sm sm:text-base font-black truncate num-tabular" :class="filterPayment === 'Belum Lunas' ? 'text-danger-700' : 'text-brand-700'">Rp {{ formatRupiah(totals.rp) }}</p>
                    </div>
                </div>
            </div>

            <!-- HIDDEN RENDER CONTAINER FOR EXPORT -->
            <div id="report-export-container" class="absolute -left-[9999px] -top-[9999px] w-[700px] bg-white p-5 font-sans text-black" style="display: none;">
                <table style="width: 100%; border: none; font-size: 13px; margin-bottom: 12px; font-weight: bold; text-align: left; font-family: Arial, sans-serif;">
                    <tr>
                        <td style="width: 120px; padding: 2px 0;">Nama</td>
                        <td>: {{ customerName.toUpperCase() }}</td>
                    </tr>
                    <tr>
                        <td style="padding: 2px 0;">ID Cust</td>
                        <td>: {{ customerId || '-' }}</td>
                    </tr>
                    <tr>
                        <td style="padding: 2px 0;">Periode</td>
                        <td>: 
                            <span v-if="filterType === 'all'">SEMUA WAKTU</span>
                            <span v-else-if="filterType === 'month' && filterMonth">
                                {{ new Date(filterMonth + '-01').toLocaleString('id-ID', { month: 'long', year: 'numeric' }).toUpperCase() }}
                            </span>
                            <span v-else-if="filterType === 'date' && filterDate">
                                {{ new Date(filterDate).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }).toUpperCase() }}
                            </span>
                        </td>
                    </tr>
                    <tr v-if="filterPayment !== 'all'">
                        <td style="padding: 2px 0;">Status Bayar</td>
                        <td>: {{ filterPayment.toUpperCase() }}</td>
                    </tr>
                </table>

                <table style="width: 100%; border-collapse: collapse; font-size: 13px; text-align: center; font-family: Arial, sans-serif;">
                    <thead>
                        <tr style="background-color: #203864; color: white;">
                            <th style="border: 1px solid #000; padding: 6px;">TANGGAL</th>
                            <th style="border: 1px solid #000; padding: 6px;">LAYANAN</th>
                            <th style="border: 1px solid #000; padding: 6px;">KG/PCS</th>
                            <th style="border: 1px solid #000; padding: 6px;">NOMINAL</th>
                        </tr>
                    </thead>
                    <tbody>
                        <template v-for="tx in filteredTransactions" :key="'export-'+tx.ID">
                            <!-- Helper function equivalent to parse items inside template is tricky, so we will do a V-for over computed array or inline logic -->
                            <tr v-if="!JSON.parse(tx['Detail Layanan JSON'] || '{}').items?.length">
                                <td style="border: 1px solid #000; padding: 4px 6px;">{{ tx['Waktu Masuk']?.split(' ')[0] || '-' }}</td>
                                <td style="border: 1px solid #000; padding: 4px 6px; text-align: left;">{{ (tx['Layanan'] || '-').toUpperCase() }}</td>
                                <td style="border: 1px solid #000; padding: 4px 6px;">-</td>
                                <td style="border: 1px solid #000; padding: 4px 6px; text-align: right;">{{ formatRupiah(tx['Total Harga']) }}</td>
                            </tr>
                            <template v-else>
                                <tr v-for="(item, idx) in JSON.parse(tx['Detail Layanan JSON'] || '{}').items" :key="'item-'+idx">
                                    <td v-if="idx === 0" style="border: 1px solid #000; padding: 4px 6px;" :rowspan="JSON.parse(tx['Detail Layanan JSON'] || '{}').items.length">{{ tx['Waktu Masuk']?.split(' ')[0] || '-' }}</td>
                                    <td style="border: 1px solid #000; padding: 4px 6px; text-align: left;">{{ String(item.nama).toUpperCase() }}</td>
                                    <td style="border: 1px solid #000; padding: 4px 6px;">{{ item.qty }}</td>
                                    <td style="border: 1px solid #000; padding: 4px 6px; text-align: right;">{{ formatRupiah(item.subtotal) }}</td>
                                </tr>
                            </template>
                        </template>
                    </tbody>
                    <tfoot>
                        <tr>
                            <td colspan="2" style="border: 1px solid #000; padding: 6px; font-weight: bold; text-align: right;">TOTAL</td>
                            <td style="border: 1px solid #000; padding: 6px; font-weight: bold; line-height: 1.4;">
                                <div>{{ totals.kg }} Kg</div>
                                <div>{{ totals.pcs }} Pcs</div>
                            </td>
                            <td style="border: 1px solid #000; padding: 6px; font-weight: bold; text-align: right;">{{ formatRupiah(totals.rp) }}</td>
                        </tr>
                    </tfoot>
                </table>
            </div>

        </div>
        </Transition>
    </Teleport>
</template>

<style scoped>
</style>
