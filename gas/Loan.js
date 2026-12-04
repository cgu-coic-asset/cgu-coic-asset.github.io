/**
 * 借用 A（系所物品借用單）。M2-01：公開申請與借用單查詢／列印。
 * 規則見 shared/loan.js。申請只存文字，物品狀態維持在庫，借出（M2-04）時才改借出。
 */

function loanSheet_() {
  return schemaSheet_('OPS', '借用單');
}

function loanDetailSheet_() {
  return schemaSheet_('OPS', '借用明細');
}

/** 被未結束借用單占用的物品：{ 物品ID: 借用單號 }（申請中、借出中的明細）。 */
function reservedItems_() {
  const out = {};
  readRows_(loanDetailSheet_()).forEach(function (d) {
    if (d['類型'] === 'ITEM' && (d['狀態'] === DETAIL_APPLIED || d['狀態'] === DETAIL_OUT)) out[d['資產鍵']] = d['借用單號'];
  });
  return out;
}

/**
 * 公開申請。payload：申請欄位＋items（物品ID 陣列）。
 * 物品必須開放借用、在庫、沒有被其他申請占用。含不同保管單位的物品時依單位拆成多張（申請群組＝第一張單號），
 * 每張只找一位主管簽。回傳給申請人看的借用單（可列印）：{ loans: [...], loan（第一張，相容舊畫面）, unit, units }。
 */
function loanApply_(payload, actor) {
  const now = new Date();
  const today = Utilities.formatDate(now, TZ, 'yyyy-MM-dd');
  // 已登入的管理者代填不檢查機器人與頻率
  const isStaff = can(actor.role, 'loan.manage');
  if (!isStaff) {
    const bot = botCheck(payload._meta);
    if (bot) throw new AppError('BAD_REQUEST', bot);
  }
  const v = validateLoanRequest(payload, today);
  if (!v.ok) throw new AppError('BAD_REQUEST', v.errors.join('；'), { errors: v.errors });
  voidExpiredLoans_(SYSTEM_ACTOR_);
  if (!isStaff) {
    const rate = rateCheck(loanCounts_(v.data, now));
    if (rate) throw new AppError('BAD_REQUEST', rate);
  }

  const items = readRows_(itemSheet_());
  const reserved = reservedItems_();
  const picked = v.items.map(function (id) {
    const r = items.find(function (x) { return x['物品ID'] === id; });
    if (!r) throw new AppError('BAD_REQUEST', '找不到物品 ' + id + '，請重新整理清單');
    const label = r['系所編號'] || id;
    if (!isLendable(r)) throw new AppError('BAD_REQUEST', label + ' 目前不能借，請重新整理清單');
    if (reserved[id]) throw new AppError('BAD_REQUEST', label + ' 已有人申請，請改選其他件');
    return r;
  });

  return createLoans_(v.data, picked, actor, {});
}

/**
 * 建立借用單（申請與重新申請共用）：依保管單位拆單、寫借用單與明細、LOG、通知經管人。
 * data：整理過的申請欄位；picked：物品列；opts.logAfter：LOG 額外欄位（例：由哪張單重新申請）。
 * 單號另記在指令碼屬性 LAST_LOAN_ID，刪除過的單號不會再發出。
 */
function createLoans_(data, picked, actor, opts) {
  const v = { data: data };
  const units = loadUnits_();
  const groups = splitByUnit(picked, defaultUnit_(units));
  const nowText = now_();
  const date = Utilities.formatDate(new Date(), TZ, 'yyyyMMdd');
  const sh = loanSheet_();
  const dsh = loanDetailSheet_();
  const props = PropertiesService.getScriptProperties();
  const ids = readRows_(sh).map(function (r) { return r['借用單號']; }).concat([props.getProperty('LAST_LOAN_ID') || '']);
  const who = actor.email || '訪客';
  let groupId = '';
  const created = groups.map(function (g) {
    const id = nextLoanId(ids, date);
    ids.push(id);
    if (!groupId) groupId = id;
    props.setProperty('LAST_LOAN_ID', id);
    const unit = findUnit(units, g.unit);
    const loan = stampNew(Object.assign({}, v.data, {
      '借用單號': id, '狀態': LOAN_APPLIED, '申請時間': nowText, '結案時間': '', '已遮蔽': '',
      '保管單位': unit ? unit['簡寫'] : g.unit, '需主管簽核': g.needApproval ? '是' : '否', '申請群組': groupId,
    }), who, nowText);
    appendRow_(sh, loan);
    const details = g.items.map(function (r, i) {
      const d = stampNew({
        '明細編號': id + '-' + ('0' + (i + 1)).slice(-2), '借用單號': id, '類型': 'ITEM', '資產鍵': r['物品ID'],
        '名稱': r['名稱'], '數量': '1', '系所內部編號': r['系所編號'] || '', '借出時間': '', '借出經手人': '',
        '歸還時間': '', '歸還經手人': '', '狀態': DETAIL_APPLIED, '備註': '',
      }, who, nowText);
      appendRow_(dsh, d);
      return Object.assign({}, d, { '規格': r['規格'] || '' });
    });
    return { loan: loan, details: details, items: g.items };
  });
  const allIds = created.map(function (c) { return c.loan['借用單號']; });
  created.forEach(function (c) {
    writeLog_(actor, '借用申請', '借用單', c.loan['借用單號'], '', {
      借用人: v.data['借用人姓名'], 保管單位: c.loan['保管單位'], 件數: c.details.length,
      物品: c.details.map(function (d) { return d['系所內部編號'] || d['資產鍵']; }).join('、'),
      同次申請: allIds.length > 1 ? allIds.join('、') : '',
    }, opts.logAfter || '', '網頁');
    notifyNewLoan_(c.loan, c.details, c.items);
  });
  const loans = created.map(function (c) { return Object.assign(loanForApplicant(c.loan, c.details), { group: allIds }); });
  return { loans: loans, loan: loans[0], unit: setting_('單位名稱'), units: units };
}

