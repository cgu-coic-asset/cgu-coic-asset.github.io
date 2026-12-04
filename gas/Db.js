/**
 * 試算表讀寫工具。所有值一律以純文字存放（資產編號開頭的 0 不會被吃掉）。
 */

// ---------- 同一次執行內的記憶（每次請求重新開始）----------
// 打開試算表一次約 0.5～1 秒：同一次請求共用。readRows_ 只在唯讀請求記住（MEMO_ROWS_ 由 handleRequest_ 打開），
// 任何寫入都清掉，避免讀到舊資料。
var BOOKS_ = {};
var SHEETS_ = {};
var HEADERS_OK_ = {};
var MEMO_ROWS_ = false;
var ROWS_ = new Map();
var SETTINGS_ = null;

function clearMemo_() {
  ROWS_ = new Map();
  SETTINGS_ = null;
}

function book_(key) {
  if (BOOKS_[key]) return BOOKS_[key];
  const ss = openBook_(key);
  BOOKS_[key] = ss;
  return ss;
}

function openBook_(key) {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('SHEET_' + key);
  if (id) return SpreadsheetApp.openById(id);
  // 之後才新增的試算表（例：系所物品）第一次用到時自動建立，不必重跑 setup()
  const dataFolderId = props.getProperty('FOLDER_DATA');
  if (!SCHEMA[key] || !dataFolderId) throw new AppError('NOT_CONFIGURED', '尚未執行 setup()：找不到 ' + key);
  const ss = ensureSpreadsheet_(props, 'SHEET_' + key, SCHEMA[key].name, DriveApp.getFolderById(dataFolderId), []);
  ensureSheets_(ss, SCHEMA[key].sheets, []);
  return ss;
}

function sheet_(bookKey, name) {
  const memoKey = bookKey + '/' + name;
  if (SHEETS_[memoKey]) return SHEETS_[memoKey];
  const ss = book_(bookKey);
  let sh = ss.getSheetByName(name);
  // 之後才新增的分頁（例：固定資產紀錄）第一次用到時自動建立，不必重跑 setup()
  if (!sh && SCHEMA[bookKey] && SCHEMA[bookKey].sheets[name]) {
    const def = {};
    def[name] = SCHEMA[bookKey].sheets[name];
    ensureSheets_(ss, def, []);
    sh = ss.getSheetByName(name);
  }
  if (!sh) throw new AppError('NOT_CONFIGURED', '找不到分頁 ' + name + '，請重新執行 setup()');
  SHEETS_[memoKey] = sh;
  return sh;
}

function headers_(sh) {
  return sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
}

/** 取得分頁；缺少 Schema 新加的欄位時先補上，否則寫入時會被略過。 */
function schemaSheet_(bookKey, name) {
  const sh = sheet_(bookKey, name);
  const want = SCHEMA[bookKey].sheets[name];
  // 欄位檢查要多讀一次標題列：同一次執行只查一次，查過沒問題的記在快取 6 小時（Schema 改了鍵就會變）
  const cacheKey = 'hdr:' + md5Hex_(bookKey + '/' + name + '/' + want.join('|'));
  if (HEADERS_OK_[cacheKey]) return sh;
  const cache = CacheService.getScriptCache();
  if (!cache.get(cacheKey)) {
    const have = headers_(sh);
    if (want.some(function (h) { return have.indexOf(h) === -1; })) ensureHeaders_(sh, want, []);
    cache.put(cacheKey, '1', 21600);
  }
  HEADERS_OK_[cacheKey] = true;
  return sh;
}

/** 讀整張分頁為物件陣列（以標題列為鍵）；每筆附 _row（試算表列號）。 */
function readRows_(sh) {
  if (MEMO_ROWS_ && ROWS_.has(sh)) return ROWS_.get(sh).map(function (r) { return Object.assign({}, r); });
  const rows = readRowsRaw_(sh);
  if (MEMO_ROWS_) ROWS_.set(sh, rows.map(function (r) { return Object.assign({}, r); }));
  return rows;
}

