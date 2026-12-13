/*
 * Kas Kelas 12.5 — helper bersama untuk halaman Admin & Transparansi.
 */
const API_BASE = '/api/gas';
const API_TIMEOUT_MS = 60000;

function rupiah(value) {
  const number = Number(value) || 0;
  const sign = number < 0 ? '-' : '';
  return sign + 'Rp' + Math.abs(Math.round(number)).toLocaleString('id-ID');
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function createRequestId() {
  if (window.crypto && typeof window.crypto.randomUUID === 'function') {
    return window.crypto.randomUUID();
  }
  return 'req-' + Date.now().toString(36) + '-' +
    Math.random().toString(36).slice(2) + '-' +
    Math.random().toString(36).slice(2);
}

async function fetchWithTimeout(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(function() { controller.abort(); }, API_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (error && error.name === 'AbortError') {
      const timeoutError = new Error(
        'Server terlalu lama merespons. Data mungkin sudah tersimpan; jangan buat transaksi baru. Tekan tombol simpan yang sama untuk memeriksa tanpa menduplikat.'
      );
      timeoutError.code = 'TIMEOUT';
      timeoutError.outcomeUnknown = true;
      throw timeoutError;
    }
    const networkError = new Error(
      'Koneksi ke server gagal. Data mungkin sudah tersimpan; tekan tombol simpan yang sama untuk memeriksa tanpa menduplikat.'
    );
    networkError.code = 'NETWORK_ERROR';
    networkError.outcomeUnknown = true;
    throw networkError;
  } finally {
    clearTimeout(timer);
  }
}

async function apiGet(action, params = {}) {
  const url = new URL(API_BASE, window.location.origin);
  url.searchParams.set('action', action);
  Object.entries(params || {}).forEach(([key, value]) => {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
  });

  const response = await fetchWithTimeout(url.toString(), {
    method: 'GET',
    cache: 'no-store',
    headers: { Accept: 'application/json' }
  });
  return unwrapGasResponse(response);
}

async function apiPost(action, payload = {}) {
  const response = await fetchWithTimeout(API_BASE, {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ action, ...payload })
  });
  return unwrapGasResponse(response);
}

async function unwrapGasResponse(response) {
  let payload;
  try {
    payload = await response.json();
  } catch (_) {
    const error = new Error(
      'Server mengembalikan response yang bukan JSON. Jika ini terjadi saat menyimpan, tekan tombol yang sama untuk memeriksa tanpa menduplikat.'
    );
    error.code = 'BAD_RESPONSE';
    error.outcomeUnknown = response.status >= 500;
    throw error;
  }
  if (!response.ok || !payload || payload.success !== true) {
    const error = new Error((payload && payload.error) || `Request gagal (${response.status}).`);
    error.code = payload && payload.code;
    error.outcomeUnknown = !!(payload && payload.outcomeUnknown);
    throw error;
  }
  return payload.data;
}

// Banner error global — supaya error JS apa pun terlihat di layar,
// bukan diam-diam gagal tanpa penjelasan.
window.addEventListener('error', function(e) {
  showGlobalError(e.message);
});

function showGlobalError(message) {
  let banner = document.getElementById('globalErr');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'globalErr';
    banner.style.cssText = 'position:fixed;left:12px;right:12px;bottom:12px;z-index:9999;' +
      'background:#FDECEC;color:#B91C1C;border:1px solid #F5D1D1;border-radius:10px;' +
      'padding:10px 14px;font-size:12px;box-shadow:0 10px 30px rgba(31,41,55,.15);';
    document.body.appendChild(banner);
  }
  banner.textContent = '⚠ Terjadi error: ' + message;
}