/** 新申請寄信給經管人等（失敗只記錄，不影響申請）。 */
function notifyNewLoan_(loan, details, itemRows) {
  try {
    const supers = loadAdmins_().filter(function (a) { return a['狀態'] === '啟用' && normalizeLevel(a['等級']) === ROLE_SUPER; })
      .map(function (a) { return a['Email']; });
    const to = loanNotifyRecipients(itemRows, setting_('借用通知信箱'), supers);
    if (!to.length) return;
    const mail = loanMailContent(loan, details, setting_('網站網址') || 'https://cgu-coic-asset.github.io/');
    MailApp.sendEmail({ to: to.join(','), subject: mail.subject, body: mail.body, name: '資產管理系統' });
  } catch (e) {
    console.error('借用通知信失敗 ' + loan['借用單號'] + '：' + (e && e.message));
  }
}

/** 排程與自動處理用的操作者。 */
var SYSTEM_ACTOR_ = { email: '', name: '系統排程', role: ROLE_SUPER, loggedIn: false, codes: [] };

/** 頻率計數：近一小時全部、同手機或 Email、同手機申請中。 */
function loanCounts_(data, now) {
  const since = Utilities.formatDate(new Date(now.getTime() - 3600000), TZ, 'yyyy-MM-dd HH:mm:ss');
  const phone = String(data['手機']).replace(/\D/g, '');
  const email = String(data['Email']).toLowerCase();
  // 同一次申請拆成的多張算一次（以申請群組計）
  const open = {};
  const global = {};
  const byPhone = {};
  const byEmail = {};
  readRows_(loanSheet_()).forEach(function (r) {
    const g = r['申請群組'] || r['借用單號'];
    const samePhone = String(r['手機']).replace(/\D/g, '') === phone;
    if (samePhone && r['狀態'] === LOAN_APPLIED) open[g] = true;
    if (String(r['申請時間']) < since) return;
    global[g] = true;
    if (samePhone) byPhone[g] = true;
    if (String(r['Email']).toLowerCase() === email) byEmail[g] = true;
  });
  const n = function (o) { return Object.keys(o).length; };
  return { global: n(global), contact: Math.max(n(byPhone), n(byEmail)), openPhone: n(open) };
}

/**
 * 申請中超過「申請作廢天數」的借用單改為已作廢（明細一起），物品不再被占用。
 * 呼叫端須已取得指令碼鎖。回傳作廢的單號。
 */
function voidExpiredLoans_(actor) {
  const days = setting_('申請作廢天數');
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const sh = loanSheet_();
  const loans = readRows_(sh);
  const expired = loans.filter(function (l) { return isApplicationExpired(l, today, days); });
  if (!expired.length) return [];
  const nowText = now_();
  const ids = expired.map(function (l) { return l['借用單號']; });
  const logs = [];
  expired.forEach(function (l) {
    const r = applyChanges(l, { '狀態': LOAN_VOID, '結案時間': nowText, '作廢原因': VOID_REASON_EXPIRED }, ['狀態', '結案時間', '作廢原因'], actor.email || '系統排程', nowText);
    Object.assign(l, r.row);
    logs.push({ action: '借用申請作廢', objectType: '借用單', key: l['借用單號'], before: r.before, after: r.after });
  });
  writeAllRows_(sh, loans, []);
  const dsh = loanDetailSheet_();
  const details = readRows_(dsh);
  let changed = false;
  details.forEach(function (d) {
    if (ids.indexOf(d['借用單號']) === -1 || d['狀態'] !== DETAIL_APPLIED) return;
    Object.assign(d, applyChanges(d, { '狀態': DETAIL_VOID }, ['狀態'], actor.email || '系統排程', nowText).row);
    changed = true;
  });
  if (changed) writeAllRows_(dsh, details, []);
  writeLogs_(actor, logs, '申請中超過 ' + days + ' 天未借出', '排程');
  return ids;
}

/** 每日排程（installTriggers 安裝）：作廢逾期申請、刪除回收區保留期滿的單。 */
function dailyLoanCleanup() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(60000)) return;
  try {
    voidExpiredLoans_(SYSTEM_ACTOR_);
    purgeExpiredVoids_(SYSTEM_ACTOR_);
    try { sendLoanReminders_(SYSTEM_ACTOR_); } catch (e) { console.error('提醒信排程失敗：' + (e && e.message)); }
    checkWaitlistQuietly_(SYSTEM_ACTOR_);
    bumpDataVersion_();
  } finally {
    lock.releaseLock();
  }
}

