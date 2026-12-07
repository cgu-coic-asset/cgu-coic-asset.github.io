/**
 * 盤點：批次（範圍＝資產清單的篩選）、逐件結果（照片先存好才能送出）、User 自行盤點、Admin 退回。
 * 規則見 shared/inventory.js。結果只新增不改（同一件盤兩次以最後一次為準），退回只改狀態欄。
 */

function batchSheet_() {
  return schemaSheet_('OPS', '盤點批次');
}

function resultSheet_() {
  return schemaSheet_('OPS', '盤點結果');
}

function activeBatches_() {
  return readRows_(batchSheet_()).filter(isBatchActive).map(publicRow_);
}

/** 某類型最新的進行中批次；沒有回傳 null。 */
function latestActiveBatch_(type) {
  const list = activeBatches_().filter(function (b) { return b['類型'] === type; });
  return list.length ? list[list.length - 1] : null;
}

/**
 * 清單用的盤點資訊：{ batch, results }（本次批次＝該類型最新的進行中批次）；沒有批次回傳 null。
 * keys 不為 null 時只回傳這些鍵的結果（User 只看自己的）。
 */
function inventoryInfo_(type, keys) {
  const batch = latestActiveBatch_(type);
  if (!batch) return null;
  let results = latestResults(readRows_(resultSheet_()), batch['批次編號']);
  if (keys) {
    const picked = {};
    keys.forEach(function (k) { if (results[k]) picked[k] = results[k]; });
    results = picked;
  }
  Object.keys(results).forEach(function (k) { results[k] = publicRow_(results[k]); });
  return { batch: batch, results: results };
}

/** 資產頁用：可盤的進行中批次（同類型；連結固定資產的系所物品另含固定資產批次）與這件在各批次的最新結果。 */
function inventoryForAsset_(type, main) {
  const key = assetKey(type, main);
  const batches = activeBatches_().filter(function (b) {
    return b['類型'] === type || (type === 'ITEM' && main['資產編號'] && b['類型'] === 'FIXED');
  });
  const all = readRows_(resultSheet_());
  const results = {};
  batches.forEach(function (b) {
    const k = b['類型'] === type ? key : main['資產編號'];
    const r = latestResults(all, b['批次編號'])[k];
    if (r) results[b['批次編號']] = publicRow_(r);
  });
  return { batches: batches, results: results };
}

/** 批次清單；每批附「待核可」件數（Super 要處理的）。 */
function inventoryBatches_() {
  const latest = {};
  readRows_(resultSheet_()).forEach(function (r) {
    const k = r['批次編號'] + '\n' + r['資產鍵'];
    if (isNewerResult(r, latest[k])) latest[k] = r;
  });
  const pending = {};
  Object.keys(latest).forEach(function (k) {
    const r = latest[k];
    if (inventoryState(r) === '待核可') pending[r['批次編號']] = (pending[r['批次編號']] || 0) + 1;
  });
  const batches = readRows_(batchSheet_()).map(function (b) {
    return Object.assign(publicRow_(b), { pendingCount: pending[b['批次編號']] || 0 });
  }).reverse();
  return { batches: batches, managers: activeManagers_() };
}

function inventoryActive_() {
  return { batches: activeBatches_() };
}

/** 批次詳細：{ batch, results（本批次全部結果列，新到舊）, managers }。範圍內有哪些資產由前端用清單資料算。 */
function inventoryBatch_(payload) {
  const batch = readRows_(batchSheet_()).find(function (r) { return r['批次編號'] === payload.id; });
  if (!batch) throw new AppError('NOT_FOUND', '找不到這個盤點批次');
  const results = readRows_(resultSheet_()).filter(function (r) { return r['批次編號'] === payload.id; }).map(publicRow_).reverse();
  return { batch: publicRow_(batch), results: results, managers: activeManagers_() };
}

/** payload：{ type, name, scope（清單篩選物件；經管人可填 'me'）, endDate }。 */
function inventoryCreateBatch_(payload, actor) {
  const scope = cleanScope(Object.assign({}, payload.scope, { '資產鍵': undefined }));
  return createBatch_(payload.type, payload.name, scope, payload.endDate, '', actor);
}

