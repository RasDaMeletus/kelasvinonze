/*
 * KAS KELAS 12.5 — Google Apps Script Web App (JSON API)
 *
 * Data-integrity rules:
 * - Sheet "Pembayaran" is the source of truth for payments. "History Admin"
 *   is only a mirror and is never used for totals or the admin dashboard.
 * - Every browser submit carries a requestId. Repeating the same requestId
 *   returns the original result instead of appending another row.
 * - All writes (and multi-sheet reads) run under LockService, so two admins
 *   or a double-click cannot interleave appends.
 * - No dashboard/transparency cache: a stale cache made fresh rows look
 *   missing and could be repopulated by a request that started before a
 *   write finished.
 *
 * Required one-time setup before deploying this version:
 * Apps Script editor > Project Settings > Script Properties > add
 * ADMIN_PIN with a NEW PIN. Do not put the PIN in this file or in GitHub;
 * the old PIN was committed to a public repository and must be rotated.
 */

const SHEET_SISWA = 'Siswa';
const SHEET_PEMBAYARAN = 'Pembayaran';
const SHEET_PENGELUARAN = 'Pengeluaran';
const SHEET_PENGATURAN = 'Pengaturan';
const SHEET_HISTORY_ADMIN = 'History Admin';
const TIME_ZONE = 'Asia/Jakarta';

const DEFAULT_STUDENTS = [
  'Alisa Vernanda Pramesti', 'Annisa Rizki Sakinah', 'Aqila Misk Maulida',
  'Arba Maulanal Kirom', 'Asyfa Hesti Azahra', 'Aydin Tsany Ramada',
  'Azareel Yanna Direndra', 'Danendra Farraz Afandi', 'Davina Almira',
  'Devan Ahmad Rahmadi', 'Farras Syafiq Azri Mahardika',
  'Farrel Andhika Ferdian', 'Gayatri Putri Cahyani', 'Hadyan Aulia Akbar',
  'Hafiz Habiburrahman', 'Kamilah Khanza Kurniaputri',
  'Kayyisah Adhwa Rashanah', 'Keisya Ananda', 'Khalisa Kirani',
  'Luqiya Ramizah Alya', 'Muhammad Yusuf Rasyadan',
  'Nafeeza Aulia Prihartono', 'Najla Aqmarina Wardoyo',
  'Palguna Satriya Abyasa', 'Rafindra Fabian Araya',
  'Rahmania Najma Fadhilah', 'Razha Khazan Al Mahendra',
  'Rihana Putri Yasmin', 'Rizki Ferdiansyah', 'Shabirah Zahrah',
  'Suhaila Saliha', 'Syafira Apriliani', 'Valya Devina Anshari',
  'Yasmin Nur Shabrina', 'Yuuki Aisyah Al Arifi', 'Zarra Alifa Kinanti'
];

const ALLOWED_GET_ACTIONS = [
  'getStudentList', 'getStudentStatus', 'getTransparencyData',
  'getTransparencyDashboard'
];
const ALLOWED_POST_ACTIONS = [
  'login', 'getAdminDashboard', 'addPayment', 'addExpense',
  'updateSettings', 'addStudent', 'auditData',
  'deletePayment', 'deleteExpense', 'deleteAllDuplicates'
];

function doGet(e) {
  try {
    const action = e && e.parameter && e.parameter.action;
    if (!action) throw apiError_('Parameter action wajib diisi.', 'BAD_REQUEST');
    if (ALLOWED_GET_ACTIONS.indexOf(action) === -1) {
      throw apiError_('Action tidak dikenali: ' + action, 'BAD_REQUEST');
    }

    let data;
    switch (action) {
      case 'getStudentList':
        data = getStudentList();
        break;
      case 'getStudentStatus':
        data = getStudentStatus(e.parameter.nama);
        break;
      case 'getTransparencyData':
        data = getTransparencyData();
        break;
      case 'getTransparencyDashboard':
        data = getTransparencyDashboard();
        break;
    }
    return jsonResponse_({ success: true, data: data });
  } catch (err) {
    return jsonResponse_({
      success: false,
      error: err && err.message ? err.message : String(err),
      code: err && err.code ? err.code : 'SERVER_ERROR'
    });
  }
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      throw apiError_('Body request kosong.', 'BAD_REQUEST');
    }
    const body = JSON.parse(e.postData.contents);
    const action = body && body.action;
    if (ALLOWED_POST_ACTIONS.indexOf(action) === -1) {
      throw apiError_('Action tidak dikenali: ' + action, 'BAD_REQUEST');
    }

    let data;
    switch (action) {
      case 'login':
      case 'getAdminDashboard':
        data = getAdminDashboard(body.pin);
        break;
      case 'addPayment':
        data = addPayment(body);
        break;
      case 'addExpense':
        data = addExpense(body);
        break;
      case 'updateSettings':
        data = updateSettings(body);
        break;
      case 'addStudent':
        data = addStudent(body);
        break;
      case 'auditData':
        data = auditData(body.pin);
        break;
      case 'deletePayment':
        data = deletePayment(body);
        break;
      case 'deleteExpense':
        data = deleteExpense(body);
        break;
      case 'deleteAllDuplicates':
        data = deleteAllDuplicates(body);
        break;
    }
    return jsonResponse_({ success: true, data: data });
  } catch (err) {
    return jsonResponse_({
      success: false,
      error: err && err.message ? err.message : String(err),
      code: err && err.code ? err.code : 'SERVER_ERROR'
    });
  }
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function apiError_(message, code) {
  const err = new Error(message);
  err.code = code || 'SERVER_ERROR';
  return err;
}

function getSS_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw apiError_('Spreadsheet aktif tidak ditemukan.', 'CONFIG_ERROR');
  return ss;
}

function getSheet_(name, required) {
  const sheet = getSS_().getSheetByName(name);
  if (!sheet && required) {
    throw apiError_('Sheet "' + name + '" belum tersedia.', 'CONFIG_ERROR');
  }
  return sheet;
}

