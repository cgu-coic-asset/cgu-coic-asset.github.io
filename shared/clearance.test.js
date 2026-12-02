const test = require('node:test');
const assert = require('node:assert');
const C = require('./clearance.js');

const loans = [
  { '借用單號': 'L1', '狀態': '借出中', '學號或職號': ' m 1234567', '借用人姓名': '王小明', '系所單位': 'AI', '身分': '學生', '借出時間': '2026-11-24 14:00:00', '預計歸還日': '2026-12-01', '續借次數': '1' },
  { '借用單號': 'L2', '狀態': '已歸還', '學號或職號': 'B0912345', '借用人姓名': '李同學', '系所單位': 'AI', '身分': '學生', '借出時間': '2026-10-01 10:00:00', '預計歸還日': '2026-11-01' },
  { '借用單號': 'L3', '狀態': '已歸還', '學號或職號': 'B0000001', '借用人姓名': '乙', '系所單位': 'AI', '身分': '學生', '借出時間': '2026-10-01', '預計歸還日': '2026-11-01' },
  { '借用單號': 'L4', '狀態': '借出中', '學號或職號': 'M1234567', '借用人姓名': '王小明', '系所單位': 'AI', '身分': '學生', '借出時間': '2026-12-01 09:00:00', '預計歸還日': '2027-01-31' },
  { '借用單號': 'L5', '狀態': '借出中', '學號或職號': 'T00321', '借用人姓名': '林老師', '系所單位': '', '身分': '教職員', '借出時間': '2026-11-18', '預計歸還日': '2026-12-18' },
];
const details = [{ '借用單號': 'L1', '狀態': '借出中', '系所內部編號': 'CB-001' }, { '借用單號': 'L1', '狀態': '已歸還', '系所內部編號': 'CB-002' },
  { '借用單號': 'L4', '狀態': '借出中', '系所內部編號': 'NX2-008' }, { '借用單號': 'L5', '狀態': '借出中', '系所內部編號': 'PROJ-001' }];
const cases = [{ '案件編號': 'A1', '來源': '借還', '來源編號': 'L2-01', '狀態': '待裁定' }, { '案件編號': 'A2', '來源': '借還', '來源編號': 'L3-01', '狀態': '已結案' }];
const temps = [{ '單號': 'T1', '狀態': '借出中', '學號或職號': 'b1', '借用人姓名': '丙', '身分': '學生', '借出日': '2026-11-01', '預計歸還日': '2026-11-10',
  '物品': JSON.stringify([{ '名稱': 'HDMI 線', '數量': 2 }, { '名稱': '延長線', '已還': '是' }]) }];

test('學號正規化', () => {
  assert.strictEqual(C.normalizeStudentId(' m 123 4567 '), 'M1234567');
});

test('組清單：借出中、已還但有未結案件、臨時借用；結案的不列', () => {
  const rows = C.buildClearance(loans, details, cases, temps, '2026-12-02');
  assert.deepStrictEqual(rows.map((r) => r.id), ['L1', 'L2', 'L4', 'L5', 'T1']);
  const l1 = rows[0];
  assert.deepStrictEqual([l1['學號'], l1['物品'].join(), l1['逾期天數'], l1['續借'], l1['借出日']], ['M1234567', 'CB-001', 1, 'R1', '2026-11-24']);
  assert.deepStrictEqual([rows[1]['物品'].length, rows[1]['案件'][0]['狀態'], rows[1]['應還日']], [0, '待裁定', '']);
  assert.deepStrictEqual([rows[4].temp, rows[4]['物品'].join(), rows[4]['逾期天數'], rows[4]['學號']], [true, 'HDMI 線×2', 22, 'B1']);
  assert.deepStrictEqual(C.clearanceStats(rows), { people: 4, loans: 5, items: 4, overdue: 2, cases: 1 });
});

test('篩選、搜尋與排序', () => {
  const rows = C.buildClearance(loans, details, cases, temps, '2026-12-02');
  assert.deepStrictEqual(C.filterClearance(rows, { overdue: true }).map((r) => r.id), ['L1', 'T1']);
  assert.deepStrictEqual(C.filterClearance(rows, { cases: true }).map((r) => r.id), ['L2']);
  assert.deepStrictEqual(C.filterClearance(rows, { identity: '教職員' }).map((r) => r.id), ['L5']);
  assert.deepStrictEqual(C.filterClearance(rows, { q: 'm1234567' }).map((r) => r.id), ['L1', 'L4']);
  assert.deepStrictEqual(C.filterClearance(rows, { q: '林老' }).map((r) => r.id), ['L5']);
  assert.deepStrictEqual(C.filterClearance(rows, { temp: false }).length, 4);
  assert.deepStrictEqual(C.sortClearance(rows, '學號').map((r) => r.id), ['L2', 'T1', 'L1', 'L4', 'L5']);
  assert.deepStrictEqual(C.sortClearance(rows, '應還日', true).map((r) => r.id)[0], 'L4');
  const csv = C.clearanceCsvRows(C.sortClearance(rows, '學號'));
  assert.deepStrictEqual([csv[0]['序號'], csv[0]['未結案件'], csv[1]['單號']], [1, 'A1 待裁定', 'T1（臨時借用）']);
});
