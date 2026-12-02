/**
 * 到期提醒信（M2-14，每日排程 dailyLoanCleanup 呼叫）：
 * - 借用人：到期前「到期提醒天數」天內寄一次；先借後補簽的，補簽期限前 2 天內寄一次（同一個日期只寄一次）。
 * - 管理者：逾期、補簽逾期、待補簽核、即將到期、臨時借用逾期，有任何一項就寄一封彙整
 *   （收件人同新申請通知：物品經管人＋借用通知信箱，都沒有時寄全部 Super）。
 * 規則見 shared/loan.js。Super 可在借用頁預覽與手動寄出。
 */

function loanRemindPlan_() {
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const loans = readRows_(loanSheet_());
  const details = readRows_(loanDetailSheet_());
  const items = readRows_(itemSheet_());
  const byItem = {};
  items.forEach(function (r) { byItem[r['物品ID']] = r; });
  const units = loadUnits_();
  const withDetails = function (l) {
    // 只列還沒還的物品
    l.details = details.filter(function (d) { return d['借用單號'] === l['借用單號'] && d['狀態'] === DETAIL_OUT; });
    return l;
  };
  const open = loans.filter(function (l) { return l['狀態'] === LOAN_OUT; }).map(withDetails);
  const days = dueRemindDays(setting_('到期提醒天數'));
  const site = setting_('網站網址') || 'https://cgu-coic-asset.github.io/';
  const validEmail = function (e) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e || '').trim()); };

  const borrower = [];
  dueReminderTargets(open, today, days).forEach(function (l) {
    if (validEmail(l['Email'])) borrower.push({ loan: l, kind: 'due', to: l['Email'].trim(), mail: borrowerDueMail(l, l.details, today, site) });
  });
  signReminderTargets(open, today).forEach(function (l) {
    const sup = supervisorTitle(findUnit(units, l['保管單位'])).zh;
    if (validEmail(l['Email'])) borrower.push({ loan: l, kind: 'sign', to: l['Email'].trim(), mail: borrowerSignMail(l, sup, today) });
  });

  const overdue = open.filter(function (l) { return normalizeDate(l['預計歸還日']) && l['預計歸還日'] < today; });
  const late = open.filter(function (l) { return isApprovalLate(l, today) && overdue.indexOf(l) === -1; });
  const pending = open.filter(function (l) { return isApprovalPending(l) && !isApprovalLate(l, today); });
  const dueSoon = open.filter(function (l) {
    if (!normalizeDate(l['預計歸還日'])) return false;
    const left = daysBetween(today, l['預計歸還日']);
    return left >= 0 && left <= days;
  });
  let tempOverdue = [];
  try { tempOverdue = readRows_(tempSheet_()).filter(function (t) { return tempIsOverdue(t, today); }); } catch (e) { tempOverdue = []; }
  const mail = managerDigestMail({ overdue: overdue, late: late, pending: pending, dueSoon: dueSoon, tempOverdue: tempOverdue }, today, site);
  let digest = null;
  if (mail) {
    const involved = [];
    overdue.concat(late, pending, dueSoon).forEach(function (l) { l.details.forEach(function (d) { if (byItem[d['資產鍵']]) involved.push(byItem[d['資產鍵']]); }); });
    const to = loanNotifyRecipients(involved, setting_('借用通知信箱'), superEmails_());
    if (to.length) digest = { to: to, mail: mail };
  }
  return { today: today, borrower: borrower, digest: digest };
}

/** 預覽今天會寄的信（不寄、不記錄）。 */
function loanReminderPreview_() {
  const plan = loanRemindPlan_();
  return {
    today: plan.today,
    borrower: plan.borrower.map(function (b) { return { id: b.loan['借用單號'], kind: b.kind, to: b.to, subject: b.mail.subject, body: b.mail.body }; }),
    digest: plan.digest ? { to: plan.digest.to, subject: plan.digest.mail.subject, body: plan.digest.mail.body } : null,
    quota: MailApp.getRemainingDailyQuota(),
  };
}

/** 寄出：借用人提醒寄完在借用單記下寄過的日期（同一日期不重寄），每日彙整照寄。回傳寄出數。 */
function sendLoanReminders_(actor) {
  const plan = loanRemindPlan_();
  const sh = loanSheet_();
  const logs = [];
  let sent = 0;
  let skipped = 0;
  plan.borrower.forEach(function (b) {
    if (MailApp.getRemainingDailyQuota() < 5) { skipped++; return; }
    try {
      MailApp.sendEmail({ to: b.to, subject: b.mail.subject, body: b.mail.body, name: '資產管理系統' });
    } catch (e) {
      console.error('提醒信失敗 ' + b.loan['借用單號'] + '：' + (e && e.message));
      skipped++;
      return;
    }
    sent++;
    const field = b.kind === 'due' ? '到期提醒' : '補簽提醒';
    const value = b.kind === 'due' ? b.loan['預計歸還日'] : b.loan['補簽期限'];
    const row = Object.assign({}, b.loan);
    delete row.details;
    row[field] = value;
    writeRow_(sh, b.loan._row, row);
    logs.push({ action: b.kind === 'due' ? '寄送到期提醒' : '寄送補簽提醒', objectType: '借用單', key: b.loan['借用單號'], before: '', after: { 日期: value } });
  });
  if (plan.digest) {
    try {
      MailApp.sendEmail({ to: plan.digest.to.join(','), subject: plan.digest.mail.subject, body: plan.digest.mail.body, name: '資產管理系統' });
      sent++;
      logs.push({ action: '寄送借用每日彙整', objectType: '借用單', key: plan.today, before: '', after: { 收件人數: plan.digest.to.length, 主旨: plan.digest.mail.subject } });
    } catch (e) {
      console.error('每日彙整信失敗：' + (e && e.message));
      skipped++;
    }
  }
  writeLogs_(actor, logs, skipped ? '有 ' + skipped + ' 封未寄出（額度不足或失敗）' : '', actor === SYSTEM_ACTOR_ ? '排程' : '網頁');
  return { sent: sent, skipped: skipped };
}

/** Super 手動寄出（測試或排程沒跑時用）。 */
function loanReminderSend_(payload, actor) {
  return sendLoanReminders_(actor);
}
