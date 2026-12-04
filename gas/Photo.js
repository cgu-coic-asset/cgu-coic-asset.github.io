/**
 * 照片：上傳（先存檔、再寫紀錄）、列出、讀取、作廢。
 * 規則見 shared/photo.js；照片沒存好就不會有紀錄，流程（盤點、借還）以紀錄為準。
 */

const PHOTO_FOLDER_KEYS = { FIXED: 'FOLDER_PHOTOS_FIXED', CUSTODY: 'FOLDER_PHOTOS_CUSTODY', ITEM: 'FOLDER_PHOTOS_ITEM' };

function photoSheet_() {
  return schemaSheet_('OPS', '照片');
}

/** 確認資產存在，回傳主紀錄。 */
function findAssetForPhoto_(type, key) {
  const t = importTarget_(type);
  const row = readRows_(schemaSheet_(t.book, t.sheet)).find(function (r) { return photoAssetKey(type, r) === key; });
  if (!row) throw new AppError('NOT_FOUND', '找不到 ' + key);
  return row;
}

/** 資產的照片資料夾（照片/<類型>/<鍵>/）；create 為 false 時找不到回傳 null。 */
function assetPhotoFolder_(type, key, create) {
  const props = PropertiesService.getScriptProperties();
  let parentId = props.getProperty(PHOTO_FOLDER_KEYS[type]);
  if (!parentId) {
    // 之後新增的類型（系所物品）第一次上傳時自動建資料夾
    const photosId = props.getProperty('FOLDER_PHOTOS');
    if (!photosId) throw new AppError('NOT_CONFIGURED', '尚未執行 setup()：找不到照片資料夾');
    parentId = ensureChildFolder_(DriveApp.getFolderById(photosId), ASSET_TYPES[type].photoFolder, []).getId();
    props.setProperty(PHOTO_FOLDER_KEYS[type], parentId);
  }
  const parent = DriveApp.getFolderById(parentId);
  const it = parent.getFoldersByName(key);
  if (it.hasNext()) return it.next();
  return create ? parent.createFolder(key) : null;
}

/**
 * 存一張照片並寫紀錄（盤點、借還流程也呼叫這裡）。
 * p：{ type, key, purpose, base64, takenAt, originalName, relatedId }。
 */
function savePhoto_(p, actor) {
  return savePhotos_(p, [p], actor, false)[0];
}

/** 解開照片並檢查（大小、JPEG）；回傳 [{ p, bytes, fingerprint }]。 */
function decodePhotos_(items) {
  return items.map(function (p) {
    const bytes = Utilities.base64Decode(String(p.base64 || ''));
    if (!bytes.length) throw new AppError('BAD_REQUEST', '沒有收到照片');
    if (bytes.length > PHOTO_MAX_BYTES) throw new AppError('BAD_REQUEST', '照片超過 2 MB，請重新選擇（可能沒有壓縮成功）');
    if ((bytes[0] & 0xff) !== 0xff || (bytes[1] & 0xff) !== 0xd8) throw new AppError('BAD_REQUEST', '只接受 JPEG 照片');
    return { p: p, bytes: bytes, fingerprint: md5Hex_(bytes) };
  });
}

/** 照片檔名（規則見 shared/photo.js）：盤點「資產編號_盤點_批次_格位.jpg」，其他「資產編號_用途_日期_序號.jpg」。 */
function photoNameFor_(common, p, date, names) {
  if (common.purpose === '盤點' && p.slotName) return inventoryPhotoName(common.key, common.relatedId, p.slotName, names);
  return assetPhotoName(common.key, common.purpose, date, names);
}

/**
 * 同一件資產一次存多張（盤點一次送出三張）：照片表、資料夾只讀一次，紀錄一次寫入，LOG 一次寫。
 * common：{ type, key, purpose, relatedId }；items：[{ base64, takenAt, originalName, slotName }]。
 * reuseDup：同一張（指紋相同）已經存過時沿用那筆紀錄，不算錯誤（重送同一筆盤點時用）。
 * prepared：{ 指紋: 雲端檔 }，排隊前先建好的檔案（見 preparePhotoFiles_）；用不到的移到垃圾桶。
 * 照片沒存好就不會有紀錄：先建檔，全部建好才寫紀錄；中途被中斷只會留下沒有紀錄的檔案，重送時再存一次。
 */
