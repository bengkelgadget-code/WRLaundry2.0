const CLOUDINARY_UPLOAD_MARKER = '/image/upload/';
const CLOUDINARY_TRANSFORM_TOKEN_RE = /^(?:c|w|h|q|f|dpr|e|g|r|b|bo|fl|ar)_[a-z0-9:.+-]+$/i;
export const DEFAULT_CLOUDINARY_CLOUD_NAME = 'lk35nfxx';
export const DEFAULT_CLOUDINARY_UPLOAD_PRESET = 'WRLaundry_transaksi';

const isTransformSegment = (segment) => {
    const parts = String(segment || '').split(',').filter(Boolean);
    return parts.length > 0 && parts.every(part => CLOUDINARY_TRANSFORM_TOKEN_RE.test(part));
};

export const getCloudinaryConfig = (pengaturan) => {
    const rawCfg = Array.isArray(pengaturan) ? (pengaturan[0] || {}) : (pengaturan || {});
    const env = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env : {};

    const cloudName = String(
        rawCfg.cloudinaryCloudName ||
        rawCfg['Cloudinary Cloud Name'] ||
        env.VITE_CLOUDINARY_CLOUD_NAME ||
        DEFAULT_CLOUDINARY_CLOUD_NAME
    ).trim();

    const uploadPreset = String(
        rawCfg.cloudinaryUploadPreset ||
        rawCfg['Cloudinary Upload Preset'] ||
        env.VITE_CLOUDINARY_UPLOAD_PRESET ||
        DEFAULT_CLOUDINARY_UPLOAD_PRESET
    ).trim();

    return { cloudName, uploadPreset };
};

export const isCloudinaryUrl = (url) => {
    const raw = String(url || '').trim();
    return /^https?:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\//i.test(raw);
};

export const buildCloudinaryTransformUrl = (url, transform) => {
    const raw = String(url || '').trim();
    if (!raw || !isCloudinaryUrl(raw)) return raw;

    const idx = raw.indexOf(CLOUDINARY_UPLOAD_MARKER);
    if (idx === -1) return raw;

    const prefix = raw.slice(0, idx + CLOUDINARY_UPLOAD_MARKER.length);
    const rest = raw.slice(idx + CLOUDINARY_UPLOAD_MARKER.length);
    const qIdx = rest.indexOf('?');
    const pathPart = qIdx === -1 ? rest : rest.slice(0, qIdx);
    const queryPart = qIdx === -1 ? '' : rest.slice(qIdx);

    const segments = pathPart.split('/').filter(Boolean);
    while (segments.length > 1 && !/^v\d+$/i.test(segments[0]) && isTransformSegment(segments[0])) {
        segments.shift();
    }

    const cleanTransform = String(transform || '').replace(/^\/+|\/+$/g, '');
    const joinedPath = cleanTransform ? `${cleanTransform}/${segments.join('/')}` : segments.join('/');
    return `${prefix}${joinedPath}${queryPart}`;
};

const extractDriveFileId = (url) => {
    const raw = String(url || '');
    if (!raw.includes('drive.google.com') && !raw.includes('docs.google.com')) return '';
    const match = raw.match(/id=([^&]+)/) || raw.match(/\/d\/([a-zA-Z0-9_-]+)/);
    return match ? match[1] : '';
};

export const getCloudinaryThumbUrl = (url) => {
    const raw = String(url || '').trim();
    if (!raw) return '';
    if (raw.startsWith('data:image/')) return raw;
    if (isCloudinaryUrl(raw)) {
        return buildCloudinaryTransformUrl(raw, 'c_limit,w_400,q_auto,f_auto');
    }
    const driveId = extractDriveFileId(raw);
    if (driveId) {
        return `https://drive.google.com/thumbnail?id=${driveId}&sz=w400`;
    }
    return raw;
};

export const getCloudinaryDetailUrl = (url) => {
    const raw = String(url || '').trim();
    if (!raw) return '';
    if (raw.startsWith('data:image/')) return raw;
    if (isCloudinaryUrl(raw)) {
        // q_auto:good + w_1600 menjaga keterbacaan angka digital pada timbangan di halaman detail
        return buildCloudinaryTransformUrl(raw, 'c_limit,w_1600,q_auto:good,f_auto');
    }
    const driveId = extractDriveFileId(raw);
    if (driveId) {
        return `https://drive.google.com/thumbnail?id=${driveId}&sz=w1600`;
    }
    return raw;
};

