/**
 * 續借（M2-15）：借用人以單號＋手機申請（新歸還日、原因、2～4 張現況照片）→ 印 L06 找指導教授（第 3 次起加主管）簽
 * → 管理者確認方式、上傳簽好的 L06 → 核准（應還日更新、續借次數＋1、續借編號 <單號>-R<n>、新 L05）或退回。
 * 有人候補同款、逾期、已有申請中的續借都不能送出。規則見 shared/renew.js。
 */

function renewSheet_() {
  return schemaSheet_('OPS', '續借');
}

/** 單號（可帶 -R<n>）＋手機找借用單；不符一律回同一個訊息。 */
function loanByPhone_(id, phone) {
  const base = baseLoanId(String(id || '').trim());
  const digits = String(phone || '').replace(/\D/g, '');
  const loan = readRows_(loanSheet_()).find(function (r) { return r['借用單號'] === base; });
  if (!loan || !digits || String(loan['手機']).replace(/\D/g, '') !== digits || loan['已遮蔽'] === '是') {
    throw new AppError('NOT_FOUND', '找不到這張借用單，請確認單號與手機');
  }
  return loan;
}

/** 借出中的物品（附規格），以及有沒有人候補其中任何一款。 */
function renewItems_(loan) {
  const items = {};
  readRows_(itemSheet_()).forEach(function (r) { items[r['物品ID']] = r; });
  const waits = readRows_(waitSheet_());
  const out = readRows_(loanDetailSheet_()).filter(function (d) { return d['借用單號'] === loan['借用單號'] && d['狀態'] === DETAIL_OUT; }).map(function (d) {
    const it = items[d['資產鍵']] || {};
    return { 系所編號: d['系所內部編號'] || it['系所編號'] || '', 名稱: d['名稱'], 規格: it['規格'] || '', waiting: hasWaiting(waits, d['名稱'], it['規格'] || '') };
  });
  return { items: out, waiting: out.some(function (x) { return x.waiting; }) };
}

function renewPublic_(row) {
  if (!row) return null;
  const o = publicRow_(row);
  o.photos = String(row['照片'] || '').split(',').filter(Boolean).length;
  delete o['照片'];
  delete o['L06掃描'];
  return o;
}

function pendingRenew_(loan) {
  if (!loan['續借申請']) return null;
  return readRows_(renewSheet_()).find(function (r) { return r['申請編號'] === loan['續借申請'] && r['狀態'] === RENEW_PENDING; }) || null;
}

/** 借用人：查續借資格。payload：{ id（掃到的單號，可帶 -R<n>）, phone }。 */
function renewInfo_(payload) {
  const loan = loanByPhone_(payload.id, payload.phone);
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const ri = renewItems_(loan);
  const pending = pendingRenew_(loan);
  // 先用假的申請內容算出「資格」類的錯誤（狀態、逾期、候補、已有申請）
  const base = renewCheck(loan, { to: '9999-12-31', reason: 'x', photoCount: RENEW_MIN_PHOTOS }, { today: today, waiting: ri.waiting, pending: !!pending })
    .errors.filter(function (e) { return !/最長/.test(e); });
  const c = renewCheck(loan, { to: '', reason: 'x', photoCount: RENEW_MIN_PHOTOS }, { today: today });
  return {
    loan: loanForApplicant(loan, []), scanned: String(payload.id || '').trim().toUpperCase(), current: currentCertId(loan),
    outdated: isCertOutdated(loan, payload.id), items: ri.items, blockers: base, times: c.times, maxTo: c.maxTo, needSupervisor: c.needSupervisor,
    pending: renewPublic_(pending), unit: setting_('單位名稱'), units: loadUnits_(), today: today,
  };
}

function renewFolder_(loanId) {
  const rootId = PropertiesService.getScriptProperties().getProperty('FOLDER_LOANS');
  if (!rootId) throw new AppError('NOT_CONFIGURED', '尚未執行 setup()：找不到借用資料夾');
  return ensureChildFolder_(ensureChildFolder_(DriveApp.getFolderById(rootId), loanId, []), '續借', []);
}