function savePhotos_(common, items, actor, reuseDup, prepared) {
  importTarget_(common.type);
  if (PHOTO_PURPOSES.indexOf(common.purpose) === -1) throw new AppError('BAD_REQUEST', '照片用途不正確');
  findAssetForPhoto_(common.type, common.key);
  const pre = prepared || {};
  const decoded = decodePhotos_(items);

  const sh = photoSheet_();
  const mine = readRows_(sh).filter(function (r) { return r['類型'] === common.type && r['資產鍵'] === common.key; });
  const names = mine.map(function (r) { return r['檔名']; });
  const now = new Date();
  const date = Utilities.formatDate(now, TZ, 'yyyyMMdd');
  const nowText = now_();
  let folder = null;
  const out = [];
  const fresh = [];
  decoded.forEach(function (d) {
    const dup = mine.concat(fresh).find(function (r) { return r['指紋'] === d.fingerprint && r['狀態'] === PHOTO_ACTIVE; });
    if (dup) {
      if (reuseDup && dup['用途'] === common.purpose) {
        if (pre[d.fingerprint]) { try { pre[d.fingerprint].setTrashed(true); } catch (e) { /* 已不在 */ } delete pre[d.fingerprint]; }
        out.push(publicRow_(dup));
        return;
      }
      throw new AppError('DUPLICATE', '這張照片已經上傳過（' + dup['檔名'] + '）');
    }
    const name = photoNameFor_(common, d.p, date, names);
    names.push(name);
    let file = pre[d.fingerprint];
    if (file) {
      delete pre[d.fingerprint];
      if (file.getName() !== name) file.setName(name);
    } else {
      folder = folder || assetPhotoFolder_(common.type, common.key, true);
      file = folder.createFile(Utilities.newBlob(d.bytes, 'image/jpeg', name));
    }
    const record = stampNew({
      '照片編號': 'P' + Utilities.formatDate(now, TZ, 'yyyyMMddHHmmss') + '-' + d.fingerprint.slice(0, 4),
      '類型': common.type, '資產鍵': common.key, '用途': common.purpose, '關聯編號': common.relatedId || '',
      '雲端路徑': ['照片'].concat(photoFolderPath(common.type, common.key)).join('/'), '檔名': name,
      '拍攝時間': normalizeExifDate(d.p.takenAt), '原始檔名': String(d.p.originalName || '').slice(0, 200),
      '檔案大小': d.bytes.length, '指紋': d.fingerprint, '上傳者': actor.email, '上傳時間': nowText,
      '保留到': '', '狀態': PHOTO_ACTIVE, '檔案ID': file.getId(),
    }, actor.email, nowText);
    fresh.push(record);
    out.push(publicRow_(record));
  });
  if (fresh.length) {
    appendRows_(sh, fresh);
    writeLogs_(actor, fresh.map(function (r) {
      return {
        action: '上傳照片', objectType: importTarget_(common.type).label, key: common.key, before: '',
        after: { 照片編號: r['照片編號'], 用途: common.purpose, 檔名: r['檔名'], 拍攝時間: r['拍攝時間'] },
      };
    }));
  }
  return out;
}

/**
 * 排隊（上鎖）前先把檔案建到雲端硬碟：建檔最花時間，不必讓其他人等。回傳 { 指紋: 雲端檔 }。
 * 檔名先暫定，存紀錄時（savePhotos_）若撞名再改。
 */
function preparePhotoFiles_(common, items) {
  const decoded = decodePhotos_(items);
  // 已存過的（重送）不再建；檔名依資料夾現有檔名先決定好，存紀錄時才不必改名（NAS 單向同步，改名會留下兩份）
  const mine = readRows_(photoSheet_()).filter(function (r) { return r['類型'] === common.type && r['資產鍵'] === common.key; });
  const names = mine.map(function (r) { return r['檔名']; });
  const date = Utilities.formatDate(new Date(), TZ, 'yyyyMMdd');
  let folder = null;
  const out = {};
  decoded.forEach(function (d) {
    if (out[d.fingerprint] || mine.some(function (r) { return r['指紋'] === d.fingerprint && r['狀態'] === PHOTO_ACTIVE; })) return;
    const name = photoNameFor_(common, d.p, date, names);
    names.push(name);
    folder = folder || assetPhotoFolder_(common.type, common.key, true);
    out[d.fingerprint] = folder.createFile(Utilities.newBlob(d.bytes, 'image/jpeg', name));
  });
  return out;
}