export const dataUrlToBlob = (dataUrl) => {
    const parts = String(dataUrl || '').split(',');
    if (parts.length < 2) {
        throw new Error('Format foto tidak valid.');
    }
    const mimeMatch = parts[0].match(/data:([^;]+);base64/i);
    const contentType = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const binaryStr = atob(parts[1]);
    const len = binaryStr.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
        bytes[i] = binaryStr.charCodeAt(i);
    }
    return { blob: new Blob([bytes], { type: contentType }), contentType };
};

export const preparePhotoDataUrl = async (rawDataUrl, { maxDim = 1600, quality = 0.85 } = {}) => {
    const raw = String(rawDataUrl || '').trim();
    if (!raw.startsWith('data:image/')) return raw;
    if (typeof Image === 'undefined' || typeof document === 'undefined') return raw;

    return await new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
            try {
                const w = img.naturalWidth || img.width || 0;
                const h = img.naturalHeight || img.height || 0;
                if (!w || !h) {
                    resolve(raw);
                    return;
                }

                // Pertahankan resolusi cukup tinggi (~1600px) agar angka timbangan tetap tajam saat di-upload atau disimpan sementara offline
                if (w <= maxDim && h <= maxDim && raw.length <= 550000) {
                    resolve(raw);
                    return;
                }

                const scale = Math.min(1, maxDim / Math.max(w, h));
                const targetW = Math.max(1, Math.round(w * scale));
                const targetH = Math.max(1, Math.round(h * scale));

                const canvas = document.createElement('canvas');
                canvas.width = targetW;
                canvas.height = targetH;
                const ctx = canvas.getContext('2d');
                if (!ctx) {
                    resolve(raw);
                    return;
                }
                ctx.drawImage(img, 0, 0, targetW, targetH);
                const compressed = canvas.toDataURL('image/jpeg', quality);
                resolve(compressed && compressed.length < raw.length ? compressed : raw);
            } catch (_) {
                resolve(raw);
            }
        };
        img.onerror = () => resolve(raw);
        img.src = raw;
    });
};

export const uploadToCloudinary = async (dataUrl, { cloudName, uploadPreset, timeoutMs = 15000 } = {}) => {
    const cleanCloud = String(cloudName || '').trim();
    const cleanPreset = String(uploadPreset || '').trim();

    if (!cleanCloud || !cleanPreset) {
        const err = new Error('Cloudinary belum dikonfigurasi. Isi Cloud Name dan Unsigned Upload Preset di menu Pengaturan.');
        err.code = 'CLOUDINARY_NOT_CONFIGURED';
        throw err;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        const err = new Error('Upload foto membutuhkan koneksi internet.');
        err.code = 'OFFLINE';
        throw err;
    }

    const { blob, contentType } = dataUrlToBlob(dataUrl);
    let ext = 'jpg';
    if (contentType.includes('png')) ext = 'png';
    else if (contentType.includes('webp')) ext = 'webp';

    const formData = new FormData();
    formData.append('file', blob, `tx_${Date.now()}.${ext}`);
    formData.append('upload_preset', cleanPreset);

    const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(cleanCloud)}/image/upload`;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timerId = controller
        ? setTimeout(() => controller.abort(), timeoutMs)
        : null;

    let response;
    try {
        response = await fetch(endpoint, {
            method: 'POST',
            body: formData,
            signal: controller ? controller.signal : undefined
        });
    } catch (netErr) {
        if (netErr?.name === 'AbortError') {
            const err = new Error('Upload foto ke Cloudinary habis waktu (timeout 15 detik).');
            err.code = 'TIMEOUT';
            throw err;
        }
        const err = new Error('Koneksi ke Cloudinary gagal atau offline.');
        err.code = 'NETWORK_ERROR';
        throw err;
    } finally {
        if (timerId) clearTimeout(timerId);
    }

    let resJson = null;
    try {
        resJson = await response.json();
    } catch (_) {
        resJson = null;
    }

    if (!response.ok) {
        const apiMsg = resJson?.error?.message || `HTTP ${response.status}`;
        const err = new Error(`Gagal upload ke Cloudinary: ${apiMsg}`);
        err.code = 'CLOUDINARY_UPLOAD_ERROR';
        err.status = response.status;
        throw err;
    }

    const secureUrl = String(resJson?.secure_url || resJson?.url || '').trim();
    if (!secureUrl) {
        const err = new Error('Respon Cloudinary tidak menyertakan URL foto.');
        err.code = 'CLOUDINARY_INVALID_RESPONSE';
        throw err;
    }

    return {
        secureUrl,
        thumbUrl: getCloudinaryThumbUrl(secureUrl),
        detailUrl: getCloudinaryDetailUrl(secureUrl),
        publicId: resJson?.public_id || ''
    };
};
