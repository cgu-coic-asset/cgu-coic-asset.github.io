/**
 * 臨時借用（建檔期間用，純邏輯，前後端共用）：管理者代填，物品可自由輸入或從已建檔資產帶入，
 * 只留紀錄與統計，不改任何資產的狀態。設定「臨時借用」改為「關」後不能新增（舊單仍可查、可歸還）。
 */

if (typeof module !== 'undefined' && typeof normalizeDate === 'undefined') {
  var normalizeDate = require('./loan.js').normalizeDate;
  var daysBetween = require('./loan.js').daysBetween;
  var LOAN_APPLICANT_FIELDS = require('./loan.js').LOAN_APPLICANT_FIELDS;
}

var TEMP_OUT = '借出中';
var TEMP_RETURNED = '已歸還';
var TEMP_VOID = '已作廢';
var TEMP_STATES = [TEMP_OUT, TEMP_RETURNED, TEMP_VOID];
var TEMP_SETTING = '臨時借用';
var TEMP_MAX_ITEMS = 100;
/** 借用人欄位沿用正式借用（日期另外處理），臨時借用只有姓名必填。 */
var TEMP_PERSON_FIELDS = ['身分', '借用人姓名', '學號或職號', '系所單位', '手機', '分機', 'Email', '指導教授', '用途', '使用地點', '備註'];
var TEMP_ITEM_TYPES = ['', 'FIXED', 'CUSTODY', 'ITEM'];

function tempEnabled(settingText) {
  return String(settingText || '').trim() !== '關';
}

/** 單號 T＋日期－序號（同一天接續）。 */
function nextTempId(existingIds, dateText) {
  const prefix = 'T' + dateText + '-';
  let max = 0;
  (existingIds || []).forEach(function (id) {
    const s = String(id || '');
    if (s.indexOf(prefix) !== 0) return;
    const n = parseInt(s.slice(prefix.length), 10);
    if (n > max) max = n;
  });
  return prefix + ('00' + (max + 1)).slice(-2);
}

function fieldMax_(name) {
  const f = LOAN_APPLICANT_FIELDS.find(function (x) { return x.name === name; });
  return f ? f.max : 200;
}

/** 物品列整理：去掉沒有名稱的列；數量至少 1；類型只接受已知的。 */
function normalizeTempItems(list) {
  return (list || []).map(function (it) {
    const qty = parseInt(it['數量'], 10);
    const type = TEMP_ITEM_TYPES.indexOf(it['類型']) === -1 ? '' : (it['類型'] || '');
    return {
      '名稱': String(it['名稱'] || '').trim().slice(0, 100),
      '規格': String(it['規格'] || '').trim().slice(0, 100),
      '編號': String(it['編號'] || '').trim().slice(0, 40),
      '類型': type,
      '鍵': type ? String(it['鍵'] || '').trim().slice(0, 80) : '',
      '數量': qty > 0 ? Math.min(qty, 9999) : 1,
      '備註': String(it['備註'] || '').trim().slice(0, 200),
      '已還': it['已還'] === true || it['已還'] === '是' ? '是' : '',
    };
  }).filter(function (it) { return it['名稱']; });
}

/**
 * 檢查並整理臨時借用單。回傳 { ok, errors, data（借用人欄位＋借出日、預計歸還日）, items }。
 * 管理者代填：只有姓名、至少一件物品、借出日、預計歸還日必填。
 */
function validateTempLoan(input, today) {
  const errors = [];
  const data = {};
  TEMP_PERSON_FIELDS.forEach(function (k) { data[k] = String((input || {})[k] || '').trim().slice(0, fieldMax_(k)); });
  if (!data['借用人姓名']) errors.push('請填借用人姓名');
  data['借出日'] = normalizeDate(input && input['借出日']) || '';
  data['預計歸還日'] = normalizeDate(input && input['預計歸還日']) || '';
  if (!data['借出日']) errors.push('請填借出日');
  if (!data['預計歸還日']) errors.push('請填預計歸還日');
  if (data['借出日'] && data['預計歸還日'] && data['預計歸還日'] < data['借出日']) errors.push('預計歸還日不能早於借出日');
  const items = normalizeTempItems(input && input.items);
  if (!items.length) errors.push('請至少填一件物品');
  if (items.length > TEMP_MAX_ITEMS) errors.push('一張最多 ' + TEMP_MAX_ITEMS + ' 列物品');
  return { ok: errors.length === 0, errors: errors, data: data, items: items };
}

/** 依物品是否都已還決定狀態（作廢的維持作廢）。 */
function tempStatusFor(items, current) {
  if (current === TEMP_VOID) return TEMP_VOID;
  return items.length && items.every(function (it) { return it['已還'] === '是'; }) ? TEMP_RETURNED : TEMP_OUT;
}

function tempIsOverdue(loan, today) {
  return loan['狀態'] === TEMP_OUT && !!loan['預計歸還日'] && loan['預計歸還日'] < today;
}

function tempItemsOf(loan) {
  if (Array.isArray(loan.items)) return loan.items;
  try { return normalizeTempItems(JSON.parse(loan['物品'] || '[]')); } catch (e) { return []; }
}

/**
 * 統計（給正式上線對帳）：借出中張數、逾期張數、借出中物品件數；
 * groups：借出中還沒還的物品依名稱＋規格合計 { name, spec, qty, linked（已建檔件數）, free（自由輸入件數）, codes, loans }。
 */
function tempStats(loans, today) {
  const open = (loans || []).filter(function (l) { return l['狀態'] === TEMP_OUT; });
  const groups = [];
  const index = {};
  let qtyOut = 0;
  open.forEach(function (l) {
    tempItemsOf(l).forEach(function (it) {
      if (it['已還'] === '是') return;
      const k = it['名稱'] + '\n' + it['規格'];
      let g = index[k];
      if (!g) { g = index[k] = { name: it['名稱'], spec: it['規格'], qty: 0, linked: 0, free: 0, codes: [], loans: [] }; groups.push(g); }
      g.qty += it['數量'];
      if (it['類型']) g.linked += it['數量']; else g.free += it['數量'];
      if (it['編號'] && g.codes.indexOf(it['編號']) === -1) g.codes.push(it['編號']);
      if (g.loans.indexOf(l['單號']) === -1) g.loans.push(l['單號']);
      qtyOut += it['數量'];
    });
  });
  groups.sort(function (a, b) { return a.name.localeCompare(b.name, 'zh-Hant') || a.spec.localeCompare(b.spec, 'zh-Hant'); });
  return {
    open: open.length,
    overdue: open.filter(function (l) { return tempIsOverdue(l, today); }).length,
    qtyOut: qtyOut,
    groups: groups,
  };
}

if (typeof module !== 'undefined') {
  module.exports = {
    TEMP_OUT, TEMP_RETURNED, TEMP_VOID, TEMP_STATES, TEMP_SETTING, TEMP_MAX_ITEMS, TEMP_PERSON_FIELDS, TEMP_ITEM_TYPES,
    tempEnabled, nextTempId, normalizeTempItems, validateTempLoan, tempStatusFor, tempIsOverdue, tempItemsOf, tempStats,
  };
}