function createBatch_(type, name, scope, endDate, fromId, actor) {
  const t = importTarget_(type);
  name = String(name || '').trim().slice(0, 100);
  if (!name) throw new AppError('BAD_REQUEST', '請填批次名稱');
  if (scope['經管人'] === 'me') scope['經管人'] = actor.email;
  const sh = batchSheet_();
  const all = readRows_(sh);
  const today = Utilities.formatDate(new Date(), TZ, 'yyyyMMdd');
  const id = nextBatchId(all.map(function (r) { return r['批次編號']; }), today);
  const row = stampNew({
    '批次編號': id, '名稱': name, '類型': type, '範圍說明': scopeText(scope, activeManagers_()),
    '開始日': today, '截止日': String(endDate || '').replace(/\D/g, '').slice(0, 8), '狀態': BATCH_ACTIVE,
    '範圍': JSON.stringify(scope), '來源批次': fromId || '',
  }, actor.email, now_());
  appendRow_(sh, row);
  writeLog_(actor, fromId ? '建立補盤批次' : '建立盤點批次', '盤點批次', id, '',
    { 名稱: name, 類型: t.label, 範圍: row['範圍說明'], 來源批次: fromId || undefined });
  return publicRow_(row);
}

function findBatch_(id) {
  const batch = readRows_(batchSheet_()).find(function (r) { return r['批次編號'] === id; });
  if (!batch) throw new AppError('NOT_FOUND', '找不到這個盤點批次');
  return batch;
}

/**
 * 結束批次。payload：{ id, version, followUp?: { keys（未盤的資產鍵）, endDate, name } }。
 * 結束後不能再新盤；已有的結果保留；結束前在裝置上盤好、晚一點才上傳的仍收（看盤點時間）。
 * followUp：把未盤的轉到新的補盤批次（範圍＝這些資產鍵），原批次就能結案。
 */
function inventoryCloseBatch_(payload, actor) {
  const sh = batchSheet_();
  const batch = findBatch_(payload.id);
  if (!isBatchActive(batch)) throw new AppError('BAD_REQUEST', '這個批次已經不是進行中');
  const conflict = checkVersion(batch, payload.version);
  if (conflict) throw new AppError('VERSION_CONFLICT', undefined, conflict);
  let follow = null;
  if (payload.followUp) {
    const keys = cleanScope({ '資產鍵': payload.followUp.keys || [] })['資產鍵'];
    if (!keys.length) throw new AppError('BAD_REQUEST', '沒有要轉補盤的資產');
    follow = createBatch_(batch['類型'], payload.followUp.name || followUpName(batch['名稱']), { '資產鍵': keys },
      payload.followUp.endDate, batch['批次編號'], actor);
  }
  const nowText = now_();
  const result = applyChanges(batch, { '狀態': BATCH_CLOSED, '結束時間': nowText, '轉入批次': follow ? follow['批次編號'] : '' },
    ['狀態', '結束時間', '轉入批次'], actor.email, nowText);
  writeRow_(sh, batch._row, result.row);
  writeLog_(actor, '結束盤點批次', '盤點批次', payload.id, result.before, result.after);
  return { batch: publicRow_(result.row), followUp: follow };
}

/** 重算這些資產的「最近盤點」欄（批次作廢、還原、刪除後）；目前位置不動（那是實際狀況）。 */
function recomputeAssetInventory_(type, keys, actor) {
  if (!keys.length) return;
  const t = importTarget_(type);
  const ash = targetSheet_(t);
  const last = lastValidResults(readRowsRaw_(resultSheet_()), type, keys);
  const nowText = now_();
  const want = {};
  keys.forEach(function (k) { want[k] = true; });
  const seen = {};
  readRowsRaw_(ash).forEach(function (row) {
    const k = assetKey(type, row);
    if (!want[k] || seen[k] || (type === 'FIXED' && String(row['增值次數'] || '0') !== '0')) return;
    seen[k] = true;
    const r = last[k];
    const changes = { '最近盤點日': r ? String(r['盤點時間']).replace(/\D/g, '').slice(0, 8) : '' };
    if (type === 'CUSTODY') changes['最近盤點數量'] = r ? r['實際數量'] : '';
    else changes['最近盤點結果'] = r ? r['結果'] : '';
    const res = applyChanges(row, changes, Object.keys(changes), actor.email, nowText);
    if (res.changed) writeRow_(ash, row._row, res.row);
  });
}

