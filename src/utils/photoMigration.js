export const PHOTO_MIGRATION_STORAGE_KEY = 'waroenk_photo_migration_v1';
export const PHOTO_MIGRATION_BATCH_SIZE = 5;
const MAX_STORED_FAILED_ITEMS = 50;

export function isBase64PhotoValue(val) {
  return typeof val === 'string' && val.trim().startsWith('data:image/');
}

export function isRemotePhotoUrl(val) {
  return typeof val === 'string' && /^https?:\/\//i.test(val.trim());
}

export function measureUtf8Bytes(str) {
  if (!str) return 0;
  const raw = String(str);
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(raw).length;
  }
  return raw.length;
}

export function formatByteSize(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n >= 1024 * 1024) {
    return `${(n / (1024 * 1024)).toLocaleString('id-ID', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })} MB`;
  }
  if (n >= 1024) {
    return `${(n / 1024).toLocaleString('id-ID', {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    })} KB`;
  }
  return `${Math.round(n)} B`;
}

export function createDefaultPhotoMigrationState() {
  return {
    status: 'idle', // 'idle' | 'running' | 'paused' | 'completed' | 'error'
    totalRecords: 0,
    scannedCount: 0,
    legacyFoundCount: 0,
    migratedCount: 0,
    skippedUrlCount: 0,
    noPhotoCount: 0,
    failedItems: [],
    bytesBefore: 0,
    bytesAfter: 0,
    lastCursorKey: '',
    lastError: '',
    startedAt: 0,
    updatedAt: 0,
    completedAt: 0,
  };
}

export function normalizePhotoMigrationState(rawState) {
  const base = createDefaultPhotoMigrationState();
  if (!rawState || typeof rawState !== 'object') return base;
  const failedItems = Array.isArray(rawState.failedItems)
    ? rawState.failedItems
        .filter((f) => f && f.key)
        .slice(-MAX_STORED_FAILED_ITEMS)
        .map((f) => ({
          key: String(f.key),
          id: String(f.id || f.key),
          error: String(f.error || 'Gagal upload'),
        }))
    : [];

  let status = String(rawState.status || 'idle');
  if (!['idle', 'running', 'paused', 'completed', 'error'].includes(status)) {
    status = 'idle';
  }
  // Jika app ditutup saat migrasi masih running, pulihkan dalam status paused agar admin bisa lanjutkan (resume)
  if (status === 'running') {
    status = 'paused';
  }

  return {
    status,
    totalRecords: Math.max(0, Number(rawState.totalRecords) || 0),
    scannedCount: Math.max(0, Number(rawState.scannedCount) || 0),
    legacyFoundCount: Math.max(0, Number(rawState.legacyFoundCount) || 0),
    migratedCount: Math.max(0, Number(rawState.migratedCount) || 0),
    skippedUrlCount: Math.max(0, Number(rawState.skippedUrlCount) || 0),
    noPhotoCount: Math.max(0, Number(rawState.noPhotoCount) || 0),
    failedItems,
    bytesBefore: Math.max(0, Number(rawState.bytesBefore) || 0),
    bytesAfter: Math.max(0, Number(rawState.bytesAfter) || 0),
    lastCursorKey: String(rawState.lastCursorKey || ''),
    lastError: String(rawState.lastError || ''),
    startedAt: Number(rawState.startedAt) || 0,
    updatedAt: Number(rawState.updatedAt) || 0,
    completedAt: Number(rawState.completedAt) || 0,
  };
}

export function loadPhotoMigrationState(storage = globalThis.localStorage) {
  if (!storage) return createDefaultPhotoMigrationState();
  try {
    const raw = storage.getItem(PHOTO_MIGRATION_STORAGE_KEY);
    if (!raw) return createDefaultPhotoMigrationState();
    return normalizePhotoMigrationState(JSON.parse(raw));
  } catch (_) {
    return createDefaultPhotoMigrationState();
  }
}

export function savePhotoMigrationState(state, storage = globalThis.localStorage) {
  if (!storage || !state) return;
  try {
    const payload = {
      ...state,
      failedItems: Array.isArray(state.failedItems)
        ? state.failedItems.slice(-MAX_STORED_FAILED_ITEMS)
        : [],
    };
    storage.setItem(PHOTO_MIGRATION_STORAGE_KEY, JSON.stringify(payload));
  } catch (_) {}
}

export function clearPhotoMigrationState(storage = globalThis.localStorage) {
  if (!storage) return;
  try {
    storage.removeItem(PHOTO_MIGRATION_STORAGE_KEY);
  } catch (_) {}
}
