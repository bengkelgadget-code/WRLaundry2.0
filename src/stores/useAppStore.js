import { defineStore } from 'pinia';
import { initializeApp, getApps } from 'firebase/app';
import {
    getDatabase,
    ref,
    set,
    get,
    onValue,
    remove,
    update,
    query,
    orderByKey,
    startAt,
    startAfter,
    endAt,
    endBefore,
    limitToFirst,
    limitToLast,
    onChildAdded,
    onChildChanged,
    onChildRemoved,
    runTransaction,
    goOnline
} from 'firebase/database';
import {
    shouldOfferPermissionOnboarding,
    runSequentialPermissionOnboarding,
    markPermissionOnboardingDone,
    clearPermissionOnboardingFlag
} from '../utils/appPermissions';

export const PAYMENT_STATUSES = ['Belum Lunas', 'Lunas', 'DP', 'Potong Kuota'];
export const TX_STATUSES = ['Proses', 'Selesai', 'Diambil', 'Batal'];
export const PAYMENT_METHODS = ['', 'Cash', 'Transfer', 'QRIS'];

const TX_LEGACY_PREFIX_END = 'TX-1790\uf8ff';
const TX_MODERN_PREFIX_START = 'TX-1791';

export const parseWaktuMasukDate = (dateStr) => {
    if (!dateStr) return null;
    const raw = String(dateStr).trim();
    if (!raw) return null;

    // 1. Format Indonesia DD/MM/YYYY[, HH.mm.ss] atau DD-MM-YYYY atau DD.MM.YYYY
    const dmyMatch = raw.match(
        /^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})(?:[,\sT]+(\d{1,2})[.:](\d{1,2})(?:[.:](\d{1,2}))?)?/
    );
    if (dmyMatch) {
        const day = parseInt(dmyMatch[1], 10);
        const month = parseInt(dmyMatch[2], 10) - 1;
        const year = parseInt(dmyMatch[3], 10);
        const hour = dmyMatch[4] !== undefined ? parseInt(dmyMatch[4], 10) : 0;
        const minute = dmyMatch[5] !== undefined ? parseInt(dmyMatch[5], 10) : 0;
        const second = dmyMatch[6] !== undefined ? parseInt(dmyMatch[6], 10) : 0;
        const dt = new Date(year, month, day, hour, minute, second);
        if (
            !Number.isNaN(dt.getTime()) &&
            dt.getFullYear() === year &&
            dt.getMonth() === month &&
            dt.getDate() === day
        ) {
            return dt;
        }
    }

    // 2. Format ISO YYYY-MM-DD (parsing lokal jika tanpa zona waktu agar tidak bergeser hari)
    const ymdMatch = raw.match(
        /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?(.*)$/
    );
    if (ymdMatch) {
        const tail = (ymdMatch[7] || '').trim();
        if (tail && (tail.startsWith('Z') || tail.startsWith('+') || tail.startsWith('-') || tail.startsWith('.'))) {
            const isoDt = new Date(raw);
            if (!Number.isNaN(isoDt.getTime())) return isoDt;
        }
        const year = parseInt(ymdMatch[1], 10);
        const month = parseInt(ymdMatch[2], 10) - 1;
        const day = parseInt(ymdMatch[3], 10);
        const hour = ymdMatch[4] !== undefined ? parseInt(ymdMatch[4], 10) : 0;
        const minute = ymdMatch[5] !== undefined ? parseInt(ymdMatch[5], 10) : 0;
        const second = ymdMatch[6] !== undefined ? parseInt(ymdMatch[6], 10) : 0;
        const dt = new Date(year, month, day, hour, minute, second);
        if (
            !Number.isNaN(dt.getTime()) &&
            dt.getFullYear() === year &&
            dt.getMonth() === month &&
            dt.getDate() === day
        ) {
            return dt;
        }
    }

    const fallback = new Date(raw);
    return Number.isNaN(fallback.getTime()) ? null : fallback;
};

export const parseWaktuMasukMs = (dateStr) => {
    const d = parseWaktuMasukDate(dateStr);
    return d ? d.getTime() : 0;
};

export const extractNumericPartFromId = (idVal) => {
    const raw = String(idVal || '');
    const parts = raw.split('-');
    if (parts.length >= 2) {
        const primary = parseInt(parts[1].replace(/[^0-9]/g, ''), 10);
        if (!Number.isNaN(primary)) return primary;
    }
    return parseInt(raw.replace(/[^0-9]/g, ''), 10) || 0;
};

export const getProduksiSortTimestampMs = (tx) => {
    const waktuMs = parseWaktuMasukMs(tx?.['Waktu Masuk']);
    if (waktuMs > 0) return waktuMs;

    // Fallback ke timestamp di dalam ID (mis. TX-17968...-AbCd) jika tanggal kosong/rusak
    const numId = extractNumericPartFromId(tx?.['ID']);
    if (numId >= 1000000000000) return numId;
    if (numId >= 1000000000) return numId * 1000;
    return numId;
};

export const sortProduksiListByWaktuDesc = (arr) => {
    if (!Array.isArray(arr)) return arr;
    return [...arr].sort((a, b) => {
        const timeDiff = getProduksiSortTimestampMs(b) - getProduksiSortTimestampMs(a);
        if (timeDiff !== 0) return timeDiff;
        const idDiff = extractNumericPartFromId(b?.['ID']) - extractNumericPartFromId(a?.['ID']);
        if (idDiff !== 0) return idDiff;
        return String(b?.['ID'] || '').localeCompare(String(a?.['ID'] || ''));
    });
};

export const isProduksiRecordShape = (item) => Boolean(
    item &&
    typeof item === 'object' &&
    (
        item['Waktu Masuk'] !== undefined ||
        item['No Nota'] !== undefined ||
        String(item.ID || '').startsWith('TX-')
    )
);
import {
    getAuth,
    onAuthStateChanged,
    signInWithEmailAndPassword,
    createUserWithEmailAndPassword,
    signOut,
    updatePassword
} from 'firebase/auth';
import { getCloudinaryConfig, uploadToCloudinary } from '../utils/cloudinary';
import {
    RECOVERY_KEYS,
    MAX_SYNC_OP_ATTEMPTS,
    isDefinitiveAuthError,
    classifyErrorCode,
    isValidSyncQueueOp,
    appendQuarantineEntry,
    runOneTimeOtaStateMigration,
    resetAllLocalAppState
} from '../utils/localStateRecovery';
import {
    PHOTO_MIGRATION_BATCH_SIZE,
    createDefaultPhotoMigrationState,
    loadPhotoMigrationState,
    savePhotoMigrationState,
    clearPhotoMigrationState,
    isBase64PhotoValue,
    isRemotePhotoUrl,
    measureUtf8Bytes
} from '../utils/photoMigration';

const firebaseConfig = {
    apiKey: "AIzaSyBbTTYAroluZ3UYMPgnoxLYn1aqPFq9Wik",
    authDomain: "kasirwaroeng-laundry.firebaseapp.com",
    projectId: "kasirwaroeng-laundry",
    storageBucket: "kasirwaroeng-laundry.firebasestorage.app",
    messagingSenderId: "496085821478",
    appId: "1:496085821478:web:420e0e871de41ccf409ee7",
    measurementId: "G-832ZC51E2V",
    databaseURL: "https://kasirwaroeng-laundry-default-rtdb.asia-southeast1.firebasedatabase.app/" 
};

// Initialize Firebase
const firebaseApp = initializeApp(firebaseConfig);
const database = getDatabase(firebaseApp);
const auth = getAuth(firebaseApp);

const APP_CACHE_KEY = RECOVERY_KEYS.APP_CACHE;
const APP_CACHE_BACKUP_KEY = RECOVERY_KEYS.APP_CACHE_BACKUP;
const SYNC_QUEUE_KEY = RECOVERY_KEYS.SYNC_QUEUE;
const CACHE_STALE_MS = 5 * 60 * 1000; // Cache > 5 menit dianggap basi bila belum tersinkron ulang
const AUTH_TIMEOUT_MS = 10000;
const FIREBASE_TIMEOUT_MS = 15000;
const WRITE_TIMEOUT_MS = 8000;
const USERS_CHECK_TIMEOUT_MS = 6000;
const DEFAULT_PRODUKSI_LIMIT = 100;
const PRODUKSI_STEP_SIZE = 200;
const MAX_PERIOD_COVERAGE_BATCHES = 10;
const MASTER_COLLECTION_KEYS = ['pelanggan', 'waktu', 'kiloan', 'satuan', 'pewangi', 'member', 'users'];
const SYNC_RETRY_DELAYS_MS = [5000, 15000, 30000];

let authStateUnsubscribe = null;
let activeUsersWatcherUnsubscribe = null;
let appDataListenerUnsubscribe = null;
let masterListenersUnsubs = [];
let produksiListenersUnsubs = [];
let inFlightInitialPromise = null;
let inFlightSoftRefreshPromise = null;
let inFlightCoveragePromise = null;
let inFlightBgAuthPromise = null;
let bgAuthRunSeq = 0;
let authTransitionDepth = 0;
let inFlightPhotoMigrationPromise = null;
let photoMigrationPauseRequested = false;
let cacheSaveTimer = null;
let syncQueueTimer = null;
let syncRetryTimer = null;
let masterListenersSettled = false;
let produksiMainStreamSettled = false;
let produksiLegacyStreamSettled = false;
let networkListenersBound = false;
let lastGeneratedTs = 0;
let produksiCursor = {
    mainOldestKey: '',
    mainHasMore: false,
    legacyOldestKey: '',
    legacyHasMore: false
};

const normalizeBootRole = (roleVal) => {
    const upper = String(roleVal || '').trim().toUpperCase();
    return upper === 'ADMIN' || upper === 'STAFF' ? upper : '';
};

const readBootCachedUserHint = () => {
    if (typeof localStorage === 'undefined') return null;
    try {
        const raw = localStorage.getItem('zettbotUserAuth');
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return null;
        const uid = String(parsed.UID || '').trim();
        const role = normalizeBootRole(parsed.Role);
        if (!uid || !role) return null;
        return {
            ID: parsed.ID || '',
            UID: uid,
            Username: parsed.Username || '',
            Nama: parsed.Nama || parsed['Nama Lengkap'] || parsed.Username || 'User',
            'Nama Lengkap': parsed['Nama Lengkap'] || parsed.Nama || parsed.Username || 'User',
            Role: role
        };
    } catch (_) {
        return null;
    }
};

const createEmptyAppData = () => ({
    produksi: [],
    pelanggan: [],
    waktu: [],
    kiloan: [],
    satuan: [],
    pewangi: [],
    member: [],
    users: [],
    pengaturan: {}
});

const backupMismatchedCacheRaw = (raw) => {
    if (!raw || typeof localStorage === 'undefined') return;
    try {
        localStorage.setItem(APP_CACHE_BACKUP_KEY, raw);
    } catch (_) {}
};

const parseValidatedLocalCache = (expectedUid = '') => {
    if (typeof localStorage === 'undefined') return null;
    try {
        const raw = localStorage.getItem(APP_CACHE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || !parsed.data || typeof parsed.data !== 'object') return null;
        if (expectedUid && parsed.uid && String(parsed.uid) !== String(expectedUid)) {
            // Lindungi cache yang ada sebagai cadangan saat UID berbeda; jangan hapus diam-diam
            backupMismatchedCacheRaw(raw);
            return null;
        }
        const cached = parsed.data;
        const savedAt = Number(parsed.savedAt) || 0;
        const ageMs = Date.now() - savedAt;
        const isExpired = !savedAt || ageMs > CACHE_STALE_MS;
        return {
            appData: {
                produksi: Array.isArray(cached.produksi) ? cached.produksi : [],
                pelanggan: Array.isArray(cached.pelanggan) ? cached.pelanggan : [],
                waktu: Array.isArray(cached.waktu) ? cached.waktu : [],
                kiloan: Array.isArray(cached.kiloan) ? cached.kiloan : [],
                satuan: Array.isArray(cached.satuan) ? cached.satuan : [],
                pewangi: Array.isArray(cached.pewangi) ? cached.pewangi : [],
                member: Array.isArray(cached.member) ? cached.member : [],
                users: Array.isArray(cached.users) ? cached.users : [],
                pengaturan: cached.pengaturan && typeof cached.pengaturan === 'object' ? cached.pengaturan : {}
            },
            savedAt,
            hasMoreProduksi: Boolean(parsed.hasMoreProduksi),
            isExpired
        };
    } catch (_) {
        localStorage.removeItem(APP_CACHE_KEY);
        return null;
    }
};

const readBootCacheSnapshot = () => {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    // Jalankan migrasi & pembersihan state lokal peninggalan OTA lama sekali sebelum membaca cache/sesi
    runOneTimeOtaStateMigration();
    const userHint = readBootCachedUserHint();
    const fallback = {
        appData: createEmptyAppData(),
        currentUser: null,
        cacheSavedAt: 0,
        hasMoreProduksi: false,
        isUsingCache: false,
        hasLoadedAnyData: false,
        isDataStale: false,
        isLoading: false,
        bootCacheMs: 0
    };
    if (!userHint) return fallback;
    const validCache = parseValidatedLocalCache(userHint.UID);
    if (!validCache) return fallback;
    const isOfflineNow = typeof navigator !== 'undefined' ? !navigator.onLine : false;
    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return {
        appData: validCache.appData,
        currentUser: userHint,
        cacheSavedAt: validCache.savedAt,
        hasMoreProduksi: validCache.hasMoreProduksi,
        isUsingCache: true,
        hasLoadedAnyData: true,
        isDataStale: isOfflineNow || validCache.isExpired,
        isLoading: false,
        bootCacheMs: Math.round((t1 - t0) * 100) / 100
    };
};

