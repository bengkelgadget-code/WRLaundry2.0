import { Capacitor } from '@capacitor/core';
import { Camera } from '@capacitor/camera';
import { BarcodeScanner } from '@capacitor-mlkit/barcode-scanning';
import { BluetoothSerial } from '@e-is/capacitor-bluetooth-serial';

export const PERMISSION_ONBOARDED_KEY = 'waroenk_permissions_onboarded_v1';
export const BT_API_31_ALIAS = 'bluetooth-31';
export const BT_LEGACY_ALIAS = 'bluetooth';

const getStorage = (customStorage) => {
  if (customStorage) return customStorage;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch (_) {}
  return null;
};

const isNativeRuntime = (capacitor = Capacitor) => {
  try {
    return Boolean(capacitor && typeof capacitor.isNativePlatform === 'function' && capacitor.isNativePlatform());
  } catch (_) {
    return false;
  }
};

const isGrantedState = (state) => state === 'granted' || state === 'limited';

const isUnimplementedError = (err) => {
  const msg = String(err?.message || err?.code || err || '').toLowerCase();
  return msg.includes('unimplemented') || msg.includes('not implemented') || msg.includes('not available on web');
};

export const getPermissionOnboardingDone = (customStorage) => {
  const storage = getStorage(customStorage);
  if (!storage) return false;
  try {
    return storage.getItem(PERMISSION_ONBOARDED_KEY) === '1';
  } catch (_) {
    return false;
  }
};

export const markPermissionOnboardingDone = (customStorage) => {
  const storage = getStorage(customStorage);
  if (!storage) return;
  try {
    storage.setItem(PERMISSION_ONBOARDED_KEY, '1');
  } catch (_) {}
};

export const clearPermissionOnboardingFlag = (customStorage) => {
  const storage = getStorage(customStorage);
  if (!storage) return;
  try {
    storage.removeItem(PERMISSION_ONBOARDED_KEY);
  } catch (_) {}
};

/**
 * Menafsirkan peta izin BluetoothSerial:
 * - Android 12+ (API 31+): memakai alias 'bluetooth-31' (BLUETOOTH_CONNECT, BLUETOOTH_SCAN).
 * - Android <= 11 (API <= 30): BluetoothSerialPlugin.getPermissionStates() memaksa
 *   'bluetooth' menjadi 'granted' bila izin lokasi sudah dihapus dari AndroidManifest.xml.
 */
export const interpretBluetoothPermissionStatus = (status = {}) => {
  if (status && status[BT_API_31_ALIAS] === 'granted') {
    return {
      granted: true,
      state: 'granted',
      alias: BT_API_31_ALIAS,
      legacy: false,
    };
  }
  if (status && status[BT_LEGACY_ALIAS] === 'granted') {
    return {
      granted: true,
      state: 'granted',
      alias: BT_LEGACY_ALIAS,
      legacy: true,
    };
  }
  const state = (status && (status[BT_API_31_ALIAS] || status[BT_LEGACY_ALIAS])) || 'prompt';
  return {
    granted: false,
    state,
    alias: BT_API_31_ALIAS,
    legacy: false,
  };
};

export const checkBluetoothPermissionsStatus = async ({
  bluetoothSerial = BluetoothSerial,
  capacitor = Capacitor,
} = {}) => {
  if (!isNativeRuntime(capacitor)) {
    return { granted: true, state: 'granted', alias: 'web', legacy: false, errorType: '' };
  }
  if (!bluetoothSerial || typeof bluetoothSerial.checkPermissions !== 'function') {
    return {
      granted: false,
      state: 'unsupported',
      alias: BT_API_31_ALIAS,
      legacy: false,
      errorType: 'unsupported',
    };
  }
  try {
    const status = await bluetoothSerial.checkPermissions();
    const interpreted = interpretBluetoothPermissionStatus(status);
    return {
      ...interpreted,
      errorType: interpreted.granted ? '' : 'permission_denied',
    };
  } catch (err) {
    if (isUnimplementedError(err)) {
      return {
        granted: false,
        state: 'unsupported',
        alias: BT_API_31_ALIAS,
        legacy: false,
        errorType: 'unsupported',
        rawError: err,
      };
    }
    return {
      granted: false,
      state: 'denied',
      alias: BT_API_31_ALIAS,
      legacy: false,
      errorType: 'permission_denied',
      rawError: err,
    };
  }
};

