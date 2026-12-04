/**
 * 借用 A（系所物品借用單）規則（純邏輯，前後端共用）：單號、申請檢查、狀態。
 * 流程：訪客申請（申請中）→ Admin 借出（借出中）→ 分批歸還 → 全部歸還結案（已歸還）；申請中逾期自動作廢（已作廢）。
 */

if (typeof module !== 'undefined' && typeof isLendable === 'undefined') {
  var isLendable = require('./assetList.js').isLendable;
  var compareItemCodes = require('./item.js').compareItemCodes;
}

var LOAN_APPLIED = '申請中';
var LOAN_OUT = '借出中';
var LOAN_RETURNED = '已歸還';
var LOAN_VOID = '已作廢';
/** 單子還沒結束（物品被這張單占用）。 */
var LOAN_OPEN_STATES = [LOAN_APPLIED, LOAN_OUT];

var DETAIL_APPLIED = '申請中';
var DETAIL_OUT = '借出中';
var DETAIL_RETURNED = '已歸還';
var DETAIL_VOID = '已作廢';

var LOAN_MAX_ITEMS = 20;
var LOAN_MAX_DAYS = 90;

/** 申請人身分：教職員沒有指導教授（申請單印「不適用 N/A」）。 */
var LOAN_IDENTITY_STUDENT = '學生';
var LOAN_IDENTITY_STAFF = '教職員';
var LOAN_IDENTITIES = [LOAN_IDENTITY_STUDENT, LOAN_IDENTITY_STAFF];

/** 申請表欄位（借用單分頁的欄名）與長度上限。指導教授學生必填、教職員不填（在 validateLoanRequest 檢查）。 */
var LOAN_APPLICANT_FIELDS = [
  { name: '身分', max: 4, required: true },
  { name: '借用人姓名', max: 50, required: true },
  { name: '學號或職號', max: 20, required: true },
  { name: '系所單位', max: 50, required: true },
  { name: '手機', max: 20, required: true },
  { name: '分機', max: 10, required: false },
  { name: 'Email', max: 100, required: true },
  { name: '指導教授', max: 50, required: false },
  { name: '用途', max: 200, required: true },
  { name: '使用地點', max: 100, required: true },
  { name: '預計借出日', max: 10, required: true },
  { name: '預計歸還日', max: 10, required: true },
  { name: '備註', max: 300, required: false },
];

/** 下一個借用單號：L＋日期（yyyyMMdd）＋「-」＋兩位序號，同一天接續。 */
function nextLoanId(existingIds, dateText) {
  const prefix = 'L' + dateText + '-';
  let max = 0;
  (existingIds || []).forEach(function (id) {
    const s = String(id || '');
    if (s.indexOf(prefix) !== 0) return;
    const n = parseInt(s.slice(prefix.length), 10);
    if (n > max) max = n;
  });
  return prefix + ('00' + (max + 1)).slice(-2);
}

function isLoanOpen(loan) {
  return LOAN_OPEN_STATES.indexOf(loan['狀態']) !== -1;
}

/** 日期文字 yyyy-mm-dd（也接受 yyyy/mm/dd）轉成 yyyy-mm-dd；不合法回傳 ''。 */
function normalizeDate(text) {
  const m = String(text || '').trim().match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})$/);
  if (!m) return '';
  const y = +m[1], mo = +m[2], d = +m[3];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return '';
  return m[1] + '-' + ('0' + mo).slice(-2) + '-' + ('0' + d).slice(-2);
}

function daysBetween(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
}

/**
 * 整理並檢查申請內容。input：{ 借用人姓名, 學號或職號, …, items: [物品ID] }；today：yyyy-mm-dd。
 * 回傳 { ok, errors: [訊息], data: 整理後的欄位（空白去掉、長度截斷、日期正規化）, items: 去重後的物品ID }。
 */