/** 沒用到的預建檔案移到垃圾桶（送出失敗時）。 */
function trashPrepared_(prepared) {
  Object.keys(prepared || {}).forEach(function (k) { try { prepared[k].setTrashed(true); } catch (e) { /* 已不在 */ } });
}

/** 建檔照片上傳（盤點、借還照片由各自的流程上傳）。 */
function photoUpload_(payload, actor) {
  if (payload.purpose && payload.purpose !== '建檔') throw new AppError('BAD_REQUEST', '這裡只能上傳建檔照片');
  return savePhoto_(Object.assign({}, payload, { purpose: '建檔' }), actor);
}

/** 某資產的有效照片紀錄（新到舊）。 */
function photoList_(payload) {
  importTarget_(payload.type);
  return readRows_(photoSheet_())
    .filter(function (r) { return r['類型'] === payload.type && r['資產鍵'] === payload.key && r['狀態'] === PHOTO_ACTIVE; })
    .reverse().map(publicRow_);
}

/** 照片紀錄對應的雲端檔案。先用檔案ID，找不到再依路徑與檔名找。 */
function photoFile_(rec) {
  let file = null;
  try { file = rec['檔案ID'] ? DriveApp.getFileById(rec['檔案ID']) : null; } catch (e) { file = null; }
  if (!file) {
    const folder = assetPhotoFolder_(rec['類型'], rec['資產鍵'], false);
    const it = folder ? folder.getFilesByName(rec['檔名']) : null;
    file = it && it.hasNext() ? it.next() : null;
  }
  if (!file) throw new AppError('NOT_FOUND', '雲端找不到照片檔（' + rec['雲端路徑'] + '/' + rec['檔名'] + '）');
  return file;
}

/** 讀照片內容（base64）。 */
function photoGet_(payload) {
  const rec = readRows_(photoSheet_()).find(function (r) { return r['照片編號'] === payload.id; });
  if (!rec) throw new AppError('NOT_FOUND', '找不到這張照片');
  return { id: rec['照片編號'], base64: Utilities.base64Encode(photoFile_(rec).getBlob().getBytes()) };
}

/**
 * 縮圖（清單用）：雲端硬碟產生的縮圖，快取 6 小時；沒有縮圖時退回原圖。
 * 回傳 { id, base64, mime }。
 */
function photoThumb_(rec) {
  const cache = CacheService.getScriptCache();
  const cacheKey = 'thumb_' + rec['照片編號'];
  const cached = cache.get(cacheKey);
  if (cached) return JSON.parse(cached);
  const file = photoFile_(rec);
  let blob = null;
  try { blob = file.getThumbnail(); } catch (e) { blob = null; }
  if (!blob) blob = file.getBlob();
  const out = { id: rec['照片編號'], base64: Utilities.base64Encode(blob.getBytes()), mime: blob.getContentType() || 'image/jpeg' };
  if (out.base64.length < 90000) cache.put(cacheKey, JSON.stringify(out), 21600);
  return out;
}

/** 作廢照片：紀錄改為作廢（不刪檔，NAS 仍保留），寫 LOG。 */
function photoVoid_(payload, actor) {
  if (!String(payload.reason || '').trim()) throw new AppError('BAD_REQUEST', '請填寫作廢原因');
  const sh = photoSheet_();
  const rec = readRows_(sh).find(function (r) { return r['照片編號'] === payload.id; });
  if (!rec) throw new AppError('NOT_FOUND', '找不到這張照片');
  if (rec['狀態'] !== PHOTO_ACTIVE) return publicRow_(rec);
  const result = applyChanges(rec, { '狀態': PHOTO_VOID, '作廢原因': payload.reason }, ['狀態', '作廢原因'], actor.email, now_());
  writeRow_(sh, rec._row, result.row);
  writeLog_(actor, '作廢照片', importTarget_(rec['類型']).label, rec['資產鍵'],
    { 照片編號: rec['照片編號'], 狀態: PHOTO_ACTIVE }, { 狀態: PHOTO_VOID }, payload.reason);
  return publicRow_(result.row);
}

/** 清單篩選用：各資產的照片數。 */
function photoCountsAll_() {
  return photoCounts(readRows_(photoSheet_()));
}