export const ensureBluetoothPermissions = async ({
  bluetoothSerial = BluetoothSerial,
  capacitor = Capacitor,
} = {}) => {
  const current = await checkBluetoothPermissionsStatus({ bluetoothSerial, capacitor });
  if (current.granted || current.errorType === 'unsupported') {
    return current;
  }
  if (!bluetoothSerial || typeof bluetoothSerial.requestPermissions !== 'function') {
    return {
      granted: false,
      state: 'unsupported',
      alias: BT_API_31_ALIAS,
      legacy: false,
      errorType: 'unsupported',
    };
  }

  let requestedStatus = null;
  try {
    // Minta kedua alias: Android 12+ memakai 'bluetooth-31' (BLUETOOTH_CONNECT &
    // BLUETOOTH_SCAN, neverForLocation). Android 11 ke bawah memakai alias legacy
    // 'bluetooth' yang mencakup izin lokasi (dibatasi maxSdkVersion 30 di manifest)
    // karena scan Bluetooth klasik di Android lama wajib izin lokasi.
    requestedStatus = await bluetoothSerial.requestPermissions({
      permissions: [BT_API_31_ALIAS, BT_LEGACY_ALIAS],
    });
  } catch (err) {
    if (isUnimplementedError(err)) {
      return {
        granted: false,
        state: 'unsupported',
        alias: BT_API_31_ALIAS,
        legacy: false,
        errorType: 'unsupported',
        rawError: err,
      };
    }
  }

  if (requestedStatus && typeof requestedStatus === 'object') {
    const interpreted = interpretBluetoothPermissionStatus(requestedStatus);
    if (interpreted.granted) {
      return { ...interpreted, errorType: '' };
    }
  }

  // Verifikasi ulang status aktual dari OS setelah prompt ditutup
  const verified = await checkBluetoothPermissionsStatus({ bluetoothSerial, capacitor });
  if (verified.granted || verified.errorType === 'unsupported') {
    return verified;
  }

  const fallbackState =
    (requestedStatus && (requestedStatus[BT_API_31_ALIAS] || requestedStatus[BT_LEGACY_ALIAS])) ||
    verified.state ||
    'denied';

  return {
    granted: false,
    state: fallbackState,
    alias: verified.alias || BT_API_31_ALIAS,
    legacy: false,
    errorType: 'permission_denied',
  };
};

export const BT_PERMISSION_DENIED_MESSAGE =
  'Izin Bluetooth ditolak. Buka Pengaturan HP -> Aplikasi -> Waroenk Laundry -> Izin, izinkan Perangkat di sekitar (Android 12+) atau Lokasi (Android 11 ke bawah, wajib untuk scan Bluetooth), lalu tekan Refresh.';

export const BT_DISABLED_MESSAGE =
  'Bluetooth HP sedang mati. Silakan nyalakan Bluetooth dari panel cepat atau Pengaturan HP, lalu tekan Refresh.';

export const BT_DEVICE_NOT_FOUND_MESSAGE =
  'Perangkat printer tidak ditemukan. Pastikan printer menyala, berada dekat HP, dan sudah di-pairing lewat Pengaturan Bluetooth HP. Di Android 11 ke bawah, Lokasi/GPS HP juga harus menyala saat scan.';

export const CAMERA_PERMISSION_DENIED_MESSAGE =
  'Akses kamera ditolak. Buka Pengaturan HP -> Aplikasi -> Waroenk Laundry -> Izin -> Kamera dan pilih Izinkan untuk menggunakan fitur ini.';

/**
 * Menyiapkan adapter Bluetooth secara berurutan (Android 12/13+ safe):
 * 1) Pastikan izin runtime Bluetooth sudah diberikan sebelum isEnabled()/scan()
 * 2) Cek apakah Bluetooth fisik menyala (coba enable() hanya bila canEnable() mengizinkan)
 */
export const prepareBluetoothAdapter = async ({
  bluetoothSerial = BluetoothSerial,
  capacitor = Capacitor,
} = {}) => {
  if (!isNativeRuntime(capacitor)) {
    return {
      ok: false,
      reason: 'not_native',
      message: 'Koneksi printer Bluetooth hanya tersedia di aplikasi Android. Pada versi web, gunakan cetak browser.',
    };
  }

  const perm = await ensureBluetoothPermissions({ bluetoothSerial, capacitor });
  if (perm.errorType === 'unsupported') {
    return {
      ok: false,
      reason: 'unsupported',
      message: 'Fitur izin Bluetooth tidak didukung pada perangkat ini.',
    };
  }
  if (!perm.granted) {
    return {
      ok: false,
      reason: 'permission_denied',
      state: perm.state,
      message: BT_PERMISSION_DENIED_MESSAGE,
    };
  }

  let enabledRes = null;
  try {
    enabledRes = await bluetoothSerial.isEnabled();
  } catch (err) {
    console.error('Gagal memeriksa status Bluetooth', err);
  }

  if (!enabledRes || !enabledRes.enabled) {
    let canPromptEnable = false;
    try {
      if (typeof bluetoothSerial.canEnable === 'function') {
        const canRes = await bluetoothSerial.canEnable();
        canPromptEnable = Boolean(canRes && canRes.enabled);
      }
    } catch (_) {}

    if (canPromptEnable) {
      try {
        await bluetoothSerial.enable();
        enabledRes = await bluetoothSerial.isEnabled();
      } catch (err) {
        console.error('Gagal menyalakan Bluetooth melalui dialog sistem', err);
      }
    }
  }

  if (!enabledRes || !enabledRes.enabled) {
    return {
      ok: false,
      reason: 'bluetooth_disabled',
      message: BT_DISABLED_MESSAGE,
    };
  }

  return { ok: true, reason: '', message: '' };
};