/** 依單號＋手機查自己的借用單（重新列印用）。手機只比對數字。 */
function loanLookup_(payload) {
  // 續借後的單號（-R1）也能查：用原單號
  const id = baseLoanId(String(payload.id || '').trim().toUpperCase());
  const phone = String(payload.phone || '').replace(/\D/g, '');
  const loan = readRows_(loanSheet_()).find(function (r) { return r['借用單號'] === id; });
  if (!loan || !phone || String(loan['手機']).replace(/\D/g, '') !== phone || loan['已遮蔽'] === '是') {
    throw new AppError('NOT_FOUND', '找不到這張借用單，請確認單號與手機');
  }
  const items = {};
  readRows_(itemSheet_()).forEach(function (r) { items[r['物品ID']] = r; });
  const details = readRows_(loanDetailSheet_()).filter(function (d) { return d['借用單號'] === id; }).map(function (d) {
    return Object.assign({}, d, { '規格': (items[d['資產鍵']] || {})['規格'] || '' });
  });
  const out = loanForApplicant(loan, details);
  out.group = loanGroupIds_(loan);
  // 現在該印哪張（L01／L06），管理員處理完的不給；續借申請中附上 L06 要的資料
  const pending = loan['狀態'] === LOAN_OUT ? pendingRenew_(loan) : null;
  out.step = applicantStep(loan, !!pending);
  out.currentCert = currentCertId(loan);
  // 歸還收據（借用人收執聯）：只給物品、狀況、經辦姓名與相關案件狀態
  const names = {};
  activeManagers_().forEach(function (m) { names[m.email] = m.name || ''; });
  const cases = loanCases_(id);
  const rawDetails = readRows_(loanDetailSheet_()).filter(function (d) { return d['借用單號'] === id; });
  out.returns = returnBatches(id, rawDetails).map(function (b) {
    return { no: b.no, n: b.n, time: b.time, handler: names[b.handler] || '', closing: b.closing,
      conditions: b.detailIds.reduce(function (o, x) { const d = rawDetails.find(function (y) { return y['明細編號'] === x; }); o[x] = d ? returnCondition(d) : ''; return o; }, {}),
      detailIds: b.detailIds };
  });
  // 案件處理結果也給（L03 重印時要看得到已結案，不然只看到「缺件」容易誤會）；不給說明、結案說明
  out.cases = cases.map(function (c) {
    return { '案件編號': c['案件編號'], '狀態': c['狀態'], '來源編號': c['來源編號'], '異常類型': c['異常類型'], '處理結果': c['處理結果'], '結案時間': c['結案時間'] };
  });
  return { loan: out, unit: setting_('單位名稱'), units: loadUnits_() };
}

var LOAN_FIND_TRIES = 10; // 同一學號每小時最多查幾次對不上的，避免用學號猜手機

/**
 * 忘了單號：用學號（職號）＋申請時的手機找自己的借用單（申請中、借出中、已歸還；已歸還的可重印歸還收據收執聯）。payload：{ sid, phone }。
 * 回傳 { loans: [{ 借用單號, 狀態, 申請時間, 預計借出日, 預計歸還日, items: [名稱], step }] }；只給這些，不含其他個資。
 */
function loanFind_(payload) {
  const sid = normalizeStudentId(payload.sid);
  const phone = String(payload.phone || '').replace(/\D/g, '');
  if (!sid || phone.length < 8) throw new AppError('BAD_REQUEST', '請填學號（職號）與申請時的手機');
  const cache = CacheService.getScriptCache();
  const key = 'lf:' + md5Hex_(sid);
  const tries = parseInt(cache.get(key) || '0', 10);
  if (tries >= LOAN_FIND_TRIES) throw new AppError('BAD_REQUEST', '查詢太多次，請一小時後再試或洽系辦');
  const mine = readRows_(loanSheet_()).filter(function (l) {
    return normalizeStudentId(l['學號或職號']) === sid && String(l['手機']).replace(/\D/g, '') === phone &&
      l['已遮蔽'] !== '是' && (LOAN_OPEN_STATES.indexOf(l['狀態']) !== -1 || l['狀態'] === LOAN_RETURNED);
  });
  if (!mine.length) {
    cache.put(key, String(tries + 1), 3600);
    throw new AppError('NOT_FOUND', '找不到您的借用單，請確認學號與手機（作廢的單不會列出）');
  }
  const names = {};
  readRows_(loanDetailSheet_()).forEach(function (d) {
    if (d['狀態'] === DETAIL_VOID) return;
    (names[d['借用單號']] = names[d['借用單號']] || []).push(d['名稱']);
  });
  return {
    loans: mine.map(function (l) {
      return {
        '借用單號': l['借用單號'], '狀態': l['狀態'], '申請時間': l['申請時間'], '預計借出日': l['預計借出日'], '預計歸還日': l['預計歸還日'],
        items: names[l['借用單號']] || [], step: applicantStep(l, l['狀態'] === LOAN_OUT && !!pendingRenew_(l)),
      };
    }).reverse(),
  };
}

/** 同一次申請拆成的各張單號（沒有拆單就只有自己）。 */
function loanGroupIds_(loan) {
  const g = loan['申請群組'];
  if (!g) return [loan['借用單號']];
  return readRows_(loanSheet_()).filter(function (r) { return r['申請群組'] === g; }).map(function (r) { return r['借用單號']; });
}

// ---------- 管理：清單、單張、借出（M2-04）----------

/** 借用單清單（新到舊），每張附件數與物品編號。 */
function loanList_() {
  const details = readRows_(loanDetailSheet_());
  const byLoan = {};
  details.forEach(function (d) { (byLoan[d['借用單號']] = byLoan[d['借用單號']] || []).push(d); });
  const loans = readRows_(loanSheet_()).map(function (l) {
    const o = publicRow_(l);
    const ds = byLoan[l['借用單號']] || [];
    o.items = ds.filter(function (d) { return d['狀態'] !== DETAIL_VOID || l['狀態'] === LOAN_VOID; })
      .map(function (d) { return { code: d['系所內部編號'] || d['資產鍵'], name: d['名稱'], status: d['狀態'] }; });
    return o;
  }).reverse();
  return { loans: loans, unit: setting_('單位名稱'), keepDays: voidKeepDays(setting_('作廢保留天數')) };
}

function findLoan_(id) {
  const loan = readRows_(loanSheet_()).find(function (r) { return r['借用單號'] === String(id || '').trim().toUpperCase(); });
  if (!loan) throw new AppError('NOT_FOUND', '找不到借用單 ' + id);
  return loan;
}

/**
 * 單張借用單（管理用）：借用單、明細（附物品目前資料與借出照片數）、可換件的候選（同名稱規格、可借、未被占用）、簽核單檔案。
 */
