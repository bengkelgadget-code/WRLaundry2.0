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
    limitToLast,
    onChildAdded,
    onChildChanged,
    onChildRemoved
} from 'firebase/database';
import {
    getAuth,
    onAuthStateChanged,
    signInWithEmailAndPassword,
    createUserWithEmailAndPassword,
    signOut,
    updatePassword
} from 'firebase/auth';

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

const APP_CACHE_KEY = 'waroenk_app_cache_v1';
const CACHE_STALE_MS = 5 * 60 * 1000; // Cache > 5 menit dianggap basi bila belum tersinkron ulang
const FIREBASE_TIMEOUT_MS = 15000;
const USERS_CHECK_TIMEOUT_MS = 6000;
const DEFAULT_PRODUKSI_LIMIT = 100;
const PRODUKSI_STEP_SIZE = 200;
const MASTER_COLLECTION_KEYS = ['pelanggan', 'waktu', 'kiloan', 'satuan', 'pewangi', 'member', 'users'];

let authStateUnsubscribe = null;
let activeUsersWatcherUnsubscribe = null;
let appDataListenerUnsubscribe = null;
let masterListenersUnsubs = [];
let produksiListenersUnsubs = [];
let inFlightInitialPromise = null;
let cacheSaveTimer = null;
let networkListenersBound = false;

const getSecondaryAuth = () => {
    const existing = getApps().find(app => app.name === 'secondaryAuthHelper');
    const secondaryApp = existing || initializeApp(firebaseConfig, 'secondaryAuthHelper');
    return getAuth(secondaryApp);
};

