/**
 * 資料重置（Super，正式上線前清掉測試期資料用）。
 * 清空：固定資產、保管品、系所物品三本，以及「作業」整本（照片、盤點、借用、案件、臨時借用、候補、續借、L02 輸出…）；
 * 雲端的資產照片與借用／案件檔案移到垃圾桶（30 天內可救回；NAS 單向同步不會刪）。
 * 保留：管理者、設定、單位、備份紀錄、交接紀錄、操作紀錄（LOG 另加一筆「資料重置」）、匯入過的 Excel。
 * 先備份，備份失敗就不動。系所物品 ID 接續舊的最大號（LAST_ITEM_ID），舊貼紙的 QR 不會指到新物品。
 * 檔案多時一次做不完：資料已清空，回傳 more，再按一次繼續清檔案。
 */

var RESET_CONFIRM_TEXT = '清空全部資料';
var RESET_BOOKS_ = ['FIXED', 'CUSTODY', 'ITEM', 'OPS'];
var RESET_FOLDERS_ = ['PHOTOS_FIXED', 'PHOTOS_CUSTODY', 'PHOTOS_ITEM', 'LOANS'];
var RESET_TIME_LIMIT_MS_ = 4.5 * 60 * 1000;

/** 重置前看一下：各分頁筆數。 */
function resetPreview_() {
  const out = [];
  RESET_BOOKS_.forEach(function (book) {
    Object.keys(SCHEMA[book].sheets).forEach(function (name) {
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
    const ids = readRows_(itemSheet_()).map(function (r) { return r['物品ID']; }).concat([props.getProperty('LAST_ITEM_ID') || '']);
    const last = nextItemId(ids);
    props.setProperty('LAST_ITEM_ID', 'I' + ('000000' + (parseInt(last.slice(1), 10) - 1)).slice(-6));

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