/** Super 作廢批次（測試、建錯）：結果全部改「作廢」，不算正式盤點；資料與照片保留，可還原或永久刪除。payload：{ id, reason }。 */
function inventoryVoidBatch_(payload, actor) {
  const reason = String(payload.reason || '').trim();
  if (!reason) throw new AppError('BAD_REQUEST', '請填作廢原因');
  const batch = findBatch_(payload.id);
  if (isBatchVoid(batch)) throw new AppError('BAD_REQUEST', '這個批次已經作廢');
  const touched = updateRowsWhere_(resultSheet_(), function (r) {
    if (r['批次編號'] !== batch['批次編號'] || r['狀態'] === RESULT_VOID) return null;
    return { '狀態': RESULT_VOID, '作廢前狀態': r['狀態'] || RESULT_VALID };
  });
  const nowText = now_();
  const result = applyChanges(batch, { '狀態': BATCH_VOID, '作廢原因': reason, '作廢前狀態': batch['狀態'] || BATCH_ACTIVE, '結束時間': batch['結束時間'] || nowText },
    ['狀態', '作廢原因', '作廢前狀態', '結束時間'], actor.email, nowText);
  writeRow_(batchSheet_(), batch._row, result.row);
  recomputeAssetInventory_(batch['類型'], uniqueKeys_(touched), actor);
  writeLog_(actor, '作廢盤點批次', '盤點批次', batch['批次編號'], result.before, Object.assign({ 結果筆數: touched.length }, result.after), reason);
  return publicRow_(result.row);
}

/** 還原作廢的批次：結果回到作廢前的狀態；批次回到作廢前狀態（原本進行中的改為已結束，要盤再建補盤）。 */
function inventoryRestoreBatch_(payload, actor) {
  const batch = findBatch_(payload.id);
  if (!isBatchVoid(batch)) throw new AppError('BAD_REQUEST', '這個批次沒有作廢');
  const touched = updateRowsWhere_(resultSheet_(), function (r) {
    if (r['批次編號'] !== batch['批次編號'] || r['狀態'] !== RESULT_VOID) return null;
    return { '狀態': r['作廢前狀態'] || RESULT_VALID, '作廢前狀態': '' };
  });
  const nowText = now_();
  const result = applyChanges(batch, { '狀態': BATCH_CLOSED, '作廢原因': '', '作廢前狀態': '' }, ['狀態', '作廢原因', '作廢前狀態'], actor.email, nowText);
  writeRow_(batchSheet_(), batch._row, result.row);
  recomputeAssetInventory_(batch['類型'], uniqueKeys_(touched), actor);
  writeLog_(actor, '還原盤點批次', '盤點批次', batch['批次編號'], result.before, Object.assign({ 結果筆數: touched.length }, result.after));
  return publicRow_(result.row);
}

/**
 * 永久刪除作廢的批次（只有 Super，要輸入批次編號確認）：刪掉批次、結果與這批次的盤點照片（雲端檔移到垃圾桶）。
 * LOG 留批次名稱、件數。
 */
function inventoryPurgeBatch_(payload, actor) {
  const batch = findBatch_(payload.id);
  if (!isBatchVoid(batch)) throw new AppError('BAD_REQUEST', '只能刪除已作廢的批次');
  if (String(payload.confirm || '').trim() !== batch['批次編號']) throw new AppError('BAD_REQUEST', '請輸入批次編號確認');
  const id = batch['批次編號'];
  const results = deleteRowsWhere_(resultSheet_(), function (r) { return r['批次編號'] === id; });
  const photos = deleteRowsWhere_(photoSheet_(), function (p) { return p['用途'] === '盤點' && p['關聯編號'] === id; });
  photos.forEach(function (p) { try { if (p['檔案ID']) DriveApp.getFileById(p['檔案ID']).setTrashed(true); } catch (e) { /* 檔案已不在 */ } });
  deleteRowsWhere_(batchSheet_(), function (r) { return r['批次編號'] === id; });
  writeLog_(actor, '永久刪除盤點批次', '盤點批次', id, { 名稱: batch['名稱'], 作廢原因: batch['作廢原因'] },
    { 結果筆數: results.length, 照片數: photos.length });
  return { results: results.length, photos: photos.length };
}

function uniqueKeys_(rows) {
  const seen = {};
  return rows.map(function (r) { return r['資產鍵']; }).filter(function (k) { if (seen[k]) return false; seen[k] = true; return true; });
}

/** User 只能盤自己名下的固定資產與保管品（依保管人代號）。 */
function assertCanInventory_(actor, type, main) {
  if (actor.role !== ROLE_USER) return;
  const code = String(main['保管人代號'] || '').toUpperCase();
  if (type === 'ITEM' || !code || (actor.codes || []).indexOf(code) === -1) {
    throw new AppError('FORBIDDEN', '只能盤點自己名下的財產');
  }
}

