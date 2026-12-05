/**
 * 資料重置（Super，正式上線前清掉測試期資料用）。
 * 清空：固定資產、保管品、系所物品三本，以及「作業」本（照片、盤點、借用、案件、候補、續借、L02 輸出…）；
 * 雲端的資產照片與借用／案件檔案移到垃圾桶（30 天內可救回；NAS 單向同步不會刪）。
 * 保留：管理者、設定、單位、備份紀錄、交接紀錄、操作紀錄（LOG 另加一筆「資料重置」）、匯入過的 Excel，
 * 以及臨時借用（建檔期間借出去的東西還沒還，單子與附件「借用/臨時借用」都不動）。
 * 先備份，備份失敗就不動。系所物品 ID 接續舊的最大號（LAST_ITEM_ID），舊貼紙的 QR 不會指到新物品。
 * 檔案多時一次做不完：資料已清空，回傳 more，再按一次繼續清檔案。
 */

var RESET_CONFIRM_TEXT = '清空全部資料';
var RESET_BOOKS_ = ['FIXED', 'CUSTODY', 'ITEM', 'OPS'];
var RESET_FOLDERS_ = ['PHOTOS_FIXED', 'PHOTOS_CUSTODY', 'PHOTOS_ITEM', 'LOANS'];
var RESET_TIME_LIMIT_MS_ = 4.5 * 60 * 1000;
/** 重置時保留的分頁與「借用」資料夾下的子資料夾。 */
var RESET_KEEP_SHEETS_ = { OPS: ['臨時借用'] };
var RESET_KEEP_LOAN_FOLDERS_ = ['臨時借用'];

/** 重置前看一下：各分頁筆數。 */
function resetPreview_() {
  const out = [];
  RESET_BOOKS_.forEach(function (book) {
    Object.keys(SCHEMA[book].sheets).forEach(function (name) {
      if ((RESET_KEEP_SHEETS_[book] || []).indexOf(name) !== -1) return;
      const n = Math.max(0, sheet_(book, name).getLastRow() - 1);
      if (n) out.push({ book: SCHEMA[book].name, sheet: name, rows: n });
    });
  });
  return { sheets: out, confirmText: RESET_CONFIRM_TEXT };
}

/** payload：{ confirm }。回傳 { backup, sheets: [{ sheet, rows }], trashed, more }。 */
function systemReset_(payload, actor) {
  if (String(payload.confirm || '').trim() !== RESET_CONFIRM_TEXT) throw new AppError('BAD_REQUEST', '請輸入「' + RESET_CONFIRM_TEXT + '」確認');
  const started = Date.now();
  const preview = resetPreview_().sheets;
  let backup = null;
  if (preview.length) {
    const b = backupNow_(actor, '重置前');
    if (!b.ok) throw new AppError('INTERNAL', '重置前備份失敗，沒有清除任何資料：' + b.error);
    backup = b.name;

    // 物品 ID 接續舊的最大號
    const props = PropertiesService.getScriptProperties();
    const last = lastItemId(readRows_(itemSheet_()).map(function (r) { return r['物品ID']; }).concat([props.getProperty('LAST_ITEM_ID') || '']));
    if (last) props.setProperty('LAST_ITEM_ID', last);

    clearMemo_();
    preview.forEach(function (p) {
      const book = RESET_BOOKS_.filter(function (k) { return SCHEMA[k].name === p.book; })[0];
      const sh = sheet_(book, p.sheet);
      const lastRow = sh.getLastRow();
      if (lastRow > 1) sh.getRange(2, 1, lastRow - 1, Math.max(1, sh.getLastColumn())).clearContent();
    });
    clearMemo_();
  }

  let trashed = 0;
  let more = false;
  RESET_FOLDERS_.forEach(function (key) {
    if (more) return;
    let folder;
    try { folder = folderByKey_(key); } catch (e) { return; }
    [folder.getFolders(), folder.getFiles()].forEach(function (it) {
      while (!more && it.hasNext()) {
        if (Date.now() - started > RESET_TIME_LIMIT_MS_) { more = true; return; }
        const f = it.next();
        if (f.isTrashed()) continue;
        if (key === 'LOANS' && RESET_KEEP_LOAN_FOLDERS_.indexOf(f.getName()) !== -1) continue;
        f.setTrashed(true);
        trashed++;
      }
    });
  });

  writeLog_(actor, preview.length ? '資料重置' : '資料重置（繼續清檔案）', '系統', backup || '',
    preview.length ? preview.map(function (p) { return p.sheet + ' ' + p.rows; }).join('、') : '',
    { 備份: backup || '', 雲端檔案移到垃圾桶: trashed, 尚未清完: more ? '是' : '否' }, '正式上線前清除測試資料');
  return { backup: backup, sheets: preview, trashed: trashed, more: more };
}

/**
 * 在 Apps Script 編輯器執行（一次性）：v0.41 以前的資料重置會連臨時借用一起清掉，
 * 從最近一次「重置前」備份把臨時借用單補回來（單號已存在的跳過），附件與「借用/臨時借用」資料夾從垃圾桶救回。
 * 可重複執行，不會重複補。
 */
function restoreTempLoans() {
  const log = readRows_(sheet_('SYSTEM', '備份紀錄')).filter(function (r) { return r['類型'] === '重置前' && String(r['結果']).indexOf('成功') === 0; });
  if (!log.length) throw new Error('找不到「重置前」的備份紀錄');
  const name = log[log.length - 1]['檔名'];
  const f = backupFiles_().find(function (x) { return x.getName() === name; });
  if (!f) throw new Error('「備份」資料夾裡找不到 ' + name);
  const blob = Utilities.unzip(f.getBlob()).find(function (b) { return b.getName() === 'data.json'; });
  const data = JSON.parse(blob.getDataAsString('UTF-8'));
  const values = ((data.books.OPS || {}).sheets || {})['臨時借用'] || [];
  const headers = values[0] || [];
  const sh = tempSheet_();
  const have = {};
  readRows_(sh).forEach(function (r) { have[r['單號']] = true; });
  let added = 0;
  const fileIds = [];
  values.slice(1).forEach(function (v) {
    const o = {};
    headers.forEach(function (h, i) { o[h] = v[i]; });
    if (!o['單號'] || have[o['單號']]) return;
    appendRow_(sh, o);
    have[o['單號']] = true;
    added++;
    String(o['附件'] || '').split(',').filter(Boolean).forEach(function (id) { fileIds.push(id); });
  });
  let folders = 0;
  const it = folderByKey_('LOANS').getFolders();
  while (it.hasNext()) {
    const d = it.next();
    if (d.isTrashed() && RESET_KEEP_LOAN_FOLDERS_.indexOf(d.getName()) !== -1) { d.setTrashed(false); folders++; }
  }
  let files = 0;
  fileIds.forEach(function (id) {
    try { const x = DriveApp.getFileById(id); if (x.isTrashed()) { x.setTrashed(false); files++; } } catch (e) { /* 垃圾桶已清掉 */ }
  });
  bumpDataVersion_();
  const report = '從 ' + name + ' 補回臨時借用 ' + added + ' 張（備份裡共 ' + Math.max(0, values.length - 1) + ' 張），救回資料夾 ' + folders + '、附件 ' + files + ' 個';
  writeLog_(SYSTEM_MONTHLY_ACTOR_, '還原臨時借用', '系統', name, '', { 補回: added, 資料夾: folders, 附件: files }, '資料重置時一起清掉，從重置前備份補回', '編輯器');
  console.log(report);
  return report;
}
