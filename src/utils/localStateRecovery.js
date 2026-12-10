export const RECOVERY_KEYS = {
  APP_CACHE: 'waroenk_app_cache_v1',
  APP_CACHE_BACKUP: 'waroenk_app_cache_v1_backup',
  SYNC_QUEUE: 'waroenk_sync_queue_v1',
  SYNC_QUARANTINE: 'waroenk_sync_quarantine_v1',
  USER_AUTH: 'zettbotUserAuth',
  APP_VERSION: 'app_version',
  OTA_MIGRATED_MARKER: 'waroenk_ota_migrated_ver_v1',
};

export const MAX_SYNC_OP_ATTEMPTS = 3;
const MAX_QUARANTINE_ENTRIES = 20;
const OTA_MIGRATION_SCHEMA_ID = 'fase11';

const VALID_SYNC_COLLECTIONS = new Set([
  'produksi',
  'pelanggan',
  'waktu',
  'kiloan',
  'satuan',
  'pewangi',
  'member',
  'users',
]);

const DEFINITIVE_AUTH_ERROR_CODES = new Set([
  'auth/user-token-expired',
  'auth/user-disabled',
  'auth/user-not-found',
  'auth/invalid-user-token',
  'auth/user-mismatch',
]);

export function isDefinitiveAuthError(err) {
  const code = String(err?.code || '').trim().toLowerCase();
  return DEFINITIVE_AUTH_ERROR_CODES.has(code);
}

export function classifyErrorCode(err, { context = 'sync', isOffline = false } = {}) {
  const code = String(err?.code || '').trim();
  const codeLower = code.toLowerCase();
  const codeUpper = code.toUpperCase();
  const msgLower = String(err?.message || '').toLowerCase();
  const navigatorOffline = typeof navigator !== 'undefined' && navigator.onLine === false;

  if (codeUpper === 'AUTH_TIMEOUT') return 'AUTH_TIMEOUT';
  if (codeUpper === 'SYNC_TIMEOUT') return 'SYNC_TIMEOUT';
  if (codeUpper === 'PERMISSION_DENIED' || msgLower.includes('permission_denied')) {
    return 'PERMISSION_DENIED';
  }
  if (isDefinitiveAuthError(err)) {
    return 'AUTH_INVALID';
  }
  if (
    isOffline ||
    navigatorOffline ||
    codeUpper === 'OFFLINE' ||
    codeLower === 'auth/network-request-failed' ||
    msgLower.includes('tidak ada koneksi internet') ||
    msgLower.includes('network') ||
    msgLower.includes('offline')
  ) {
    return 'OFFLINE';
  }
  if (codeUpper === 'TIMEOUT' || msgLower.includes('timeout')) {
    return context === 'auth' ? 'AUTH_TIMEOUT' : 'SYNC_TIMEOUT';
  }
  return 'UNKNOWN';
}

export function isValidSyncQueueOp(op) {
  if (!op || typeof op !== 'object') return false;
  const type = String(op.type || '').trim();
  if (type === 'settings') {
    return Boolean(op.payload && typeof op.payload === 'object' && !Array.isArray(op.payload));
  }
  const key = String(op.key || '').trim();
  const recordId = String(op.recordId || '').trim();
  if (!VALID_SYNC_COLLECTIONS.has(key) || !recordId) {
    return false;
  }
  if (type === 'save' || type === 'update') {
    return Boolean(op.payload && typeof op.payload === 'object' && !Array.isArray(op.payload));
  }
  if (type === 'delete') {
    return true;
  }
  return false;
}

export function sanitizeQuarantineOpSummary(op, reason = '') {
  return {
    queueId: String(op?.queueId || ''),
    type: String(op?.type || ''),
    sheet: String(op?.sheet || ''),
    key: String(op?.key || ''),
    recordId: String(op?.recordId || ''),
    attempts: Number(op?.attempts) || 0,
    reason: String(reason || op?.lastError || 'Gagal sinkron berulang kali.'),
    quarantinedAt: Date.now(),
  };
}

export function appendQuarantineEntry(op, reason = '', storage = globalThis.localStorage) {
  if (!storage) return [];
  let list = [];
  try {
    const raw = storage.getItem(RECOVERY_KEYS.SYNC_QUARANTINE);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        list = parsed;
      }
    }
  } catch (_) {
    list = [];
  }

  list.push(sanitizeQuarantineOpSummary(op, reason));
  if (list.length > MAX_QUARANTINE_ENTRIES) {
    list = list.slice(-MAX_QUARANTINE_ENTRIES);
  }

  try {
    storage.setItem(RECOVERY_KEYS.SYNC_QUARANTINE, JSON.stringify(list));
  } catch (_) {
    // Abaikan jika penyimpanan penuh; op tetap dikeluarkan dari antrean aktif
  }
  return list;
}

export function isValidCacheEnvelope(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  if (!parsed.data || typeof parsed.data !== 'object' || Array.isArray(parsed.data)) return false;
  if (parsed.data.produksi !== undefined && !Array.isArray(parsed.data.produksi)) return false;
  return true;
}

