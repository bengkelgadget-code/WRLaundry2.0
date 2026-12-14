<script setup>
import { ref, watch, computed } from 'vue';
import { useAppStore, PAYMENT_STATUSES, TX_STATUSES, PAYMENT_METHODS } from '../stores/useAppStore';
import { getCloudinaryDetailUrl } from '../utils/cloudinary';

const store = useAppStore();

const props = defineProps({
    isOpen: Boolean,
    title: String,
    initialData: Object,
    isViewOnly: {
        type: Boolean,
        default: false
    }
});

const emit = defineEmits(['close', 'save', 'edit']);

const formData = ref({});
const imageLoadError = ref(false);
const isPhotoZoomOpen = ref(false);

// Default fields to show in the modal, in order
const displayFields = [
    { key: 'ID', type: 'text', disabled: true },
    { key: 'Waktu Masuk', type: 'text', disabled: true },
    { key: 'No Nota', type: 'text' },
    { key: 'Nama Pelanggan', type: 'text' },
    { key: 'Layanan', type: 'textarea' },
    { key: 'Status', type: 'select', options: TX_STATUSES },
    { key: 'Diskon', type: 'number' },
    { key: 'Total Harga', type: 'number' },
    { key: 'Pembayaran', type: 'select', options: PAYMENT_STATUSES },
    { key: 'Cara Bayar', type: 'select', options: PAYMENT_METHODS },
    { key: 'DP', type: 'number' },
    { key: 'Kasir', type: 'text', disabled: true },
    { key: 'Keterangan', type: 'textarea' }
];

watch(() => props.isOpen, (newVal) => {
    imageLoadError.value = false;
    isPhotoZoomOpen.value = false;
    if (newVal && props.initialData) {
        const legacyMethod = store.extractLegacyPaymentMethod(props.initialData.Pembayaran);
        formData.value = {
            ...props.initialData,
            Status: store.normalizeTxStatus(props.initialData.Status),
            Pembayaran: store.normalizePaymentStatus(props.initialData.Pembayaran, {
                hasQuotaUsed: parseFloat(props.initialData['Kg Terpakai']) > 0,
                totalHarga: props.initialData['Total Harga']
            }),
            'Cara Bayar': props.initialData['Cara Bayar'] || legacyMethod || '',
            DP: Number(props.initialData.DP || 0),
            Diskon: Number(props.initialData.Diskon || 0)
        };
    }
});

const closeModal = () => {
    emit('close');
};

const saveModal = () => {
    const diskonVal = Number(formData.value.Diskon === '' || formData.value.Diskon === null ? 0 : formData.value.Diskon);
    if (isNaN(diskonVal) || diskonVal < 0) {
        alert('Diskon tidak boleh negatif!');
        return;
    }
    const totalVal = Number(formData.value['Total Harga'] === '' || formData.value['Total Harga'] === null ? 0 : formData.value['Total Harga']);
    if (isNaN(totalVal) || totalVal < 0) {
        alert('Total Harga tidak boleh negatif!');
        return;
    }

    const normPmb = store.normalizePaymentStatus(formData.value.Pembayaran);
    const normStatus = store.normalizeTxStatus(formData.value.Status);
    let dpVal = Number(formData.value.DP === '' || formData.value.DP === null ? 0 : formData.value.DP);

    if (normPmb === 'DP') {
        if (isNaN(dpVal) || dpVal < 0 || dpVal > totalVal) {
            alert('Nominal DP harus antara Rp 0 hingga Rp ' + totalVal.toLocaleString('id-ID') + '!');
            return;
        }
    } else {
        dpVal = 0;
    }

    let sisaBayar = 0;
    if (normPmb === 'DP') sisaBayar = Math.max(0, totalVal - dpVal);
    else if (normPmb === 'Belum Lunas' || (normPmb === 'Potong Kuota' && totalVal > 0)) sisaBayar = totalVal;

    emit('save', {
        ...formData.value,
        Status: normStatus,
        Pembayaran: normPmb,
        'Cara Bayar': (normPmb === 'Lunas' || normPmb === 'DP') ? (formData.value['Cara Bayar'] || '') : '',
        Diskon: diskonVal,
        'Total Harga': totalVal,
        DP: dpVal,
        'Sisa Bayar': sisaBayar
    });
};

