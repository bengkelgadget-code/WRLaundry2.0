import { defineStore } from 'pinia';
import { initializeApp, getApps } from 'firebase/app';
import { getDatabase, ref, set, get, onValue, remove, update } from 'firebase/database';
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

let authStateUnsubscribe = null;
let activeUsersWatcherUnsubscribe = null;
let appDataListenerUnsubscribe = null;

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
    async fetchInitialData() {
        this.isLoading = true;
        this.dataError = '';
        try {
            const fbUser = await this.waitForAuthReady();
            if (!fbUser) {
                // Belum login: hentikan loading tanpa membaca RTDB agar tidak melanggar rules auth != null
                return;
            }

            const snapshot = await get(ref(database, 'appData'));
            if (snapshot.exists()) {
                console.log("⚡ Memuat dari Firebase RTDB");
                let restored = this.restoreFbKeys(snapshot.val());
                
                ['produksi', 'pelanggan', 'waktu', 'kiloan', 'satuan', 'pewangi', 'member', 'users'].forEach((k) => {
                    if (restored[k]) {
                        if (!Array.isArray(restored[k])) restored[k] = Object.values(restored[k]);
                        
                        // Deduplicate by ID
                        let uniqueMap = {};
                        restored[k].forEach(item => {
                            if (item && item.ID) {
                                uniqueMap[item.ID] = item;
                            }
                        });
                        restored[k] = Object.values(uniqueMap);
                        restored[k] = this.sortDataByIdDesc(restored[k]);
                    }
                });
                
                this.appData = restored;
                this.setupRealtimeListener();
            } else {
                console.warn("Data appData di Firebase RTDB masih kosong");
                this.dataError = 'Data di Firebase Realtime Database masih kosong.';
                this.setupRealtimeListener();
                if (typeof window !== 'undefined') {
                    window.alert(this.dataError);
                }
            }
        } catch (error) {
            console.error("Gagal memuat data dari Firebase RTDB:", error);
            const msg = error?.code === 'PERMISSION_DENIED' || String(error?.message || '').toLowerCase().includes('permission_denied')
                ? 'Akses ditolak oleh aturan Firebase RTDB. Pastikan akun aktif dan indeks userRoles sudah tersedia.'
                : (error?.message || 'Gagal terhubung ke Firebase Realtime Database.');
            this.dataError = msg;
            this.isLoading = false;
            if (typeof window !== 'undefined' && window.confirm(`${msg}\n\nCoba muat ulang sekarang?`)) {
                return await this.fetchInitialData();
            }
        } finally {
            this.isLoading = false;
        }
    },
    setupRealtimeListener() {
        if (appDataListenerUnsubscribe) {
            appDataListenerUnsubscribe();
            appDataListenerUnsubscribe = null;
        }
        appDataListenerUnsubscribe = onValue(ref(database, 'appData'), (snapshot) => {
            if (snapshot.exists()) {
                this.dataError = '';
                let restored = this.restoreFbKeys(snapshot.val());
                ['produksi', 'pelanggan', 'waktu', 'kiloan', 'satuan', 'pewangi', 'member', 'users'].forEach((k) => {
                    if (restored[k]) {
                        if (!Array.isArray(restored[k])) restored[k] = Object.values(restored[k]);
                        
                        // Deduplicate by ID to prevent ghost records from numeric keys
                        let uniqueMap = {};
                        restored[k].forEach(item => {
                            if (item && item.ID) {
                                uniqueMap[item.ID] = item;
                            }
                        });
                        restored[k] = Object.values(uniqueMap);
                        restored[k] = this.sortDataByIdDesc(restored[k]);
                    }
                });
                this.appData = restored;
            }
        }, (err) => {
            console.warn("Realtime listener error:", err?.message || err);
        });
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
        const snap = await get(ref(database, 'appData/users'));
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
        if (appDataListenerUnsubscribe) {
            appDataListenerUnsubscribe();
            appDataListenerUnsubscribe = null;
        }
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