function validateLoanRequest(input, today) {
  const errors = [];
  const data = {};
  const src = input || {};
  LOAN_APPLICANT_FIELDS.forEach(function (f) {
    const v = String(src[f.name] === undefined || src[f.name] === null ? '' : src[f.name]).replace(/\s+/g, ' ').trim().slice(0, f.max);
    data[f.name] = v;
    if (f.required && !v) errors.push('請填寫' + f.name);
  });
  if (data['身分'] && LOAN_IDENTITIES.indexOf(data['身分']) === -1) errors.push('身分請選學生或教職員');
  if (data['身分'] === LOAN_IDENTITY_STAFF) data['指導教授'] = '';
  if (data['身分'] === LOAN_IDENTITY_STUDENT && !data['指導教授']) errors.push('學生請填寫指導教授');
  if (data['分機'] && !/^[0-9#\-]{1,10}$/.test(data['分機'])) errors.push('分機只能是數字');
  if (data['手機'] && !/^0\d{1,3}-?\d{6,8}$/.test(data['手機'].replace(/\s/g, ''))) errors.push('手機格式不正確（例：0912345678）');
  if (data['Email'] && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data['Email'])) errors.push('Email 格式不正確');
  if (data['學號或職號'] && !/^[A-Za-z0-9]{3,20}$/.test(data['學號或職號'])) errors.push('學號或職號只能是英數字');
  const from = normalizeDate(data['預計借出日']);
  const to = normalizeDate(data['預計歸還日']);
  if (data['預計借出日'] && !from) errors.push('預計借出日格式不正確');
  if (data['預計歸還日'] && !to) errors.push('預計歸還日格式不正確');
  if (from && today && from < today) errors.push('預計借出日不能早於今天');
  if (from && to && to < from) errors.push('預計歸還日不能早於借出日');
  if (from && to && daysBetween(from, to) > LOAN_MAX_DAYS) errors.push('借用最多 ' + LOAN_MAX_DAYS + ' 天');
  data['預計借出日'] = from;
  data['預計歸還日'] = to;
  const items = [];
  (Array.isArray(src.items) ? src.items : []).forEach(function (id) {
    const s = String(id || '').trim().toUpperCase();
    if (/^I\d{6}$/.test(s) && items.indexOf(s) === -1) items.push(s);
  });
  if (!items.length) errors.push('請至少選一件物品');
  if (items.length > LOAN_MAX_ITEMS) errors.push('一張借用單最多 ' + LOAN_MAX_ITEMS + ' 件');
  return { ok: !errors.length, errors: errors, data: data, items: items };
}

/** 借用單（含明細）給訪客看的版本：只留申請人自己填的欄位與明細的公開欄位。 */
function loanForApplicant(loan, details) {
  const keep = ['借用單號', '狀態', '申請時間', '結案時間', '保管單位', '需主管簽核', '申請群組'].concat(LOAN_APPLICANT_FIELDS.map(function (f) { return f.name; }));
  const out = {};
  keep.forEach(function (k) { out[k] = loan[k] === undefined ? '' : loan[k]; });
  out.details = (details || []).map(function (d) {
    return { '明細編號': d['明細編號'], '系所編號': d['系所內部編號'], '名稱': d['名稱'], '規格': d['規格'] || '', '狀態': d['狀態'], '借出時間': d['借出時間'] || '', '歸還時間': d['歸還時間'] || '' };
  });
  return out;
}

/** 防濫用門檻：同一手機或 Email 一小時內最多幾張、全系統一小時最多幾張、表單最少要填幾秒、同一手機最多幾張申請中。 */
var LOAN_LIMITS = { perContactPerHour: 3, globalPerHour: 30, minFillSeconds: 5, openPerPhone: 3 };

/**
 * 防機器人檢查。meta：{ hp（隱藏欄位，人不會填）, elapsed（表單開啟到送出的秒數） }。
 * 回傳錯誤訊息或空字串。隱藏欄位被填的訊息不透露原因；填太快的請對方確認後再送（不提秒數）。
 */
function botCheck(meta) {
  const m = meta || {};
  if (String(m.hp || '').trim()) return '無法送出，請重新整理後再試';
  const t = Number(m.elapsed);
  if (!isFinite(t)) return '無法送出，請重新整理後再試';
  // 自動填入很快就填完的真人也會碰到：請他確認後再送一次（不透露秒數）
  if (t < LOAN_LIMITS.minFillSeconds) return '請確認資料後再按一次送出';
  return '';
}

/**
 * 頻率檢查。counts：{ contact（同手機或 Email 近一小時張數，取大者）, global（近一小時全部張數）, openPhone（同手機申請中張數） }。
 */
function rateCheck(counts) {
  const c = counts || {};
  if ((c.global || 0) >= LOAN_LIMITS.globalPerHour) return '目前申請太多，請稍後再試或洽系辦';
  if ((c.contact || 0) >= LOAN_LIMITS.perContactPerHour) return '同一手機或 Email 一小時內最多送出 ' + LOAN_LIMITS.perContactPerHour + ' 張，請稍後再試';
  if ((c.openPhone || 0) >= LOAN_LIMITS.openPerPhone) return '您已有 ' + c.openPhone + ' 張申請中的借用單，請先到系辦借出或等候作廢';
  return '';
}

/** 申請中是否已逾期作廢：申請日（yyyy-MM-dd…）距今天（yyyy-mm-dd）超過 days 天。days 無效時不作廢。 */
function isApplicationExpired(loan, today, days) {
  const n = parseInt(days, 10);
  if (loan['狀態'] !== LOAN_APPLIED || !(n > 0)) return false;
  const applied = String(loan['申請時間'] || '').slice(0, 10);
  if (!normalizeDate(applied) || !normalizeDate(today)) return false;
  return daysBetween(applied, today) > n;
}

/** 申請中超過幾天（首頁提醒用）；不是申請中回傳 -1。 */
function applicationAgeDays(loan, today) {
  if (loan['狀態'] !== LOAN_APPLIED) return -1;
  const applied = String(loan['申請時間'] || '').slice(0, 10);
  return normalizeDate(applied) ? daysBetween(applied, today) : -1;
}

/**
 * 新申請通知對象：物品的經管人＋設定「借用通知信箱」（逗號、頓號或空白分隔）；都沒有時通知全部 Super。
 * 回傳去重、轉小寫的 Email 陣列。
 */
function loanNotifyRecipients(itemRows, settingText, superEmails) {
  const out = [];
  const add = function (e) {
    const v = String(e || '').trim().toLowerCase();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) && out.indexOf(v) === -1) out.push(v);
  };
  (itemRows || []).forEach(function (r) { add(r['經管人']); });
  String(settingText || '').split(/[\s,，、;；]+/).forEach(add);
  if (!out.length) (superEmails || []).forEach(add);
  return out;
}

