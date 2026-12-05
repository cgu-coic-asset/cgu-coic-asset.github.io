/**
 * 異常案件規則（純邏輯，前後端共用）。
 * Admin 登記（遺失、損壞、標籤不符等）→ 資產自動停借；Super 確認處理結果後結案，解除停借（報廢則改報廢）。
 */

var CASE_TYPES = ['遺失', '損壞', '標籤不符', '數量短少', '其他'];
var CASE_RESULTS = ['找到／確認無誤', '已修復', '已賠償', '報廢', '其他'];
var CASE_OPEN = '處理中';
var CASE_CLOSED = '已結案';
/** 處理方式選「送學院會議裁定」時的狀態（仍算未結案）。 */
var CASE_DECIDING = '待裁定';
var CASE_SOURCES = ['盤點', '借還', '現場'];

/** 下一個案件編號：A＋日期（yyyyMMdd）＋「-」＋兩位序號。 */
function nextCaseId(existingIds, dateText) {
  const prefix = 'A' + dateText + '-';
  let max = 0;
  (existingIds || []).forEach(function (id) {
    const s = String(id || '');
    if (s.indexOf(prefix) !== 0) return;
    const n = parseInt(s.slice(prefix.length), 10);
    if (n > max) max = n;
  });
  return prefix + ('00' + (max + 1)).slice(-2);
}

/** 處理中、待裁定都算未結案。 */
function isCaseOpen(row) {
  return (row['狀態'] || CASE_OPEN) !== CASE_CLOSED;
}

// ----- 處理方式（M2-17，17 號 Q8）-----

var CASE_METHOD_REPLACE = '賠償同規格品';
var CASE_METHOD_COLLEGE = '送學院會議裁定';
var CASE_METHOD_UNIV = '送校裁定';
var CASE_METHODS = [CASE_METHOD_REPLACE, CASE_METHOD_COLLEGE, CASE_METHOD_UNIV];
/** 需要決定處理方式的異常類型（標籤不符等不需要）。 */
var CASE_DAMAGE_TYPES = ['遺失', '損壞', '數量短少'];
var CASE_LEVEL_MAJOR = '主要設備';
var CASE_LEVEL_MINOR = '耗材附件';

/** 預設處理方式：主要設備送校裁定、耗材附件賠同規格品；不需要處理方式的類型回傳空白。 */
function defaultCaseMethod(caseType, level) {
  if (CASE_DAMAGE_TYPES.indexOf(caseType) === -1) return '';
  return level === CASE_LEVEL_MAJOR ? CASE_METHOD_UNIV : CASE_METHOD_REPLACE;
}

/** 處理方式對應的狀態。 */
function caseStatusFor(method) {
  return method === CASE_METHOD_COLLEGE ? CASE_DECIDING : CASE_OPEN;
}

/**
 * 結案檢查（只有 Super 結案）。c：案件（已套上這次填的欄位）；attachCount：附件數。
 * 賠償同規格品要寫收到的品名規格；學院會議要會議日期、裁定結果與會議紀錄；送校要文號、裁定結果與核示文件。
 */
function caseCloseErrors(c, result, attachCount) {
  const errors = [];
  if (CASE_RESULTS.indexOf(result) === -1) errors.push('請選擇處理結果');
  const m = c['處理方式'];
  const has = function (k) { return !!String(c[k] || '').trim(); };
  if (m === CASE_METHOD_REPLACE && !has('收到品名規格')) errors.push('請填收到的賠償品名規格');
  if (m === CASE_METHOD_COLLEGE) {
    if (!has('會議日期')) errors.push('請填會議日期');
    if (!has('裁定結果')) errors.push('請填裁定結果');
    if (!(attachCount > 0)) errors.push('請上傳會議紀錄');
  }
  if (m === CASE_METHOD_UNIV) {
    if (!has('文號')) errors.push('請填核示文號');
    if (!has('裁定結果')) errors.push('請填裁定結果');
    if (!(attachCount > 0)) errors.push('請上傳核示文件');
  }
  return errors;
}

/** 案件來源是借還時，來源編號（明細編號 <單號>-NN）對應的借用單號。 */
function caseLoanId(c) {
  return c['來源'] === '借還' ? String(c['來源編號'] || '').replace(/-\d+$/, '') : '';
}

/**
 * 登記異常後資產該變成的狀態：在庫→停借；借出保持借出（歸還時再處理）；已停借不變。
 * 回傳 null 表示不改；報廢的資產不能登記（呼叫端先擋）。
 */
function statusAfterCaseOpen(currentStatus) {
  const st = !currentStatus || currentStatus === '可借' ? '在庫' : currentStatus;
  return st === '在庫' ? '停借' : null;
}

/**
 * 結案後資產該變成的狀態：結果報廢→報廢；否則該件沒有其他處理中案件且目前停借→在庫。
 * 回傳 null 表示不改。
 */
function statusAfterCaseClose(result, currentStatus, otherOpenCount) {
  if (result === '報廢') return currentStatus === '報廢' ? null : '報廢';
  if ((otherOpenCount || 0) > 0) return null;
  return currentStatus === '停借' ? '在庫' : null;
}

/**
 * 永久刪除案件（測試案件）後資產該變成的狀態，等於當作這個案件沒發生過：
 * 未結案→同一般結案（沒有其他處理中案件且停借→在庫）；結案結果報廢→報廢改回在庫（只有案件會把資產改報廢）；其他不改。
 */
function statusAfterCasePurge(c, currentStatus, otherOpenCount) {
  if (isCaseOpen(c)) return statusAfterCaseClose('', currentStatus, otherOpenCount);
  if (c['處理結果'] === '報廢' && currentStatus === '報廢') return (otherOpenCount || 0) > 0 ? '停借' : '在庫';
  return null;
}

/** 每件資產處理中的案件數：{ 類型:鍵: n }。 */
function openCaseCounts(caseRows) {
  const out = {};
  (caseRows || []).forEach(function (c) {
    if (!isCaseOpen(c)) return;
    const k = c['類型'] + ':' + c['資產鍵'];
    out[k] = (out[k] || 0) + 1;
  });
  return out;
}

if (typeof module !== 'undefined') {
  module.exports = {
    CASE_DECIDING, CASE_METHOD_REPLACE, CASE_METHOD_COLLEGE, CASE_METHOD_UNIV, CASE_METHODS, CASE_DAMAGE_TYPES, CASE_LEVEL_MAJOR, CASE_LEVEL_MINOR,
    defaultCaseMethod, caseStatusFor, caseCloseErrors, caseLoanId,
    CASE_TYPES, CASE_RESULTS, CASE_OPEN, CASE_CLOSED, CASE_SOURCES, nextCaseId, isCaseOpen, statusAfterCaseOpen,
    statusAfterCaseClose, statusAfterCasePurge, openCaseCounts,
  };
}