function readRowsRaw_(sh) {
  const values = sh.getDataRange().getValues();
  if (values.length < 2) return [];
  const headers = values[0].map(String);
  return values.slice(1).map(function (row, i) {
    const o = { _row: i + 2 };
    headers.forEach(function (h, j) { o[h] = row[j] === null ? '' : String(row[j]); });
    return o;
  });
}

/** 找第一筆 field 等於 value 的資料列；找不到回傳 null。 */
function findRow_(sh, field, value, normalize) {
  const norm = normalize || function (v) { return String(v); };
  const target = norm(value);
  const rows = readRows_(sh);
  for (let i = 0; i < rows.length; i++) {
    if (norm(rows[i][field]) === target) return rows[i];
  }
  return null;
}

/** 依標題列把物件寫回指定列。 */
function writeRow_(sh, rowNumber, obj) {
  clearMemo_();
  const headers = headers_(sh);
  sh.getRange(rowNumber, 1, 1, headers.length)
    .setNumberFormat('@')
    .setValues([headers.map(function (h) { return obj[h] === undefined || obj[h] === null ? '' : String(obj[h]); })]);
}

/** 依標題列把物件寫成新的一列；沒給的欄位留空。回傳列號。 */
function appendRow_(sh, obj) {
  const row = sh.getLastRow() + 1;
  if (row > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 100);
  writeRow_(sh, row, obj);
  return row;
}

/** 一次寫多列（同一次 setValues）。回傳第一列的列號。 */
function appendRows_(sh, objs) {
  if (!objs.length) return 0;
  clearMemo_();
  const headers = headers_(sh);
  const start = sh.getLastRow() + 1;
  const needed = start + objs.length - 1;
  if (sh.getMaxRows() < needed) sh.insertRowsAfter(sh.getMaxRows(), needed - sh.getMaxRows() + 100);
  sh.getRange(start, 1, objs.length, headers.length).setNumberFormat('@').setValues(objs.map(function (o) {
    return headers.map(function (h) { return o[h] === undefined || o[h] === null ? '' : String(o[h]); });
  }));
  return start;
}

/**
 * 把符合條件的列改幾個欄位（整欄一次寫回，不逐列寫）。changeFn(row) 回傳要改的 { 欄位: 值 } 或 null。
 * 回傳改到的列（改前的內容）。
 */
function updateRowsWhere_(sh, changeFn) {
  const rows = readRowsRaw_(sh);
  const headers = headers_(sh);
  const touched = [];
  const cols = {};
  rows.forEach(function (r) {
    const ch = changeFn(r);
    if (!ch) return;
    touched.push(Object.assign({}, r));
    Object.keys(ch).forEach(function (k) { if (headers.indexOf(k) !== -1) { cols[k] = true; r[k] = ch[k]; } });
  });
  if (!touched.length) return touched;
  clearMemo_();
  Object.keys(cols).forEach(function (k) {
    sh.getRange(2, headers.indexOf(k) + 1, rows.length, 1).setNumberFormat('@')
      .setValues(rows.map(function (r) { return [r[k] === undefined || r[k] === null ? '' : String(r[k])]; }));
  });
  return touched;
}

/** 刪掉符合條件的列（其餘列整批寫回，不逐列刪）。回傳刪掉的列。 */
function deleteRowsWhere_(sh, predicate) {
  const rows = readRowsRaw_(sh);
  const removed = rows.filter(predicate);
  if (!removed.length) return removed;
  clearMemo_();
  const headers = headers_(sh);
  const kept = rows.filter(function (r) { return !predicate(r); });
  sh.getRange(2, 1, rows.length, headers.length).clearContent();
  if (kept.length) {
    sh.getRange(2, 1, kept.length, headers.length).setNumberFormat('@').setValues(kept.map(function (o) {
      return headers.map(function (h) { return o[h] === undefined || o[h] === null ? '' : String(o[h]); });
    }));
  }
  return removed;
}

/** 去掉內部欄位（_row）後回傳給前端。 */
function publicRow_(row) {
  const o = Object.assign({}, row);
  delete o._row;
  return o;
}

function now_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');
}
