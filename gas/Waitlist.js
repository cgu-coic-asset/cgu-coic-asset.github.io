/**
 * 候補（M2-16）：可借設備某款全部不能借時，訪客登記候補；有同款可借時依登記先後寄信通知。
 * 歸還、作廢、每日排程都會檢查一次。規則見 shared/waitlist.js。
 */

function waitSheet_() {
  return schemaSheet_('OPS', '候補');
}

/** 目前各款可借件數（開放借用、在庫、沒被申請占用）。 */
function availableByKey_() {
  const reserved = reservedItems_();
  const out = {};
  readRows_(itemSheet_()).forEach(function (r) {
    if (!isLendable(r) || reserved[r['物品ID']]) return;
    const k = waitKey(r['名稱'], r['規格'] || '');
    out[k] = (out[k] || 0) + 1;
  });
  return out;
}

/** 訪客登記候補。payload：名稱、規格、件數、借用人資料、_meta（防機器人）。 */
function waitAdd_(payload, actor) {
  if (!can(actor.role, 'loan.manage')) {
    const bot = botCheck(payload._meta);
    if (bot) throw new AppError('BAD_REQUEST', bot);
  }
  const v = validateWaitRequest(payload);
  if (!v.ok) throw new AppError('BAD_REQUEST', v.errors.join('；'), { errors: v.errors });
  const key = waitKey(v.data['名稱'], v.data['規格']);
  const exists = readRows_(itemSheet_()).some(function (r) {
    return r['開放借用'] === '是' && assetStatus(r) !== '報廢' && waitKey(r['名稱'], r['規格'] || '') === key;
  });
  if (!exists) throw new AppError('BAD_REQUEST', '找不到這款設備，請重新整理清單');
  if ((availableByKey_()[key] || 0) > 0) throw new AppError('BAD_REQUEST', '這款現在有可借的，請直接申請');
  const sh = waitSheet_();
  const rows = readRows_(sh);
  const pc = waitPhoneCheck(rows, v.data['手機'], v.data['名稱'], v.data['規格']);
  if (pc.dup) throw new AppError('BAD_REQUEST', '這支手機已經在候補這款設備了');
  if (pc.count >= WAIT_MAX_PER_PHONE) throw new AppError('BAD_REQUEST', '同一支手機最多同時候補 ' + WAIT_MAX_PER_PHONE + ' 款');
  const hourAgo = Utilities.formatDate(new Date(Date.now() - 3600000), TZ, 'yyyy-MM-dd HH:mm:ss');
  if (rows.filter(function (r) { return String(r['登記時間']) >= hourAgo; }).length >= LOAN_LIMITS.globalPerHour) {
    throw new AppError('BAD_REQUEST', '目前申請太多，請稍後再試');
  }
  const nowText = now_();
  const id = nextWaitId(rows.map(function (r) { return r['候補編號']; }), Utilities.formatDate(new Date(), TZ, 'yyyyMMdd'));
  const row = stampNew(Object.assign({}, v.data, { '候補編號': id, '狀態': WAIT_WAITING, '登記時間': nowText, '通知時間': '', '結束原因': '' }), actor.email || '訪客', nowText);
  appendRow_(sh, row);
  writeLog_(actor, '登記候補', '候補', id, '', { 設備: v.data['名稱'] + (v.data['規格'] ? '（' + v.data['規格'] + '）' : ''), 件數: v.data['件數'] }, '', '網頁');
  const ahead = waitCounts(rows)[key];
  return { id: id, ahead: ahead ? ahead.people : 0 };
}

/** 管理：全部候補（新到舊）與各款可借件數。 */
function waitList_() {
  return { entries: readRows_(waitSheet_()).map(publicRow_).reverse(), available: availableByKey_() };
}

/** 管理者取消候補。payload：{ id, reason }。 */
function waitCancel_(payload, actor) {
  const sh = waitSheet_();
  const row = readRows_(sh).find(function (r) { return r['候補編號'] === String(payload.id || '').trim().toUpperCase(); });
  if (!row) throw new AppError('NOT_FOUND', '找不到候補 ' + payload.id);
  if (row['狀態'] !== WAIT_WAITING) throw new AppError('BAD_REQUEST', '只有等待中的候補可以取消');
  const r = applyChanges(row, { '狀態': WAIT_CANCELLED, '結束原因': String(payload.reason || '管理者取消').slice(0, 200) }, ['狀態', '結束原因'], actor.email, now_());
  writeRow_(sh, row._row, r.row);
  writeLog_(actor, '取消候補', '候補', row['候補編號'], r.before, r.after, '', '網頁');
  return { entry: publicRow_(r.row) };
}

/**
 * 檢查候補：等待中超過保留天數的改已過期；有同款可借的依序寄信通知並改已通知。回傳 { notified, expired }。
 * 寄信失敗的維持等待中，下次再試。
 */
function checkWaitlist_(actor) {
  const sh = waitSheet_();
  const rows = readRows_(sh);
  if (!rows.length) return { notified: 0, expired: 0 };
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const keep = setting_('候補保留天數');
  const nowText = now_();
  const logs = [];
  let expired = 0;
  rows.forEach(function (row) {
    if (!isWaitExpired(row, today, keep)) return;
    const r = applyChanges(row, { '狀態': WAIT_EXPIRED, '結束原因': '等待超過 ' + waitKeepDays(keep) + ' 天' }, ['狀態', '結束原因'], actor.email || '系統排程', nowText);
    writeRow_(sh, row._row, r.row);
    Object.assign(row, r.row);
    logs.push({ action: '候補過期', objectType: '候補', key: row['候補編號'], before: r.before, after: r.after });
    expired++;
  });
  const site = setting_('網站網址') || 'https://cgu-coic-asset.github.io/';
  let notified = 0;
  // 剛通知過的人有 WAIT_HOLD_HOURS 小時優先，這段期間那幾件不再通知下一位
  waitNotifyPlan(rows, waitAvailable(availableByKey_(), waitHeld(rows, nowText))).forEach(function (row) {
    if (MailApp.getRemainingDailyQuota() < 5) return;
    const mail = waitMail(row, site + '#/public');
    try {
      MailApp.sendEmail({ to: row['Email'], subject: mail.subject, body: mail.body, name: '資產管理系統' });
    } catch (e) {
      console.error('候補通知失敗 ' + row['候補編號'] + '：' + (e && e.message));
      return;
    }
    const r = applyChanges(row, { '狀態': WAIT_NOTIFIED, '通知時間': nowText }, ['狀態', '通知時間'], actor.email || '系統排程', nowText);
    writeRow_(sh, row._row, r.row);
    logs.push({ action: '候補通知', objectType: '候補', key: row['候補編號'], before: r.before, after: r.after });
    notified++;
  });
  writeLogs_(actor, logs, '', actor === SYSTEM_ACTOR_ ? '排程' : '網頁');
  return { notified: notified, expired: expired };
}

/** 歸還、作廢之後順便檢查（失敗不影響原本的動作）。 */
function checkWaitlistQuietly_(actor) {
  try { return checkWaitlist_(actor); } catch (e) { console.error('候補檢查失敗：' + (e && e.message)); return null; }
}

/** 管理者手動檢查一次。 */
function waitCheck_(payload, actor) {
  return checkWaitlist_(actor);
}