function withScriptLock_(fn, timeoutMs) {
  const lock = LockService.getScriptLock();
  const acquired = lock.tryLock(timeoutMs || 30000);
  if (!acquired) {
    throw apiError_(
      'Sistem sedang menyimpan data lain. Tunggu beberapa detik lalu coba lagi dengan tombol yang sama.',
      'BUSY'
    );
  }
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function checkAdminPin_(pin) {
  const configuredPin = PropertiesService.getScriptProperties().getProperty('ADMIN_PIN');
  if (!configuredPin) {
    throw apiError_(
      'ADMIN_PIN belum diatur di Script Properties. Atur PIN baru sebelum memakai panel admin.',
      'CONFIG_ERROR'
    );
  }
  return String(pin == null ? '' : pin) === String(configuredPin);
}

function requireAdmin_(pin) {
  if (!checkAdminPin_(pin)) throw apiError_('PIN salah.', 'UNAUTHORIZED');
}

function normalizeName_(value) {
  return String(value == null ? '' : value)
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function cleanText_(value, maxLength) {
  return String(value == null ? '' : value)
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, maxLength || 200);
}

function parseAmount_(value, fieldName) {
  let amount;
  if (typeof value === 'number') {
    amount = value;
  } else {
    let text = String(value == null ? '' : value).trim().replace(/^rp\s*/i, '');
    // Accept Indonesian formatting such as 5.000 or 5.000,00 without
    // silently turning "5.000" into 5.
    if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(text)) {
      text = text.replace(/\./g, '').replace(',', '.');
    } else {
      text = text.replace(/\s/g, '').replace(',', '.');
    }
    amount = Number(text);
  }

  if (!isFinite(amount) || amount <= 0) {
    throw apiError_((fieldName || 'Jumlah') + ' harus lebih dari 0.', 'VALIDATION_ERROR');
  }
  if (Math.round(amount) !== amount) {
    throw apiError_((fieldName || 'Jumlah') + ' harus berupa rupiah bulat.', 'VALIDATION_ERROR');
  }
  if (amount > 1000000000) {
    throw apiError_((fieldName || 'Jumlah') + ' terlalu besar.', 'VALIDATION_ERROR');
  }
  return amount;
}

function amountOrZero_(value) {
  const amount = Number(value);
  return isFinite(amount) ? amount : 0;
}

function parseDateInput_(value, fieldName) {
  const text = String(value == null ? '' : value).trim();
  if (!text) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw apiError_((fieldName || 'Tanggal') + ' harus berformat YYYY-MM-DD.', 'VALIDATION_ERROR');
  }
  const parsed = Utilities.parseDate(text, TIME_ZONE, 'yyyy-MM-dd');
  if (!parsed || formatISO_(parsed) !== text) {
    throw apiError_((fieldName || 'Tanggal') + ' tidak valid.', 'VALIDATION_ERROR');
  }
  // Noon in Jakarta prevents a timezone conversion from moving the
  // transaction to the previous/next calendar day.
  return new Date(parsed.getTime() + 12 * 60 * 60 * 1000);
}

function dateValue_(value) {
  if (value instanceof Date) {
    return isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === 'number' && isFinite(value)) {
    const fromNumber = new Date(value);
    return isNaN(fromNumber.getTime()) ? null : fromNumber;
  }
  const text = String(value == null ? '' : value).trim();
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    try {
      return parseDateInput_(text, 'Tanggal');
    } catch (err) {
      return null;
    }
  }
  const parsed = new Date(text);
  return isNaN(parsed.getTime()) ? null : parsed;
}

function formatISO_(date) {
  const valid = dateValue_(date);
  if (!valid) return '';
  return Utilities.formatDate(valid, TIME_ZONE, 'yyyy-MM-dd');
}

function formatTanggalID_(date) {
  const valid = dateValue_(date);
  if (!valid) return 'Tanggal tidak valid';
  const bulan = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  const parts = Utilities.formatDate(valid, TIME_ZONE, 'd M yyyy').split(' ');
  return parts[0] + ' ' + bulan[Number(parts[1]) - 1] + ' ' + parts[2];
}

function requestId_(value) {
  const id = String(value == null ? '' : value).trim();
  if (!id) return Utilities.getUuid();
  if (!/^[A-Za-z0-9._:-]{8,100}$/.test(id)) {
    throw apiError_('Request ID tidak valid.', 'VALIDATION_ERROR');
  }
  return id;
}

function sheetValues_(sheet) {
  if (!sheet || sheet.getLastRow() === 0 || sheet.getLastColumn() === 0) return [];
  return sheet.getDataRange().getValues();
}

function ensureHeader_(sheet, headers) {
  if (!sheet) return;
  const current = sheet.getRange(1, 1, 1, headers.length).getValues()[0];
  const next = current.slice();
  let changed = false;
  headers.forEach(function(header, index) {
    if (!String(next[index] == null ? '' : next[index]).trim()) {
      next[index] = header;
      changed = true;
    }
  });
  if (changed) {
    sheet.getRange(1, 1, 1, headers.length).setValues([next]).setFontWeight('bold');
  }
}

function ensureSheet_(name, headers) {
  const ss = getSS_();
  let sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);
  ensureHeader_(sheet, headers);
  return sheet;
}

function ensureSchema_() {
  const siswa = ensureSheet_(SHEET_SISWA, ['No', 'Nama']);
  if (siswa.getLastRow() <= 1 && getStudentListFromSheet_(siswa).length === 0) {
    siswa.getRange(2, 1, DEFAULT_STUDENTS.length, 2)
      .setValues(DEFAULT_STUDENTS.map(function(name, index) { return [index + 1, name]; }));
    siswa.setColumnWidths(1, 1, 50);
    siswa.setColumnWidths(2, 1, 250);
  }

  return {
    siswa: siswa,
    pembayaran: ensureSheet_(SHEET_PEMBAYARAN, [
      'Timestamp', 'Nama', 'Tanggal Bayar', 'Jumlah (Rp)', 'Keterangan', 'Request ID'
    ]),
    pengeluaran: ensureSheet_(SHEET_PENGELUARAN, [
      'Timestamp', 'Tanggal', 'Deskripsi', 'Jumlah (Rp)', 'Request ID'
    ]),
    pengaturan: ensureSheet_(SHEET_PENGATURAN, ['Key', 'Value']),
    history: ensureSheet_(SHEET_HISTORY_ADMIN, [
      'Timestamp', 'Tanggal', 'Nama', 'Jumlah (Rp)', 'Keterangan', 'Status', 'Request ID'
    ])
  };
}

function setupSheets() {
  return withScriptLock_(function() {
    const sheets = ensureSchema_();
    const settings = readSettings_(sheets.pengaturan);
    if (!settings.NamaKelas) setSetting_(sheets.pengaturan, 'NamaKelas', 'Kas Kelas 12.5');
    if (!settings.TanggalMulai) setSetting_(sheets.pengaturan, 'TanggalMulai', formatISO_(new Date()));
    if (settings.IuranMingguan == null || settings.IuranMingguan === '') {
      setSetting_(sheets.pengaturan, 'IuranMingguan', 5000);
    }
    if (settings.SaldoAwal == null || settings.SaldoAwal === '') {
      setSetting_(sheets.pengaturan, 'SaldoAwal', 0);
    }
    SpreadsheetApp.flush();
    return 'Setup selesai.';
  });
}

