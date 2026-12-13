// Proxy antara frontend Vercel dan Google Apps Script Web App.
// Penting: Apps Script Web App menggunakan pola POST -> 302 -> GET.
// Redirect kedua (script.googleusercontent.com) HARUS diakses dengan GET.
// Jangan mempertahankan POST saat mengikuti redirect karena endpoint redirect
// GAS memang hanya menerima GET dan akan mengembalikan 405 untuk POST.
//
// Proxy tidak pernah mengulang POST secara otomatis. Jika timeout setelah
// GAS menerima request, hasil simpan belum diketahui; frontend mengulang
// requestId yang sama dan backend mengembalikan hasil lama tanpa duplikat.

const GAS_TIMEOUT_MS = 55000;

export default async function handler(req, res) {
  const gasUrl = process.env.GAS_API_URL;

  res.setHeader('Cache-Control', 'no-store');

  if (!gasUrl) {
    return res.status(500).json({
      success: false,
      code: 'CONFIG_ERROR',
      error: 'GAS_API_URL belum diatur di Vercel Environment Variables.'
    });
  }

  try {
    if (req.method === 'GET') {
      const url = new URL(gasUrl);

      Object.entries(req.query || {}).forEach(([key, value]) => {
        if (key !== 'path' && value !== undefined) {
          url.searchParams.set(key, Array.isArray(value) ? value[0] : value);
        }
      });

      const response = await fetchGas(url.toString(), {
        method: 'GET',
        cache: 'no-store',
        redirect: 'follow',
        headers: { Accept: 'application/json' }
      }, false);

      return sendGasResponse(res, response);
    }

    if (req.method === 'POST') {
      let body = req.body || {};

      if (typeof body === 'string') {
        try {
          body = JSON.parse(body);
        } catch (_) {
          return res.status(400).json({
            success: false,
            code: 'BAD_REQUEST',
            error: 'Body request bukan JSON yang valid.'
          });
        }
      }

      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return res.status(400).json({
          success: false,
          code: 'BAD_REQUEST',
          error: 'Body request harus berupa object JSON.'
        });
      }

      if (JSON.stringify(body).length > 20000) {
        return res.status(413).json({
          success: false,
          code: 'BAD_REQUEST',
          error: 'Body request terlalu besar.'
        });
      }

      const response = await fetchGas(gasUrl, {
        method: 'POST',
        cache: 'no-store',
        redirect: 'follow',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Accept': 'application/json, text/plain, */*'
        },
        body: JSON.stringify(body)
      }, true);

      return sendGasResponse(res, response);
    }

    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({
      success: false,
      code: 'BAD_REQUEST',
      error: 'Method tidak didukung.'
    });
  } catch (error) {
    console.error('GAS proxy error:', error);

    if (error && error.code === 'GAS_TIMEOUT') {
      return res.status(504).json({
        success: false,
        code: 'TIMEOUT',
        outcomeUnknown: !!error.outcomeUnknown,
        error: error.outcomeUnknown
          ? 'Server terlalu lama merespons. Data mungkin sudah tersimpan; tekan tombol simpan yang sama untuk memeriksa tanpa menduplikat.'
          : 'Server terlalu lama merespons. Coba muat ulang data.'
      });
    }

    return res.status(502).json({
      success: false,
      code: 'NETWORK_ERROR',
      outcomeUnknown: req.method === 'POST',
      error: req.method === 'POST'
        ? 'Koneksi ke server gagal. Data mungkin sudah tersimpan; tekan tombol simpan yang sama untuk memeriksa tanpa menduplikat.'
        : 'Koneksi ke server gagal. Coba muat ulang data.'
    });
  }
}

async function fetchGas(url, options, outcomeUnknownOnTimeout) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GAS_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (error && error.name === 'AbortError') {
      const timeoutError = new Error('Google Apps Script timeout');
      timeoutError.code = 'GAS_TIMEOUT';
      timeoutError.outcomeUnknown = outcomeUnknownOnTimeout;
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function sendGasResponse(res, response) {
  const text = await response.text();

  let payload;
  try {
    payload = JSON.parse(text);
  } catch (_) {
    console.error('Google Apps Script returned non-JSON:', {
      status: response.status,
      contentType: response.headers.get('content-type') || ''
    });

    return res.status(502).json({
      success: false,
      code: 'BAD_RESPONSE',
      outcomeUnknown: true,
      error: 'Response Google Apps Script bukan JSON. Jika ini terjadi saat menyimpan, tekan tombol yang sama untuk memeriksa tanpa menduplikat.'
    });
  }

  return res.status(response.ok ? 200 : response.status).json(payload);
}
