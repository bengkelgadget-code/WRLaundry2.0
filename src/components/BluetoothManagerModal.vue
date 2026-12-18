<script setup>
import { ref, watch } from 'vue';
import { BluetoothSerial } from '@e-is/capacitor-bluetooth-serial';
import { useAppStore } from '../stores/useAppStore';
import {
  prepareBluetoothAdapter,
  BT_PERMISSION_DENIED_MESSAGE,
  BT_DISABLED_MESSAGE,
  BT_DEVICE_NOT_FOUND_MESSAGE,
} from '../utils/appPermissions';

const props = defineProps({
  isOpen: Boolean,
});

const emit = defineEmits(['close']);

const store = useAppStore();
const devices = ref([]);
const isScanning = ref(false);
const isConnecting = ref(false);
const connectionError = ref('');
const connectionErrorType = ref('');

const close = () => {
  emit('close');
};

const classifyBluetoothError = (err, fallbackMessage, fallbackType) => {
  const raw = String(err?.message || err || '').toLowerCase();
  if (raw.includes('permission')) {
    return { type: 'permission_denied', message: BT_PERMISSION_DENIED_MESSAGE };
  }
  if (raw.includes('disabled') || raw.includes('not enabled')) {
    return { type: 'bluetooth_disabled', message: BT_DISABLED_MESSAGE };
  }
  if (raw.includes('not found') || raw.includes('no device')) {
    return { type: 'device_not_found', message: BT_DEVICE_NOT_FOUND_MESSAGE };
  }
  return { type: fallbackType, message: fallbackMessage };
};

const loadPairedDevices = async () => {
  isScanning.value = true;
  connectionError.value = '';
  connectionErrorType.value = '';
  try {
    // Cek & minta izin runtime Bluetooth ('bluetooth-31' untuk Android 12+) SEBELUM isEnabled()/scan()
    const readiness = await prepareBluetoothAdapter();
    if (!readiness.ok) {
      devices.value = [];
      connectionError.value = readiness.message;
      connectionErrorType.value = readiness.reason;
      return;
    }

    const result = await BluetoothSerial.scan();
    devices.value = Array.isArray(result?.devices) ? result.devices : [];
  } catch (err) {
    console.error(err);
    const classified = classifyBluetoothError(
      err,
      'Gagal memindai perangkat Bluetooth. Pastikan Bluetooth menyala dan printer sudah di-pairing di pengaturan HP.',
      'scan_failed'
    );
    connectionErrorType.value = classified.type;
    connectionError.value = classified.message;
  } finally {
    isScanning.value = false;
  }
};

const connectDevice = async (device) => {
  isConnecting.value = true;
  connectionError.value = '';
  connectionErrorType.value = '';
  try {
    const readiness = await prepareBluetoothAdapter();
    if (!readiness.ok) {
      connectionError.value = readiness.message;
      connectionErrorType.value = readiness.reason;
      return;
    }

    // Attempt to disconnect first just in case
    try { await BluetoothSerial.disconnect(); } catch (_) {}

    await BluetoothSerial.connect({ address: device.address });
    store.setPrinter(device);
    close();
  } catch (err) {
    console.error(err);
    const classified = classifyBluetoothError(
      err,
      'Gagal terhubung ke ' + (device?.name || 'printer') + '. Pastikan printer menyala, dalam jangkauan, dan sudah di-pairing.',
      'connect_failed'
    );
    connectionErrorType.value = classified.type;
    connectionError.value = classified.message;
  } finally {
    isConnecting.value = false;
  }
};

const disconnectDevice = async () => {
  try {
    await BluetoothSerial.disconnect();
  } catch (e) {}
  store.setPrinter(null);
};

watch(() => props.isOpen, (newVal) => {
  if (newVal) {
    loadPairedDevices();
  }
});
</script>

