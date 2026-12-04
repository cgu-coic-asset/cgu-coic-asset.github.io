const test = require('node:test');
const assert = require('node:assert');
const L = require('./loan.js');

const GOOD = {
  '身分': '學生', '借用人姓名': ' 王小明 ', '指導教授': '陳大文', '學號或職號': 'B1234567', '系所單位': '資工系', '手機': '0912-345678', 'Email': 'a@b.edu.tw',
  '用途': '專題', '使用地點': '301 教室', '預計借出日': '2026/11/20', '預計歸還日': '2026-11-27', items: ['I000001', 'i000001', 'I000002', 'x'],
};

test('借用單號同一天接續', () => {
  assert.strictEqual(L.nextLoanId([], '20261116'), 'L20261116-01');
  assert.strictEqual(L.nextLoanId(['L20261116-07', 'L20261115-20'], '20261116'), 'L20261116-08');
});

test('日期正規化', () => {
  assert.strictEqual(L.normalizeDate('2026/1/5'), '2026-01-05');
  assert.strictEqual(L.normalizeDate('2026-02-30'), '');
  assert.strictEqual(L.normalizeDate('abc'), '');
  assert.strictEqual(L.daysBetween('2026-11-20', '2026-11-27'), 7);
});

test('申請檢查：正常內容整理後通過，物品去重並忽略不合法 ID', () => {
  const r = L.validateLoanRequest(GOOD, '2026-11-16');
  assert.deepStrictEqual(r.errors, []);
  assert.strictEqual(r.data['借用人姓名'], '王小明');
  assert.strictEqual(r.data['預計借出日'], '2026-11-20');
  assert.deepStrictEqual(r.items, ['I000001', 'I000002']);
});

test('申請檢查：身分、指導教授（學生必填、教職員清空）、分機', () => {
  const staff = L.validateLoanRequest(Object.assign({}, GOOD, { '身分': '教職員', '指導教授': '某人', '分機': '5891' }), '2026-11-16');
  assert.deepStrictEqual(staff.errors, []);
  assert.strictEqual(staff.data['指導教授'], '');
  assert.strictEqual(staff.data['分機'], '5891');
  const r = L.validateLoanRequest(Object.assign({}, GOOD, { '指導教授': '', '分機': 'abc' }), '2026-11-16');
  assert.ok(r.errors.indexOf('學生請填寫指導教授') !== -1);
  assert.ok(r.errors.indexOf('分機只能是數字') !== -1);
  assert.ok(L.validateLoanRequest(Object.assign({}, GOOD, { '身分': '' }), '2026-11-16').errors.indexOf('請填寫身分') !== -1);
  assert.ok(L.validateLoanRequest(Object.assign({}, GOOD, { '身分': '校友' }), '2026-11-16').errors.indexOf('身分請選學生或教職員') !== -1);
});

test('申請檢查：缺欄位、格式、日期、件數', () => {
  const bad = Object.assign({}, GOOD, { '借用人姓名': '', '手機': '12', 'Email': 'nope', '學號或職號': 'b-1', '預計借出日': '2026-11-10', items: [] });
  const r = L.validateLoanRequest(bad, '2026-11-16');
  ['請填寫借用人姓名', '手機格式不正確（例：0912345678）', 'Email 格式不正確', '學號或職號只能是英數字', '預計借出日不能早於今天', '請至少選一件物品']
    .forEach((m) => assert.ok(r.errors.indexOf(m) !== -1, m));
  assert.ok(L.validateLoanRequest(Object.assign({}, GOOD, { '預計歸還日': '2026-11-19' }), '2026-11-16').errors.indexOf('預計歸還日不能早於借出日') !== -1);
  assert.ok(L.validateLoanRequest(Object.assign({}, GOOD, { '預計歸還日': '2027-03-01' }), '2026-11-16').errors.indexOf('借用最多 90 天') !== -1);
  const many = Object.assign({}, GOOD, { items: Array.from({ length: 21 }, (_, i) => 'I' + ('000000' + (i + 1)).slice(-6)) });
  assert.ok(L.validateLoanRequest(many, '2026-11-16').errors.indexOf('一張借用單最多 20 件') !== -1);
});