const loadStoredSyncQueue = () => {
    if (typeof localStorage === 'undefined') return [];
    try {
        const raw = localStorage.getItem(SYNC_QUEUE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(
            (op) => isValidSyncQueueOp(op) && (Number(op.attempts) || 0) < MAX_SYNC_OP_ATTEMPTS
        );
    } catch (e) {
        return [];
    }
};

const getSecondaryAuth = () => {
    const existing = getApps().find(app => app.name === 'secondaryAuthHelper');
    const secondaryApp = existing || initializeApp(firebaseConfig, 'secondaryAuthHelper');
    return getAuth(secondaryApp);
};

export const useAppStore = defineStore('appData', {
  state: () => {
    const boot = readBootCacheSnapshot();
    return {
    appData: boot.appData,
    appConfig: {},
    isLoading: boot.isLoading,
    isSyncing: false,
    isUsingCache: boot.isUsingCache,
    isDataStale: boot.isDataStale,
    isOffline: typeof navigator !== 'undefined' ? !navigator.onLine : false,
    cacheSavedAt: boot.cacheSavedAt,
    bootCacheMs: boot.bootCacheMs,
    hasLoadedAnyData: boot.hasLoadedAnyData,
    hasFreshSync: false,
    hasMoreProduksi: boot.hasMoreProduksi,
    isLoadingMoreProduksi: false,
    isLoadingPeriodCoverage: false,
    periodCoverageNotice: '',
    produksiLimit: DEFAULT_PRODUKSI_LIMIT,
    dataError: '',
    dataErrorCode: '',
    syncRetryCount: 0,
    isAutoRetryingSync: false,
    syncRetryExhausted: false,
    photoMigration: loadPhotoMigrationState(),
    currentUser: boot.currentUser, // Optimistic cache tampilan UI hanya sampai Firebase Auth terverifikasi
    firebaseUser: null,
    authReady: false,
    authVerifiedOnce: false,
    authVerifiedUid: '',
    authError: '',
    lastAuthTimedOut: false,
    isMigratingAuth: false,
    isAuthTransitioning: false,
    syncQueue: loadStoredSyncQueue(),
    isFlushingSyncQueue: false,
    lastSyncQueueError: '',
    connectedPrinter: null, // For bluetooth printer {name, address}
    isBluetoothModalOpen: false,
    isPermissionOnboardingOpen: false,
    isRequestingPermissions: false,
    appZoom: parseInt(localStorage.getItem('waroenk_zoom')) || 16,
  };
  },
  getters: {
    hasOptimisticCachedSession(state) {
      return Boolean(
        state.hasLoadedAnyData &&
        state.isUsingCache &&
        state.currentUser &&
        state.currentUser.UID &&
        normalizeBootRole(state.currentUser.Role)
      );
    },
    pendingSyncCount(state) {
      const q = state.syncQueue || [];
      if (q.length === 0) return 0;
      const txKeys = new Set();
      let otherCount = 0;
      q.forEach(op => {
        if (op && op.sheet === 'Produksi' && op.recordId) {
          txKeys.add(`Produksi:${op.recordId}`);
        } else if (op && op.recordId !== undefined) {
          otherCount++;
        }
      });
      return txKeys.size > 0 ? txKeys.size : otherCount;
    }
  },
  actions: {
    setAppZoom(zoomValue) {
        this.appZoom = zoomValue;
        localStorage.setItem('waroenk_zoom', zoomValue);
        document.documentElement.style.fontSize = zoomValue + 'px';
    },
    initBluetooth() {
        const savedPrinter = localStorage.getItem('waroenk_printer');
        if (savedPrinter) {
            try {
                const parsed = JSON.parse(savedPrinter);
                if (parsed && parsed.address) {
                    this.connectedPrinter = parsed;
                } else {
                    localStorage.removeItem('waroenk_printer');
                }
            } catch (e) {
                console.error('Gagal memuat printer tersimpan', e);
            }
        }
    },
    setPrinter(printer) {
        this.connectedPrinter = printer;
        if (printer) {
            localStorage.setItem('waroenk_printer', JSON.stringify(printer));
        } else {
            localStorage.removeItem('waroenk_printer');
        }
    },
    async maybePromptInitialPermissions() {
        if (this.isPermissionOnboardingOpen || this.isRequestingPermissions) return false;
        if (!this.firebaseUser || !this.currentUser || this.isLoading || this.isAuthTransitioning) return false;
        try {
            const shouldPrompt = await shouldOfferPermissionOnboarding();
            if (shouldPrompt && this.firebaseUser && this.currentUser && !this.isLoading) {
                this.isPermissionOnboardingOpen = true;
                return true;
            }
        } catch (err) {
            console.error('Gagal memeriksa status izin awal:', err);
        }
        return false;
    },
    async confirmInitialPermissions() {
        if (this.isRequestingPermissions) return null;
        this.isRequestingPermissions = true;
        try {
            return await runSequentialPermissionOnboarding();
        } catch (err) {
            console.error('Gagal meminta izin awal:', err);
            markPermissionOnboardingDone();
            return null;
        } finally {
            this.isRequestingPermissions = false;
            this.isPermissionOnboardingOpen = false;
        }
    },
    dismissInitialPermissions() {
        markPermissionOnboardingDone();
        this.isPermissionOnboardingOpen = false;
    },
    sanitizeFbKeys(data) {
        if (!data) return data;
        let sanitized = JSON.parse(JSON.stringify(data).replace(/"Harga\/Kg":/g, '"Harga_Kg":').replace(/"Harga\/Pcs":/g, '"Harga_Pcs":'));
        ['produksi', 'pelanggan', 'waktu', 'kiloan', 'satuan', 'pewangi', 'member', 'users'].forEach(k => {
            if (sanitized[k] && Array.isArray(sanitized[k])) {
                let obj = {};
                sanitized[k].forEach(item => {
                    if (item && item.ID) {
                        obj[item.ID] = item;
                    }
                });
                sanitized[k] = obj;
            }
        });
        return sanitized;
    },
    restoreFbKeys(data) {
        if (!data) return data;
        return JSON.parse(JSON.stringify(data).replace(/"Harga_Kg":/g, '"Harga/Kg":').replace(/"Harga_Pcs":/g, '"Harga/Pcs":'));
    },
    sortDataByIdDesc(arr) {
        if (!arr || !Array.isArray(arr)) return arr;
        if (arr.some(isProduksiRecordShape)) {
            return sortProduksiListByWaktuDesc(arr);
        }
        return [...arr].sort(function(a, b) {
            return extractNumericPartFromId(b?.['ID']) - extractNumericPartFromId(a?.['ID']);
        });
    },
    withTimeout(promise, ms, timeoutMessage) {
        let timerId = null;
        const timeoutPromise = new Promise((_, reject) => {
            timerId = setTimeout(() => {
                const err = new Error(timeoutMessage || 'Koneksi ke Firebase habis waktu.');
                err.code = 'TIMEOUT';
                reject(err);
            }, ms);
        });
        return Promise.race([promise, timeoutPromise]).finally(() => {
            if (timerId) clearTimeout(timerId);
        });
    },
    formatFirebaseDataError(error, defaultMessage = 'Gagal terhubung ke Firebase Realtime Database.') {
        const msgLower = String(error?.message || '').toLowerCase();
        if (error?.code === 'PERMISSION_DENIED' || msgLower.includes('permission_denied')) {
            return 'Akses ditolak oleh aturan Firebase RTDB. Pastikan akun aktif dan indeks userRoles sudah tersedia.';
        }
        if (error?.code === 'TIMEOUT') {
            return error.message || 'Koneksi ke Firebase habis waktu (timeout 15 detik). Periksa jaringan Anda lalu coba lagi.';
        }
        if (error?.code === 'OFFLINE') {
            return error.message || 'Tidak ada koneksi internet.';
        }
        return error?.message || defaultMessage;
    },
    initNetworkListeners() {
        if (networkListenersBound || typeof window === 'undefined') return;
        networkListenersBound = true;
        this.isOffline = typeof navigator !== 'undefined' ? !navigator.onLine : false;

        window.addEventListener('offline', () => {
            this.isOffline = true;
            if (this.hasLoadedAnyData) {
                this.isDataStale = true;
            }
        });

        window.addEventListener('online', () => {
            this.isOffline = false;
            if (this.firebaseUser && !this.hasFreshSync) {
                this.resetSyncRetryState();
                this.fetchInitialData({ force: true, background: this.hasLoadedAnyData });
            }
            if (this.firebaseUser && (this.syncQueue || []).length > 0) {
                this.flushSyncQueue();
            }
        });
    },
    normalizeItemKeys(key, item) {
        if (!item || typeof item !== 'object') return item;
        if (key === 'kiloan' && item.Harga_Kg !== undefined && item['Harga/Kg'] === undefined) {
            const { Harga_Kg, ...rest } = item;
            return { ...rest, 'Harga/Kg': Harga_Kg };
        }
        if (key === 'satuan' && item.Harga_Pcs !== undefined && item['Harga/Pcs'] === undefined) {
            const { Harga_Pcs, ...rest } = item;
            return { ...rest, 'Harga/Pcs': Harga_Pcs };
        }
        return item;
    },
    normalizeProduksiItem(rawItem, fbKey = '') {
        if (!rawItem || typeof rawItem !== 'object') return null;
        if (!rawItem.ID && fbKey) {
            return { ...rawItem, ID: fbKey };
        }
        return rawItem;
    },
    normalizeCollection(key, rawVal) {
        if (!rawVal) return [];
        const list = Array.isArray(rawVal) ? rawVal : Object.values(rawVal);
        const uniqueMap = {};
        for (let i = 0; i < list.length; i++) {
            const rawItem = list[i];
            if (rawItem && typeof rawItem === 'object' && rawItem.ID) {
                uniqueMap[rawItem.ID] = this.normalizeItemKeys(key, rawItem);
            }
        }
        return this.sortDataByIdDesc(Object.values(uniqueMap));
    },
    stripForLocalCache(sourceData, maxProduksi = null) {
        const src = sourceData || {};
        const stripped = {
            produksi: [],
            pelanggan: Array.isArray(src.pelanggan) ? src.pelanggan : [],
            waktu: Array.isArray(src.waktu) ? src.waktu : [],
            kiloan: Array.isArray(src.kiloan) ? src.kiloan : [],
            satuan: Array.isArray(src.satuan) ? src.satuan : [],
            pewangi: Array.isArray(src.pewangi) ? src.pewangi : [],
            member: Array.isArray(src.member) ? src.member : [],
            users: [],
            pengaturan: src.pengaturan && typeof src.pengaturan === 'object' ? src.pengaturan : {}
        };

        const rawProduksi = Array.isArray(src.produksi) ? src.produksi : [];
        const targetProduksi = typeof maxProduksi === 'number' ? rawProduksi.slice(0, maxProduksi) : rawProduksi;
        stripped.produksi = targetProduksi
            .filter(item => item && typeof item === 'object')
            .map(item => {
                // Jangan simpan base64 Foto di localStorage agar ukuran tetap ringan (~100 KB) & muat di kuota storage
                const { Foto, ...rest } = item;
                return rest;
            });

        const rawUsers = Array.isArray(src.users) ? src.users : [];
        stripped.users = rawUsers
            .filter(u => u && typeof u === 'object')
            .map(u => {
                const { Password, ...rest } = u;
                return rest;
            });

        return stripped;
    },
    saveLocalCache() {
        if (typeof localStorage === 'undefined') return false;
        const now = Date.now();
        const uid = auth.currentUser?.uid || this.firebaseUser?.uid || '';
        const writePayload = (maxProduksi) => {
            const payload = {
                version: 1,
                savedAt: now,
                uid,
                hasMoreProduksi: Boolean(this.hasMoreProduksi),
                data: this.stripForLocalCache(this.appData, maxProduksi)
            };
            localStorage.setItem(APP_CACHE_KEY, JSON.stringify(payload));
        };

        try {
            writePayload(null);
            this.cacheSavedAt = now;
            return true;
        } catch (err) {
            // Bila localStorage penuh, coba simpan lebih ringkas (50 transaksi terakhir tanpa Foto)
            try {
                writePayload(50);
                this.cacheSavedAt = now;
                return true;
            } catch (fallbackErr) {
                console.warn('Gagal menyimpan cache lokal:', fallbackErr);
                return false;
            }
        }
    },
    scheduleCacheSave() {
        if (cacheSaveTimer) clearTimeout(cacheSaveTimer);
        cacheSaveTimer = setTimeout(() => {
            cacheSaveTimer = null;
            this.saveLocalCache();
        }, 800);
    },
    restoreFromLocalCache() {
        const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const activeUid = auth.currentUser?.uid || this.firebaseUser?.uid || this.currentUser?.UID || '';
        const validCache = parseValidatedLocalCache(activeUid);
        if (!validCache) return false;

        this.appData = validCache.appData;
        this.cacheSavedAt = validCache.savedAt;
        this.hasLoadedAnyData = true;
        this.isUsingCache = true;
        this.hasMoreProduksi = validCache.hasMoreProduksi;
        this.applyPendingSyncQueueToAppData();
        this.isDataStale = this.isOffline || !this.hasFreshSync || validCache.isExpired;
        this.isLoading = false;
        const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
        this.bootCacheMs = Math.round((t1 - t0) * 100) / 100;
        return true;
    },
    clearSyncRetryTimer() {
        if (syncRetryTimer) {
            clearTimeout(syncRetryTimer);
            syncRetryTimer = null;
        }
    },
    resetSyncRetryState() {
        this.clearSyncRetryTimer();
        this.syncRetryCount = 0;
        this.isAutoRetryingSync = false;
        this.syncRetryExhausted = false;
    },
    resetInMemoryDataOnLogout() {
        if (cacheSaveTimer) {
            clearTimeout(cacheSaveTimer);
            cacheSaveTimer = null;
        }
        this.resetSyncRetryState();
        this.cacheSavedAt = 0;
        this.isUsingCache = false;
        this.isDataStale = false;
        this.hasLoadedAnyData = false;
        this.hasFreshSync = false;
        this.hasMoreProduksi = false;
        this.dataError = '';
        this.dataErrorCode = '';
        this.produksiLimit = DEFAULT_PRODUKSI_LIMIT;
        this.appData = createEmptyAppData();
    },
    clearLocalCache() {
        this.resetInMemoryDataOnLogout();
        if (typeof localStorage !== 'undefined') {
            localStorage.removeItem(APP_CACHE_KEY);
        }
    },
    async resetLocalDataAndReload({ reload = true } = {}) {
        if (activeUsersWatcherUnsubscribe) {
            activeUsersWatcherUnsubscribe();
            activeUsersWatcherUnsubscribe = null;
        }
        photoMigrationPauseRequested = true;
        this.cleanupRealtimeDataListeners();
        this.clearSyncQueueRetryTimer();
        this.resetSyncRetryState();
        this.syncQueue = [];
        this.lastSyncQueueError = '';
        this.dataError = '';
        this.dataErrorCode = '';
        this.authError = '';
        this.currentUser = null;
        this.firebaseUser = null;
        this.authVerifiedOnce = false;
        this.authVerifiedUid = '';
        this.isAuthTransitioning = false;
        authTransitionDepth = 0;
        bgAuthRunSeq += 1;
        inFlightBgAuthPromise = null;
        this.hasLoadedAnyData = false;
        this.isUsingCache = false;
        this.isDataStale = false;
        this.hasFreshSync = false;
        this.appData = createEmptyAppData();
        this.photoMigration = createDefaultPhotoMigrationState();
        clearPhotoMigrationState();
        this.isPermissionOnboardingOpen = false;
        clearPermissionOnboardingFlag();
        await resetAllLocalAppState({ reload });
    },
    cleanupMasterListeners() {
        if (appDataListenerUnsubscribe) {
            appDataListenerUnsubscribe();
            appDataListenerUnsubscribe = null;
        }
        while (masterListenersUnsubs.length > 0) {
            const unsub = masterListenersUnsubs.pop();
            try {
                if (typeof unsub === 'function') unsub();
            } catch (_) {}
        }
    },
    cleanupProduksiListeners() {
        while (produksiListenersUnsubs.length > 0) {
            const unsub = produksiListenersUnsubs.pop();
            try {
                if (typeof unsub === 'function') unsub();
            } catch (_) {}
        }
    },
    cleanupRealtimeDataListeners() {
        this.cleanupMasterListeners();
        this.cleanupProduksiListeners();
    },
    markSyncRecoveredFromListener() {
        this.clearSyncRetryTimer();
        this.syncRetryCount = 0;
        this.isAutoRetryingSync = false;
        this.syncRetryExhausted = false;
        this.applyPendingSyncQueueToAppData();
        this.hasLoadedAnyData = true;
        this.hasFreshSync = true;
        this.isUsingCache = false;
        this.isDataStale = false;
        this.isOffline = false;
        this.dataError = '';
        this.dataErrorCode = '';
        this.isLoading = false;
        this.isSyncing = false;
        this.saveLocalCache();
        if ((this.syncQueue || []).length > 0) {
            this.flushSyncQueue();
        }
    },
    scheduleAutoSyncRetry(error, retryDelays = SYNC_RETRY_DELAYS_MS) {
        if (this.hasFreshSync) return false;
        const errCode = classifyErrorCode(error, { context: 'sync', isOffline: this.isOffline });
        if (errCode === 'PERMISSION_DENIED' || errCode === 'AUTH_INVALID') {
            this.clearSyncRetryTimer();
            this.isAutoRetryingSync = false;
            this.syncRetryExhausted = true;
            return false;
        }
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            this.isOffline = true;
            this.clearSyncRetryTimer();
            this.isAutoRetryingSync = false;
            return false;
        }
        const delays = Array.isArray(retryDelays) && retryDelays.length > 0 ? retryDelays : SYNC_RETRY_DELAYS_MS;
        if (this.syncRetryCount >= delays.length) {
            this.clearSyncRetryTimer();
            this.isAutoRetryingSync = false;
            this.syncRetryExhausted = true;
            return false;
        }

        const delayMs = delays[this.syncRetryCount];
        this.syncRetryCount += 1;
        this.isAutoRetryingSync = true;
        this.syncRetryExhausted = false;
        this.clearSyncRetryTimer();
        syncRetryTimer = setTimeout(() => {
            syncRetryTimer = null;
            if (this.hasFreshSync) return;
            const fbUser = auth.currentUser || this.firebaseUser;
            if (!fbUser || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
            void this.syncFromFirebase({ force: true, fromAutoRetry: true, retryDelays: delays });
        }, delayMs);
        return true;
    },
    _computeEarliestValidDateMs(items) {
        let minMs = Infinity;
        for (const item of (items || [])) {
            const ms = getProduksiSortTimestampMs(item);
            // Abaikan ID sekuensial kecil (mis. TX-0700) yang tanggalnya kosong/rusak agar tidak menghentikan paginasi periode secara palsu
            if (ms >= 1000000000000 && ms < minMs) {
                minMs = ms;
            }
        }
        return minMs;
    },
    _extractSnapshotEntries(snap) {
        const entries = [];
        if (snap && snap.exists()) {
            snap.forEach((child) => {
                const val = child.val();
                if (val && typeof val === 'object') {
                    const item = this.normalizeProduksiItem(val, child.key);
                    if (item) entries.push([child.key, item]);
                }
            });
        }
        return entries;
    },
    mergeProduksiRecordsDiff(incomingItems, { pruneRanges = [] } = {}) {
        const activeUid = auth.currentUser?.uid || this.firebaseUser?.uid || '';
        const pendingOps = (this.syncQueue || []).filter(op =>
            op &&
            op.sheet === 'Produksi' &&
            op.recordId &&
            (!activeUid || !op.uid || op.uid === activeUid)
        );
        const pendingByRecord = new Map();
        const deletedPendingIds = new Set();
        for (const op of pendingOps) {
            if (op.type === 'delete') {
                deletedPendingIds.add(op.recordId);
            } else if ((op.type === 'save' || op.type === 'update') && op.payload) {
                const list = pendingByRecord.get(op.recordId) || [];
                list.push(op);
                pendingByRecord.set(op.recordId, list);
            }
        }

        const currentList = Array.isArray(this.appData.produksi) ? this.appData.produksi : [];
        const map = new Map();
        for (const rec of currentList) {
            if (rec && rec.ID) map.set(rec.ID, rec);
        }

        let didChange = false;
        const seenIncomingIds = new Set();

        for (const rawItem of (incomingItems || [])) {
            if (!rawItem || !rawItem.ID) continue;
            seenIncomingIds.add(rawItem.ID);
            if (deletedPendingIds.has(rawItem.ID)) continue;

            let resolved = { ...rawItem };
            const opsForItem = pendingByRecord.get(rawItem.ID);
            if (opsForItem) {
                for (const op of opsForItem) {
                    resolved = { ...resolved, ...op.payload, ID: rawItem.ID };
                }
            }

            const existing = map.get(rawItem.ID);
            if (!existing || JSON.stringify(existing) !== JSON.stringify(resolved)) {
                map.set(rawItem.ID, resolved);
                didChange = true;
            }
        }

        // Hapus record yang benar-benar terhapus di server pada rentang slice yang baru diverifikasi
        if (Array.isArray(pruneRanges) && pruneRanges.length > 0) {
            for (const [id, rec] of map.entries()) {
                if (!id || seenIncomingIds.has(id) || pendingByRecord.has(id) || deletedPendingIds.has(id)) continue;
                const inAnyRange = pruneRanges.some(rng => rng && rng.minKey && rng.maxKey && id >= rng.minKey && id <= rng.maxKey);
                if (inAnyRange) {
                    map.delete(id);
                    didChange = true;
                }
            }
        }

        if (didChange) {
            this.appData.produksi = sortProduksiListByWaktuDesc(Array.from(map.values()));
        }
        return didChange;
    },
    upsertProduksiRecord(item) {
        if (!item || !item.ID) return;
        const activeUid = auth.currentUser?.uid || this.firebaseUser?.uid || '';
        const pendingOps = (this.syncQueue || []).filter(op =>
            op &&
            op.sheet === 'Produksi' &&
            op.recordId === item.ID &&
            (!activeUid || !op.uid || op.uid === activeUid)
        );
        if (pendingOps.some(op => op.type === 'delete')) return;

        let resolvedItem = { ...item };
        pendingOps.forEach((op) => {
            if ((op.type === 'save' || op.type === 'update') && op.payload) {
                resolvedItem = { ...resolvedItem, ...op.payload, ID: item.ID };
            }
        });

        const list = Array.isArray(this.appData.produksi) ? [...this.appData.produksi] : [];
        const idx = list.findIndex(r => r && r.ID === item.ID);
        if (idx !== -1) {
            if (JSON.stringify(list[idx]) === JSON.stringify(resolvedItem)) return;
            list[idx] = resolvedItem;
        } else {
            list.push(resolvedItem);
        }
        this.appData.produksi = sortProduksiListByWaktuDesc(list);
    },
    removeProduksiRecord(fbKey, id) {
        const targetId = id || fbKey;
        if (!targetId || !Array.isArray(this.appData.produksi)) return;
        const idx = this.appData.produksi.findIndex(r => r && r.ID === targetId);
        if (idx !== -1) {
            const list = [...this.appData.produksi];
            list.splice(idx, 1);
            this.appData.produksi = list;
        }
    },
    attachMasterListenersAndWait() {
        this.cleanupMasterListeners();
        masterListenersSettled = false;

        const initialPromises = [];
        const nodes = ['pengaturan', ...MASTER_COLLECTION_KEYS];
        let completedNodes = 0;

        nodes.forEach((nodeKey) => {
            let settled = false;
            const nodePromise = new Promise((resolve, reject) => {
                const unsub = onValue(
                    ref(database, `appData/${nodeKey}`),
                    (snapshot) => {
                        const rawVal = snapshot.exists() ? snapshot.val() : null;
                        if (nodeKey === 'pengaturan') {
                            this.appData.pengaturan = rawVal && typeof rawVal === 'object' ? rawVal : {};
                        } else {
                            this.appData[nodeKey] = this.normalizeCollection(nodeKey, rawVal);
                        }

                        if (!settled) {
                            settled = true;
                            completedNodes += 1;
                            if (completedNodes >= nodes.length) {
                                masterListenersSettled = true;
                                if (produksiMainStreamSettled && produksiLegacyStreamSettled && !this.hasFreshSync) {
                                    this.markSyncRecoveredFromListener();
                                }
                            }
                            resolve();
                        } else {
                            if (this.dataError && masterListenersSettled && produksiMainStreamSettled && produksiLegacyStreamSettled) {
                                this.markSyncRecoveredFromListener();
                            } else {
                                this.scheduleCacheSave();
                            }
                        }
                    },
                    (err) => {
                        console.warn(`Realtime listener error (${nodeKey}):`, err?.message || err);
                        if (!settled) {
                            settled = true;
                            reject(err);
                        } else {
                            this.isDataStale = true;
                        }
                    }
                );
                masterListenersUnsubs.push(unsub);
            });
            initialPromises.push(nodePromise);
        });

        return this.withTimeout(
            Promise.all(initialPromises).then(() => {
                masterListenersSettled = true;
            }),
            FIREBASE_TIMEOUT_MS,
            'Koneksi ke Firebase habis waktu (timeout 15 detik) saat memuat data master. Periksa jaringan Anda lalu coba lagi.'
        );
    },
    startProduksiStreams(targetLimit = DEFAULT_PRODUKSI_LIMIT) {
        this.cleanupProduksiListeners();
        produksiMainStreamSettled = false;
        produksiLegacyStreamSettled = false;
        produksiCursor = {
            mainOldestKey: '',
            mainHasMore: false,
            mainEarliestMs: Infinity,
            legacyOldestKey: '',
            legacyHasMore: false,
            legacyEarliestMs: Infinity
        };

        // Hanya pakai query berindeks orderByKey() agar tidak pernah mengunduh seluruh node 36 MB saat rules belum di-publish
        const mainQuery = query(
            ref(database, 'appData/produksi'),
            orderByKey(),
            limitToLast(targetLimit + 1)
        );
        const legacyQuery = query(
            ref(database, 'appData/produksi'),
            orderByKey(),
            startAt('TX-0'),
            endAt(TX_LEGACY_PREFIX_END),
            limitToLast(targetLimit + 1)
        );

        const applyStreamSlice = (streamKind, entries) => {
            if (streamKind === 'main') {
                const mainHasMoreRaw = entries.length > targetLimit;
                const sliced = mainHasMoreRaw ? entries.slice(entries.length - targetLimit) : entries;
                const mainOldestKey = sliced.length > 0 ? sliced[0][0] : '';
                const mainHasMore = Boolean(mainHasMoreRaw && mainOldestKey >= TX_MODERN_PREFIX_START);
                const mainItems = sliced.map(([, item]) => item);

                produksiCursor.mainOldestKey = mainOldestKey;
                produksiCursor.mainHasMore = mainHasMore;
                produksiCursor.mainEarliestMs = this._computeEarliestValidDateMs(mainItems);
                produksiMainStreamSettled = true;

                this.mergeProduksiRecordsDiff(mainItems);
            } else {
                const legacyHasMore = entries.length > targetLimit;
                const sliced = legacyHasMore ? entries.slice(entries.length - targetLimit) : entries;
                const legacyOldestKey = sliced.length > 0 ? sliced[0][0] : '';
                const legacyItems = sliced.map(([, item]) => item);

                produksiCursor.legacyOldestKey = legacyOldestKey;
                produksiCursor.legacyHasMore = legacyHasMore;
                produksiCursor.legacyEarliestMs = this._computeEarliestValidDateMs(legacyItems);
                produksiLegacyStreamSettled = true;

                this.mergeProduksiRecordsDiff(legacyItems);
            }

            this.applyPendingSyncQueueToAppData();
            this.hasMoreProduksi = Boolean(produksiCursor.mainHasMore || produksiCursor.legacyHasMore);

            // Jika seluruh stream & master sudah tiba (termasuk kedatangan terlambat setelah timeout),
            // bersihkan status error/basi & pill otomatis
            if (masterListenersSettled && produksiMainStreamSettled && produksiLegacyStreamSettled && !this.hasFreshSync) {
                this.markSyncRecoveredFromListener();
            }
        };

        const watchStreamQuery = (targetQuery, streamKind) => {
            let initialSeeded = false;
            let settled = false;

            const promise = new Promise((resolve, reject) => {
                const unsubValue = onValue(
                    targetQuery,
                    (snapshot) => {
                        if (initialSeeded) return;
                        initialSeeded = true;

                        const entries = this._extractSnapshotEntries(snapshot);
                        applyStreamSlice(streamKind, entries);

                        // Lepas listener full-list segera setelah muat awal; perubahan berikutnya ditangani per-record via onChild*
                        queueMicrotask(() => {
                            try {
                                unsubValue();
                            } catch (_) {}
                        });

                        if (!settled) {
                            settled = true;
                            resolve(entries);
                        }
                    },
                    (err) => {
                        console.warn(`Realtime listener error (produksi:${streamKind}):`, err?.message || err);
                        if (!settled) {
                            settled = true;
                            reject(err);
                        } else {
                            this.isDataStale = true;
                        }
                    }
                );
                produksiListenersUnsubs.push(unsubValue);

                const handleChildError = (err) => {
                    console.warn(`Child listener error (produksi:${streamKind}):`, err?.message || err);
                    this.isDataStale = true;
                };

                const onChildEvent = (childSnap) => {
                    if (!initialSeeded) return;
                    const item = this.normalizeProduksiItem(childSnap.val(), childSnap.key);
                    if (!item) return;
                    this.upsertProduksiRecord(item);
                    if (masterListenersSettled && produksiMainStreamSettled && produksiLegacyStreamSettled && (this.dataError || this.isDataStale)) {
                        this.markSyncRecoveredFromListener();
                    } else {
                        this.scheduleCacheSave();
                    }
                };

                const unsubAdded = onChildAdded(targetQuery, onChildEvent, handleChildError);
                const unsubChanged = onChildChanged(targetQuery, onChildEvent, handleChildError);
                const unsubRemoved = onChildRemoved(
                    targetQuery,
                    (childSnap) => {
                        if (!initialSeeded) return;
                        const val = childSnap.val();
                        this.removeProduksiRecord(childSnap.key, val?.ID);
                        this.scheduleCacheSave();
                    },
                    handleChildError
                );
                produksiListenersUnsubs.push(unsubAdded, unsubChanged, unsubRemoved);
            });

            return promise;
        };

        const mainReadyPromise = watchStreamQuery(mainQuery, 'main');
        const legacyReadyPromise = watchStreamQuery(legacyQuery, 'legacy');
        const allReadyPromise = Promise.all([mainReadyPromise, legacyReadyPromise]);

        // Mencegah UnhandledRejection bila stream lain gagal atau timeout lebih dulu
        mainReadyPromise.catch(() => {});
        legacyReadyPromise.catch(() => {});
        allReadyPromise.catch(() => {});

        return {
            mainReadyPromise,
            legacyReadyPromise,
            allReadyPromise
        };
    },
    attachProduksiListenerAndWait(targetLimit = DEFAULT_PRODUKSI_LIMIT) {
        const streams = this.startProduksiStreams(targetLimit);
        return this.withTimeout(
            streams.allReadyPromise,
            FIREBASE_TIMEOUT_MS,
            'Memuat transaksi ke Firebase habis waktu (timeout 15 detik). Periksa jaringan Anda lalu coba lagi.'
        );
    },
    async syncFromFirebase({ force = false, fromAutoRetry = false, retryDelays = SYNC_RETRY_DELAYS_MS } = {}) {
        if (inFlightInitialPromise && !force) {
            return await inFlightInitialPromise;
        }
        if (!fromAutoRetry) {
            this.resetSyncRetryState();
        }

        const runSync = async () => {
            this.isSyncing = true;
            this.dataError = '';
            this.dataErrorCode = '';
            const startedAt = Date.now();
            try {
                // Paralelkan master + query produksi (main & legacy) dari awal; jangan tunggu Tahap 1 selesai
                const masterPromise = this.attachMasterListenersAndWait();
                const produksiStreams = this.startProduksiStreams(this.produksiLimit);
                masterPromise.catch(() => {});

                // Tampilkan Dashboard & daftar transaksi begitu master + slice main tiba
                await this.withTimeout(
                    Promise.all([masterPromise, produksiStreams.mainReadyPromise]),
                    FIREBASE_TIMEOUT_MS,
                    'Memuat data utama dari Firebase habis waktu (timeout 15 detik). Periksa jaringan Anda lalu coba lagi.'
                );
                this.applyPendingSyncQueueToAppData();
                this.hasLoadedAnyData = true;
                this.isLoading = false;

                // Sisa slice legacy melanjutkan tanpa menahan render awal
                const remainingMs = Math.max(3000, FIREBASE_TIMEOUT_MS - (Date.now() - startedAt));
                await this.withTimeout(
                    produksiStreams.legacyReadyPromise,
                    remainingMs,
                    'Memuat transaksi lama ke Firebase habis waktu (timeout).'
                );

                this.markSyncRecoveredFromListener();
            } catch (error) {
                console.error('Gagal memuat data dari Firebase RTDB:', error);
                this.dataError = this.formatFirebaseDataError(error);
                this.dataErrorCode = classifyErrorCode(error, { context: 'sync', isOffline: this.isOffline });
                this.hasFreshSync = false;
                if (masterListenersSettled || produksiMainStreamSettled) {
                    this.hasLoadedAnyData = true;
                }
                if (this.hasLoadedAnyData) {
                    // Pertahankan data cache / partial + listener tetap terpasang agar data terlambat dapat masuk otomatis
                    this.isDataStale = true;
                    this.scheduleAutoSyncRetry(error, retryDelays);
                } else {
                    const scheduled = this.scheduleAutoSyncRetry(error, retryDelays);
                    if (!scheduled) {
                        this.cleanupRealtimeDataListeners();
                    }
                }
            } finally {
                this.isLoading = false;
                this.isSyncing = false;
                inFlightInitialPromise = null;
            }
        };

        inFlightInitialPromise = runSync();
        return await inFlightInitialPromise;
    },
    async fetchInitialData({ force = false, background = false } = {}) {
        this.initNetworkListeners();

        // Langkah 1 (sinkron): Pulihkan cache lokal SEBELUM menunggu Firebase Auth atau jaringan
        const restoredNow = !force && !this.hasLoadedAnyData ? this.restoreFromLocalCache() : false;
        const hasCache = restoredNow || (!force && this.hasLoadedAnyData);
        if (hasCache) {
            this.isLoading = false;
            if ((this.syncQueue || []).length > 0) {
                this.applyPendingSyncQueueToAppData();
            }
        } else if (!background && (auth.currentUser || readBootCachedUserHint())) {
            // Overlay loading penuh HANYA tampil saat tidak ada cache lokal sama sekali untuk user yang sudah login
            this.isLoading = true;
        } else {
            this.isLoading = false;
        }

        try {
            const fbUser = await this.waitForAuthReady();
            if (!fbUser) {
                // Belum login / sesi tidak bisa diverifikasi: bersihkan listener tanpa menghapus cache lokal
                this.cleanupRealtimeDataListeners();
                if (this.lastAuthTimedOut) {
                    this.dataErrorCode = 'AUTH_TIMEOUT';
                    if (this.hasLoadedAnyData) {
                        this.isDataStale = true;
                        this.dataError = '';
                    } else {
                        this.dataError = 'Verifikasi sesi login habis waktu (timeout 10 detik). Periksa koneksi atau muat ulang data lokal.';
                    }
                } else {
                    this.dataError = '';
                    this.dataErrorCode = '';
                }
                return;
            }

            if (typeof navigator !== 'undefined' && !navigator.onLine) {
                this.isOffline = true;
                if (this.hasLoadedAnyData) {
                    this.isDataStale = true;
                    this.dataError = '';
                    this.dataErrorCode = '';
                } else {
                    this.dataError = 'Tidak ada koneksi internet dan belum ada data lokal tersimpan.';
                    this.dataErrorCode = 'OFFLINE';
                }
                return;
            }

            if (hasCache && !force && !background) {
                // Cache sudah tampil seketika: sinkronisasi berjalan senyap di latar belakang
                this.syncFromFirebase({ force: false });
                return;
            }

            await this.syncFromFirebase({ force });
        } catch (err) {
            console.error('Terjadi kesalahan saat menyiapkan data awal:', err);
            this.dataError = this.formatFirebaseDataError(err);
            this.dataErrorCode = classifyErrorCode(err, { context: 'sync', isOffline: this.isOffline });
            if (this.hasLoadedAnyData) {
                this.isDataStale = true;
            }
        } finally {
            this.isLoading = false;
        }
    },
    setupRealtimeListener() {
        const fbUser = auth.currentUser || this.firebaseUser;
        if (!fbUser) return;
        return this.syncFromFirebase({ force: true });
    },
    async _fetchProduksiBackwardChunk(streamType, batchSize = PRODUKSI_STEP_SIZE) {
        if (streamType === 'modern') {
            if (!produksiCursor.mainHasMore || !produksiCursor.mainOldestKey || produksiCursor.mainOldestKey < TX_MODERN_PREFIX_START) {
                produksiCursor.mainHasMore = false;
                return [];
            }
            const chunkQuery = query(
                ref(database, 'appData/produksi'),
                orderByKey(),
                startAt(TX_MODERN_PREFIX_START),
                endBefore(produksiCursor.mainOldestKey),
                limitToLast(batchSize + 1)
            );
            const snap = await this.withTimeout(
                get(chunkQuery),
                FIREBASE_TIMEOUT_MS,
                'Timeout memuat riwayat transaksi lebih lama.'
            );
            const entries = this._extractSnapshotEntries(snap);
            const hasMoreRaw = entries.length > batchSize;
            const sliced = hasMoreRaw ? entries.slice(entries.length - batchSize) : entries;
            if (sliced.length > 0) {
                produksiCursor.mainOldestKey = sliced[0][0];
            }
            produksiCursor.mainHasMore = Boolean(hasMoreRaw && sliced.length > 0 && produksiCursor.mainOldestKey >= TX_MODERN_PREFIX_START);
            const items = sliced.map(([, item]) => item);
            const chunkMinMs = this._computeEarliestValidDateMs(items);
            if (chunkMinMs < produksiCursor.mainEarliestMs) {
                produksiCursor.mainEarliestMs = chunkMinMs;
            }
            return items;
        }

        if (streamType === 'legacy') {
            if (!produksiCursor.legacyHasMore || !produksiCursor.legacyOldestKey) {
                produksiCursor.legacyHasMore = false;
                return [];
            }
            const chunkQuery = query(
                ref(database, 'appData/produksi'),
                orderByKey(),
                startAt('TX-0'),
                endBefore(produksiCursor.legacyOldestKey),
                limitToLast(batchSize + 1)
            );
            const snap = await this.withTimeout(
                get(chunkQuery),
                FIREBASE_TIMEOUT_MS,
                'Timeout memuat riwayat transaksi lama.'
            );
            const entries = this._extractSnapshotEntries(snap);
            const hasMore = entries.length > batchSize;
            const sliced = hasMore ? entries.slice(entries.length - batchSize) : entries;
            if (sliced.length > 0) {
                produksiCursor.legacyOldestKey = sliced[0][0];
            }
            produksiCursor.legacyHasMore = Boolean(hasMore && sliced.length > 0);
            const items = sliced.map(([, item]) => item);
            const chunkMinMs = this._computeEarliestValidDateMs(items);
            if (chunkMinMs < produksiCursor.legacyEarliestMs) {
                produksiCursor.legacyEarliestMs = chunkMinMs;
            }
            return items;
        }

        return [];
    },
    isRangeCoveredByCursor(minDateMs) {
        if (!minDateMs || Number.isNaN(minDateMs)) return true;
        const mainNeedsMore = Boolean(
            produksiCursor.mainHasMore &&
            produksiCursor.mainOldestKey >= TX_MODERN_PREFIX_START &&
            produksiCursor.mainEarliestMs >= minDateMs
        );
        const legacyNeedsMore = Boolean(
            produksiCursor.legacyHasMore &&
            produksiCursor.legacyOldestKey &&
            produksiCursor.legacyEarliestMs >= minDateMs
        );
        return !mainNeedsMore && !legacyNeedsMore;
    },
    async ensureProduksiCoveredSince(minDateMs) {
        if (!minDateMs || Number.isNaN(minDateMs)) return true;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
        const fbUser = auth.currentUser || this.firebaseUser;
        if (!fbUser) return false;

        if (inFlightCoveragePromise) {
            return await inFlightCoveragePromise;
        }

        const runCoverage = async () => {
            if (inFlightInitialPromise) {
                try {
                    await inFlightInitialPromise;
                } catch (_) {}
            }

            if (!this.hasFreshSync && !produksiCursor.mainOldestKey && !produksiCursor.legacyOldestKey) {
                return false;
            }
            if (this.isRangeCoveredByCursor(minDateMs)) {
                return true;
            }

            this.isLoadingPeriodCoverage = true;
            this.periodCoverageNotice = '';
            let batches = 0;
            let loadedAny = false;

            try {
                while (!this.isRangeCoveredByCursor(minDateMs) && batches < MAX_PERIOD_COVERAGE_BATCHES) {
                    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                        break;
                    }
                    const tasks = [];
                    if (
                        produksiCursor.mainHasMore &&
                        produksiCursor.mainOldestKey >= TX_MODERN_PREFIX_START &&
                        produksiCursor.mainEarliestMs >= minDateMs
                    ) {
                        tasks.push(this._fetchProduksiBackwardChunk('modern', PRODUKSI_STEP_SIZE));
                    }
                    if (
                        produksiCursor.legacyHasMore &&
                        produksiCursor.legacyOldestKey &&
                        produksiCursor.legacyEarliestMs >= minDateMs
                    ) {
                        tasks.push(this._fetchProduksiBackwardChunk('legacy', PRODUKSI_STEP_SIZE));
                    }
                    if (tasks.length === 0) break;

                    const results = await Promise.all(tasks);
                    const flatItems = results.flat();
                    batches++;

                    if (flatItems.length === 0) break;

                    const changed = this.mergeProduksiRecordsDiff(flatItems);
                    if (changed) loadedAny = true;
                    this.produksiLimit += PRODUKSI_STEP_SIZE;
                    this.hasMoreProduksi = Boolean(produksiCursor.mainHasMore || produksiCursor.legacyHasMore);
                }

                if (loadedAny) {
                    this.applyPendingSyncQueueToAppData();
                    this.appData.produksi = sortProduksiListByWaktuDesc(this.appData.produksi);
                    this.scheduleCacheSave();
                }

                if (!this.isRangeCoveredByCursor(minDateMs) && this.hasMoreProduksi) {
                    this.periodCoverageNotice = 'Sebagian periode sangat lama dibatasi demi performa; gunakan "Muat +200" jika perlu lebih lama lagi.';
                }
                return this.isRangeCoveredByCursor(minDateMs);
            } catch (err) {
                console.warn('Gagal melengkapi data periode Dashboard:', err);
                return false;
            } finally {
                this.isLoadingPeriodCoverage = false;
                inFlightCoveragePromise = null;
            }
        };

        inFlightCoveragePromise = runCoverage();
        return await inFlightCoveragePromise;
    },
    async loadMoreProduksi() {
        if (this.isLoadingMoreProduksi || !this.hasMoreProduksi) return;
        const fbUser = auth.currentUser || (await this.waitForAuthReady());
        if (!fbUser) return;

        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            this.isOffline = true;
            this.isDataStale = true;
            this.dataError = 'Sedang offline. Hubungkan ke internet untuk memuat transaksi lebih lama.';
            this.dataErrorCode = 'OFFLINE';
            return;
        }

        const prevLimit = this.produksiLimit;
        const nextLimit = prevLimit + PRODUKSI_STEP_SIZE;
        this.isLoadingMoreProduksi = true;
        this.dataError = '';
        this.dataErrorCode = '';
        try {
            const hasActiveCursor = Boolean(
                (produksiCursor.mainHasMore && produksiCursor.mainOldestKey) ||
                (produksiCursor.legacyHasMore && produksiCursor.legacyOldestKey)
            );

            if (hasActiveCursor) {
                const tasks = [];
                if (produksiCursor.mainHasMore && produksiCursor.mainOldestKey >= TX_MODERN_PREFIX_START) {
                    tasks.push(this._fetchProduksiBackwardChunk('modern', PRODUKSI_STEP_SIZE));
                }
                if (produksiCursor.legacyHasMore && produksiCursor.legacyOldestKey) {
                    tasks.push(this._fetchProduksiBackwardChunk('legacy', PRODUKSI_STEP_SIZE));
                }
                const results = await Promise.all(tasks);
                const fetched = results.flat();
                if (fetched.length > 0) {
                    this.mergeProduksiRecordsDiff(fetched);
                }
            } else {
                await this.attachProduksiListenerAndWait(nextLimit);
            }

            this.applyPendingSyncQueueToAppData();
            this.appData.produksi = sortProduksiListByWaktuDesc(this.appData.produksi);
            this.produksiLimit = nextLimit;
            this.hasMoreProduksi = Boolean(produksiCursor.mainHasMore || produksiCursor.legacyHasMore);
            this.hasFreshSync = true;
            this.isUsingCache = false;
            this.isDataStale = false;
            this.saveLocalCache();
        } catch (err) {
            console.warn('Gagal memuat transaksi tambahan:', err);
            this.isDataStale = true;
            this.dataError = this.formatFirebaseDataError(err, 'Gagal memuat transaksi lebih lama.');
            this.dataErrorCode = classifyErrorCode(err, { context: 'sync', isOffline: this.isOffline });
            if (!produksiCursor.mainOldestKey && !produksiCursor.legacyOldestKey) {
                try {
                    await this.attachProduksiListenerAndWait(prevLimit);
                    this.applyPendingSyncQueueToAppData();
                } catch (_) {
                    this.cleanupProduksiListeners();
                }
            }
        } finally {
            this.isLoadingMoreProduksi = false;
        }
    },
    async softRefresh() {
        if (inFlightSoftRefreshPromise) {
            return await inFlightSoftRefreshPromise;
        }

        const runRefresh = async () => {
            this.initNetworkListeners();
            try {
                const fbUser = await this.waitForAuthReady();
                if (!fbUser) {
                    this.isLoading = false;
                    return;
                }

                if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                    this.isOffline = true;
                    this.isDataStale = true;
                    if (!this.hasLoadedAnyData) {
                        this.restoreFromLocalCache();
                    }
                    this.isLoading = false;
                    return;
                }

                try {
                    goOnline(database);
                } catch (_) {}

                if ((this.syncQueue || []).length > 0) {
                    await this.flushSyncQueue(true);
                }

                const listenersReady =
                    this.hasFreshSync &&
                    !this.isDataStale &&
                    masterListenersUnsubs.length > 0 &&
                    produksiListenersUnsubs.length > 0;

                if (!listenersReady) {
                    await this.fetchInitialData({ force: true, background: this.hasLoadedAnyData });
                    return;
                }

                // Listener aktif: verifikasi slice produksi terbaru + pengaturan secara ringan (hanya orderByKey)
                this.isSyncing = true;
                this.dataError = '';
                this.dataErrorCode = '';

                const verifyLimit = DEFAULT_PRODUKSI_LIMIT;
                const [pengSnap, mainSnap, legacySnap] = await this.withTimeout(
                    Promise.all([
                        get(ref(database, 'appData/pengaturan')),
                        get(query(ref(database, 'appData/produksi'), orderByKey(), limitToLast(verifyLimit))),
                        get(query(ref(database, 'appData/produksi'), orderByKey(), startAt('TX-0'), endAt(TX_LEGACY_PREFIX_END), limitToLast(verifyLimit)))
                    ]),
                    FIREBASE_TIMEOUT_MS,
                    'Refresh data timeout (15 detik). Data tetap berasal dari cache/listener.'
                );

                if (pengSnap && pengSnap.exists()) {
                    this.appData.pengaturan = pengSnap.val() || {};
                }

                const mainEntries = this._extractSnapshotEntries(mainSnap);
                const legacyEntries = this._extractSnapshotEntries(legacySnap);

                const pruneRanges = [];
                if (mainEntries.length > 0) {
                    pruneRanges.push({
                        minKey: mainEntries[0][0],
                        maxKey: mainEntries[mainEntries.length - 1][0]
                    });
                }
                if (legacyEntries.length > 0) {
                    pruneRanges.push({
                        minKey: legacyEntries[0][0],
                        maxKey: legacyEntries[legacyEntries.length - 1][0]
                    });
                }

                const mergedIncoming = [
                    ...mainEntries.map(([, item]) => item),
                    ...legacyEntries.map(([, item]) => item)
                ];

                const didChange = this.mergeProduksiRecordsDiff(mergedIncoming, { pruneRanges });
                if (didChange) {
                    this.applyPendingSyncQueueToAppData();
                    this.appData.produksi = sortProduksiListByWaktuDesc(this.appData.produksi);
                    this.scheduleCacheSave();
                }

                this.resetSyncRetryState();
                this.isOffline = false;
                this.isDataStale = false;
                this.isUsingCache = false;
                this.hasFreshSync = true;
            } catch (err) {
                console.warn('Refresh data gagal:', err);
                this.isDataStale = true;
                this.dataError = this.formatFirebaseDataError(err, 'Gagal memverifikasi pembaruan ke server.');
                this.dataErrorCode = classifyErrorCode(err, { context: 'sync', isOffline: this.isOffline });
            } finally {
                this.isSyncing = false;
                this.isLoading = false;
                inFlightSoftRefreshPromise = null;
            }
        };

        inFlightSoftRefreshPromise = runRefresh();
        return await inFlightSoftRefreshPromise;
    },
    persistSyncQueue() {
        if (typeof localStorage === 'undefined') return true;
        try {
            localStorage.setItem(SYNC_QUEUE_KEY, JSON.stringify(this.syncQueue || []));
            return true;
        } catch (err) {
            console.warn('Gagal menyimpan antrean sinkronisasi lokal:', err);
            this.lastSyncQueueError = 'Penyimpanan lokal penuh; antrean mungkin gagal tersimpan jika aplikasi ditutup.';
            return false;
        }
    },
    clearSyncQueueRetryTimer() {
        if (syncQueueTimer) {
            clearTimeout(syncQueueTimer);
            syncQueueTimer = null;
        }
    },
    scheduleSyncQueueRetry(attempt = 1) {
        this.clearSyncQueueRetryTimer();
        if (typeof window === 'undefined' || !(this.syncQueue || []).length) return;
        const exp = Math.min(4, Math.max(0, attempt - 1));
        const delayMs = Math.min(60000, 5000 * Math.pow(2, exp));
        syncQueueTimer = setTimeout(() => {
            syncQueueTimer = null;
            if (typeof navigator === 'undefined' || navigator.onLine) {
                this.flushSyncQueue();
            }
        }, delayMs);
    },
    enqueueSyncOp(op) {
        const uid = auth.currentUser?.uid || this.firebaseUser?.uid || '';
        const item = {
            queueId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            uid,
            type: op.type,
            sheet: op.sheet,
            key: op.key,
            recordId: op.recordId || '',
            payload: op.payload ? JSON.parse(JSON.stringify(op.payload)) : null,
            needsAtomicNota: Boolean(op.needsAtomicNota),
            notaDateIso: op.notaDateIso || '',
            needsPhotoUpload: Boolean(op.needsPhotoUpload),
            isPhotoQueueOnly: Boolean(op.isPhotoQueueOnly),
            createdAt: Date.now(),
            attempts: op.attempts || 0,
            lastError: op.lastError || ''
        };
        if (!Array.isArray(this.syncQueue)) this.syncQueue = [];
        this.syncQueue.push(item);
        this.persistSyncQueue();
        this.scheduleCacheSave();
        this.scheduleSyncQueueRetry((item.attempts || 0) + 1);
        return item;
    },
    applyPendingSyncQueueToAppData() {
        const activeUid = auth.currentUser?.uid || this.firebaseUser?.uid || '';
        const pending = this.syncQueue || [];
        if (pending.length === 0) return;

        pending.forEach((op) => {
            if (!isValidSyncQueueOp(op) || (activeUid && op.uid && op.uid !== activeUid)) return;
            if ((Number(op.attempts) || 0) >= MAX_SYNC_OP_ATTEMPTS) return;
            if (op.type === 'settings' && op.payload) {
                this.appData.pengaturan = { ...op.payload };
                return;
            }
            const key = op.key;
            if (!key) return;
            if (!Array.isArray(this.appData[key])) this.appData[key] = [];

            if (op.type === 'save' && op.payload) {
                const idx = this.appData[key].findIndex(r => r && r.ID === op.recordId);
                if (idx !== -1) {
                    this.appData[key][idx] = { ...op.payload, ID: op.recordId };
                } else {
                    this.appData[key].push({ ...op.payload, ID: op.recordId });
                }
                this.appData[key] = this.sortDataByIdDesc(this.appData[key]);
            } else if (op.type === 'update' && op.payload) {
                const idx = this.appData[key].findIndex(r => r && r.ID === op.recordId);
                if (idx !== -1) {
                    this.appData[key][idx] = { ...this.appData[key][idx], ...op.payload, ID: op.recordId };
                    this.appData[key] = this.sortDataByIdDesc(this.appData[key]);
                }
            } else if (op.type === 'delete') {
                const idx = this.appData[key].findIndex(r => r && r.ID === op.recordId);
                if (idx !== -1) {
                    this.appData[key].splice(idx, 1);
                }
            }
        });
    },
    normalizePaymentStatus(val, { hasQuotaUsed = false, totalHarga = null } = {}) {
        const raw = String(val || '').trim();
        const lower = raw.toLowerCase();
        if (lower === 'lunas' || lower === 'cash' || lower === 'transfer' || lower === 'qris') {
            return 'Lunas';
        }
        if (lower === 'dp') {
            return 'DP';
        }
        if (lower === 'potong kuota') {
            return 'Potong Kuota';
        }
        if (hasQuotaUsed && (totalHarga === null || Number(totalHarga) === 0)) {
            return 'Potong Kuota';
        }
        return 'Belum Lunas';
    },
    normalizeTxStatus(val) {
        const raw = String(val || '').trim();
        const found = TX_STATUSES.find(s => s.toLowerCase() === raw.toLowerCase());
        return found || 'Proses';
    },
    extractLegacyPaymentMethod(val) {
        const lower = String(val || '').trim().toLowerCase();
        if (lower === 'cash') return 'Cash';
        if (lower === 'transfer') return 'Transfer';
        if (lower === 'qris') return 'QRIS';
        return '';
    },
    generateUniqueRecordId(sheetOrPrefix) {
        const prefixMap = {
            'Produksi': 'TX',
            'Pelanggan': 'PLG',
            'LayananWaktu': 'LWT',
            'LayananKiloan': 'LKL',
            'LayananSatuan': 'LST',
            'LayananPewangi': 'LPW',
            'LayananMember': 'LMB',
            'Users': 'USR'
        };
        const prefix = prefixMap[sheetOrPrefix] || String(sheetOrPrefix || 'REC').substring(0, 3).toUpperCase();
        const now = Date.now();
        lastGeneratedTs = now > lastGeneratedTs ? now : lastGeneratedTs + 1;
        const letters = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
        let suffix = '';
        if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
            const buf = new Uint8Array(8);
            crypto.getRandomValues(buf);
            for (let i = 0; i < buf.length; i++) {
                suffix += letters[buf[i] % letters.length];
            }
        } else {
            for (let i = 0; i < 8; i++) {
                suffix += letters[Math.floor(Math.random() * letters.length)];
            }
        }
        return `${prefix}-${lastGeneratedTs}-${suffix}`;
    },
    isNetworkWriteFailure(err) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
        const code = String(err?.code || '').toUpperCase();
        const msg = String(err?.message || '').toLowerCase();
        if (code === 'PERMISSION_DENIED' || msg.includes('permission_denied')) return false;
        if (code === 'TIMEOUT' || code === 'OFFLINE' || code === 'NETWORK_ERROR' || code === 'DISCONNECTED') return true;
        if (msg.includes('network') || msg.includes('timeout') || msg.includes('offline') || msg.includes('disconnect')) return true;
        return false;
    },
    buildNotaPrefix(dateObj = new Date()) {
        const d = dateObj instanceof Date && !isNaN(dateObj.getTime()) ? dateObj : new Date();
        const day = String(d.getDate()).padStart(2, '0');
        const month = String(d.getMonth() + 1).padStart(2, '0');
        const year2 = String(d.getFullYear()).slice(-2);
        return {
            notaPrefix: `WRL.${day}${month}${year2}.`,
            counterKey: `${d.getFullYear()}${month}${day}`
        };
    },
    generateOfflineProvisionalNota(dateObj = new Date()) {
        const { notaPrefix } = this.buildNotaPrefix(dateObj);
        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        let tag = '';
        for (let i = 0; i < 5; i++) {
            tag += chars[Math.floor(Math.random() * chars.length)];
        }
        return `${notaPrefix}Q-${tag}`;
    },
    async allocateAtomicNotaNumber(dateObj = new Date()) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
            const err = new Error('Offline: counter nomor nota tidak dapat dijangkau.');
            err.code = 'OFFLINE';
            throw err;
        }
        const { notaPrefix, counterKey } = this.buildNotaPrefix(dateObj);
        let seedMax = 0;
        (this.appData.produksi || []).forEach(row => {
            const notaStr = String(row?.['No Nota'] || '');
            if (notaStr.startsWith(notaPrefix)) {
                const parts = notaStr.split('.');
                if (parts.length > 2 && /^\d+$/.test(parts[2])) {
                    const n = parseInt(parts[2], 10);
                    if (!isNaN(n) && n > seedMax) seedMax = n;
                }
            }
        });

        const counterRef = ref(database, `appData/pelanggan/__notaCounters/${counterKey}`);
        const txResult = await this.withTimeout(
            runTransaction(counterRef, (currentVal) => {
                if (currentVal === null || currentVal === undefined) {
                    return seedMax + 1;
                }
                const parsed = parseInt(currentVal, 10);
                if (isNaN(parsed) || parsed < 0) {
                    return seedMax + 1;
                }
                return parsed + 1;
            }),
            WRITE_TIMEOUT_MS,
            'Timeout mengambil counter nomor nota dari server Firebase.'
        );

        if (!txResult || !txResult.committed) {
            throw new Error('Counter nomor nota gagal dikomit oleh server Firebase.');
        }
        const nextSeq = parseInt(txResult.snapshot.val(), 10);
        if (isNaN(nextSeq) || nextSeq <= 0) {
            throw new Error('Nilai counter nomor nota dari server tidak valid.');
        }
        return notaPrefix + String(nextSeq).padStart(3, '0');
    },
    async _executeFirebaseWrite(op) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
            const err = new Error('Tidak ada koneksi internet.');
            err.code = 'OFFLINE';
            throw err;
        }

        if (op.type === 'settings') {
            await this.withTimeout(
                set(ref(database, 'appData/pengaturan'), op.payload),
                WRITE_TIMEOUT_MS,
                'Timeout menyimpan pengaturan ke Firebase.'
            );
            return;
        }
        if (op.type === 'save') {
            await this.withTimeout(
                set(ref(database, `appData/${op.key}/${op.recordId}`), this.sanitizeFbKeys(op.payload)),
                WRITE_TIMEOUT_MS,
                'Timeout menyimpan data ke Firebase.'
            );
            return;
        }
        if (op.type === 'update') {
            await this.withTimeout(
                update(ref(database, `appData/${op.key}/${op.recordId}`), this.sanitizeFbKeys(op.payload)),
                WRITE_TIMEOUT_MS,
                'Timeout memperbarui data ke Firebase.'
            );
            return;
        }
        if (op.type === 'delete') {
            await this.withTimeout(
                remove(ref(database, `appData/${op.key}/${op.recordId}`)),
                WRITE_TIMEOUT_MS,
                'Timeout menghapus data dari Firebase.'
            );
        }
    },
    async flushSyncQueue(manual = false) {
        if (this.isFlushingSyncQueue) return { flushed: 0, remaining: (this.syncQueue || []).length };
        if (!(this.syncQueue || []).length) {
            this.lastSyncQueueError = '';
            return { flushed: 0, remaining: 0 };
        }
        const fbUser = auth.currentUser || this.firebaseUser;
        if (!fbUser) {
            return { flushed: 0, remaining: (this.syncQueue || []).length };
        }
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
            this.isOffline = true;
            if (manual) {
                this.lastSyncQueueError = 'Masih offline. Hubungkan ke internet untuk menyinkronkan.';
            }
            return { flushed: 0, remaining: (this.syncQueue || []).length };
        }

        this.clearSyncQueueRetryTimer();
        this.isFlushingSyncQueue = true;
        this.lastSyncQueueError = '';
        let flushed = 0;
        let maxRetryAttempt = 1;
        let hasRetryableFailure = false;

        try {
            let i = 0;
            while (i < (this.syncQueue || []).length) {
                const op = this.syncQueue[i];
                if (!isValidSyncQueueOp(op)) {
                    this.syncQueue.splice(i, 1);
                    this.persistSyncQueue();
                    continue;
                }
                if ((Number(op.attempts) || 0) >= MAX_SYNC_OP_ATTEMPTS) {
                    appendQuarantineEntry(op, op.lastError || 'Melebihi batas 3x percobaan sinkronisasi.');
                    this.syncQueue.splice(i, 1);
                    this.persistSyncQueue();
                    continue;
                }
                if (op.uid && op.uid !== fbUser.uid) {
                    i++;
                    continue;
                }

                let deferredPhotoFollowUp = null;

                try {
                    if (op.needsAtomicNota && op.sheet === 'Produksi' && op.payload) {
                        const realNota = await this.allocateAtomicNotaNumber(
                            op.notaDateIso ? new Date(op.notaDateIso) : new Date()
                        );
                        op.payload['No Nota'] = realNota;
                        op.needsAtomicNota = false;
                        // Sinkronkan juga operasi lanjutan dalam antrean yang merujuk ID transaksi ini
                        for (let j = i + 1; j < this.syncQueue.length; j++) {
                            const nextOp = this.syncQueue[j];
                            if (
                                nextOp &&
                                nextOp.sheet === 'Produksi' &&
                                nextOp.recordId === op.recordId &&
                                nextOp.payload &&
                                String(nextOp.payload['No Nota'] || '').includes('.Q-')
                            ) {
                                nextOp.payload['No Nota'] = realNota;
                            }
                        }
                        this.persistSyncQueue();
                    }

                    if (
                        op.needsPhotoUpload &&
                        op.payload &&
                        typeof op.payload.Foto === 'string' &&
                        op.payload.Foto.startsWith('data:image/')
                    ) {
                        try {
                            const uploadedUrl = await this.uploadTransactionPhoto(op.payload.Foto, op.recordId);
                            op.payload.Foto = uploadedUrl;
                            op.needsPhotoUpload = false;
                            if (op.sheet === 'Produksi' && op.recordId) {
                                const curIdx = (this.appData.produksi || []).findIndex(r => r && r.ID === op.recordId);
                                if (curIdx !== -1) {
                                    this.appData.produksi[curIdx] = {
                                        ...this.appData.produksi[curIdx],
                                        Foto: uploadedUrl
                                    };
                                }
                            }
                            this.persistSyncQueue();
                        } catch (photoErr) {
                            const isOnlineNow = typeof navigator === 'undefined' || navigator.onLine;
                            if (!op.isPhotoQueueOnly && isOnlineNow && !this.isNetworkWriteFailure(photoErr)) {
                                // Tetap simpan transaksi ke Firebase beserta foto base64 sementara,
                                // lalu antrekan upload Cloudinary terpisah agar data transaksi & foto aman
                                deferredPhotoFollowUp = {
                                    dataUrl: op.payload.Foto,
                                    errorMsg: photoErr?.message || 'Menunggu upload foto Cloudinary.'
                                };
                                op.needsPhotoUpload = false;
                            } else {
                                throw photoErr;
                            }
                        }
                    }

                    await this._executeFirebaseWrite(op);

                    if (op.sheet === 'Produksi' && (op.type === 'save' || op.type === 'update') && op.payload) {
                        const currentIdx = (this.appData.produksi || []).findIndex(r => r && r.ID === op.recordId);
                        if (currentIdx !== -1) {
                            this.appData.produksi[currentIdx] = {
                                ...this.appData.produksi[currentIdx],
                                ...op.payload,
                                ID: op.recordId
                            };
                        }
                    }

                    this.syncQueue.splice(i, 1);
                    this.persistSyncQueue();
                    flushed++;

                    if (deferredPhotoFollowUp && op.recordId) {
                        this.markOrQueuePhotoUpload(
                            op.recordId,
                            deferredPhotoFollowUp.dataUrl,
                            deferredPhotoFollowUp.errorMsg
                        );
                    }
                } catch (err) {
                    op.attempts = (Number(op.attempts) || 0) + 1;
                    op.lastError = this.formatFirebaseDataError(err, err?.message || 'Gagal menyinkronkan ke server.');
                    if (op.attempts >= MAX_SYNC_OP_ATTEMPTS) {
                        appendQuarantineEntry(op, op.lastError);
                        this.syncQueue.splice(i, 1);
                        this.persistSyncQueue();
                        console.warn('[SyncQueue] Op dikarantina setelah 3x gagal:', op.type, op.key, op.recordId, op.lastError);
                        continue;
                    }
                    this.persistSyncQueue();
                    this.lastSyncQueueError = op.lastError;
                    maxRetryAttempt = Math.max(maxRetryAttempt, op.attempts + 1);
                    if (this.isNetworkWriteFailure(err)) {
                        hasRetryableFailure = true;
                    }
                    const isOnlineNow = typeof navigator === 'undefined' || navigator.onLine;
                    if (op.isPhotoQueueOnly && isOnlineNow) {
                        // Antrean foto Cloudinary yang tertunda tidak boleh memblokir simpan transaksi RTDB lain
                        i++;
                        continue;
                    }
                    break;
                }
            }

            if ((this.syncQueue || []).length === 0) {
                this.lastSyncQueueError = '';
                this.isDataStale = false;
                this.saveLocalCache();
            } else {
                this.scheduleCacheSave();
                if (hasRetryableFailure) {
                    this.scheduleSyncQueueRetry(maxRetryAttempt);
                }
            }
            return { flushed, remaining: (this.syncQueue || []).length };
        } finally {
            this.isFlushingSyncQueue = false;
        }
    },
    async updateSettings(settings) {
        const prev = this.appData.pengaturan;
        this.appData.pengaturan = settings;
        try {
            await this._executeFirebaseWrite({ type: 'settings', payload: settings });
            this.scheduleCacheSave();
            return true;
        } catch (error) {
            if (this.isNetworkWriteFailure(error)) {
                this.enqueueSyncOp({
                    type: 'settings',
                    sheet: 'Pengaturan',
                    key: 'pengaturan',
                    recordId: 'pengaturan',
                    payload: settings
                });
                return { queued: true };
            }
            this.appData.pengaturan = prev;
            console.error("Failed to update settings in Firebase", error);
            throw error;
        }
    },
    async saveRecord(sheet, dataObj, options = {}) {
        const key = sheet.toLowerCase().replace('layanan', '');
        if (!this.appData[key]) this.appData[key] = [];

        const record = { ...dataObj };
        if (!record['ID']) {
            record['ID'] = this.generateUniqueRecordId(sheet);
        }

        const existedIdx = this.appData[key].findIndex(r => r && r.ID === record.ID);
        if (existedIdx !== -1) {
            this.appData[key][existedIdx] = record;
        } else {
            this.appData[key].push(record);
        }
        this.appData[key] = this.sortDataByIdDesc(this.appData[key]);
        this.scheduleCacheSave();

        const op = {
            type: 'save',
            sheet,
            key,
            recordId: record.ID,
            payload: record,
            needsAtomicNota: Boolean(options.needsAtomicNota),
            notaDateIso: options.notaDateIso || ''
        };

        try {
            if (op.needsAtomicNota) {
                const offlineErr = new Error('Offline: nomor nota menunggu antrean sinkronisasi.');
                offlineErr.code = 'OFFLINE';
                throw offlineErr;
            }
            await this._executeFirebaseWrite(op);
            return record;
        } catch (err) {
            if (this.isNetworkWriteFailure(err)) {
                this.enqueueSyncOp(op);
                return { ...record, _queued: true };
            }
            // Roll back jika error non-jaringan (misal PERMISSION_DENIED)
            const rbIdx = this.appData[key].findIndex(r => r && r.ID === record.ID);
            if (rbIdx !== -1) {
                this.appData[key].splice(rbIdx, 1);
            }
            throw err;
        }
    },
    async _performUpdateRecord(sheet, id, dataObj, { allowQueue = true } = {}) {
        const key = sheet.toLowerCase().replace('layanan', '');
        if (!this.appData[key]) return { ok: false, synced: false, queued: false, error: 'Koleksi tidak ditemukan' };

        const idx = this.appData[key].findIndex(r => r && r.ID === id);
        if (idx === -1) return { ok: false, synced: false, queued: false, error: 'Data tidak ditemukan' };

        const prevSnapshot = { ...this.appData[key][idx] };
        const patchObj = { ...dataObj };
        const merged = { ...prevSnapshot, ...patchObj, ID: id };
        this.appData[key][idx] = merged;
        this.appData[key] = this.sortDataByIdDesc(this.appData[key]);
        this.scheduleCacheSave();

        const op = {
            type: 'update',
            sheet,
            key,
            recordId: id,
            payload: patchObj
        };

        try {
            await this._executeFirebaseWrite(op);
            return { ok: true, synced: true, queued: false, error: '' };
        } catch (err) {
            const isNet = this.isNetworkWriteFailure(err);
            const msg = this.formatFirebaseDataError(err, 'Gagal memperbarui data.');
            if (allowQueue && isNet) {
                this.enqueueSyncOp(op);
                return { ok: false, synced: false, queued: true, error: msg };
            }
            // Roll back perubahan lokal bila ditolak keras / tanpa antrean
            const curIdx = this.appData[key].findIndex(r => r && r.ID === id);
            if (curIdx !== -1) {
                this.appData[key][curIdx] = prevSnapshot;
            }
            return { ok: false, synced: false, queued: false, error: msg, fatalError: err };
        }
    },
    async updateRecord(sheet, id, dataObj) {
        const res = await this._performUpdateRecord(sheet, id, dataObj, { allowQueue: true });
        if (!res.synced && !res.queued) {
            if (res.fatalError) throw res.fatalError;
            return false;
        }
        return true;
    },
    async updateBulkRecord(sheet, updatesArray) {
        const key = sheet.toLowerCase().replace('layanan', '');
        if (!this.appData[key] || !Array.isArray(updatesArray)) {
            return { ok: false, successCount: 0, failedCount: updatesArray?.length || 0, queuedCount: 0, total: updatesArray?.length || 0, errors: ['Data tidak valid'] };
        }

        let successCount = 0;
        let failedCount = 0;
        let queuedCount = 0;
        const errors = [];

        for (const req of updatesArray) {
            if (!req || !req.id) {
                failedCount++;
                errors.push('ID tidak valid');
                continue;
            }
            try {
                let res;
                if (sheet === 'Produksi') {
                    res = await this.updateTransactionWithQuota(req.id, req.data, { forBulk: true });
                } else {
                    res = await this._performUpdateRecord(sheet, req.id, req.data, { allowQueue: true });
                }
                if (res && res.synced) {
                    successCount++;
                } else {
                    failedCount++;
                    if (res && res.queued) queuedCount++;
                    if (res && res.error) errors.push(`${req.id}: ${res.error}`);
                }
            } catch (err) {
                failedCount++;
                errors.push(`${req.id}: ${this.formatFirebaseDataError(err)}`);
            }
        }

        this.appData[key] = this.sortDataByIdDesc(this.appData[key]);
        this.scheduleCacheSave();

        return {
            ok: failedCount === 0,
            successCount,
            failedCount,
            queuedCount,
            total: updatesArray.length,
            errors
        };
    },
    async deleteRecord(sheet, id) {
        const key = sheet.toLowerCase().replace('layanan', '');
        if (!this.appData[key]) return false;

        const idx = this.appData[key].findIndex(r => r && r.ID === id);
        if (idx === -1) return false;

        const targetObj = { ...this.appData[key][idx] };

        // Bila menghapus transaksi Potong Kuota yang aktif, kembalikan kuota ke pelanggan berdasarkan ID Pelanggan
        if (sheet === 'Produksi') {
            const normStatus = this.normalizeTxStatus(targetObj.Status);
            const normPmb = this.normalizePaymentStatus(targetObj.Pembayaran, {
                hasQuotaUsed: parseFloat(targetObj['Kg Terpakai']) > 0,
                totalHarga: targetObj['Total Harga']
            });
            const usedKg = parseFloat(targetObj['Kg Terpakai']) || 0;
            if (normStatus !== 'Batal' && normPmb === 'Potong Kuota' && usedKg > 0) {
                const cust = this.findCustomerRecord(targetObj['ID Pelanggan'], targetObj['Nama Pelanggan']);
                if (cust) {
                    await this.adjustCustomerQuota(cust.ID, usedKg);
                }
            }
        }

        this.appData[key].splice(idx, 1);
        this.scheduleCacheSave();

        const op = { type: 'delete', sheet, key, recordId: id };
        try {
            await this._executeFirebaseWrite(op);
            return true;
        } catch (err) {
            if (this.isNetworkWriteFailure(err)) {
                this.enqueueSyncOp(op);
                return true;
            }
            // Roll back jika ditolak non-jaringan
            this.appData[key].splice(idx, 0, targetObj);
            throw err;
        }
    },
    findCustomerRecord(idPelanggan, namaPelanggan = '') {
        const list = this.appData.pelanggan || [];
        if (idPelanggan) {
            const byId = list.find(p => p && String(p.ID || '') === String(idPelanggan));
            if (byId) return byId;
        }
        if (namaPelanggan) {
            const cleanName = String(namaPelanggan).trim().toLowerCase();
            return list.find(p => p && String(p['Nama Pelanggan'] || '').trim().toLowerCase() === cleanName) || null;
        }
        return null;
    },
    async adjustCustomerQuota(customerId, deltaKg) {
        const delta = Math.round((Number(deltaKg) || 0) * 100) / 100;
        if (!customerId || Math.abs(delta) < 0.0001) return { synced: true, queued: false };

        const list = this.appData.pelanggan || [];
        const idx = list.findIndex(p => p && String(p.ID) === String(customerId));
        const currentLocal = idx !== -1 ? (parseFloat(list[idx]['Sisa Kuota (Kg)']) || 0) : 0;
        const optimisticNext = Math.max(0, Math.round((currentLocal + delta) * 100) / 100);

        if (typeof navigator !== 'undefined' && navigator.onLine) {
            try {
                const quotaRef = ref(database, `appData/pelanggan/${customerId}/Sisa Kuota (Kg)`);
                const txRes = await this.withTimeout(
                    runTransaction(quotaRef, (currVal) => {
                        const base = parseFloat(currVal !== null && currVal !== undefined ? currVal : currentLocal) || 0;
                        return Math.max(0, Math.round((base + delta) * 100) / 100);
                    }),
                    WRITE_TIMEOUT_MS,
                    'Timeout memperbarui kuota pelanggan ke Firebase.'
                );
                if (txRes && txRes.committed) {
                    const finalQuota = parseFloat(txRes.snapshot.val()) || 0;
                    if (idx !== -1) {
                        this.appData.pelanggan[idx] = { ...this.appData.pelanggan[idx], 'Sisa Kuota (Kg)': finalQuota };
                        this.scheduleCacheSave();
                    }
                    return { synced: true, queued: false, nextQuota: finalQuota };
                }
            } catch (err) {
                if (!this.isNetworkWriteFailure(err)) {
                    throw err;
                }
                // Jatuh ke antrean offline di bawah bila gagal jaringan / timeout
            }
        }

        const res = await this._performUpdateRecord('Pelanggan', customerId, { 'Sisa Kuota (Kg)': optimisticNext }, { allowQueue: true });
        return { ...res, nextQuota: optimisticNext };
    },
    async saveTransactionWithQuota({ isEdit = false, oldTx = null, payload, newCustomer = null }) {
        const txData = { ...payload };
        txData.Pembayaran = this.normalizePaymentStatus(txData.Pembayaran);
        txData.Status = this.normalizeTxStatus(txData.Status);

        let createdCustomer = null;
        if (newCustomer && !txData['ID Pelanggan']) {
            createdCustomer = await this.saveRecord('Pelanggan', newCustomer);
            txData['ID Pelanggan'] = createdCustomer.ID;
        }

        const entryDate = new Date();
        let needsAtomicNota = false;
        let notaDateIso = entryDate.toISOString();

        if (!isEdit) {
            txData['ID'] = this.generateUniqueRecordId('Produksi');
            if (!txData['Waktu Masuk']) {
                txData['Waktu Masuk'] = new Intl.DateTimeFormat('id-ID', {
                    day: '2-digit', month: '2-digit', year: 'numeric',
                    hour: '2-digit', minute: '2-digit', second: '2-digit'
                }).format(entryDate);
            }

            try {
                txData['No Nota'] = await this.allocateAtomicNotaNumber(entryDate);
            } catch (notaErr) {
                if (this.isNetworkWriteFailure(notaErr)) {
                    txData['No Nota'] = this.generateOfflineProvisionalNota(entryDate);
                    needsAtomicNota = true;
                } else {
                    throw new Error('Gagal membuat nomor nota unik: ' + (notaErr?.message || notaErr));
                }
            }
        }

        const oldNormPmb = isEdit && oldTx
            ? this.normalizePaymentStatus(oldTx.Pembayaran, {
                hasQuotaUsed: parseFloat(oldTx['Kg Terpakai']) > 0,
                totalHarga: oldTx['Total Harga']
            })
            : '';
        const oldUsedKg = (isEdit && oldTx && this.normalizeTxStatus(oldTx.Status) !== 'Batal' && oldNormPmb === 'Potong Kuota')
            ? (parseFloat(oldTx['Kg Terpakai']) || 0)
            : 0;
        const oldCust = (isEdit && oldTx)
            ? this.findCustomerRecord(oldTx['ID Pelanggan'], oldTx['Nama Pelanggan'])
            : null;

        const newUsedKg = (txData.Status !== 'Batal' && txData.Pembayaran === 'Potong Kuota')
            ? (parseFloat(txData['Kg Terpakai']) || 0)
            : 0;
        const newCust = this.findCustomerRecord(txData['ID Pelanggan'], txData['Nama Pelanggan']);
        if (newCust && !txData['ID Pelanggan']) {
            txData['ID Pelanggan'] = newCust.ID;
        }

        let savedTx;
        if (isEdit) {
            await this.updateRecord('Produksi', txData.ID, txData);
            savedTx = { ...txData };
        } else {
            savedTx = await this.saveRecord('Produksi', txData, { needsAtomicNota, notaDateIso });
        }

        // Sesuaikan kuota berdasarkan ID Pelanggan secara konsisten
        if (oldCust && newCust && String(oldCust.ID) === String(newCust.ID)) {
            const delta = Math.round((oldUsedKg - newUsedKg) * 100) / 100;
            if (Math.abs(delta) >= 0.0001) {
                await this.adjustCustomerQuota(newCust.ID, delta);
            }
        } else {
            if (oldCust && oldUsedKg > 0) {
                await this.adjustCustomerQuota(oldCust.ID, oldUsedKg);
            }
            if (newCust && newUsedKg > 0) {
                await this.adjustCustomerQuota(newCust.ID, -newUsedKg);
            }
        }

        return savedTx;
    },
    async updateTransactionWithQuota(id, partialUpdate, { forBulk = false } = {}) {
        const oldTx = (this.appData.produksi || []).find(r => r && r.ID === id);
        if (!oldTx) {
            return { ok: false, synced: false, queued: false, error: 'Transaksi tidak ditemukan' };
        }

        const patch = { ...partialUpdate };
        const oldStatus = this.normalizeTxStatus(oldTx.Status);
        const oldPmb = this.normalizePaymentStatus(oldTx.Pembayaran, {
            hasQuotaUsed: parseFloat(oldTx['Kg Terpakai']) > 0,
            totalHarga: oldTx['Total Harga']
        });

        let nextStatus = patch.Status !== undefined ? this.normalizeTxStatus(patch.Status) : oldStatus;
        let nextPmb = patch.Pembayaran !== undefined
            ? this.normalizePaymentStatus(patch.Pembayaran, {
                hasQuotaUsed: parseFloat(patch['Kg Terpakai'] ?? oldTx['Kg Terpakai']) > 0,
                totalHarga: patch['Total Harga'] ?? oldTx['Total Harga']
            })
            : oldPmb;

        if (patch.Pembayaran !== undefined) {
            const legacyMethod = this.extractLegacyPaymentMethod(patch.Pembayaran);
            if (legacyMethod && !patch['Cara Bayar'] && !oldTx['Cara Bayar']) {
                patch['Cara Bayar'] = legacyMethod;
            }
        }

        patch.Status = nextStatus;
        patch.Pembayaran = nextPmb;

        const oldActiveKg = (oldStatus !== 'Batal' && oldPmb === 'Potong Kuota')
            ? (parseFloat(oldTx['Kg Terpakai']) || 0)
            : 0;

        // Bila status bayar berpindah dari Potong Kuota -> non-Potong Kuota (mis. Lunas/Belum Lunas/DP)
        if (oldPmb === 'Potong Kuota' && nextPmb !== 'Potong Kuota') {
            if (patch['Total Harga'] === undefined && Number(oldTx['Total Harga'] || 0) === 0 && oldTx['Detail Layanan JSON']) {
                try {
                    const parsed = JSON.parse(oldTx['Detail Layanan JSON']);
                    if (!Array.isArray(parsed)) {
                        const sub = Math.max(0, Number(parsed.subtotal || 0));
                        const disk = Math.max(0, Number(patch.Diskon ?? parsed.diskon ?? oldTx.Diskon ?? 0));
                        patch['Total Harga'] = Math.max(0, sub - disk);
                        patch['Detail Layanan JSON'] = JSON.stringify({
                            ...parsed,
                            potonganMember: 0,
                            kgTerpakai: 0
                        });
                    }
                } catch (_) {}
            }
            patch['Kg Terpakai'] = 0;
            patch['Potongan Member'] = 0;
        }

        const effectiveTotal = Math.max(0, Number(patch['Total Harga'] !== undefined ? patch['Total Harga'] : oldTx['Total Harga']) || 0);
        patch['Total Harga'] = effectiveTotal;

        if (nextPmb === 'Lunas' || (nextPmb === 'Potong Kuota' && effectiveTotal === 0)) {
            patch['DP'] = 0;
            patch['Sisa Bayar'] = 0;
        } else if (nextPmb === 'Belum Lunas' || (nextPmb === 'Potong Kuota' && effectiveTotal > 0)) {
            patch['DP'] = 0;
            patch['Sisa Bayar'] = effectiveTotal;
        } else if (nextPmb === 'DP') {
            const rawDp = Number(patch['DP'] !== undefined ? patch['DP'] : oldTx['DP']) || 0;
            const validDp = Math.min(Math.max(0, rawDp), effectiveTotal);
            patch['DP'] = validDp;
            patch['Sisa Bayar'] = Math.max(0, effectiveTotal - validDp);
        }

        const nextActiveKg = (nextStatus !== 'Batal' && nextPmb === 'Potong Kuota')
            ? (parseFloat(patch['Kg Terpakai'] !== undefined ? patch['Kg Terpakai'] : oldTx['Kg Terpakai']) || 0)
            : 0;

        const quotaDelta = Math.round((oldActiveKg - nextActiveKg) * 100) / 100;

        const writeRes = await this._performUpdateRecord('Produksi', id, patch, { allowQueue: true });
        if (!writeRes.synced && !writeRes.queued) {
            if (!forBulk && writeRes.fatalError) throw writeRes.fatalError;
            return writeRes;
        }

        if (Math.abs(quotaDelta) >= 0.0001) {
            const cust = this.findCustomerRecord(
                patch['ID Pelanggan'] || oldTx['ID Pelanggan'],
                patch['Nama Pelanggan'] || oldTx['Nama Pelanggan']
            );
            if (cust) {
                try {
                    await this.adjustCustomerQuota(cust.ID, quotaDelta);
                } catch (quotaErr) {
                    console.warn('Gagal menyesuaikan kuota pelanggan:', quotaErr);
                }
            }
        }

        return writeRes;
    },
    hasPendingPhotoUpload(recordId) {
        if (!recordId) return false;
        const activeUid = auth.currentUser?.uid || this.firebaseUser?.uid || '';
        return (this.syncQueue || []).some(op =>
            op &&
            op.sheet === 'Produksi' &&
            op.recordId === recordId &&
            op.needsPhotoUpload &&
            (!activeUid || !op.uid || op.uid === activeUid)
        );
    },
    clearQueuedPhotoUpload(recordId) {
        if (!recordId || !Array.isArray(this.syncQueue) || this.syncQueue.length === 0) return;
        let changed = false;
        const nextQueue = [];
        for (const op of this.syncQueue) {
            if (!op) continue;
            if (op.sheet === 'Produksi' && op.recordId === recordId) {
                if (op.isPhotoQueueOnly) {
                    changed = true;
                    continue;
                }
                if (op.needsPhotoUpload) {
                    op.needsPhotoUpload = false;
                    changed = true;
                }
            }
            nextQueue.push(op);
        }
        if (changed) {
            this.syncQueue = nextQueue;
            this.persistSyncQueue();
        }
    },
    markOrQueuePhotoUpload(recordId, dataUrl, errorMsg = '') {
        if (!recordId || !dataUrl || !String(dataUrl).startsWith('data:image/')) return;
        const activeUid = auth.currentUser?.uid || this.firebaseUser?.uid || '';

        const existingDataOp = (this.syncQueue || []).find(op =>
            op &&
            op.sheet === 'Produksi' &&
            op.recordId === recordId &&
            !op.isPhotoQueueOnly &&
            (op.type === 'save' || op.type === 'update') &&
            op.payload &&
            op.payload.Foto !== undefined &&
            (!activeUid || !op.uid || op.uid === activeUid)
        );

        if (existingDataOp) {
            existingDataOp.payload.Foto = dataUrl;
            existingDataOp.needsPhotoUpload = true;
            if (errorMsg) existingDataOp.lastError = errorMsg;
            this.persistSyncQueue();
            this.scheduleCacheSave();
            this.scheduleSyncQueueRetry((existingDataOp.attempts || 0) + 1);
            return existingDataOp;
        }

        // Hapus entri antrean foto lama untuk record ini sebelum menambahkan versi terbaru
        if (Array.isArray(this.syncQueue) && this.syncQueue.length > 0) {
            this.syncQueue = this.syncQueue.filter(op =>
                !(op && op.isPhotoQueueOnly && op.sheet === 'Produksi' && op.recordId === recordId)
            );
        }

        return this.enqueueSyncOp({
            type: 'update',
            sheet: 'Produksi',
            key: 'produksi',
            recordId,
            payload: { Foto: dataUrl },
            needsPhotoUpload: true,
            isPhotoQueueOnly: true,
            lastError: errorMsg || 'Upload foto ke Cloudinary gagal; masuk antrean untuk dicoba ulang saat online.'
        });
    },
    async uploadTransactionPhoto(dataUrlOrUrl, txHint = '') {
        if (!dataUrlOrUrl) return '';
        const raw = String(dataUrlOrUrl).trim();
        // URL lama (Cloudinary / Google Drive / HTTP) tetap dipertahankan apa adanya
        if (!raw.startsWith('data:image/')) {
            return raw;
        }
        const { cloudName, uploadPreset } = getCloudinaryConfig(this.appData?.pengaturan);
        const result = await uploadToCloudinary(raw, {
            cloudName,
            uploadPreset,
            timeoutMs: FIREBASE_TIMEOUT_MS
        });
        return result.secureUrl;
    },

    // ================= MIGRASI FOTO BASE64 -> CLOUDINARY (ADMIN, FASE 13) =================
    async _fetchProduksiKeysForMigration(fbUser) {
        if (typeof fetch !== 'function' || !firebaseConfig.databaseURL || !fbUser?.getIdToken) {
            return null;
        }
        try {
            const token = await fbUser.getIdToken();
            const baseUrl = String(firebaseConfig.databaseURL).replace(/\/+$/, '');
            const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const timerId = controller ? setTimeout(() => controller.abort(), FIREBASE_TIMEOUT_MS) : null;
            try {
                const res = await fetch(`${baseUrl}/appData/produksi.json?shallow=true&auth=${encodeURIComponent(token)}`, {
                    cache: 'no-store',
                    signal: controller ? controller.signal : undefined
                });
                if (!res || !res.ok) return null;
                const json = await res.json();
                if (json === null) return [];
                if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
                const entries = Object.entries(json);
                if (entries.length > 0 && entries.some(([, v]) => v !== true && typeof v !== 'boolean')) {
                    return null;
                }
                return entries.map(([k]) => k).sort();
            } finally {
                if (timerId) clearTimeout(timerId);
            }
        } catch (_) {
            return null;
        }
    },
    async _migrateSingleProduksiPhotoRecord(fbKey, knownRawFotoOrItem = undefined, { isRetry = false } = {}) {
        let rawFoto = '';
        let recordId = fbKey;

        if (knownRawFotoOrItem !== undefined) {
            if (knownRawFotoOrItem && typeof knownRawFotoOrItem === 'object') {
                rawFoto = String(knownRawFotoOrItem.Foto || '').trim();
                recordId = String(knownRawFotoOrItem.ID || fbKey);
            } else {
                rawFoto = String(knownRawFotoOrItem || '').trim();
            }
        } else {
            const fotoSnap = await this.withTimeout(
                get(ref(database, `appData/produksi/${fbKey}/Foto`)),
                FIREBASE_TIMEOUT_MS,
                'Timeout membaca foto transaksi dari Firebase.'
            );
            rawFoto = fotoSnap && fotoSnap.exists() ? String(fotoSnap.val() || '').trim() : '';
        }

        if (!rawFoto) {
            if (!isRetry) this.photoMigration.noPhotoCount += 1;
            return { outcome: 'no_photo' };
        }
        if (!isBase64PhotoValue(rawFoto)) {
            if (!isRetry && isRemotePhotoUrl(rawFoto)) {
                this.photoMigration.skippedUrlCount += 1;
            } else if (!isRetry) {
                this.photoMigration.noPhotoCount += 1;
            }
            if (isRetry) {
                this.photoMigration.failedItems = (this.photoMigration.failedItems || []).filter(f => f && f.key !== fbKey);
            }
            return { outcome: 'skipped_url' };
        }

        const beforeBytes = measureUtf8Bytes(rawFoto);
        const alreadyInFailed = (this.photoMigration.failedItems || []).some(f => f && f.key === fbKey);
        if (!isRetry && !alreadyInFailed) {
            this.photoMigration.legacyFoundCount += 1;
        }

        try {
            const secureUrl = await this.uploadTransactionPhoto(rawFoto, recordId);
            if (!isRemotePhotoUrl(secureUrl)) {
                throw new Error('URL hasil upload Cloudinary tidak valid.');
            }
            await this.withTimeout(
                update(ref(database, `appData/produksi/${fbKey}`), { Foto: secureUrl }),
                WRITE_TIMEOUT_MS,
                'Timeout menyimpan URL foto ke Firebase.'
            );

            // Hanya perbarui state memori setelah RTDB terkonfirmasi tersimpan
            const memIdx = (this.appData.produksi || []).findIndex(r => r && (r.ID === recordId || r.ID === fbKey));
            if (memIdx !== -1) {
                const updatedList = [...this.appData.produksi];
                updatedList[memIdx] = {
                    ...updatedList[memIdx],
                    Foto: secureUrl
                };
                this.appData.produksi = updatedList;
            }

            this.photoMigration.migratedCount += 1;
            this.photoMigration.bytesBefore += beforeBytes;
            this.photoMigration.bytesAfter += measureUtf8Bytes(secureUrl);
            this.photoMigration.failedItems = (this.photoMigration.failedItems || []).filter(f => f && f.key !== fbKey);
            return { outcome: 'migrated', secureUrl };
        } catch (err) {
            const errMsg = err?.message || 'Gagal upload atau menyimpan URL foto.';
            const filtered = (this.photoMigration.failedItems || []).filter(f => f && f.key !== fbKey);
            filtered.push({ key: fbKey, id: recordId, error: errMsg });
            this.photoMigration.failedItems = filtered;
            return { outcome: 'failed', error: errMsg };
        }
    },
    pausePhotoMigration() {
        photoMigrationPauseRequested = true;
        if (this.photoMigration.status === 'running') {
            this.photoMigration.status = 'paused';
            this.photoMigration.updatedAt = Date.now();
            savePhotoMigrationState(this.photoMigration);
        }
    },
    resetPhotoMigrationProgress() {
        if (inFlightPhotoMigrationPromise || this.photoMigration.status === 'running') return;
        this.photoMigration = createDefaultPhotoMigrationState();
        clearPhotoMigrationState();
    },
    async startPhotoMigration({ resume = true, batchSize = PHOTO_MIGRATION_BATCH_SIZE } = {}) {
        if (this.normalizeUserRole(this.currentUser?.Role) !== 'ADMIN') {
            throw new Error('Hanya Admin yang dapat menjalankan migrasi foto ke Cloudinary.');
        }
        if (inFlightPhotoMigrationPromise) {
            return await inFlightPhotoMigrationPromise;
        }
        const fbUser = auth.currentUser || this.firebaseUser;
        if (!fbUser) {
            throw new Error('Sesi Admin belum terautentikasi ke Firebase.');
        }
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            throw new Error('Koneksi internet sedang offline. Hubungkan internet terlebih dahulu.');
        }

        const effectiveBatchSize = Math.max(1, Number(batchSize) || PHOTO_MIGRATION_BATCH_SIZE);
        const runMigration = async () => {
            photoMigrationPauseRequested = false;
            const shouldReset = !resume || this.photoMigration.status === 'completed';
            if (shouldReset) {
                this.photoMigration = {
                    ...createDefaultPhotoMigrationState(),
                    status: 'running',
                    startedAt: Date.now(),
                    updatedAt: Date.now()
                };
            } else {
                this.photoMigration.status = 'running';
                this.photoMigration.lastError = '';
                if (!this.photoMigration.startedAt) {
                    this.photoMigration.startedAt = Date.now();
                }
                this.photoMigration.updatedAt = Date.now();
            }
            savePhotoMigrationState(this.photoMigration);

            const yieldFrame = () => new Promise(resolve => setTimeout(resolve, 25));

            try {
                const shallowKeys = await this._fetchProduksiKeysForMigration(fbUser);

                if (Array.isArray(shallowKeys)) {
                    this.photoMigration.totalRecords = shallowKeys.length;
                    const cursor = this.photoMigration.lastCursorKey;
                    const pendingKeys = cursor ? shallowKeys.filter(k => k > cursor) : shallowKeys;
                    if (cursor) {
                        this.photoMigration.scannedCount = Math.max(
                            this.photoMigration.scannedCount,
                            shallowKeys.length - pendingKeys.length
                        );
                    }
                    savePhotoMigrationState(this.photoMigration);

                    for (let i = 0; i < pendingKeys.length; i += effectiveBatchSize) {
                        if (photoMigrationPauseRequested) break;
                        const batch = pendingKeys.slice(i, i + effectiveBatchSize);

                        for (const fbKey of batch) {
                            if (photoMigrationPauseRequested) break;
                            if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                                this.photoMigration.status = 'paused';
                                this.photoMigration.lastError = 'Koneksi terputus di tengah migrasi. Tekan Lanjutkan saat online kembali.';
                                this.photoMigration.updatedAt = Date.now();
                                savePhotoMigrationState(this.photoMigration);
                                return this.photoMigration;
                            }

                            await this._migrateSingleProduksiPhotoRecord(fbKey);
                            this.photoMigration.scannedCount += 1;
                            this.photoMigration.lastCursorKey = fbKey;
                            this.photoMigration.updatedAt = Date.now();
                        }

                        savePhotoMigrationState(this.photoMigration);
                        if (!photoMigrationPauseRequested) {
                            await yieldFrame();
                        }
                    }
                } else {
                    // Fallback chunked orderByKey() bila shallow REST endpoint tidak tersedia
                    let cursorKey = this.photoMigration.lastCursorKey || '';
                    while (!photoMigrationPauseRequested) {
                        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                            this.photoMigration.status = 'paused';
                            this.photoMigration.lastError = 'Koneksi terputus di tengah migrasi. Tekan Lanjutkan saat online kembali.';
                            this.photoMigration.updatedAt = Date.now();
                            savePhotoMigrationState(this.photoMigration);
                            return this.photoMigration;
                        }

                        const chunkQuery = cursorKey
                            ? query(ref(database, 'appData/produksi'), orderByKey(), startAfter(cursorKey), limitToFirst(effectiveBatchSize))
                            : query(ref(database, 'appData/produksi'), orderByKey(), limitToFirst(effectiveBatchSize));
                        const snap = await this.withTimeout(
                            get(chunkQuery),
                            FIREBASE_TIMEOUT_MS,
                            'Timeout membaca batch foto transaksi dari Firebase.'
                        );
                        const entries = this._extractSnapshotEntries(snap);
                        if (entries.length === 0) break;

                        for (const [fbKey, item] of entries) {
                            if (photoMigrationPauseRequested) break;
                            await this._migrateSingleProduksiPhotoRecord(fbKey, item);
                            cursorKey = fbKey;
                            this.photoMigration.scannedCount += 1;
                            this.photoMigration.totalRecords = Math.max(this.photoMigration.totalRecords, this.photoMigration.scannedCount);
                            this.photoMigration.lastCursorKey = fbKey;
                            this.photoMigration.updatedAt = Date.now();
                        }

                        savePhotoMigrationState(this.photoMigration);
                        if (photoMigrationPauseRequested || entries.length < effectiveBatchSize) {
                            break;
                        }
                        await yieldFrame();
                    }
                }

                if (photoMigrationPauseRequested) {
                    this.photoMigration.status = 'paused';
                } else {
                    this.photoMigration.status = 'completed';
                    this.photoMigration.completedAt = Date.now();
                }
                this.photoMigration.updatedAt = Date.now();
                savePhotoMigrationState(this.photoMigration);
                this.scheduleCacheSave();
                return this.photoMigration;
            } catch (err) {
                console.error('Migrasi foto lama ke Cloudinary gagal:', err);
                this.photoMigration.status = 'error';
                this.photoMigration.lastError = err?.message || 'Terjadi kesalahan saat migrasi foto.';
                this.photoMigration.updatedAt = Date.now();
                savePhotoMigrationState(this.photoMigration);
                throw err;
            } finally {
                photoMigrationPauseRequested = false;
                inFlightPhotoMigrationPromise = null;
            }
        };

        inFlightPhotoMigrationPromise = runMigration();
        return await inFlightPhotoMigrationPromise;
    },
    async retryFailedPhotoMigrations(batchSize = PHOTO_MIGRATION_BATCH_SIZE) {
        if (this.normalizeUserRole(this.currentUser?.Role) !== 'ADMIN') {
            throw new Error('Hanya Admin yang dapat mengulang migrasi foto yang gagal.');
        }
        if (inFlightPhotoMigrationPromise) {
            return await inFlightPhotoMigrationPromise;
        }
        const targets = [...(this.photoMigration.failedItems || [])];
        if (targets.length === 0) return this.photoMigration;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            throw new Error('Koneksi internet sedang offline.');
        }

        const effectiveBatchSize = Math.max(1, Number(batchSize) || PHOTO_MIGRATION_BATCH_SIZE);
        const runRetry = async () => {
            photoMigrationPauseRequested = false;
            const prevStatus = this.photoMigration.status;
            this.photoMigration.status = 'running';
            this.photoMigration.lastError = '';
            savePhotoMigrationState(this.photoMigration);
            try {
                for (let i = 0; i < targets.length; i += effectiveBatchSize) {
                    if (photoMigrationPauseRequested) break;
                    const batch = targets.slice(i, i + effectiveBatchSize);
                    for (const item of batch) {
                        if (photoMigrationPauseRequested) break;
                        await this._migrateSingleProduksiPhotoRecord(item.key, undefined, { isRetry: true });
                        this.photoMigration.updatedAt = Date.now();
                    }
                    savePhotoMigrationState(this.photoMigration);
                    if (!photoMigrationPauseRequested) {
                        await new Promise(resolve => setTimeout(resolve, 25));
                    }
                }
                this.photoMigration.status = photoMigrationPauseRequested
                    ? 'paused'
                    : (prevStatus === 'completed' || this.photoMigration.totalRecords <= this.photoMigration.scannedCount ? 'completed' : 'paused');
                this.photoMigration.updatedAt = Date.now();
                savePhotoMigrationState(this.photoMigration);
                this.scheduleCacheSave();
                return this.photoMigration;
            } finally {
                photoMigrationPauseRequested = false;
                inFlightPhotoMigrationPromise = null;
            }
        };

        inFlightPhotoMigrationPromise = runRetry();
        return await inFlightPhotoMigrationPromise;
    },

    // ================= AUTH & USER SECURITY (FASE 2) =================
    usernameToSyntheticEmail(username) {
        const slug = String(username || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
        return slug ? `${slug}@wrlaundry.local` : '';
    },
    normalizeUserRole(role) {
        const upper = String(role || '').trim().toUpperCase();
        if (upper === 'ADMIN') return 'ADMIN';
        if (upper === 'STAFF') return 'STAFF';
        return null; // Default-deny untuk role kosong / tidak dikenal
    },
    isUserActive(userRecord) {
        if (!userRecord) return false;
        if (userRecord.Aktif === false || String(userRecord.Aktif).toLowerCase() === 'false') return false;
        if (String(userRecord.Status || '').trim().toUpperCase() === 'NONAKTIF') return false;
        return true;
    },
    toSafeUserProfile(userRecord) {
        if (!userRecord) return null;
        const { Password, ...rest } = userRecord;
        const displayName = rest['Nama Lengkap'] || rest['Nama User'] || rest.Nama || rest.Username || 'Pengguna';
        const role = this.normalizeUserRole(rest.Role);
        return {
            ...rest,
            Nama: displayName,
            'Nama Lengkap': displayName,
            'Nama User': rest['Nama User'] || displayName,
            Role: role || ''
        };
    },
    setCurrentUserSession(userRecord) {
        const safeUser = this.toSafeUserProfile(userRecord);
        this.currentUser = safeUser;
        if (safeUser) {
            // Hanya cache tampilan nama & info non-sensitif; BUKAN bukti otorisasi login
            localStorage.setItem('zettbotUserAuth', JSON.stringify({
                ID: safeUser.ID || '',
                UID: safeUser.UID || '',
                Username: safeUser.Username || '',
                Nama: safeUser.Nama,
                'Nama Lengkap': safeUser['Nama Lengkap'],
                Role: safeUser.Role
            }));
        } else {
            localStorage.removeItem('zettbotUserAuth');
        }
    },
    beginAuthTransition() {
        authTransitionDepth += 1;
        bgAuthRunSeq += 1;
        inFlightBgAuthPromise = null;
        this.isAuthTransitioning = true;
    },
    endAuthTransition() {
        authTransitionDepth = Math.max(0, authTransitionDepth - 1);
        this.isAuthTransitioning = authTransitionDepth > 0;
    },
    clearCurrentUserSession(message = '', expectedUid = undefined) {
        const currentUid = String(this.currentUser?.UID || '').trim();
        if (expectedUid !== undefined) {
            const targetUid = String(expectedUid || '').trim();
            // Hanya bersihkan bila currentUser sudah kosong atau milik UID yang dimaksud (cegah sesi akun baru terhapus oleh event basi)
            if (currentUid && (!targetUid || currentUid !== targetUid)) {
                return false;
            }
        }
        if (activeUsersWatcherUnsubscribe) {
            activeUsersWatcherUnsubscribe();
            activeUsersWatcherUnsubscribe = null;
        }
        this.cleanupRealtimeDataListeners();
        // Cache lokal dilindungi: jangan hapus cache saat sesi dibersihkan otomatis
        this.currentUser = null;
        this.authVerifiedOnce = false;
        this.authVerifiedUid = '';
        if (typeof localStorage !== 'undefined') {
            localStorage.removeItem(RECOVERY_KEYS.USER_AUTH);
        }
        if (message) {
            this.authError = message;
        }
        return true;
    },
    verifyAuthSessionInBackground(routerInstance = null) {
        if (this.isAuthTransitioning || this.isMigratingAuth) {
            return Promise.resolve(null);
        }
        if (inFlightBgAuthPromise) return inFlightBgAuthPromise;

        const runSeq = ++bgAuthRunSeq;
        const initialUid = String(auth.currentUser?.uid || this.firebaseUser?.uid || this.currentUser?.UID || '').trim();

        const isStaleOrSuperseded = (verifiedUid = '') => {
            if (runSeq !== bgAuthRunSeq) return true;
            if (this.isAuthTransitioning || this.isMigratingAuth) return true;
            const liveUser = auth.currentUser;
            if (!verifiedUid) {
                // Bila latar menghasilkan null tetapi auth live sekarang terisi user -> batalkan diam-diam
                return Boolean(liveUser);
            }
            if (liveUser && String(liveUser.uid || '') !== String(verifiedUid)) {
                return true;
            }
            const activeSessionUid = String(this.currentUser?.UID || '').trim();
            if (activeSessionUid && activeSessionUid !== String(verifiedUid)) {
                return true;
            }
            return false;
        };

        const bgPromise = (async () => {
            try {
                const fbUser = await this.waitForAuthReady();
                const currentRoute = routerInstance?.currentRoute?.value;

                if (!fbUser) {
                    if (isStaleOrSuperseded('')) return null;
                    this.clearCurrentUserSession(
                        this.lastAuthTimedOut
                            ? 'Verifikasi sesi timeout. Periksa koneksi atau masuk kembali.'
                            : '',
                        initialUid
                    );
                    if (!isStaleOrSuperseded('') && currentRoute && currentRoute.path.startsWith('/admin')) {
                        routerInstance.replace('/');
                    }
                    return null;
                }

                if (isStaleOrSuperseded(fbUser.uid)) return null;

                // Pastikan cache yang sedang tampil memang milik UID yang terautentikasi di Firebase Auth;
                // bila UID berbeda, simpan snapshot lama sebagai cadangan tanpa menghapusnya otomatis
                const cachedUser = readBootCachedUserHint();
                if (cachedUser && cachedUser.UID && cachedUser.UID !== fbUser.uid) {
                    if (typeof localStorage !== 'undefined') {
                        backupMismatchedCacheRaw(localStorage.getItem(APP_CACHE_KEY));
                    }
                    this.appData = createEmptyAppData();
                    this.hasLoadedAnyData = false;
                    this.isUsingCache = false;
                    this.hasFreshSync = false;
                }

                const needFresh = !this.authVerifiedOnce || this.authVerifiedUid !== fbUser.uid || this.currentUser?.UID !== fbUser.uid;
                const profile = await this.resolveAuthenticatedUser(fbUser, needFresh);

                if (isStaleOrSuperseded(fbUser.uid)) return null;

                if (!profile) {
                    if (!auth.currentUser && currentRoute && currentRoute.path.startsWith('/admin')) {
                        routerInstance.replace('/');
                    }
                    return null;
                }

                const role = this.normalizeUserRole(profile.Role);
                if (currentRoute) {
                    if (currentRoute.name === 'login' || currentRoute.path === '/') {
                        routerInstance.replace(role === 'STAFF' ? '/admin/staff' : '/admin');
                    } else if (role === 'STAFF' && currentRoute.path !== '/admin/staff') {
                        routerInstance.replace('/admin/staff');
                    }
                }

                // Mulai sync RTDB HANYA setelah Firebase Auth & user role terverifikasi
                this.fetchInitialData({ background: this.hasLoadedAnyData });
                return profile;
            } finally {
                if (inFlightBgAuthPromise === bgPromise) {
                    inFlightBgAuthPromise = null;
                }
            }
        })();

        inFlightBgAuthPromise = bgPromise;
        return bgPromise;
    },
    initAuthListener() {
        if (authStateUnsubscribe) return;
        let lastObservedAuthUid = String(auth.currentUser?.uid || this.currentUser?.UID || '').trim();
        authStateUnsubscribe = onAuthStateChanged(
            auth,
            (fbUser) => {
                const prevUid = lastObservedAuthUid;
                lastObservedAuthUid = String(fbUser?.uid || '').trim();
                this.authReady = true;
                this.firebaseUser = fbUser || null;
                if (!fbUser) {
                    if (this.isMigratingAuth || this.isAuthTransitioning) return;
                    // Periksa ulang auth.currentUser saat callback dieksekusi: bila sudah ada user baru yang login, abaikan event null basi
                    if (auth.currentUser) return;
                    this.clearCurrentUserSession('', prevUid);
                } else if (!this.isMigratingAuth) {
                    this.startActiveUserWatcher(fbUser.uid);
                }
            },
            (authErr) => {
                this.authReady = true;
                this.dataErrorCode = classifyErrorCode(authErr, { context: 'auth', isOffline: this.isOffline });
            }
        );
    },
    async _verifyFirebaseUserToken(fbUser, timeoutMs = AUTH_TIMEOUT_MS) {
        if (!fbUser) return null;
        const effectiveMs = Math.min(Math.max(1, Number(timeoutMs) || AUTH_TIMEOUT_MS), AUTH_TIMEOUT_MS);
        try {
            await this.withTimeout(
                fbUser.getIdToken(),
                effectiveMs,
                'Verifikasi token login habis waktu (timeout).'
            );
            this.firebaseUser = fbUser;
            return fbUser;
        } catch (e) {
            if (isDefinitiveAuthError(e)) {
                await this.logoutUser('Sesi login tidak valid atau telah kedaluwarsa.', { preserveCache: true });
                return null;
            }
            const errCode = classifyErrorCode(e, { context: 'auth', isOffline: this.isOffline });
            if (errCode === 'OFFLINE') {
                this.isOffline = true;
            }
            this.isDataStale = true;
            this.dataErrorCode = errCode;
            this.firebaseUser = fbUser;
            return fbUser;
        }
    },
    waitForAuthReady(timeoutMs = AUTH_TIMEOUT_MS) {
        this.initAuthListener();
        this.lastAuthTimedOut = false;

        if (this.authReady) {
            return this._verifyFirebaseUserToken(auth.currentUser || this.firebaseUser, timeoutMs);
        }

        const effectiveTimeoutMs = Math.max(1, Number(timeoutMs) || AUTH_TIMEOUT_MS);
        return new Promise((resolve) => {
            let settled = false;
            let unsub = null;
            let timer = null;

            const finish = async (fbUser, timedOut = false) => {
                if (settled) return;
                settled = true;
                if (timer) clearTimeout(timer);
                if (typeof unsub === 'function') {
                    try { unsub(); } catch (_) {}
                }
                if (timedOut) {
                    this.lastAuthTimedOut = true;
                    this.dataErrorCode = 'AUTH_TIMEOUT';
                    const fallbackUser = auth.currentUser || this.firebaseUser || null;
                    if (!fallbackUser) {
                        this.authError = 'Verifikasi sesi timeout. Periksa koneksi atau masuk kembali.';
                        resolve(null);
                        return;
                    }
                    resolve(await this._verifyFirebaseUserToken(fallbackUser, timeoutMs));
                    return;
                }
                this.authReady = true;
                this.firebaseUser = fbUser || null;
                resolve(await this._verifyFirebaseUserToken(fbUser, timeoutMs));
            };

            timer = setTimeout(() => {
                void finish(null, true);
            }, effectiveTimeoutMs);

            unsub = onAuthStateChanged(
                auth,
                (fbUser) => {
                    void finish(fbUser, false);
                },
                (authErr) => {
                    this.dataErrorCode = classifyErrorCode(authErr, { context: 'auth', isOffline: this.isOffline });
                    void finish(auth.currentUser || null, false);
                }
            );

            if (settled && typeof unsub === 'function') {
                try { unsub(); } catch (_) {}
            }
        });
    },
    async fetchUsersRawFromDb() {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
            const err = new Error('Tidak ada koneksi internet untuk memeriksa akun.');
            err.code = 'OFFLINE';
            throw err;
        }
        const snap = await this.withTimeout(
            get(ref(database, 'appData/users')),
            USERS_CHECK_TIMEOUT_MS,
            'Pemeriksaan data user ke Firebase timeout.'
        );
        if (!snap.exists()) return [];
        const rawVal = snap.val();
        return Object.entries(rawVal)
            .filter(([, item]) => item && typeof item === 'object' && item.ID)
            .map(([fbKey, item]) => ({ fbKey, data: item }));
    },
    async resolveAuthenticatedUser(fbUser, forceFresh = true, { allowDuringTransition = false } = {}) {
        if (!fbUser) {
            if (!this.isAuthTransitioning && !auth.currentUser) {
                this.clearCurrentUserSession('', '');
            }
            return null;
        }

        // Jalur cepat: sesi runtime ini sudah terverifikasi untuk UID yang sama dan tidak butuh fetch ulang users
        if (
            !forceFresh &&
            this.authVerifiedOnce &&
            this.authVerifiedUid === fbUser.uid &&
            this.currentUser?.UID === fbUser.uid &&
            this.normalizeUserRole(this.currentUser?.Role)
        ) {
            return this.currentUser;
        }

        const isSupersededBySwitch = () => {
            const liveUser = auth.currentUser;
            if (liveUser && String(liveUser.uid || '') !== String(fbUser.uid)) {
                return true;
            }
            if (!allowDuringTransition && (this.isAuthTransitioning || this.isMigratingAuth)) {
                return true;
            }
            return false;
        };

        const verifiedUser = await this._verifyFirebaseUserToken(fbUser);
        if (!verifiedUser || isSupersededBySwitch()) {
            return null;
        }

        let matchedRecord = null;
        try {
            if (forceFresh || !this.appData.users?.length) {
                const entries = await this.fetchUsersRawFromDb();
                const found = entries.find(e => String(e.data.UID || '') === String(fbUser.uid));
                matchedRecord = found ? found.data : null;
            } else {
                matchedRecord = (this.appData.users || []).find(u => u && String(u.UID || '') === String(fbUser.uid)) || null;
            }
        } catch (e) {
            console.warn('Gagal memeriksa profil user ke RTDB, mencoba cache lokal:', e);
            if (!this.appData.users?.length) {
                this.restoreFromLocalCache();
            }
            matchedRecord = (this.appData.users || []).find(u => u && String(u.UID || '') === String(fbUser.uid)) || null;
        }

        if (isSupersededBySwitch()) {
            return null;
        }

        const role = this.normalizeUserRole(matchedRecord?.Role);
        if (!matchedRecord || !this.isUserActive(matchedRecord) || !role) {
            await this.logoutUser('Akses ditolak: akun tidak ditemukan, dinonaktifkan, atau role tidak valid.', { preserveCache: true });
            return null;
        }

        this.authError = '';
        this.authVerifiedOnce = true;
        this.authVerifiedUid = fbUser.uid;
        this.setCurrentUserSession(matchedRecord);
        this.startActiveUserWatcher(fbUser.uid);
        return this.currentUser;
    },
    startActiveUserWatcher(uid) {
        if (!uid) return;
        if (activeUsersWatcherUnsubscribe) {
            activeUsersWatcherUnsubscribe();
            activeUsersWatcherUnsubscribe = null;
        }

        activeUsersWatcherUnsubscribe = onValue(ref(database, 'appData/users'), async (snapshot) => {
            if (this.isMigratingAuth || this.isAuthTransitioning) return;
            if (!auth.currentUser || auth.currentUser.uid !== uid) return;

            let matchedRecord = null;
            if (snapshot.exists()) {
                const entries = Object.values(snapshot.val() || {});
                matchedRecord = entries.find(u => u && String(u.UID || '') === String(uid)) || null;
            }

            if (this.isMigratingAuth || this.isAuthTransitioning) return;
            if (!auth.currentUser || auth.currentUser.uid !== uid) return;

            const role = this.normalizeUserRole(matchedRecord?.Role);
            if (!matchedRecord || !this.isUserActive(matchedRecord) || !role) {
                await this.logoutUser('Sesi Anda dihentikan karena akun telah dihapus atau dinonaktifkan oleh Admin.', { preserveCache: true });
                if (this.isAuthTransitioning || auth.currentUser) return;
                try {
                    const routerModule = await import('../router');
                    routerModule.default.replace({ name: 'login' });
                } catch (err) {
                    console.error('Gagal mengarahkan ke login:', err);
                }
                return;
            }

            this.setCurrentUserSession(matchedRecord);
        });
    },
    async syncUserRoleIndexEntry(userRecord) {
        if (!userRecord || !userRecord.UID) return;
        const uid = String(userRecord.UID).trim();
        const userId = String(userRecord.ID || '').trim();
        const role = this.normalizeUserRole(userRecord.Role);
        const active = this.isUserActive(userRecord);
        const roleRef = ref(database, `appData/userRoles/${uid}`);

        if (active && role && userId) {
            await set(roleRef, { userId, role });
        } else {
            await remove(roleRef);
        }
    },
    async ensureUserRolesIndexSeeded(entries = null) {
        try {
            const list = entries || await this.fetchUsersRawFromDb();
            const rolesSnap = await get(ref(database, 'appData/userRoles'));
            const existingRoles = rolesSnap.exists() ? (rolesSnap.val() || {}) : {};

            for (const entry of list) {
                const u = entry?.data;
                if (!u || !u.UID) continue;
                const uid = String(u.UID).trim();
                const userId = String(u.ID || '').trim();
                const role = this.normalizeUserRole(u.Role);
                const active = this.isUserActive(u);
                const curr = existingRoles[uid];

                if (active && role && userId) {
                    if (!curr || curr.userId !== userId || curr.role !== role) {
                        await set(ref(database, `appData/userRoles/${uid}`), { userId, role });
                    }
                } else if (curr) {
                    await remove(ref(database, `appData/userRoles/${uid}`));
                }
            }
        } catch (err) {
            console.warn('Gagal menyinkronkan indeks appData/userRoles:', err?.message || err);
        }
    },
    async persistUserPatch(fbKey, id, patchObj) {
        if (!this.appData.users) this.appData.users = [];
        const idx = this.appData.users.findIndex(r => r && String(r.ID) === String(id));
        const baseRecord = idx !== -1 ? { ...this.appData.users[idx] } : { ID: id };
        const mergedRecord = { ...baseRecord, ...patchObj, ID: id };

        if (idx !== -1) {
            this.appData.users[idx] = mergedRecord;
        } else {
            this.appData.users.push(mergedRecord);
        }
        this.appData.users = this.sortDataByIdDesc(this.appData.users);

        const targetKey = fbKey || id;
        await update(ref(database, `appData/users/${targetKey}`), this.sanitizeFbKeys(patchObj));

        if (mergedRecord.UID) {
            try {
                await this.syncUserRoleIndexEntry(mergedRecord);
            } catch (err) {
                console.warn('Gagal memperbarui indeks userRoles:', err?.message || err);
            }
        }

        return mergedRecord;
    },
    async loginWithUsername(usernameInput, passwordInput) {
        const cleanUsername = String(usernameInput || '').trim();
        const rawPassword = String(passwordInput || '');
        if (!cleanUsername || !rawPassword) {
            throw new Error('Username dan password wajib diisi!');
        }

        const internalAuthEmail = this.usernameToSyntheticEmail(cleanUsername);
        if (!internalAuthEmail) {
            throw new Error('Username akun tidak valid untuk proses autentikasi.');
        }

        this.authError = '';
        this.isMigratingAuth = true;
        this.beginAuthTransition();

        try {
            let fbUser = null;
            let matchedEntry = null;
            let needMigrateDb = false;

            try {
                // Login Firebase Auth lebih dulu agar RTDB rules (auth != null) mengizinkan membaca data users
                const cred = await signInWithEmailAndPassword(auth, internalAuthEmail, rawPassword);
                fbUser = cred.user;
            } catch (authErr) {
                const errCode = authErr?.code || '';
                if (errCode === 'auth/configuration-not-found' || errCode === 'auth/operation-not-allowed') {
                    throw new Error('Login Firebase Auth (Email/Password) belum diaktifkan di Firebase Console project kasirwaroeng-laundry.');
                }
                if (errCode === 'auth/user-disabled') {
                    throw new Error('Akun Firebase Auth ini telah dinonaktifkan.');
                }
                if (errCode === 'auth/too-many-requests') {
                    throw new Error('Terlalu banyak percobaan login gagal. Coba beberapa saat lagi.');
                }

                const isCredentialMiss = [
                    'auth/invalid-credential',
                    'auth/user-not-found',
                    'auth/wrong-password',
                    'auth/invalid-login-credentials'
                ].includes(errCode);

                if (isCredentialMiss) {
                    let preAuthEntries = [];
                    try {
                        preAuthEntries = await this.fetchUsersRawFromDb();
                    } catch (e) {
                        preAuthEntries = [];
                    }

                    matchedEntry = preAuthEntries.find(e =>
                        String(e.data?.Username || '').trim().toLowerCase() === cleanUsername.toLowerCase()
                    );
                    const candidate = matchedEntry?.data;
                    const isUnmigratedUser = candidate && !candidate.UID && candidate.Password && String(candidate.Password) !== 'MIGRATED';

                    if (isUnmigratedUser && rawPassword === String(candidate.Password)) {
                        if (!this.isUserActive(candidate)) {
                            throw new Error('Akun Anda sedang dinonaktifkan. Hubungi Admin.');
                        }
                        if (!this.normalizeUserRole(candidate.Role)) {
                            throw new Error('Role akun belum diatur atau tidak valid. Hubungi Admin.');
                        }
                        if (rawPassword.length < 6) {
                            throw new Error('Password lama kurang dari 6 karakter dan tidak memenuhi syarat Firebase Auth. Minta Admin membuatkan password baru minimal 6 karakter.');
                        }
                        try {
                            const cred = await createUserWithEmailAndPassword(auth, internalAuthEmail, rawPassword);
                            fbUser = cred.user;
                            needMigrateDb = true;
                        } catch (createErr) {
                            if (createErr?.code === 'auth/email-already-in-use') {
                                throw new Error('Username atau password salah!');
                            }
                            if (createErr?.code === 'auth/invalid-email') {
                                throw new Error('Format username tidak valid untuk Firebase Auth. Hubungi Admin.');
                            }
                            throw new Error('Gagal memigrasi akun ke Firebase Auth: ' + (createErr?.message || createErr?.code));
                        }
                    } else {
                        throw new Error('Username atau password salah!');
                    }
                } else {
                    throw new Error('Username atau password salah!');
                }
            }

            const entries = await this.fetchUsersRawFromDb();
            matchedEntry = entries.find(e => String(e.data?.UID || '') === String(fbUser.uid))
                || entries.find(e => !e.data?.UID && String(e.data?.Username || '').trim().toLowerCase() === cleanUsername.toLowerCase());

            if (!matchedEntry) {
                await this.logoutUser('Akun tidak ditemukan di database pengguna.', { preserveCache: true });
                throw new Error('Akun tidak ditemukan di database pengguna.');
            }

            const userRecord = matchedEntry.data;
            if (!this.isUserActive(userRecord)) {
                await this.logoutUser('Akun Anda sedang dinonaktifkan. Hubungi Admin.', { preserveCache: true });
                throw new Error('Akun Anda sedang dinonaktifkan. Hubungi Admin.');
            }

            const role = this.normalizeUserRole(userRecord.Role);
            if (!role) {
                await this.logoutUser('Role akun belum diatur atau tidak valid.', { preserveCache: true });
                throw new Error('Role akun belum diatur atau tidak valid. Hubungi Admin.');
            }

            if (needMigrateDb || userRecord.UID !== fbUser.uid || userRecord.Password !== 'MIGRATED') {
                await this.persistUserPatch(matchedEntry.fbKey, userRecord.ID, {
                    UID: fbUser.uid,
                    Password: 'MIGRATED',
                    Status: userRecord.Status || 'Aktif'
                });
            }

            if (role === 'ADMIN') {
                await this.ensureUserRolesIndexSeeded(entries);
            }

            this.isMigratingAuth = false;
            this.firebaseUser = fbUser;
            this.authReady = true;
            this.lastAuthTimedOut = false;
            const profile = await this.resolveAuthenticatedUser(fbUser, true, { allowDuringTransition: true });
            if (!profile) {
                throw new Error(this.authError || 'Gagal memverifikasi sesi akun.');
            }
            this.restoreFromLocalCache();
            void this.fetchInitialData({ background: this.hasLoadedAnyData });
            return profile;
        } finally {
            this.isMigratingAuth = false;
            this.endAuthTransition();
        }
    },
    async logoutUser(reason = '') {
        this.beginAuthTransition();
        const exitingUid = String(this.currentUser?.UID || auth.currentUser?.uid || this.firebaseUser?.uid || '').trim();
        photoMigrationPauseRequested = true;
        try {
            if (activeUsersWatcherUnsubscribe) {
                activeUsersWatcherUnsubscribe();
                activeUsersWatcherUnsubscribe = null;
            }
            this.cleanupRealtimeDataListeners();
            try {
                await signOut(auth);
            } catch (e) {
                console.warn('Sign out Firebase gagal:', e);
            }
            this.firebaseUser = null;
            this.clearCurrentUserSession(reason, exitingUid || undefined);
            // Bersihkan hanya state di memori agar akun berbeda tidak melihat data akun sebelumnya,
            // namun pertahankan cache terlabel UID di localStorage agar login ulang user yang sama tampil instan.
            this.resetInMemoryDataOnLogout();
        } finally {
            this.endAuthTransition();
        }
    },
    async createFirebaseAuthUser(username, password) {
        const internalAuthEmail = this.usernameToSyntheticEmail(username);
        if (!internalAuthEmail) {
            throw new Error('Username tidak valid untuk sistem autentikasi.');
        }
        const secondaryAuth = getSecondaryAuth();
        try {
            const cred = await createUserWithEmailAndPassword(secondaryAuth, internalAuthEmail, password);
            const uid = cred.user.uid;
            await signOut(secondaryAuth);
            return uid;
        } catch (err) {
            if (err?.code === 'auth/email-already-in-use') {
                throw new Error('Username sudah terdaftar di Firebase Auth.');
            }
            if (err?.code === 'auth/invalid-email') {
                throw new Error('Format username tidak valid (gunakan huruf, angka, titik, _ atau -).');
            }
            if (err?.code === 'auth/weak-password') {
                throw new Error('Password minimal 6 karakter.');
            }
            if (err?.code === 'auth/configuration-not-found' || err?.code === 'auth/operation-not-allowed') {
                throw new Error('Provider Email/Password belum diaktifkan di Firebase Console.');
            }
            throw err;
        }
    },
    async updateOwnFirebasePassword(newPassword) {
        if (!auth.currentUser) {
            throw new Error('Tidak ada sesi login aktif.');
        }
        try {
            await updatePassword(auth.currentUser, newPassword);
        } catch (err) {
            if (err?.code === 'auth/requires-recent-login') {
                throw new Error('Untuk mengubah password Anda sendiri, silakan Logout lalu Login ulang terlebih dahulu.');
            }
            if (err?.code === 'auth/weak-password') {
                throw new Error('Password baru minimal 6 karakter.');
            }
            throw err;
        }
    },
    async saveNewUserRecord(userObj) {
        if (!this.appData.users) this.appData.users = [];
        let maxNum = 0;
        this.appData.users.forEach(r => {
            if (!r) return;
            const idStr = String(r.ID || '');
            if (idStr.startsWith('USR-')) {
                const num = parseInt(idStr.split('-')[1]);
                if (!isNaN(num) && num > maxNum) maxNum = num;
            }
        });
        const newId = userObj.ID || ('USR-' + String(maxNum + 1).padStart(4, '0'));
        const newRecord = { ...userObj, ID: newId, Password: 'MIGRATED' };

        this.appData.users.push(newRecord);
        this.appData.users = this.sortDataByIdDesc(this.appData.users);

        await set(ref(database, `appData/users/${newId}`), this.sanitizeFbKeys(newRecord));
        await this.syncUserRoleIndexEntry(newRecord);

        return newRecord;
    },
    async updateExistingUserRecord(userId, patchObj) {
        const entries = await this.fetchUsersRawFromDb();
        const found = entries.find(e => String(e.data?.ID) === String(userId));
        const fbKey = found ? found.fbKey : userId;
        return await this.persistUserPatch(fbKey, userId, patchObj);
    },
    async deleteExistingUserRecord(userId) {
        if (!this.appData.users) return false;

        try {
            const entries = await this.fetchUsersRawFromDb();
            const matches = entries.filter(e => String(e.data?.ID) === String(userId));
            for (const match of matches) {
                if (match.data?.UID) {
                    await remove(ref(database, `appData/userRoles/${match.data.UID}`));
                }
                await remove(ref(database, `appData/users/${match.fbKey}`));
            }
            if (matches.length === 0) {
                await remove(ref(database, `appData/users/${userId}`));
            }
        } catch (err) {
            console.error('Gagal menghapus user dari Firebase RTDB:', err);
            throw err;
        }

        this.appData.users = this.appData.users.filter(r => r && String(r.ID) !== String(userId));

        return true;
    }
  }
});