/** 盤點照片存在哪件底下：連結固定資產的系所物品存到該固定資產（盤點資料表要用）。 */
function photoTarget_(type, main) {
  if (type === 'ITEM' && String(main['資產編號'] || '')) return { type: 'FIXED', key: main['資產編號'] };
  return { type: type, key: photoAssetKey(type, main) };
}

/** 設定「盤點照片」：保管品、系所物品盤點要不要拍照（見 shared/inventory.js requiredPhotoCount）。 */
function invPhotoOn_() {
  return inventoryPhotoOn(setting_(INV_PHOTO_SETTING));
}

/** Super 切換保管品、系所物品盤點要不要拍照。payload：{ on }。 */
function inventorySetPhoto_(payload, actor) {
  const value = payload.on ? '要' : '不要';
  writeSetting_(INV_PHOTO_SETTING, value, actor);
  writeLog_(actor, '盤點照片' + (payload.on ? '改為要拍' : '改為不拍'), '設定', INV_PHOTO_SETTING, '', { 值: value }, '', '網頁');
  return { on: !!payload.on };
}

function requireActiveBatch_(batchId, type) {
  const batch = activeBatches_().find(function (b) { return b['批次編號'] === batchId; });
  if (!batch) throw new AppError('BAD_REQUEST', '這個盤點批次不存在或已結束，請重新整理');
  if (batch['類型'] !== type) throw new AppError('BAD_REQUEST', '批次類型和這件資產不符');
  return batch;
}

/** 盤點照片（用途「盤點」，關聯批次）。payload：{ type, key, batchId, base64, takenAt, originalName }。 */
function inventoryPhoto_(payload, actor) {
  const main = findAssetRows_(payload.type, payload.key)[0];
  assertCanInventory_(actor, payload.type, main);
  requireActiveBatch_(payload.batchId, payload.type);
  const target = photoTarget_(payload.type, main);
  return savePhoto_({
    type: target.type, key: target.key, purpose: '盤點', relatedId: payload.batchId,
    base64: payload.base64, takenAt: payload.takenAt, originalName: payload.originalName,
  }, actor);
}

/** 盤點後更新資產列：最近盤點日、最近盤點結果（固定資產、系所物品）或最近盤點數量（保管品）、目前位置（有填才改）。 */
function updateAssetAfterInventory_(type, main, input, actor, nowText, date) {
  const changes = { '最近盤點日': date };
  if (type === 'CUSTODY') changes['最近盤點數量'] = input.quantity;
  else changes['最近盤點結果'] = input.result;
  if (input.location) changes['目前位置'] = input.location;
  const result = applyChanges(main, changes, ['最近盤點日', '最近盤點結果', '最近盤點數量', '目前位置'], actor.email, nowText);
  if (result.changed) writeRow_(targetSheet_(importTarget_(type)), main._row, result.row);
  return result;
}

/**
 * 舊流程：盤點一件，照片已先用 inventory.photo 存好。payload：{ type, key, batchId, result, quantity, location, note, photoIds }。
 * （留著給還沒更新畫面的瀏覽器；新畫面用 inventory.submit 一次送出。）
 */
function inventoryRecord_(payload, actor) {
  const type = payload.type;
  const main = findAssetRows_(type, payload.key)[0];
  assertCanInventory_(actor, type, main);
  const batch = requireActiveBatch_(payload.batchId, type);
  const photoIds = (payload.photoIds || []).map(String).filter(Boolean);
  const target = photoTarget_(type, main);
  const photos = readRows_(photoSheet_()).filter(function (p) { return photoIds.indexOf(p['照片編號']) !== -1; });
  const bad = photos.length !== photoIds.length || photos.some(function (p) {
    return p['類型'] !== target.type || p['資產鍵'] !== target.key || p['用途'] !== '盤點' || p['狀態'] !== PHOTO_ACTIVE;
  });
  if (bad) throw new AppError('BAD_REQUEST', '照片和這件資產不符，請重新拍照');
  return writeInventoryResult_(type, main, batch, payload, photoIds, now_(), '', actor);
}