<template>
  <Teleport to="body">
    <Transition name="modal-fade">
    <div v-if="isOpen" id="bluetooth-manager-modal" class="fixed inset-0 z-[10020] flex items-center justify-center p-4">
      <div class="absolute inset-0 bg-ink/60" @click="close"></div>
      <div class="modal-panel relative bg-surface rounded-2xl shadow-md border border-line w-full max-w-sm flex flex-col overflow-hidden">
      <!-- Header -->
      <div class="px-5 py-4 border-b border-brand-200 flex justify-between items-center bg-brand-50 z-20">
        <div class="flex items-center gap-2.5">
            <span class="w-9 h-9 rounded-xl bg-tosca-glass text-white flex items-center justify-center text-lg shrink-0"><i class="ph-bold ph-printer"></i></span>
            <h3 class="text-lg font-black text-ink tracking-tight">Printer Bluetooth</h3>
        </div>
        <button type="button" @click="close" class="w-11 h-11 bg-surface border border-line text-muted rounded-full flex items-center justify-center hover:bg-danger-50 hover:text-danger-700 active:scale-[0.98] transition-[background-color,color,transform] duration-150">
            <i class="ph-bold ph-x text-lg"></i>
        </button>
      </div>

      <!-- Body -->
      <div class="p-5 overflow-y-auto max-h-[60vh] bg-surface-subtle">
        <!-- Current connected -->
        <div v-if="store.connectedPrinter" class="mb-5 bg-brand-50 border border-brand-200 rounded-2xl p-4 flex items-center justify-between gap-3">
            <div class="min-w-0">
                <p class="text-[0.6875rem] font-bold text-brand-700 uppercase tracking-wider mb-1">Terkoneksi Saat Ini</p>
                <p class="font-bold text-ink truncate">{{ store.connectedPrinter.name }}</p>
                <p class="text-xs text-muted font-mono num-tabular">{{ store.connectedPrinter.address }}</p>
            </div>
            <button @click="disconnectDevice" class="w-11 h-11 rounded-xl bg-danger-50 border border-danger-200 text-danger-700 flex items-center justify-center hover:bg-danger-100 active:scale-[0.98] transition-[background-color,transform] duration-150 shrink-0" title="Putuskan">
                <i class="ph-bold ph-power text-lg"></i>
            </button>
        </div>

        <div class="flex justify-between items-center mb-3 gap-2">
            <p class="text-xs font-bold text-muted uppercase tracking-wider">Perangkat Tersimpan (Paired)</p>
            <button @click="loadPairedDevices" class="min-h-[36px] px-2.5 rounded-lg text-brand-700 hover:bg-brand-50 text-xs font-bold flex items-center gap-1.5 transition-[background-color,color] duration-150">
                <i class="ph-bold ph-arrows-clockwise" :class="{'animate-spin': isScanning}"></i> Refresh
            </button>
        </div>

        <div id="bluetooth-pairing-hint" class="mb-3 p-3 rounded-xl bg-info-50 border border-info-200 text-xs text-ink-body font-medium leading-relaxed flex items-start gap-2">
            <i class="ph-bold ph-info text-info-700 text-base shrink-0 mt-0.5"></i>
            <span>Printer belum muncul di daftar? Pastikan printer sudah dipasangkan (<strong>pairing</strong>) lewat Pengaturan Bluetooth Android HP Anda terlebih dahulu, lalu tekan <strong>Refresh</strong>.</span>
        </div>
        
        <div
          v-if="connectionError"
          id="bluetooth-error-box"
          :data-error-type="connectionErrorType"
          class="mb-4 p-3 bg-danger-50 text-danger-700 text-sm rounded-xl border border-danger-200 flex items-start gap-2"
        >
            <i class="ph-fill ph-warning-circle text-lg mt-0.5 shrink-0"></i>
            <div class="space-y-0.5 min-w-0">
                <p class="text-xs font-extrabold uppercase tracking-wider">
                  {{ connectionErrorType === 'permission_denied'
                    ? 'Izin Perangkat di Sekitar Ditolak'
                    : connectionErrorType === 'bluetooth_disabled'
                      ? 'Bluetooth HP Sedang Mati'
                      : connectionErrorType === 'device_not_found'
                        ? 'Perangkat Tidak Ditemukan'
                        : 'Koneksi / Pemindaian Gagal' }}
                </p>
                <p class="text-xs leading-relaxed">{{ connectionError }}</p>
            </div>
        </div>

        <div v-if="!connectionError && devices.length === 0 && !isScanning" id="bluetooth-empty-state" class="text-center py-8">
            <div class="w-16 h-16 bg-surface-muted rounded-full flex items-center justify-center mx-auto mb-3 text-muted">
                <i class="ph-bold ph-bluetooth text-2xl"></i>
            </div>
            <p class="text-ink-body font-semibold text-sm">Perangkat printer tidak ditemukan.</p>
            <p class="text-xs text-muted mt-1">Pastikan printer menyala dan sudah di-pairing lewat Pengaturan Bluetooth HP Anda terlebih dahulu, lalu tekan Refresh.</p>
        </div>

        <div v-else-if="devices.length > 0" class="space-y-2.5">
            <div v-for="device in devices" :key="device.address" 
                 @click="connectDevice(device)"
                 class="min-h-[56px] bg-surface border border-line rounded-2xl p-4 flex items-center justify-between cursor-pointer hover:border-brand-400 hover:shadow-xs transition-[border-color,box-shadow,transform] duration-150 active:scale-[0.98]"
                 :class="{'opacity-50 pointer-events-none': isConnecting}">
                <div class="flex items-center gap-3 min-w-0">
                    <div class="w-10 h-10 rounded-full bg-surface-muted text-muted flex items-center justify-center shrink-0">
                        <i class="ph-bold ph-printer"></i>
                    </div>
                    <div class="min-w-0">
                        <p class="font-bold text-ink text-sm truncate">{{ device.name || 'Unknown Device' }}</p>
                        <p class="text-xs text-muted font-mono num-tabular">{{ device.address }}</p>
                    </div>
                </div>
                <div v-if="isConnecting && store.connectedPrinter?.address !== device.address" class="text-brand-600 shrink-0">
                    <i class="ph-bold ph-spinner animate-spin text-xl"></i>
                </div>
                <div v-else class="w-7 h-7 rounded-full border border-line flex items-center justify-center shrink-0">
                    <i class="ph-bold ph-caret-right text-muted text-xs"></i>
                </div>
            </div>
        </div>
      </div>
    </div>
    </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
</style>
