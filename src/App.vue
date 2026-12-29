<script setup>
import { onMounted, ref, computed, watch } from 'vue';
import { Capacitor } from '@capacitor/core';
import { useAppStore } from './stores/useAppStore';
import { CapacitorUpdater } from '@capgo/capacitor-updater';
import { App as CapacitorApp } from '@capacitor/app';
import { useRouter } from 'vue-router';

const store = useAppStore();
const router = useRouter();
// Pastikan atribut tema sinkron juga saat App di-mount langsung
try {
  const savedTheme = localStorage.getItem('waroenk_theme');
  document.documentElement.setAttribute('data-theme', savedTheme === 'kasirlaris' ? 'kasirlaris' : 'tosca');
} catch (_) {
  document.documentElement.setAttribute('data-theme', 'tosca');
}
const pillDismissed = ref(false);
const showExitConfirmModal = ref(false);
const isResettingLocalData = ref(false);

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
  () => [
    store.firebaseUser?.uid || store.firebaseUser?.UID,
    store.currentUser?.UID || store.currentUser?.ID,
    store.isLoading,
    store.isAuthTransitioning,
    Boolean(store.dataError && !store.hasLoadedAnyData),
    router?.currentRoute?.value?.path || '',
  ],
  ([fbUid, userId, loading, authTransitioning, blockingError, currentPath]) => {
    if (fbUid && userId && !loading && !authTransitioning && !blockingError && currentPath !== '/') {
      store.maybePromptInitialPermissions();
    }
  },
  { immediate: true }
);

watch(
  () => [store.isOffline, store.isDataStale, store.dataError, store.isAutoRetryingSync, store.syncRetryExhausted],
  ([offline, stale, err, retrying, exhausted]) => {
    if (offline || stale || err || retrying || exhausted) {
      pillDismissed.value = false;
    }
  }
);

const isRetryingStatus = computed(() => {
  return Boolean(
    !store.isOffline &&
    !store.hasFreshSync &&
    (store.isAutoRetryingSync || (store.isSyncing && store.dataError))
  );
});

const isExhaustedErrorPill = computed(() => {
  return Boolean(!store.isOffline && !store.hasFreshSync && store.dataError && store.syncRetryExhausted && !isRetryingStatus.value);
});

const staleStatusText = computed(() => {
  if (store.isOffline) return 'Offline — data mungkin belum terbaru';
  if (isRetryingStatus.value) return 'Sedang memuat data...';
  if (isExhaustedErrorPill.value) return 'Gagal sinkron — data mungkin belum terbaru';
  if (store.isDataStale && !store.hasFreshSync) {
    if (store.cacheSavedAt) {
      const mins = Math.max(1, Math.floor((Date.now() - store.cacheSavedAt) / 60000));
      return `Cache ${mins} mnt lalu — belum tersinkron`;
    }
    return 'Data mungkin belum terbaru';
  }
  return '';
});

