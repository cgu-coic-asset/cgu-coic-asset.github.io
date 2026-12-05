/**
 * 異常案件：Admin 登記（資產自動停借）；Super 確認處理結果後結案（解除停借或改報廢）。
 * 規則見 shared/cases.js。案件列只在登記與結案時寫入；每次都寫 LOG。
 */

function caseSheet_() {
  return schemaSheet_('OPS', '異常案件');
}

/** 清單用：每件資產處理中的案件數。 */
function openCaseCountsAll_() {
  return openCaseCounts(readRows_(caseSheet_()));
}

/** 某件資產的所有案件（新到舊）。 */
function casesOfAsset_(type, key) {
  return readRows_(caseSheet_()).filter(function (c) { return c['類型'] === type && c['資產鍵'] === key; }).map(publicRow_).reverse();
}

/** 全部案件（新到舊）＋管理者（顯示姓名用）。 */
function caseList_() {
  return { cases: readRows_(caseSheet_()).map(publicRow_).reverse(), managers: activeManagers_() };
}

/** 改資產狀態（有變才寫），回傳 applyChanges 結果。 */
function setAssetStatus_(type, main, status, actor, nowText) {
  const result = applyChanges(main, { '狀態': status }, ['狀態'], actor.email, nowText);
  if (result.changed) writeRow_(targetSheet_(importTarget_(type)), main._row, result.row);
  return result;
}

/**
 * 登記異常。payload：{ type, key, caseType, description, source（盤點／借還／現場）, sourceId }。
 * 資產在庫→停借；借出保持借出；報廢不能登記。
 */
function caseOpen_(payload, actor) {
  const type = payload.type;
  const t = importTarget_(type);
  if (CASE_TYPES.indexOf(payload.caseType) === -1) throw new AppError('BAD_REQUEST', '請選擇異常類型');
  const description = String(payload.description || '').trim().slice(0, 500);
  if (!description) throw new AppError('BAD_REQUEST', '請填寫說明');
  const main = findAssetRows_(type, payload.key)[0];
  const key = assetKey(type, main);
  if (assetStatus(main) === '報廢') throw new AppError('BAD_REQUEST', '這件已報廢，不能登記異常');

  const sh = caseSheet_();
  const all = readRows_(sh);
  const now = new Date();
  const nowText = now_();
  // 案件編號另記在指令碼屬性 LAST_CASE_ID，永久刪除過的編號不會再發出
  const props = PropertiesService.getScriptProperties();
  const id = nextCaseId(all.map(function (r) { return r['案件編號']; }).concat([props.getProperty('LAST_CASE_ID') || '']),
    Utilities.formatDate(now, TZ, 'yyyyMMdd'));
  props.setProperty('LAST_CASE_ID', id);
  const source = CASE_SOURCES.indexOf(payload.source) !== -1 ? payload.source : '現場';
  const level = caseLevelOf_(type, main);
  const method = defaultCaseMethod(payload.caseType, level);
  const row = stampNew({
    '案件編號': id, '類型': type, '資產鍵': key, '異常類型': payload.caseType, '來源': source,
    '來源編號': String(payload.sourceId || '').slice(0, 50), '說明': description, '登記人': actor.email, '登記時間': nowText,
    '狀態': caseStatusFor(method), '處理結果': '', '結案人': '', '結案時間': '', '結案說明': '',
    '處理方式': method, '設備等級': level, '收到品名規格': '', '會議日期': '', '文號': '', '裁定結果': '', '附件': '',
  }, actor.email, nowText);
  appendRow_(sh, row);

  const next = statusAfterCaseOpen(main['狀態']);
  const changed = next ? setAssetStatus_(type, main, next, actor, nowText) : { before: {}, after: {} };
  writeLog_(actor, '登記異常', t.label, key, changed.before,
    Object.assign({ 案件編號: id, 異常類型: payload.caseType, 來源: source }, changed.after), description);
  return publicRow_(row);
}

/**
 * 結案（只有 Super）。payload：{ id, version, result, note }。
 * 結果報廢→資產報廢；否則沒有其他處理中案件時停借→在庫。
 */