test('給申請人看的借用單不含系統欄位', () => {
  const out = L.loanForApplicant({ '借用單號': 'L1', '狀態': '申請中', '申請時間': 't', '借用人姓名': '王', '建立者': 'x', '版本': '1', '已遮蔽': '' },
    [{ '明細編號': 'D1', '系所內部編號': 'CB-001', '名稱': 'Chromebook', '狀態': '申請中', '借出經手人': 'admin@x' }]);
  assert.strictEqual(out['建立者'], undefined);
  assert.strictEqual(out.details[0]['系所編號'], 'CB-001');
  assert.strictEqual(out.details[0]['借出經手人'], undefined);
});

test('防機器人：隱藏欄位有值、填太快、沒有時間都擋', () => {
  assert.strictEqual(L.botCheck({ hp: '', elapsed: 30 }), '');
  assert.ok(L.botCheck({ hp: 'http://spam', elapsed: 30 }));
  assert.strictEqual(L.botCheck({ hp: '', elapsed: 2 }), '請確認資料後再按一次送出');
  assert.ok(L.botCheck({}));
});

test('頻率：全系統、同聯絡方式、同手機申請中', () => {
  assert.strictEqual(L.rateCheck({ contact: 2, global: 29, openPhone: 2 }), '');
  assert.match(L.rateCheck({ global: 30 }), /太多/);
  assert.match(L.rateCheck({ contact: 3 }), /一小時內最多送出 3 張/);
  assert.match(L.rateCheck({ openPhone: 3 }), /3 張申請中/);
});

test('申請中逾期作廢與天數', () => {
  const loan = { '狀態': '申請中', '申請時間': '2026-11-01 10:00:00' };
  assert.strictEqual(L.isApplicationExpired(loan, '2026-11-08', '7'), false);
  assert.strictEqual(L.isApplicationExpired(loan, '2026-11-09', '7'), true);
  assert.strictEqual(L.isApplicationExpired(Object.assign({}, loan, { '狀態': '借出中' }), '2026-12-01', '7'), false);
  assert.strictEqual(L.isApplicationExpired(loan, '2026-12-01', ''), false);
  assert.strictEqual(L.applicationAgeDays(loan, '2026-11-04'), 3);
  assert.strictEqual(L.applicationAgeDays({ '狀態': '已歸還' }, '2026-11-04'), -1);
});

test('通知對象：經管人＋設定信箱；都沒有才通知 Super', () => {
  assert.deepStrictEqual(L.loanNotifyRecipients([{ '經管人': 'A@x.tw' }, { '經管人': 'a@x.tw' }, { '經管人': '' }], 'b@x.tw、bad', ['s@x.tw']), ['a@x.tw', 'b@x.tw']);
  assert.deepStrictEqual(L.loanNotifyRecipients([{ '經管人': '' }], '', ['S@x.tw']), ['s@x.tw']);
  assert.deepStrictEqual(L.loanNotifyRecipients([], '', []), []);
});

test('通知信內容含單號、借用人、物品', () => {
  const m = L.loanMailContent({ '借用單號': 'L1', '借用人姓名': '王', '學號或職號': 'B1', '系所單位': '資工', '手機': '09', 'Email': 'w@x', '用途': 'u', '使用地點': 'p', '預計借出日': 'a', '預計歸還日': 'b' },
    [{ '系所內部編號': 'CB-001', '名稱': 'Chromebook' }], 'https://x/');
  assert.strictEqual(m.subject, '[借用申請] L1 1 件');
  assert.ok(m.body.indexOf('CB-001 Chromebook') !== -1 && m.body.indexOf('https://x/') !== -1);
});

test('借出檢查：每筆都要處理、核對、兩張照片；不借的略過；至少一件；不可重複', () => {
  const details = [{ '明細編號': 'D1', '系所內部編號': 'CB-001' }, { '明細編號': 'D2', '系所內部編號': 'CB-002' }];
  assert.deepStrictEqual(L.checkoutErrors(details, [
    { detailId: 'D1', itemId: 'I1', verified: true, photoCount: 2 }, { detailId: 'D2', itemId: '', verified: false, photoCount: 0 },
  ]), []);
  const e = L.checkoutErrors(details, [{ detailId: 'D1', itemId: 'I1', verified: false, photoCount: 1 }]);
  assert.deepStrictEqual(e, ['CB-001：尚未核對實物（掃 QR 或勾選）', 'CB-001：借出照片至少 2 張', 'CB-002：沒有處理']);
  assert.ok(L.checkoutErrors(details, [{ detailId: 'D1', itemId: '' }, { detailId: 'D2', itemId: '' }]).indexOf('至少要借出一件') !== -1);
  assert.ok(L.checkoutErrors(details, [{ detailId: 'D1', itemId: 'I1', verified: true, photoCount: 2 }, { detailId: 'D2', itemId: 'I1', verified: true, photoCount: 2 }])
    .indexOf('CB-002：同一件物品重複') !== -1);
});