/** 借用人上傳一張現況照片（JPEG，2 MB 內）。payload：{ id, phone, base64 }。回傳 { fileId }。 */
function renewPhoto_(payload, actor) {
  const loan = loanByPhone_(payload.id, payload.phone);
  if (loan['狀態'] !== LOAN_OUT) throw new AppError('BAD_REQUEST', '只有借出中的單可以續借');
  const bytes = Utilities.base64Decode(String(payload.base64 || ''));
  if (!bytes.length) throw new AppError('BAD_REQUEST', '沒有收到照片');
  if (bytes.length > PHOTO_MAX_BYTES) throw new AppError('BAD_REQUEST', '照片超過 2 MB，請重新選擇（可能沒有壓縮成功）');
  if ((bytes[0] & 0xff) !== 0xff || (bytes[1] & 0xff) !== 0xd8) throw new AppError('BAD_REQUEST', '只接受 JPEG 照片');
  const folder = renewFolder_(loan['借用單號']);
  const name = '現況_' + Utilities.formatDate(new Date(), TZ, 'yyyyMMdd-HHmmss') + '_' + md5Hex_(bytes).slice(0, 6) + '.jpg';
  const file = folder.createFile(Utilities.newBlob(bytes, 'image/jpeg', name));
  return { fileId: file.getId() };
}

/** 借用人送出續借申請。payload：{ id, phone, to, reason, photoIds }。 */
function renewRequest_(payload, actor) {
  const loan = loanByPhone_(payload.id, payload.phone);
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const folder = renewFolder_(loan['借用單號']);
  const ids = (payload.photoIds || []).map(String).filter(function (fid, i, a) { return a.indexOf(fid) === i; }).filter(function (fid) {
    try {
      const parents = DriveApp.getFileById(fid).getParents();
      return parents.hasNext() && parents.next().getId() === folder.getId();
    } catch (e) { return false; }
  });
  const ri = renewItems_(loan);
  const c = renewCheck(loan, { to: payload.to, reason: payload.reason, photoCount: ids.length }, { today: today, waiting: ri.waiting, pending: !!pendingRenew_(loan) });
  if (c.errors.length) throw new AppError('BAD_REQUEST', c.errors.join('；'), { errors: c.errors });
  const sh = renewSheet_();
  const nowText = now_();
  const reqId = nextRenewRequestId(readRows_(sh).map(function (r) { return r['申請編號']; }), loan['借用單號']);
  const row = stampNew({
    '申請編號': reqId, '續借編號': '', '借用單號': loan['借用單號'], '次數': c.times, '狀態': RENEW_PENDING, '原應還日': loan['預計歸還日'],
    '續借至': normalizeDate(payload.to), '原因': String(payload.reason || '').trim().slice(0, 300), '照片': ids.join(','), '申請時間': nowText,
    '需主管簽核': c.needSupervisor ? '是' : '否', '確認方式': '', 'L06掃描': '', '核准時間': '', '經辦': '', '退回原因': '',
  }, '借用人', nowText);
  appendRow_(sh, row);
  const lr = applyChanges(loan, { '續借申請': reqId }, ['續借申請'], '借用人', nowText);
  writeRow_(loanSheet_(), loan._row, lr.row);
  writeLog_(actor, '續借申請', '借用單', loan['借用單號'], '', { 申請編號: reqId, 次數: c.times, 續借至: row['續借至'] }, '', '網頁');
  notifyRenewRequest_(loan, row);
  return { request: renewPublic_(row), loan: loanForApplicant(loan, []), items: ri.items, unit: setting_('單位名稱'), units: loadUnits_() };
}