export function runOneTimeOtaStateMigration({
  storage = globalThis.localStorage,
  force = false,
  bundleMarker = '',
} = {}) {
  const result = {
    ran: false,
    removedInvalidAuth: false,
    removedCorruptCache: false,
    cleanedSyncOps: 0,
    quarantinedSyncOps: 0,
  };
  if (!storage) return result;

  try {
    const appVersion = String(storage.getItem(RECOVERY_KEYS.APP_VERSION) || '').trim();
    const targetMarker = bundleMarker || `${OTA_MIGRATION_SCHEMA_ID}:${appVersion || 'base'}`;
    const lastMigrated = String(storage.getItem(RECOVERY_KEYS.OTA_MIGRATED_MARKER) || '');

    if (!force && lastMigrated === targetMarker) {
      return result;
    }

    result.ran = true;

    // 1. Validasi struktur cache lokal; buang diam-diam hanya jika korup / format tak dikenal
    const rawCache = storage.getItem(RECOVERY_KEYS.APP_CACHE);
    if (rawCache) {
      try {
        const parsedCache = JSON.parse(rawCache);
        if (!isValidCacheEnvelope(parsedCache)) {
          storage.removeItem(RECOVERY_KEYS.APP_CACHE);
          result.removedCorruptCache = true;
        }
      } catch (_) {
        storage.removeItem(RECOVERY_KEYS.APP_CACHE);
        result.removedCorruptCache = true;
      }
    }

    // 2. Abaikan zettbotUserAuth peninggalan sebelum Fase 2 (tanpa UID atau role tak valid)
    const rawAuth = storage.getItem(RECOVERY_KEYS.USER_AUTH);
    if (rawAuth) {
      try {
        const parsedAuth = JSON.parse(rawAuth);
        const uid = String(parsedAuth?.UID || '').trim();
        const role = String(parsedAuth?.Role || '').trim().toUpperCase();
        if (!parsedAuth || typeof parsedAuth !== 'object' || !uid || (role !== 'ADMIN' && role !== 'STAFF')) {
          storage.removeItem(RECOVERY_KEYS.USER_AUTH);
          result.removedInvalidAuth = true;
        }
      } catch (_) {
        storage.removeItem(RECOVERY_KEYS.USER_AUTH);
        result.removedInvalidAuth = true;
      }
    }

    // 3. Bersihkan op antrean sync yang bentuknya rusak / peninggalan GAS atau sudah >= 3x gagal
    const rawQueue = storage.getItem(RECOVERY_KEYS.SYNC_QUEUE);
    if (rawQueue) {
      try {
        const parsedQueue = JSON.parse(rawQueue);
        if (!Array.isArray(parsedQueue)) {
          storage.removeItem(RECOVERY_KEYS.SYNC_QUEUE);
          result.cleanedSyncOps = 1;
        } else {
          const validOps = [];
          for (const op of parsedQueue) {
            if (!isValidSyncQueueOp(op)) {
              result.cleanedSyncOps += 1;
              continue;
            }
            if ((Number(op.attempts) || 0) >= MAX_SYNC_OP_ATTEMPTS) {
              appendQuarantineEntry(
                op,
                op.lastError || 'Dikarantina saat migrasi OTA (gagal >= 3x).',
                storage
              );
              result.quarantinedSyncOps += 1;
              continue;
            }
            validOps.push(op);
          }

          if (result.cleanedSyncOps > 0 || result.quarantinedSyncOps > 0) {
            if (validOps.length > 0) {
              storage.setItem(RECOVERY_KEYS.SYNC_QUEUE, JSON.stringify(validOps));
            } else {
              storage.removeItem(RECOVERY_KEYS.SYNC_QUEUE);
            }
          }
        }
      } catch (_) {
        storage.removeItem(RECOVERY_KEYS.SYNC_QUEUE);
        result.cleanedSyncOps = 1;
      }
    }

    storage.setItem(RECOVERY_KEYS.OTA_MIGRATED_MARKER, targetMarker);
  } catch (_) {
    // Migrasi wajib idempoten & tidak boleh melempar error ke UI
  }

  return result;
}

export async function resetAllLocalAppState({
  storage = globalThis.localStorage,
  idb = globalThis.indexedDB,
  reload = true,
  idbTimeoutMs = 1200,
} = {}) {
  if (storage) {
    const fixedKeys = [
      RECOVERY_KEYS.APP_CACHE,
      RECOVERY_KEYS.APP_CACHE_BACKUP,
      RECOVERY_KEYS.SYNC_QUEUE,
      RECOVERY_KEYS.SYNC_QUARANTINE,
      RECOVERY_KEYS.USER_AUTH,
      RECOVERY_KEYS.APP_VERSION,
      RECOVERY_KEYS.OTA_MIGRATED_MARKER,
    ];
    for (const key of fixedKeys) {
      try {
        storage.removeItem(key);
      } catch (_) {}
    }

    try {
      const keysToRemove = [];
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (k && k.startsWith('firebase:authUser:')) {
          keysToRemove.push(k);
        }
      }
      for (const k of keysToRemove) {
        try {
          storage.removeItem(k);
        } catch (_) {}
      }
    } catch (_) {}
  }

  if (idb && typeof idb.deleteDatabase === 'function') {
    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, Math.max(100, Number(idbTimeoutMs) || 1200));
      try {
        const req = idb.deleteDatabase('firebaseLocalStorageDb');
        req.onsuccess = done;
        req.onerror = done;
        req.onblocked = done;
      } catch (_) {
        done();
      }
    });
  }

  if (reload && typeof window !== 'undefined' && window.location && typeof window.location.reload === 'function') {
    window.location.reload();
  }
}
