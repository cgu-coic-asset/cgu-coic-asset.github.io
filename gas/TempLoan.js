/**
 * 臨時借用（建檔期間）：管理者代填，物品可自由輸入或從已建檔資產帶入，只留紀錄、列印與統計，
 * 不改任何資產狀態。設定「臨時借用」為「關」時不能新增，舊單仍可查、修改、歸還。規則見 shared/tempLoan.js。
 */

function tempSheet_() {
  return schemaSheet_('OPS', '臨時借用');
}

function tempOut_(row) {
  const o = publicRow_(row);
  o.items = tempItemsOf(row);
  o.files = String(row['附件'] || '').split(',').filter(Boolean);
  return o;
}

function findTemp_(id) {
  const row = readRows_(tempSheet_()).find(function (r) { return r['單號'] === String(id || '').trim().toUpperCase(); });
  if (!row) throw new AppError('NOT_FOUND', '找不到臨時借用單 ' + id);
  return row;
}

/** 清單（新到舊）與統計。 */
function tempList_() {
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const loans = readRows_(tempSheet_()).map(tempOut_).reverse();
  return { loans: loans, stats: tempStats(loans, today), enabled: tempEnabled(setting_(TEMP_SETTING)), unit: setting_('單位名稱') };
}

function tempGet_(payload) {
  return { loan: tempOut_(findTemp_(payload.id)), enabled: tempEnabled(setting_(TEMP_SETTING)), unit: setting_('單位名稱') };
}

/**
 * 新增或修改。payload：借用人欄位、借出日、預計歸還日、items、（修改時）id、version。
 * 狀態依物品是否都已還自動決定；全部還了記歸還日（沒填就記今天），有沒還的就清掉歸還日。
 */
function tempSave_(payload, actor) {
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const v = validateTempLoan(payload, today);
  if (!v.ok) throw new AppError('BAD_REQUEST', v.errors.join('；'), { errors: v.errors });
  const sh = tempSheet_();
  const nowText = now_();
  const itemsText = JSON.stringify(v.items);

  if (!payload.id) {
    if (!tempEnabled(setting_(TEMP_SETTING))) throw new AppError('BAD_REQUEST', '臨時借用已停用，請改走正式借用');
    const props = PropertiesService.getScriptProperties();
    const date = Utilities.formatDate(new Date(), TZ, 'yyyyMMdd');
    const id = nextTempId(readRows_(sh).map(function (r) { return r['單號']; }).concat([props.getProperty('LAST_TEMP_ID') || '']), date);
    props.setProperty('LAST_TEMP_ID', id);
    const status = tempStatusFor(v.items, TEMP_OUT);
    const row = stampNew(Object.assign({}, v.data, {
      '單號': id, '狀態': status, '歸還日': status === TEMP_RETURNED ? today : '', '物品': itemsText, '附件': '',
      '經手人': actor.name || actor.email, '作廢原因': '',
    }), actor.email, nowText);
    appendRow_(sh, row);
    writeLog_(actor, '臨時借用新增', '臨時借用', id, '', { 借用人: v.data['借用人姓名'], 件數: v.items.length,
      物品: v.items.map(function (i) { return (i['編號'] || i['名稱']) + (i['數量'] > 1 ? '×' + i['數量'] : ''); }).join('、') }, '', '網頁');
    return { loan: tempOut_(row) };
  }

  const row = findTemp_(payload.id);
  const conflict = checkVersion(row, payload.version);
  if (conflict) throw new AppError('CONFLICT', '這張單剛被別人改過，請重新整理後再改', conflict);
  if (row['狀態'] === TEMP_VOID) throw new AppError('BAD_REQUEST', '已作廢的單不能修改');
  const status = tempStatusFor(v.items, row['狀態']);
  const returned = status === TEMP_RETURNED ? (row['歸還日'] || today) : '';
  const fields = TEMP_PERSON_FIELDS.concat(['借出日', '預計歸還日', '物品', '狀態', '歸還日']);
  const r = applyChanges(row, Object.assign({}, v.data, { '物品': itemsText, '狀態': status, '歸還日': returned }), fields, actor.email, nowText);
  if (r.changed) {
    writeRow_(sh, row._row, r.row);
    writeLog_(actor, status === TEMP_RETURNED && row['狀態'] !== TEMP_RETURNED ? '臨時借用全部歸還' : '臨時借用修改', '臨時借用', row['單號'], r.before, r.after, '', '網頁');
  }
  return { loan: tempOut_(r.row) };
}

