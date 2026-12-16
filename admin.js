/*
 * Kas Kelas 12.5 — Admin Bendahara (Vercel)
 * Pakai apiGet/apiPost/rupiah/escapeHtml/createRequestId dari common.js.
 *
 * Anti-duplikat:
 * - Semua tombol simpan dinonaktifkan selama request berjalan.
 * - Pembayaran/pengeluaran memakai requestId yang sama saat retry setelah
 *   timeout/koneksi putus, termasuk setelah halaman dimuat ulang.
 * - Kegagalan refresh dashboard tidak lagi dilaporkan sebagai kegagalan
 *   simpan, karena laporan palsu itu membuat bendahara menekan simpan lagi.
 */
let PIN = '';
let mutationInFlight = false;
let dashboardRequestSequence = 0;
// Fingerprints for delete buttons, keyed by "payment-<row>"/"expense-<row>".
// Rebuilt on every renderDashboard so a delete always sends the exact
// nama/deskripsi + tanggalISO + jumlah the admin saw on screen; the
// backend re-checks them against the sheet row before deleting.
let deleteTargets = {};

function showMsg(id, text, ok) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = text;
  el.className = 'msg show ' + (ok ? 'ok' : 'err');
  setTimeout(function() { el.classList.remove('show'); }, ok ? 6000 : 10000);
}

function setMutationBusy(busy, activeButtonId) {
  mutationInFlight = busy;
  [
    'submitBayarBtn', 'submitKeluarBtn', 'submitSettingBtn',
    'submitSiswaBaruBtn', 'auditDataBtn', 'deleteAllDuplicatesBtn', 'submitCepatBtn'
  ].forEach(function(id) {
    const button = document.getElementById(id);
    if (!button) return;
    if (busy) {
      if (!button.dataset.originalText) button.dataset.originalText = button.textContent;
      button.disabled = true;
      if (id === activeButtonId) button.textContent = 'Menyimpan... jangan klik lagi';
    } else {
      button.disabled = false;
      if (button.dataset.originalText) button.textContent = button.dataset.originalText;
    }
  });
  document.querySelectorAll('.delete-btn').forEach(function(button) {
    button.disabled = busy;
  });
}

function pendingStorageKey(formName) {
  return 'vinonze-pending-' + formName;
}

function getOrCreateRequestId(formName, fingerprint) {
  const key = pendingStorageKey(formName);
  try {
    const stored = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (stored && stored.requestId && stored.fingerprint === fingerprint) {
      return stored.requestId;
    }
    const requestId = createRequestId();
    sessionStorage.setItem(key, JSON.stringify({ requestId, fingerprint }));
    return requestId;
  } catch (_) {
    return createRequestId();
  }
}

function clearPendingRequest(formName) {
  try {
    sessionStorage.removeItem(pendingStorageKey(formName));
  } catch (_) {
    // sessionStorage tidak tersedia; backend tetap idempoten selama
    // requestId yang sama dikirim ulang dalam sesi halaman ini.
  }
}

function shouldKeepPendingRequest(error) {
  return !!(error && (error.outcomeUnknown || error.code === 'BUSY'));
}

async function login() {
  const pinInput = document.getElementById('pinInput');
  const errEl = document.getElementById('loginErr');
  const btn = document.getElementById('loginBtn');
  const pin = pinInput.value;

  errEl.classList.remove('show');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>Masuk...';

  try {
    const data = await apiPost('login', { pin });
    PIN = pin;
    document.getElementById('loginCard').style.display = 'none';
    document.getElementById('dashboard').style.display = 'block';
    renderDashboard(data);
    document.getElementById('bayarTanggal').valueAsDate = new Date();
    document.getElementById('keluarTanggal').valueAsDate = new Date();
    document.getElementById('cepatTanggal').valueAsDate = new Date();
  } catch (error) {
    errEl.textContent = error.message;
    errEl.classList.add('show');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Masuk';
  }
}

async function refreshDashboard() {
  const sequence = ++dashboardRequestSequence;
  const data = await apiPost('getAdminDashboard', { pin: PIN });
  // A slow older refresh must not overwrite a newer dashboard.
  if (sequence === dashboardRequestSequence) renderDashboard(data);
  return data;
}