/**
 * 新流程：一次送出照片與結果（裝置先存好，背景上傳，斷線會重送）。
 * payload：{ submitId, type, key, batchId, result, quantity, location, note, shortReason, at（裝置上按送出的時間）,
 *   photos: [{ slot, base64, takenAt, originalName }] }。
 * 同一個 submitId 已經存過就直接回傳那一筆（重送不重複）。
 * 批次已結束但盤點時間早於結束時間的照收（關機或沒網路時盤的）；批次作廢則不收。
 */
function inventorySubmit_(payload, actor, prepared) {
  const submitId = String(payload.submitId || '').trim();
  if (!/^[A-Za-z0-9-]{8,64}$/.test(submitId)) throw new AppError('BAD_REQUEST', '缺少送出編號');
  const existing = readRows_(resultSheet_()).find(function (r) { return r['送出編號'] === submitId; });
  if (existing) { trashPrepared_(prepared); return { result: publicRow_(existing), linkedBatch: '', repeated: true }; }
  try {
    const type = payload.type;
    const main = findAssetRows_(type, payload.key)[0];
    assertCanInventory_(actor, type, main);
    const at = submitTime_(payload.at);
    const batch = batchForSubmit_(payload.batchId, type, at);
    const plan = submitPhotoPlan_(type, main, payload);
    const saved = savePhotos_({ type: plan.target.type, key: plan.target.key, purpose: '盤點', relatedId: batch['批次編號'] }, plan.list, actor, true, prepared);
    // 照片編號依照片格位置存（缺的格留空），盤點資料表才對得上
    const photoIds = plan.slots.map(function () { return ''; });
    plan.list.forEach(function (p, i) { photoIds[p.slotIndex] = saved[i]['照片編號']; });
    trashPrepared_(prepared); // 理論上都用掉了；有剩（例如同一張重複）就清掉
    return writeInventoryResult_(type, main, batch, payload, photoIds, at, submitId, actor);
  } catch (e) {
    trashPrepared_(prepared);
    throw e;
  }
}

/** 照片放哪一格：依裝置送來的格位，同一格重複的放到下一個空格；多的不收。回傳 { slots, list（附 slotIndex、slotName）, target }。 */
function submitPhotoPlan_(type, main, payload) {
  const slots = inventoryPhotoSlots(type, main);
  const used = slots.map(function () { return false; });
  const list = [];
  (payload.photos || []).forEach(function (p) {
    if (!p || !p.base64) return;
    let i = Math.max(0, Math.min(slots.length - 1, parseInt(p.slot, 10) || 0));
    if (used[i]) i = used.indexOf(false);
    if (i === -1) return;
    used[i] = true;
    list.push(Object.assign({}, p, { slotIndex: i, slotName: slots[i] }));
  });
  return { slots: slots, list: list, target: photoTarget_(type, main) };
}

/**
 * 排隊前的準備（不佔鎖）：先把照片檔建到雲端硬碟。重送（送出編號已存在）或資料有錯就不建，交給上鎖後的檢查回報。
 * 回傳 { 指紋: 雲端檔 }。
 */
function prepareInventorySubmit_(payload, actor) {
  try {
    const submitId = String(payload.submitId || '').trim();
    if (readRows_(resultSheet_()).some(function (r) { return r['送出編號'] === submitId; })) return {};
    const main = findAssetRows_(payload.type, payload.key)[0];
    assertCanInventory_(actor, payload.type, main);
    const plan = submitPhotoPlan_(payload.type, main, payload);
    if (!plan.list.length) return {};
    return preparePhotoFiles_({ type: plan.target.type, key: plan.target.key, purpose: '盤點', relatedId: payload.batchId }, plan.list);
  } catch (e) {
    return {};
  }
}

var SUBMIT_MANY_MAX = 5;

/** 一次送多件（背景上傳把排隊的幾件合成一個請求）。payload：{ items: [inventory.submit 的 payload] }；回傳 { results: [{ ok, data } | { ok: false, error }] }。 */
function prepareInventorySubmitMany_(payload, actor) {
  return (payload.items || []).slice(0, SUBMIT_MANY_MAX).map(function (it) { return prepareInventorySubmit_(it, actor); });
}

function inventorySubmitMany_(payload, actor, prepared) {
  const items = (payload.items || []).slice(0, SUBMIT_MANY_MAX);
  return {
    results: items.map(function (it, i) {
      try {
        return { ok: true, data: inventorySubmit_(it, actor, (prepared || [])[i]) };
      } catch (e) {
        return toErrorResponse(e);
      }
    }),
  };
}

