/**
 * 系所物品（可借用物品）的編號規則（純邏輯，前後端共用）。
 * - 物品ID：系統給的內部編號（I000001），QR 網址用，永遠不變。
 * - 系所編號：貼紙與借用單上看到的號碼，格式「前綴-三位數」（COIC-001、NX2-008），不可重複。
 */

var ITEM_CODE_DIGITS = 3;
var ITEM_PREFIX_RE = /^[A-Z0-9]{1,10}$/;

function pad_(n, width) {
  const s = String(n);
  return s.length >= width ? s : ('0000000000' + s).slice(-width);
}

/** 前綴轉大寫、去空白；不合格（只能英數字、1～10 字）回傳 null。 */
function normalizeItemPrefix(text) {
  const p = String(text || '').trim().toUpperCase();
  return ITEM_PREFIX_RE.test(p) ? p : null;
}

/**
 * 系所編號整理成「前綴-三位數」：接受 NX2-8、NX2 #8、nx2-008、COIC 12。
 * 空白回傳 ''；看不懂回傳 null。
 */
function normalizeItemCode(text) {
  const t = String(text || '').trim().toUpperCase();
  if (!t) return '';
  const m = t.match(/^([A-Z0-9]{1,10})\s*(?:-|#|\s)\s*#?\s*(\d{1,6})$/);
  if (!m) return null;
  return m[1] + '-' + pad_(parseInt(m[2], 10), ITEM_CODE_DIGITS);
}

/** 拆成 { prefix, num }；格式不對回傳 null。 */
function itemCodeParts(code) {
  const m = String(code || '').match(/^([A-Z0-9]{1,10})-(\d+)$/);
  return m ? { prefix: m[1], num: parseInt(m[2], 10) } : null;
}

/** 某前綴接下來的 count 個編號：從已用過的最大號＋1 開始。 */
function nextItemCodes(existingCodes, prefix, count) {
  let max = 0;
  (existingCodes || []).forEach(function (c) {
    const p = itemCodeParts(c);
    if (p && p.prefix === prefix && p.num > max) max = p.num;
  });
  const out = [];
  for (let i = 1; i <= count; i++) out.push(prefix + '-' + pad_(max + i, ITEM_CODE_DIGITS));
  return out;
}

/** 下一個物品ID（I＋6 位數），接續最大值。 */
function nextItemId(existingIds) {
  let max = 0;
  (existingIds || []).forEach(function (id) {
    const m = String(id || '').match(/^I(\d+)$/);
    if (m && parseInt(m[1], 10) > max) max = parseInt(m[1], 10);
  });
  return 'I' + pad_(max + 1, 6);
}

/** 依系所編號排序用：前綴字母順序，再依號碼大小；沒有編號的排最後。 */
function compareItemCodes(a, b) {
  const pa = itemCodeParts(a);
  const pb = itemCodeParts(b);
  if (!pa || !pb) return pa ? -1 : pb ? 1 : 0;
  return pa.prefix < pb.prefix ? -1 : pa.prefix > pb.prefix ? 1 : pa.num - pb.num;
}

/**
 * 系所物品勾選刪除（建錯、建重複的）：只能刪沒有任何紀錄的——沒借過（含申請中、換件前的原申請物品）、
 * 沒有盤點結果、沒有異常案件、沒寫在臨時借用單上（作廢的臨時借用單不算）。建檔照片不算紀錄（一併刪除）。
 * refs：{ loanDetails, results, cases, tempLoans }（作業分頁的列）。回傳 { ok: [物品ID], blocked: [{ id, reasons }] }。
 */
function itemDeleteCheck(ids, refs) {
  refs = refs || {};
  const why = {};
  const add = function (id, reason) {
    if (!why[id]) why[id] = [];
    if (why[id].indexOf(reason) === -1) why[id].push(reason);
  };
  const want = {};
  (ids || []).forEach(function (id) { want[id] = true; });
  (refs.loanDetails || []).forEach(function (d) {
    if (d['類型'] === 'ITEM' && want[d['資產鍵']]) add(d['資產鍵'], '有借用紀錄');
    if (want[d['申請物品']]) add(d['申請物品'], '有借用紀錄');
  });
  (refs.results || []).forEach(function (r) { if (r['類型'] === 'ITEM' && want[r['資產鍵']]) add(r['資產鍵'], '有盤點結果'); });
  (refs.cases || []).forEach(function (c) { if (c['類型'] === 'ITEM' && want[c['資產鍵']]) add(c['資產鍵'], '有異常案件'); });
  (refs.tempLoans || []).forEach(function (t) {
    if (t['狀態'] === '已作廢') return; // 作廢的臨時借用單沒有永久刪除，不擋（臨時借用本來就不改物品狀態）
    let list = t['物品'];
    if (typeof list === 'string') { try { list = JSON.parse(list || '[]'); } catch (e) { list = []; } }
    (list || []).forEach(function (it) { if (it['類型'] === 'ITEM' && want[it['鍵']]) add(it['鍵'], '在臨時借用單上'); });
  });
  const ok = [];
  const blocked = [];
  Object.keys(want).forEach(function (id) {
    if (why[id]) blocked.push({ id: id, reasons: why[id] }); else ok.push(id);
  });
  return { ok: ok, blocked: blocked };
}

/** 刪除或重置前要保留的最大物品ID：之後新建的接續它，舊貼紙的 QR 不會指到新物品。 */
function lastItemId(existingIds) {
  const next = nextItemId(existingIds);
  const n = parseInt(next.slice(1), 10) - 1;
  return n > 0 ? 'I' + pad_(n, 6) : '';
}

if (typeof module !== 'undefined') {
  module.exports = {
    ITEM_CODE_DIGITS, normalizeItemPrefix, normalizeItemCode, itemCodeParts, nextItemCodes, nextItemId, compareItemCodes, itemDeleteCheck, lastItemId,
  };
}