function loanGet_(payload) {
  const loan = findLoan_(payload.id);
  const id = loan['借用單號'];
  const items = readRows_(itemSheet_());
  const byId = {};
  items.forEach(function (r) { byId[r['物品ID']] = r; });
  const reserved = reservedItems_();
  const units = loadUnits_();
  const defUnit = defaultUnit_(units);
  const sameUnit = loanUnitCheck_(loan, defUnit);
  const photos = readRows_(photoSheet_()).filter(function (p) { return p['狀態'] === PHOTO_ACTIVE && String(p['關聯編號']).indexOf(id + '-') === 0; });
  const details = readRows_(loanDetailSheet_()).filter(function (d) { return d['借用單號'] === id; }).map(function (d) {
    const it = byId[d['資產鍵']] || {};
    const o = publicRow_(d);
    o.item = { 物品ID: it['物品ID'] || d['資產鍵'], 系所編號: it['系所編號'] || '', 名稱: it['名稱'] || d['名稱'], 規格: it['規格'] || '',
      狀態: assetStatus(it), 開放借用: it['開放借用'] || '', 資產編號: it['資產編號'] || '' };
    o.photos = photos.filter(function (p) { return p['關聯編號'] === d['明細編號']; }).map(function (p) {
      return { id: p['照片編號'], purpose: p['用途'], name: p['檔名'], key: p['資產鍵'] };
    });
    if (loan['狀態'] === LOAN_APPLIED) {
      o.candidates = items.filter(function (r) {
        return r['物品ID'] !== d['資產鍵'] && r['名稱'] === (it['名稱'] || d['名稱']) && (r['規格'] || '') === (it['規格'] || '') &&
          isLendable(r) && !reserved[r['物品ID']] && sameUnit(r);
      }).map(function (r) { return { 物品ID: r['物品ID'], 系所編號: r['系所編號'] || '' }; })
        .sort(function (a, b) { return compareItemCodes(a['系所編號'], b['系所編號']); });
    }
    return o;
  });
  return { loan: publicRow_(loan), details: details, unit: setting_('單位名稱'), units: units, group: loanGroupIds_(loan),
    keepDays: voidKeepDays(setting_('作廢保留天數')), renewals: renewalsOf_(id), returns: loanReturns_(id, details),
    cases: loanCases_(id), managers: activeManagers_() };
}

/** 這張單的歸還批次（L03）：每批附各件狀況（returnBatches 見 shared/loan.js）。 */
function loanReturns_(id, details) {
  return returnBatches(id, details).map(function (b) {
    return Object.assign({}, b, { conditions: b.detailIds.reduce(function (o, x) {
      const d = details.find(function (y) { return y['明細編號'] === x; });
      o[x] = d ? returnCondition(d) : '';
      return o;
    }, {}) });
  });
}

/** 這張單借還時開的異常案件（來源編號＝明細編號）。 */
function loanCases_(id) {
  return readRows_(caseSheet_()).filter(function (c) { return String(c['來源編號'] || '').indexOf(id + '-') === 0; }).map(function (c) {
    return { '案件編號': c['案件編號'], '狀態': c['狀態'], '異常類型': c['異常類型'], '來源編號': c['來源編號'], '登記時間': c['登記時間'], '結案時間': c['結案時間'] || '',
      '處理方式': c['處理方式'] || '', '處理結果': c['處理結果'] || '', '收到品名規格': c['收到品名規格'] || '', '裁定結果': c['裁定結果'] || '' };
  });
}

/** 換件只能換同一保管單位的物品（舊單沒有保管單位就不限制）。回傳 function(物品列) → 布林。 */
function loanUnitCheck_(loan, defUnit) {
  const u = String(loan['保管單位'] || '').toLowerCase();
  return function (item) { return !u || itemLoanPolicy(item, defUnit).unit.toLowerCase() === u; };
}

/** 借出、歸還照片。payload：{ loanId, detailId, itemId, purpose（借出／歸還）, base64, takenAt, originalName }。 */
function loanPhoto_(payload, actor) {
  if (['借出', '歸還'].indexOf(payload.purpose) === -1) throw new AppError('BAD_REQUEST', '照片用途不正確');
  const loan = findLoan_(payload.loanId);
  const detail = readRows_(loanDetailSheet_()).find(function (d) { return d['明細編號'] === payload.detailId && d['借用單號'] === loan['借用單號']; });
  if (!detail) throw new AppError('NOT_FOUND', '找不到這筆明細');
  const want = payload.purpose === '借出' ? LOAN_APPLIED : LOAN_OUT;
  if (loan['狀態'] !== want) throw new AppError('BAD_REQUEST', '借用單狀態是' + loan['狀態'] + '，不能拍' + payload.purpose + '照片');
  const itemId = String(payload.itemId || detail['資產鍵']);
  return savePhoto_({ type: 'ITEM', key: itemId, purpose: payload.purpose, relatedId: detail['明細編號'],
    base64: payload.base64, takenAt: payload.takenAt, originalName: payload.originalName }, actor);
}

/**
 * 借出。payload：{ id, version, lines: [{ detailId, itemId（空白＝不借）, verified, photoIds }], note }。
 * 物品狀態改借出；連結固定資產者固定資產須在庫，一起改借出。換件時記原申請物品。
 */