function readSettings_(sheet) {
  const rows = sheetValues_(sheet || getSheet_(SHEET_PENGATURAN, true));
  const settings = {};
  for (let i = 1; i < rows.length; i++) {
    const key = String(rows[i][0] == null ? '' : rows[i][0]).trim();
    if (key && !(key in settings)) settings[key] = rows[i][1];
  }
  return settings;
}

function setSetting_(sheet, key, value) {
  const rows = sheetValues_(sheet);
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0] == null ? '' : rows[i][0]).trim() === key) {
      sheet.getRange(i + 1, 2).setValue(value);
      return i + 1;
    }
  }
  return appendRecord_(sheet, [key, value]);
}

function getStudentListFromSheet_(sheet) {
  const rows = sheetValues_(sheet);
  const names = [];
  const seen = {};
  for (let i = 1; i < rows.length; i++) {
    const name = cleanText_(rows[i][1], 120);
    const key = normalizeName_(name);
    if (!name || seen[key]) continue;
    seen[key] = true;
    names.push(name);
  }
  return names;
}

function getStudentList() {
  return getStudentListFromSheet_(getSheet_(SHEET_SISWA, true));
}

function studentMap_(students) {
  const map = {};
  students.forEach(function(name) {
    map[normalizeName_(name)] = name;
  });
  return map;
}

function readPayments_(sheet, studentsByKey) {
  const rows = sheetValues_(sheet);
  const records = [];
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const hasData = row.some(function(cell) {
      return String(cell == null ? '' : cell).trim() !== '';
    });
    if (!hasData) continue;

    const timestamp = dateValue_(row[0]);
    const paymentDate = dateValue_(row[2]) || timestamp;
    const rawName = cleanText_(row[1], 120);
    const canonicalName = studentsByKey[normalizeName_(rawName)] || rawName;
    const amount = amountOrZero_(row[3]);
    records.push({
      rowNumber: i + 1,
      timestamp: timestamp,
      timestampRaw: timestamp ? timestamp.getTime() : 0,
      date: paymentDate,
      dateRaw: paymentDate ? paymentDate.getTime() : 0,
      dateISO: paymentDate ? formatISO_(paymentDate) : '',
      nama: canonicalName,
      namaAsli: rawName,
      knownStudent: !!studentsByKey[normalizeName_(rawName)],
      jumlah: amount,
      keterangan: cleanText_(row[4], 200),
      requestId: String(row[5] == null ? '' : row[5]).trim(),
      valid: !!rawName && amount > 0 && !!paymentDate
    });
  }
  return records;
}

function readExpenses_(sheet) {
  const rows = sheetValues_(sheet);
  const records = [];
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const hasData = row.some(function(cell) {
      return String(cell == null ? '' : cell).trim() !== '';
    });
    if (!hasData) continue;

    const timestamp = dateValue_(row[0]);
    const expenseDate = dateValue_(row[1]) || timestamp;
    const amount = amountOrZero_(row[3]);
    records.push({
      rowNumber: i + 1,
      timestamp: timestamp,
      timestampRaw: timestamp ? timestamp.getTime() : 0,
      date: expenseDate,
      dateRaw: expenseDate ? expenseDate.getTime() : 0,
      dateISO: expenseDate ? formatISO_(expenseDate) : '',
      deskripsi: cleanText_(row[2], 200),
      jumlah: amount,
      requestId: String(row[4] == null ? '' : row[4]).trim(),
      valid: !!cleanText_(row[2], 200) && amount > 0 && !!expenseDate
    });
  }
  return records;
}

function readHistory_(sheet) {
  const rows = sheetValues_(sheet);
  const records = [];
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const hasData = row.some(function(cell) {
      return String(cell == null ? '' : cell).trim() !== '';
    });
    if (!hasData) continue;
    const timestamp = dateValue_(row[0]);
    const paymentDate = dateValue_(row[1]) || timestamp;
    records.push({
      rowNumber: i + 1,
      timestamp: timestamp,
      timestampRaw: timestamp ? timestamp.getTime() : 0,
      date: paymentDate,
      dateRaw: paymentDate ? paymentDate.getTime() : 0,
      dateISO: paymentDate ? formatISO_(paymentDate) : '',
      nama: cleanText_(row[2], 120),
      jumlah: amountOrZero_(row[3]),
      keterangan: cleanText_(row[4], 200),
      status: cleanText_(row[5], 50) || 'Berhasil',
      requestId: String(row[6] == null ? '' : row[6]).trim()
    });
  }
  return records;
}

function readSnapshot_() {
  const settings = readSettings_();
  const students = getStudentList();
  const studentsByKey = studentMap_(students);
  const payments = readPayments_(getSheet_(SHEET_PEMBAYARAN, true), studentsByKey);
  const expenses = readExpenses_(getSheet_(SHEET_PENGELUARAN, true));
  return {
    settings: settings,
    students: students,
    studentsByKey: studentsByKey,
    payments: payments,
    expenses: expenses
  };
}

function weeksElapsed_(settings) {
  const start = dateValue_(settings.TanggalMulai);
  if (!start) return 0;
  const startDay = parseDateInput_(formatISO_(start), 'Tanggal mulai');
  const todayDay = parseDateInput_(formatISO_(new Date()), 'Hari ini');
  if (!startDay || !todayDay || todayDay < startDay) return 0;
  return Math.floor((todayDay.getTime() - startDay.getTime()) / (7 * 24 * 60 * 60 * 1000)) + 1;
}

function studentStatuses_(snapshot) {
  const weeklyFee = amountOrZero_(snapshot.settings.IuranMingguan);
  const weeks = weeksElapsed_(snapshot.settings);
  const totalDue = weeks * weeklyFee;
  const paidByKey = {};

  snapshot.payments.forEach(function(payment) {
    if (!payment.knownStudent || payment.jumlah <= 0) return;
    const key = normalizeName_(payment.nama);
    paidByKey[key] = (paidByKey[key] || 0) + payment.jumlah;
  });

  return snapshot.students.map(function(name) {
    const totalPaid = paidByKey[normalizeName_(name)] || 0;
    const kurang = totalDue - totalPaid;
    return {
      nama: name,
      totalPaid: totalPaid,
      totalDue: totalDue,
      kurang: kurang,
      lunas: kurang <= 0
    };
  });
}