test('歸還檢查：可分批、還錯件擋、照片、狀況與說明', () => {
  const out = [{ '明細編號': 'D1', '系所內部編號': 'CB-001' }, { '明細編號': 'D2', '系所內部編號': 'CB-002' }];
  assert.deepStrictEqual(L.returnErrors(out, [{ detailId: 'D1', verified: true, photoCount: 2, condition: '正常' }]), []);
  assert.deepStrictEqual(L.returnErrors(out, [{ detailId: 'D9', verified: true, photoCount: 2, condition: '正常' }]), ['D9：不在這張單的借出中物品（還錯件或已歸還）']);
  assert.deepStrictEqual(L.returnErrors(out, [{ detailId: 'D2', verified: false, photoCount: 1, condition: '損壞', note: '' }]),
    ['CB-002：尚未核對實物（掃 QR 或勾選）', 'CB-002：歸還照片至少 2 張', 'CB-002：狀況不是正常，請填說明']);
  assert.deepStrictEqual(L.returnErrors(out, []), ['請至少勾選一件歸還']);
  assert.strictEqual(L.statusAfterReturn(0), '在庫');
  assert.strictEqual(L.statusAfterReturn(1), '停借');
});

test('首頁提醒：申請中超過 3 天、逾期未還', () => {
  const loans = [
    { '借用單號': 'A', '狀態': '申請中', '申請時間': '2026-11-10 09:00:00' },
    { '借用單號': 'B', '狀態': '申請中', '申請時間': '2026-11-14 09:00:00' },
    { '借用單號': 'C', '狀態': '借出中', '預計歸還日': '2026-11-16' },
    { '借用單號': 'D', '狀態': '借出中', '預計歸還日': '2026-11-17' },
    { '借用單號': 'E', '狀態': '已歸還', '預計歸還日': '2026-11-01' },
  ];
  const r = L.loanReminders(loans, '2026-11-17', '3');
  assert.deepStrictEqual(r.stale.map((x) => [x.loan['借用單號'], x.days]), [['A', 7]]);
  assert.deepStrictEqual(r.overdue.map((x) => [x.loan['借用單號'], x.days]), [['C', 1]]);
  assert.strictEqual(L.isLoanOverdue(loans[3], '2026-11-17'), false);
});

test('借用單物品概要：同名稱規格合併', () => {
  const g = L.loanItemSummary([
    { '名稱': 'Chromebook', '規格': 'CX1500', '系所編號': 'CB-001' },
    { '名稱': 'HDMI 線', '規格': '', '系所編號': 'HDMI-001' },
    { '名稱': 'Chromebook', '規格': 'CX1500', '系所編號': 'CB-002' },
  ]);
  assert.deepStrictEqual(g.map((x) => [x.name, x.count, x.codes.join(',')]), [['Chromebook', 2, 'CB-001,CB-002'], ['HDMI 線', 1, 'HDMI-001']]);
});

test('借用單分頁：少量印在第 1 頁，多的每頁 15 件', () => {
  const mk = (n) => Array.from({ length: n }, (_, i) => ({ '名稱': 'x' + i }));
  assert.strictEqual(L.loanSlipPages(mk(6)).inline, true);
  const p = L.loanSlipPages(mk(31));
  assert.strictEqual(p.inline, false);
  assert.deepStrictEqual(p.pages.map((x) => x.length), [15, 15, 1]);
  assert.strictEqual(p.pages[2][0].no, 31);
});

test('作廢原因與回收區天數', () => {
  assert.strictEqual(L.voidReasonError('測試', ''), '');
  assert.ok(L.voidReasonError('', ''));
  assert.ok(L.voidReasonError('其他', ' '));
  assert.strictEqual(L.voidKeepDays(''), 30);
  const v = { '狀態': '已作廢', '結案時間': '2026-12-01 10:00:00' };
  assert.strictEqual(L.voidDaysLeft(v, '2026-12-02', '30'), 29);
  assert.strictEqual(L.isVoidPurgeDue(v, '2026-12-30', '30'), false);
  assert.strictEqual(L.isVoidPurgeDue(v, '2026-12-31', '30'), true);
  assert.strictEqual(L.voidDaysLeft({ '狀態': '申請中' }, '2026-12-02', '30'), -1);
  assert.strictEqual(L.isVoidPurgeDue({ '狀態': '已作廢', '結案時間': '' }, '2027-12-02', '30'), false);
});

