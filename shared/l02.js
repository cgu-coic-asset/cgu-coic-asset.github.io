/**
 * 借用記錄表 L02（COIC-L02，依學校「儀器設備校內/校外借用記錄表」，純邏輯，前後端共用）。
 * 定期輸出的紀錄清冊（17 號 Q14）：期間內有交集的固定資產借用／送修紀錄每筆一列，「簽名憑證」欄列原始單據與掃描檔是否已上傳；
 * 本期沒有紀錄的資產不印；頁底只有製表人。每學年配合年度盤點輸出一次。
 */

if (typeof module !== 'undefined' && typeof FR_SOURCE_LOAN_A === 'undefined') {
  var FR_SOURCE_LOAN_A = require('./fixedRecord.js').FR_SOURCE_LOAN_A;
  var FR_OPEN = require('./fixedRecord.js').FR_OPEN;
}

/** 每月提醒信：距上次輸出超過幾個月要提醒（設定「借用記錄表提醒月數」）。 */
var L02_REMIND_MONTHS = 12;

function l02RemindMonths(settingText) {
  const n = parseInt(settingText, 10);
  return n > 0 ? n : L02_REMIND_MONTHS;
}

function l02Date_(text) {
  const m = String(text || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? m[0] : '';
}

/** 紀錄的實際開始（建立時間＝借出或送修那天，沒有才用預計開始）與結束（歸還日期，進行中為空白）。 */
function recordSpan(rec) {
  return { start: l02Date_(rec['建立時間']) || l02Date_(rec['預計開始']), end: rec['狀態'] === FR_OPEN ? '' : l02Date_(rec['歸還日期']) };
}

/** 和期間有交集：期間前開始、期間內結束，或期末仍進行中都算。 */
function recordInPeriod(rec, from, to) {
  const s = recordSpan(rec);
  if (!s.start || s.start > to) return false;
  return !s.end || s.end >= from;
}

/** 學年起日（8 月 1 日）。 */
function academicYearStart(today) {
  const y = +today.slice(0, 4);
  return (+today.slice(5, 7) >= 8 ? y : y - 1) + '-08-01';
}

/** 預設期間：上次輸出的迄日隔天到今天；沒輸出過就從本學年 8 月 1 日起。 */
function l02DefaultPeriod(lastTo, today) {
  let from = academicYearStart(today);
  if (l02Date_(lastTo)) from = new Date(Date.parse(lastTo + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
  if (from > today) from = today;
  return { from: from, to: today };
}

/**
 * 簽名憑證：借用 A（系所物品借用）＝L05 借用證明，看借用單有沒有上傳簽核掃描檔；借用 B＝送修單或借用單掃描檔（紀錄的「簽核單」）。
 * loanScans：{ 借用單號: 掃描檔數 }；returnNos：{ 明細編號: L03 編號 }。回傳 { text, uploaded }。
 */
function recordVoucher(rec, loanScans, returnNos) {
  if (rec['來源'] === FR_SOURCE_LOAN_A) {
    const loanId = String(rec['來源編號'] || '').replace(/-\d+$/, '');
    const n = (loanScans || {})[loanId] || 0;
    // 已歸還的加上 L03 歸還收據編號（returnNos：{ 明細編號: <單號>-T<n> }）
    const l03 = (returnNos || {})[rec['來源編號']];
    return { text: 'L05 ' + loanId + (l03 ? '／L03 ' + l03 : ''), uploaded: n > 0 };
  }
  const n = String(rec['簽核單'] || '').split(',').filter(Boolean).length;
  return { text: rec['事件'] === '送修' ? '送修單' : '借用單', uploaded: n > 0 };
}

/**
 * 組表。assets：固定資產列；records：固定資產紀錄列；filter：{ from, to, custodian（保管人代號）, dept（部門代號）, event, key（只印一件）}。
 * 回傳依資產編號排序、只含有紀錄的資產：[{ asset, rows: [{ rec, voucher }] }]，每件內依開始日排序。
 */
function buildL02(assets, records, loanScans, filter, returnNos) {
  const f = filter || {};
  const byKey = {};
  (assets || []).forEach(function (a) {
    if (f.key && a['資產編號'] !== f.key) return;
    if (f.custodian && a['保管人代號'] !== f.custodian) return;
    if (f.dept && a['部門代號'] !== f.dept) return;
    byKey[a['資產編號']] = { asset: a, rows: [] };
  });
  (records || []).forEach(function (r) {
    const g = byKey[r['資產編號']];
    if (!g) return;
    if (f.event && r['事件'] !== f.event) return;
    if (f.from && f.to && !recordInPeriod(r, f.from, f.to)) return;
    g.rows.push({ rec: r, voucher: recordVoucher(r, loanScans, returnNos) });
  });
  return Object.keys(byKey).sort().map(function (k) { return byKey[k]; }).filter(function (g) { return g.rows.length; }).map(function (g) {
    g.rows.sort(function (a, b) { return recordSpan(a.rec).start.localeCompare(recordSpan(b.rec).start) || String(a.rec['紀錄編號']).localeCompare(String(b.rec['紀錄編號'])); });
    return g;
  });
}

/** 統計：件數、筆數、借用、送修、憑證未上傳、期末仍進行中。 */
function l02Summary(groups) {
  const s = { assets: (groups || []).length, records: 0, borrow: 0, repair: 0, missing: 0, open: 0 };
  (groups || []).forEach(function (g) {
    g.rows.forEach(function (x) {
      s.records++;
      if (x.rec['事件'] === '送修') s.repair++; else s.borrow++;
      if (!x.voucher.uploaded) s.missing++;
      if (x.rec['狀態'] === FR_OPEN) s.open++;
    });
  });
  return s;
}

/** 輸出編號 O＋日期－序號。 */
function nextOutputId(existingIds, dateText) {
  const prefix = 'O' + dateText + '-';
  let max = 0;
  (existingIds || []).forEach(function (id) {
    const s = String(id || '');
    if (s.indexOf(prefix) !== 0) return;
    const n = parseInt(s.slice(prefix.length), 10);
    if (n > max) max = n;
  });
  return prefix + ('00' + (max + 1)).slice(-2);
}

/** 距上次輸出幾個月（整月，沒輸出過回傳 null）。 */
function monthsSince(lastDate, today) {
  const d = l02Date_(lastDate);
  if (!d) return null;
  let m = (+today.slice(0, 4) - +d.slice(0, 4)) * 12 + (+today.slice(5, 7) - +d.slice(5, 7));
  if (+today.slice(8, 10) < +d.slice(8, 10)) m--;
  return Math.max(0, m);
}

if (typeof module !== 'undefined') {
  module.exports = {
    L02_REMIND_MONTHS, l02RemindMonths, recordSpan, recordInPeriod, academicYearStart, l02DefaultPeriod, recordVoucher, buildL02, l02Summary,
    nextOutputId, monthsSince,
  };
}