/**
 * 先勾選、照片之後補：一次把多件標成「待補照片」（選結果，不附照片；不算已盤、不更新資產）。
 * 不用拍照的（設定「盤點照片」不要時的保管品、未連結固定資產的系所物品）直接寫有效結果、更新資產，
 * 保管品數量照帳面（找不到記 0；「數量不符」要逐件填，跳過）。勾選與掃描器快速盤點共用。
 * payload：{ batchId, type, keys, result, note }。已盤、待核可、已是待補照片的跳過。回傳 { marked（待補照片）, done（已盤）, skipped }。
 */
function inventoryMarkMany_(payload, actor) {
  const type = payload.type;
  const t = importTarget_(type);
  const batch = requireActiveBatch_(payload.batchId, type);
  if (INVENTORY_RESULTS[type].indexOf(payload.result) === -1) throw new AppError('BAD_REQUEST', '請選擇盤點結果');
  const keys = cleanScope({ '資產鍵': payload.keys || [] })['資產鍵'];
  if (!keys.length) throw new AppError('BAD_REQUEST', '請先勾選要標記的資產');
  const latest = latestResults(readRows_(resultSheet_()), batch['批次編號']);
  const byKey = {};
  readRows_(targetSheet_(t)).forEach(function (r) { const k = assetKey(type, r); if (!byKey[k]) byKey[k] = r; });
  const nowText = now_();
  const stamp = nowText.replace(/\D/g, '');
  const note = String(payload.note || '').trim().slice(0, 500);
  const method = actor.role === ROLE_USER ? INV_SELF : INV_ONSITE;
  const photoOn = invPhotoOn_();
  const rows = [];
  const skipped = [];
  let done = 0;
  keys.forEach(function (k) {
    const main = byKey[k];
    if (!main) { skipped.push({ key: k, reason: '找不到' }); return; }
    try { assertCanInventory_(actor, type, main); } catch (e) { skipped.push({ key: k, reason: e.message }); return; }
    const st = inventoryState(latest[k]);
    if (st === '已盤' || st === '待核可' || st === '待補照片') { skipped.push({ key: k, reason: st }); return; }
    if (!requiredPhotoCount(type, main, photoOn)) {
      const qty = quickQuantity(type, main, payload.result);
      if (qty === null) { skipped.push({ key: k, reason: payload.result === '數量不符' ? '數量不符要逐件填數量' : '帳面數量不是整數，請逐件盤' }); return; }
      writeInventoryResult_(type, main, batch, { result: payload.result, quantity: qty, location: '', note: note }, [], nowText, '', actor);
      done++;
      return;
    }
    rows.push(stampNew({
      '結果編號': 'R' + stamp + '-' + Math.random().toString(36).slice(2, 6).toUpperCase(),
      '批次編號': batch['批次編號'], '類型': type, '資產鍵': k, '結果': payload.result, '實際數量': '',
      '實際位置': '', '盤點人': actor.email, '盤點時間': nowText, '備註': note,
      '方式': method, '狀態': RESULT_NEED_PHOTO, '照片編號': '', '退回原因': '', '退回者': '', '退回時間': '',
    }, actor.email, nowText));
  });
  if (rows.length) {
    appendRows_(resultSheet_(), rows);
    writeLogs_(actor, rows.map(function (r) {
      return { action: '盤點（待補照片）', objectType: t.label, key: r['資產鍵'], before: '', after: { 批次: batch['批次編號'], 結果: r['結果'], 狀態: RESULT_NEED_PHOTO } };
    }), note);
  }
  return { marked: rows.length, done: done, skipped: skipped };
}

/** 裝置送來的盤點時間（yyyy-MM-dd HH:mm:ss）；沒有、格式不對或在未來（容許 10 分鐘誤差）就用現在。 */
function submitTime_(text) {
  const s = String(text || '');
  const now = now_();
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) return now;
  const limit = Utilities.formatDate(new Date(Date.now() + 10 * 60000), TZ, 'yyyy-MM-dd HH:mm:ss');
  return s > limit ? now : s;
}