async function refreshAfterSave(messageId, successMessage) {
  try {
    await refreshDashboard();
    showMsg(messageId, successMessage, true);
  } catch (_) {
    showMsg(
      messageId,
      successMessage + ' Dashboard belum berhasil diperbarui; muat ulang halaman untuk melihat data terbaru. Jangan simpan ulang.',
      true
    );
  }
}

let lastStudents = [];
function renderDashboard(d) {
  d = d || {};
  lastStudents = d.students || [];
  renderCepatList();

  document.getElementById('dSaldo').textContent = rupiah(d.saldoSaatIni);
  document.getElementById('dTerkumpul').textContent = rupiah(d.totalTerkumpul);
  document.getElementById('dPengeluaran').textContent = rupiah(d.totalPengeluaran);
  document.getElementById('dMinggu').textContent = d.weeksElapsed;
  document.getElementById('dLunas').textContent = d.jumlahLunas;
  document.getElementById('dBelumLunas').textContent = d.jumlahBelumLunas;
  document.getElementById('dTglMulai').textContent = d.tanggalMulai;

  const warning = document.getElementById('dataWarning');
  if (warning) {
    if (Number(d.pembayaranTidakDikenal) > 0) {
      warning.textContent =
        '⚠ Ada ' + d.pembayaranTidakDikenal + ' pembayaran (' +
        rupiah(d.nominalTidakDikenal) +
        ') dengan nama yang tidak ada di daftar siswa. Jalankan Audit Data di tab Pengaturan.';
      warning.className = 'msg err show';
    } else {
      warning.textContent = '';
      warning.className = 'msg';
    }
  }

  const sel = document.getElementById('bayarNama');
  const prevValue = sel.value;
  sel.innerHTML = '';
  (d.students || []).forEach(function(s) {
    const opt = document.createElement('option');
    opt.value = s.nama;
    opt.textContent = s.nama;
    sel.appendChild(opt);
  });
  if (prevValue) sel.value = prevValue;

  deleteTargets = {};

  let pRows = '';
  (d.recentPayments || []).forEach(function(p) {
    const key = 'payment-' + p.rowNumber;
    deleteTargets[key] = {
      kind: 'payment', rowNumber: p.rowNumber, nama: p.nama,
      tanggal: p.tanggal, tanggalISO: p.tanggalISO,
      jumlah: p.jumlah, keterangan: p.keterangan || ''
    };
    pRows += '<tr><td>' + escapeHtml(p.nama) + '</td><td>' +
      escapeHtml(p.tanggal) + '</td><td>' + rupiah(p.jumlah) +
      '</td><td><button type="button" class="btn-small delete-btn" data-delete-key="' +
      escapeHtml(key) + '" data-msg-id="bayarMsg">Hapus</button></td></tr>';
  });
  document.getElementById('tablePembayaran').innerHTML =
    pRows || '<tr><td colspan="4" class="muted">Belum ada data.</td></tr>';

  let eRows = '';
  (d.recentExpenses || []).forEach(function(e) {
    const key = 'expense-' + e.rowNumber;
    deleteTargets[key] = {
      kind: 'expense', rowNumber: e.rowNumber, deskripsi: e.deskripsi,
      tanggal: e.tanggal, tanggalISO: e.tanggalISO, jumlah: e.jumlah
    };
    eRows += '<tr><td>' + escapeHtml(e.tanggal) + '</td><td>' +
      escapeHtml(e.deskripsi) + '</td><td>' + rupiah(e.jumlah) +
      '</td><td><button type="button" class="btn-small delete-btn" data-delete-key="' +
      escapeHtml(key) + '" data-msg-id="keluarMsg">Hapus</button></td></tr>';
  });
  document.getElementById('tablePengeluaran').innerHTML =
    eRows || '<tr><td colspan="4" class="muted">Belum ada data.</td></tr>';

  renderDuplicates(d.duplicates);

  let sRows = '';
  (d.students || []).forEach(function(s) {
    const pill = s.lunas
      ? '<span class="status-pill pill-green">Lunas</span>'
      : '<span class="status-pill pill-red">Kurang</span>';
    sRows += '<tr><td>' + escapeHtml(s.nama) + '</td><td>' +
      rupiah(s.totalPaid) + '</td><td>' +
      (s.kurang > 0 ? rupiah(s.kurang) : '-') +
      '</td><td>' + pill + '</td></tr>';
  });
  document.getElementById('tableSiswa').innerHTML =
    sRows || '<tr><td colspan="4" class="muted">Belum ada data siswa.</td></tr>';

  const startInput = document.getElementById('setTanggalMulai');
  const feeInput = document.getElementById('setIuran');
  const saldoInput = document.getElementById('setSaldoAwal');
  if (startInput && d.tanggalMulaiISO) startInput.value = d.tanggalMulaiISO;
  if (feeInput && d.weeklyFee != null) feeInput.value = d.weeklyFee;
  if (saldoInput && d.saldoAwal != null) saldoInput.value = d.saldoAwal;
}