/** 新申請通知信：{ subject, body }（純文字）。不放學號、手機以外的個資到主旨。 */
function loanMailContent(loan, details, siteUrl) {
  const lines = [
    '有一張新的借用申請，請在借出前核對。', '',
    '借用單號：' + loan['借用單號'],
    '借用人：' + loan['借用人姓名'] + '（' + loan['學號或職號'] + '，' + loan['系所單位'] + '）',
    '手機：' + loan['手機'] + '　Email：' + loan['Email'],
    '用途：' + loan['用途'] + '　地點：' + loan['使用地點'],
    '預計期間：' + loan['預計借出日'] + ' ～ ' + loan['預計歸還日'], '',
    '物品（' + details.length + ' 件）：',
  ].concat(details.map(function (d) { return '・' + (d['系所內部編號'] || d['資產鍵']) + ' ' + d['名稱']; }));
  if (siteUrl) lines.push('', '系統：' + siteUrl);
  return { subject: '[借用申請] ' + loan['借用單號'] + ' ' + details.length + ' 件', body: lines.join('\n') };
}

var CHECKOUT_MIN_PHOTOS = 2;

/**
 * 借出前檢查。lines：[{ detailId, itemId（實際借出的物品ID；空白＝這件不借）, photoCount, verified }]；
 * details：這張單的申請明細。回傳錯誤訊息陣列（空＝可以借出）。
 */
function checkoutErrors(details, lines) {
  const errors = [];
  const byId = {};
  (lines || []).forEach(function (l) { byId[l.detailId] = l; });
  let lending = 0;
  const used = {};
  (details || []).forEach(function (d) {
    const l = byId[d['明細編號']];
    const label = d['系所內部編號'] || d['資產鍵'];
    if (!l) { errors.push(label + '：沒有處理'); return; }
    if (!l.itemId) return;
    lending++;
    if (used[l.itemId]) errors.push(label + '：同一件物品重複');
    used[l.itemId] = true;
    if (!l.verified) errors.push(label + '：尚未核對實物（掃 QR 或勾選）');
    if ((l.photoCount || 0) < CHECKOUT_MIN_PHOTOS) errors.push(label + '：借出照片至少 ' + CHECKOUT_MIN_PHOTOS + ' 張');
  });
  if (!lending) errors.push('至少要借出一件');
  return errors;
}

var RETURN_MIN_PHOTOS = 2;
/** 歸還狀況；損壞、缺件會自動登記異常案件（來源：借還）。 */
var RETURN_CONDITIONS = ['正常', '損壞', '缺件', '其他'];
var RETURN_CASE_TYPES = { '損壞': '損壞', '缺件': '數量短少' };