/** 送出時找批次：進行中可收；已結束的只收結束前盤的；作廢、不存在、類型不符都不收。 */
function batchForSubmit_(batchId, type, at) {
  const batch = readRows_(batchSheet_()).find(function (b) { return b['批次編號'] === batchId; });
  if (!batch) throw new AppError('NOT_FOUND', '找不到盤點批次 ' + batchId + '（可能已被刪除）');
  if (batch['類型'] !== type) throw new AppError('BAD_REQUEST', '批次類型和這件資產不符');
  if (isBatchVoid(batch)) throw new AppError('BAD_REQUEST', '批次 ' + batchId + ' 已作廢，不能再送');
  if (!isBatchActive(batch)) {
    const end = batch['結束時間'] || batch['修改時間'] || '';
    if (!end || at > end) throw new AppError('BAD_REQUEST', '批次 ' + batchId + ' 已在 ' + (end || '之前') + ' 結束，這筆是之後才盤的');
  }
  return publicRow_(batch);
}

/**
 * 寫一筆盤點結果並更新資產；照片不足（Super 以外）存成「待核可」，核可後才更新資產的最近盤點。
 * photoIds：依照片格位置（可有空格）。連結固定資產的系所物品：同時替該固定資產在進行中的固定資產批次寫一筆。
 */
function writeInventoryResult_(type, main, batch, payload, photoIds, at, submitId, actor) {
  const t = importTarget_(type);
  const key = assetKey(type, main);
  const count = photoIds.filter(Boolean).length;
  const shortReason = String(payload.shortReason || '').trim().slice(0, 300);
  const photoOn = invPhotoOn_();
  const err = validateInventoryInput(type, main, { result: payload.result, photoCount: count, quantity: payload.quantity, shortReason: shortReason, photoOn: photoOn });
  if (err) throw new AppError('BAD_REQUEST', err);
  const isSuper = actor.role === ROLE_SUPER;
  const status = resultStatusFor(type, main, count, isSuper, photoOn);
  const short = count < requiredPhotoCount(type, main, photoOn);

  const nowText = now_();
  const date = at.replace(/\D/g, '').slice(0, 8);
  const stamp = at.replace(/\D/g, '').slice(0, 14);
  const input = {
    result: payload.result, quantity: type === 'CUSTODY' ? String(parseInt(payload.quantity, 10)) : '',
    location: String(payload.location || '').replace(/\s+/g, ' ').trim().slice(0, 100),
    note: String(payload.note || '').trim().slice(0, 500),
  };
  const method = actor.role === ROLE_USER ? INV_SELF : INV_ONSITE;
  const sh = resultSheet_();
  const logs = [];
  const makeResult = function (rtype, rkey, batchId, note, sid) {
    return stampNew({
      '結果編號': 'R' + stamp + '-' + Math.random().toString(36).slice(2, 6).toUpperCase(),
      '批次編號': batchId, '類型': rtype, '資產鍵': rkey, '結果': input.result, '實際數量': input.quantity,
      '實際位置': input.location, '盤點人': actor.email, '盤點時間': at, '備註': note,
      '方式': method, '狀態': status, '照片編號': photoIds.join(','), '退回原因': '', '退回者': '', '退回時間': '',
      '送出編號': sid, '照片不足原因': short ? shortReason : '',
      '核可者': short && isSuper ? actor.email : '', '核可時間': short && isSuper ? nowText : '',
    }, actor.email, nowText);
  };

  const rows = [makeResult(type, key, batch['批次編號'], input.note, submitId)];
  let linkedBatch = '';
  let fb = null;
  if (type === 'ITEM' && main['資產編號']) {
    fb = latestActiveBatch_('FIXED');
    if (fb) {
      rows.push(makeResult('FIXED', main['資產編號'], fb['批次編號'], '由系所物品 ' + (main['系所編號'] || main['物品ID']) + ' 盤點', submitId ? submitId + '-F' : ''));
      linkedBatch = fb['批次編號'];
    }
  }
  appendRows_(sh, rows);

  const valid = status === RESULT_VALID;
  const changed = valid ? updateAssetAfterInventory_(type, main, input, actor, nowText, date) : { before: '', after: {} };
  logs.push({
    action: method === INV_SELF ? '自行盤點' : '盤點', objectType: t.label, key: key, before: changed.before,
    after: Object.assign({ 批次: batch['批次編號'], 結果: input.result, 照片: count, 狀態: status, 照片不足原因: short ? shortReason : undefined }, changed.after),
  });
  if (fb) {
    const fixedMain = findAssetRows_('FIXED', main['資產編號'])[0];
    const fc = valid ? updateAssetAfterInventory_('FIXED', fixedMain, input, actor, nowText, date) : { before: '', after: {} };
    logs.push({
      action: '盤點', objectType: '固定資產', key: main['資產編號'], before: fc.before,
      after: Object.assign({ 批次: fb['批次編號'], 結果: input.result, 狀態: status, 來源: '系所物品 ' + (main['系所編號'] || main['物品ID']) }, fc.after),
    });
  }
  writeLogs_(actor, logs, input.note);
  return { result: publicRow_(rows[0]), linkedBatch: linkedBatch };
}

