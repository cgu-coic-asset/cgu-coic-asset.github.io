const test = require('node:test');
const assert = require('node:assert');
const T = require('./l02.js');

const rec = (id, key, start, end, extra) => Object.assign({ '紀錄編號': id, '資產編號': key, '事件': '借用', '建立時間': start + ' 10:00:00',
  '狀態': end ? '已歸還' : '進行中', '歸還日期': end || '', '來源': '手動', '簽核單': '' }, extra || {});

test('期間交集：期間前借出期間內還、期末仍借出都算', () => {
  const from = '2026-08-01', to = '2027-07-31';
  assert.strictEqual(T.recordInPeriod(rec('a', 'X', '2026-07-20', '2026-08-05'), from, to), true);
  assert.strictEqual(T.recordInPeriod(rec('b', 'X', '2026-07-01', '2026-07-31'), from, to), false);
  assert.strictEqual(T.recordInPeriod(rec('c', 'X', '2025-01-01', ''), from, to), true);
  assert.strictEqual(T.recordInPeriod(rec('d', 'X', '2027-08-01', ''), from, to), false);
});

test('預設期間與學年', () => {
  assert.strictEqual(T.academicYearStart('2027-03-05'), '2026-08-01');
  assert.strictEqual(T.academicYearStart('2026-08-01'), '2026-08-01');
  assert.deepStrictEqual(T.l02DefaultPeriod('', '2026-12-02'), { from: '2026-08-01', to: '2026-12-02' });
  assert.deepStrictEqual(T.l02DefaultPeriod('2026-11-30', '2026-12-02'), { from: '2026-12-01', to: '2026-12-02' });
  assert.deepStrictEqual(T.l02DefaultPeriod('2026-12-02', '2026-12-02'), { from: '2026-12-02', to: '2026-12-02' });
});

test('憑證：借用 A 看借用單掃描、借用 B 看紀錄簽核單', () => {
  assert.deepStrictEqual(T.recordVoucher(rec('a', 'X', '2026-09-01', '', { '來源': '系所物品借用', '來源編號': 'L20260901-03-02' }), { 'L20260901-03': 1 }), { text: 'L05 L20260901-03', uploaded: true });
  assert.deepStrictEqual(T.recordVoucher(rec('b', 'X', '2026-09-01', '', { '事件': '送修' }), {}), { text: '送修單', uploaded: false });
  assert.strictEqual(T.recordVoucher(rec('c', 'X', '2026-09-01', '', { '簽核單': 'f1' }), {}).uploaded, true);
});

test('組表：只印有紀錄的資產、篩保管人與事件、統計缺漏', () => {
  const assets = [{ '資產編號': '002', '保管人代號': 'A1', '部門代號': 'D1' }, { '資產編號': '001', '保管人代號': 'A1', '部門代號': 'D1' }, { '資產編號': '003', '保管人代號': 'B2', '部門代號': 'D1' }];
  const records = [rec('h2', '001', '2026-10-01', '2026-10-05', { '簽核單': 'f' }), rec('h1', '001', '2026-09-01', ''), rec('h3', '003', '2026-09-01', '', { '事件': '送修' }),
    rec('h4', '002', '2025-01-01', '2025-02-01')];
  const g = T.buildL02(assets, records, {}, { from: '2026-08-01', to: '2027-07-31' });
  assert.deepStrictEqual(g.map((x) => [x.asset['資產編號'], x.rows.map((r) => r.rec['紀錄編號']).join()]), [['001', 'h1,h2'], ['003', 'h3']]);
  assert.deepStrictEqual(T.l02Summary(g), { assets: 2, records: 3, borrow: 2, repair: 1, missing: 2, open: 2 });
  assert.strictEqual(T.buildL02(assets, records, {}, { from: '2026-08-01', to: '2027-07-31', custodian: 'A1' }).length, 1);
  assert.strictEqual(T.buildL02(assets, records, {}, { from: '2026-08-01', to: '2027-07-31', event: '送修' })[0].asset['資產編號'], '003');
  assert.strictEqual(T.buildL02(assets, records, {}, { key: '002' })[0].rows.length, 1);
});

test('輸出編號與距上次輸出月數', () => {
  assert.strictEqual(T.nextOutputId(['O20270805-01'], '20270805'), 'O20270805-02');
  assert.strictEqual(T.monthsSince('2026-08-05', '2027-08-05'), 12);
  assert.strictEqual(T.monthsSince('2026-08-05', '2027-08-04'), 11);
  assert.strictEqual(T.monthsSince('', '2027-08-04'), null);
});