/** 一件的歸還狀況：有「歸還狀況」欄用它；舊資料從備註「歸還：缺件（…）」判斷；都沒有算正常。 */
function returnCondition(detail) {
  if (detail['歸還狀況']) return detail['歸還狀況'];
  const m = String(detail['備註'] || '').match(/歸還：(\S+?)（/);
  return m && RETURN_CONDITIONS.indexOf(m[1]) !== -1 ? m[1] : '正常';
}

/**
 * 歸還批次（每次歸還印一張 L03 歸還收據）：同一次歸還的明細歸還時間相同。
 * 回傳依時間排序：[{ no（<單號>-T<n>）, n, time, handler（經手人 Email）, detailIds, closing（這次還完就結案） }]。
 */
function returnBatches(loanId, details) {
  const groups = {};
  (details || []).forEach(function (d) {
    if (d['借用單號'] !== loanId || d['狀態'] !== DETAIL_RETURNED || !d['歸還時間']) return;
    const g = groups[d['歸還時間']] || (groups[d['歸還時間']] = { time: d['歸還時間'], handler: d['歸還經手人'] || '', detailIds: [] });
    g.detailIds.push(d['明細編號']);
  });
  const list = Object.keys(groups).sort().map(function (k, i) {
    return Object.assign(groups[k], { n: i + 1, no: loanId + '-T' + (i + 1) });
  });
  const open = (details || []).some(function (d) { return d['借用單號'] === loanId && d['狀態'] === DETAIL_OUT; });
  list.forEach(function (b, i) { b.closing = !open && i === list.length - 1; });
  return list;
}

/**
 * 歸還檢查（可分批）。outDetails：這張單借出中的明細；lines：[{ detailId, verified, photoCount, condition, note }]。
 * 回傳錯誤訊息陣列。
 */
function returnErrors(outDetails, lines) {
  const errors = [];
  const byId = {};
  (outDetails || []).forEach(function (d) { byId[d['明細編號']] = d; });
  const seen = {};
  (lines || []).forEach(function (l) {
    const d = byId[l.detailId];
    if (!d) { errors.push((l.detailId || '？') + '：不在這張單的借出中物品（還錯件或已歸還）'); return; }
    const label = d['系所內部編號'] || d['資產鍵'];
    if (seen[l.detailId]) errors.push(label + '：重複');
    seen[l.detailId] = true;
    if (!l.verified) errors.push(label + '：尚未核對實物（掃 QR 或勾選）');
    if ((l.photoCount || 0) < RETURN_MIN_PHOTOS) errors.push(label + '：歸還照片至少 ' + RETURN_MIN_PHOTOS + ' 張');
    if (RETURN_CONDITIONS.indexOf(l.condition) === -1) errors.push(label + '：請選歸還狀況');
    if (l.condition && l.condition !== '正常' && !String(l.note || '').trim()) errors.push(label + '：狀況不是正常，請填說明');
  });
  if (!(lines || []).length) errors.push('請至少勾選一件歸還');
  return errors;
}

/** 歸還後物品狀態：還有處理中的異常案件→停借，否則在庫。 */
function statusAfterReturn(openCaseCount) {
  return (openCaseCount || 0) > 0 ? '停借' : '在庫';
}

/** 借出中且預計歸還日已過（今天還不算逾期）。 */
/** 逾期：過了預計歸還日，或先借後補簽過了補簽期限還沒補簽。 */
function isLoanOverdue(loan, today) {
  if (loan['狀態'] !== LOAN_OUT) return false;
  return (!!normalizeDate(loan['預計歸還日']) && loan['預計歸還日'] < today) || isApprovalLate(loan, today);
}

/**
 * 首頁提醒：{ stale（申請中超過 remindDays 天，舊到新）, overdue（逾期未還，逾期最久的在前） }，每筆附 days。
 */