function getStudentStatus(nama) {
  if (!cleanText_(nama, 120)) throw apiError_('Nama wajib diisi.', 'VALIDATION_ERROR');
  return withScriptLock_(function() {
    const snapshot = readSnapshot_();
    const canonicalName = snapshot.studentsByKey[normalizeName_(nama)];
    if (!canonicalName) throw apiError_('Nama siswa tidak ditemukan.', 'NOT_FOUND');

    const weeklyFee = amountOrZero_(snapshot.settings.IuranMingguan);
    const weeks = weeksElapsed_(snapshot.settings);
    const totalDue = weeks * weeklyFee;
    const history = snapshot.payments
      .filter(function(payment) {
        return payment.knownStudent && normalizeName_(payment.nama) === normalizeName_(canonicalName);
      })
      .sort(function(a, b) {
        return (b.dateRaw - a.dateRaw) ||
          (b.timestampRaw - a.timestampRaw) ||
          (b.rowNumber - a.rowNumber);
      });

    const totalPaid = history.reduce(function(sum, payment) {
      return sum + Math.max(0, payment.jumlah);
    }, 0);
    const kurang = totalDue - totalPaid;

    return {
      nama: canonicalName,
      weeklyFee: weeklyFee,
      weeksElapsed: weeks,
      totalDue: totalDue,
      totalPaid: totalPaid,
      kurang: kurang,
      lunas: kurang <= 0,
      history: history.map(function(payment) {
        return {
          tanggal: formatTanggalID_(payment.date),
          tanggalRaw: payment.dateRaw,
          jumlah: payment.jumlah,
          keterangan: payment.keterangan
        };
      })
    };
  }, 10000);
}

function getAdminDashboard(pin) {
  requireAdmin_(pin);
  return withScriptLock_(function() {
    const snapshot = readSnapshot_();
    const statuses = studentStatuses_(snapshot);
    const totalTerkumpul = snapshot.payments.reduce(function(sum, payment) {
      return sum + Math.max(0, payment.jumlah);
    }, 0);
    const totalPengeluaran = snapshot.expenses.reduce(function(sum, expense) {
      return sum + Math.max(0, expense.jumlah);
    }, 0);
    const saldoAwal = amountOrZero_(snapshot.settings.SaldoAwal);
    const startDate = dateValue_(snapshot.settings.TanggalMulai);

    const recentPayments = snapshot.payments.slice()
      .sort(function(a, b) {
        return (b.timestampRaw - a.timestampRaw) ||
          (b.dateRaw - a.dateRaw) ||
          (b.rowNumber - a.rowNumber);
      })
      .slice(0, 15)
      .map(function(payment) {
        return {
          rowNumber: payment.rowNumber,
          tanggal: formatTanggalID_(payment.date),
          tanggalISO: payment.dateISO,
          nama: payment.nama,
          jumlah: payment.jumlah,
          keterangan: payment.keterangan,
          status: payment.valid ? 'Berhasil' : 'Perlu dicek'
        };
      });

    const recentExpenses = snapshot.expenses.slice()
      .sort(function(a, b) {
        return (b.timestampRaw - a.timestampRaw) ||
          (b.dateRaw - a.dateRaw) ||
          (b.rowNumber - a.rowNumber);
      })
      .slice(0, 15)
      .map(function(expense) {
        return {
          rowNumber: expense.rowNumber,
          tanggal: formatTanggalID_(expense.date),
          tanggalISO: expense.dateISO,
          deskripsi: expense.deskripsi,
          jumlah: expense.jumlah
        };
      });

    const unknownPayments = snapshot.payments.filter(function(payment) {
      return !payment.knownStudent && payment.jumlah > 0;
    });

    return {
      namaKelas: snapshot.settings.NamaKelas || 'Kas Kelas 12.5',
      weeklyFee: amountOrZero_(snapshot.settings.IuranMingguan),
      weeksElapsed: weeksElapsed_(snapshot.settings),
      tanggalMulai: startDate ? formatTanggalID_(startDate) : '-',
      tanggalMulaiISO: startDate ? formatISO_(startDate) : '',
      saldoAwal: saldoAwal,
      saldoSaatIni: saldoAwal + totalTerkumpul - totalPengeluaran,
      totalTerkumpul: totalTerkumpul,
      totalPengeluaran: totalPengeluaran,
      jumlahLunas: statuses.filter(function(s) { return s.lunas; }).length,
      jumlahBelumLunas: statuses.filter(function(s) { return !s.lunas; }).length,
      pembayaranTidakDikenal: unknownPayments.length,
      nominalTidakDikenal: unknownPayments.reduce(function(sum, p) { return sum + p.jumlah; }, 0),
      students: statuses,
      recentPayments: recentPayments,
      recentExpenses: recentExpenses,
      // Automatic duplicate detection on every dashboard load, so the
      // admin panel can warn without the admin running Audit Data first.
      duplicates: detectDuplicates_(snapshot)
    };
  }, 10000);
}

function appendRecord_(sheet, values) {
  const rowNumber = Math.max(2, sheet.getLastRow() + 1);
  sheet.getRange(rowNumber, 1, 1, values.length).setValues([values]);
  return rowNumber;
}

function findByRequestId_(records, id) {
  if (!id) return null;
  for (let i = 0; i < records.length; i++) {
    if (records[i].requestId === id) return records[i];
  }
  return null;
}

function addPayment(body) {
  requireAdmin_(body.pin);
  const rawName = cleanText_(body.nama, 120);
  const amount = parseAmount_(body.jumlah, 'Jumlah pembayaran');
  const paymentDate = parseDateInput_(body.tanggal, 'Tanggal bayar') ||
    parseDateInput_(formatISO_(new Date()), 'Tanggal bayar');
  const keterangan = cleanText_(body.keterangan, 200);
  const id = requestId_(body.requestId);

  return withScriptLock_(function() {
    const sheets = ensureSchema_();
    const students = getStudentListFromSheet_(sheets.siswa);
    const studentsByKey = studentMap_(students);
    const canonicalName = studentsByKey[normalizeName_(rawName)];
    if (!canonicalName) {
      throw apiError_(
        'Nama siswa tidak ada di daftar. Tambahkan siswa dulu agar pembayaran tidak hilang dari status.',
        'VALIDATION_ERROR'
      );
    }

    const payments = readPayments_(sheets.pembayaran, studentsByKey);
    const history = readHistory_(sheets.history);
    const existingPayment = findByRequestId_(payments, id);
    const existingHistory = findByRequestId_(history, id);

    if (existingPayment || existingHistory) {
      // Repair a partial write from the old version: whichever side exists
      // is used to recreate the missing mirror/source row exactly once.
      let paymentRow = existingPayment ? existingPayment.rowNumber : null;
      if (!existingPayment && existingHistory) {
        paymentRow = appendRecord_(sheets.pembayaran, [
          existingHistory.timestamp || new Date(),
          canonicalName,
          existingHistory.date || paymentDate,
          existingHistory.jumlah || amount,
          existingHistory.keterangan || keterangan,
          id
        ]);
      }
      if (existingPayment && !existingHistory) {
        appendRecord_(sheets.history, [
          existingPayment.timestamp || new Date(),
          existingPayment.date || paymentDate,
          existingPayment.nama,
          existingPayment.jumlah,
          existingPayment.keterangan,
          'Berhasil',
          id
        ]);
      }
      SpreadsheetApp.flush();
      return {
        message: 'Pembayaran ' + canonicalName + ' sudah tercatat sebelumnya; tidak diduplikat.',
        duplicate: true,
        requestId: id,
        rowNumber: paymentRow
      };
    }

    const now = new Date();
    const paymentRow = appendRecord_(sheets.pembayaran, [
      now, canonicalName, paymentDate, amount, keterangan, id
    ]);
    appendRecord_(sheets.history, [
      now, paymentDate, canonicalName, amount, keterangan, 'Berhasil', id
    ]);
    SpreadsheetApp.flush();

    return {
      message: 'Pembayaran ' + canonicalName + ' berhasil dicatat.',
      duplicate: false,
      requestId: id,
      rowNumber: paymentRow
    };
  });
}