function renderDuplicates(duplicates) {
  const dup = duplicates || { payments: [], expenses: [], totalGroups: 0, totalRows: 0 };
  const totalGroups = Number(dup.totalGroups) || 0;

  const badge = document.getElementById('dupBadge');
  if (badge) {
    badge.textContent = totalGroups;
    badge.style.display = totalGroups > 0 ? '' : 'none';
  }

  const banner = document.getElementById('duplicateWarning');
  if (banner) {
    if (totalGroups > 0) {
      banner.textContent =
        '⚠ Terdeteksi ' + totalGroups + ' grup data duplikat (' +
        (Number(dup.totalRows) || 0) +
        ' baris). Periksa di tab Duplikat sebelum menghapus apa pun.';
      banner.className = 'msg err show';
    } else {
      banner.textContent = '';
      banner.className = 'msg';
    }
  }

  const container = document.getElementById('duplicateList');
  if (!container) return;

  const autoBtn = document.getElementById('deleteAllDuplicatesBtn');
  if (autoBtn) autoBtn.style.display = totalGroups > 0 ? '' : 'none';
  if (!totalGroups) {
    container.innerHTML =
      '<p class="muted">Tidak ada data duplikat terdeteksi. Semua pembayaran dan pengeluaran terlihat unik.</p>';
    return;
  }

  let html = '';

  (dup.payments || []).forEach(function(group) {
    html += '<h3>Pembayaran dobel: ' + escapeHtml(group.nama) + ' — ' +
      escapeHtml(group.tanggal) + ' — ' + rupiah(group.jumlah) +
      (group.keterangan ? ' — ' + escapeHtml(group.keterangan) : '') +
      ' (' + group.count + ' baris)</h3>';
    html += '<div class="table-wrap"><table><thead><tr><th>Baris</th><th>Timestamp</th><th>Aksi</th></tr></thead><tbody>';
    (group.rows || []).forEach(function(row, index) {
      const key = 'payment-' + row.rowNumber;
      deleteTargets[key] = {
        kind: 'payment', rowNumber: row.rowNumber, nama: row.nama,
        tanggal: group.tanggal, tanggalISO: row.tanggalISO,
        jumlah: row.jumlah, keterangan: row.keterangan || ''
      };
      html += '<tr><td>' + escapeHtml(row.rowNumber) +
        (index === 0
          ? ' <span class="status-pill pill-green">pertahankan?</span>'
          : '') +
        '</td><td>' + escapeHtml(row.timestamp || '-') +
        '</td><td><button type="button" class="btn-small delete-btn" data-delete-key="' +
        escapeHtml(key) + '" data-msg-id="duplikatMsg">Hapus</button></td></tr>';
    });
    html += '</tbody></table></div>';
  });

  (dup.expenses || []).forEach(function(group) {
    html += '<h3>Pengeluaran dobel: ' + escapeHtml(group.deskripsi) + ' — ' +
      escapeHtml(group.tanggal) + ' — ' + rupiah(group.jumlah) +
      ' (' + group.count + ' baris)</h3>';
    html += '<div class="table-wrap"><table><thead><tr><th>Baris</th><th>Timestamp</th><th>Aksi</th></tr></thead><tbody>';
    (group.rows || []).forEach(function(row, index) {
      const key = 'expense-' + row.rowNumber;
      deleteTargets[key] = {
        kind: 'expense', rowNumber: row.rowNumber, deskripsi: row.deskripsi,
        tanggal: group.tanggal, tanggalISO: row.tanggalISO, jumlah: row.jumlah
      };
      html += '<tr><td>' + escapeHtml(row.rowNumber) +
        (index === 0
          ? ' <span class="status-pill pill-green">pertahankan?</span>'
          : '') +
        '</td><td>' + escapeHtml(row.timestamp || '-') +
        '</td><td><button type="button" class="btn-small delete-btn" data-delete-key="' +
        escapeHtml(key) + '" data-msg-id="duplikatMsg">Hapus</button></td></tr>';
    });
    html += '</tbody></table></div>';
  });

  container.innerHTML = html;
}

