<script setup>
import { onMounted, ref, computed, watch } from 'vue';
import { Capacitor } from '@capacitor/core';
import { useAppStore } from './stores/useAppStore';
import { CapacitorUpdater } from '@capgo/capacitor-updater';
import { App as CapacitorApp } from '@capacitor/app';
import { useRouter } from 'vue-router';
import { BarcodeScanner } from '@capacitor-mlkit/barcode-scanning';
import { BluetoothSerial } from '@e-is/capacitor-bluetooth-serial';

const store = useAppStore();
const router = useRouter();
const pillDismissed = ref(false);
const showExitConfirmModal = ref(false);

const confirmExitApp = () => {
  showExitConfirmModal.value = false;
  CapacitorApp.exitApp();
};

const findTopmostOpenModalCloseButton = () => {
  const overlays = Array.from(document.querySelectorAll('.fixed.inset-0')).filter((el) => {
    if (!el || el.id === 'loading' || el.id === 'data-error-overlay' || el.id === 'exit-confirm-overlay') return false;
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  });

  let bestBtn = null;
  let bestZ = -Infinity;

  for (const overlay of overlays) {
    const icon = overlay.querySelector('button i.ph-x');
    const btn = icon ? icon.closest('button') : null;
    if (!btn) continue;
    const z = parseInt(window.getComputedStyle(overlay).zIndex, 10);
    const zScore = Number.isNaN(z) ? 0 : z;
    if (zScore >= bestZ) {
      bestZ = zScore;
      bestBtn = btn;
    }
  }
  return bestBtn;
};

watch(
  () => [store.isOffline, store.isDataStale, store.dataError],
  ([offline, stale, err]) => {
    if (offline || stale || err) {
      pillDismissed.value = false;
    }
  }
);

const staleStatusText = computed(() => {
  if (store.isSyncing) return 'Menyinkronkan data...';
  if (store.isOffline) return 'Offline — data mungkin belum terbaru';
  if (store.isDataStale) {
    if (store.dataError) return 'Data mungkin belum terbaru';
    if (store.cacheSavedAt) {
      const mins = Math.max(1, Math.floor((Date.now() - store.cacheSavedAt) / 60000));
      return `Cache ${mins} mnt lalu — belum tersinkron`;
    }
    return 'Data mungkin belum terbaru';
  }
  return '';
});

const retryInitialLoad = () => {
  store.fetchInitialData({ force: true });
};

const retryBackgroundSync = () => {
  pillDismissed.value = false;
  store.fetchInitialData({ force: true, background: true });
};

const handleFallbackLogout = async () => {
  await store.logoutUser('');
  router.replace('/');
};

onMounted(async () => {
  store.fetchInitialData();
  store.initBluetooth();
  
  // Set initial zoom
  document.documentElement.style.fontSize = store.appZoom + 'px';
  
  // Request All Permissions at Startup (as requested by user)
  const requestPermissions = async () => {
    if (!Capacitor.isNativePlatform()) return;
    
    const hasRequested = localStorage.getItem('permissions_requested');
    if (!hasRequested) {
      try {
        // Request Camera Permission for Barcode Scanner
        await BarcodeScanner.requestPermissions();
        // Request Bluetooth & Location Permissions
        await BluetoothSerial.enable();
        
        localStorage.setItem('permissions_requested', 'true');
      } catch (e) {
        console.warn("Failed to request permissions on startup", e);
      }
    }
  };
  requestPermissions();
  
  try {
    await CapacitorUpdater.notifyAppReady();
    
    // Check for self-hosted updates from Vercel
    const checkForUpdates = async () => {
      try {
        // Cache buster is important so it doesn't get a stale version.json
        const response = await fetch('https://wr-laundry.vercel.app/version.json', { cache: 'no-store' });
        if (!response.ok) return;
        const data = await response.json();
        
        const currentVersion = localStorage.getItem('app_version');
        if (data.version && data.version !== currentVersion) {
          console.log('New update found:', data.version);
          
          // Optionally notify user here (using custom toast/alert)
          // For now, it will silently download and apply
          const version = await CapacitorUpdater.download({
            url: `https://wr-laundry.vercel.app${data.url}`,
            version: data.version
          });
          
          localStorage.setItem('app_version', data.version);
          await CapacitorUpdater.set(version);
        }
      } catch (err) {
        console.error('Failed to check for updates', err);
      }
    };
    
    checkForUpdates();

  } catch (e) {
    console.log("CapacitorUpdater not available in web", e);
  }

  // Hardware Back Button Handler
  CapacitorApp.addListener('backButton', () => {
    if (showExitConfirmModal.value) {
      showExitConfirmModal.value = false;
      return;
    }

    // Tutup modal teratas yang sedang terbuka terlebih dahulu (semua jenis modal)
    const closeBtn = findTopmostOpenModalCloseButton();
    if (closeBtn) {
      closeBtn.click();
      return;
    }

    // Tutup drawer sidebar mobile bila sedang terbuka
    const sidebarBackdrop = document.querySelector('.fixed.inset-0.z-\\[50\\].md\\:hidden');
    if (sidebarBackdrop) {
      sidebarBackdrop.click();
      return;
    }

    const currentPath = router.currentRoute.value.path;
    // Di halaman utama / login / POS utama, minta konfirmasi sebelum keluar aplikasi
    if (currentPath === '/' || currentPath === '/admin' || currentPath === '/admin/staff') {
      showExitConfirmModal.value = true;
    } else {
      router.back();
    }
  });
});
</script>