function notifyRenewRequest_(loan, req) {
  try {
    const details = readRows_(loanDetailSheet_()).filter(function (d) { return d['借用單號'] === loan['借用單號'] && d['狀態'] === DETAIL_OUT; });
    const items = readRows_(itemSheet_()).filter(function (r) { return details.some(function (d) { return d['資產鍵'] === r['物品ID']; }); });
    const to = loanNotifyRecipients(items, setting_('借用通知信箱'), superEmails_());
    if (!to.length) return;
    const body = ['有一筆續借申請，請在借用單頁確認（看照片或請借用人帶設備來），並上傳簽好的 L06。', '',
      '借用單號：' + loan['借用單號'] + '（第 ' + req['次數'] + ' 次續借' + (req['需主管簽核'] === '是' ? '，超過上限需主管簽' : '') + '）',
      '借用人：' + loan['借用人姓名'] + '（' + loan['學號或職號'] + '）' + loan['手機'],
      '原應還日：' + req['原應還日'] + ' → 續借至：' + req['續借至'], '原因：' + req['原因'], '',
      '系統：' + (setting_('網站網址') || 'https://cgu-coic-asset.github.io/') + '#/loans/' + loan['借用單號']].join('\n');
    MailApp.sendEmail({ to: to.join(','), subject: '[續借申請] ' + loan['借用單號'] + ' 至 ' + req['續借至'], body: body, name: '資產管理系統' });
  } catch (e) {
    console.error('續借通知信失敗：' + (e && e.message));
  }
}

function findRenew_(reqId) {
  const row = readRows_(renewSheet_()).find(function (r) { return r['申請編號'] === String(reqId || '').trim().toUpperCase(); });
  if (!row) throw new AppError('NOT_FOUND', '找不到續借申請 ' + reqId);
  return row;
}

/** 管理：某張借用單的續借紀錄（新到舊）。 */
function renewalsOf_(loanId) {
  return readRows_(renewSheet_()).filter(function (r) { return r['借用單號'] === loanId; }).map(function (r) {
    const o = publicRow_(r);
    o.photoIds = String(r['照片'] || '').split(',').filter(Boolean);
    o.scans = String(r['L06掃描'] || '').split(',').filter(Boolean);
    return o;
  }).reverse();
}

/** 管理：看續借照片或 L06 掃描。payload：{ reqId, fileId }。 */
function renewFile_(payload) {
  const row = findRenew_(payload.reqId);
  const all = String(row['照片'] || '').split(',').concat(String(row['L06掃描'] || '').split(','));
  if (all.indexOf(payload.fileId) === -1) throw new AppError('NOT_FOUND', '找不到這個檔案');
  const blob = DriveApp.getFileById(payload.fileId).getBlob();
  return { name: blob.getName(), mime: blob.getContentType(), base64: Utilities.base64Encode(blob.getBytes()) };
}

/** 管理：上傳簽好的 L06。payload：{ reqId, base64, mime, name }。 */
function renewUploadL06_(payload, actor) {
  const row = findRenew_(payload.reqId);
  if (row['狀態'] !== RENEW_PENDING) throw new AppError('BAD_REQUEST', '這筆續借已經處理過');
  const file = saveVoucherFile_(row['借用單號'], '續借', payload, 'L06_' + row['申請編號']);
  const ids = String(row['L06掃描'] || '').split(',').filter(Boolean).concat([file.getId()]);
  const r = applyChanges(row, { 'L06掃描': ids.join(',') }, ['L06掃描'], actor.email, now_());
  writeRow_(renewSheet_(), row._row, r.row);
  writeLog_(actor, '上傳續借申請單', '借用單', row['借用單號'], '', { 申請編號: row['申請編號'], 檔名: file.getName() }, '', '網頁');
  return { ok: true };
}