function addExpense(body) {
  requireAdmin_(body.pin);
  const deskripsi = cleanText_(body.deskripsi, 200);
  if (!deskripsi) throw apiError_('Deskripsi wajib diisi.', 'VALIDATION_ERROR');
  const amount = parseAmount_(body.jumlah, 'Jumlah pengeluaran');
  const expenseDate = parseDateInput_(body.tanggal, 'Tanggal pengeluaran') ||
    parseDateInput_(formatISO_(new Date()), 'Tanggal pengeluaran');
  const id = requestId_(body.requestId);

  return withScriptLock_(function() {
    const sheets = ensureSchema_();
    const existing = findByRequestId_(readExpenses_(sheets.pengeluaran), id);
    if (existing) {
      return {
        message: 'Pengeluaran sudah tercatat sebelumnya; tidak diduplikat.',
        duplicate: true,
        requestId: id,
        rowNumber: existing.rowNumber
      };
    }

    const rowNumber = appendRecord_(sheets.pengeluaran, [
      new Date(), expenseDate, deskripsi, amount, id
    ]);
    SpreadsheetApp.flush();
    return {
      message: 'Pengeluaran berhasil dicatat.',
      duplicate: false,
      requestId: id,
      rowNumber: rowNumber
    };
  });
}

function updateSettings(body) {
  requireAdmin_(body.pin);

  // Validate everything before writing anything, so a bad field cannot
  // leave settings half-updated.
  const updates = [];
  if (body.tanggalMulai) {
    const start = parseDateInput_(body.tanggalMulai, 'Tanggal mulai');
    updates.push(['TanggalMulai', formatISO_(start)]);
  }
  if (body.iuranMingguan !== null && body.iuranMingguan !== undefined && body.iuranMingguan !== '') {
    updates.push(['IuranMingguan', parseAmount_(body.iuranMingguan, 'Iuran mingguan')]);
  }
  if (body.saldoAwal !== null && body.saldoAwal !== undefined && body.saldoAwal !== '') {
    const saldoAwal = Number(body.saldoAwal);
    if (!isFinite(saldoAwal) || Math.round(saldoAwal) !== saldoAwal) {
      throw apiError_('Saldo awal harus berupa rupiah bulat.', 'VALIDATION_ERROR');
    }
    updates.push(['SaldoAwal', saldoAwal]);
  }
  if (!updates.length) throw apiError_('Tidak ada pengaturan yang diubah.', 'VALIDATION_ERROR');

  return withScriptLock_(function() {
    const sheets = ensureSchema_();
    updates.forEach(function(update) {
      setSetting_(sheets.pengaturan, update[0], update[1]);
    });
    SpreadsheetApp.flush();
    return { message: 'Pengaturan disimpan.', duplicate: false };
  });
}

function addStudent(body) {
  requireAdmin_(body.pin);
  const nama = cleanText_(body.nama, 120);
  if (!nama) throw apiError_('Nama wajib diisi.', 'VALIDATION_ERROR');

  return withScriptLock_(function() {
    const sheets = ensureSchema_();
    const students = getStudentListFromSheet_(sheets.siswa);
    const existing = studentMap_(students)[normalizeName_(nama)];
    if (existing) {
      return {
        message: existing + ' sudah ada di daftar; tidak diduplikat.',
        duplicate: true
      };
    }

    const rows = sheetValues_(sheets.siswa);
    let maxNumber = 0;
    for (let i = 1; i < rows.length; i++) {
      maxNumber = Math.max(maxNumber, Number(rows[i][0]) || 0);
    }
    const rowNumber = appendRecord_(sheets.siswa, [maxNumber + 1, nama]);
    SpreadsheetApp.flush();
    return {
      message: nama + ' berhasil ditambahkan.',
      duplicate: false,
      rowNumber: rowNumber
    };
  });
}

function transparencyFromSnapshot_(snapshot) {
  const saldoAwal = amountOrZero_(snapshot.settings.SaldoAwal);
  const transactions = [];

  snapshot.payments.forEach(function(payment) {
    if (!payment.nama && payment.jumlah === 0) return;
    transactions.push({
      date: payment.date,
      tanggalRaw: payment.dateRaw,
      timestampRaw: payment.timestampRaw,
      rowNumber: payment.rowNumber,
      jenis: 'masuk',
      deskripsi: 'Iuran kas — ' + (payment.nama || 'Nama kosong'),
      jumlah: Math.max(0, payment.jumlah)
    });
  });

  snapshot.expenses.forEach(function(expense) {
    if (!expense.deskripsi && expense.jumlah === 0) return;
    transactions.push({
      date: expense.date,
      tanggalRaw: expense.dateRaw,
      timestampRaw: expense.timestampRaw,
      rowNumber: expense.rowNumber,
      jenis: 'keluar',
      deskripsi: expense.deskripsi || 'Pengeluaran tanpa deskripsi',
      jumlah: Math.max(0, expense.jumlah)
    });
  });

  transactions.sort(function(a, b) {
    const aValid = a.tanggalRaw > 0;
    const bValid = b.tanggalRaw > 0;
    if (aValid !== bValid) return aValid ? -1 : 1;
    return (a.tanggalRaw - b.tanggalRaw) ||
      (a.timestampRaw - b.timestampRaw) ||
      (a.rowNumber - b.rowNumber);
  });

  let saldo = saldoAwal;
  const chronological = transactions.map(function(t) {
    saldo += t.jenis === 'masuk' ? t.jumlah : -t.jumlah;
    return {
      tanggal: formatTanggalID_(t.date),
      tanggalRaw: t.tanggalRaw,
      jenis: t.jenis,
      deskripsi: t.deskripsi,
      jumlah: t.jumlah,
      saldo: saldo
    };
  });
  const newestFirst = chronological.slice().reverse();

  return {
    namaKelas: snapshot.settings.NamaKelas || 'Kas Kelas 12.5',
    saldoAwal: saldoAwal,
    saldoAkhir: saldo,
    totalPemasukan: chronological
      .filter(function(t) { return t.jenis === 'masuk'; })
      .reduce(function(sum, t) { return sum + t.jumlah; }, 0),
    totalPengeluaran: chronological
      .filter(function(t) { return t.jenis === 'keluar'; })
      .reduce(function(sum, t) { return sum + t.jumlah; }, 0),
    transactions: newestFirst,
    pemasukanHistory: newestFirst.filter(function(t) { return t.jenis === 'masuk'; }),
    pengeluaranHistory: newestFirst.filter(function(t) { return t.jenis === 'keluar'; })
  };
}

