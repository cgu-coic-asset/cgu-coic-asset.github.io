const test = require('node:test');
const assert = require('node:assert');
const inv = require('./inventory.js');
const { filterAssets } = require('./assetList.js');

test('照片格：固定資產三張；保管品、系所物品一張；連結固定資產的系所物品三張', () => {
  assert.deepStrictEqual(inv.inventoryPhotoSlots('FIXED', {}), ['全貌', '編號貼紙', '廠牌型號']);
  assert.deepStrictEqual(inv.inventoryPhotoSlots('CUSTODY', {}), ['全貌']);
  assert.deepStrictEqual(inv.inventoryPhotoSlots('ITEM', { '資產編號': '' }), ['全貌']);
  assert.strictEqual(inv.inventoryPhotoSlots('ITEM', { '資產編號': '0343360037' }).length, 3);
});

test('範圍：只留四個欄位，說明用中文，經管人換成姓名', () => {
  const f = inv.cleanScope({ '部門代號': 'D000', q: '筆電', '經管人': 'a@b.c', '狀態': '在庫', '位置': ' ' });
  assert.deepStrictEqual(f, { '部門代號': 'D000', '經管人': 'a@b.c' });
  assert.strictEqual(inv.scopeText(f, [{ email: 'a@b.c', name: '王' }]), '部門 D000、經管人 王');
  assert.strictEqual(inv.scopeText({}), '全部');
});

test('批次編號：同一天接續', () => {
  assert.strictEqual(inv.nextBatchId([], '20261116'), 'B20261116-01');
  assert.strictEqual(inv.nextBatchId(['B20261116-01', 'B20261116-03', 'B20261101-09'], '20261116'), 'B20261116-04');
});

const R = (key, result, extra) => Object.assign({ '結果編號': 'R' + key, '批次編號': 'B1', '資產鍵': key, '結果': result, '盤點時間': '2026-11-16 10:00:00', '方式': '現場', '狀態': '有效' }, extra);

test('最新結果：同一件以最後一次為準；其他批次不算', () => {
  const rows = [R('A', '找不到'), R('A', '正常', { '結果編號': 'RA2', '盤點時間': '2026-11-16 11:00:00' }), R('B', '正常', { '批次編號': 'B2' })];
  const latest = inv.latestResults(rows, 'B1');
  assert.strictEqual(latest['A']['結果'], '正常');
  assert.strictEqual(latest['B'], undefined);
});

test('狀態與統計：未盤、已盤、自行、退回、異常、範圍外', () => {
  const results = {
    A: R('A', '正常'), B: R('B', '損壞', { '方式': '自行' }), C: R('C', '正常', { '方式': '自行', '狀態': '退回' }), X: R('X', '正常'),
  };
  const s = inv.batchStats(['A', 'B', 'C', 'D'], results);
  assert.deepStrictEqual([s.total, s.done, s.self, s.rejected, s.abnormal], [4, 2, 1, 1, 1]);
  assert.deepStrictEqual(s.missing, ['C', 'D']);
  assert.deepStrictEqual(s.extra, ['X']);
  assert.strictEqual(inv.inventoryState(undefined), '');
  assert.strictEqual(inv.matchInventoryFilter('未盤', results.C, true), true);
  assert.strictEqual(inv.matchInventoryFilter('未盤', undefined, false), false);
  assert.strictEqual(inv.matchInventoryFilter('自行', results.B, true), true);
  assert.strictEqual(inv.matchInventoryFilter('異常', results.C, true), false);
});

test('資產清單篩選：盤點狀態（本次批次）', () => {
  const rows = [
    { '資產編號': 'A', '增值次數': '0' }, { '資產編號': 'B', '增值次數': '0' }, { '資產編號': 'C', '增值次數': '0' },
  ];
  const info = { results: { A: R('A', '正常'), B: R('B', '找不到', { '方式': '自行' }) }, scope: { A: true, B: true, C: true } };
  const keys = (f) => filterAssets('FIXED', rows, f, '', {}, info).map((r) => r['資產編號']);
  assert.deepStrictEqual(keys({ '盤點': '已盤' }), ['A', 'B']);
  assert.deepStrictEqual(keys({ '盤點': '未盤' }), ['C']);
  assert.deepStrictEqual(keys({ '盤點': '自行' }), ['B']);
  assert.deepStrictEqual(keys({ '盤點': '異常' }), ['B']);
  assert.deepStrictEqual(keys({ '盤點': '未盤' }).length + keys({ '盤點': '已盤' }).length, 3);
  assert.deepStrictEqual(filterAssets('FIXED', rows, { '盤點': '未盤' }, '', {}, null).length, 0, '沒有批次就沒有未盤');
});