async function deleteRecord(key, msgId) {
  if (mutationInFlight) return;
  const target = deleteTargets[key];
  if (!target) {
    showMsg(msgId, 'Data sudah berubah. Muat ulang dashboard lalu coba lagi.', false);
    return;
  }

  const label = target.kind === 'payment'
    ? 'pembayaran ' + target.nama
    : 'pengeluaran "' + target.deskripsi + '"';
  const confirmed = window.confirm(
    'Hapus ' + label + ' tanggal ' + target.tanggal +
    ' sebesar ' + rupiah(target.jumlah) + ' (baris ' + target.rowNumber + ')?\n\n' +
    'Saldo kas dan status siswa akan berubah. Tindakan ini tidak bisa dibatalkan.'
  );
  if (!confirmed) return;

  setMutationBusy(true);
  try {
    const payload = target.kind === 'payment'
      ? {
          pin: PIN, rowNumber: target.rowNumber, nama: target.nama,
          tanggalISO: target.tanggalISO, jumlah: target.jumlah,
          keterangan: target.keterangan
        }
      : {
          pin: PIN, rowNumber: target.rowNumber, deskripsi: target.deskripsi,
          tanggalISO: target.tanggalISO, jumlah: target.jumlah
        };
    const data = await apiPost(
      target.kind === 'payment' ? 'deletePayment' : 'deleteExpense',
      payload
    );
    await refreshAfterSave(msgId, data.message || 'Data berhasil dihapus.');
  } catch (error) {
    showMsg(msgId, error.message, false);
    // A fingerprint mismatch means rows shifted; refresh so the admin
    // sees current row numbers before trying again.
    if (error && error.code === 'VALIDATION_ERROR') {
      try { await refreshDashboard(); } catch (_) { /* pesan di atas sudah cukup */ }
    }
  } finally {
    setMutationBusy(false);
  }
}

