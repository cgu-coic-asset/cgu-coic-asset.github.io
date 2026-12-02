const test = require('node:test');
const assert = require('node:assert');
const R = require('./renew.js');

const loan = (extra) => Object.assign({ '借用單號': 'L20261120-01', '狀態': '借出中', '預計歸還日': '2027-02-23', '續借次數': '' }, extra || {});

test('加月份與單號版本', () => {
  assert.strictEqual(R.addMonths('2027-02-23', 3), '2027-05-23');
  assert.strictEqual(R.addMonths('2026-11-30', 3), '2027-02-28');
  assert.strictEqual(R.addMonths('2027-11-15', 3), '2028-02-15');
  assert.strictEqual(R.baseLoanId('l20261120-01-r2'), 'L20261120-01');
  assert.strictEqual(R.currentCertId(loan()), 'L20261120-01');
  assert.strictEqual(R.currentCertId(loan({ '續借次數': '2' })), 'L20261120-01-R2');
  assert.strictEqual(R.isCertOutdated(loan({ '續借次數': '1' }), 'L20261120-01'), true);
  assert.strictEqual(R.isCertOutdated(loan({ '續借次數': '1' }), 'L20261120-01-R1'), false);
});

test('續借檢查：期限、上限、候補、逾期、照片', () => {
  const ok = R.renewCheck(loan(), { to: '2027-05-23', reason: '實驗', photoCount: 2 }, { today: '2027-02-18' });
  assert.deepStrictEqual([ok.errors, ok.times, ok.maxTo, ok.needSupervisor], [[], 1, '2027-05-23', false]);
  assert.ok(R.renewCheck(loan(), { to: '2027-05-24', reason: 'x', photoCount: 2 }, { today: '2027-02-18' }).errors[0].indexOf('最長 3 個月') !== -1);
  assert.ok(R.renewCheck(loan(), { to: '2027-03-01', reason: 'x', photoCount: 2 }, { today: '2027-02-24' }).errors[0].indexOf('逾期') !== -1);
  assert.ok(R.renewCheck(loan(), { to: '2027-03-01', reason: 'x', photoCount: 2 }, { today: '2027-02-18', waiting: true }).errors.some((e) => /候補/.test(e)));
  assert.ok(R.renewCheck(loan(), { to: '2027-03-01', reason: 'x', photoCount: 1 }, { today: '2027-02-18' }).errors.some((e) => /2～4/.test(e)));
  assert.strictEqual(R.renewCheck(loan({ '續借次數': '2' }), { to: '2027-03-01', reason: 'x', photoCount: 2 }, { today: '2027-02-18' }).needSupervisor, true);
  assert.deepStrictEqual(R.renewApproveErrors('看照片', 0).length, 1);
  assert.strictEqual(R.nextRenewRequestId(['L1-Q1', 'L1-Q2', 'L2-Q9'], 'L1'), 'L1-Q3');
});
