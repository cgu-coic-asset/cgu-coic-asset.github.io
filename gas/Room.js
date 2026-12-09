/**
 * 房間與依房間點數（保管品）。規則見 shared/room.js。
 * 房間：Admin、Super 在畫面新增、修改、停用（不刪除），也可匯入房間清單 Excel。
 * 點數：只新增不改（掃錯只改狀態為作廢）；「寫入盤點結果」時依彙總替每筆保管品寫一筆盤點結果。
 */

function roomSheet_() {
  return schemaSheet_('SYSTEM', '房間');
}

function roomCountSheet_() {
  return schemaSheet_('OPS', '房間點數');
}

function loadRooms_() {
  return readRows_(roomSheet_()).map(publicRow_);
}

function roomList_() {
  return { rooms: loadRooms_() };
}

/** 新增或修改房間。payload：{ room: { 欄位… }, code（修改時；新增留空）, version }。 */
function roomSave_(payload, actor) {
  const sh = roomSheet_();
  const all = readRows_(sh);
  const code = String(payload.code || '').trim().toUpperCase();
  const v = validateRoom(payload.room, all, code);
  if (!v.ok) throw new AppError('BAD_REQUEST', v.errors.join('；'), { errors: v.errors });
  const nowText = now_();
  if (!code) {
    const row = stampNew(Object.assign({ 房間代碼: nextRoomCode(all.map(function (r) { return r['房間代碼']; })) }, v.data), actor.email, nowText);
    appendRow_(sh, row);
    writeLog_(actor, '新增房間', '房間', row['房間代碼'], '', v.data, '', '網頁');
    return publicRow_(row);
  }
  const current = all.find(function (r) { return r['房間代碼'] === code; });
  if (!current) throw new AppError('NOT_FOUND', '找不到房間 ' + code);
  const conflict = checkVersion(current, payload.version);
  if (conflict) throw new AppError('VERSION_CONFLICT', undefined, conflict);
  const result = applyChanges(current, v.data, ROOM_FIELDS.concat(['狀態']), actor.email, nowText);
  if (!result.changed) return publicRow_(current);
  writeRow_(sh, current._row, result.row);
  writeLog_(actor, '修改房間', '房間', code, result.before, result.after, '', '網頁');
  return publicRow_(result.row);
}

/**
 * 匯入房間清單（parseRoomSheet 的結果）：有房間代碼且已存在的更新，其他新增（給新代碼）。
 * 同名（同大樓）的已存在房間視為同一間，避免重複匯入變兩份。payload：{ rooms: [...] }。
 */
function roomImport_(payload, actor) {
  const sh = roomSheet_();
  const all = readRows_(sh);
  const list = payload.rooms || [];
  if (!list.length) throw new AppError('BAD_REQUEST', '檔案裡沒有房間');
  if (list.length > 1000) throw new AppError('BAD_REQUEST', '一次最多 1000 間');
  const nowText = now_();
  const codes = all.map(function (r) { return r['房間代碼']; });
  const added = [];
  const updated = [];
  const errors = [];
  const logs = [];
  list.forEach(function (input, i) {
    const same = all.find(function (r) {
      return (input['房間代碼'] && r['房間代碼'] === input['房間代碼']) ||
        (String(r['名稱'] || '').trim() === String(input['名稱'] || '').trim() && String(r['大樓'] || '').trim() === String(input['大樓'] || '').trim());
    });
    const v = validateRoom(input, all, same ? same['房間代碼'] : '');
    if (!v.ok) { errors.push('第 ' + (i + 2) + ' 列：' + v.errors.join('；')); return; }
    if (same) {
      const result = applyChanges(same, v.data, ROOM_FIELDS.concat(['狀態']), actor.email, nowText);
      if (!result.changed) return;
      writeRow_(sh, same._row, result.row);
      Object.assign(same, result.row);
      updated.push(same['房間代碼']);
      logs.push({ action: '修改房間', objectType: '房間', key: same['房間代碼'], before: result.before, after: result.after });
      return;
    }
    const code = nextRoomCode(codes);
    codes.push(code);
    const row = stampNew(Object.assign({ 房間代碼: code }, v.data), actor.email, nowText);
    appendRow_(sh, row);
    all.push(Object.assign({ _row: sh.getLastRow() }, row));
    added.push(code);
    logs.push({ action: '新增房間', objectType: '房間', key: code, before: '', after: v.data });
  });
  if (logs.length) writeLogs_(actor, logs, '匯入房間清單');
  return { added: added, updated: updated, errors: errors };
}

/** 保管品批次（進行中或已結束都可看）。 */
function custodyBatch_(batchId) {
  const batch = readRows_(batchSheet_()).find(function (b) { return b['批次編號'] === batchId; });
  if (!batch) throw new AppError('NOT_FOUND', '找不到盤點批次 ' + batchId);
  if (batch['類型'] !== 'CUSTODY') throw new AppError('BAD_REQUEST', '依房間點數只用在保管品批次');
  return batch;
}

/** 某批次的點數紀錄與房間清單。payload：{ batchId }。 */
function roomCounts_(payload) {
  const batch = custodyBatch_(payload.batchId);
  const records = readRows_(roomCountSheet_()).filter(function (r) { return r['批次編號'] === batch['批次編號'] && r['狀態'] === COUNT_VALID; }).map(publicRow_);
  return { batch: publicRow_(batch), records: records, rooms: loadRooms_() };
}

/**
 * 送出點數。payload：{ batchId, entries: [{ id（送出編號）, key（保管品鍵）, piece（流水號，0＝手動數量）, room, qty, at }] }。
 * 同一送出編號只存一次（斷線重送）。回傳 { saved: [送出編號], skipped: [{ id, reason }] }。
 */
