<script setup>
import { ref, computed, watch, onMounted, nextTick } from 'vue';
import { useAppStore, PAYMENT_STATUSES, PAYMENT_METHODS } from '../stores/useAppStore';
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera';
import { Capacitor } from '@capacitor/core';
import { getCloudinaryThumbUrl, preparePhotoDataUrl } from '../utils/cloudinary';
import { ensureCameraPermission, CAMERA_PERMISSION_DENIED_MESSAGE } from '../utils/appPermissions';

const props = defineProps({
    isOpen: { type: Boolean, default: false },
    initialData: { type: Object, default: null }
});

const emit = defineEmits(['close', 'saved']);
const store = useAppStore();

const isEditMode = computed(() => !!props.initialData);

// Basic state
const isLoading = ref(false);
const formData = ref({
    ID: '',
    'No Nota': '',
    'ID Pelanggan': '',
    'Nama Pelanggan': '',
    'No Telpon': '',
    Status: 'Proses',
    Pembayaran: 'Belum Lunas',
    'Cara Bayar': '',
    'Total Harga': 0,
    Diskon: 0,
    'Sisa Bayar': 0,
    DP: 0,
    'Layanan': '', // string summary
    'Detail Layanan JSON': '[]',
    'Foto': '',
    'Pewangi': '',
    'Waktu Masuk': '',
    'Kg Terpakai': 0,
    'Potongan Member': 0
});

const services = ref([]);
const dpAmount = ref(0);
const diskonAmount = ref(0);
const selectedCustomer = ref(null);
const imageFile = ref(null);
const imagePreview = ref('');

// Autocomplete State
const showNamaDropdown = ref(false);
const showHpDropdown = ref(false);

// Services State
let itemIdCounter = 1;
const txItems = ref([
    { id: 1, type: '', serviceId: '', price: 0, qty: 1, subtotal: 0, showDropdown: false, searchQuery: '' }
]);

const subtotalAll = computed(() => txItems.value.reduce((sum, item) => sum + (item.subtotal || 0), 0));
const totalPotonganMember = ref(0);
const kgTerpakai = ref(0);

const roundQty2 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;

// Kuota efektif saat Edit memperhitungkan Kg Terpakai transaksi ini bila pelanggan sama
const effectiveCustomerQuota = computed(() => {
    if (!selectedCustomer.value) return 0;
    const currentDbQuota = parseFloat(selectedCustomer.value['Sisa Kuota (Kg)']) || 0;
    if (isEditMode.value && props.initialData) {
        const prevStatus = store.normalizeTxStatus(props.initialData.Status);
        const prevPmb = store.normalizePaymentStatus(props.initialData.Pembayaran, {
            hasQuotaUsed: parseFloat(props.initialData['Kg Terpakai']) > 0,
            totalHarga: props.initialData['Total Harga']
        });
        const prevCustId = String(props.initialData['ID Pelanggan'] || '');
        const curCustId = String(selectedCustomer.value.ID || '');
        const sameCust = prevCustId
            ? prevCustId === curCustId
            : String(props.initialData['Nama Pelanggan'] || '').trim().toLowerCase() === String(selectedCustomer.value['Nama Pelanggan'] || '').trim().toLowerCase();

        if (prevStatus !== 'Batal' && prevPmb === 'Potong Kuota' && sameCust) {
            return Math.round((currentDbQuota + (parseFloat(props.initialData['Kg Terpakai']) || 0)) * 100) / 100;
        }
    }
    return Math.round(currentDbQuota * 100) / 100;
});

const getEffectiveChargeableQty = (item) => {
    const rawQty = Number(item.qty);
    if (isNaN(rawQty) || rawQty <= 0) return 0;
    if (item.type === 'Kiloan') {
        return rawQty < 1 ? 1 : rawQty;
    }
    if (item.type === 'Satuan' || item.type === 'Member') {
        return Math.max(1, Math.ceil(rawQty));
    }
    return rawQty;
};

const calculateTotals = () => {
    let potong = 0;
    let kg = 0;

    if (formData.value.Pembayaran === 'Potong Kuota' && selectedCustomer.value) {
        let currentKuota = effectiveCustomerQuota.value;
        if (currentKuota > 0) {
            txItems.value.forEach(d => {
                const effQty = getEffectiveChargeableQty(d);
                if (d.type === 'Kiloan' && effQty > 0 && currentKuota > 0) {
                    const kgDipotong = Math.min(effQty, currentKuota);
                    currentKuota = Math.round((currentKuota - kgDipotong) * 1000) / 1000;
                    kg = Math.round((kg + kgDipotong) * 1000) / 1000;
                    potong += (kgDipotong * (Number(d.price) || 0));
                }
            });
        }
    }

    potong = Math.round(potong);
    totalPotonganMember.value = potong;
    kgTerpakai.value = Math.round(kg * 100) / 100;

    // Validasi perhitungan Diskon: jepit ke [0, subtotalAll] agar tidak pernah menambah total
    const rawDiskon = Number(formData.value.Diskon);
    const validDiskon = (!isNaN(rawDiskon) && rawDiskon > 0) ? Math.min(rawDiskon, subtotalAll.value) : 0;

    let total = Math.round(subtotalAll.value - validDiskon - potong);
    if (total < 0) total = 0;
    formData.value['Total Harga'] = total;

    const rawDp = Number(formData.value.DP);
    const validDp = (!isNaN(rawDp) && rawDp > 0) ? Math.min(rawDp, total) : 0;

    if (formData.value.Pembayaran === 'DP') {
        formData.value['Sisa Bayar'] = Math.max(0, total - validDp);
    } else if (formData.value.Pembayaran === 'Belum Lunas') {
        formData.value['Sisa Bayar'] = total;
    } else if (formData.value.Pembayaran === 'Lunas') {
        formData.value['Sisa Bayar'] = 0;
    } else {
        formData.value['Sisa Bayar'] = total > 0 ? total : 0;
    }
};

watch(() => formData.value.Pembayaran, () => {
    if (formData.value.Pembayaran === 'Potong Kuota' && selectedCustomer.value && effectiveCustomerQuota.value <= 0) {
        formData.value.Pembayaran = 'Belum Lunas';
        alert('Pelanggan ini tidak memiliki Sisa Kuota Member Kiloan!');
    }
    if (formData.value.Pembayaran !== 'DP') {
        formData.value.DP = 0;
    }
    if (formData.value.Pembayaran === 'Belum Lunas' || formData.value.Pembayaran === 'Potong Kuota') {
        formData.value['Cara Bayar'] = '';
    }
    calculateTotals();
});
watch(() => formData.value.Diskon, () => calculateTotals());
watch(() => formData.value.DP, () => calculateTotals());
watch(() => selectedCustomer.value, () => {
    if (formData.value.Pembayaran === 'Potong Kuota' && (!selectedCustomer.value || effectiveCustomerQuota.value <= 0)) {
        formData.value.Pembayaran = 'Belum Lunas';
    }
    calculateTotals();
});

const addServiceRow = () => {
    itemIdCounter++;
    txItems.value.push({ id: itemIdCounter, type: '', serviceId: '', price: 0, qty: 1, subtotal: 0, showDropdown: false, searchQuery: '' });
    calculateTotals();
    
    // Focus new service input after render
    setTimeout(() => {
        const srvInputs = document.querySelectorAll('.service-input');
        if (srvInputs.length > 0) {
            const el = srvInputs[srvInputs.length - 1];
            el.focus();
            setTimeout(() => {
                el.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }, 150);
        }
    }, 150);
};