const showStatusPill = computed(() => {
  if (store.isLoading || (store.dataError && !store.hasLoadedAnyData)) return false;
  if (!(store.firebaseUser || store.currentUser) || pillDismissed.value) return false;
  if (store.isOffline) return true;
  if (isRetryingStatus.value) return true;
  // Sembunyikan pill saat sinkronisasi latar awal berjalan normal atau data sudah segar
  if (store.isSyncing || store.hasFreshSync) return false;
  return Boolean(isExhaustedErrorPill.value || store.isDataStale);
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

const handleResetLocalData = async () => {
  if (isResettingLocalData.value) return;
  isResettingLocalData.value = true;
  try {
    await store.resetLocalDataAndReload();
  } finally {
    isResettingLocalData.value = false;
  }
};

onMounted(async () => {
  store.initBluetooth();
  store.fetchInitialData();
  
  // Set initial zoom
  document.documentElement.style.fontSize = store.appZoom + 'px';
  
  // Izin kamera & bluetooth tidak diminta sebelum login; dipicu setelah login pertama bila belum aktif.
  try {
    if (Capacitor.isNativePlatform()) {
      await CapacitorUpdater.notifyAppReady();
    }
    
    // Check for self-hosted updates from Vercel setelah first paint stabil
    const checkForUpdates = async () => {
      try {
        const response = await fetch('https://wr-laundry.vercel.app/version.json', { cache: 'no-store' });
        if (!response.ok) return;
        const data = await response.json();
        
        const currentVersion = localStorage.getItem('app_version');
        if (data.version && data.version !== currentVersion) {
          console.log('New update found:', data.version);
          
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
    
    setTimeout(checkForUpdates, 1500);

  } catch (e) {
    console.log("CapacitorUpdater not available in web", e);
  }

  // Hardware Back Button Handler
  CapacitorApp.addListener('backButton', () => {
    if (showExitConfirmModal.value) {
      showExitConfirmModal.value = false;
      return;
    }

    if (store.isPermissionOnboardingOpen && !store.isRequestingPermissions) {
      store.dismissInitialPermissions();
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
  <div id="app-root" class="w-full flex overflow-hidden text-ink font-sans antialiased bg-surface-subtle">
    <!-- GLOBAL LOADING -->
    <div v-if="store.isLoading" id="loading" class="fixed inset-0 bg-surface-subtle z-[110] flex flex-col items-center justify-center transition-opacity duration-200">
      <div id="loading-icon-box" class="w-16 h-16 bg-ink rounded-2xl flex items-center justify-center mb-6 shadow-sm animate-bounce overflow-hidden">
        <i class="ph-bold ph-washing-machine text-3xl text-white"></i>
      </div>
      <p class="text-muted font-bold tracking-widest uppercase text-[0.6875rem] text-center px-6">Menyiapkan Workspace...</p>
    </div>

    <!-- BLOCKING DATA ERROR (TIMEOUT / OFFLINE TANPA CACHE) -->
    <div v-else-if="store.dataError && !store.hasLoadedAnyData" id="data-error-overlay" class="fixed inset-0 bg-surface-subtle z-[110] flex flex-col items-center justify-center p-6 text-center">
      <div class="w-16 h-16 bg-danger-50 border border-danger-200 rounded-2xl flex items-center justify-center mb-5 shadow-xs">
        <i class="ph-bold ph-warning-circle text-3xl text-danger-600"></i>
      </div>
      <h2 class="text-base font-extrabold text-ink mb-2">Gagal Memuat Data</h2>
      <p class="text-xs text-muted max-w-xs leading-relaxed mb-3">{{ store.dataError }}</p>
      <p
        id="data-error-code"
        class="text-[0.6875rem] font-mono font-bold text-danger-700 bg-danger-50 border border-danger-200 px-2.5 py-1 rounded-lg mb-6"
      >
        Kode: {{ store.dataErrorCode || 'UNKNOWN' }}
      </p>
      <div class="flex flex-wrap items-center justify-center gap-3 max-w-md">
        <button @click="retryInitialLoad" :disabled="isResettingLocalData" class="min-h-[44px] px-5 py-2.5 bg-brand-700 hover:bg-brand-800 text-white text-xs font-bold rounded-xl shadow-xs active:scale-[0.98] transition-[background-color,transform] duration-150 ease-smooth disabled:opacity-60">
          <i class="ph-bold ph-arrows-clockwise mr-1.5"></i>Coba Lagi
        </button>
        <button
          id="btn-reset-local-data"
          @click="handleResetLocalData"
          :disabled="isResettingLocalData"
          class="min-h-[44px] px-4 py-2.5 bg-danger-50 hover:bg-danger-100 border border-danger-200 text-danger-700 text-xs font-bold rounded-xl shadow-xs active:scale-[0.98] transition-[background-color,transform] duration-150 ease-smooth disabled:opacity-60"
        >
          <i class="ph-bold ph-trash mr-1.5"></i>{{ isResettingLocalData ? 'Membersihkan...' : 'Hapus Data Lokal & Muat Ulang' }}
        </button>
        <button v-if="store.firebaseUser" @click="handleFallbackLogout" :disabled="isResettingLocalData" class="min-h-[44px] px-4 py-2.5 bg-surface-muted hover:bg-line text-ink-body text-xs font-bold rounded-xl active:scale-[0.98] transition-[background-color,transform] duration-150 ease-smooth disabled:opacity-60">
          Keluar Akun
        </button>
      </div>
    </div>

    <!-- INDIKATOR NON-BLOKING CACHE / OFFLINE / RETRY / ERROR -->
    <div
      v-if="showStatusPill"
      id="status-sync-pill"
      class="fixed bottom-3 left-1/2 -translate-x-1/2 z-[95] flex items-center gap-2 px-3.5 py-2 rounded-full shadow-md border text-[11px] font-semibold max-w-[92vw]"
      :class="isRetryingStatus
        ? 'bg-brand-50 text-brand-800 border-brand-200'
        : isExhaustedErrorPill
          ? 'bg-danger-50 text-danger-800 border-danger-200'
          : 'bg-warning-50 text-warning-800 border-warning-200'"
    >
      <i
        :class="[
          'ph-bold shrink-0',
          isRetryingStatus
            ? 'ph-spinner animate-spin text-brand-700'
            : store.isOffline
              ? 'ph-wifi-slash text-warning-700'
              : isExhaustedErrorPill
                ? 'ph-warning-circle text-danger-700'
                : 'ph-clock-countdown text-warning-700'
        ]"
      ></i>
      <span class="truncate">{{ staleStatusText }}</span>
      <button
        v-if="!isRetryingStatus"
        @click="retryBackgroundSync"
        class="ml-1 px-2.5 py-1 rounded-full text-white font-bold text-[10px] shrink-0 active:scale-[0.98] transition-[background-color,transform] duration-150"
        :class="isExhaustedErrorPill ? 'bg-danger-700 hover:bg-danger-800' : 'bg-warning-700 hover:bg-warning-800'"
      >
        Coba Lagi
      </button>
      <button
        @click="pillDismissed = true"
        class="w-7 h-7 flex items-center justify-center rounded-full hover:bg-black/5 shrink-0 transition-colors duration-150"
        :class="isRetryingStatus ? 'text-brand-800' : isExhaustedErrorPill ? 'text-danger-800' : 'text-warning-800'"
        title="Tutup"
      >
        <i class="ph-bold ph-x text-xs"></i>
      </button>
    </div>

    <!-- DIALOG PENJELASAN IZIN AWAL SETELAH LOGIN PERTAMA -->
    <Transition name="modal-fade">
      <div
        v-if="store.isPermissionOnboardingOpen"
        id="permission-onboarding-modal"
        class="fixed inset-0 bg-ink/60 z-[10010] flex items-center justify-center p-5"
      >
        <div class="bg-surface rounded-2xl shadow-md max-w-sm w-full p-5 border border-line modal-panel">
          <div class="flex items-center gap-3 mb-3">
            <div class="w-11 h-11 rounded-2xl bg-tosca-glass text-white flex items-center justify-center shrink-0">
              <i class="ph-bold ph-shield-check text-xl"></i>
            </div>
            <div>
              <h3 class="text-base font-black text-ink leading-tight">Izin Perangkat Diperlukan</h3>
              <p class="text-[0.6875rem] text-muted font-medium">Untuk kelancaran operasional kasir</p>
            </div>
          </div>
          <p class="text-xs text-ink-body leading-relaxed mb-3.5">
            Waroenk Laundry hanya meminta 2 izin berikut dan tetap bisa dipakai meski ditolak:
          </p>
          <div class="space-y-2.5 mb-5">
            <div class="p-3 rounded-xl bg-surface-subtle border border-line flex items-start gap-2.5">
              <span class="w-8 h-8 rounded-lg bg-brand-50 border border-brand-200 text-brand-700 flex items-center justify-center shrink-0">
                <i class="ph-bold ph-camera text-base"></i>
              </span>
              <div class="min-w-0">
                <p class="text-xs font-bold text-ink">Kamera</p>
                <p class="text-[0.6875rem] text-muted leading-snug">Untuk scan barcode nota dan memfoto cucian/timbangan.</p>
              </div>
            </div>
            <div class="p-3 rounded-xl bg-surface-subtle border border-line flex items-start gap-2.5">
              <span class="w-8 h-8 rounded-lg bg-brand-50 border border-brand-200 text-brand-700 flex items-center justify-center shrink-0">
                <i class="ph-bold ph-bluetooth text-base"></i>
              </span>
              <div class="min-w-0">
                <p class="text-xs font-bold text-ink">Bluetooth / Perangkat di Sekitar</p>
                <p class="text-[0.6875rem] text-muted leading-snug">Untuk mencari dan menghubungkan printer thermal struk.</p>
              </div>
            </div>
          </div>
          <div class="flex gap-2.5">
            <button
              id="btn-skip-permissions"
              type="button"
              @click="store.dismissInitialPermissions()"
              :disabled="store.isRequestingPermissions"
              class="flex-1 min-h-[44px] py-2.5 rounded-xl bg-surface-muted hover:bg-line text-ink-body text-xs font-bold active:scale-[0.98] transition-[background-color,transform] duration-150 disabled:opacity-60"
            >
              Nanti Saja
            </button>
            <button
              id="btn-allow-permissions"
              type="button"
              @click="store.confirmInitialPermissions()"
              :disabled="store.isRequestingPermissions"
              class="flex-[1.3] min-h-[44px] py-2.5 rounded-xl bg-tosca-glass hover:brightness-105 text-white text-xs font-bold active:scale-[0.98] transition-[filter,transform] duration-150 disabled:opacity-60 flex items-center justify-center gap-1.5"
            >
              <i v-if="store.isRequestingPermissions" class="ph-bold ph-spinner animate-spin"></i>
              <span>{{ store.isRequestingPermissions ? 'Meminta Izin...' : 'Izinkan Sekarang' }}</span>
            </button>
          </div>
        </div>
      </div>
    </Transition>

    <!-- KONFIRMASI KELUAR APLIKASI (TOMBOL BACK DI HALAMAN UTAMA) -->
    <Transition name="modal-fade">
      <div v-if="showExitConfirmModal" id="exit-confirm-overlay" class="fixed inset-0 bg-ink/60 z-[120] flex items-center justify-center p-5">
        <div class="bg-surface rounded-2xl shadow-md max-w-xs w-full p-6 text-center border border-line modal-panel">
          <div class="w-12 h-12 mx-auto mb-3 rounded-2xl bg-danger-50 text-danger-700 flex items-center justify-center">
            <i class="ph-bold ph-sign-out text-2xl"></i>
          </div>
          <h3 class="text-base font-black text-ink mb-1">Keluar Aplikasi?</h3>
          <p class="text-xs text-muted mb-5">Apakah Anda yakin ingin menutup aplikasi Waroenk Laundry?</p>
          <div class="flex gap-2.5">
            <button type="button" @click="showExitConfirmModal = false" class="flex-1 min-h-[44px] py-2.5 rounded-xl bg-surface-muted hover:bg-line text-ink-body text-xs font-bold active:scale-[0.98] transition-[background-color,transform] duration-150">
              Batal
            </button>
            <button type="button" @click="confirmExitApp" class="flex-1 min-h-[44px] py-2.5 rounded-xl bg-danger-600 hover:bg-danger-700 text-white text-xs font-bold shadow-xs active:scale-[0.98] transition-[background-color,transform] duration-150">
              Keluar
            </button>
          </div>
        </div>
      </div>
    </Transition>

    <!-- GLOBAL TOAST -->
    <div id="toast" style="z-index: 99999;" class="fixed top-5 right-5 transform translate-x-[150%] transition-transform duration-150 ease-smooth flex items-center bg-ink border border-ink-secondary shadow-md rounded-2xl p-4 max-w-sm">
      <i class="ph-fill ph-check-circle text-success-500 text-2xl mr-3"></i>
      <span class="font-semibold text-white text-sm">Berhasil!</span>
    </div>

    <!-- ROUTER VIEW -->
    <router-view v-slot="{ Component, route }">
      <Transition name="page-fade" mode="out-in">
        <component :is="Component" :key="route.matched[0]?.path || route.path" />
      </Transition>
    </router-view>
  </div>
</template>

<style>
/* Phosphor Icons CSS dibundel lokal melalui @phosphor-icons/web pada src/main.js */
</style>