test('保管品建議結果與輸入檢查', () => {
  assert.strictEqual(inv.suggestCustodyResult('10', '10'), '正常');
  assert.strictEqual(inv.suggestCustodyResult('8', '10'), '數量不符');
  assert.strictEqual(inv.suggestCustodyResult('0', '10'), '找不到');
  assert.strictEqual(inv.suggestCustodyResult('x', '10'), null);
  assert.strictEqual(inv.validateInventoryInput('FIXED', {}, { result: '正常', photoCount: 2 }), '需要 3 張照片，目前 2 張；拍不到請填原因（送 Super 核可）');
  assert.strictEqual(inv.validateInventoryInput('FIXED', {}, { result: '正常', photoCount: 2, shortReason: '機櫃內拍不到標籤' }), '');
  assert.strictEqual(inv.validateInventoryInput('FIXED', {}, { result: '正常', photoCount: 0, shortReason: 'x' }), '至少要拍 1 張照片');
  assert.strictEqual(inv.validateInventoryInput('FIXED', {}, { result: '壞掉', photoCount: 3 }), '請選擇盤點結果');
  assert.strictEqual(inv.validateInventoryInput('CUSTODY', {}, { result: '正常', photoCount: 1, quantity: '' }), '請填實際數量（整數）');
  assert.strictEqual(inv.validateInventoryInput('CUSTODY', {}, { result: '正常', photoCount: 1, quantity: '3' }), '');
});

test('照片不足：Super 以外待核可；待核可不算已盤也不算未盤', () => {
  assert.strictEqual(inv.resultStatusFor('FIXED', {}, 3, false), '有效');
  assert.strictEqual(inv.resultStatusFor('FIXED', {}, 2, false), '待核可');
  assert.strictEqual(inv.resultStatusFor('FIXED', {}, 2, true), '有效');
  const results = { A: R('A', '正常', { '狀態': '待核可' }), B: R('B', '正常') };
  const s = inv.batchStats(['A', 'B', 'C'], results);
  assert.deepStrictEqual([s.done, s.pending, s.missing], [1, ['A'], ['C']]);
  assert.strictEqual(inv.matchInventoryFilter('未盤', results.A, true), false);
  assert.strictEqual(inv.matchInventoryFilter('待核可', results.A, true), true);
});

test('作廢批次的結果當作沒有；補盤範圍用資產鍵；最近盤點依其他批次重算', () => {
  assert.strictEqual(inv.inventoryState(R('A', '正常', { '狀態': '作廢' })), '');
  const scope = inv.cleanScope({ '資產鍵': ['A', ' B ', 'A', ''], '部門代號': 'D1' });
  assert.deepStrictEqual(scope, { '部門代號': 'D1', '資產鍵': ['A', 'B'] });
  assert.strictEqual(inv.scopeText(scope), '部門 D1、指定 2 件');
  assert.strictEqual(inv.followUpName('2026 年度固定資產盤點'), '2026 年度固定資產盤點（補盤）');
  assert.strictEqual(inv.followUpName('X（補盤）'), 'X（補盤）');
  const rows = [{ '資產編號': 'A', '增值次數': '0' }, { '資產編號': 'B', '增值次數': '0' }, { '資產編號': 'C', '增值次數': '0' }];
  assert.deepStrictEqual(filterAssets('FIXED', rows, scope.資產鍵 ? { '資產鍵': scope['資產鍵'] } : {}, '').map((r) => r['資產編號']), ['A', 'B']);
  const all = [
    Object.assign(R('A', '損壞', { '盤點時間': '2026-01-01 10:00:00' }), { '類型': 'FIXED' }),
    Object.assign(R('A', '正常', { '盤點時間': '2026-12-01 10:00:00', '狀態': '作廢' }), { '類型': 'FIXED' }),
    Object.assign(R('A', '正常', { '盤點時間': '2026-06-01 10:00:00', '狀態': '待核可' }), { '類型': 'FIXED' }),
  ];
  const last = inv.lastValidResults(all, 'FIXED', ['A', 'B']);
  assert.strictEqual(last.A['結果'], '損壞');
  assert.strictEqual(last.B, null);
});