function loanReminders(loans, today, remindDays) {
  const n = parseInt(remindDays, 10);
  const limit = n > 0 ? n : 3;
  const stale = [];
  const overdue = [];
  const pending = [];
  (loans || []).forEach(function (l) {
    const age = applicationAgeDays(l, today);
    if (age > limit) stale.push({ loan: l, days: age });
    if (isLoanOverdue(l, today)) overdue.push({ loan: l, days: Math.max(daysBetween(l['預計歸還日'], today), isApprovalLate(l, today) ? daysBetween(l['補簽期限'], today) : 0) });
    if (isApprovalPending(l)) pending.push({ loan: l, days: daysBetween(today, l['補簽期限'] || today) });
  });
  stale.sort(function (a, b) { return b.days - a.days; });
  overdue.sort(function (a, b) { return b.days - a.days; });
  pending.sort(function (a, b) { return a.days - b.days; });
  return { stale: stale, overdue: overdue, pending: pending };
}

/** 借用單第 1 頁最多直接列幾件；超過就第 1 頁只印概要，細項另起頁。 */
var SLIP_INLINE_MAX = 6;
/** 細項頁每頁幾件。 */
var SLIP_ROWS_PER_PAGE = 15;

/**
 * 借用單物品概要：同名稱＋規格合成一筆 { name, spec, count, codes }，依第一次出現的順序。
 */
function loanItemSummary(details) {
  const groups = [];
  const index = {};
  (details || []).forEach(function (d) {
    const k = (d['名稱'] || '') + '\n' + (d['規格'] || '');
    let g = index[k];
    if (!g) {
      g = index[k] = { name: d['名稱'] || '', spec: d['規格'] || '', count: 0, codes: [] };
      groups.push(g);
    }
    g.count++;
    if (d['系所編號']) g.codes.push(d['系所編號']);
  });
  return groups;
}

/**
 * 借用單分頁：件數 ≤ SLIP_INLINE_MAX 時 { inline: true, pages: [] }（細項印在第 1 頁）；
 * 否則 { inline: false, pages: [[第 1～15 件], …] }，細項從第 2 頁起，每頁 SLIP_ROWS_PER_PAGE 件。
 * 每件附 no（從 1 起的序號）。
 */
function loanSlipPages(details, inlineMax, perPage) {
  const max = inlineMax == null ? SLIP_INLINE_MAX : inlineMax;
  const per = perPage || SLIP_ROWS_PER_PAGE;
  const rows = (details || []).map(function (d, i) { return { no: i + 1, d: d }; });
  if (rows.length <= max) return { inline: true, rows: rows, pages: [] };
  const pages = [];
  for (let i = 0; i < rows.length; i += per) pages.push(rows.slice(i, i + per));
  return { inline: false, rows: rows, pages: pages };
}

// ----- 作廢、回收區、重新申請 -----

/** 手動作廢的原因（選「其他」要寫說明）。系統自動作廢的原因寫「逾期未借出」。 */
var VOID_REASONS = ['測試', '申請人不借了', '申請人停權', '其他'];
var VOID_REASON_EXPIRED = '逾期未借出';
/** 作廢的單在回收區保留幾天（設定「作廢保留天數」空白或不合法時用這個）。 */
var VOID_KEEP_DAYS = 30;

function voidKeepDays(settingText) {
  const n = parseInt(settingText, 10);
  return n > 0 ? n : VOID_KEEP_DAYS;
}

/** 作廢原因檢查：回傳錯誤訊息，沒問題回傳空字串。 */
function voidReasonError(reason, note) {
  if (VOID_REASONS.indexOf(reason) === -1) return '請選擇作廢原因';
  if (reason === '其他' && !String(note || '').trim()) return '原因選「其他」時請寫說明';
  return '';
}

/** 回收區還剩幾天永久刪除（以結案時間＝作廢時間起算）；不是已作廢或沒有作廢時間回傳 -1。 */
function voidDaysLeft(loan, today, keepDays) {
  if (loan['狀態'] !== LOAN_VOID) return -1;
  const at = String(loan['結案時間'] || '').slice(0, 10);
  if (!normalizeDate(at) || !normalizeDate(today)) return -1;
  return Math.max(0, voidKeepDays(keepDays) - daysBetween(at, today));
}

/** 已作廢且保留期滿，可以永久刪除。沒有作廢時間的舊資料不刪（交給 Super 手動處理）。 */
function isVoidPurgeDue(loan, today, keepDays) {
  return voidDaysLeft(loan, today, keepDays) === 0;
}

/**
 * 重新申請的預設日期：原本的借出日還沒過就照舊；過了就從今天起、維持原本天數（最長 LOAN_MAX_DAYS）。
 * 回傳 { from, to }。
 */
