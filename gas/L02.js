/**
 * 借用記錄表 L02（M2-10）：定期輸出的固定資產借用／送修紀錄清冊。規則見 shared/l02.js。
 * 輸出時建立「輸出紀錄」（O日期-序號，存期間與條件，可重印），簽好的掃描檔上傳到該紀錄。
 * 借用 B 的送修單、借用單掃描檔上傳到固定資產紀錄（簽核單欄），當作該筆的簽名憑證。
 */

function l02OutputSheet_() {
  return schemaSheet_('OPS', '借用記錄表輸出');
}

function l02Filter_(p) {
  const f = p || {};
  return {
    from: normalizeDate(f.from) || '', to: normalizeDate(f.to) || '', custodian: String(f.custodian || '').trim(),
    dept: String(f.dept || '').trim(), event: FR_EVENTS.indexOf(f.event) === -1 ? '' : f.event, key: String(f.key || '').trim(),
  };
}

/** 組表：回傳 { groups（只含印表用的欄位）, summary }。 */
function l02Build_(filter) {
  const assets = readRows_(targetSheet_(importTarget_('FIXED')));
  const records = readRows_(recordSheet_());
  const loanScans = {};
  readRows_(loanSheet_()).forEach(function (l) { loanScans[l['借用單號']] = String(l['簽核單'] || '').split(',').filter(Boolean).length; });
  const codes = itemCodesByFixed_();
  // 歸還過的明細對應的 L03 歸還收據編號
  const returnNos = {};
  const details = readRows_(loanDetailSheet_());
  const byLoan = {};
  details.forEach(function (d) { (byLoan[d['借用單號']] = byLoan[d['借用單號']] || []).push(d); });
  Object.keys(byLoan).forEach(function (id) {
    returnBatches(id, byLoan[id]).forEach(function (b) { b.detailIds.forEach(function (x) { returnNos[x] = b.no; }); });
  });
  const built = buildL02(assets, records, loanScans, filter, returnNos);
  const groups = built.map(function (g) {
    const a = g.asset;
    const serial = displaySerial(a);
    return {
      asset: { 資產編號: a['資產編號'], 系所編號: codes[a['資產編號']] || '', 名稱: assetName('FIXED', a), 廠牌規格: a['廠牌規格'] || '',
        序號: serial.text, 序號是請購案號: serial.isPurchaseNo, 保管人代號: a['保管人代號'] || '', 保管人姓名: a['保管人姓名'] || '',
        部門代號: a['部門代號'] || '', 配件: a['配件'] || '', 狀態: assetStatus(a) },
      rows: g.rows.map(function (x) {
        const r = x.rec;
        return { 紀錄編號: r['紀錄編號'], 事件: r['事件'], 原因: r['原因'], 地點: r['地點'], 借用部門或廠商: r['借用部門或廠商'], 借用人: r['借用人'],
          預計開始: r['預計開始'], 預計結束: r['預計結束'], 借出日: recordSpan(r).start, 經辦: r['經辦'], 狀態: r['狀態'], 歸還日期: r['歸還日期'],
          歸還經辦: r['歸還經辦'], 歸還狀況: r['歸還狀況'], 歸還說明: r['歸還說明'], 來源: r['來源'], 憑證: x.voucher.text, 已上傳: x.voucher.uploaded };
      }),
    };
  });
  return { groups: groups, summary: l02Summary(built) };
}

/** 輸出頁的選項與預覽。payload：條件（沒有期間時用預設期間）。 */
function l02Data_(payload) {
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const outputs = readRows_(l02OutputSheet_()).map(publicRow_).reverse();
  const last = outputs[0];
  const def = l02DefaultPeriod(last ? last['期間迄'] : '', today);
  const filter = l02Filter_(payload);
  if (!filter.key && (!filter.from || !filter.to)) { filter.from = def.from; filter.to = def.to; }
  const assets = readRows_(targetSheet_(importTarget_('FIXED')));
  const options = {
    custodians: distinctPairs_(assets, '保管人代號', '保管人姓名'),
    depts: distinctPairs_(assets, '部門代號', ''),
  };
  const b = l02Build_(filter);
  return { filter: filter, defaultPeriod: def, groups: b.groups, summary: b.summary, outputs: outputs.slice(0, 30), options: options,
    unit: setting_('單位名稱'), today: today };
}

function distinctPairs_(rows, codeField, nameField) {
  const seen = {};
  rows.forEach(function (r) {
    const c = String(r[codeField] || '').trim();
    if (c && !seen[c]) seen[c] = nameField ? String(r[nameField] || '').trim() : '';
  });
  return Object.keys(seen).sort().map(function (c) { return { code: c, name: seen[c] }; });
}

/** 建立輸出紀錄。payload：條件（須有期間）。回傳輸出紀錄與表格內容。 */
function l02Create_(payload, actor) {
  const filter = l02Filter_(payload);
  if (!filter.from || !filter.to || filter.from > filter.to) throw new AppError('BAD_REQUEST', '請選擇正確的期間');
  const b = l02Build_(filter);
  if (!b.groups.length) throw new AppError('BAD_REQUEST', '這個期間沒有任何借用或送修紀錄，不用輸出');
  const s = b.summary;
  const sh = l02OutputSheet_();
  const nowText = now_();
  const id = nextOutputId(readRows_(sh).map(function (r) { return r['輸出編號']; }), Utilities.formatDate(new Date(), TZ, 'yyyyMMdd'));
  const row = stampNew({ '輸出編號': id, '期間起': filter.from, '期間迄': filter.to, '條件': JSON.stringify(filter), '件數': s.assets, '筆數': s.records,
    '憑證未上傳': s.missing, '掃描檔': '', '製表人': actor.name || actor.email }, actor.email, nowText);
  appendRow_(sh, row);
  writeLog_(actor, '借用記錄表輸出', '借用記錄表', id, '', { 期間: filter.from + '～' + filter.to, 件數: s.assets, 筆數: s.records, 憑證未上傳: s.missing }, '', '網頁');
  return { output: publicRow_(row), groups: b.groups, summary: s, unit: setting_('單位名稱') };
}

