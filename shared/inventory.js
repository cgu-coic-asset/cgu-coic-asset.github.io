/**
 * 盤點規則（純邏輯，前後端共用）：批次編號、範圍說明、照片要求、結果、統計、清單篩選用的狀態。
 * 批次範圍用和資產清單相同的篩選物件（filterAssets 的 f），存成 JSON 在批次的「範圍」欄。
 */

if (typeof module !== 'undefined' && typeof ASSET_TYPES === 'undefined') {
  var ASSET_TYPES = require('./types.js').ASSET_TYPES;
}

var BATCH_ACTIVE = '進行中';
var BATCH_CLOSED = '已結束';
var BATCH_VOID = '作廢'; // 測試或建錯的批次：不算正式盤點，結果與照片保留到 Super 永久刪除

var INV_ONSITE = '現場';
var INV_SELF = '自行';
var RESULT_VALID = '有效';
var RESULT_REJECTED = '退回';
var RESULT_PENDING = '待核可'; // 照片不足：要 Super 核可才算已盤
var RESULT_VOID = '作廢'; // 所屬批次作廢
var RESULT_NEED_PHOTO = '待補照片'; // 先勾選結果、照片之後補（不算已盤）

/** 可選的結果；第一個是正常。保管品多「數量不符」。 */
var INVENTORY_RESULTS = {
  FIXED: ['正常', '位置不符', '損壞', '找不到', '借用中'],
  ITEM: ['正常', '位置不符', '損壞', '找不到', '借用中'],
  CUSTODY: ['正常', '數量不符', '位置不符', '損壞', '找不到'],
};

/** 照片格：固定資產依學校盤點資料表三張；保管品、系所物品一張。 */
var INVENTORY_PHOTO_SLOTS = {
  FIXED: ['全貌', '編號貼紙', '廠牌型號'],
  CUSTODY: ['全貌'],
  ITEM: ['全貌'],
};

/** 盤點這件要拍的照片格；連結固定資產的系所物品視同盤點該固定資產，要三張。 */
function inventoryPhotoSlots(type, row) {
  if (type === 'ITEM' && row && String(row['資產編號'] || '')) return INVENTORY_PHOTO_SLOTS.FIXED;
  return INVENTORY_PHOTO_SLOTS[type];
}

/** 設定「盤點照片」：保管品、系所物品盤點要不要拍照（學校沒要求）；固定資產一律照格數拍。 */
var INV_PHOTO_SETTING = '盤點照片（保管品、系所物品）';

/** 設定值 → 要不要拍；只有「要」才要，空白或其他都是不要。 */
function inventoryPhotoOn(settingText) {
  return String(settingText || '').trim() === '要';
}

/**
 * 這件盤點至少要幾張照片：固定資產與連結固定資產的系所物品照格數；
 * 保管品、系所物品看設定（photoOn === false 時 0 張，照片格仍可選填）。photoOn 省略＝要。
 */
function requiredPhotoCount(type, row, photoOn) {
  const slots = inventoryPhotoSlots(type, row).length;
  if (type === 'FIXED' || (type === 'ITEM' && row && String(row['資產編號'] || ''))) return slots;
  return photoOn === false ? 0 : slots;
}

/** 盤點清單用的篩選鍵（和 filterAssets 共用）；只有這些會存進批次範圍。 */
var SCOPE_FIELDS = ['部門代號', '保管人代號', '經管人', '位置'];

/** 補盤批次最多幾件（範圍直接列資產鍵）。 */
var FOLLOW_UP_MAX = 4000;

/** 只留範圍欄位、去空白；補盤批次的「資產鍵」（陣列）原樣保留（去重複、去空白）。 */
function cleanScope(filters) {
  const out = {};
  SCOPE_FIELDS.forEach(function (k) {
    const v = String((filters || {})[k] || '').trim();
    if (v) out[k] = v;
  });
  const keys = (filters || {})['資產鍵'];
  if (Array.isArray(keys)) {
    const seen = {};
    out['資產鍵'] = keys.map(function (k) { return String(k || '').trim(); })
      .filter(function (k) { if (!k || seen[k]) return false; seen[k] = true; return true; }).slice(0, FOLLOW_UP_MAX);
  }
  return out;
}

/** 範圍的中文說明；managers：[{ email, name }] 用來把經管人 Email 換成姓名。 */
function scopeText(filters, managers) {
  const f = cleanScope(filters);
  const parts = [];
  if (f['部門代號']) parts.push('部門 ' + f['部門代號']);
  if (f['保管人代號']) parts.push('保管人 ' + f['保管人代號']);
  if (f['經管人']) {
    const m = (managers || []).find(function (x) { return x.email === String(f['經管人']).toLowerCase(); });
    parts.push('經管人 ' + (m && m.name ? m.name : f['經管人']));
  }
  if (f['位置']) parts.push('位置 ' + f['位置']);
  if (f['資產鍵']) parts.push('指定 ' + f['資產鍵'].length + ' 件');
  return parts.length ? parts.join('、') : '全部';
}