function showTab(name, button) {
  const tabs = ['bayar', 'cepat', 'keluar', 'siswa', 'duplikat', 'setting'];

  tabs.forEach(function(t) {
    const panel = document.getElementById('tab-' + t);
    if (panel) panel.style.display = (t === name) ? 'block' : 'none';
  });

  document.querySelectorAll('.tab-btn').forEach(function(btn) {
    btn.classList.remove('active');
  });

  if (button) {
    button.classList.add('active');
  } else {
    const fallback = document.querySelector('.tab-btn[data-tab="' + name + '"]');
    if (fallback) fallback.classList.add('active');
  }

  const selected = document.getElementById('tab-' + name);
  if (selected) selected.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function submitBayar() {
  if (mutationInFlight) return;

  const nama = document.getElementById('bayarNama').value;
  const tanggal = document.getElementById('bayarTanggal').value;
  const jumlah = Number(document.getElementById('bayarJumlah').value);
  const keterangan = document.getElementById('bayarKet').value.trim();

  if (!nama || !tanggal || !Number.isInteger(jumlah) || jumlah <= 0) {
    showMsg('bayarMsg', 'Nama, tanggal, dan jumlah rupiah bulat lebih dari 0 wajib diisi.', false);
    return;
  }

  const fingerprint = JSON.stringify({ nama, tanggal, jumlah, keterangan });
  const requestId = getOrCreateRequestId('bayar', fingerprint);

  setMutationBusy(true, 'submitBayarBtn');
  try {
    const data = await apiPost('addPayment', {
      pin: PIN,
      nama,
      tanggal,
      jumlah,
      keterangan,
      requestId
    });

    clearPendingRequest('bayar');
    document.getElementById('bayarKet').value = '';
    await refreshAfterSave(
      'bayarMsg',
      data.message || 'Pembayaran berhasil dicatat.'
    );
  } catch (error) {
    if (!shouldKeepPendingRequest(error)) clearPendingRequest('bayar');
    showMsg('bayarMsg', error.message, false);
  } finally {
    setMutationBusy(false);
  }
}

async function submitKeluar() {
  if (mutationInFlight) return;

  const tanggal = document.getElementById('keluarTanggal').value;
  const deskripsi = document.getElementById('keluarDeskripsi').value.trim();
  const jumlah = Number(document.getElementById('keluarJumlah').value);

  if (!tanggal || !deskripsi || !Number.isInteger(jumlah) || jumlah <= 0) {
    showMsg('keluarMsg', 'Tanggal, deskripsi, dan jumlah rupiah bulat lebih dari 0 wajib diisi.', false);
    return;
  }

  const fingerprint = JSON.stringify({ tanggal, deskripsi, jumlah });
  const requestId = getOrCreateRequestId('keluar', fingerprint);

  setMutationBusy(true, 'submitKeluarBtn');
  try {
    const data = await apiPost('addExpense', {
      pin: PIN,
      tanggal,
      deskripsi,
      jumlah,
      requestId
    });

    clearPendingRequest('keluar');
    document.getElementById('keluarDeskripsi').value = '';
    document.getElementById('keluarJumlah').value = '';
    await refreshAfterSave(
      'keluarMsg',
      data.message || 'Pengeluaran berhasil dicatat.'
    );
  } catch (error) {
    if (!shouldKeepPendingRequest(error)) clearPendingRequest('keluar');
    showMsg('keluarMsg', error.message, false);
  } finally {
    setMutationBusy(false);
  }
}

async function submitSetting() {
  if (mutationInFlight) return;

  const tanggalMulai = document.getElementById('setTanggalMulai').value;
  const iuranMingguan = document.getElementById('setIuran').value;
  const saldoAwal = document.getElementById('setSaldoAwal').value;

  setMutationBusy(true, 'submitSettingBtn');
  try {
    const data = await apiPost('updateSettings', {
      pin: PIN,
      tanggalMulai,
      iuranMingguan,
      saldoAwal
    });
    await refreshAfterSave('settingMsg', data.message || 'Pengaturan disimpan.');
  } catch (error) {
    showMsg('settingMsg', error.message, false);
  } finally {
    setMutationBusy(false);
  }
}

async function submitSiswaBaru() {
  if (mutationInFlight) return;

  const nama = document.getElementById('siswaBaruNama').value.trim();
  if (!nama) {
    showMsg('siswaBaruMsg', 'Nama siswa wajib diisi.', false);
    return;
  }

  setMutationBusy(true, 'submitSiswaBaruBtn');
  try {
    const data = await apiPost('addStudent', { pin: PIN, nama });
    document.getElementById('siswaBaruNama').value = '';
    await refreshAfterSave(
      'siswaBaruMsg',
      data.message || 'Siswa berhasil ditambahkan.'
    );
  } catch (error) {
    showMsg('siswaBaruMsg', error.message, false);
  } finally {
    setMutationBusy(false);
  }
}

async function auditData() {
  if (mutationInFlight) return;

  const output = document.getElementById('auditOutput');
  setMutationBusy(true, 'auditDataBtn');
  if (output) output.textContent = 'Memeriksa data...';

  try {
    const data = await apiPost('auditData', { pin: PIN });
    const lines = [
      'Audit: ' + data.generatedAt,
      'Siswa: ' + data.counts.siswa +
        ' | Pembayaran: ' + data.counts.pembayaran +
        ' | Pengeluaran: ' + data.counts.pengeluaran +
        ' | History Admin: ' + data.counts.historyAdmin,
      'Total pembayaran: ' + rupiah(data.totals.pembayaran) +
        ' | Total history: ' + rupiah(data.totals.historyAdmin) +
        ' | Selisih: ' + rupiah(data.totals.selisihHistory),
      '',
      'Nama siswa dobel: ' + data.duplicateStudentNames.length,
      'Request ID pembayaran dobel: ' + data.duplicatePaymentRequestIds.length,
      'Request ID pengeluaran dobel: ' + data.duplicateExpenseRequestIds.length,
      'Kandidat pembayaran dobel (perlu cek manual): ' + data.possibleDuplicatePayments.length,
      'Kandidat pengeluaran dobel (perlu cek manual): ' + data.possibleDuplicateExpenses.length,
      'Pembayaran nama tidak dikenal: ' + data.unknownStudentPayments.length,
      'Pembayaran tidak valid: ' + data.invalidPayments.length,
      'Pengeluaran tidak valid: ' + data.invalidExpenses.length
    ];

    function appendGroup(title, items, formatter) {
      if (!items.length) return;
      lines.push('', title);
      items.forEach(function(item) { lines.push('- ' + formatter(item)); });
    }

    appendGroup('Kandidat pembayaran dobel:', data.possibleDuplicatePayments, function(item) {
      return item.nama + ' | ' + item.tanggal + ' | ' + rupiah(item.jumlah) +
        ' | baris ' + item.rows.join(', ') +
        ' | timestamp ' + item.timestamps.join(' / ');
    });
    appendGroup('Kandidat pengeluaran dobel:', data.possibleDuplicateExpenses, function(item) {
      return item.deskripsi + ' | ' + item.tanggal + ' | ' + rupiah(item.jumlah) +
        ' | baris ' + item.rows.join(', ') +
        ' | timestamp ' + item.timestamps.join(' / ');
    });
    appendGroup('Nama tidak dikenal:', data.unknownStudentPayments, function(item) {
      return 'baris ' + item.rowNumber + ' | ' + item.nama + ' | ' +
        item.tanggal + ' | ' + rupiah(item.jumlah);
    });
    appendGroup('Pembayaran tidak valid:', data.invalidPayments, function(item) {
      return 'baris ' + item.rowNumber + ' | ' + item.nama + ' | ' +
        item.tanggal + ' | ' + rupiah(item.jumlah);
    });
    appendGroup('Pengeluaran tidak valid:', data.invalidExpenses, function(item) {
      return 'baris ' + item.rowNumber + ' | ' + item.deskripsi + ' | ' +
        item.tanggal + ' | ' + rupiah(item.jumlah);
    });

    if (output) output.textContent = lines.join('\n');
    showMsg('auditMsg', 'Audit selesai. Audit tidak menghapus data apa pun.', true);
  } catch (error) {
    if (output) output.textContent = '';
    showMsg('auditMsg', error.message, false);
  } finally {
    setMutationBusy(false);
  }
}

document.addEventListener('DOMContentLoaded', function() {
  document.getElementById('loginBtn')?.addEventListener('click', login);

  const pinInput = document.getElementById('pinInput');
  if (pinInput) {
    pinInput.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') login();
    });
  }

  const tabBar = document.getElementById('tabBar');
  if (tabBar) {
    tabBar.addEventListener('click', function(e) {
      const btn = e.target.closest ? e.target.closest('.tab-btn') : null;
      if (!btn) return;
      showTab(btn.getAttribute('data-tab'), btn);
    });
  }

  document.addEventListener('click', function(e) {
    const btn = e.target.closest ? e.target.closest('.delete-btn') : null;
    if (!btn || btn.disabled) return;
    deleteRecord(
      btn.getAttribute('data-delete-key'),
      btn.getAttribute('data-msg-id') || 'duplikatMsg'
    );
  });

  document.getElementById('submitBayarBtn')?.addEventListener('click', submitBayar);
  document.getElementById('submitKeluarBtn')?.addEventListener('click', submitKeluar);
  document.getElementById('submitSettingBtn')?.addEventListener('click', submitSetting);
  document.getElementById('submitSiswaBaruBtn')?.addEventListener('click', submitSiswaBaru);
  document.getElementById('auditDataBtn')?.addEventListener('click', auditData);
  document.getElementById('deleteAllDuplicatesBtn')?.addEventListener('click', deleteAllDuplicates);
  document.getElementById('submitCepatBtn')?.addEventListener('click', submitCepat);
  document.getElementById('cepatCari')?.addEventListener('input', renderCepatList);
  document.getElementById('cepatJumlah')?.addEventListener('input', updateCepatRingkasan);
  document.querySelectorAll('.cepat-preset').forEach(function(btn) {
    btn.addEventListener('click', function() {
      document.getElementById('cepatJumlah').value = btn.getAttribute('data-amount');
      updateCepatRingkasan();
    });
  });
  document.getElementById('cepatPilihBelum')?.addEventListener('click', function() {
    (lastStudents || []).forEach(function(st) { if (st.kurang > 0) cepatSelected.add(st.nama); });
    renderCepatList();
  });
  document.getElementById('cepatBersihkan')?.addEventListener('click', function() {
    cepatSelected.clear();
    renderCepatList();
  });
  document.getElementById('cepatList')?.addEventListener('change', function(e) {
    const cb = e.target.closest ? e.target.closest('.cepat-check') : null;
    if (!cb) return;
    if (cb.checked) cepatSelected.add(cb.getAttribute('data-nama'));
    else cepatSelected.delete(cb.getAttribute('data-nama'));
    updateCepatRingkasan();
  });
});