test('重新申請日期：借出日過了就從今天起維持天數', () => {
  assert.deepStrictEqual(L.reapplyDates({ '預計借出日': '2026-12-05', '預計歸還日': '2026-12-12' }, '2026-12-02'), { from: '2026-12-05', to: '2026-12-12' });
  assert.deepStrictEqual(L.reapplyDates({ '預計借出日': '2026-11-20', '預計歸還日': '2026-11-27' }, '2026-12-02'), { from: '2026-12-02', to: '2026-12-09' });
});

test('重新申請配物品：原件優先、同款替代、不夠列缺少', () => {
  const it = (id, code, name, spec, st, open) => ({ '物品ID': id, '系所編號': code, '名稱': name, '規格': spec, '狀態': st || '在庫', '開放借用': open || '是' });
  const items = [
    it('I1', 'CB-001', 'Chromebook', 'CX1500', '借出'), it('I2', 'CB-002', 'Chromebook', 'CX1500'), it('I3', 'CB-003', 'Chromebook', 'CX1500'),
    it('I4', 'CB-004', 'Chromebook', 'CX1500'), it('I5', 'HDMI-001', 'HDMI 線', ''), it('I6', 'HDMI-002', 'HDMI 線', ''),
  ];
  const details = [{ '資產鍵': 'I1', '名稱': 'Chromebook' }, { '資產鍵': 'I3', '名稱': 'Chromebook' }, { '資產鍵': 'I5', '名稱': 'HDMI 線' }, { '資產鍵': 'I6', '名稱': 'HDMI 線' }];
  // I1 借出中、I2 被別人申請 → I1 換 I4；I3 原件；I6 被占用且沒有其他 HDMI → 缺 1
  const r = L.reallocateItems(details, items, { I2: 'L20261202-05', I6: 'L20261202-05' });
  assert.deepStrictEqual(r.picked.map((x) => x['物品ID']), ['I4', 'I3', 'I5']);
  assert.deepStrictEqual(r.missing, [{ name: 'HDMI 線', spec: '', count: 1 }]);
});

test('借出簽核：學生要指導教授、要先上傳 L01、主管沒簽＝先借後補簽', () => {
  const stu = { '身分': '學生', '需主管簽核': '是' };
  let r = L.checkoutApproval(stu, { advisor: false, supervisor: false }, 0);
  assert.strictEqual(r.errors.length, 2);
  r = L.checkoutApproval(stu, { advisor: true, supervisor: false }, 1);
  assert.deepStrictEqual([r.errors.length, r.pending, r.fields['主管已簽'], r.fields['指導教授已簽']], [0, true, '否', '是']);
  r = L.checkoutApproval({ '身分': '教職員', '需主管簽核': '否' }, {}, 1);
  assert.deepStrictEqual([r.errors.length, r.pending, r.fields['指導教授已簽'], r.fields['主管已簽']], [0, false, '不適用', '不適用']);
});

test('先借後補簽過期限算逾期、首頁列待補簽核', () => {
  const l = { '借用單號': 'L1', '狀態': '借出中', '預計歸還日': '2027-01-31', '主管已簽': '否', '補簽期限': '2026-12-09' };
  assert.strictEqual(L.isLoanOverdue(l, '2026-12-09'), false);
  assert.strictEqual(L.isLoanOverdue(l, '2026-12-10'), true);
  const r = L.loanReminders([l], '2026-12-05', 3);
  assert.deepStrictEqual([r.pending.length, r.pending[0].days, r.overdue.length], [1, 4, 0]);
  assert.strictEqual(L.loanReminders([l], '2026-12-12', 3).overdue[0].days, 3);
  assert.strictEqual(L.isApprovalPending(Object.assign({}, l, { '主管已簽': '是' })), false);
  assert.strictEqual(L.addDays('2026-12-30', 7), '2027-01-06');
});

