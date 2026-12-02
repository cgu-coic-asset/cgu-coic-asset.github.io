const test = require('node:test');
const assert = require('node:assert');
const W = require('./waitlist.js');

const e = (id, t, name, qty, st, phone) => ({ '候補編號': id, '登記時間': t, '名稱': name, '規格': '', '件數': String(qty), '狀態': st || '等待中', '手機': phone || '0912345678' });

test('候補登記檢查', () => {
  assert.strictEqual(W.validateWaitRequest({}).errors.length, 4);
  const ok = W.validateWaitRequest({ '名稱': 'Chromebook', '借用人姓名': '王', '手機': '0912345678', 'Email': 'a@b.tw', '件數': '99' });
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(ok.data['件數'], 20);
  assert.strictEqual(W.nextWaitId(['W20261202-04'], '20261202'), 'W20261202-05');
});

test('同手機限制、人數統計、擋續借', () => {
  const list = [e('W1', '2026-12-01 10:00', 'CB', 1), e('W2', '2026-12-01 11:00', 'NX', 2), e('W3', '2026-12-01 12:00', 'CB', 1, '已取消')];
  assert.deepStrictEqual(W.waitPhoneCheck(list, '0912-345678', 'CB', ''), { count: 2, dup: true });
  assert.deepStrictEqual(W.waitCounts(list), { 'CB\n': { people: 1, qty: 1 }, 'NX\n': { people: 1, qty: 2 } });
  assert.strictEqual(W.hasWaiting(list, 'CB', ''), true);
  assert.strictEqual(W.hasWaiting(list, 'HDMI', ''), false);
});

test('通知順序：先登記先通知，件數不夠先跳過', () => {
  const list = [e('W1', '2026-12-01 10:00', 'CB', 2), e('W2', '2026-12-01 11:00', 'CB', 1), e('W3', '2026-12-01 12:00', 'CB', 1), e('W4', '2026-12-01 09:00', 'NX', 1, '已通知')];
  assert.deepStrictEqual(W.waitNotifyPlan(list, { 'CB\n': 1 }).map((x) => x['候補編號']), ['W2']);
  assert.deepStrictEqual(W.waitNotifyPlan(list, { 'CB\n': 3 }).map((x) => x['候補編號']), ['W1', 'W2']);
  assert.deepStrictEqual(W.waitNotifyPlan(list, { 'NX\n': 5 }), []);
});

test('過期與通知信', () => {
  assert.strictEqual(W.isWaitExpired(e('W1', '2026-10-01 10:00', 'CB', 1), '2026-12-01', '60'), true);
  assert.strictEqual(W.isWaitExpired(e('W1', '2026-10-02 10:00', 'CB', 1), '2026-12-01', '60'), false);
  const m = W.waitMail(Object.assign(e('W9', '', 'Chromebook', 1), { '借用人姓名': '王' }), 'https://x/');
  assert.ok(/Chromebook/.test(m.subject) && /W9/.test(m.body) && /https:\/\/x\//.test(m.body));
});

test('通知後保留 48 小時：期間不通知下一位', () => {
  const list = [Object.assign(e('W1', '2026-12-01 10:00', 'CB', 1, '已通知'), { '通知時間': '2026-12-02 09:00:00' }), e('W2', '2026-12-01 11:00', 'CB', 1)];
  const held = W.waitHeld(list, '2026-12-03 08:00:00');
  assert.deepStrictEqual(held, { 'CB\n': 1 });
  assert.deepStrictEqual(W.waitNotifyPlan(list, W.waitAvailable({ 'CB\n': 1 }, held)), []);
  assert.deepStrictEqual(W.waitHeld(list, '2026-12-04 09:00:00'), {});
});