async function deleteAllDuplicates() {
  if (mutationInFlight) return;
  const confirmed = window.confirm(
    'Hapus SEMUA data duplikat secara otomatis?\n\n' +
    'Di setiap grup dobel, baris tertua dipertahankan dan sisanya dihapus. ' +
    'Saldo kas dan status siswa akan berubah. Tindakan ini tidak bisa dibatalkan.'
  );
  if (!confirmed) return;
  setMutationBusy(true, 'deleteAllDuplicatesBtn');
  try {
    const data = await apiPost('deleteAllDuplicates', { pin: PIN });
    await refreshAfterSave('duplikatMsg', data.message || 'Duplikat dibersihkan.');
  } catch (error) {
    showMsg('duplikatMsg', error.message, false);
  } finally {
    setMutationBusy(false);
  }
}

// ---- Catat Cepat: banyak siswa sekaligus ----
const cepatSelected = new Set();

function renderCepatList() {
  const container = document.getElementById('cepatList');
  if (!container) return;
  const q = (document.getElementById('cepatCari')?.value || '').toLowerCase();
  let html = '<div class="table-wrap"><table><thead><tr><th></th><th>Nama</th><th>Kurang</th></tr></thead><tbody>';
  let shown = 0;
  (lastStudents || []).forEach(function(st) {
    if (q && st.nama.toLowerCase().indexOf(q) === -1) return;
    shown++;
    const checked = cepatSelected.has(st.nama) ? ' checked' : '';
    html += '<tr><td><input type="checkbox" class="cepat-check" data-nama="' +
      escapeHtml(st.nama) + '"' + checked + '></td><td>' + escapeHtml(st.nama) +
      '</td><td>' + (st.kurang > 0 ? rupiah(st.kurang) : '<span class="status-pill pill-green">Lunas</span>') +
      '</td></tr>';
  });
  html += '</tbody></table></div>';
  container.innerHTML = shown ? html : '<p class="muted">Tidak ada siswa cocok.</p>';
  updateCepatRingkasan();
}