function reapplyDates(loan, today) {
  const from = normalizeDate(loan['預計借出日']);
  const to = normalizeDate(loan['預計歸還日']);
  if (from && to && from >= today) return { from: from, to: to };
  let days = from && to ? daysBetween(from, to) : 7;
  if (!(days > 0)) days = 7;
  if (days > LOAN_MAX_DAYS) days = LOAN_MAX_DAYS;
  const d = new Date(Date.parse(today + 'T00:00:00Z') + days * 86400000);
  return { from: today, to: d.toISOString().slice(0, 10) };
}

/**
 * 重新申請時重新配物品。details：原借用明細（資產鍵、名稱）；items：系所物品列；reserved：{ 物品ID: 單號 }（已被占用）。
 * 原本那件還能借就用原本的，否則找同名稱＋規格、可借、沒被占用的其他件（依系所編號）。
 * 回傳 { picked: [物品列], missing: [{ name, spec, count }] }。
 */
function reallocateItems(details, items, reserved) {
  const byId = {};
  (items || []).forEach(function (r) { byId[r['物品ID']] = r; });
  const used = {};
  const free = function (r) { return r && isLendable(r) && !reserved[r['物品ID']] && !used[r['物品ID']]; };
  const picked = [];
  const missing = [];
  const wants = (details || []).map(function (d) {
    const orig = byId[d['資產鍵']];
    return { d: d, orig: orig, name: orig ? orig['名稱'] : d['名稱'], spec: orig ? (orig['規格'] || '') : '' };
  });
  // 先保留原本那幾件，免得被前面的同款搶走
  wants.forEach(function (w) {
    if (free(w.orig)) { used[w.orig['物品ID']] = true; w.got = w.orig; }
  });
  wants.forEach(function (w) {
    if (!w.got) {
      const alt = (items || []).filter(function (r) {
        return r['名稱'] === w.name && (r['規格'] || '') === w.spec && free(r);
      }).sort(function (a, b) { return compareItemCodes(a['系所編號'], b['系所編號']); })[0];
      if (alt) { used[alt['物品ID']] = true; w.got = alt; }
    }
    if (w.got) { picked.push(w.got); return; }
    const m = missing.find(function (x) { return x.name === w.name && x.spec === w.spec; });
    if (m) m.count++;
    else missing.push({ name: w.name, spec: w.spec, count: 1 });
  });
  return { picked: picked, missing: missing };
}

// ----- 借出簽核與先借後補簽（M2-13）-----

var SIGN_YES = '是';
var SIGN_NO = '否';
var SIGN_NA = '不適用';
/** 先借後補簽的期限天數（設定「補簽天數」空白時用這個）。 */
var LATE_SIGN_DAYS = 7;

function lateSignDays(settingText) {
  const n = parseInt(settingText, 10);
  return n > 0 ? n : LATE_SIGN_DAYS;
}

/**
 * 借出時的簽核檢查。signs：{ advisor, supervisor }（布林）；scanCount：已上傳的簽核單數。
 * 學生要指導教授已簽；需主管簽核的單主管沒簽＝先借後補簽（允許）；一定要先上傳簽好的 L01。
 * 回傳 { errors, fields（寫入借用單的簽核欄位，不含期限）, pending }。
 */
function checkoutApproval(loan, signs, scanCount) {
  const errors = [];
  const staff = loan['身分'] === LOAN_IDENTITY_STAFF;
  const needSup = loan['需主管簽核'] === '是';
  const s = signs || {};
  if (!staff && !s.advisor) errors.push('學生借用須指導教授已簽');
  if (!(scanCount > 0)) errors.push('請先上傳簽好的借用申請單（L01）');
  const fields = {
    '指導教授已簽': staff ? SIGN_NA : (s.advisor ? SIGN_YES : SIGN_NO),
    '主管已簽': needSup ? (s.supervisor ? SIGN_YES : SIGN_NO) : SIGN_NA,
  };
  return { errors: errors, fields: fields, pending: needSup && !s.supervisor };
}

/** 借出中但主管還沒補簽。 */
function isApprovalPending(loan) {
  return loan['狀態'] === LOAN_OUT && loan['主管已簽'] === SIGN_NO;
}

/**
 * 借用人查詢時，現在該拿哪張單去簽（掉了可以重印；管理員處理完就不給）：
 * 'L01'：申請中，或已借出但主管還沒補簽；'L06'：續借申請中（還沒核准）；'RENEW'：借出中、沒有待簽的（可申請續借）；''：已結束。
 */