/** 作廢（打錯、沒借成）。payload：{ id, version, reason }。 */
function tempVoid_(payload, actor) {
  const reason = String(payload.reason || '').trim().slice(0, 200);
  if (!reason) throw new AppError('BAD_REQUEST', '請寫作廢原因');
  const row = findTemp_(payload.id);
  const conflict = checkVersion(row, payload.version);
  if (conflict) throw new AppError('CONFLICT', '這張單剛被別人改過，請重新整理後再改', conflict);
  if (row['狀態'] === TEMP_VOID) throw new AppError('BAD_REQUEST', '這張單已經作廢');
  const r = applyChanges(row, { '狀態': TEMP_VOID, '作廢原因': reason }, ['狀態', '作廢原因'], actor.email, now_());
  writeRow_(tempSheet_(), row._row, r.row);
  writeLog_(actor, '臨時借用作廢', '臨時借用', row['單號'], r.before, r.after, reason, '網頁');
  return { loan: tempOut_(r.row) };
}

/** 上傳附件（現況照片、簽好的單掃描檔）：存在「借用/臨時借用/<單號>」。payload：{ id, base64, mime, name }。 */
function tempAttach_(payload, actor) {
  const row = findTemp_(payload.id);
  const mimes = { 'image/jpeg': 'jpg', 'image/png': 'png', 'application/pdf': 'pdf' };
  if (!mimes[payload.mime]) throw new AppError('BAD_REQUEST', '只接受 JPEG、PNG 或 PDF');
  const bytes = Utilities.base64Decode(String(payload.base64 || ''));
  if (!bytes.length) throw new AppError('BAD_REQUEST', '沒有收到檔案');
  if (bytes.length > 5 * 1024 * 1024) throw new AppError('BAD_REQUEST', '檔案超過 5 MB');
  const rootId = PropertiesService.getScriptProperties().getProperty('FOLDER_LOANS');
  if (!rootId) throw new AppError('NOT_CONFIGURED', '尚未執行 setup()：找不到借用資料夾');
  const folder = ensureChildFolder_(ensureChildFolder_(DriveApp.getFolderById(rootId), '臨時借用', []), row['單號'], []);
  const existing = String(row['附件'] || '').split(',').filter(Boolean);
  const name = '附件_' + Utilities.formatDate(new Date(), TZ, 'yyyyMMdd') + '_' + (existing.length + 1) + '.' + mimes[payload.mime];
  const file = folder.createFile(Utilities.newBlob(bytes, payload.mime, name));
  const r = applyChanges(row, { '附件': existing.concat([file.getId()]).join(',') }, ['附件'], actor.email, now_());
  writeRow_(tempSheet_(), row._row, r.row);
  writeLog_(actor, '臨時借用附件', '臨時借用', row['單號'], '', { 檔名: name, 原始檔名: String(payload.name || '').slice(0, 100) }, '', '網頁');
  return { name: name, fileId: file.getId() };
}

function tempFile_(payload) {
  const row = findTemp_(payload.id);
  if (String(row['附件'] || '').split(',').indexOf(payload.fileId) === -1) throw new AppError('NOT_FOUND', '找不到這個檔案');
  const blob = DriveApp.getFileById(payload.fileId).getBlob();
  return { name: blob.getName(), mime: blob.getContentType(), base64: Utilities.base64Encode(blob.getBytes()) };
}

/** Super 開關臨時借用。payload：{ on }。 */
function tempSetEnabled_(payload, actor) {
  const value = payload.on ? '開' : '關';
  writeSetting_(TEMP_SETTING, value, actor);
  writeLog_(actor, '臨時借用' + (payload.on ? '啟用' : '停用'), '設定', TEMP_SETTING, '', { 值: value }, '', '網頁');
  return { enabled: !!payload.on };
}