<template>
  <div id="app-root" class="w-full flex overflow-hidden text-slate-800 font-sans antialiased bg-slate-50">
    <!-- GLOBAL LOADING -->
    <div v-if="store.isLoading" id="loading" class="fixed inset-0 bg-white/95 backdrop-blur-sm z-[110] flex flex-col items-center justify-center transition-opacity duration-300">
      <div id="loading-icon-box" class="w-16 h-16 bg-slate-800 rounded-2xl flex items-center justify-center mb-6 shadow-xl shadow-slate-900/20 animate-bounce overflow-hidden">
        <i class="ph-bold ph-washing-machine text-3xl text-white"></i>
      </div>
      <p class="text-slate-500 font-bold tracking-widest uppercase text-[0.625rem] text-center px-6">Menyiapkan Workspace...</p>
    </div>

    <!-- BLOCKING DATA ERROR (TIMEOUT / OFFLINE TANPA CACHE) -->
    <div v-else-if="store.dataError && !store.hasLoadedAnyData" id="data-error-overlay" class="fixed inset-0 bg-white/95 backdrop-blur-sm z-[110] flex flex-col items-center justify-center p-6 text-center">
      <div class="w-16 h-16 bg-rose-50 border border-rose-200 rounded-2xl flex items-center justify-center mb-5 shadow-sm">
        <i class="ph-bold ph-warning-circle text-3xl text-rose-500"></i>
      </div>
      <h2 class="text-base font-extrabold text-slate-800 mb-2">Gagal Memuat Data</h2>
      <p class="text-xs text-slate-500 max-w-xs leading-relaxed mb-6">{{ store.dataError }}</p>
      <div class="flex items-center gap-3">
        <button @click="retryInitialLoad" class="px-5 py-2.5 bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold rounded-xl shadow-sm active:scale-95 transition">
          <i class="ph-bold ph-arrows-clockwise mr-1.5"></i>Coba Lagi
        </button>
        <button v-if="store.firebaseUser" @click="handleFallbackLogout" class="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl active:scale-95 transition">
          Keluar Akun
        </button>
      </div>
    </div>

    <!-- INDIKATOR NON-BLOKING CACHE / OFFLINE / SINKRONISASI LATAR -->
    <div
      v-if="!store.isLoading && !(store.dataError && !store.hasLoadedAnyData) && store.firebaseUser && !pillDismissed && (store.isOffline || store.isDataStale || store.isSyncing)"
      class="fixed bottom-3 left-1/2 -translate-x-1/2 z-[95] flex items-center gap-2 px-3.5 py-2 rounded-full shadow-lg border text-[11px] font-semibold max-w-[92vw] backdrop-blur-md"
      :class="store.isSyncing ? 'bg-slate-900/90 text-white border-slate-700' : 'bg-amber-50/95 text-amber-900 border-amber-300'"
    >
      <i v-if="store.isSyncing" class="ph-bold ph-arrows-clockwise animate-spin text-teal-400 shrink-0"></i>
      <i v-else class="ph-bold ph-wifi-slash text-amber-600 shrink-0"></i>
      <span class="truncate">{{ staleStatusText }}</span>
      <button
        v-if="!store.isSyncing"
        @click="retryBackgroundSync"
        class="ml-1 px-2 py-0.5 rounded-full bg-amber-600 hover:bg-amber-700 text-white font-bold text-[10px] shrink-0 active:scale-95 transition"
      >
        Coba Lagi
      </button>
      <button
        v-if="!store.isSyncing"
        @click="pillDismissed = true"
        class="p-0.5 text-amber-700 hover:text-amber-900 shrink-0"
        title="Tutup"
      >
        <i class="ph-bold ph-x text-xs"></i>
      </button>
    </div>

    <!-- KONFIRMASI KELUAR APLIKASI (TOMBOL BACK DI HALAMAN UTAMA) -->
    <div v-if="showExitConfirmModal" id="exit-confirm-overlay" class="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[120] flex items-center justify-center p-5">
      <div class="bg-white rounded-3xl shadow-2xl max-w-xs w-full p-6 text-center border border-slate-100">
        <div class="w-12 h-12 mx-auto mb-3 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center">
          <i class="ph-bold ph-sign-out text-2xl"></i>
        </div>
        <h3 class="text-base font-black text-slate-800 mb-1">Keluar Aplikasi?</h3>
        <p class="text-xs text-slate-500 mb-5">Apakah Anda yakin ingin menutup aplikasi Waroenk Laundry?</p>
        <div class="flex gap-2.5">
          <button type="button" @click="showExitConfirmModal = false" class="flex-1 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold active:scale-95 transition">
            Batal
          </button>
          <button type="button" @click="confirmExitApp" class="flex-1 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-sm active:scale-95 transition">
            Keluar
          </button>
        </div>
      </div>
    </div>

    <!-- GLOBAL TOAST (placeholder, you can implement a useToast store later) -->
    <div id="toast" style="z-index: 99999;" class="fixed top-5 right-5 transform translate-x-[150%] transition-transform duration-300 flex items-center bg-slate-900 shadow-2xl rounded-2xl p-4 max-w-sm">
      <i class="ph-fill ph-check-circle text-emerald-400 text-2xl mr-3"></i>
      <span class="font-semibold text-white text-sm">Berhasil!</span>
    </div>

    <!-- ROUTER VIEW -->
    <router-view />
  </div>
</template>

<style>
/* Phosphor Icons CSS dibundel lokal melalui @phosphor-icons/web pada src/main.js */
</style>