/** 下一個批次編號：B＋日期（yyyyMMdd）＋「-」＋兩位序號，同一天接續。 */
function nextBatchId(existingIds, dateText) {
  const prefix = 'B' + dateText + '-';
  let max = 0;
  (existingIds || []).forEach(function (id) {
    const s = String(id || '');
    if (s.indexOf(prefix) !== 0) return;
    const n = parseInt(s.slice(prefix.length), 10);
    if (n > max) max = n;
  });
  return prefix + ('00' + (max + 1)).slice(-2);
}

/** 批次是否進行中（截止日只是提醒，不自動結束）。 */
function isBatchActive(batch) {
  return !!batch && (batch['狀態'] || BATCH_ACTIVE) === BATCH_ACTIVE;
}

function isBatchVoid(batch) {
  return !!batch && batch['狀態'] === BATCH_VOID;
}

/** 補盤批次的名稱：原名稱加「（補盤）」，已經是補盤的不重複加。 */
function followUpName(name) {
  const n = String(name || '').trim();
  return /（補盤）$/.test(n) ? n : n + '（補盤）';
}

/**
 * r 是否應取代 cur 成為這件的最新結果：依盤點時間，再依結果編號。
 * 例外：「待補照片」只是佔位，不能蓋掉已盤或待核可；已盤、待核可則不管時間都能取代佔位
 * （手機離線時盤好、晚上傳的，時間可能早於電腦上的標記）。
 */
function isNewerResult(r, cur) {
  if (!cur) return true;
  const full = function (x) { const st = x['狀態'] || RESULT_VALID; return st === RESULT_VALID || st === RESULT_PENDING; };
  if (r['狀態'] === RESULT_NEED_PHOTO && full(cur)) return false;
  if (cur['狀態'] === RESULT_NEED_PHOTO && full(r)) return true;
  return String(r['盤點時間']) > String(cur['盤點時間']) ||
    (String(r['盤點時間']) === String(cur['盤點時間']) && String(r['結果編號']) > String(cur['結果編號']));
}

/** 每件資產在某批次的最新一筆結果：{ 資產鍵: 結果列 }。同一件盤兩次以最後一次為準（見 isNewerResult）。 */
function latestResults(resultRows, batchId) {
  const out = {};
  (resultRows || []).forEach(function (r) {
    if (r['批次編號'] !== batchId) return;
    if (isNewerResult(r, out[r['資產鍵']])) out[r['資產鍵']] = r;
  });
  return out;
}

/** 一件資產在本次批次的狀態：''（未盤；批次作廢的結果也算沒有）、已盤、退回、待核可、待補照片。 */
function inventoryState(result) {
  if (!result) return '';
  const st = result['狀態'] || RESULT_VALID;
  if (st === RESULT_VOID) return '';
  if (st === RESULT_REJECTED) return '退回';
  if (st === RESULT_PENDING) return '待核可';
  if (st === RESULT_NEED_PHOTO) return '待補照片';
  return '已盤';
}

/** 結果是否異常（不是正常）；退回的不算。 */
function isAbnormal(result) {
  return !!result && inventoryState(result) === '已盤' && result['結果'] !== INVENTORY_RESULTS.FIXED[0];
}

/**
 * 清單篩選值 '已盤'、'未盤'、'自行'、'退回'、'異常' 對一件資產是否成立。
 * inScope：這件在批次範圍內（未盤只算範圍內的）。
 */
function matchInventoryFilter(value, result, inScope) {
  const st = inventoryState(result);
  if (value === '已盤') return st === '已盤';
  if (value === '未盤') return inScope && ['已盤', '待核可', '待補照片'].indexOf(st) === -1;
  if (value === '自行') return st === '已盤' && result['方式'] === INV_SELF;
  if (value === '退回') return st === '退回';
  if (value === '待核可') return st === '待核可';
  if (value === '待補照片') return st === '待補照片';
  if (value === '異常') return isAbnormal(result);
  return true;
}

/**
 * 批次進度。scopeKeys：範圍內的資產鍵；results：latestResults()。
 * 回傳 { total, done, self, rejected, abnormal, missing（未盤的鍵，含被退回）, pending（待核可的鍵）, needPhoto（待補照片的鍵）,
 *   extra（範圍外卻盤到的鍵） }。
 */