function findOutput_(id) {
  const row = readRows_(l02OutputSheet_()).find(function (r) { return r['輸出編號'] === String(id || '').trim().toUpperCase(); });
  if (!row) throw new AppError('NOT_FOUND', '找不到輸出紀錄 ' + id);
  return row;
}

/** 重印某次輸出（依當時的條件重新組表；之後補上傳的憑證會顯示已上傳）。 */
function l02Output_(payload) {
  const row = findOutput_(payload.id);
  let filter = {};
  try { filter = JSON.parse(row['條件'] || '{}'); } catch (e) { filter = {}; }
  filter = l02Filter_(filter);
  const b = l02Build_(filter);
  return { output: publicRow_(row), groups: b.groups, summary: b.summary, unit: setting_('單位名稱') };
}

/** 存檔共用：檔案放 借用/<資料夾>/<編號>/，回傳檔案。 */
function saveVoucherFile_(folderName, id, payload, prefix) {
  const mimes = { 'image/jpeg': 'jpg', 'image/png': 'png', 'application/pdf': 'pdf' };
  if (!mimes[payload.mime]) throw new AppError('BAD_REQUEST', '只接受 JPEG、PNG 或 PDF');
  const bytes = Utilities.base64Decode(String(payload.base64 || ''));
  if (!bytes.length) throw new AppError('BAD_REQUEST', '沒有收到檔案');
  if (bytes.length > 5 * 1024 * 1024) throw new AppError('BAD_REQUEST', '檔案超過 5 MB');
  const rootId = PropertiesService.getScriptProperties().getProperty('FOLDER_LOANS');
  if (!rootId) throw new AppError('NOT_CONFIGURED', '尚未執行 setup()：找不到借用資料夾');
  const folder = ensureChildFolder_(ensureChildFolder_(DriveApp.getFolderById(rootId), folderName, []), id, []);
  const name = prefix + '_' + Utilities.formatDate(new Date(), TZ, 'yyyyMMdd-HHmmss') + '.' + mimes[payload.mime];
  return folder.createFile(Utilities.newBlob(bytes, payload.mime, name));
}

/** 上傳簽好的輸出掃描檔。payload：{ id, base64, mime, name }。 */
function l02Attach_(payload, actor) {
  const row = findOutput_(payload.id);
  const file = saveVoucherFile_('借用記錄表', row['輸出編號'], payload, '借用記錄表');
  const ids = String(row['掃描檔'] || '').split(',').filter(Boolean).concat([file.getId()]);
  const r = applyChanges(row, { '掃描檔': ids.join(',') }, ['掃描檔'], actor.email, now_());
  writeRow_(l02OutputSheet_(), row._row, r.row);
  writeLog_(actor, '借用記錄表上傳', '借用記錄表', row['輸出編號'], '', { 檔名: file.getName() }, '', '網頁');
  return { output: publicRow_(r.row) };
}

function l02File_(payload) {
  const row = findOutput_(payload.id);
  if (String(row['掃描檔'] || '').split(',').indexOf(payload.fileId) === -1) throw new AppError('NOT_FOUND', '找不到這個檔案');
  const blob = DriveApp.getFileById(payload.fileId).getBlob();
  return { name: blob.getName(), mime: blob.getContentType(), base64: Utilities.base64Encode(blob.getBytes()) };
}

/** 借用 B 上傳送修單／借用單掃描檔當憑證。payload：{ id（紀錄編號）, base64, mime, name }。User 限自己名下。 */
function fixedAttach_(payload, actor) {
  const rec = findRecord_(payload.id);
  fixedMainForRecord_(rec['資產編號'], actor);
  const file = saveVoucherFile_('固定資產紀錄', rec['紀錄編號'], payload, rec['事件'] === '送修' ? '送修單' : '借用單');
  const ids = String(rec['簽核單'] || '').split(',').filter(Boolean).concat([file.getId()]);
  const r = applyChanges(rec, { '簽核單': ids.join(',') }, ['簽核單'], actor.email, now_());
  writeRow_(recordSheet_(), rec._row, r.row);
  writeLog_(actor, '上傳紀錄憑證', '固定資產紀錄', rec['紀錄編號'], '', { 檔名: file.getName() }, '', '網頁');
  return { record: publicRow_(r.row) };
}

function fixedFile_(payload, actor) {
  const rec = findRecord_(payload.id);
  fixedMainForRecord_(rec['資產編號'], actor);
  if (String(rec['簽核單'] || '').split(',').indexOf(payload.fileId) === -1) throw new AppError('NOT_FOUND', '找不到這個檔案');
  const blob = DriveApp.getFileById(payload.fileId).getBlob();
  return { name: blob.getName(), mime: blob.getContentType(), base64: Utilities.base64Encode(blob.getBytes()) };
}

/** 每月提醒信用：最近一次輸出日與距今月數。 */
function l02LastOutput_() {
  const rows = readRows_(l02OutputSheet_());
  const last = rows[rows.length - 1];
  return last ? { id: last['輸出編號'], date: String(last['建立時間']).slice(0, 10) } : null;
}