function loanCheckout_(payload, actor) {
  const sh = loanSheet_();
  const loan = findLoan_(payload.id);
  const id = loan['借用單號'];
  if (loan['狀態'] !== LOAN_APPLIED) throw new AppError('BAD_REQUEST', '這張單是' + loan['狀態'] + '，不能借出');
  const conflict = checkVersion(loan, payload.version);
  if (conflict) throw new AppError('VERSION_CONFLICT', undefined, conflict);

  const dsh = loanDetailSheet_();
  const allDetails = readRows_(dsh);
  const details = allDetails.filter(function (d) { return d['借用單號'] === id && d['狀態'] === DETAIL_APPLIED; });
  const photos = readRows_(photoSheet_());
  const lines = (payload.lines || []).map(function (l) {
    const ids = (l.photoIds || []).map(String);
    const ok = photos.filter(function (p) {
      return ids.indexOf(p['照片編號']) !== -1 && p['類型'] === 'ITEM' && p['資產鍵'] === l.itemId && p['用途'] === '借出' &&
        p['關聯編號'] === l.detailId && p['狀態'] === PHOTO_ACTIVE;
    });
    return { detailId: l.detailId, itemId: String(l.itemId || ''), verified: !!l.verified, photoCount: ok.length, photoIds: ok.map(function (p) { return p['照片編號']; }) };
  });
  const approval = checkoutApproval(loan, payload.signs, String(loan['簽核單'] || '').split(',').filter(Boolean).length);
  const errs = checkoutErrors(details, lines).concat(approval.errors);
  if (errs.length) throw new AppError('BAD_REQUEST', errs.join('；'), { errors: errs });

  const ish = itemSheet_();
  const items = readRows_(ish);
  const reserved = reservedItems_();
  const sameUnit = loanUnitCheck_(loan, defaultUnit_());
  const nowText = now_();
  const logs = [];
  const fixedChanges = [];
  const byLine = {};
  lines.forEach(function (l) { byLine[l.detailId] = l; });

  // 先全部檢查，再寫入
  const plan = details.map(function (d) {
    const l = byLine[d['明細編號']];
    if (!l.itemId) return { d: d, l: l };
    const it = items.find(function (r) { return r['物品ID'] === l.itemId; });
    const label = (it && it['系所編號']) || l.itemId;
    if (!it || !isLendable(it)) throw new AppError('BAD_REQUEST', label + ' 目前不能借（狀態或開放借用已變更）');
    if (reserved[l.itemId] && reserved[l.itemId] !== id) throw new AppError('BAD_REQUEST', label + ' 已被借用單 ' + reserved[l.itemId] + ' 占用');
    if (l.itemId !== d['資產鍵'] && !sameUnit(it)) throw new AppError('BAD_REQUEST', label + ' 屬於其他保管單位，不能換到這張單（主管簽核不同）');
    let fixed = null;
    if (it['資產編號']) {
      fixed = findAssetRows_('FIXED', it['資產編號'])[0];
      if (assetStatus(fixed) !== '在庫') throw new AppError('BAD_REQUEST', label + ' 連結的固定資產 ' + it['資產編號'] + ' 目前' + assetStatus(fixed) + '，不能借出');
    }
    return { d: d, l: l, it: it, fixed: fixed };
  });

  plan.forEach(function (p) {
    const d = p.d;
    if (!p.l.itemId) {
      Object.assign(d, applyChanges(d, { '狀態': DETAIL_VOID, '備註': '借出時取消' }, ['狀態', '備註'], actor.email, nowText).row);
      return;
    }
    const swap = p.l.itemId !== d['資產鍵'];
    const changes = { '狀態': DETAIL_OUT, '借出時間': nowText, '借出經手人': actor.email, '借出照片': p.l.photoIds.join(',') };
    if (swap) Object.assign(changes, { '申請物品': d['資產鍵'], '資產鍵': p.l.itemId, '名稱': p.it['名稱'], '系所內部編號': p.it['系所編號'] || '' });
    Object.assign(d, applyChanges(d, changes, Object.keys(changes), actor.email, nowText).row);
    const ir = applyChanges(p.it, { '狀態': '借出' }, ['狀態'], actor.email, nowText);
    Object.assign(p.it, ir.row);
    logs.push({ action: '借出', objectType: '系所物品', key: p.l.itemId, before: ir.before, after: Object.assign({ 借用單: id }, ir.after, swap ? { 換件自: changes['申請物品'] } : {}) });
    if (p.fixed) fixedChanges.push(p);
  });
  writeAllRows_(dsh, allDetails, []);
  writeAllRows_(ish, items, []);
  fixedChanges.forEach(function (p) {
    const fr = applyChanges(p.fixed, { '狀態': '借出' }, ['狀態'], actor.email, nowText);
    writeRow_(targetSheet_(importTarget_('FIXED')), p.fixed._row, fr.row);
    addLoanARecord_(p.fixed, loan, p.d, actor, nowText);
    logs.push({ action: '借出', objectType: '固定資產', key: p.fixed['資產編號'], before: fr.before, after: Object.assign({ 借用單: id, 系所物品: p.it['系所編號'] || p.it['物品ID'] }, fr.after) });
  });
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const loanChanges = Object.assign({ '狀態': LOAN_OUT, '借出時間': nowText, '備註': [loan['備註'], payload.note].filter(Boolean).join('；').slice(0, 300),
    '補簽期限': approval.pending ? addDays(today, lateSignDays(setting_('補簽天數'))) : '' }, approval.fields);
  const lr = applyChanges(loan, loanChanges, Object.keys(loanChanges), actor.email, nowText);
  writeRow_(sh, loan._row, lr.row);
  logs.unshift({ action: '借用單借出', objectType: '借用單', key: id, before: lr.before, after: Object.assign({ 件數: logs.length }, lr.after) });
  writeLogs_(actor, logs, payload.note || '');
  return loanGet_({ id: id });
}