function updateCepatRingkasan() {
  const el = document.getElementById('cepatRingkasan');
  if (!el) return;
  const jumlah = Number(document.getElementById('cepatJumlah')?.value) || 0;
  const n = cepatSelected.size;
  el.textContent = n
    ? n + ' siswa dipilih × ' + rupiah(jumlah) + ' = ' + rupiah(n * jumlah)
    : 'Belum ada siswa dipilih.';
}

async function submitCepat() {
  if (mutationInFlight) return;
  const tanggal = document.getElementById('cepatTanggal').value;
  const jumlah = Number(document.getElementById('cepatJumlah').value);
  const keterangan = document.getElementById('cepatKet').value.trim();
  const names = Array.from(cepatSelected);
  if (!names.length) { showMsg('cepatMsg', 'Pilih minimal satu siswa dulu.', false); return; }
  if (!tanggal || !Number.isInteger(jumlah) || jumlah <= 0) {
    showMsg('cepatMsg', 'Tanggal dan jumlah rupiah bulat lebih dari 0 wajib diisi.', false);
    return;
  }
  const confirmed = window.confirm(
    'Simpan pembayaran ' + names.length + ' siswa × ' + rupiah(jumlah) +
    ' = ' + rupiah(names.length * jumlah) + ' tanggal ' + tanggal + '?'
  );
  if (!confirmed) return;

  setMutationBusy(true, 'submitCepatBtn');
  const hasil = [];
  let ok = 0;
  try {
    for (const nama of names) {
      const fingerprint = JSON.stringify({ nama, tanggal, jumlah, keterangan });
      const requestId = getOrCreateRequestId('cepat-' + nama, fingerprint);
      try {
        await apiPost('addPayment', { pin: PIN, nama, tanggal, jumlah, keterangan, requestId });
        clearPendingRequest('cepat-' + nama);
        cepatSelected.delete(nama);
        ok++;
        hasil.push('✓ ' + nama);
      } catch (error) {
        if (!shouldKeepPendingRequest(error)) clearPendingRequest('cepat-' + nama);
        hasil.push('✗ ' + nama + ' — ' + error.message);
      }
      const out = document.getElementById('cepatHasil');
      if (out) out.textContent = hasil.join('\n');
    }
    await refreshAfterSave('cepatMsg',
      ok + ' dari ' + names.length + ' pembayaran berhasil dicatat.');
  } finally {
    setMutationBusy(false);
    renderCepatList();
  }
}