function getTransparencyData() {
  return withScriptLock_(function() {
    return transparencyFromSnapshot_(readSnapshot_());
  }, 10000);
}

function getTransparencyDashboard() {
  return withScriptLock_(function() {
    const snapshot = readSnapshot_();
    const data = transparencyFromSnapshot_(snapshot);
    const statuses = studentStatuses_(snapshot);
    const chronological = data.transactions.slice().reverse();
    const daily = {};
    const order = [];

    chronological.forEach(function(t) {
      if (!t.tanggalRaw) return;
      if (!daily[t.tanggal]) {
        daily[t.tanggal] = { in: 0, out: 0, saldo: t.saldo };
        order.push(t.tanggal);
      }
      if (t.jenis === 'masuk') daily[t.tanggal].in += t.jumlah;
      else daily[t.tanggal].out += t.jumlah;
      daily[t.tanggal].saldo = t.saldo;
    });

    const recentDays = order.slice(-14);
    return {
      saldo: data.saldoAkhir,
      totalMasuk: data.totalPemasukan,
      totalKeluar: data.totalPengeluaran,
      mingguBerjalan: weeksElapsed_(snapshot.settings),
      lunas: statuses.filter(function(s) { return s.lunas; }).length,
      belumLunas: statuses.filter(function(s) { return !s.lunas; }).length,
      labels: recentDays,
      balance: recentDays.map(function(k) { return daily[k].saldo; }),
      income: recentDays.map(function(k) { return daily[k].in; }),
      expense: recentDays.map(function(k) { return daily[k].out; }),
      transactions: data.transactions,
      pemasukanHistory: data.pemasukanHistory,
      pengeluaranHistory: data.pengeluaranHistory
    };
  }, 10000);
}

function formatTimestamp_(date) {
  const valid = dateValue_(date);
  return valid
    ? Utilities.formatDate(valid, TIME_ZONE, 'yyyy-MM-dd HH:mm:ss')
    : '';
}

// Automatic duplicate detection. Exact-looking rows are candidates for
// manual review only: two identical payments can be legitimate (e.g. a
// student paying the same weekly fee twice on purpose), so detection
// never deletes anything by itself. Rows are sorted oldest first so the
// panel can hint which row to keep.
function detectDuplicates_(snapshot) {
  function groupRows(records, keyFn) {
    const groups = {};
    const order = [];
    records.forEach(function(record) {
      const key = keyFn(record);
      if (!key) return;
      if (!groups[key]) {
        groups[key] = [];
        order.push(key);
      }
      groups[key].push(record);
    });
    return order
      .map(function(key) { return groups[key]; })
      .filter(function(rows) { return rows.length > 1; })
      .map(function(rows) {
        return rows.slice().sort(function(a, b) {
          return (a.timestampRaw - b.timestampRaw) ||
            (a.rowNumber - b.rowNumber);
        });
      })
      .slice(0, 50);
  }

  const paymentGroups = groupRows(snapshot.payments, function(p) {
    if (!p.nama || !p.dateISO || !(p.jumlah > 0)) return '';
    return [
      normalizeName_(p.nama), p.dateISO, p.jumlah,
      normalizeName_(p.keterangan)
    ].join('|');
  }).map(function(rows) {
    return {
      nama: rows[0].nama,
      tanggal: formatTanggalID_(rows[0].date),
      tanggalISO: rows[0].dateISO,
      jumlah: rows[0].jumlah,
      keterangan: rows[0].keterangan,
      count: rows.length,
      rows: rows.map(function(row) {
        return {
          rowNumber: row.rowNumber,
          timestamp: formatTimestamp_(row.timestamp),
          nama: row.nama,
          tanggalISO: row.dateISO,
          jumlah: row.jumlah,
          keterangan: row.keterangan,
          requestId: row.requestId
        };
      })
    };
  });

  const expenseGroups = groupRows(snapshot.expenses, function(e) {
    if (!e.deskripsi || !e.dateISO || !(e.jumlah > 0)) return '';
    return [normalizeName_(e.deskripsi), e.dateISO, e.jumlah].join('|');
  }).map(function(rows) {
    return {
      deskripsi: rows[0].deskripsi,
      tanggal: formatTanggalID_(rows[0].date),
      tanggalISO: rows[0].dateISO,
      jumlah: rows[0].jumlah,
      count: rows.length,
      rows: rows.map(function(row) {
        return {
          rowNumber: row.rowNumber,
          timestamp: formatTimestamp_(row.timestamp),
          deskripsi: row.deskripsi,
          tanggalISO: row.dateISO,
          jumlah: row.jumlah,
          requestId: row.requestId
        };
      })
    };
  });

  function totalRows(groups) {
    return groups.reduce(function(sum, g) { return sum + g.count; }, 0);
  }

  return {
    payments: paymentGroups,
    expenses: expenseGroups,
    totalGroups: paymentGroups.length + expenseGroups.length,
    totalRows: totalRows(paymentGroups) + totalRows(expenseGroups)
  };
}

function deleteRowNumber_(value) {
  const rowNumber = Number(value);
  if (!Number.isInteger(rowNumber) || rowNumber < 2) {
    // Row 1 is the header and must never be deleted.
    throw apiError_('Nomor baris tidak valid.', 'VALIDATION_ERROR');
  }
  return rowNumber;
}

function fingerprintMismatchError_() {
  return apiError_(
    'Data di baris itu sudah berubah (mungkin baris bergeser karena data lain dihapus/ditambah). ' +
    'Tidak ada yang dihapus. Muat ulang dashboard lalu coba lagi.',
    'VALIDATION_ERROR'
  );
}