function batchStats(scopeKeys, results) {
  const scope = {};
  (scopeKeys || []).forEach(function (k) { scope[k] = true; });
  const s = { total: (scopeKeys || []).length, done: 0, self: 0, rejected: 0, abnormal: 0, missing: [], pending: [], needPhoto: [], extra: [] };
  (scopeKeys || []).forEach(function (k) {
    const r = results[k];
    if (inventoryState(r) === '已盤') {
      s.done++;
      if (r['方式'] === INV_SELF) s.self++;
      if (isAbnormal(r)) s.abnormal++;
    } else if (inventoryState(r) === '待核可') {
      s.pending.push(k);
    } else if (inventoryState(r) === '待補照片') {
      s.needPhoto.push(k);
    } else {
      s.missing.push(k);
      if (inventoryState(r) === '退回') s.rejected++;
    }
  });
  Object.keys(results || {}).forEach(function (k) { if (!scope[k] && inventoryState(results[k]) === '已盤') s.extra.push(k); });
  return s;
}

/**
 * 不拍照直接算已盤時（勾選、掃描器快速盤點）的實際數量：保管品找不到記 0，其他照帳面；
 * 「數量不符」要逐件填數量，回傳 null。其他類型回傳 ''。
 */
function quickQuantity(type, row, result) {
  if (type !== 'CUSTODY') return '';
  if (result === '數量不符') return null;
  if (result === '找不到') return '0';
  const n = parseInt((row || {})['帳面數量'], 10);
  return isNaN(n) ? null : String(n);
}

/** 保管品：依實際數量建議結果；數量不是整數回傳 null。 */
function suggestCustodyResult(quantity, bookQuantity) {
  const q = String(quantity).trim();
  if (!/^\d+$/.test(q)) return null;
  const n = parseInt(q, 10);
  if (n === 0) return '找不到';
  return n === parseInt(bookQuantity, 10) ? '正常' : '數量不符';
}

/**
 * 檢查盤點輸入；回傳錯誤訊息或空字串。photoCount：照片張數；photoOn：設定「盤點照片」（見 requiredPhotoCount）。
 * 照片不足時要填 shortReason（拍不到的原因），送出後待 Super 核可；要拍的至少要一張。
 */
function validateInventoryInput(type, row, input) {
  const results = INVENTORY_RESULTS[type];
  if (results.indexOf(input.result) === -1) return '請選擇盤點結果';
  const need = requiredPhotoCount(type, row, input.photoOn);
  const have = input.photoCount || 0;
  if (input.photoLater) return have ? '先勾選、照片之後補時不要附照片' : '';
  if (need && have < need) {
    if (!have) return '至少要拍 1 張照片';
    if (!String(input.shortReason || '').trim()) return '需要 ' + need + ' 張照片，目前 ' + have + ' 張；拍不到請填原因（送 Super 核可）';
  }
  if (type === 'CUSTODY' && !/^\d+$/.test(String(input.quantity === undefined ? '' : input.quantity).trim())) return '請填實際數量（整數）';
  return '';
}

/** 照片不足時這筆結果的狀態：Super 自己盤直接有效，其他人待核可。photoOn 見 requiredPhotoCount。 */
function resultStatusFor(type, row, photoCount, isSuper, photoOn) {
  if (photoCount >= requiredPhotoCount(type, row, photoOn) || isSuper) return RESULT_VALID;
  return RESULT_PENDING;
}

/**
 * 作廢批次後，每件資產的「最近盤點」要依其他批次重算：回傳 { 資產鍵: 最近一筆有效結果或 null }。
 * rows：盤點結果（已排除作廢的批次）；keys：要重算的資產鍵；type：類型。
 */
function lastValidResults(rows, type, keys) {
  const want = {};
  (keys || []).forEach(function (k) { want[k] = null; });
  (rows || []).forEach(function (r) {
    if (r['類型'] !== type || !(r['資產鍵'] in want) || (r['狀態'] || RESULT_VALID) !== RESULT_VALID) return;
    const cur = want[r['資產鍵']];
    if (!cur || String(r['盤點時間']) > String(cur['盤點時間'])) want[r['資產鍵']] = r;
  });
  return want;
}

if (typeof module !== 'undefined') {
  module.exports = {
    BATCH_ACTIVE, BATCH_CLOSED, BATCH_VOID, INV_ONSITE, INV_SELF, RESULT_VALID, RESULT_REJECTED, RESULT_PENDING, RESULT_VOID, RESULT_NEED_PHOTO,
    INVENTORY_RESULTS, INVENTORY_PHOTO_SLOTS, SCOPE_FIELDS, FOLLOW_UP_MAX, INV_PHOTO_SETTING, inventoryPhotoOn, requiredPhotoCount, quickQuantity, inventoryPhotoSlots, cleanScope, scopeText, nextBatchId,
    isBatchActive, isBatchVoid, followUpName, isNewerResult, latestResults, inventoryState, isAbnormal, matchInventoryFilter, batchStats,
    suggestCustodyResult, validateInventoryInput, resultStatusFor, lastValidResults,
  };
}