test('先勾選後補照片：待補照片不算已盤、不算未盤、單獨統計；不能附照片', () => {
  const results = { A: R('A', '正常', { '狀態': '待補照片' }), B: R('B', '正常') };
  const s = inv.batchStats(['A', 'B', 'C'], results);
  assert.deepStrictEqual([s.done, s.needPhoto, s.missing], [1, ['A'], ['C']]);
  assert.strictEqual(inv.inventoryState(results.A), '待補照片');
  assert.strictEqual(inv.matchInventoryFilter('未盤', results.A, true), false);
  assert.strictEqual(inv.matchInventoryFilter('待補照片', results.A, true), true);
  assert.strictEqual(inv.validateInventoryInput('FIXED', {}, { result: '正常', photoCount: 0, photoLater: true }), '');
  assert.strictEqual(inv.validateInventoryInput('FIXED', {}, { result: '正常', photoCount: 1, photoLater: true }), '先勾選、照片之後補時不要附照片');
});

test('待補照片只是佔位：晚到但時間較早的完整結果仍取代它；佔位不蓋掉已盤', () => {
  const mark = R('A', '正常', { '結果編號': 'RA9', '狀態': '待補照片', '盤點時間': '2026-12-04 13:00:00' });
  const late = R('A', '正常', { '結果編號': 'RA1', '盤點時間': '2026-12-04 10:00:00' });
  assert.strictEqual(inv.latestResults([mark, late], 'B1')['A'], late);
  assert.strictEqual(inv.latestResults([late, mark], 'B1')['A'], late);
  const rejected = R('A', '正常', { '狀態': '退回', '盤點時間': '2026-12-04 09:00:00' });
  assert.strictEqual(inv.latestResults([rejected, mark], 'B1')['A'], mark, '退回後再標待補照片：以標記為準');
});

test('盤點照片設定：保管品、系所物品可不拍，固定資產一律三張', () => {
  assert.strictEqual(inv.inventoryPhotoOn('要'), true);
  assert.strictEqual(inv.inventoryPhotoOn(''), false);
  assert.strictEqual(inv.inventoryPhotoOn('不要'), false);
  assert.strictEqual(inv.requiredPhotoCount('FIXED', {}, false), 3);
  assert.strictEqual(inv.requiredPhotoCount('ITEM', { '資產編號': '3140101-03' }, false), 3, '連結固定資產的系所物品照固定資產');
  assert.strictEqual(inv.requiredPhotoCount('ITEM', {}, false), 0);
  assert.strictEqual(inv.requiredPhotoCount('CUSTODY', {}, false), 0);
  assert.strictEqual(inv.requiredPhotoCount('CUSTODY', {}, true), 1);
  assert.strictEqual(inv.requiredPhotoCount('CUSTODY', {}), 1, '沒給設定時照舊要拍');
  assert.strictEqual(inv.validateInventoryInput('CUSTODY', {}, { result: '正常', photoCount: 0, quantity: '3', photoOn: false }), '');
  assert.strictEqual(inv.validateInventoryInput('CUSTODY', {}, { result: '正常', photoCount: 0, quantity: '3', photoOn: true }), '至少要拍 1 張照片');
  assert.strictEqual(inv.validateInventoryInput('ITEM', {}, { result: '正常', photoCount: 0, photoOn: false }), '');
  assert.strictEqual(inv.validateInventoryInput('FIXED', {}, { result: '正常', photoCount: 0, photoOn: false }), '至少要拍 1 張照片');
  assert.strictEqual(inv.resultStatusFor('CUSTODY', {}, 0, false, false), '有效');
  assert.strictEqual(inv.resultStatusFor('FIXED', {}, 0, false, false), '待核可');
});

test('不拍照直接算已盤的數量', () => {
  assert.strictEqual(inv.quickQuantity('CUSTODY', { '帳面數量': 5 }, '正常'), '5');
  assert.strictEqual(inv.quickQuantity('CUSTODY', { '帳面數量': 5 }, '找不到'), '0');
  assert.strictEqual(inv.quickQuantity('CUSTODY', { '帳面數量': 5 }, '數量不符'), null);
  assert.strictEqual(inv.quickQuantity('CUSTODY', { '帳面數量': '' }, '正常'), null);
  assert.strictEqual(inv.quickQuantity('ITEM', {}, '正常'), '');
});