// Pure fingerprint check, kept separate so it can be unit-tested locally.
// expected: {label, tanggalISO, jumlah, keterangan?} from the client.
// actual: the record currently sitting at that row in the sheet.
function fingerprintMatches_(expected, actual) {
  if (!actual) return false;
  const labelOk =
    normalizeName_(expected.label) === normalizeName_(actual.label) ||
    (actual.labelAlt &&
      normalizeName_(expected.label) === normalizeName_(actual.labelAlt));
  if (!labelOk) return false;
  if (String(expected.tanggalISO || '') !== String(actual.tanggalISO || '')) return false;
  if (Number(expected.jumlah) !== Number(actual.jumlah)) return false;
  if (expected.keterangan !== undefined && expected.keterangan !== null &&
      normalizeName_(expected.keterangan) !== normalizeName_(actual.keterangan)) {
    return false;
  }
  return true;
}

function deletePayment(body) {
  requireAdmin_(body.pin);
  const rowNumber = deleteRowNumber_(body.rowNumber);
  const expected = {
    label: cleanText_(body.nama, 120),
    tanggalISO: String(body.tanggalISO || body.tanggal || '').trim(),
    jumlah: Number(body.jumlah),
    keterangan: body.keterangan === undefined
      ? undefined
      : cleanText_(body.keterangan, 200)
  };
  if (!expected.label || !expected.tanggalISO || !(expected.jumlah > 0)) {
    throw apiError_('Data verifikasi hapus tidak lengkap.', 'VALIDATION_ERROR');
  }

  return withScriptLock_(function() {
    const sheets = ensureSchema_();
    const studentsByKey = studentMap_(getStudentListFromSheet_(sheets.siswa));
    const payments = readPayments_(sheets.pembayaran, studentsByKey);
    const target = payments.filter(function(p) {
      return p.rowNumber === rowNumber;
    })[0];

    if (!fingerprintMatches_(expected, target && {
      label: target.nama,
      labelAlt: target.namaAsli,
      tanggalISO: target.dateISO,
      jumlah: target.jumlah,
      keterangan: target.keterangan
    })) {
      throw fingerprintMismatchError_();
    }

    // Find the History Admin mirror row before deleting anything.
    const history = readHistory_(sheets.history);
    let mirror = null;
    if (target.requestId) {
      mirror = findByRequestId_(history, target.requestId);
    } else {
      mirror = history.filter(function(h) {
        return normalizeName_(h.nama) === normalizeName_(target.nama) &&
          h.dateISO === target.dateISO &&
          h.jumlah === target.jumlah;
      })[0] || null;
    }

    sheets.pembayaran.deleteRow(rowNumber);
    let historyDeleted = false;
    if (mirror && mirror.rowNumber >= 2) {
      sheets.history.deleteRow(mirror.rowNumber);
      historyDeleted = true;
    }
    SpreadsheetApp.flush();

    return {
      message: 'Pembayaran ' + target.nama + ' (' +
        formatTanggalID_(target.date) + ', Rp' +
        target.jumlah.toLocaleString('id-ID') + ') berhasil dihapus.' +
        (historyDeleted ? ' Baris cermin di History Admin juga dihapus.' : ''),
      deletedRow: rowNumber,
      historyDeleted: historyDeleted
    };
  });
}

function deleteExpense(body) {
  requireAdmin_(body.pin);
  const rowNumber = deleteRowNumber_(body.rowNumber);
  const expected = {
    label: cleanText_(body.deskripsi, 200),
    tanggalISO: String(body.tanggalISO || body.tanggal || '').trim(),
    jumlah: Number(body.jumlah)
  };
  if (!expected.label || !expected.tanggalISO || !(expected.jumlah > 0)) {
    throw apiError_('Data verifikasi hapus tidak lengkap.', 'VALIDATION_ERROR');
  }

  return withScriptLock_(function() {
    const sheets = ensureSchema_();
    const expenses = readExpenses_(sheets.pengeluaran);
    const target = expenses.filter(function(e) {
      return e.rowNumber === rowNumber;
    })[0];

    if (!fingerprintMatches_(expected, target && {
      label: target.deskripsi,
      tanggalISO: target.dateISO,
      jumlah: target.jumlah
    })) {
      throw fingerprintMismatchError_();
    }

    sheets.pengeluaran.deleteRow(rowNumber);
    SpreadsheetApp.flush();

    return {
      message: 'Pengeluaran "' + target.deskripsi + '" (' +
        formatTanggalID_(target.date) + ', Rp' +
        target.jumlah.toLocaleString('id-ID') + ') berhasil dihapus.',
      deletedRow: rowNumber
    };
  });
}

function duplicateGroups_(records, keyFn, describeFn) {
  const groups = {};
  records.forEach(function(record) {
    const key = keyFn(record);
    if (!key) return;
    if (!groups[key]) groups[key] = [];
    groups[key].push(record);
  });
  return Object.keys(groups)
    .filter(function(key) { return groups[key].length > 1; })
    .map(function(key) { return describeFn(groups[key]); })
    .slice(0, 50);
}