/** 上傳簽好的借用單掃描檔（JPEG、PNG 或 PDF，5 MB 內），存到 借用/<單號>/。payload：{ id, base64, mime, name }。 */
function loanUploadScan_(payload, actor) {
  const sh = loanSheet_();
  const loan = findLoan_(payload.id);
  const mimes = { 'image/jpeg': 'jpg', 'image/png': 'png', 'application/pdf': 'pdf' };
  if (!mimes[payload.mime]) throw new AppError('BAD_REQUEST', '只接受 JPEG、PNG 或 PDF');
  const bytes = Utilities.base64Decode(String(payload.base64 || ''));
  if (!bytes.length) throw new AppError('BAD_REQUEST', '沒有收到檔案');
  if (bytes.length > 5 * 1024 * 1024) throw new AppError('BAD_REQUEST', '檔案超過 5 MB');
  const props = PropertiesService.getScriptProperties();
  const rootId = props.getProperty('FOLDER_LOANS');
  if (!rootId) throw new AppError('NOT_CONFIGURED', '尚未執行 setup()：找不到借用資料夾');
  const folder = ensureChildFolder_(DriveApp.getFolderById(rootId), loan['借用單號'], []);
  const existing = String(loan['簽核單'] || '').split(',').filter(Boolean);
  const name = '簽核單_' + Utilities.formatDate(new Date(), TZ, 'yyyyMMdd') + '_' + (existing.length + 1) + '.' + mimes[payload.mime];
  const file = folder.createFile(Utilities.newBlob(bytes, payload.mime, name));
  const r = applyChanges(loan, { '簽核單': existing.concat([file.getId()]).join(',') }, ['簽核單'], actor.email, now_());
  writeRow_(sh, loan._row, r.row);
  writeLog_(actor, '上傳簽核單', '借用單', loan['借用單號'], '', { 檔名: name, 原始檔名: String(payload.name || '').slice(0, 100) });
  return { name: name, fileId: file.getId() };
}

/** 讀簽核單（管理用）。payload：{ id, fileId }。 */
function loanScanGet_(payload) {
  const loan = findLoan_(payload.id);
  if (String(loan['簽核單'] || '').split(',').indexOf(payload.fileId) === -1) throw new AppError('NOT_FOUND', '找不到這個檔案');
  const blob = DriveApp.getFileById(payload.fileId).getBlob();
  return { name: blob.getName(), mime: blob.getContentType(), base64: Utilities.base64Encode(blob.getBytes()) };
}

/**
 * 歸還（可分批）。payload：{ id, version, lines: [{ detailId, verified, photoIds, condition, note }] }。
 * 物品回在庫（有處理中案件則停借）；連結的固定資產回在庫；損壞、缺件自動登記異常案件；全部歸還才結案。
 */
function loanReturn_(payload, actor) {
  const sh = loanSheet_();
  const loan = findLoan_(payload.id);
  const id = loan['借用單號'];
  if (loan['狀態'] !== LOAN_OUT) throw new AppError('BAD_REQUEST', '這張單是' + loan['狀態'] + '，不能歸還');
  const conflict = checkVersion(loan, payload.version);
  if (conflict) throw new AppError('VERSION_CONFLICT', undefined, conflict);

  const dsh = loanDetailSheet_();
  const allDetails = readRows_(dsh);
  const out = allDetails.filter(function (d) { return d['借用單號'] === id && d['狀態'] === DETAIL_OUT; });
  const photos = readRows_(photoSheet_());
  const byDetail = {};
  out.forEach(function (d) { byDetail[d['明細編號']] = d; });
  const lines = (payload.lines || []).map(function (l) {
    const d = byDetail[l.detailId];
    const ids = (l.photoIds || []).map(String);
    const ok = d ? photos.filter(function (p) {
      return ids.indexOf(p['照片編號']) !== -1 && p['類型'] === 'ITEM' && p['資產鍵'] === d['資產鍵'] && p['用途'] === '歸還' &&
        p['關聯編號'] === l.detailId && p['狀態'] === PHOTO_ACTIVE;
    }) : [];
    return { detailId: l.detailId, verified: !!l.verified, photoCount: ok.length, photoIds: ok.map(function (p) { return p['照片編號']; }),
      condition: l.condition, note: String(l.note || '').trim().slice(0, 200) };
  });
  const errs = returnErrors(out, lines);
  if (errs.length) throw new AppError('BAD_REQUEST', errs.join('；'), { errors: errs });

  const ish = itemSheet_();
  const items = readRows_(ish);
  const openCases = openCaseCountsAll_();
  const nowText = now_();
  const logs = [];
  const fixedBack = [];
  const toCase = [];
  lines.forEach(function (l) {
    const d = byDetail[l.detailId];
    const note = l.condition === '正常' ? '' : '歸還：' + l.condition + '（' + l.note + '）';
    Object.assign(d, applyChanges(d, { '狀態': DETAIL_RETURNED, '歸還時間': nowText, '歸還經手人': actor.email, '歸還狀況': l.condition,
      '備註': [d['備註'], note].filter(Boolean).join('；').slice(0, 300) }, ['狀態', '歸還時間', '歸還經手人', '歸還狀況', '備註'], actor.email, nowText).row);
    const it = items.find(function (r) { return r['物品ID'] === d['資產鍵']; });
    if (!it) return;
    const next = statusAfterReturn(openCases['ITEM:' + it['物品ID']]);
    const ir = applyChanges(it, { '狀態': next }, ['狀態'], actor.email, nowText);
    Object.assign(it, ir.row);
    logs.push({ action: '歸還', objectType: '系所物品', key: it['物品ID'], before: ir.before,
      after: Object.assign({ 借用單: id, 狀況: l.condition, 照片: l.photoIds.length }, ir.after) });
    if (it['資產編號']) fixedBack.push({ it: it, l: l, d: d });
    if (RETURN_CASE_TYPES[l.condition]) toCase.push({ it: it, l: l, d: d });
  });
  writeAllRows_(dsh, allDetails, []);
  writeAllRows_(ish, items, []);
  fixedBack.forEach(function (p) {
    closeLoanARecord_(p.d['明細編號'], p.l.condition, p.l.note, actor, nowText);
    const fixed = findAssetRows_('FIXED', p.it['資產編號'])[0];
    if (assetStatus(fixed) !== '借出') return;
    const fr = applyChanges(fixed, { '狀態': '在庫' }, ['狀態'], actor.email, nowText);
    writeRow_(targetSheet_(importTarget_('FIXED')), fixed._row, fr.row);
    logs.push({ action: '歸還', objectType: '固定資產', key: fixed['資產編號'], before: fr.before, after: Object.assign({ 借用單: id }, fr.after) });
  });
  const remaining = allDetails.filter(function (d) { return d['借用單號'] === id && d['狀態'] === DETAIL_OUT; }).length;
  const changes = remaining ? {} : { '狀態': LOAN_RETURNED, '結案時間': nowText };
  const lr = applyChanges(loan, Object.assign({ '修改時間': nowText }, changes), ['狀態', '結案時間'], actor.email, nowText);
  // 分批歸還也要讓版本前進，避免兩人同時歸還同一張單
  if (!lr.changed) Object.assign(lr.row, { '版本': nextVersion(loan['版本']), '修改時間': nowText, '修改者': actor.email });
  writeRow_(sh, loan._row, lr.row);
  logs.unshift({ action: remaining ? '借用單分批歸還' : '借用單全部歸還', objectType: '借用單', key: id, before: lr.before,
    after: Object.assign({ 本次件數: lines.length, 尚未歸還: remaining }, lr.after) });
  writeLogs_(actor, logs, '');
  toCase.forEach(function (p) {
    caseOpen_({ type: 'ITEM', key: p.it['物品ID'], caseType: RETURN_CASE_TYPES[p.l.condition], description: '歸還時' + p.l.condition + '：' + p.l.note,
      source: '借還', sourceId: p.d['明細編號'] }, actor);
  });
  checkWaitlistQuietly_(actor);
  return loanGet_({ id: id });
}