const formatRupiah = (number) => {
    return new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', minimumFractionDigits: 0 }).format(number);
};

const customerDetail = computed(() => {
    if (!formData.value) return { nama: 'Unknown', hp: '-' };
    const cust = store.findCustomerRecord(formData.value['ID Pelanggan'], formData.value['Nama Pelanggan']);
    if (cust) return { nama: cust['Nama Pelanggan'], hp: cust['No Telpon'] || '-', sisaKuota: parseFloat(cust['Sisa Kuota (Kg)']) || 0 };
    return { nama: formData.value['Nama Pelanggan'] || 'Unknown', hp: formData.value['No Telpon'] || '-', sisaKuota: 0 };
});

const txItems = computed(() => {
    if (!formData.value || !formData.value['Detail Layanan JSON']) return [];
    try {
        let parsed = JSON.parse(formData.value['Detail Layanan JSON']);
        if (!Array.isArray(parsed)) return parsed.items || [];
        return parsed;
    } catch(e) { return []; }
});

const layananFallbackLines = computed(() =>
    String(formData.value?.Layanan || '')
        .split('+')
        .map(s => s.trim())
        .filter(Boolean)
);

const calculatedValues = computed(() => {
    let subtotalTx = Number(formData.value['Total Harga'] || 0);
    let diskonTx = 0;
    let potonganMemberTx = 0;
    let kgTerpakaiTx = parseFloat(formData.value['Kg Terpakai']) || 0;
    
    if (formData.value['Detail Layanan JSON']) {
        try {
            let parsed = JSON.parse(formData.value['Detail Layanan JSON']);
            if (!Array.isArray(parsed)) {
                diskonTx = Math.max(0, Number(parsed.diskon || 0));
                potonganMemberTx = parsed.potonganMember || 0;
                subtotalTx = parsed.subtotal || subtotalTx;
            }
        } catch(e) {}
    }
    
    let totalHarga = Math.max(0, Number(formData.value['Total Harga'] || 0));
    let pmbStatusVal = store.normalizePaymentStatus(formData.value['Pembayaran'], {
        hasQuotaUsed: kgTerpakaiTx > 0 || (totalHarga === 0 && subtotalTx > 0 && diskonTx === 0),
        totalHarga
    });
    let isPureMember = (totalHarga === 0 && pmbStatusVal === 'Potong Kuota');
    
    let currentSisaKuotaView = customerDetail.value.sisaKuota || 0;
    currentSisaKuotaView = Math.round(currentSisaKuotaView * 100) / 100;
    
    let dp = Math.min(Math.max(0, Number(formData.value['DP'] || 0)), totalHarga);
    
    return {
        subtotalTx, diskonTx, totalHarga, pmbStatusVal, isPureMember,
        currentSisaKuotaView, kgTerpakaiTx, dp
    };
});

const txImage = computed(() => {
    return getCloudinaryDetailUrl(formData.value?.Foto || '');
});

const txRawPhotoUrl = computed(() => String(formData.value?.Foto || '').trim());
const isBase64Photo = computed(() => txRawPhotoUrl.value.startsWith('data:image/'));
const hasPendingPhotoUpload = computed(() => Boolean(formData.value?.ID && store.hasPendingPhotoUpload(formData.value.ID)));

</script>