test('到期提醒：3 天內、同一到期日只寄一次', () => {
  const mk = (due, sent) => ({ '借用單號': 'L' + due, '狀態': '借出中', '預計歸還日': due, '到期提醒': sent || '' });
  const loans = [mk('2026-12-05'), mk('2026-12-06'), mk('2026-12-02'), mk('2026-12-01'), mk('2026-12-04', '2026-12-04'), mk('2026-12-04', '2026-11-30')];
  assert.deepStrictEqual(L.dueReminderTargets(loans, '2026-12-02', 3).map((l) => l['預計歸還日']), ['2026-12-05', '2026-12-02', '2026-12-04']);
  assert.strictEqual(L.dueRemindDays(''), 3);
  assert.strictEqual(L.dueRemindDays('0'), 0);
});

test('補簽提醒與每日彙整', () => {
  const p = { '借用單號': 'L9', '狀態': '借出中', '主管已簽': '否', '補簽期限': '2026-12-04', '借用人姓名': '王', '手機': '09', details: [{ '系所內部編號': 'CB-001', '名稱': 'x' }] };
  assert.strictEqual(L.signReminderTargets([p], '2026-12-01').length, 0);
  assert.strictEqual(L.signReminderTargets([p], '2026-12-02').length, 1);
  assert.strictEqual(L.signReminderTargets([Object.assign({}, p, { '補簽提醒': '2026-12-04' })], '2026-12-02').length, 0);
  assert.ok(/逾期/.test(L.borrowerSignMail(p, '主管', '2026-12-05').body));
  assert.strictEqual(L.managerDigestMail({}, '2026-12-02'), null);
  const m = L.managerDigestMail({ overdue: [Object.assign({}, p, { '預計歸還日': '2026-11-30' })], pending: [p], tempOverdue: [{ '單號': 'T1', '借用人姓名': '李', '預計歸還日': '2026-12-01' }] }, '2026-12-02', 'https://x/');
  assert.ok(/逾期 2 張/.test(m.subject) && /共 3 項/.test(m.subject));
  assert.ok(/逾期 2 天/.test(m.body) && /CB-001/.test(m.body) && /T1/.test(m.body));
  const d = L.borrowerDueMail({ '借用單號': 'L1', '借用人姓名': '王', '預計歸還日': '2026-12-05' }, [{ '系所內部編號': 'CB-001', '名稱': 'x' }], '2026-12-02');
  assert.ok(/3 天後/.test(d.body) && /in 3 days/.test(d.body));
});

test('借用人現在該印哪張：申請中與待補簽 L01、續借申請中 L06、借出中可續借、結束的不給', () => {
  const { applicantStep } = require('./loan.js');
  assert.strictEqual(applicantStep({ '狀態': '申請中' }, false), 'L01');
  assert.strictEqual(applicantStep({ '狀態': '借出中', '主管已簽': '否' }, false), 'L01');
  assert.strictEqual(applicantStep({ '狀態': '借出中', '主管已簽': '是' }, true), 'L06');
  assert.strictEqual(applicantStep({ '狀態': '借出中', '主管已簽': '是' }, false), 'RENEW');
  assert.strictEqual(applicantStep({ '狀態': '已歸還' }, false), '');
  assert.strictEqual(applicantStep({ '狀態': '已作廢' }, true), '');
});

test('歸還批次：同一時間一批、依時間編號 -T1、-T2；最後一批還完才是結案；狀況從欄位或舊備註', () => {
  const { returnBatches, returnCondition } = require('./loan.js');
  const D = (id, st, time, extra) => Object.assign({ '明細編號': 'L1-0' + id, '借用單號': 'L1', '狀態': st, '歸還時間': time, '歸還經手人': 'a@x' }, extra);
  const ds = [D(1, '已歸還', '2026-12-05 10:00:00'), D(2, '已歸還', '2026-12-04 09:00:00'), D(3, '已歸還', '2026-12-05 10:00:00'), D(4, '借出中', '')];
  let b = returnBatches('L1', ds);
  assert.deepStrictEqual(b.map((x) => [x.no, x.detailIds.join(), x.closing]), [['L1-T1', 'L1-02', false], ['L1-T2', 'L1-01,L1-03', false]]);
  ds[3] = D(4, '已歸還', '2026-12-06 08:00:00');
  b = returnBatches('L1', ds);
  assert.deepStrictEqual(b.map((x) => x.closing), [false, false, true]);
  assert.strictEqual(returnCondition({ '歸還狀況': '損壞' }), '損壞');
  assert.strictEqual(returnCondition({ '備註': '充電器；歸還：缺件（少電源線）' }), '缺件');
  assert.strictEqual(returnCondition({ '備註': '' }), '正常');
});