function caseClose_(payload, actor) {
  const sh = caseSheet_();
  const all = readRows_(sh);
  const rec = all.find(function (r) { return r['案件編號'] === payload.id; });
  if (!rec) throw new AppError('NOT_FOUND', '找不到這個案件');
  if (!isCaseOpen(rec)) throw new AppError('BAD_REQUEST', '這個案件已經結案');
  const conflict = checkVersion(rec, payload.version);
  if (conflict) throw new AppError('VERSION_CONFLICT', undefined, conflict);
  const merged = Object.assign({}, rec, caseFields_(payload, rec));
  const errs = caseCloseErrors(merged, payload.result, String(rec['附件'] || '').split(',').filter(Boolean).length);
  if (errs.length) throw new AppError('BAD_REQUEST', errs.join('；'), { errors: errs });

  const nowText = now_();
  const note = String(payload.note || '').trim().slice(0, 500);
  const result = applyChanges(rec, Object.assign(caseFields_(payload, rec), {
    '狀態': CASE_CLOSED, '處理結果': payload.result, '結案人': actor.email, '結案時間': nowText, '結案說明': note,
  }), ['狀態', '處理結果', '結案人', '結案時間', '結案說明'].concat(CASE_EDIT_FIELDS_), actor.email, nowText);
  writeRow_(sh, rec._row, result.row);

  const type = rec['類型'];
  const main = findAssetRows_(type, rec['資產鍵'])[0];
  const otherOpen = all.filter(function (r) {
    return r['案件編號'] !== rec['案件編號'] && r['類型'] === type && r['資產鍵'] === rec['資產鍵'] && isCaseOpen(r);
  }).length;
  const next = statusAfterCaseClose(payload.result, assetStatus(main), otherOpen);
  const changed = next ? setAssetStatus_(type, main, next, actor, nowText) : { before: {}, after: {} };
  writeLog_(actor, '結案異常', importTarget_(type).label, rec['資產鍵'], Object.assign({ 案件編號: rec['案件編號'] }, changed.before),
    Object.assign({ 處理結果: payload.result, 其他處理中案件: otherOpen }, changed.after), note);
  return publicRow_(result.row);
}

/**
 * 永久刪除案件（只有 Super，給測試案件用）。payload：{ id, confirm（再輸入一次案件編號）, reason }。
 * 案件列刪除、附件移到雲端垃圾桶；資產狀態當作這個案件沒發生過（見 statusAfterCasePurge）；LOG 留案件內容摘要。
 */
function caseDelete_(payload, actor) {
  const rec = findCase_(payload.id);
  const id = rec['案件編號'];
  if (String(payload.confirm || '').trim().toUpperCase() !== id) throw new AppError('BAD_REQUEST', '請輸入案件編號確認');
  const reason = String(payload.reason || '').trim().slice(0, 200);
  if (!reason) throw new AppError('BAD_REQUEST', '請填刪除原因');

  const type = rec['類型'];
  const others = readRows_(caseSheet_()).filter(function (r) {
    return r['案件編號'] !== id && r['類型'] === type && r['資產鍵'] === rec['資產鍵'] && isCaseOpen(r);
  }).length;
  const files = String(rec['附件'] || '').split(',').filter(Boolean);
  files.forEach(function (fid) { try { DriveApp.getFileById(fid).setTrashed(true); } catch (e) { /* 檔案已不在 */ } });
  deleteRowsWhere_(caseSheet_(), function (r) { return r['案件編號'] === id; });

  const nowText = now_();
  let changed = { before: {}, after: {} };
  try {
    const main = findAssetRows_(type, rec['資產鍵'])[0];
    const next = statusAfterCasePurge(rec, assetStatus(main), others);
    if (next) changed = setAssetStatus_(type, main, next, actor, nowText);
  } catch (e) { /* 資產已不在，只刪案件 */ }
  writeLog_(actor, '永久刪除異常案件', importTarget_(type).label, rec['資產鍵'],
    Object.assign({ 案件編號: id, 異常類型: rec['異常類型'], 來源: rec['來源'] + (rec['來源編號'] ? ' ' + rec['來源編號'] : ''),
      狀態: rec['狀態'], 處理結果: rec['處理結果'] || '', 說明: rec['說明'] }, changed.before),
    Object.assign({ 附件數: files.length }, changed.after), reason);
  return { id: id, status: changed.after['狀態'] || '' };
}

// ---------- 處理方式、裁定與 L04（M2-17）----------

var CASE_EDIT_FIELDS_ = ['處理方式', '設備等級', '收到品名規格', '會議日期', '文號', '裁定結果'];

/** 設備等級：系所物品看物品設定（空白用預設）；固定資產＝主要設備；保管品＝耗材附件。 */
function caseLevelOf_(type, main) {
  if (type === 'ITEM') return itemLoanPolicy(main, defaultUnit_(loadUnits_())).level === ITEM_LEVEL_MAJOR ? CASE_LEVEL_MAJOR : CASE_LEVEL_MINOR;
  return type === 'FIXED' ? CASE_LEVEL_MAJOR : CASE_LEVEL_MINOR;
}