export const checkCameraPermissionStatus = async ({
  camera = Camera,
  barcodeScanner = BarcodeScanner,
  source = 'camera',
  capacitor = Capacitor,
} = {}) => {
  if (!isNativeRuntime(capacitor)) {
    return { granted: true, state: 'granted', errorType: '' };
  }

  const primary = source === 'barcode' ? barcodeScanner : camera;
  const fallback = source === 'barcode' ? camera : barcodeScanner;
  const plugin = typeof primary?.checkPermissions === 'function' ? primary : fallback;

  if (!plugin || typeof plugin.checkPermissions !== 'function') {
    return { granted: false, state: 'unsupported', errorType: 'unsupported' };
  }

  try {
    const res = await plugin.checkPermissions();
    const state = res?.camera || 'prompt';
    const granted = isGrantedState(state);
    return {
      granted,
      state,
      errorType: granted ? '' : 'permission_denied',
    };
  } catch (err) {
    if (isUnimplementedError(err)) {
      return { granted: false, state: 'unsupported', errorType: 'unsupported', rawError: err };
    }
    return { granted: false, state: 'denied', errorType: 'permission_denied', rawError: err };
  }
};

export const ensureCameraPermission = async ({
  camera = Camera,
  barcodeScanner = BarcodeScanner,
  source = 'camera',
  capacitor = Capacitor,
} = {}) => {
  const current = await checkCameraPermissionStatus({ camera, barcodeScanner, source, capacitor });
  if (current.granted || current.errorType === 'unsupported') {
    return current;
  }

  let reqResult = null;
  try {
    if (source === 'barcode' && typeof barcodeScanner?.requestPermissions === 'function') {
      reqResult = await barcodeScanner.requestPermissions();
    } else if (typeof camera?.requestPermissions === 'function') {
      // Minta HANYA permission kamera, bukan storage/foto atau lokasi
      reqResult = await camera.requestPermissions({ permissions: ['camera'] });
    } else if (typeof barcodeScanner?.requestPermissions === 'function') {
      reqResult = await barcodeScanner.requestPermissions();
    } else {
      return { granted: false, state: 'unsupported', errorType: 'unsupported' };
    }
  } catch (err) {
    if (isUnimplementedError(err)) {
      return { granted: false, state: 'unsupported', errorType: 'unsupported', rawError: err };
    }
  }

  const state = reqResult?.camera;
  if (isGrantedState(state)) {
    return { granted: true, state, errorType: '' };
  }

  const verified = await checkCameraPermissionStatus({ camera, barcodeScanner, source, capacitor });
  if (verified.granted) {
    return verified;
  }

  return {
    granted: false,
    state: state || verified.state || 'denied',
    errorType: verified.errorType === 'unsupported' ? 'unsupported' : 'permission_denied',
  };
};

/**
 * Menentukan apakah modal pengantar izin awal perlu ditampilkan setelah login:
 * - Hanya pada aplikasi native (Android/iOS)
 * - Hanya bila belum pernah ditandai selesai (grant atau nanti saja)
 * - Jika Kamera DAN Bluetooth sudah berstatus 'granted', lewati diam-diam tanpa dialog
 */
export const shouldOfferPermissionOnboarding = async ({
  storage,
  capacitor = Capacitor,
  camera = Camera,
  barcodeScanner = BarcodeScanner,
  bluetoothSerial = BluetoothSerial,
} = {}) => {
  if (!isNativeRuntime(capacitor)) return false;
  if (getPermissionOnboardingDone(storage)) return false;

  const cam = await checkCameraPermissionStatus({ camera, barcodeScanner, source: 'camera', capacitor });
  const bt = await checkBluetoothPermissionsStatus({ bluetoothSerial, capacitor });

  if (cam.granted && bt.granted) {
    markPermissionOnboardingDone(storage);
    return false;
  }

  return true;
};

/**
 * Meminta izin runtime yang dibutuhkan secara berurutan (Kamera -> Bluetooth).
 * Menolak salah satu atau keduanya tidak pernah memblokir pemakaian aplikasi.
 */
export const runSequentialPermissionOnboarding = async ({
  storage,
  capacitor = Capacitor,
  camera = Camera,
  barcodeScanner = BarcodeScanner,
  bluetoothSerial = BluetoothSerial,
} = {}) => {
  if (!isNativeRuntime(capacitor)) {
    return {
      camera: { granted: true, state: 'granted', errorType: '' },
      bluetooth: { granted: true, state: 'granted', errorType: '' },
    };
  }

  const cameraResult = await ensureCameraPermission({
    camera,
    barcodeScanner,
    source: 'camera',
    capacitor,
  });

  const bluetoothResult = await ensureBluetoothPermissions({
    bluetoothSerial,
    capacitor,
  });

  markPermissionOnboardingDone(storage);
  return {
    camera: cameraResult,
    bluetooth: bluetoothResult,
  };
};