/** 管理：核准。payload：{ reqId, check（看照片／現場看）}。 */
function renewApprove_(payload, actor) {
  const row = findRenew_(payload.reqId);
  if (row['狀態'] !== RENEW_PENDING) throw new AppError('BAD_REQUEST', '這筆續借已經處理過');
  const errs = renewApproveErrors(payload.check, String(row['L06掃描'] || '').split(',').filter(Boolean).length);
  const loan = findLoan_(row['借用單號']);
  if (loan['狀態'] !== LOAN_OUT) errs.push('借用單已不是借出中');
  if (renewItems_(loan).waiting) errs.push('現在有人候補同款設備，不能續借，請退回');
  if (errs.length) throw new AppError('BAD_REQUEST', errs.join('；'), { errors: errs });
  const nowText = now_();
  const times = parseInt(row['次數'], 10) || 1;
  const certId = loan['借用單號'] + '-R' + times;
  const rr = applyChanges(row, { '狀態': RENEW_APPROVED, '續借編號': certId, '確認方式': payload.check, '核准時間': nowText, '經辦': actor.name || actor.email },
    ['狀態', '續借編號', '確認方式', '核准時間', '經辦'], actor.email, nowText);
  writeRow_(renewSheet_(), row._row, rr.row);
  const lr = applyChanges(loan, { '預計歸還日': row['續借至'], '續借次數': times, '續借申請': '', '到期提醒': '' },
    ['預計歸還日', '續借次數', '續借申請', '到期提醒'], actor.email, nowText);
  writeRow_(loanSheet_(), loan._row, lr.row);
  // 連結固定資產的借用紀錄一起改預計結束
  const detailIds = readRows_(loanDetailSheet_()).filter(function (d) { return d['借用單號'] === loan['借用單號']; }).map(function (d) { return d['明細編號']; });
  const fsh = recordSheet_();
  readRows_(fsh).forEach(function (r) {
    if (r['來源'] !== FR_SOURCE_LOAN_A || r['狀態'] !== FR_OPEN || detailIds.indexOf(r['來源編號']) === -1) return;
    writeRow_(fsh, r._row, applyChanges(r, { '預計結束': row['續借至'], '備註': String(r['備註'] || '') + '；續借 ' + certId },
      ['預計結束', '備註'], actor.email, nowText).row);
  });
  writeLog_(actor, '續借核准', '借用單', loan['借用單號'], lr.before, Object.assign({ 續借編號: certId, 確認方式: payload.check }, lr.after), '', '網頁');
  mailBorrower_(loan, '[續借核准 Extension Approved] ' + certId, [
    loan['借用人姓名'] + ' 您好：', '',
    '您的續借已核准，新的應還日期是 ' + row['續借至'] + '。請到系辦領取新的借用證明（' + certId + '），舊的借用證明已失效。',
    'Your extension has been approved. The new due date is ' + row['續借至'] + '. Please collect the new loan certificate (' + certId + ') at the office; the old one is no longer valid.']);
  return loanGet_({ id: loan['借用單號'] });
}

/** 管理：退回。payload：{ reqId, reason }。 */
function renewReject_(payload, actor) {
  const row = findRenew_(payload.reqId);
  if (row['狀態'] !== RENEW_PENDING) throw new AppError('BAD_REQUEST', '這筆續借已經處理過');
  const reason = String(payload.reason || '').trim().slice(0, 200);
  if (!reason) throw new AppError('BAD_REQUEST', '請寫退回原因');
  const nowText = now_();
  const rr = applyChanges(row, { '狀態': RENEW_REJECTED, '退回原因': reason, '經辦': actor.name || actor.email }, ['狀態', '退回原因', '經辦'], actor.email, nowText);
  writeRow_(renewSheet_(), row._row, rr.row);
  const loan = findLoan_(row['借用單號']);
  writeRow_(loanSheet_(), loan._row, applyChanges(loan, { '續借申請': '' }, ['續借申請'], actor.email, nowText).row);
  writeLog_(actor, '續借退回', '借用單', loan['借用單號'], '', { 申請編號: row['申請編號'] }, reason, '網頁');
  mailBorrower_(loan, '[續借未核准 Extension Declined] ' + loan['借用單號'], [
    loan['借用人姓名'] + ' 您好：', '', '您的續借申請未核准，原因：' + reason + '。請在原應還日 ' + loan['預計歸還日'] + ' 前歸還，或洽系辦。',
    'Your extension request was declined. Please return the items by ' + loan['預計歸還日'] + ' or contact the office.']);
  return loanGet_({ id: loan['借用單號'] });
}

function mailBorrower_(loan, subject, lines) {
  try {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(loan['Email'] || '').trim())) return;
    MailApp.sendEmail({ to: loan['Email'].trim(), subject: subject, body: lines.concat(['', '本信由資產管理系統自動寄出，請勿直接回覆。This is an automated message.']).join('\n'), name: '資產管理系統' });
  } catch (e) {
    console.error('寄給借用人失敗 ' + loan['借用單號'] + '：' + (e && e.message));
  }
}