/** payload 裡有帶的處理欄位（整理過）；沒帶的不動。 */
function caseFields_(payload, rec) {
  const out = {};
  const map = { method: '處理方式', level: '設備等級', received: '收到品名規格', meetingDate: '會議日期', refNo: '文號', decision: '裁定結果' };
  Object.keys(map).forEach(function (k) {
    if (payload[k] === undefined) return;
    let v = String(payload[k] || '').trim().slice(0, 300);
    if (k === 'method' && v && CASE_METHODS.indexOf(v) === -1) throw new AppError('BAD_REQUEST', '處理方式不正確');
    if (k === 'level' && v && [CASE_LEVEL_MAJOR, CASE_LEVEL_MINOR].indexOf(v) === -1) throw new AppError('BAD_REQUEST', '設備等級不正確');
    if (k === 'meetingDate' && v) v = normalizeDate(v) || '';
    out[map[k]] = v;
  });
  return out;
}

function findCase_(id) {
  const rec = readRows_(caseSheet_()).find(function (r) { return r['案件編號'] === String(id || '').trim().toUpperCase(); });
  if (!rec) throw new AppError('NOT_FOUND', '找不到這個案件');
  return rec;
}

/** 單一案件：案件、資產摘要、借還來源的借用人。 */
function caseGet_(payload) {
  const rec = findCase_(payload.id);
  const type = rec['類型'];
  let asset = {};
  try {
    const a = findAssetRows_(type, rec['資產鍵'])[0];
    asset = { 名稱: assetName(type, a), 規格: a['規格'] || a['廠牌規格'] || '', 系所編號: a['系所編號'] || '', 資產編號: a['資產編號'] || '',
      材料編號: a['材料編號'] || '', 狀態: assetStatus(a) };
  } catch (e) { asset = { 名稱: rec['資產鍵'] }; }
  let borrower = null;
  const loanId = caseLoanId(rec);
  if (loanId) {
    const l = readRows_(loanSheet_()).find(function (r) { return r['借用單號'] === loanId; });
    if (l) borrower = { 借用單號: loanId, 借用人姓名: l['借用人姓名'], 學號或職號: l['學號或職號'], 手機: l['手機'], 系所單位: l['系所單位'] };
  }
  const o = publicRow_(rec);
  o.files = String(rec['附件'] || '').split(',').filter(Boolean);
  return { case: o, asset: asset, borrower: borrower, unit: setting_('單位名稱'), managers: activeManagers_() };
}

/** Admin 設定處理方式與裁定欄位（未結案）。payload：{ id, version, method, level, received, meetingDate, refNo, decision }。 */
function caseUpdate_(payload, actor) {
  const sh = caseSheet_();
  const rec = findCase_(payload.id);
  if (!isCaseOpen(rec)) throw new AppError('BAD_REQUEST', '這個案件已經結案');
  const conflict = checkVersion(rec, payload.version);
  if (conflict) throw new AppError('VERSION_CONFLICT', undefined, conflict);
  const changes = caseFields_(payload, rec);
  if (changes['處理方式'] !== undefined) changes['狀態'] = caseStatusFor(changes['處理方式']);
  const r = applyChanges(rec, changes, CASE_EDIT_FIELDS_.concat(['狀態']), actor.email, now_());
  if (r.changed) {
    writeRow_(sh, rec._row, r.row);
    writeLog_(actor, '異常案件處理', importTarget_(rec['類型']).label, rec['資產鍵'], Object.assign({ 案件編號: rec['案件編號'] }, r.before), r.after, '');
  }
  return caseGet_({ id: rec['案件編號'] });
}

/** 上傳會議紀錄、核示文件、賠償品照片等。payload：{ id, base64, mime, name }。 */
function caseAttach_(payload, actor) {
  const rec = findCase_(payload.id);
  const file = saveVoucherFile_('異常案件', rec['案件編號'], payload, '附件');
  const ids = String(rec['附件'] || '').split(',').filter(Boolean).concat([file.getId()]);
  const r = applyChanges(rec, { '附件': ids.join(',') }, ['附件'], actor.email, now_());
  writeRow_(caseSheet_(), rec._row, r.row);
  writeLog_(actor, '異常案件附件', importTarget_(rec['類型']).label, rec['資產鍵'], '', { 案件編號: rec['案件編號'], 檔名: file.getName() }, '');
  return caseGet_({ id: rec['案件編號'] });
}

function caseFile_(payload) {
  const rec = findCase_(payload.id);
  if (String(rec['附件'] || '').split(',').indexOf(payload.fileId) === -1) throw new AppError('NOT_FOUND', '找不到這個檔案');
  const blob = DriveApp.getFileById(payload.fileId).getBlob();
  return { name: blob.getName(), mime: blob.getContentType(), base64: Utilities.base64Encode(blob.getBytes()) };
}