<template>
    <Teleport to="body">
        <Transition name="modal-fade">
        <div v-if="isOpen" class="fixed inset-0 z-[10000] flex items-center justify-center p-[10px]">
        <!-- Backdrop -->
        <div class="absolute inset-0 bg-ink/60" @click="closeModal"></div>
        
        <!-- Modal Panel -->
        <div class="modal-panel relative bg-surface rounded-2xl shadow-md w-full flex flex-col overflow-hidden border border-line" :class="isViewOnly ? 'max-w-2xl max-h-[95vh]' : 'max-w-4xl max-h-full'">
            <!-- Header (View Mode) -->
            <div v-if="isViewOnly" class="px-5 sm:px-6 py-3.5 border-b border-brand-200 flex justify-between items-center bg-brand-50 z-20 shrink-0">
                <h3 class="text-base sm:text-lg font-black text-ink tracking-tight flex items-center gap-2.5">
                    <span class="w-9 h-9 rounded-xl bg-brand-700 text-white flex items-center justify-center text-base shrink-0"><i class="ph-bold ph-receipt"></i></span> Detail Transaksi
                </h3>
                <div class="flex items-center gap-2">
                    <button @click="$emit('edit', formData)" title="Edit Transaksi" class="w-11 h-11 bg-warning-50 border border-warning-200 text-warning-800 rounded-full flex items-center justify-center hover:bg-warning-100 active:scale-[0.98] transition-[background-color,transform] duration-150">
                        <i class="ph-bold ph-pencil-simple text-base"></i>
                    </button>
                    <button @click="closeModal" class="w-11 h-11 bg-surface border border-line text-muted rounded-full flex items-center justify-center hover:bg-danger-50 hover:text-danger-700 active:scale-[0.98] transition-[background-color,color,transform] duration-150">
                        <i class="ph-bold ph-x text-base"></i>
                    </button>
                </div>
            </div>
            
            <!-- Header (Edit Mode) -->
            <div v-else class="px-6 py-5 border-b border-brand-200 flex justify-between items-center bg-brand-50 shrink-0">
                <div>
                    <h3 class="text-xl font-bold text-ink">{{ title }}</h3>
                    <p class="text-sm font-semibold text-muted mt-1" v-if="formData.ID">ID Transaksi: <span class="text-brand-700">{{ formData.ID }}</span></p>
                </div>
                <button @click="closeModal" class="w-11 h-11 rounded-full bg-surface border border-line flex items-center justify-center text-muted hover:text-danger-700 hover:bg-danger-50 hover:border-danger-200 active:scale-[0.98] transition-[background-color,color,border-color,transform] duration-150">
                    <i class="ph-bold ph-x text-lg"></i>
                </button>
            </div>
            
            <!-- Body -->
            <div class="p-4 sm:p-5 overflow-y-auto scroll-container bg-surface-subtle w-full flex-1" v-if="isViewOnly">
                <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div class="space-y-4">
                        <!-- Informasi Umum -->
                        <div class="bg-surface p-3.5 rounded-2xl shadow-xs border border-line">
                            <h4 class="text-[0.6875rem] font-extrabold text-muted uppercase tracking-widest mb-2.5 border-b border-line pb-2 flex items-center">
                                <i class="ph-bold ph-info mr-2 text-brand-600"></i> Informasi Umum
                            </h4>
                            <div class="grid grid-cols-2 gap-y-2 gap-x-2 text-sm">
                                <div class="text-muted font-medium text-[0.75rem]">ID Transaksi</div>
                                <div class="font-bold text-ink text-right num-tabular">{{ formData.ID }}</div>
                                <div class="text-muted font-medium text-[0.75rem]">No Nota</div>
                                <div class="font-mono font-bold text-brand-700 text-right num-tabular">{{ formData['No Nota'] || '-' }}</div>
                                <div class="text-muted font-medium text-[0.75rem]">Waktu Masuk</div>
                                <div class="font-semibold text-ink text-right text-[0.75rem] num-tabular">{{ formData['Waktu Masuk'] ? String(formData['Waktu Masuk']).split(' ')[0] : '-' }}</div>
                                <div class="text-muted font-medium text-[0.75rem]">Status</div>
                                <div class="text-right">
                                    <span class="badge-chip"
                                          :class="formData.Status === 'Proses' ? 'badge-warning' : (formData.Status === 'Batal' ? 'badge-danger' : (formData.Status === 'Diambil' ? 'badge-info' : 'badge-success'))">
                                        {{ formData.Status }}
                                    </span>
                                </div>
                            </div>
                        </div>

                        <!-- Pelanggan -->
                        <div class="bg-surface p-3.5 rounded-2xl shadow-xs border border-line">
                            <h4 class="text-[0.6875rem] font-extrabold text-muted uppercase tracking-widest mb-2.5 border-b border-line pb-2 flex items-center">
                                <i class="ph-bold ph-user mr-2 text-brand-600"></i> Pelanggan
                            </h4>
                            <div class="flex items-center">
                                <div class="w-12 h-12 rounded-xl bg-brand-50 text-brand-700 border border-brand-200 flex items-center justify-center font-black text-xl mr-4 uppercase shrink-0">
                                    {{ customerDetail.nama.charAt(0) }}
                                </div>
                                <div>
                                    <p class="font-bold text-ink text-sm mb-0.5">{{ customerDetail.nama }}</p>
                                    <p class="text-xs text-muted font-mono font-semibold num-tabular">{{ customerDetail.hp }}</p>
                                </div>
                            </div>
                        </div>

                        <!-- Pembayaran -->
                        <div class="bg-surface p-3.5 rounded-2xl shadow-xs border border-line">
                            <h4 class="text-[0.6875rem] font-extrabold text-muted uppercase tracking-widest mb-2.5 border-b border-line pb-2 flex items-center">
                                <i class="ph-bold ph-wallet mr-2 text-brand-600"></i> Pembayaran
                            </h4>
                            <div class="grid grid-cols-2 gap-y-2 gap-x-2 text-sm">
                                <template v-if="calculatedValues.pmbStatusVal === 'Potong Kuota' || calculatedValues.kgTerpakaiTx > 0">
                                    <div class="text-muted font-medium text-[0.75rem]">Sisa Kuota</div>
                                    <div class="font-bold text-brand-700 text-right num-tabular">{{ calculatedValues.currentSisaKuotaView }} Kg</div>
                                    <div class="text-muted font-medium text-[0.75rem]">Status Bayar</div>
                                    <div class="font-bold text-brand-700 text-right">Potong Kuota</div>
                                    <div class="col-span-2 border-b border-dashed border-line my-1" v-if="!calculatedValues.isPureMember"></div>
                                </template>
                                
                                <template v-if="!calculatedValues.isPureMember">
                                    <template v-if="calculatedValues.diskonTx > 0">
                                        <div class="text-muted font-medium text-[0.75rem]">Diskon</div>
                                        <div class="font-bold text-success-700 text-right num-tabular">- Rp {{ calculatedValues.diskonTx.toLocaleString('id-ID') }}</div>
                                    </template>
                                    <div class="text-muted font-medium text-[0.75rem]">Total Bayar</div>
                                    <div class="font-black text-ink text-right text-[0.9375rem] num-tabular">Rp {{ calculatedValues.totalHarga.toLocaleString('id-ID') }}</div>
                                    
                                    <div class="text-muted font-medium text-[0.75rem]">Status Bayar</div>
                                    <div class="font-bold text-ink text-right">{{ (calculatedValues.pmbStatusVal === 'Potong Kuota' && calculatedValues.totalHarga > 0) ? 'Belum Lunas' : calculatedValues.pmbStatusVal }}</div>
                                    
                                    <template v-if="calculatedValues.pmbStatusVal === 'DP' || (calculatedValues.pmbStatusVal === 'Potong Kuota' && calculatedValues.totalHarga > 0)">
                                        <div class="text-muted font-medium text-[0.75rem]">DP</div>
                                        <div class="font-semibold text-ink text-right num-tabular">Rp {{ calculatedValues.dp.toLocaleString('id-ID') }}</div>
                                        <div class="col-span-2 border-b border-dashed border-line my-1"></div>
                                        <div class="text-muted font-medium text-[0.75rem]">Sisa Tagihan</div>
                                        <div class="font-black text-danger-700 text-right text-[0.9375rem] num-tabular">Rp {{ Math.max(0, calculatedValues.totalHarga - calculatedValues.dp).toLocaleString('id-ID') }}</div>
                                    </template>
                                </template>
                            </div>
                        </div>
                    </div>
                    
                    <div class="flex flex-col gap-3">
                        <!-- Detail Layanan -->
                        <div class="bg-surface p-3.5 rounded-2xl shadow-xs border border-line">
                            <h4 class="text-[0.6875rem] font-extrabold text-muted uppercase tracking-widest mb-2.5 border-b border-line pb-2 flex items-center">
                                <i class="ph-bold ph-t-shirt mr-2 text-brand-600"></i> Detail Layanan
                            </h4>
                            <div class="space-y-0" v-if="txItems.length > 0">
                                <div v-for="(item, idx) in txItems" :key="idx" class="flex justify-between items-center py-2 border-b border-line last:border-0 gap-3">
                                    <div class="min-w-0">
                                        <p class="text-sm font-bold text-ink-body uppercase break-words">{{ item.nama }}</p>
                                        <p class="text-[0.6875rem] font-bold text-muted mt-0.5 num-tabular">{{ item.qty }} {{ item.satuan }} x Rp {{ Number(item.subtotal/item.qty).toLocaleString('id-ID') }}</p>
                                    </div>
                                    <p class="text-sm font-black text-ink whitespace-nowrap shrink-0 num-tabular">Rp {{ Number(item.subtotal).toLocaleString('id-ID') }}</p>
                                </div>
                            </div>
                            <div v-else class="text-sm font-bold text-ink-body space-y-0.5">
                                <p v-for="(line, lIdx) in layananFallbackLines" :key="lIdx">{{ line }}</p>
                            </div>
                        </div>
                        
                        <!-- Lampiran Foto -->
                        <div class="bg-surface p-3.5 rounded-2xl shadow-xs border border-line flex-1 flex flex-col">
                            <div class="flex items-center justify-between gap-2 mb-2.5 border-b border-line pb-2 shrink-0">
                                <h4 class="text-[0.6875rem] font-extrabold text-muted uppercase tracking-widest flex items-center">
                                    <i class="ph-bold ph-camera mr-2 text-brand-600"></i> Lampiran Foto
                                </h4>
                                <button
                                    v-if="hasPendingPhotoUpload"
                                    type="button"
                                    @click="store.flushSyncQueue(true)"
                                    :disabled="store.isFlushingSyncQueue"
                                    class="min-h-[36px] px-2.5 py-1 rounded-full bg-warning-50 hover:bg-warning-100 border border-warning-200 text-warning-800 text-[0.625rem] font-extrabold uppercase tracking-wide flex items-center gap-1 transition-[background-color] duration-150"
                                >
                                    <i :class="['ph-bold', store.isFlushingSyncQueue ? 'ph-spinner animate-spin' : 'ph-cloud-arrow-up']"></i>
                                    {{ store.isFlushingSyncQueue ? 'Mengunggah...' : 'Antrean Upload' }}
                                </button>
                            </div>
                            <button
                                v-if="txImage && !imageLoadError"
                                type="button"
                                @click="isPhotoZoomOpen = true"
                                title="Perbesar Foto Detail (Timbangan)"
                                class="block w-full flex-1 min-h-[300px] rounded-xl overflow-hidden border border-line shadow-xs hover:shadow-sm transition-shadow duration-150 relative group bg-surface-subtle cursor-zoom-in"
                            >
                                <img :src="txImage" width="400" height="300" loading="lazy" decoding="async" @error="imageLoadError = true" class="absolute inset-0 w-full h-full object-contain p-1" alt="Foto Transaksi" />
                                <div class="absolute inset-0 bg-ink/40 opacity-0 group-hover:opacity-100 transition-opacity duration-150 flex items-center justify-center">
                                    <i class="ph-bold ph-arrows-out text-3xl text-white"></i>
                                </div>
                            </button>
                            <div v-else class="w-full py-10 bg-surface-subtle rounded-xl border border-dashed border-line-strong flex flex-col items-center justify-center text-muted">
                                <i class="ph-duotone ph-image-broken text-4xl mb-2"></i>
                                <span class="text-[0.6875rem] font-bold uppercase tracking-widest text-muted">{{ imageLoadError ? 'Gagal Memuat Foto' : 'Tidak Ada Foto' }}</span>
                            </div>
                        </div>
                        
                        <!-- Lightbox Zoom Foto Detail (1600px) -->
                        <div v-if="isPhotoZoomOpen && txImage" class="fixed inset-0 z-[10050] bg-ink/95 flex flex-col p-3 sm:p-6">
                            <div class="flex items-center justify-between gap-3 mb-3 shrink-0">
                                <span class="text-xs font-bold text-white/90 truncate">Detail Foto • {{ formData['No Nota'] || formData.ID }}</span>
                                <div class="flex items-center gap-2 shrink-0">
                                    <a v-if="!isBase64Photo" :href="txRawPhotoUrl" target="_blank" rel="noopener noreferrer" class="min-h-[44px] px-3.5 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold flex items-center gap-1.5 transition-[background-color] duration-150">
                                        <i class="ph-bold ph-arrow-square-out"></i> Buka Asli
                                    </a>
                                    <button type="button" @click="isPhotoZoomOpen = false" class="w-11 h-11 rounded-full bg-white/15 hover:bg-danger-600 text-white flex items-center justify-center transition-[background-color] duration-150">
                                        <i class="ph-bold ph-x text-lg"></i>
                                    </button>
                                </div>
                            </div>
                            <div class="flex-1 min-h-0 flex items-center justify-center overflow-auto scroll-container" @click.self="isPhotoZoomOpen = false">
                                <img :src="txImage" decoding="async" class="max-w-full max-h-full object-contain rounded-xl shadow-md" alt="Detail Foto Transaksi" />
                            </div>
                        </div>
                    </div>
                </div>
            </div>
            
            <div class="p-6 sm:p-8 overflow-y-auto scroll-container max-h-[70vh] bg-surface" v-else>
                <div class="grid grid-cols-1 md:grid-cols-2 gap-5">
                    
                    <div v-for="field in displayFields" :key="field.key" 
                         :class="{'md:col-span-2': field.type === 'textarea'}">
                        
                        <label class="block text-[0.6875rem] font-bold text-muted uppercase tracking-wider mb-2">
                            {{ field.key }}
                        </label>
                        
                        <div>
                            <!-- Textarea -->
                            <textarea v-if="field.type === 'textarea'"
                                v-model="formData[field.key]"
                                rows="3"
                                :disabled="field.disabled"
                                :class="{'bg-surface-muted border-line text-muted cursor-not-allowed': field.disabled, 'bg-surface border-line focus:border-brand-500 focus:ring-2 focus:ring-brand-100': !field.disabled}"
                                class="w-full px-4 py-3 rounded-xl border text-sm font-bold text-ink-body transition-[border-color,box-shadow] duration-150 outline-none"></textarea>
                            
                            <!-- Select -->
                            <select v-else-if="field.type === 'select'"
                                v-model="formData[field.key]"
                                :disabled="field.disabled"
                                :class="{'bg-surface-muted border-line text-muted cursor-not-allowed': field.disabled, 'bg-surface border-line focus:border-brand-500 focus:ring-2 focus:ring-brand-100': !field.disabled}"
                                class="w-full min-h-[44px] px-4 py-2.5 rounded-xl border text-sm font-bold text-ink-body transition-[border-color,box-shadow] duration-150 outline-none appearance-none cursor-pointer">
                                <option v-for="opt in field.options" :key="opt" :value="opt">{{ opt }}</option>
                            </select>
                            
                            <!-- Input -->
                            <input v-else
                                :type="field.type === 'number' ? 'number' : 'text'"
                                v-model="formData[field.key]"
                                :disabled="field.disabled"
                                :class="{'bg-surface-muted border-line text-muted cursor-not-allowed': field.disabled, 'bg-surface border-line focus:border-brand-500 focus:ring-2 focus:ring-brand-100': !field.disabled}"
                                class="w-full min-h-[44px] px-4 py-2.5 rounded-xl border text-sm font-bold text-ink-body transition-[border-color,box-shadow] duration-150 outline-none" />
                        </div>
                    </div>
                </div>
            </div>
            
            <!-- Footer -->
            <div v-if="!isViewOnly" class="px-6 py-4 border-t border-line flex justify-end gap-3 bg-surface-subtle shrink-0">
                <button @click="closeModal" class="min-h-[44px] px-5 py-2.5 rounded-xl text-sm font-bold text-ink-body bg-surface border border-line hover:bg-surface-muted hover:text-ink active:scale-[0.98] transition-[background-color,color,transform] duration-150">
                    Tutup
                </button>
                <button @click="saveModal" class="ui-btn-brand px-5 text-sm gap-2">
                    <i class="ph-bold ph-floppy-disk text-base"></i> Simpan Transaksi
                </button>
            </div>
        </div>
        </div>
        </Transition>
    </Teleport>
</template>

<style scoped>
</style>