/** 首頁提醒（Admin、Super）。 */
function loanReminders_() {
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const loans = readRows_(loanSheet_());
  const r = loanReminders(loans, today, setting_('申請提醒天數'));
  const slim = function (x) {
    const l = x.loan;
    return { id: l['借用單號'], name: l['借用人姓名'], phone: l['手機'], from: l['預計借出日'], due: l['預計歸還日'], applied: l['申請時間'], days: x.days,
      signBy: l['補簽期限'] || '', signLate: isApprovalLate(l, today) };
  };
  // 首頁數字卡：申請中、借出中、逾期、異常處理中
  const counts = {
    applied: loans.filter(function (l) { return l['狀態'] === LOAN_APPLIED; }).length,
    out: loans.filter(function (l) { return l['狀態'] === LOAN_OUT; }).length,
    overdue: r.overdue.length,
    pending: r.pending.length,
    openCases: readRows_(caseSheet_()).filter(isCaseOpen).length,
  };
  const renewals = loans.filter(function (l) { return l['狀態'] === LOAN_OUT && l['續借申請']; }).map(function (l) { return { id: l['借用單號'], name: l['借用人姓名'], phone: l['手機'], req: l['續借申請'] }; });
  return { stale: r.stale.map(slim), overdue: r.overdue.map(slim), pending: r.pending.map(slim), renewals: renewals, counts: counts };
}

/** 清單用：借出中的系所物品 → { 單號, 預計歸還日, 逾期 }。 */
function itemLoanInfo_() {
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const loans = {};
  readRows_(loanSheet_()).forEach(function (l) { if (l['狀態'] === LOAN_OUT) loans[l['借用單號']] = l; });
  const out = {};
  readRows_(loanDetailSheet_()).forEach(function (d) {
    const l = loans[d['借用單號']];
    if (!l || d['狀態'] !== DETAIL_OUT) return;
    out[d['資產鍵']] = { id: l['借用單號'], due: l['預計歸還日'], overdue: isLoanOverdue(l, today) };
  });
  return out;
}

// ---------- 作廢、回收區、重新申請 ----------

/** 手動作廢申請中的單：物品馬上回到可借清單；單進回收區（已作廢），保留期滿由排程刪除。payload：{ id, reason, note }。 */
function loanVoid_(payload, actor) {
  const err = voidReasonError(payload.reason, payload.note);
  if (err) throw new AppError('BAD_REQUEST', err);
  const sh = loanSheet_();
  const loans = readRows_(sh);
  const loan = loans.find(function (r) { return r['借用單號'] === String(payload.id || '').trim().toUpperCase(); });
  if (!loan) throw new AppError('NOT_FOUND', '找不到借用單 ' + payload.id);
  if (loan['狀態'] !== LOAN_APPLIED) {
    throw new AppError('BAD_REQUEST', loan['狀態'] === LOAN_OUT ? '借出中的單不能作廢，請走歸還；遺失請登記異常案件' : '只有申請中的單可以作廢');
  }
  const nowText = now_();
  const reason = payload.reason + (String(payload.note || '').trim() ? '：' + String(payload.note).trim().slice(0, 200) : '');
  const r = applyChanges(loan, { '狀態': LOAN_VOID, '結案時間': nowText, '作廢原因': reason }, ['狀態', '結案時間', '作廢原因'], actor.email, nowText);
  writeRow_(sh, loan._row, r.row);
  const dsh = loanDetailSheet_();
  readRows_(dsh).forEach(function (d) {
    if (d['借用單號'] !== loan['借用單號'] || d['狀態'] !== DETAIL_APPLIED) return;
    writeRow_(dsh, d._row, applyChanges(d, { '狀態': DETAIL_VOID }, ['狀態'], actor.email, nowText).row);
  });
  writeLog_(actor, '借用申請作廢', '借用單', loan['借用單號'], r.before, r.after, reason, '網頁');
  checkWaitlistQuietly_(actor);
  return { id: loan['借用單號'], keepDays: voidKeepDays(setting_('作廢保留天數')) };
}