const removeServiceRow = (index) => {
    txItems.value.splice(index, 1);
    calculateTotals();
};

const handleServiceChange = (item) => {
    if (!item.serviceId) {
        item.price = 0;
        item.type = '';
        calculateItemSubtotal(item);
        return;
    }
    const isKiloan = item.serviceId.startsWith('K-');
    const isMember = item.serviceId.startsWith('M-');
    const realId = item.serviceId.substring(2);
    
    if (isKiloan) {
        const srv = kiloanItems.value.find(x => x.ID === realId);
        if (srv) {
            item.price = parseFloat(srv['Harga/Kg']);
            item.type = 'Kiloan';
        }
    } else if (isMember) {
        const srv = memberItems.value.find(x => x.ID === realId);
        if (srv) {
            item.price = parseFloat(srv['Harga']) || 0;
            item.type = 'Member';
        }
    } else {
        const srv = satuanItems.value.find(x => x.ID === realId);
        if (srv) {
            item.price = parseFloat(srv['Harga/Pcs']);
            item.type = 'Satuan';
        }
    }
    calculateItemSubtotal(item);
};

const calculateItemSubtotal = (item) => {
    const effQty = getEffectiveChargeableQty(item);
    item.subtotal = Math.round((item.price || 0) * effQty);
    calculateTotals();
};

const finalizeItemQty = (item) => {
    if (!item.serviceId && (item.qty === '' || item.qty === null || item.qty === undefined)) return;
    let q = Number(item.qty);
    if (isNaN(q) || q <= 0) {
        q = 1;
    } else if (item.type === 'Kiloan' && q < 1) {
        q = 1;
    } else if (item.type === 'Satuan' || item.type === 'Member') {
        q = Math.max(1, Math.ceil(q));
    } else {
        q = roundQty2(q);
    }
    item.qty = q;
    calculateItemSubtotal(item);
};

const sanitizeDiskonOnBlur = () => {
    let val = Number(formData.value.Diskon);
    if (isNaN(val) || val < 0) val = 0;
    if (val > subtotalAll.value) val = subtotalAll.value;
    formData.value.Diskon = val;
    calculateTotals();
};

const sanitizeDpOnBlur = () => {
    const total = Number(formData.value['Total Harga'] || 0);
    let val = Number(formData.value.DP);
    if (isNaN(val) || val < 0) val = 0;
    if (val > total) val = total;
    formData.value.DP = val;
    calculateTotals();
};

const formatRupiah = (angka) => {
    return new Intl.NumberFormat('id-ID').format(angka || 0);
};

const filteredCustomersByName = computed(() => {
    if (!formData.value['Nama Pelanggan']) return customers.value;
    const q = formData.value['Nama Pelanggan'].toLowerCase();
    return customers.value.filter(c => (c['Nama Pelanggan'] || '').toLowerCase().includes(q));
});

const filteredCustomersByHp = computed(() => {
    if (!formData.value['No Telpon']) return customers.value;
    const q = formData.value['No Telpon'].toLowerCase();
    return customers.value.filter(c => (c['No Telpon'] || '').toLowerCase().includes(q));
});