/** Super 核可照片不足的結果：改為有效、更新資產的最近盤點（連結固定資產的那筆一起）。payload：{ resultId, note }。 */
function inventoryApprove_(payload, actor) {
  const sh = resultSheet_();
  const all = readRows_(sh);
  const rec = all.find(function (r) { return r['結果編號'] === payload.resultId; });
  if (!rec) throw new AppError('NOT_FOUND', '找不到這筆盤點結果');
  if (rec['狀態'] !== RESULT_PENDING) throw new AppError('BAD_REQUEST', '這筆不是待核可');
  const batch = findBatch_(rec['批次編號']);
  if (isBatchVoid(batch)) throw new AppError('BAD_REQUEST', '批次已作廢');
  const linked = rec['送出編號'] ? all.filter(function (r) { return r['送出編號'] === rec['送出編號'] + '-F' && r['狀態'] === RESULT_PENDING; }) : [];
  const nowText = now_();
  const date = String(rec['盤點時間']).replace(/\D/g, '').slice(0, 8);
  const logs = [];
  [rec].concat(linked).forEach(function (r) {
    const res = applyChanges(r, { '狀態': RESULT_VALID, '核可者': actor.email, '核可時間': nowText }, ['狀態', '核可者', '核可時間'], actor.email, nowText);
    writeRow_(sh, r._row, res.row);
    const main = findAssetRows_(r['類型'], r['資產鍵'])[0];
    const input = { result: r['結果'], quantity: r['實際數量'], location: r['實際位置'] };
    const ac = updateAssetAfterInventory_(r['類型'], main, input, actor, nowText, date);
    logs.push({
      action: '核可盤點', objectType: importTarget_(r['類型']).label, key: r['資產鍵'], before: Object.assign({ 狀態: RESULT_PENDING }, ac.before),
      after: Object.assign({ 狀態: RESULT_VALID, 批次: r['批次編號'], 照片不足原因: rec['照片不足原因'] }, ac.after),
    });
  });
  writeLogs_(actor, logs, String(payload.note || '').trim());
  return publicRow_(Object.assign({}, rec, { '狀態': RESULT_VALID, '核可者': actor.email, '核可時間': nowText }));
}

/** Admin 退回一筆結果（照片不合格等），該件回到未盤。payload：{ resultId, reason }。 */
function inventoryReject_(payload, actor) {
  const reason = String(payload.reason || '').trim();
  if (!reason) throw new AppError('BAD_REQUEST', '請填退回原因');
  const sh = resultSheet_();
  const rec = readRows_(sh).find(function (r) { return r['結果編號'] === payload.resultId; });
  if (!rec) throw new AppError('NOT_FOUND', '找不到這筆盤點結果');
  const st = rec['狀態'] || RESULT_VALID;
  if ([RESULT_VALID, RESULT_PENDING, RESULT_NEED_PHOTO].indexOf(st) === -1) throw new AppError('BAD_REQUEST', '這筆結果已經退回或作廢');
  if (st === RESULT_PENDING && actor.role !== ROLE_SUPER) throw new AppError('FORBIDDEN', '待核可的結果只有 Super 能處理');
  const nowText = now_();
  const result = applyChanges(rec, { '狀態': RESULT_REJECTED, '退回原因': reason, '退回者': actor.email, '退回時間': nowText },
    ['狀態', '退回原因', '退回者', '退回時間'], actor.email, nowText);
  writeRow_(sh, rec._row, result.row);
  if (rec['類型'] !== 'CUSTODY') {
    const main = findAssetRows_(rec['類型'], rec['資產鍵'])[0];
    const ac = applyChanges(main, { '最近盤點結果': '退回' }, ['最近盤點結果'], actor.email, nowText);
    if (ac.changed) writeRow_(targetSheet_(importTarget_(rec['類型'])), main._row, ac.row);
  }
  writeLog_(actor, '退回盤點', importTarget_(rec['類型']).label, rec['資產鍵'], { 結果: rec['結果'], 盤點人: rec['盤點人'], 狀態: st }, { 狀態: RESULT_REJECTED }, reason);
  return publicRow_(result.row);
}