export const useAppStore = defineStore('appData', {
  state: () => ({
    appData: {
      produksi: [],
      pelanggan: [],
      waktu: [],
      kiloan: [],
      satuan: [],
      pewangi: [],
      member: [],
      users: [],
      pengaturan: {}
    },
    appConfig: {},
    isLoading: true,
    isSyncing: false,
    isUsingCache: false,
    isDataStale: false,
    isOffline: typeof navigator !== 'undefined' ? !navigator.onLine : false,
    cacheSavedAt: 0,
    hasLoadedAnyData: false,
    hasFreshSync: false,
    hasMoreProduksi: false,
    isLoadingMoreProduksi: false,
    produksiLimit: DEFAULT_PRODUKSI_LIMIT,
    dataError: '',
    currentUser: null, // For auth (never holds password)
    firebaseUser: null,
    authReady: false,
    authError: '',
    isMigratingAuth: false,
    connectedPrinter: null, // For bluetooth printer {name, address}
    isBluetoothModalOpen: false,
    appZoom: parseInt(localStorage.getItem('waroenk_zoom')) || 16,
  }),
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
        return [...arr].sort(function(a, b) {
            let idA = parseInt(String(a['ID'] || '').replace(/[^0-9]/g, '')) || 0;
            let idB = parseInt(String(b['ID'] || '').replace(/[^0-9]/g, '')) || 0;
            return idB - idA;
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
                this.fetchInitialData({ force: true, background: this.hasLoadedAnyData });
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
        if (typeof localStorage === 'undefined') return false;
        try {
            const raw = localStorage.getItem(APP_CACHE_KEY);
            if (!raw) return false;
            const parsed = JSON.parse(raw);
            if (!parsed || !parsed.data || typeof parsed.data !== 'object') return false;

            const activeUid = auth.currentUser?.uid || this.firebaseUser?.uid || '';
            if (activeUid && parsed.uid && parsed.uid !== activeUid) {
                localStorage.removeItem(APP_CACHE_KEY);
                return false;
            }

            const cached = parsed.data;
            this.appData = {
                produksi: this.sortDataByIdDesc(Array.isArray(cached.produksi) ? cached.produksi : []),
                pelanggan: Array.isArray(cached.pelanggan) ? cached.pelanggan : [],
                waktu: Array.isArray(cached.waktu) ? cached.waktu : [],
                kiloan: Array.isArray(cached.kiloan) ? cached.kiloan : [],
                satuan: Array.isArray(cached.satuan) ? cached.satuan : [],
                pewangi: Array.isArray(cached.pewangi) ? cached.pewangi : [],
                member: Array.isArray(cached.member) ? cached.member : [],
                users: Array.isArray(cached.users) ? cached.users : [],
                pengaturan: cached.pengaturan && typeof cached.pengaturan === 'object' ? cached.pengaturan : {}
            };

            this.cacheSavedAt = Number(parsed.savedAt) || 0;
            this.hasLoadedAnyData = true;
            this.isUsingCache = true;
            this.hasMoreProduksi = Boolean(parsed.hasMoreProduksi);
            const ageMs = Date.now() - this.cacheSavedAt;
            const isExpired = !this.cacheSavedAt || ageMs > CACHE_STALE_MS;
            this.isDataStale = this.isOffline || !this.hasFreshSync || isExpired;
            return true;
        } catch (err) {
            console.warn('Cache lokal rusak, diabaikan:', err);
            localStorage.removeItem(APP_CACHE_KEY);
            return false;
        }
    },
    clearLocalCache() {
        if (cacheSaveTimer) {
            clearTimeout(cacheSaveTimer);
            cacheSaveTimer = null;
        }
        this.cacheSavedAt = 0;
        this.isUsingCache = false;
        this.isDataStale = false;
        this.hasLoadedAnyData = false;
        this.hasFreshSync = false;
        this.hasMoreProduksi = false;
        this.produksiLimit = DEFAULT_PRODUKSI_LIMIT;
        this.appData = {
            produksi: [],
            pelanggan: [],
            waktu: [],
            kiloan: [],
            satuan: [],
            pewangi: [],
            member: [],
            users: [],
            pengaturan: {}
        };
        if (typeof localStorage !== 'undefined') {
            localStorage.removeItem(APP_CACHE_KEY);
        }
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
    upsertProduksiRecord(item) {
        if (!item || !item.ID) return;
        const list = Array.isArray(this.appData.produksi) ? [...this.appData.produksi] : [];
        const idx = list.findIndex(r => r && r.ID === item.ID);
        if (idx !== -1) {
            list[idx] = item;
        } else {
            list.push(item);
        }
        this.appData.produksi = this.sortDataByIdDesc(list);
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

        const initialPromises = [];
        const nodes = ['pengaturan', ...MASTER_COLLECTION_KEYS];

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
                            resolve();
                        } else {
                            this.scheduleCacheSave();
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
            Promise.all(initialPromises),
            FIREBASE_TIMEOUT_MS,
            'Koneksi ke Firebase habis waktu (timeout 15 detik) saat memuat data master. Periksa jaringan Anda lalu coba lagi.'
        );
    },
    attachProduksiListenerAndWait(targetLimit = DEFAULT_PRODUKSI_LIMIT) {
        this.cleanupProduksiListeners();

        const prodQuery = query(
            ref(database, 'appData/produksi'),
            orderByKey(),
            limitToLast(targetLimit + 1)
        );

        let initialSeeded = false;
        let settled = false;

        const seedPromise = new Promise((resolve, reject) => {
            const unsubValue = onValue(
                prodQuery,
                (snapshot) => {
                    if (initialSeeded) return;
                    initialSeeded = true;

                    const entries = [];
                    if (snapshot.exists()) {
                        snapshot.forEach((child) => {
                            const val = child.val();
                            if (val && typeof val === 'object') {
                                entries.push([child.key, val]);
                            }
                        });
                    }

                    const hasMore = entries.length > targetLimit;
                    const sliced = hasMore ? entries.slice(entries.length - targetLimit) : entries;
                    const normalized = sliced
                        .map(([fbKey, val]) => this.normalizeProduksiItem(val, fbKey))
                        .filter(Boolean);

                    this.appData.produksi = this.sortDataByIdDesc(normalized);
                    this.hasMoreProduksi = hasMore;

                    // Lepas listener full-list segera setelah muat awal; perubahan berikutnya ditangani per-record via onChild*
                    queueMicrotask(() => {
                        try {
                            unsubValue();
                        } catch (_) {}
                    });

                    if (!settled) {
                        settled = true;
                        resolve();
                    }
                },
                (err) => {
                    console.warn('Realtime listener error (produksi):', err?.message || err);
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
                console.warn('Child listener error (produksi):', err?.message || err);
                this.isDataStale = true;
            };

            const unsubAdded = onChildAdded(
                prodQuery,
                (childSnap) => {
                    if (!initialSeeded) return;
                    const item = this.normalizeProduksiItem(childSnap.val(), childSnap.key);
                    if (!item) return;
                    this.upsertProduksiRecord(item);
                    this.scheduleCacheSave();
                },
                handleChildError
            );

            const unsubChanged = onChildChanged(
                prodQuery,
                (childSnap) => {
                    if (!initialSeeded) return;
                    const item = this.normalizeProduksiItem(childSnap.val(), childSnap.key);
                    if (!item) return;
                    this.upsertProduksiRecord(item);
                    this.scheduleCacheSave();
                },
                handleChildError
            );

            const unsubRemoved = onChildRemoved(
                prodQuery,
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

        return this.withTimeout(
            seedPromise,
            FIREBASE_TIMEOUT_MS,
            'Memuat transaksi ke Firebase habis waktu (timeout 15 detik). Periksa jaringan Anda lalu coba lagi.'
        );
    },
    async syncFromFirebase({ force = false } = {}) {
        if (inFlightInitialPromise && !force) {
            return await inFlightInitialPromise;
        }

        const runSync = async () => {
            this.isSyncing = true;
            this.dataError = '';
            try {
                // Tahap 1: Muat data kecil (pengaturan, users, & master layanan/pelanggan) lebih dulu
                await this.attachMasterListenersAndWait();
                this.hasLoadedAnyData = true;
                this.isLoading = false;

                // Tahap 2: Muat transaksi terbaru terbatas (limitToLast) + listener per-record
                await this.attachProduksiListenerAndWait(this.produksiLimit);
                this.hasFreshSync = true;
                this.isUsingCache = false;
                this.isDataStale = false;
                this.isOffline = false;
                this.dataError = '';
                this.saveLocalCache();
            } catch (error) {
                console.error('Gagal memuat data dari Firebase RTDB:', error);
                this.dataError = this.formatFirebaseDataError(error);
                this.hasFreshSync = false;
                if (this.hasLoadedAnyData) {
                    // Tetap tampilkan data cache / Tahap 1 dengan indikator belum terbaru
                    this.isDataStale = true;
                } else {
                    this.cleanupRealtimeDataListeners();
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
        if (!this.hasLoadedAnyData && !background) {
            this.isLoading = true;
        }

        try {
            const fbUser = await this.waitForAuthReady();
            if (!fbUser) {
                // Belum login: hentikan loading dan pastikan cache bersih tanpa membaca RTDB
                this.cleanupRealtimeDataListeners();
                this.clearLocalCache();
                this.dataError = '';
                return;
            }

            const restoredNow = !force && !this.hasLoadedAnyData ? this.restoreFromLocalCache() : false;
            const hasCache = restoredNow || (!force && this.isUsingCache && this.hasLoadedAnyData);
            if (hasCache) {
                this.isLoading = false;
            }

            if (typeof navigator !== 'undefined' && !navigator.onLine) {
                this.isOffline = true;
                if (this.hasLoadedAnyData) {
                    this.isDataStale = true;
                    this.dataError = '';
                } else {
                    this.dataError = 'Tidak ada koneksi internet dan belum ada data lokal tersimpan.';
                }
                return;
            }

            if (hasCache && !force && !background) {
                // Cache sudah tampil seketika: sinkronisasi berjalan di latar belakang tanpa memblokir UI
                this.syncFromFirebase({ force: false });
                return;
            }

            await this.syncFromFirebase({ force });
        } catch (err) {
            console.error('Terjadi kesalahan saat menyiapkan data awal:', err);
            this.dataError = this.formatFirebaseDataError(err);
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
    async loadMoreProduksi() {
        if (this.isLoadingMoreProduksi || !this.hasMoreProduksi) return;
        const fbUser = auth.currentUser || (await this.waitForAuthReady());
        if (!fbUser) return;

        if (typeof navigator !== 'undefined' && !navigator.onLine) {
            this.isOffline = true;
            this.isDataStale = true;
            this.dataError = 'Sedang offline. Hubungkan ke internet untuk memuat transaksi lebih lama.';
            return;
        }

        const prevLimit = this.produksiLimit;
        const nextLimit = prevLimit + PRODUKSI_STEP_SIZE;
        this.isLoadingMoreProduksi = true;
        this.dataError = '';
        try {
            await this.attachProduksiListenerAndWait(nextLimit);
            this.produksiLimit = nextLimit;
            this.hasFreshSync = true;
            this.isUsingCache = false;
            this.isDataStale = false;
            this.saveLocalCache();
        } catch (err) {
            console.warn('Gagal memuat transaksi tambahan:', err);
            this.isDataStale = true;
            this.dataError = this.formatFirebaseDataError(err, 'Gagal memuat transaksi lebih lama.');
            try {
                await this.attachProduksiListenerAndWait(prevLimit);
            } catch (_) {
                this.cleanupProduksiListeners();
            }
        } finally {
            this.isLoadingMoreProduksi = false;
        }
    },
    async softRefresh() {
        this.initNetworkListeners();
        const fbUser = await this.waitForAuthReady();
        if (!fbUser) {
            this.isLoading = false;
            return;
        }

        if (typeof navigator !== 'undefined' && !navigator.onLine) {
            this.isOffline = true;
            this.isDataStale = true;
            if (!this.hasLoadedAnyData) {
                this.restoreFromLocalCache();
            }
            this.isLoading = false;
            return;
        }

        const listenersReady =
            this.hasFreshSync &&
            !this.isDataStale &&
            masterListenersUnsubs.length > 0 &&
            produksiListenersUnsubs.length > 0;

        if (!listenersReady) {
            return await this.fetchInitialData({ force: true, background: this.hasLoadedAnyData });
        }

        // Listener realtime sudah aktif & tersinkron: hindari unduh penuh ulang 7+ MB transaksi
        this.isSyncing = true;
        this.dataError = '';
        try {
            const snap = await this.withTimeout(
                get(ref(database, 'appData/pengaturan')),
                8000,
                'Refresh ringan timeout (8 detik). Data tetap berasal dari cache/listener.'
            );
            if (snap.exists()) {
                this.appData.pengaturan = snap.val() || {};
            }
            this.isOffline = false;
            this.isDataStale = false;
            this.isUsingCache = false;
            this.hasFreshSync = true;
            this.scheduleCacheSave();
        } catch (err) {
            console.warn('Refresh ringan gagal:', err);
            this.isDataStale = true;
            this.dataError = this.formatFirebaseDataError(err, 'Gagal memverifikasi pembaruan ke server.');
        } finally {
            this.isSyncing = false;
        }
    },
    async updateSettings(settings) {
        try {
            await set(ref(database, 'appData/pengaturan'), settings);
            this.appData.pengaturan = settings;
        } catch (error) {
            console.error("Failed to update settings in Firebase", error);
            throw error;
        }
    },
    async saveRecord(sheet, dataObj) {
        let key = sheet.toLowerCase().replace('layanan', '');
        if (!this.appData[key]) this.appData[key] = [];
        
        let prefixMap = { 'Pelanggan': 'PLG', 'LayananWaktu': 'LWT', 'LayananKiloan': 'LKL', 'LayananSatuan': 'LST', 'LayananPewangi': 'LPW', 'LayananMember': 'LMB', 'Users': 'USR' };
        let prefix = prefixMap[sheet] || sheet.substring(0, 3).toUpperCase();
        
        // Ensure ID is set for non-produksi
        if (sheet !== 'Produksi' && !dataObj['ID']) {
            let maxNum = 0;
            this.appData[key].forEach(r => {
                if (!r) return;
                let idStr = String(r.ID || '');
                if (idStr.startsWith(prefix + '-')) {
                    let num = parseInt(idStr.split('-')[1]);
                    if (!isNaN(num) && num > maxNum) maxNum = num;
                }
            });
            dataObj['ID'] = prefix + '-' + String(maxNum + 1).padStart(4, '0');
        }
        
        this.appData[key].push(dataObj);
        this.appData[key] = this.sortDataByIdDesc(this.appData[key]); 
        
        await set(ref(database, `appData/${key}/${dataObj.ID}`), this.sanitizeFbKeys(dataObj));
        
        return dataObj;
    },
    async updateRecord(sheet, id, dataObj) {
        let key = sheet.toLowerCase().replace('layanan', '');
        if (!this.appData[key]) return false;
        
        let idx = this.appData[key].findIndex(r => r.ID === id);
        if (idx !== -1) {
            this.appData[key][idx] = { ...this.appData[key][idx], ...dataObj, ID: id };
            this.appData[key] = this.sortDataByIdDesc(this.appData[key]);
            
            await update(ref(database, `appData/${key}/${id}`), this.sanitizeFbKeys(dataObj));
            return true;
        }
        return false;
    },
    async updateBulkRecord(sheet, updatesArray) {
        let key = sheet.toLowerCase().replace('layanan', '');
        if (!this.appData[key]) return false;
        
        for (const req of updatesArray) {
            let idx = this.appData[key].findIndex(r => r.ID === req.id);
            if (idx !== -1) {
                let fullObj = { ...this.appData[key][idx], ...req.data, ID: req.id };
                this.appData[key][idx] = fullObj;
                await update(ref(database, `appData/${key}/${req.id}`), this.sanitizeFbKeys(fullObj));
            }
        }
        
        this.appData[key] = this.sortDataByIdDesc(this.appData[key]);
        return true;
    },
    async deleteRecord(sheet, id) {
        let key = sheet.toLowerCase().replace('layanan', '');
        if (!this.appData[key]) return false;
        
        let idx = this.appData[key].findIndex(r => r.ID === id);
        if (idx !== -1) {
            this.appData[key].splice(idx, 1);
            await remove(ref(database, `appData/${key}/${id}`));
            return true;
        }
        return false;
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
    clearCurrentUserSession(message = '') {
        if (activeUsersWatcherUnsubscribe) {
            activeUsersWatcherUnsubscribe();
            activeUsersWatcherUnsubscribe = null;
        }
        this.cleanupRealtimeDataListeners();
        this.clearLocalCache();
        this.currentUser = null;
        localStorage.removeItem('zettbotUserAuth');
        if (message) {
            this.authError = message;
        }
    },
    initAuthListener() {
        if (authStateUnsubscribe) return;
        authStateUnsubscribe = onAuthStateChanged(auth, (fbUser) => {
            this.authReady = true;
            this.firebaseUser = fbUser || null;
            if (!fbUser && !this.isMigratingAuth) {
                this.clearCurrentUserSession();
            } else if (fbUser && !this.isMigratingAuth) {
                this.startActiveUserWatcher(fbUser.uid);
            }
        });
    },
    waitForAuthReady() {
        this.initAuthListener();
        const checkAndReturn = async (fbUser) => {
            if (!fbUser) return null;
            try {
                await fbUser.getIdToken();
                return fbUser;
            } catch (e) {
                await this.logoutUser('Sesi login tidak valid atau telah kedaluwarsa.');
                return null;
            }
        };

        if (this.authReady) {
            return checkAndReturn(auth.currentUser);
        }

        return new Promise((resolve) => {
            const unsub = onAuthStateChanged(auth, async (fbUser) => {
                unsub();
                this.authReady = true;
                this.firebaseUser = fbUser || null;
                resolve(await checkAndReturn(fbUser));
            });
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
    async resolveAuthenticatedUser(fbUser, forceFresh = true) {
        if (!fbUser) {
            this.clearCurrentUserSession();
            return null;
        }

        try {
            await fbUser.getIdToken();
        } catch (e) {
            await this.logoutUser('Token login tidak valid. Silakan masuk kembali.');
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

        const role = this.normalizeUserRole(matchedRecord?.Role);
        if (!matchedRecord || !this.isUserActive(matchedRecord) || !role) {
            await this.logoutUser('Akses ditolak: akun tidak ditemukan, dinonaktifkan, atau role tidak valid.');
            return null;
        }

        this.authError = '';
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
            if (this.isMigratingAuth) return;
            if (!auth.currentUser || auth.currentUser.uid !== uid) return;

            let matchedRecord = null;
            if (snapshot.exists()) {
                const entries = Object.values(snapshot.val() || {});
                matchedRecord = entries.find(u => u && String(u.UID || '') === String(uid)) || null;
            }

            const role = this.normalizeUserRole(matchedRecord?.Role);
            if (!matchedRecord || !this.isUserActive(matchedRecord) || !role) {
                await this.logoutUser('Sesi Anda dihentikan karena akun telah dihapus atau dinonaktifkan oleh Admin.');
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
                await this.logoutUser('Akun tidak ditemukan di database pengguna.');
                throw new Error('Akun tidak ditemukan di database pengguna.');
            }

            const userRecord = matchedEntry.data;
            if (!this.isUserActive(userRecord)) {
                await this.logoutUser('Akun Anda sedang dinonaktifkan. Hubungi Admin.');
                throw new Error('Akun Anda sedang dinonaktifkan. Hubungi Admin.');
            }

            const role = this.normalizeUserRole(userRecord.Role);
            if (!role) {
                await this.logoutUser('Role akun belum diatur atau tidak valid.');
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
            const profile = await this.resolveAuthenticatedUser(fbUser, true);
            if (!profile) {
                throw new Error(this.authError || 'Gagal memverifikasi sesi akun.');
            }
            await this.fetchInitialData();
            return profile;
        } finally {
            this.isMigratingAuth = false;
        }
    },
    async logoutUser(reason = '') {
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
        this.clearCurrentUserSession(reason);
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