/** 永久刪除一張已作廢的單：借用單、明細兩分頁的列，以及上傳過的簽核單檔（移到雲端垃圾桶）。LOG 只留單號與件數，不留個資。 */
function purgeLoan_(loan, actor, action, reason, source, extra) {
  const id = loan['借用單號'];
  const dsh = loanDetailSheet_();
  const details = readRows_(dsh).filter(function (d) { return d['借用單號'] === id; });
  String(loan['簽核單'] || '').split(',').filter(Boolean).forEach(function (fid) {
    try { DriveApp.getFileById(fid).setTrashed(true); } catch (e) { /* 檔案已不在 */ }
  });
  clearMemo_();
  details.map(function (d) { return d._row; }).sort(function (a, b) { return b - a; }).forEach(function (row) { dsh.deleteRow(row); });
  loanSheet_().deleteRow(loan._row);
  writeLog_(actor, action, '借用單', id, { 狀態: loan['狀態'], 作廢原因: loan['作廢原因'] || '', 作廢時間: loan['結案時間'] || '' },
    Object.assign({ 件數: details.length, 物品: details.map(function (d) { return d['系所內部編號'] || d['資產鍵']; }).join('、') }, extra || {}),
    reason, source);
}

/** 回收區保留期滿的單永久刪除（每日排程）。一次刪一張重讀一次，列號才不會錯。 */
function purgeExpiredVoids_(actor) {
  const keep = setting_('作廢保留天數');
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const done = [];
  for (let guard = 0; guard < 200; guard++) {
    const due = readRows_(loanSheet_()).find(function (l) { return isVoidPurgeDue(l, today, keep); });
    if (!due) break;
    purgeLoan_(due, actor, '借用單永久刪除', '回收區保留 ' + voidKeepDays(keep) + ' 天期滿', '排程');
    done.push(due['借用單號']);
  }
  return done;
}

function findVoidLoan_(id) {
  const loan = findLoan_(id);
  if (loan['狀態'] !== LOAN_VOID) throw new AppError('BAD_REQUEST', '只有回收區（已作廢）的單可以這樣處理');
  return loan;
}

/** Super 立即永久刪除回收區的單（例：測試單）。 */
function loanPurge_(payload, actor) {
  const loan = findVoidLoan_(payload.id);
  purgeLoan_(loan, actor, '借用單永久刪除', 'Super 手動刪除', '網頁');
  return { id: loan['借用單號'] };
}

/**
 * 從回收區重新申請：沿用借用人資料，物品重新配（原件優先、同款替代），產生新單號、重新計算申請期限；成功後舊單永久刪除。
 * payload：{ id, from, to, partial }。數量不夠且沒有 partial 時不寫入，回傳 { needConfirm, missing, available }。
 */
function loanReapply_(payload, actor) {
  const old = findVoidLoan_(payload.id);
  if (old['已遮蔽']) throw new AppError('BAD_REQUEST', '這張單的個資已遮蔽，不能重新申請');
  const id = old['借用單號'];
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const details = readRows_(loanDetailSheet_()).filter(function (d) { return d['借用單號'] === id && d['類型'] === 'ITEM'; });
  if (!details.length) throw new AppError('BAD_REQUEST', '這張單沒有物品，無法重新申請');
  const alloc = reallocateItems(details, readRows_(itemSheet_()), reservedItems_());
  if (!alloc.picked.length) throw new AppError('BAD_REQUEST', '同款物品目前都不能借，無法重新申請');
  if (alloc.missing.length && !payload.partial) return { needConfirm: true, missing: alloc.missing, available: alloc.picked.length, total: details.length };

  const input = { items: alloc.picked.map(function (r) { return r['物品ID']; }), '預計借出日': payload.from, '預計歸還日': payload.to };
  LOAN_APPLICANT_FIELDS.forEach(function (f) { if (f.name !== '預計借出日' && f.name !== '預計歸還日') input[f.name] = old[f.name] || ''; });
  const v = validateLoanRequest(input, today);
  if (!v.ok) throw new AppError('BAD_REQUEST', v.errors.join('；'), { errors: v.errors });
  const res = createLoans_(v.data, alloc.picked, actor, { logAfter: '由 ' + id + ' 重新申請' });
  const newIds = res.loans.map(function (l) { return l['借用單號']; });
  purgeLoan_(findLoan_(id), actor, '借用單重新申請', '重新申請為 ' + newIds.join('、'), '網頁',
    { 新單號: newIds.join('、'), 缺少: alloc.missing.map(function (m) { return m.name + (m.spec ? '（' + m.spec + '）' : '') + ' ' + m.count; }).join('、') });
  return Object.assign(res, { from: id, missing: alloc.missing });
}

/** 先借後補簽：主管補簽了（簽好的單請先上傳）。payload：{ id, version }。 */
function loanApprove_(payload, actor) {
  const loan = findLoan_(payload.id);
  const conflict = checkVersion(loan, payload.version);
  if (conflict) throw new AppError('VERSION_CONFLICT', undefined, conflict);
  if (!isApprovalPending(loan)) throw new AppError('BAD_REQUEST', '這張單沒有待補簽核');
  const nowText = now_();
  const r = applyChanges(loan, { '主管已簽': SIGN_YES, '補簽完成時間': nowText }, ['主管已簽', '補簽完成時間'], actor.email, nowText);
  writeRow_(loanSheet_(), loan._row, r.row);
  writeLog_(actor, '借用單補簽核', '借用單', loan['借用單號'], r.before, r.after, '', '網頁');
  return loanGet_({ id: loan['借用單號'] });
}