function roomScan_(payload, actor) {
  // 隨手盤：批次編號記「隨手盤」，不必有盤點批次
  const spot = payload.batchId === SPOT_BATCH;
  const batch = spot ? { 批次編號: SPOT_BATCH, 狀態: BATCH_ACTIVE } : custodyBatch_(payload.batchId);
  if (isBatchVoid(batch)) throw new AppError('BAD_REQUEST', '批次已作廢');
  const entries = (payload.entries || []).slice(0, 200);
  const sh = roomCountSheet_();
  const existing = {};
  readRows_(sh).forEach(function (r) { if (r['送出編號']) existing[r['送出編號']] = true; });
  const rooms = {};
  loadRooms_().forEach(function (r) { rooms[r['房間代碼']] = r; });
  const custody = {};
  readRows_(schemaSheet_('CUSTODY', '保管品')).forEach(function (r) { custody[r['保管品鍵']] = r; });
  const nowText = now_();
  const end = isBatchActive(batch) ? '' : (batch['結束時間'] || batch['修改時間'] || '');
  const rows = [];
  const saved = [];
  const skipped = [];
  entries.forEach(function (e) {
    const id = String(e.id || '').slice(0, 40);
    if (!id) { skipped.push({ id: '', reason: '沒有送出編號' }); return; }
    if (existing[id]) { saved.push(id); return; }
    const at = submitTime_(e.at);
    if (end && at > end) { skipped.push({ id: id, reason: '批次已在 ' + end + ' 結束' }); return; }
    if (!rooms[e.room]) { skipped.push({ id: id, reason: '找不到房間 ' + e.room }); return; }
    if (!custody[e.key]) { skipped.push({ id: id, reason: '找不到保管品 ' + e.key }); return; }
    const piece = parseInt(e.piece, 10) || 0;
    if (spot && !piece) { skipped.push({ id: id, reason: '隨手盤只記有流水號的件貼紙' }); return; }
    const qty = piece ? 1 : parseInt(e.qty, 10);
    if (piece < 0 || piece > PIECE_MAX || isNaN(qty) || qty < 0 || qty > 100000) { skipped.push({ id: id, reason: '序號或數量不對' }); return; }
    existing[id] = true;
    saved.push(id);
    rows.push(stampNew({
      '點數編號': 'P' + at.replace(/\D/g, '') + '-' + Math.random().toString(36).slice(2, 6).toUpperCase(),
      '批次編號': batch['批次編號'], '保管品鍵': e.key, '序號': piece ? String(piece) : '', '房間代碼': e.room,
      '數量': String(qty), '盤點人': actor.email, '盤點時間': at, '送出編號': id, '狀態': COUNT_VALID,
    }, actor.email, nowText));
  });
  if (rows.length) appendRows_(sh, rows);
  return { saved: saved, skipped: skipped };
}

/** 掃錯取消：把某些送出編號的點數改成作廢。payload：{ batchId, ids: [送出編號] }。 */
function roomUndo_(payload, actor) {
  const batch = payload.batchId === SPOT_BATCH ? { 批次編號: SPOT_BATCH } : custodyBatch_(payload.batchId);
  const ids = {};
  (payload.ids || []).forEach(function (x) { ids[String(x)] = true; });
  const nowText = now_();
  let n = 0;
  updateRowsWhere_(roomCountSheet_(), function (r) {
    if (r['批次編號'] !== batch['批次編號'] || !ids[r['送出編號']] || r['狀態'] !== COUNT_VALID) return null;
    n++;
    return { '狀態': COUNT_VOID, '修改時間': nowText, '修改者': actor.email, '版本': String((parseInt(r['版本'], 10) || 0) + 1) };
  });
  return { voided: n };
}

/**
 * 寫入盤點結果：每筆有點到的保管品寫一筆（實際數量＝彙總數量，結果依帳面建議，實際位置＝各間分布）。
 * 沒點到的不寫（之後可再點或逐件盤）。可重複執行，以最後一次為準。payload：{ batchId, keys（省略＝全部有點到的） }。
 */
function roomApply_(payload, actor) {
  const batch = requireActiveBatch_(payload.batchId, 'CUSTODY');
  const data = roomCounts_({ batchId: batch['批次編號'] });
  const summary = roomCountSummary(data.records);
  const only = payload.keys && payload.keys.length ? payload.keys : null;
  const byKey = {};
  readRows_(schemaSheet_('CUSTODY', '保管品')).forEach(function (r) { byKey[r['保管品鍵']] = r; });
  const at = now_();
  const written = [];
  const skipped = [];
  Object.keys(summary).forEach(function (k) {
    if (only && only.indexOf(k) === -1) return;
    const s = summary[k];
    const main = byKey[k];
    if (!main) { skipped.push({ key: k, reason: '找不到' }); return; }
    if (!s.total) return;
    const result = suggestCustodyResult(String(s.total), main['帳面數量']) || '數量不符';
    try {
      writeInventoryResult_('CUSTODY', main, batch, {
        result: result, quantity: String(s.total), location: roomsText(s.rooms, data.rooms), note: '依房間點數',
      }, [], at, '', actor);
      written.push({ key: k, quantity: s.total, result: result });
    } catch (e) {
      skipped.push({ key: k, reason: e.message });
    }
  });
  return { written: written, skipped: skipped };
}

/**
 * 隨手盤資料：每件最後一次被掃到的房間（所有批次與隨手盤），以及房間清單。
 * 回傳 { rooms, lastSeen: [{ key, piece, room, at, by }] }。
 */
function roomSpot_() {
  const last = lastSeenPieces(readRows_(roomCountSheet_()));
  return { rooms: loadRooms_(), lastSeen: Object.keys(last).map(function (k) { return last[k]; }) };
}