const selectCustomer = (c) => {
    selectedCustomer.value = c;
    formData.value['ID Pelanggan'] = c.ID;
    formData.value['Nama Pelanggan'] = c['Nama Pelanggan'] || '';
    formData.value['No Telpon'] = c['No Telpon'] || '';
    formData.value['No Telpon'] = c['No Telpon'] || '';
    showNamaDropdown.value = false;
    showHpDropdown.value = false;
    
    // Potong Kuota status should be reset or checked based on this
    setTimeout(() => {
        const firstSrv = document.querySelector('.service-input');
        if (firstSrv) {
            firstSrv.focus();
            firstSrv.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    }, 150);
};

const handleCustomerInput = (field) => {
    // If user types, reset selectedCustomer & ID Pelanggan until exact match found
    selectedCustomer.value = null;
    formData.value['ID Pelanggan'] = '';
    if (field === 'nama') {
        formData.value['Nama Pelanggan'] = String(formData.value['Nama Pelanggan'] || '').toUpperCase();
        showNamaDropdown.value = true;
        const cleanNama = String(formData.value['Nama Pelanggan'] || '').trim().toLowerCase();
        const exactMatch = customers.value.find(c => String(c['Nama Pelanggan'] || '').trim().toLowerCase() === cleanNama);
        if (exactMatch) {
            formData.value['No Telpon'] = exactMatch['No Telpon'] || '';
            selectedCustomer.value = exactMatch;
            formData.value['ID Pelanggan'] = exactMatch.ID;
        }
    }
    if (field === 'hp') {
        showHpDropdown.value = true;
        const cleanHp = String(formData.value['No Telpon'] || '').trim();
        const exactMatch = customers.value.find(c => String(c['No Telpon'] || '').trim() === cleanHp);
        if (exactMatch) {
            formData.value['Nama Pelanggan'] = exactMatch['Nama Pelanggan'] || '';
            selectedCustomer.value = exactMatch;
            formData.value['ID Pelanggan'] = exactMatch.ID;
        }
    }
};

const handleAutocompleteKeydown = (e, field) => {
    if (field === 'nama') {
        if (showNamaDropdown.value && filteredCustomersByName.value.length > 0) {
            e.preventDefault();
            selectCustomer(filteredCustomersByName.value[0]);
            const hpInputEl = document.querySelector('input[placeholder="Ketik no HP..."]');
            if (hpInputEl) hpInputEl.focus();
        } else {
            e.preventDefault();
            const hpInputEl = document.querySelector('input[placeholder="Ketik no HP..."]');
            if (hpInputEl) hpInputEl.focus();
        }
    } else if (field === 'hp') {
        if (showHpDropdown.value && filteredCustomersByHp.value.length > 0) {
            e.preventDefault();
            selectCustomer(filteredCustomersByHp.value[0]);
            const firstSrv = document.querySelector('.service-input');
            if (firstSrv) firstSrv.focus();
        } else {
            e.preventDefault();
            const firstSrv = document.querySelector('.service-input');
            if (firstSrv) firstSrv.focus();
        }
    }
};

const scrollToActive = (e) => {
    setTimeout(() => {
        if (e && e.target) {
            e.target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    }, 150);
};

const handleQtyFocus = (e) => {
    scrollToActive(e);
    if (e && e.target) {
        e.target.select();
    }
};

const focusDiskon = () => {
    setTimeout(() => {
        const diskonEl = document.querySelector('.diskon-input');
        if (diskonEl) {
            diskonEl.focus();
            diskonEl.select();
            diskonEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    }, 150);
};

const focusQty = (index) => {
    setTimeout(() => {
        const qtyInputs = document.querySelectorAll('.qty-input');
        if (qtyInputs[index]) qtyInputs[index].focus();
    }, 50);
};

const handleServiceKeydown = (e, item, index) => {
    if (item.showDropdown && item.searchQuery) {
        const kItems = filteredKiloan(item.searchQuery);
        const sItems = filteredSatuan(item.searchQuery);
        const mItems = filteredMember(item.searchQuery);
        if (kItems.length > 0) {
            e.preventDefault();
            selectService(item, index, 'K-' + kItems[0].ID, kItems[0]);
            focusQty(index);
        } else if (sItems.length > 0) {
            e.preventDefault();
            selectService(item, index, 'S-' + sItems[0].ID, sItems[0]);
            focusQty(index);
        } else if (mItems.length > 0) {
            e.preventDefault();
            selectService(item, index, 'M-' + mItems[0].ID, mItems[0]);
            focusQty(index);
        }
    } else {
        e.preventDefault();
        focusQty(index);
    }
};

// Computed properties for dropdowns
// Cari Jenis Waktu dengan prioritas ID (LW-xx / LWT-xxxx), fallback nama layanan untuk data lama
const findWaktuByRef = (refVal) => {
    const list = store.appData.waktu || [];
    if (!refVal) return null;
    const raw = String(refVal).trim();
    const byId = list.find(x => x && String(x.ID || '').trim() === raw);
    if (byId) return byId;
    const lower = raw.toLowerCase();
    return list.find(x => x && String(x['Nama Layanan'] || '').trim().toLowerCase() === lower) || null;
};

const kiloanItems = computed(() => {
    let items = [...(store.appData.kiloan || [])];
    items.forEach(i => {
        const w = findWaktuByRef(i['Jenis Waktu']);
        i._waktuJam = w ? (parseInt(w['Waktu (Jam)'], 10) || 0) : 0;
    });
    return items.sort((a, b) => b._waktuJam - a._waktuJam); // terlama pertama
});

const satuanItems = computed(() => {
    let items = [...(store.appData.satuan || [])];
    items.forEach(i => {
        const w = findWaktuByRef(i['Jenis Waktu']);
        i._waktuJam = w ? (parseInt(w['Waktu (Jam)'], 10) || 0) : 0;
    });
    return items.sort((a, b) => b._waktuJam - a._waktuJam);
});

const customers = computed(() => store.appData.pelanggan || []);
const pewangiItems = computed(() => store.appData.pewangi || []);
const memberItems = computed(() => store.appData.member || []);

const filteredMember = (query) => {
    if (!query) return memberItems.value;
    const q = String(query).toLowerCase();
    return memberItems.value.filter(m => String(m['Nama Paket'] || '').toLowerCase().includes(q));
};

const filteredKiloan = (query) => {
    if (!query) return kiloanItems.value;
    const q = query.toLowerCase();
    return kiloanItems.value.filter(k => String(k['Nama Layanan'] || '').toLowerCase().includes(q))
    .map(k => {
        const w = findWaktuByRef(k['Jenis Waktu']);
        return { ...k, _waktuJam: w ? (parseInt(w['Waktu (Jam)'], 10) || 0) : 0 };
    })
    .sort((a, b) => {
        const aName = String(a['Nama Layanan'] || '').toLowerCase();
        const bName = String(b['Nama Layanan'] || '').toLowerCase();
        if (aName === q && bName !== q) return -1;
        if (bName === q && aName !== q) return 1;
        const aStarts = aName.startsWith(q);
        const bStarts = bName.startsWith(q);
        if (aStarts && !bStarts) return -1;
        if (bStarts && !aStarts) return 1;
        return b._waktuJam - a._waktuJam;
    });
};

const filteredSatuan = (query) => {
    if (!query) return satuanItems.value;
    const q = query.toLowerCase();
    return satuanItems.value.filter(s => String(s['Nama Layanan'] || '').toLowerCase().includes(q))
    .map(s => {
        const w = findWaktuByRef(s['Jenis Waktu']);
        return { ...s, _waktuJam: w ? (parseInt(w['Waktu (Jam)'], 10) || 0) : 0 };
    })
    .sort((a, b) => {
        const aName = String(a['Nama Layanan'] || '').toLowerCase();
        const bName = String(b['Nama Layanan'] || '').toLowerCase();
        if (aName === q && bName !== q) return -1;
        if (bName === q && aName !== q) return 1;
        const aStarts = aName.startsWith(q);
        const bStarts = bName.startsWith(q);
        if (aStarts && !bStarts) return -1;
        if (bStarts && !aStarts) return 1;
        return b._waktuJam - a._waktuJam;
    });
};

const selectService = (item, index, id, data) => {
    item.serviceId = id;
    item.searchQuery = data['Nama Layanan'] || data['Nama Paket'] || '';
    item.showDropdown = false;
    handleServiceChange(item);
    
    setTimeout(() => {
        const qtyEl = document.getElementById(`qty-input-${index}`);
        if (qtyEl) {
            qtyEl.focus();
            qtyEl.select();
            qtyEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    }, 150);
};

const closeServiceDropdown = (item) => {
    setTimeout(() => { 
        item.showDropdown = false;
        // If they didn't select anything valid, revert search query to the selected item's name or empty
        if (item.serviceId) {
            const isKiloan = item.serviceId.startsWith('K-');
            const isMember = item.serviceId.startsWith('M-');
            const realId = item.serviceId.substring(2);
            if (isMember) {
                const m = memberItems.value.find(x => x.ID === realId);
                item.searchQuery = m ? m['Nama Paket'] : '';
            } else {
                const s = isKiloan ? kiloanItems.value.find(x => x.ID === realId) : satuanItems.value.find(x => x.ID === realId);
                item.searchQuery = s ? s['Nama Layanan'] : '';
            }
        } else {
            item.searchQuery = '';
        }
    }, 200);
};

const clearPhoto = () => {
    imagePreview.value = '';
    imageFile.value = null;
    formData.value.Foto = '';
};

const closeNamaDropdown = () => {
    setTimeout(() => { showNamaDropdown.value = false; }, 200);
};

const closeHpDropdown = () => {
    setTimeout(() => { showHpDropdown.value = false; }, 200);
};

const closeModal = () => {
    emit('close');
};

const handleFileChange = (e) => {
    const file = e.target.files[0];
    if (file) {
        imageFile.value = file;
        const reader = new FileReader();
        reader.onload = async (event) => {
            imagePreview.value = await preparePhotoDataUrl(event.target.result, { maxDim: 1600, quality: 0.85 });
        };
        reader.readAsDataURL(file);
    }
};

const takePicture = async () => {
    if (Capacitor.isNativePlatform()) {
        const perm = await ensureCameraPermission({ source: 'camera' });
        if (!perm.granted) {
            alert(CAMERA_PERMISSION_DENIED_MESSAGE + '\n\nAnda tetap bisa melanjutkan transaksi tanpa foto.');
            return;
        }
        try {
            const image = await Camera.getPhoto({
                quality: 85,
                width: 1600,
                allowEditing: false,
                resultType: CameraResultType.DataUrl,
                source: CameraSource.Prompt
            });
            if (image && image.dataUrl) {
                imagePreview.value = await preparePhotoDataUrl(image.dataUrl, { maxDim: 1600, quality: 0.85 });
            }
        } catch (e) {
            console.log("Kamera dibatalkan atau error:", e);
        }
    } else {
        const hiddenInput = document.getElementById('hiddenFileInput');
        if (hiddenInput) hiddenInput.click();
    }
};

const parseWaktuMasukForEst = (str) => {
    if (!str) return null;
    const m = String(str).match(/^(\d{2})\/(\d{2})\/(\d{4})[,\s]+(\d{2})[.:](\d{2})/);
    if (m) {
        const d = new Date(parseInt(m[3], 10), parseInt(m[2], 10) - 1, parseInt(m[1], 10), parseInt(m[4], 10), parseInt(m[5], 10));
        if (!isNaN(d.getTime())) return d;
    }
    const iso = new Date(str);
    return isNaN(iso.getTime()) ? null : iso;
};

const saveTransaction = async () => {
    if (!String(formData.value['Nama Pelanggan'] || '').trim() || !String(formData.value['No Telpon'] || '').trim()) {
        alert('Nama dan No WhatsApp wajib diisi');
        return;
    }

    // Terapkan aturan minimal qty sebelum validasi total (kiloan < 1 Kg -> 1 Kg; satuan bulat >= 1)
    txItems.value.forEach((item) => {
        if (item.serviceId) finalizeItemQty(item);
    });

    const validItems = txItems.value.filter(t => t.serviceId && Number(t.qty) > 0);
    if (validItems.length === 0) {
        alert('Pilih minimal 1 layanan!');
        return;
    }

    // Validasi Diskon: 0 s.d. subtotal
    const rawDiskon = Number(formData.value.Diskon === '' || formData.value.Diskon === null ? 0 : formData.value.Diskon);
    if (isNaN(rawDiskon) || rawDiskon < 0) {
        alert('Diskon tidak boleh negatif!');
        formData.value.Diskon = 0;
        calculateTotals();
        return;
    }
    if (rawDiskon > subtotalAll.value) {
        alert('Diskon tidak boleh melebihi subtotal layanan (Rp ' + formatRupiah(subtotalAll.value) + ')!');
        return;
    }
    formData.value.Diskon = rawDiskon;

    formData.value.Pembayaran = store.normalizePaymentStatus(formData.value.Pembayaran);
    formData.value.Status = store.normalizeTxStatus(formData.value.Status);
    calculateTotals();

    const totalHarga = Math.max(0, Number(formData.value['Total Harga'] || 0));

    // Validasi DP: 0 s.d. Total Harga & Sisa Bayar >= 0
    if (formData.value.Pembayaran === 'DP') {
        const rawDp = Number(formData.value.DP === '' || formData.value.DP === null ? 0 : formData.value.DP);
        if (isNaN(rawDp) || rawDp < 0 || rawDp > totalHarga) {
            alert('Nominal DP harus antara Rp 0 hingga Rp ' + formatRupiah(totalHarga) + '!');
            return;
        }
        formData.value.DP = rawDp;
        formData.value['Sisa Bayar'] = Math.max(0, totalHarga - rawDp);
    } else {
        formData.value.DP = 0;
        formData.value['Sisa Bayar'] = Math.max(0, Number(formData.value['Sisa Bayar'] || 0));
    }

    if (formData.value.Pembayaran === 'Potong Kuota' && totalPotonganMember.value <= 0 && totalHarga > 0) {
        if (!confirm('Tagihan campuran: Kuota tidak mencukupi, sisa tagihan: Rp ' + formatRupiah(totalHarga) + '. Lanjutkan?')) {
            return;
        }
    }

    isLoading.value = true;
    try {
        // Cek pelanggan berdasarkan ID Pelanggan dulu (bukan semata nama)
        const existingCust = store.findCustomerRecord(
            formData.value['ID Pelanggan'],
            formData.value['Nama Pelanggan']
        );
        let newCustomerObj = null;
        if (existingCust) {
            formData.value['ID Pelanggan'] = existingCust.ID;
        } else {
            newCustomerObj = {
                'Nama Pelanggan': String(formData.value['Nama Pelanggan']).trim(),
                'No Telpon': String(formData.value['No Telpon']).trim(),
                'Status': 'Umum',
                'Paket Member': '',
                'Sisa Kuota (Kg)': 0
            };
        }

        const baseEstDate = isEditMode.value
            ? (parseWaktuMasukForEst(formData.value['Waktu Masuk']) || new Date())
            : new Date();

        let totalKuotaDitambah = 0;
        let boughtPaketId = '';

        // Format Detail Layanan dengan lookup Jenis Waktu konsisten (ID prioritas, fallback nama)
        const detailLayanan = validItems.map(t => {
            let nama = '';
            let waktuJam = 0;
            let satuanLabel = 'Pcs';
            if (t.type === 'Kiloan') {
                const s = kiloanItems.value.find(k => k.ID === t.serviceId.substring(2));
                nama = s?.['Nama Layanan'] || '';
                const wObj = findWaktuByRef(s?.['Jenis Waktu']);
                if (wObj) waktuJam = parseInt(wObj['Waktu (Jam)'], 10) || 0;
                satuanLabel = 'Kg';
            } else if (t.type === 'Member') {
                const m = memberItems.value.find(mb => mb.ID === t.serviceId.substring(2));
                nama = m?.['Nama Paket'] || t.searchQuery || 'Paket Member';
                const paketKuota = parseFloat(m?.['Kuota (Kg)']) || 0;
                if (paketKuota > 0) {
                    totalKuotaDitambah = Math.round((totalKuotaDitambah + (paketKuota * t.qty)) * 100) / 100;
                }
                if (m?.ID) boughtPaketId = m.ID;
                satuanLabel = 'Paket';
                waktuJam = 0;
            } else {
                const s = satuanItems.value.find(s => s.ID === t.serviceId.substring(2));
                nama = s?.['Nama Layanan'] || '';
                const wObj = findWaktuByRef(s?.['Jenis Waktu']);
                if (wObj) waktuJam = parseInt(wObj['Waktu (Jam)'], 10) || 0;
                satuanLabel = 'Pcs';
            }

            const estDate = new Date(baseEstDate.getTime() + (waktuJam * 60 * 60 * 1000));
            const day = ('0' + estDate.getDate()).slice(-2);
            const month = ('0' + (estDate.getMonth() + 1)).slice(-2);
            const year = estDate.getFullYear();
            const hrs = ('0' + estDate.getHours()).slice(-2);
            const mins = ('0' + estDate.getMinutes()).slice(-2);

            return {
                nama,
                qty: t.qty,
                satuan: satuanLabel,
                harga: t.price,
                subtotal: t.subtotal,
                estimasiSelesai: `${day}/${month}/${year} ${hrs}:${mins}`
            };
        });

        const layanans = detailLayanan.map(d => `${d.nama} x ${d.qty}${d.satuan}`).join(' + ');

        // Upload foto baru ke Cloudinary Unsigned (bila gagal/offline, simpan base64 sementara & masuk antrean retry otomatis)
        let fotoData = formData.value.Foto || '';
        const prevFoto = props.initialData?.Foto || '';
        const previewStr = String(imagePreview.value || '');
        const isBase64Preview = previewStr.startsWith('data:image/');
        const hasPendingQueueForTx = isEditMode.value && formData.value.ID ? store.hasPendingPhotoUpload(formData.value.ID) : false;
        const isNewCapturedPhoto = Boolean(isBase64Preview && previewStr !== prevFoto);
        const shouldAttemptCloudinaryUpload = Boolean(isNewCapturedPhoto || (isBase64Preview && hasPendingQueueForTx));

        let pendingPhotoDataUrl = '';
        let pendingPhotoErrMsg = '';
        let clearPhotoQueueAfterSave = false;

        if (shouldAttemptCloudinaryUpload) {
            try {
                fotoData = await store.uploadTransactionPhoto(
                    previewStr,
                    formData.value.ID || formData.value['ID Pelanggan'] || 'tx'
                );
                clearPhotoQueueAfterSave = true;
            } catch (uploadErr) {
                // Jangan pernah membuang foto: simpan base64 sementara & masukkan ke antrean sync
                fotoData = previewStr;
                pendingPhotoDataUrl = previewStr;
                pendingPhotoErrMsg = uploadErr?.message || 'Upload foto ke Cloudinary gagal; masuk antrean retry.';
            }
        } else if (isBase64Preview && previewStr === prevFoto) {
            // Foto base64 lama dipertahankan apa adanya tanpa dihapus
            fotoData = prevFoto;
        } else if (!previewStr) {
            fotoData = '';
            clearPhotoQueueAfterSave = true;
        }

        const cleanPewangi = String(formData.value.Pewangi || '').trim();
        const rawKet = String(formData.value.Keterangan || '')
            .replace(/(\|\s*)?Pewangi:\s*[^|]+/gi, '')
            .trim()
            .replace(/^\|\s*|\s*\|$/g, '')
            .trim();
        const finalKet = cleanPewangi ? (rawKet ? `${rawKet} | Pewangi: ${cleanPewangi}` : `Pewangi: ${cleanPewangi}`) : rawKet;

        const payload = {
            ...formData.value,
            Pewangi: cleanPewangi,
            Keterangan: finalKet,
            'Kuota Ditambah': totalKuotaDitambah,
            'Paket Member': boughtPaketId || formData.value['Paket Member'] || '',
            'Cara Bayar': (formData.value.Pembayaran === 'Lunas' || formData.value.Pembayaran === 'DP')
                ? (formData.value['Cara Bayar'] || '')
                : '',
            'Detail Layanan JSON': JSON.stringify({
                items: detailLayanan,
                subtotal: subtotalAll.value,
                diskon: formData.value.Diskon,
                potonganMember: totalPotonganMember.value,
                kgTerpakai: kgTerpakai.value
            }),
            Layanan: layanans,
            Foto: fotoData,
            'Kg Terpakai': formData.value.Pembayaran === 'Potong Kuota' ? kgTerpakai.value : 0,
            'Potongan Member': formData.value.Pembayaran === 'Potong Kuota' ? totalPotonganMember.value : 0,
        };

        const savedTx = await store.saveTransactionWithQuota({
            isEdit: isEditMode.value,
            oldTx: props.initialData,
            payload,
            newCustomer: newCustomerObj
        });

        if (savedTx?.ID) {
            if (pendingPhotoDataUrl) {
                store.markOrQueuePhotoUpload(savedTx.ID, pendingPhotoDataUrl, pendingPhotoErrMsg);
            } else if (clearPhotoQueueAfterSave) {
                store.clearQueuedPhotoUpload(savedTx.ID);
            }
        }

        // Tambahkan/sesuaikan kuota pelanggan bila ada pembelian Paket Member pada transaksi ini
        const prevAddedKg = (isEditMode.value && props.initialData && store.normalizeTxStatus(props.initialData.Status) !== 'Batal')
            ? (parseFloat(props.initialData['Kuota Ditambah']) || 0)
            : 0;
        const nextAddedKg = (store.normalizeTxStatus(savedTx.Status) !== 'Batal')
            ? totalKuotaDitambah
            : 0;
        const prevCustId = isEditMode.value ? (props.initialData?.['ID Pelanggan'] || '') : '';
        const nextCustId = savedTx['ID Pelanggan'] || '';

        if (prevCustId && nextCustId && String(prevCustId) === String(nextCustId)) {
            const deltaAdd = Math.round((nextAddedKg - prevAddedKg) * 100) / 100;
            if (Math.abs(deltaAdd) >= 0.0001) {
                await store.adjustCustomerQuota(nextCustId, deltaAdd);
            }
        } else {
            if (prevCustId && prevAddedKg > 0) {
                await store.adjustCustomerQuota(prevCustId, -prevAddedKg);
            }
            if (nextCustId && nextAddedKg > 0) {
                await store.adjustCustomerQuota(nextCustId, nextAddedKg);
            }
        }
        if (nextCustId && nextAddedKg > 0 && boughtPaketId) {
            await store.updateRecord('Pelanggan', nextCustId, {
                Status: 'Member',
                'Paket Member': boughtPaketId
            });
        }

        emit('saved', savedTx);
        closeModal();
    } catch(e) {
        alert('Gagal menyimpan: ' + (e?.message || e));
    } finally {
        isLoading.value = false;
    }
};

// Lifecycle / Watchers
watch(() => props.isOpen, (newVal) => {
    if (newVal) {
        if (isEditMode.value) {
            const legacyMethod = store.extractLegacyPaymentMethod(props.initialData?.Pembayaran);
            formData.value = {
                ...props.initialData,
                Pewangi: props.initialData?.Pewangi || '',
                Pembayaran: store.normalizePaymentStatus(props.initialData?.Pembayaran, {
                    hasQuotaUsed: parseFloat(props.initialData?.['Kg Terpakai']) > 0,
                    totalHarga: props.initialData?.['Total Harga']
                }),
                Status: store.normalizeTxStatus(props.initialData?.Status),
                'Cara Bayar': props.initialData?.['Cara Bayar'] || legacyMethod || ''
            };

            const matchedCust = store.findCustomerRecord(
                formData.value['ID Pelanggan'],
                formData.value['Nama Pelanggan']
            );
            selectedCustomer.value = matchedCust;
            if (matchedCust && !formData.value['ID Pelanggan']) {
                formData.value['ID Pelanggan'] = matchedCust.ID;
            }
            if (matchedCust && !formData.value['No Telpon']) {
                formData.value['No Telpon'] = matchedCust['No Telpon'] || '';
            }

            imagePreview.value = formData.value.Foto ? getCloudinaryThumbUrl(formData.value.Foto) : '';
            // Parse Detail Layanan JSON
            try {
                const parsed = JSON.parse(formData.value['Detail Layanan JSON'] || '{}');
                const items = parsed.items || [];
                txItems.value = items.map((t, idx) => {
                    let type = 'Satuan';
                    if (t.satuan === 'Kg') type = 'Kiloan';
                    else if (t.satuan === 'Paket') type = 'Member';

                    let foundSrv = null;
                    if (type === 'Kiloan') foundSrv = kiloanItems.value.find(k => k['Nama Layanan'] === t.nama);
                    else if (type === 'Member') foundSrv = memberItems.value.find(m => m['Nama Paket'] === t.nama);
                    else foundSrv = satuanItems.value.find(s => s['Nama Layanan'] === t.nama);

                    const prefix = type === 'Kiloan' ? 'K-' : (type === 'Member' ? 'M-' : 'S-');
                    const srvId = foundSrv ? (prefix + foundSrv.ID) : '';
                    return {
                        id: idx + 1,
                        type: type,
                        serviceId: srvId,
                        price: t.harga,
                        qty: t.qty,
                        subtotal: t.subtotal,
                        showDropdown: false,
                        searchQuery: t.nama
                    };
                });
                itemIdCounter = txItems.value.length || 1;
            } catch(e) {
                txItems.value = [{ id: 1, type: '', serviceId: '', price: 0, qty: 1, subtotal: 0, showDropdown: false, searchQuery: '' }];
            }
            calculateTotals();
        } else {
            // Nomor Nota dialokasikan atomik via Firebase runTransaction saat Simpan (bukan max+1 lokal)
            formData.value = {
                ID: '', 'No Nota': '', 'ID Pelanggan': '', 'Nama Pelanggan': '', 'No Telpon': '',
                Status: 'Proses', Pembayaran: 'Belum Lunas', 'Cara Bayar': '', 'Total Harga': 0, Diskon: 0, 'Sisa Bayar': 0, DP: 0,
                'Layanan': '', 'Detail Layanan JSON': '[]', 'Foto': '', 'Pewangi': '', 'Waktu Masuk': '', 'Kg Terpakai': 0, 'Potongan Member': 0
            };
            txItems.value = [{ id: 1, type: '', serviceId: '', price: 0, qty: 1, subtotal: 0, showDropdown: false, searchQuery: '' }];
            itemIdCounter = 1;
            selectedCustomer.value = null;
            imagePreview.value = '';
            imageFile.value = null;
            calculateTotals();
        }
        
        setTimeout(() => {
            const namaEl = document.querySelector('.nama-pelanggan-input');
            if (namaEl) {
                namaEl.focus();
                namaEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        }, 300);
    }
}, { immediate: true });

</script>

<template>
    <Teleport to="body">
        <Transition name="modal-fade">
            <div v-if="isOpen" class="fixed inset-0 z-[200] flex items-center justify-center">
                <!-- Backdrop -->
                <div class="absolute inset-0 bg-ink/60" @click="closeModal"></div>
                
                <!-- Modal Panel -->
                <div class="modal-panel relative bg-surface w-full h-full sm:h-auto sm:max-h-[90vh] sm:max-w-4xl sm:rounded-2xl shadow-md flex flex-col overflow-hidden border border-line">
                    <!-- Header -->
                    <div class="px-5 py-3.5 border-b border-brand-200 flex justify-between items-center bg-brand-50 z-20 shrink-0">
                        <div class="w-full flex justify-between items-center">
                            <h3 class="text-lg font-black text-ink tracking-tight flex items-center gap-2.5">
                                <span class="w-9 h-9 rounded-xl bg-tosca-glass text-white flex items-center justify-center text-base shrink-0">
                                    <i class="ph-bold" :class="isEditMode ? 'ph-pencil-simple' : 'ph-plus-circle'"></i>
                                </span>
                                {{ isEditMode ? 'Edit Transaksi' : 'Transaksi Baru' }}
                            </h3>
                            <button type="button" @click="closeModal" class="w-11 h-11 bg-surface border border-line text-muted rounded-full flex items-center justify-center hover:bg-danger-50 hover:text-danger-700 active:scale-[0.98] transition-[background-color,color,transform] duration-150">
                                <i class="ph-bold ph-x text-lg"></i>
                            </button>
                        </div>
                    </div>
                    
                    <!-- Body Area -->
                    <div class="overflow-x-hidden overflow-y-auto scroll-container flex-1 w-full bg-surface-subtle flex flex-col items-center p-4 sm:p-6" id="form-scroll-area">
                        <div class="w-full max-w-3xl pb-[50vh]">
                            <form @submit.prevent="saveTransaction" class="space-y-4">
                                <!-- Section Pelanggan -->
                                <div class="bg-surface p-5 rounded-2xl shadow-xs border border-line">
                                    <h4 class="text-[0.6875rem] font-extrabold text-muted uppercase tracking-widest mb-4 flex items-center">
                                        <i class="ph-bold ph-user mr-2 text-brand-600"></i> Info Pelanggan
                                    </h4>
                                    
                                    <div class="mb-4">
                                        <label class="block text-[0.6875rem] font-bold text-ink-body mb-1.5 uppercase">No Nota</label>
                                        <input type="text" v-model="formData['No Nota']" disabled placeholder="Otomatis berurutan saat simpan" class="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-surface-muted border border-line text-muted font-mono font-bold text-sm cursor-not-allowed text-center tracking-widest num-tabular">
                                    </div>
                                    
                                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                        <!-- Input Nama -->
                                        <div class="relative">
                                            <label class="block text-[0.6875rem] font-bold text-ink-body mb-1.5 uppercase">Nama Pelanggan <span class="text-danger-600">*</span></label>
                                            <input type="text" v-model="formData['Nama Pelanggan']" required @focus="showNamaDropdown = true; scrollToActive($event)" @input="handleCustomerInput('nama')" @blur="closeNamaDropdown" @keydown.tab="handleAutocompleteKeydown($event, 'nama')" @keydown.enter.prevent="handleAutocompleteKeydown($event, 'nama')" placeholder="Ketik nama pelanggan..." class="nama-pelanggan-input w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-surface border border-line focus:border-brand-500 focus:ring-2 focus:ring-brand-100 outline-none transition-[border-color,box-shadow] duration-150 text-sm font-bold text-ink">
                                            
                                            <!-- Dropdown Nama -->
                                            <div v-if="showNamaDropdown" class="absolute z-10 w-full mt-1 bg-surface border border-line rounded-xl shadow-md max-h-48 overflow-y-auto overflow-x-hidden">
                                                <div v-for="c in filteredCustomersByName" :key="c.ID" @mousedown.prevent="selectCustomer(c)" class="min-h-[44px] py-2 px-3 border-b border-surface-muted cursor-pointer hover:bg-brand-50 transition-colors duration-150">
                                                    <span class="font-bold block text-ink text-[0.8125rem] mb-0.5">{{ c['Nama Pelanggan'] }}</span>
                                                    <span class="text-[0.6875rem] font-mono text-muted num-tabular"><i class="ph-fill ph-phone text-brand-600 mr-1"></i> {{ c['No Telpon'] }}</span>
                                                </div>
                                                <div v-if="filteredCustomersByName.length === 0 && formData['Nama Pelanggan']" class="py-2.5 px-3 text-sm border-b border-surface-muted">
                                                    Tambah baru: <strong class="text-brand-700">{{ formData['Nama Pelanggan'] }}</strong>
                                                </div>
                                            </div>

                                            <!-- Member Info -->
                                            <div v-if="selectedCustomer && effectiveCustomerQuota > 0" class="mt-2 px-3 py-2 bg-brand-50 border border-brand-200 rounded-xl text-brand-700 text-xs font-bold flex items-center gap-2 num-tabular">
                                                <i class="ph-fill ph-diamonds-four"></i> Member: Kuota Tersedia {{ effectiveCustomerQuota }} Kg
                                            </div>
                                        </div>
                                        
                                        <!-- Input No WA -->
                                        <div class="relative">
                                            <label class="block text-[0.6875rem] font-bold text-ink-body mb-1.5 uppercase">No WhatsApp <span class="text-danger-600">*</span></label>
                                            <input type="tel" inputmode="numeric" v-model="formData['No Telpon']" required @focus="showHpDropdown = true; scrollToActive($event)" @input="handleCustomerInput('hp')" @blur="closeHpDropdown" @keydown.tab="handleAutocompleteKeydown($event, 'hp')" @keydown.enter.prevent="handleAutocompleteKeydown($event, 'hp')" placeholder="Ketik no HP..." class="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-surface border border-line focus:border-brand-500 focus:ring-2 focus:ring-brand-100 outline-none transition-[border-color,box-shadow] duration-150 text-sm font-bold text-ink font-mono num-tabular">
                                            
                                            <!-- Dropdown HP -->
                                            <div v-if="showHpDropdown" class="absolute z-10 w-full mt-1 bg-surface border border-line rounded-xl shadow-md max-h-48 overflow-y-auto overflow-x-hidden">
                                                <div v-for="c in filteredCustomersByHp" :key="c.ID" @mousedown.prevent="selectCustomer(c)" class="min-h-[44px] py-2 px-3 border-b border-surface-muted cursor-pointer hover:bg-brand-50 transition-colors duration-150">
                                                    <span class="font-bold block text-ink text-[0.8125rem] mb-0.5 font-mono num-tabular">{{ c['No Telpon'] }}</span>
                                                    <span class="text-[0.6875rem] font-mono text-muted"><i class="ph-fill ph-user text-brand-600 mr-1"></i> {{ c['Nama Pelanggan'] }}</span>
                                                </div>
                                                <div v-if="filteredCustomersByHp.length === 0 && formData['No Telpon']" class="py-2.5 px-3 text-sm border-b border-surface-muted">
                                                    Tambah baru: <strong class="text-brand-700 font-mono">{{ formData['No Telpon'] }}</strong>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                </div>

                                <!-- Section Detail Layanan -->
                                <div class="bg-surface p-5 rounded-2xl shadow-xs border border-line">
                                    <h4 class="text-[0.6875rem] font-extrabold text-muted uppercase tracking-widest mb-4 flex items-center">
                                        <i class="ph-bold ph-t-shirt mr-2 text-brand-600"></i> Detail Layanan
                                    </h4>
                                    
                                    <div class="space-y-4">
                                        <div v-for="(item, index) in txItems" :key="item.id" class="bg-surface-subtle p-4 rounded-2xl border border-line relative">
                                            <button v-if="txItems.length > 1" type="button" @click="removeServiceRow(index)" class="absolute -top-2.5 -right-2.5 w-9 h-9 bg-surface border border-line text-danger-700 rounded-full flex items-center justify-center shadow-xs hover:bg-danger-50 active:scale-[0.98] z-10 transition-[background-color,transform] duration-150">
                                                <i class="ph-bold ph-minus"></i>
                                            </button>
                                        
                                        <div class="mb-3 relative w-full">
                                            <input type="text" v-model="item.searchQuery" 
                                                   @focus="item.showDropdown = true; scrollToActive($event)" 
                                                   @input="item.showDropdown = true"
                                                   @blur="closeServiceDropdown(item)"
                                                   @keydown.tab="handleServiceKeydown($event, item, index)"
                                                   @keydown.enter.prevent="handleServiceKeydown($event, item, index)"
                                                   placeholder="🔍 Cari dan pilih layanan..."
                                                   required
                                                   class="service-input w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-surface border border-line outline-none text-sm font-bold text-ink-body focus:border-brand-500 focus:ring-2 focus:ring-brand-100 transition-[border-color,box-shadow] duration-150">
                                            
                                            <div v-if="item.showDropdown" class="absolute z-20 w-full mt-1 bg-surface border border-line rounded-xl shadow-md max-h-48 overflow-y-auto overflow-x-hidden">
                                                <div class="py-1.5 px-3 text-[0.6875rem] font-extrabold tracking-widest text-muted uppercase bg-surface-subtle border-b border-line">Layanan Kiloan</div>
                                                <div v-for="k in filteredKiloan(item.searchQuery)" :key="'K-'+k.ID" @mousedown.prevent="selectService(item, index, 'K-'+k.ID, k)" class="min-h-[44px] py-2 px-3 hover:bg-brand-50 cursor-pointer border-b border-surface-muted transition-colors duration-150">
                                                    <span class="font-bold block text-ink text-sm mb-0.5">{{ k['Nama Layanan'] }}</span>
                                                    <span class="text-[0.6875rem] font-bold text-brand-700 num-tabular">Rp {{ formatRupiah(k['Harga/Kg']) }} / Kg</span>
                                                </div>
                                                <div v-if="filteredKiloan(item.searchQuery).length === 0 && item.searchQuery" class="py-2 px-3 text-xs text-muted italic">Tidak ditemukan...</div>
                                                
                                                <div class="py-1.5 px-3 text-[0.6875rem] font-extrabold tracking-widest text-muted uppercase bg-surface-subtle border-b border-line border-t mt-1">Layanan Satuan</div>
                                                <div v-for="s in filteredSatuan(item.searchQuery)" :key="'S-'+s.ID" @mousedown.prevent="selectService(item, index, 'S-'+s.ID, s)" class="min-h-[44px] py-2 px-3 hover:bg-brand-50 cursor-pointer border-b border-surface-muted transition-colors duration-150">
                                                    <span class="font-bold block text-ink text-sm mb-0.5">{{ s['Nama Layanan'] }}</span>
                                                    <span class="text-[0.6875rem] font-bold text-brand-700 num-tabular">Rp {{ formatRupiah(s['Harga/Pcs']) }} / Pcs</span>
                                                </div>
                                                <div v-if="filteredSatuan(item.searchQuery).length === 0 && item.searchQuery" class="py-2 px-3 text-xs text-muted italic">Tidak ditemukan...</div>

                                                <template v-if="memberItems.length > 0">
                                                    <div class="py-1.5 px-3 text-[0.6875rem] font-extrabold tracking-widest text-brand-700 uppercase bg-brand-50 border-b border-brand-200 border-t mt-1">Paket Member (Tambah Kuota)</div>
                                                    <div v-for="m in filteredMember(item.searchQuery)" :key="'M-'+m.ID" @mousedown.prevent="selectService(item, index, 'M-'+m.ID, m)" class="min-h-[44px] py-2 px-3 hover:bg-brand-50 cursor-pointer border-b border-surface-muted transition-colors duration-150">
                                                        <span class="font-bold block text-ink text-sm mb-0.5">{{ m['Nama Paket'] }}</span>
                                                        <span class="text-[0.6875rem] font-bold text-brand-700 num-tabular">+{{ m['Kuota (Kg)'] }} Kg • Rp {{ formatRupiah(m['Harga']) }}</span>
                                                    </div>
                                                    <div v-if="filteredMember(item.searchQuery).length === 0 && item.searchQuery" class="py-2 px-3 text-xs text-muted italic">Tidak ditemukan...</div>
                                                </template>
                                            </div>
                                        </div>
                                        
                                        <div class="flex gap-3 items-end">
                                            <div class="w-1/3">
                                                <label class="block text-[0.6875rem] font-bold text-muted mb-1.5 uppercase">{{ item.type === 'Kiloan' ? 'Bobot (Kg)' : (item.type === 'Member' ? 'Qty (Paket)' : 'Qty (Pcs)') }}</label>
                                                <input type="number" step="any" min="1" v-model.number="item.qty" @focus="handleQtyFocus($event)" @input="calculateItemSubtotal(item)" @blur="finalizeItemQty(item)" @keydown.enter.prevent="finalizeItemQty(item); focusDiskon()" class="qty-input w-full min-h-[44px] px-3 py-2 rounded-xl bg-surface border border-line focus:border-brand-500 focus:ring-2 focus:ring-brand-100 outline-none text-sm font-black text-ink text-center num-tabular" :id="`qty-input-${index}`">
                                            </div>
                                            <div class="w-2/3">
                                                <label class="block text-[0.6875rem] font-bold text-muted mb-1.5 uppercase text-right">Subtotal</label>
                                                <div class="w-full min-h-[44px] flex items-center justify-end px-3 py-2 rounded-xl bg-surface-muted border border-line text-sm font-black text-ink tracking-tight num-tabular">
                                                    Rp {{ formatRupiah(item.subtotal) }}
                                                </div>
                                            </div>
                                        </div>
                                        <p v-if="item.type === 'Kiloan' && Number(item.qty) > 0 && Number(item.qty) < 1" class="text-[0.6875rem] font-bold text-warning-800 mt-1.5">
                                            Minimum perhitungan kiloan 1 Kg (otomatis dibulatkan menjadi 1 Kg).
                                        </p>
                                    </div>
                                </div>
                                
                                <button type="button" @click="addServiceRow" class="mt-4 w-full min-h-[44px] bg-brand-50 hover:bg-brand-100 text-brand-700 font-bold py-2.5 rounded-xl border border-brand-200 transition-[background-color,transform] duration-150 ease-smooth flex justify-center items-center text-sm shadow-xs active:scale-[0.98]">
                                    <i class="ph-bold ph-plus-circle mr-2 text-lg"></i> Tambah Layanan Lain
                                </button>

                                <div v-if="pewangiItems.length > 0" class="mt-4 pt-4 border-t border-line">
                                    <label class="block text-[0.6875rem] font-bold text-ink-body mb-1.5 uppercase">Pilihan Pewangi (Opsional)</label>
                                    <select v-model="formData.Pewangi" class="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-surface-subtle border border-line outline-none text-sm font-bold text-ink-body focus:border-brand-500 focus:ring-2 focus:ring-brand-100 transition-[border-color,box-shadow] duration-150">
                                        <option value="">- Default / Tanpa Pewangi Khusus -</option>
                                        <option v-for="pw in pewangiItems" :key="pw.ID" :value="pw['Nama Pewangi']">{{ pw['Nama Pewangi'] }}</option>
                                    </select>
                                </div>
                            </div>

                            <!-- Section Pembayaran & Dokumentasi -->
                            <div class="bg-surface p-5 rounded-2xl shadow-xs border border-line">
                                <h4 class="text-[0.6875rem] font-extrabold text-muted uppercase tracking-widest mb-4 flex items-center">
                                    <i class="ph-bold ph-money mr-2 text-brand-600"></i> Pembayaran & Dokumentasi
                                </h4>
                                
                                <div class="flex flex-row items-stretch gap-3 sm:gap-4">
                                    <!-- Foto Placeholder -->
                                    <div class="w-[35%] sm:w-1/4 flex-shrink-0 pt-[22px] sm:pt-0 relative">
                                        <label class="block text-[0.6875rem] font-bold text-ink-body mb-1.5 uppercase opacity-0 hidden sm:block">Foto</label>
                                        <div @click="takePicture" class="relative overflow-hidden w-full h-full min-h-[120px] border-2 border-dashed border-line-strong rounded-2xl flex items-center justify-center bg-surface-subtle group hover:border-brand-400 transition-colors duration-150 cursor-pointer" title="Ambil Foto Nota / Cucian">
                                            <input type="file" id="hiddenFileInput" accept="image/*" @change="handleFileChange" class="hidden">
                                            
                                            <img v-if="imagePreview" :src="imagePreview" width="120" height="120" loading="lazy" decoding="async" alt="Preview Foto" class="absolute inset-0 w-full h-full object-cover z-0">
                                            <div v-if="imagePreview" class="absolute inset-0 bg-ink/30 flex items-center justify-center z-0">
                                                <i class="ph-fill ph-check-circle text-white text-3xl sm:text-4xl"></i>
                                            </div>
                                            <button v-if="imagePreview" type="button" @click.stop="clearPhoto" title="Hapus Foto" class="absolute top-1.5 right-1.5 w-8 h-8 rounded-full bg-danger-600 text-white flex items-center justify-center shadow-xs z-10 hover:bg-danger-700 active:scale-[0.98]">
                                                <i class="ph-bold ph-x text-xs"></i>
                                            </button>

                                            <div v-else class="flex flex-col items-center justify-center text-muted group-hover:text-brand-700 transition-colors duration-150">
                                                <i class="ph-bold ph-camera text-3xl sm:text-4xl"></i>
                                            </div>
                                        </div>
                                    </div>
                                    
                                    <div class="flex-1 flex flex-col gap-3">
                                        <div>
                                            <label class="block text-[0.6875rem] font-bold text-ink-body mb-1.5 uppercase">Diskon (Rp)</label>
                                            <input type="number" min="0" :max="subtotalAll" v-model.number="formData.Diskon" @focus="scrollToActive($event)" @blur="sanitizeDiskonOnBlur" placeholder="Rp 0" class="diskon-input w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-surface-subtle border border-line outline-none text-sm font-bold focus:border-brand-500 focus:ring-2 focus:ring-brand-100 font-mono text-ink-body num-tabular">
                                        </div>
                                        <div>
                                            <label class="block text-[0.6875rem] font-bold text-ink-body mb-1.5 uppercase">Status Pembayaran</label>
                                            <select v-model="formData.Pembayaran" class="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-surface-subtle border border-line outline-none text-sm font-bold focus:border-brand-500 focus:ring-2 focus:ring-brand-100 text-ink-body">
                                                <option v-for="pOpt in PAYMENT_STATUSES.filter(x => x !== 'Potong Kuota')" :key="pOpt" :value="pOpt">{{ pOpt }}</option>
                                                <option v-if="(selectedCustomer && effectiveCustomerQuota > 0) || formData.Pembayaran === 'Potong Kuota'" value="Potong Kuota" class="font-bold text-brand-700">💎 Potong Kuota (Member)</option>
                                            </select>
                                        </div>
                                        <div v-if="formData.Pembayaran === 'Lunas' || formData.Pembayaran === 'DP'" class="fade-in">
                                            <label class="block text-[0.6875rem] font-bold text-ink-body mb-1.5 uppercase">Cara Bayar (Opsional)</label>
                                            <select v-model="formData['Cara Bayar']" class="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-surface-subtle border border-line outline-none text-sm font-bold focus:border-brand-500 focus:ring-2 focus:ring-brand-100 text-ink-body">
                                                <option v-for="mOpt in PAYMENT_METHODS" :key="mOpt" :value="mOpt">{{ mOpt || '- Pilih Cara Bayar -' }}</option>
                                            </select>
                                        </div>
                                        <div v-if="formData.Pembayaran === 'DP'" class="fade-in">
                                            <label class="block text-[0.6875rem] font-bold text-ink-body mb-1.5 uppercase num-tabular">Nominal DP (Maks Rp {{ formatRupiah(formData['Total Harga']) }})</label>
                                            <input type="number" min="0" :max="formData['Total Harga']" v-model.number="formData.DP" @focus="scrollToActive($event)" @blur="sanitizeDpOnBlur" placeholder="Rp 0" class="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-surface-subtle border border-line outline-none text-sm font-bold focus:border-brand-500 focus:ring-2 focus:ring-brand-100 font-mono text-ink-body num-tabular">
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </form>
                    </div>
                </div>
                
                <!-- Footer (Sticky) -->
                <div class="absolute bottom-0 left-0 w-full bg-surface border-t border-line py-3 px-4 sm:px-6 shadow-sm z-30 flex justify-center">
                    <div class="w-full max-w-3xl flex items-center justify-between gap-3">
                        <div class="flex flex-col pl-1">
                            <span class="text-[0.625rem] font-extrabold text-muted uppercase tracking-wider leading-none mb-0.5">{{ formData.Pembayaran === 'DP' ? 'SISA BAYAR' : 'TOTAL BIAYA' }}</span>
                            <span class="text-lg font-black text-ink tracking-tight leading-none num-tabular" :class="(formData.Pembayaran === 'Potong Kuota' && formData['Total Harga'] === 0) ? 'text-brand-700' : ''">
                                <span v-if="formData.Pembayaran === 'Potong Kuota' && totalPotonganMember > 0" class="text-xs text-muted line-through mr-1.5 font-bold tracking-normal block -mb-0.5">
                                    Rp {{ formatRupiah(subtotalAll - formData.Diskon) }}
                                </span>
                                Rp {{ formatRupiah(formData.Pembayaran === 'DP' ? formData['Sisa Bayar'] : formData['Total Harga']) }}
                            </span>
                        </div>
                        <button type="button" @click="saveTransaction" :disabled="isLoading" class="ui-btn-brand min-w-[132px] text-xs disabled:opacity-50">
                            <i v-if="isLoading" class="ph-bold ph-spinner animate-spin mr-1.5 text-base"></i>
                            <i v-else class="ph-bold ph-paper-plane-tilt mr-1.5 text-base"></i> SIMPAN
                        </button>
                    </div>
                </div>

            </div>
        </div>
        </Transition>
    </Teleport>
</template>

<style scoped>
</style>
