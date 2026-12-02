/**
 * 未歸還清單（M2-18，離校清查，純邏輯，前後端共用）：全部還沒還、或還有未結異常案件的借用單，每張一列；
 * 建檔期間的臨時借用單（借出中）也列入。學號一律轉大寫、去空白。給系秘（「查詢」角色）、Admin、Super 用。
 */

if (typeof module !== 'undefined' && typeof normalizeDate === 'undefined') {
  var normalizeDate = require('./loan.js').normalizeDate;
  var daysBetween = require('./loan.js').daysBetween;
  var LOAN_OUT = require('./loan.js').LOAN_OUT;
  var DETAIL_OUT = require('./loan.js').DETAIL_OUT;
  var isCaseOpen = require('./cases.js').isCaseOpen;
  var caseLoanId = require('./cases.js').caseLoanId;
  var TEMP_OUT = require('./tempLoan.js').TEMP_OUT;
  var tempItemsOf = require('./tempLoan.js').tempItemsOf;
}

var CLEARANCE_SORTS = ['學號', '姓名', '借出日', '應還日', '系所'];

/** 學號正規化：轉大寫、去掉所有空白。 */
function normalizeStudentId(text) {
  return String(text || '').toUpperCase().replace(/\s+/g, '');
}

/**
 * 組清單。loans、details：借用單與明細；cases：異常案件；temps：臨時借用單；today：yyyy-mm-dd。
 * 每列：{ id, temp, 學號, 姓名, 系所, 身分, 物品: [編號], 借出日, 應還日, 逾期天數, 案件: [{ id, 狀態 }], 續借 }。
 */
function buildClearance(loans, details, cases, temps, today) {
  const caseByLoan = {};
  (cases || []).forEach(function (c) {
    const lid = caseLoanId(c);
    if (lid && isCaseOpen(c)) (caseByLoan[lid] = caseByLoan[lid] || []).push({ id: c['案件編號'], 狀態: c['狀態'] || '處理中' });
  });
  const outByLoan = {};
  (details || []).forEach(function (d) {
    if (d['狀態'] === DETAIL_OUT) (outByLoan[d['借用單號']] = outByLoan[d['借用單號']] || []).push(d['系所內部編號'] || d['資產鍵']);
  });
  const overdueDays = function (due, open) {
    return open && normalizeDate(due) && due < today ? daysBetween(due, today) : 0;
  };
  const rows = [];
  (loans || []).forEach(function (l) {
    const id = l['借用單號'];
    const out = l['狀態'] === LOAN_OUT;
    const cs = caseByLoan[id] || [];
    if (!out && !cs.length) return;
    const n = parseInt(l['續借次數'], 10) || 0;
    rows.push({
      id: id, temp: false, 學號: normalizeStudentId(l['學號或職號']), 姓名: String(l['借用人姓名'] || '').trim(), 系所: l['系所單位'] || '', 身分: l['身分'] || '',
      物品: out ? (outByLoan[id] || []) : [], 借出日: String(l['借出時間'] || '').slice(0, 10), 應還日: out ? l['預計歸還日'] || '' : '',
      逾期天數: overdueDays(l['預計歸還日'], out), 案件: cs, 續借: n ? 'R' + n : '',
    });
  });
  (temps || []).forEach(function (t) {
    if (t['狀態'] !== TEMP_OUT) return;
    const items = tempItemsOf(t).filter(function (i) { return i['已還'] !== '是'; });
    rows.push({
      id: t['單號'], temp: true, 學號: normalizeStudentId(t['學號或職號']), 姓名: String(t['借用人姓名'] || '').trim(), 系所: t['系所單位'] || '', 身分: t['身分'] || '',
      物品: items.map(function (i) { return (i['編號'] || i['名稱']) + (i['數量'] > 1 ? '×' + i['數量'] : ''); }), 借出日: t['借出日'] || '', 應還日: t['預計歸還日'] || '',
      逾期天數: overdueDays(t['預計歸還日'], true), 案件: [], 續借: '',
    });
  });
  return rows;
}

/** 依畫面條件篩選。f：{ q（學號或姓名）, overdue, cases, identity, temp（false＝不含臨時借用）}。 */
function filterClearance(rows, f) {
  const o = f || {};
  const q = normalizeStudentId(o.q);
  return (rows || []).filter(function (r) {
    if (o.overdue && !r['逾期天數']) return false;
    if (o.cases && !r['案件'].length) return false;
    if (o.identity && r['身分'] !== o.identity) return false;
    if (o.temp === false && r.temp) return false;
    if (q && r['學號'].indexOf(q) === -1 && normalizeStudentId(r['姓名']).indexOf(q) === -1) return false;
    return true;
  });
}

/** 排序：key 是 CLEARANCE_SORTS 之一，desc 反向；同值依學號、單號，學號相同的會相鄰。 */
function sortClearance(rows, key, desc) {
  const k = CLEARANCE_SORTS.indexOf(key) === -1 ? '學號' : key;
  const field = { 學號: '學號', 姓名: '姓名', 借出日: '借出日', 應還日: '應還日', 系所: '系所' }[k];
  const cmp = function (a, b) { return String(a || '').localeCompare(String(b || ''), 'zh-Hant'); };
  return (rows || []).slice().sort(function (a, b) {
    const main = cmp(a[field], b[field]) * (desc ? -1 : 1);
    return main || cmp(a['學號'], b['學號']) || cmp(a.id, b.id);
  });
}

/** 統計：人數（學號，沒有學號用姓名）、張數、件數、逾期張數、未結案件數。 */
function clearanceStats(rows) {
  const people = {};
  let items = 0, overdue = 0, cases = 0;
  (rows || []).forEach(function (r) {
    people[r['學號'] || 'N:' + r['姓名']] = true;
    items += r['物品'].length;
    if (r['逾期天數']) overdue++;
    cases += r['案件'].length;
  });
  return { people: Object.keys(people).length, loans: (rows || []).length, items: items, overdue: overdue, cases: cases };
}

/** CSV 用的列（依目前排序）。 */
function clearanceCsvRows(rows) {
  return (rows || []).map(function (r, i) {
    return {
      '序號': i + 1, '學號或職號': r['學號'], '姓名': r['姓名'], '系所': r['系所'], '身分': r['身分'], '單號': r.id + (r.temp ? '（臨時借用）' : ''),
      '未還物品': r['物品'].join('、'), '借出日': r['借出日'], '應還日': r['應還日'], '逾期天數': r['逾期天數'] || '',
      '未結案件': r['案件'].map(function (c) { return c.id + ' ' + c['狀態']; }).join('、'), '續借': r['續借'], '核對': '',
    };
  });
}
var CLEARANCE_CSV_COLUMNS = ['序號', '學號或職號', '姓名', '系所', '身分', '單號', '未還物品', '借出日', '應還日', '逾期天數', '未結案件', '續借', '核對'];

if (typeof module !== 'undefined') {
  module.exports = {
    CLEARANCE_SORTS, CLEARANCE_CSV_COLUMNS, normalizeStudentId, buildClearance, filterClearance, sortClearance, clearanceStats, clearanceCsvRows,
  };
}
