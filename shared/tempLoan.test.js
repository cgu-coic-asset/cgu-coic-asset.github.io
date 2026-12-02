const test = require('node:test');
const assert = require('node:assert');
const T = require('./tempLoan.js');

test('臨時借用單號與開關', () => {
  assert.strictEqual(T.nextTempId(['T20261202-03', 'L20261202-09'], '20261202'), 'T20261202-04');
  assert.strictEqual(T.tempEnabled(''), true);
  assert.strictEqual(T.tempEnabled('關'), false);
});

test('臨時借用檢查：姓名、日期、至少一件', () => {
  const bad = T.validateTempLoan({ items: [{ '名稱': ' ' }] }, '2026-12-02');
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(bad.errors.length, 4);
  const ok = T.validateTempLoan({ '借用人姓名': ' 王小明 ', '借出日': '2026/12/2', '預計歸還日': '2026-12-09',
    items: [{ '名稱': 'HDMI 線', '數量': '3' }, { '名稱': '筆電', '類型': 'FIXED', '鍵': '0343360037', '編號': '0343360037', '數量': 0 }, { '名稱': '' }] }, '2026-12-02');
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(ok.data['借用人姓名'], '王小明');
  assert.strictEqual(ok.data['借出日'], '2026-12-02');
  assert.deepStrictEqual(ok.items.map((i) => [i['名稱'], i['數量'], i['類型']]), [['HDMI 線', 3, ''], ['筆電', 1, 'FIXED']]);
  assert.ok(T.validateTempLoan({ '借用人姓名': 'a', '借出日': '2026-12-05', '預計歸還日': '2026-12-01', items: [{ '名稱': 'x' }] }).errors.length);
});

test('臨時借用狀態與統計', () => {
  const items = [{ '名稱': 'HDMI 線', '規格': '', '數量': 2, '類型': '', '已還': '' }, { '名稱': '筆電', '規格': 'X1', '數量': 1, '類型': 'FIXED', '編號': '034', '已還': '是' }];
  assert.strictEqual(T.tempStatusFor(items, '借出中'), '借出中');
  assert.strictEqual(T.tempStatusFor(items.map((i) => Object.assign({}, i, { '已還': '是' })), '借出中'), '已歸還');
  assert.strictEqual(T.tempStatusFor(items, '已作廢'), '已作廢');
  const loans = [
    { '單號': 'T1', '狀態': '借出中', '預計歸還日': '2026-12-01', items },
    { '單號': 'T2', '狀態': '借出中', '預計歸還日': '2026-12-31', '物品': JSON.stringify([{ '名稱': 'HDMI 線', '數量': 1, '類型': 'ITEM', '編號': 'HDMI-001' }]) },
    { '單號': 'T3', '狀態': '已歸還', '預計歸還日': '2026-11-01', items },
  ];
  const s = T.tempStats(loans, '2026-12-02');
  assert.deepStrictEqual([s.open, s.overdue, s.qtyOut], [2, 1, 3]);
  assert.deepStrictEqual(s.groups.map((g) => [g.name, g.qty, g.linked, g.free, g.loans.join()]), [['HDMI 線', 3, 1, 2, 'T1,T2']]);
});