function auditData(pin) {
  requireAdmin_(pin);
  return withScriptLock_(function() {
    const sheets = ensureSchema_();
    const snapshot = readSnapshot_();
    const history = readHistory_(sheets.history);
    const studentRows = sheetValues_(sheets.siswa).slice(1)
      .map(function(row, index) {
        return { rowNumber: index + 2, nama: cleanText_(row[1], 120) };
      })
      .filter(function(row) { return row.nama; });

    const duplicates = detectDuplicates_(snapshot);
    const paymentTotal = snapshot.payments.reduce(function(sum, p) {
      return sum + Math.max(0, p.jumlah);
    }, 0);
    const historyTotal = history.reduce(function(sum, h) {
      return sum + Math.max(0, h.jumlah);
    }, 0);

    return {
      generatedAt: Utilities.formatDate(new Date(), TIME_ZONE, 'yyyy-MM-dd HH:mm:ss'),
      counts: {
        siswa: snapshot.students.length,
        pembayaran: snapshot.payments.length,
        pengeluaran: snapshot.expenses.length,
        historyAdmin: history.length
      },
      totals: {
        pembayaran: paymentTotal,
        historyAdmin: historyTotal,
        selisihHistory: paymentTotal - historyTotal,
        pengeluaran: snapshot.expenses.reduce(function(sum, e) {
          return sum + Math.max(0, e.jumlah);
        }, 0)
      },
      duplicateStudentNames: duplicateGroups_(
        studentRows,
        function(row) { return normalizeName_(row.nama); },
        function(rows) {
          return {
            nama: rows[0].nama,
            rows: rows.map(function(row) { return row.rowNumber; })
          };
        }
      ),
      duplicatePaymentRequestIds: duplicateGroups_(
        snapshot.payments,
        function(p) { return p.requestId; },
        function(rows) {
          return {
            requestId: rows[0].requestId,
            rows: rows.map(function(row) { return row.rowNumber; })
          };
        }
      ),
      duplicateExpenseRequestIds: duplicateGroups_(
        snapshot.expenses,
        function(e) { return e.requestId; },
        function(rows) {
          return {
            requestId: rows[0].requestId,
            rows: rows.map(function(row) { return row.rowNumber; })
          };
        }
      ),
      // Exact-looking duplicates are candidates for manual review only.
      // Two identical payments can be legitimate, so audit never deletes.
      // Same detection the dashboard runs automatically on every load.
      possibleDuplicatePayments: duplicates.payments.map(function(g) {
        return {
          nama: g.nama,
          tanggal: g.tanggalISO,
          jumlah: g.jumlah,
          keterangan: g.keterangan,
          rows: g.rows.map(function(row) { return row.rowNumber; }),
          timestamps: g.rows.map(function(row) { return row.timestamp; })
        };
      }),
      possibleDuplicateExpenses: duplicates.expenses.map(function(g) {
        return {
          deskripsi: g.deskripsi,
          tanggal: g.tanggalISO,
          jumlah: g.jumlah,
          rows: g.rows.map(function(row) { return row.rowNumber; }),
          timestamps: g.rows.map(function(row) { return row.timestamp; })
        };
      }),
      unknownStudentPayments: snapshot.payments
        .filter(function(p) { return !p.knownStudent; })
        .slice(0, 50)
        .map(function(p) {
          return {
            rowNumber: p.rowNumber,
            nama: p.namaAsli,
            tanggal: p.dateISO,
            jumlah: p.jumlah
          };
        }),
      invalidPayments: snapshot.payments
        .filter(function(p) { return !p.valid; })
        .slice(0, 50)
        .map(function(p) {
          return {
            rowNumber: p.rowNumber,
            nama: p.namaAsli,
            tanggal: p.dateISO,
            jumlah: p.jumlah
          };
        }),
      invalidExpenses: snapshot.expenses
        .filter(function(e) { return !e.valid; })
        .slice(0, 50)
        .map(function(e) {
          return {
            rowNumber: e.rowNumber,
            deskripsi: e.deskripsi,
            tanggal: e.dateISO,
            jumlah: e.jumlah
          };
        })
    };
  }, 10000);
}

function backfillAdminHistory() {
  return withScriptLock_(function() {
    const sheets = ensureSchema_();
    if (readHistory_(sheets.history).length > 0) {
      return 'History sudah memiliki data; tidak ditimpa.';
    }
    const studentsByKey = studentMap_(getStudentListFromSheet_(sheets.siswa));
    const payments = readPayments_(sheets.pembayaran, studentsByKey);
    if (!payments.length) return 'Tidak ada pembayaran lama untuk dipindahkan.';

    const output = payments.map(function(payment) {
      return [
        payment.timestamp || payment.date || new Date(),
        payment.date || payment.timestamp || new Date(),
        payment.nama,
        payment.jumlah,
        payment.keterangan,
        'Berhasil',
        payment.requestId || ''
      ];
    });
    sheets.history
      .getRange(2, 1, output.length, output[0].length)
      .setValues(output);
    SpreadsheetApp.flush();
    return 'History lama dipindahkan: ' + output.length + ' transaksi.';
  });
}

// Automatic duplicate cleanup: for every duplicate group, keep the oldest
// row (earliest timestamp) and delete the rest. Detection is re-run on the
// server under the script lock, so the client cannot nominate rows.
function deleteAllDuplicates(body) {
  requireAdmin_(body.pin);
  return withScriptLock_(function() {
    const sheets = ensureSchema_();
    const snapshot = readSnapshot_();
    const duplicates = detectDuplicates_(snapshot);

    const paymentRowsToDelete = [];
    duplicates.payments.forEach(function(group) {
      group.rows.slice(1).forEach(function(row) {
        paymentRowsToDelete.push(row);
      });
    });
    const expenseRowsToDelete = [];
    duplicates.expenses.forEach(function(group) {
      group.rows.slice(1).forEach(function(row) {
        expenseRowsToDelete.push(row);
      });
    });

    if (!paymentRowsToDelete.length && !expenseRowsToDelete.length) {
      return {
        message: 'Tidak ada duplikat yang perlu dihapus.',
        deletedPayments: 0, deletedExpenses: 0, deletedHistory: 0
      };
    }

    // History mirrors for payments being deleted (one mirror per payment).
    const history = readHistory_(sheets.history);
    const usedHistoryRows = {};
    const historyRowsToDelete = [];
    paymentRowsToDelete.forEach(function(row) {
      let mirror = null;
      if (row.requestId) {
        mirror = history.filter(function(h) {
          return h.requestId === row.requestId && !usedHistoryRows[h.rowNumber];
        })[0] || null;
      }
      if (!mirror) {
        mirror = history.filter(function(h) {
          return !usedHistoryRows[h.rowNumber] &&
            normalizeName_(h.nama) === normalizeName_(row.nama) &&
            h.dateISO === row.tanggalISO && h.jumlah === row.jumlah;
        })[0] || null;
      }
      if (mirror && mirror.rowNumber >= 2) {
        usedHistoryRows[mirror.rowNumber] = true;
        historyRowsToDelete.push(mirror.rowNumber);
      }
    });

    // Delete bottom-up so row numbers do not shift under us.
    function deleteRowsDesc(sheet, rowNumbers) {
      rowNumbers.slice().sort(function(a, b) { return b - a; })
        .forEach(function(rowNumber) {
          if (rowNumber >= 2) sheet.deleteRow(rowNumber);
        });
    }
    deleteRowsDesc(sheets.pembayaran,
      paymentRowsToDelete.map(function(r) { return r.rowNumber; }));
    deleteRowsDesc(sheets.pengeluaran,
      expenseRowsToDelete.map(function(r) { return r.rowNumber; }));
    deleteRowsDesc(sheets.history, historyRowsToDelete);
    SpreadsheetApp.flush();

    return {
      message: 'Duplikat dibersihkan otomatis: ' +
        paymentRowsToDelete.length + ' pembayaran dan ' +
        expenseRowsToDelete.length +
        ' pengeluaran dobel dihapus (baris tertua dipertahankan).',
      deletedPayments: paymentRowsToDelete.length,
      deletedExpenses: expenseRowsToDelete.length,
      deletedHistory: historyRowsToDelete.length,
      groups: duplicates.totalGroups
    };
  });
}