function applicantStep(loan, renewPending) {
  if (!loan) return '';
  if (loan['狀態'] === LOAN_APPLIED) return 'L01';
  if (loan['狀態'] !== LOAN_OUT) return '';
  if (isApprovalPending(loan)) return 'L01';
  if (renewPending) return 'L06';
  return 'RENEW';
}

/** 補簽期限已過還沒補簽（當逾期處理）。 */
function isApprovalLate(loan, today) {
  return isApprovalPending(loan) && !!normalizeDate(loan['補簽期限']) && loan['補簽期限'] < today;
}

function addDays(dateText, days) {
  return new Date(Date.parse(dateText + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
}

// ----- 到期提醒信（M2-14）-----

/** 到期前幾天寄給借用人（設定「到期提醒天數」）。 */
var DUE_REMIND_DAYS = 3;
/** 補簽期限前幾天寄給借用人。 */
var SIGN_REMIND_DAYS = 2;

function dueRemindDays(settingText) {
  const n = parseInt(settingText, 10);
  return n >= 0 && String(settingText).trim() !== '' ? n : DUE_REMIND_DAYS;
}

/** 要寄到期提醒的借用單：借出中、還有 0～days 天到期、這個到期日還沒寄過（欄位「到期提醒」記寄過的到期日）。 */
function dueReminderTargets(loans, today, days) {
  return (loans || []).filter(function (l) {
    if (l['狀態'] !== LOAN_OUT || !normalizeDate(l['預計歸還日'])) return false;
    const left = daysBetween(today, l['預計歸還日']);
    return left >= 0 && left <= days && l['到期提醒'] !== l['預計歸還日'];
  });
}

/** 要寄補簽提醒的借用單：待補簽核、期限前 SIGN_REMIND_DAYS 天內（含已過期）、這個期限還沒寄過。 */
function signReminderTargets(loans, today) {
  return (loans || []).filter(function (l) {
    if (!isApprovalPending(l) || !normalizeDate(l['補簽期限'])) return false;
    return daysBetween(today, l['補簽期限']) <= SIGN_REMIND_DAYS && l['補簽提醒'] !== l['補簽期限'];
  });
}

function itemLines_(details) {
  return (details || []).map(function (d) { return '・' + (d['系所內部編號'] || d['資產鍵']) + ' ' + d['名稱']; });
}

/** 給借用人的到期提醒（中英並陳）。 */
function borrowerDueMail(loan, details, today, siteUrl) {
  const left = daysBetween(today, loan['預計歸還日']);
  const when = left === 0 ? '今天 today' : left + ' 天後 in ' + left + ' day' + (left > 1 ? 's' : '');
  const lines = [
    loan['借用人姓名'] + ' 您好：', '',
    '您借用的設備將於 ' + loan['預計歸還日'] + '（' + when + '）到期，請在到期前歸還系辦；要延長請在到期前洽系辦辦理續借。',
    'The equipment you borrowed is due on ' + loan['預計歸還日'] + '. Please return it to the department office by then, or contact the office before the due date to request an extension.', '',
    '借用單號 Loan No.：' + loan['借用單號'],
    '物品 Items（' + details.length + '）：',
  ].concat(itemLines_(details)).concat(['', '本信由資產管理系統自動寄出，請勿直接回覆。This is an automated message.']);
  if (siteUrl) lines.push(siteUrl);
  return { subject: '[借用到期提醒 Due Reminder] ' + loan['借用單號'] + ' ' + loan['預計歸還日'], body: lines.join('\n') };
}

/** 給借用人的補簽提醒（中英並陳）。supTitle：「保管單位主管：系主任」。 */
function borrowerSignMail(loan, supTitle, today) {
  const late = loan['補簽期限'] < today;
  const lines = [
    loan['借用人姓名'] + ' 您好：', '',
    '借用單 ' + loan['借用單號'] + ' 是先借後補簽，' + supTitle + ' 尚未簽核。請於 ' + loan['補簽期限'] + ' 前補簽並交回系辦' +
      (late ? '；已超過期限，目前視同逾期未還。' : '，逾期視同逾期未還。'),
    'Loan ' + loan['借用單號'] + ' still needs the approval of the head of unit. Please submit the signed form to the office by ' + loan['補簽期限'] +
      (late ? '. The deadline has passed and the loan is now treated as overdue.' : ', otherwise the loan will be treated as overdue.'), '',
    '本信由資產管理系統自動寄出，請勿直接回覆。This is an automated message.',
  ];
  return { subject: '[補簽提醒 Approval Reminder] ' + loan['借用單號'] + ' ' + loan['補簽期限'], body: lines.join('\n') };
}

/**
 * 給管理者的每日彙整。sections：{ overdue, late, pending, dueSoon, tempOverdue }，前四項是借用單（附 details），
 * tempOverdue 是臨時借用單。全部空的回傳 null（不寄）。
 */
function managerDigestMail(sections, today, siteUrl) {
  const s = sections || {};
  const out = [];
  const loanLine = function (l, extra) {
    return '・' + l['借用單號'] + ' ' + l['借用人姓名'] + '（' + (l['手機'] || '') + '）' + extra + '｜' +
      (l.details || []).map(function (d) { return d['系所內部編號'] || d['資產鍵']; }).join('、');
  };
  const add = function (title, list, fn) {
    if (!list || !list.length) return;
    out.push(title + '（' + list.length + '）');
    list.forEach(function (x) { out.push(fn(x)); });
    out.push('');
  };
  add('逾期未還', s.overdue, function (l) { return loanLine(l, ' 應還 ' + l['預計歸還日'] + '，逾期 ' + daysBetween(l['預計歸還日'], today) + ' 天'); });
  add('補簽逾期（當逾期處理）', s.late, function (l) { return loanLine(l, ' 補簽期限 ' + l['補簽期限']); });
  add('待補簽核', s.pending, function (l) { return loanLine(l, ' 補簽期限 ' + l['補簽期限']); });
  add('即將到期', s.dueSoon, function (l) { return loanLine(l, ' 應還 ' + l['預計歸還日']); });
  add('臨時借用逾期', s.tempOverdue, function (t) { return '・' + t['單號'] + ' ' + t['借用人姓名'] + ' 應還 ' + t['預計歸還日']; });
  if (!out.length) return null;
  const n = ['overdue', 'late', 'pending', 'dueSoon', 'tempOverdue'].reduce(function (a, k) { return a + ((s[k] || []).length); }, 0);
  const body = [today + ' 借用狀況彙整：', ''].concat(out);
  if (siteUrl) body.push('系統：' + siteUrl);
  const bad = (s.overdue || []).length + (s.late || []).length + (s.tempOverdue || []).length;
  return { subject: '[借用每日彙整] ' + today + (bad ? ' 逾期 ' + bad + ' 張' : '') + '，共 ' + n + ' 項', body: body.join('\n') };
}

if (typeof module !== 'undefined') {
  module.exports = {
    returnCondition, returnBatches,
    applicantStep,
    isLoanOverdue, loanReminders,
    SLIP_INLINE_MAX, SLIP_ROWS_PER_PAGE, loanItemSummary, loanSlipPages,
    DUE_REMIND_DAYS, SIGN_REMIND_DAYS, dueRemindDays, dueReminderTargets, signReminderTargets, borrowerDueMail, borrowerSignMail, managerDigestMail,
    SIGN_YES, SIGN_NO, SIGN_NA, LATE_SIGN_DAYS, lateSignDays, checkoutApproval, isApprovalPending, isApprovalLate, addDays,
    VOID_REASONS, VOID_REASON_EXPIRED, VOID_KEEP_DAYS, voidKeepDays, voidReasonError, voidDaysLeft, isVoidPurgeDue, reapplyDates, reallocateItems,
    RETURN_MIN_PHOTOS, RETURN_CONDITIONS, RETURN_CASE_TYPES, returnErrors, statusAfterReturn,
    CHECKOUT_MIN_PHOTOS, checkoutErrors,
    loanNotifyRecipients, loanMailContent,
    LOAN_LIMITS, botCheck, rateCheck, isApplicationExpired, applicationAgeDays,
    LOAN_APPLIED, LOAN_OUT, LOAN_RETURNED, LOAN_VOID, LOAN_OPEN_STATES, DETAIL_APPLIED, DETAIL_OUT, DETAIL_RETURNED, DETAIL_VOID,
    LOAN_MAX_ITEMS, LOAN_MAX_DAYS, LOAN_IDENTITY_STUDENT, LOAN_IDENTITY_STAFF, LOAN_IDENTITIES, LOAN_APPLICANT_FIELDS, nextLoanId, isLoanOpen, normalizeDate, daysBetween, validateLoanRequest, loanForApplicant,
  };
}
