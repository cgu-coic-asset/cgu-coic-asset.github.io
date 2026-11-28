/**
 * 保管單位：Super 在畫面新增、修改、停用（不刪除）。規則見 shared/unit.js。
 * 分頁是後來才加的，第一次用到時自動建立並放入預設三個單位，不必重跑 setup()。
 */

function unitSheet_() {
  const ss = book_('SYSTEM');
  let sh = ss.getSheetByName('單位');
  if (!sh) {
    ensureSheets_(ss, { '單位': SCHEMA.SYSTEM.sheets['單位'] }, []);
    sh = ss.getSheetByName('單位');
    seedUnits_(sh, []);
  }
  return schemaSheet_('SYSTEM', '單位');
}

/** 分頁沒有任何單位時放入預設單位（setup 與第一次使用時呼叫）。 */
function seedUnits_(sh, report) {
  if (readRows_(sh).length) return;
  const nowText = now_();
  DEFAULT_UNITS.forEach(function (u) {
    appendRow_(sh, stampNew(Object.assign({}, u), '系統初始化', nowText));
    report.push('預設單位 ' + u['簡寫'] + ' ' + u['中文名稱']);
  });
}

function loadUnits_() {
  return readRows_(unitSheet_()).map(publicRow_);
}

/** 預設保管單位（設定「預設保管單位」，沒設或找不到就用第一個啟用的單位）。 */
function defaultUnit_(units) {
  const list = units || loadUnits_();
  const u = findUnit(list, setting_('預設保管單位')) ||
    list.find(function (x) { return x['狀態'] === UNIT_ACTIVE; }) || list[0];
  return u ? u['簡寫'] : '';
}

/** 單位清單＋預設單位，以及各單位被幾件系所物品使用（含套用預設的）。 */
function unitList_() {
  const units = loadUnits_();
  const def = defaultUnit_(units);
  const counts = {};
  readRows_(itemSheet_()).forEach(function (r) {
    if (assetStatus(r) === '報廢') return;
    const u = findUnit(units, itemLoanPolicy(r, def).unit);
    const k = u ? u['簡寫'] : itemLoanPolicy(r, def).unit;
    counts[k] = (counts[k] || 0) + 1;
  });
  return { units: units, defaultUnit: def, counts: counts };
}

/**
 * 新增或修改單位。payload：{ unit: { 欄位… }, originalCode（修改時的簡寫；新增留空）, version }。
 */
function unitSave_(payload, actor) {
  const sh = unitSheet_();
  const all = readRows_(sh);
  const originalCode = String(payload.originalCode || '').trim();
  const v = validateUnit(payload.unit, all, originalCode);
  if (!v.ok) throw new AppError('BAD_REQUEST', v.errors.join('；'), { errors: v.errors });
  const nowText = now_();

  if (!originalCode) {
    const row = stampNew(Object.assign({}, v.data), actor.email, nowText);
    appendRow_(sh, row);
    writeLog_(actor, '新增單位', '單位', row['簡寫'], '', v.data, '', '網頁');
    return publicRow_(row);
  }

  const current = all.find(function (u) { return u['簡寫'] === originalCode; });
  if (!current) throw new AppError('NOT_FOUND', '找不到單位 ' + originalCode);
  const conflict = checkVersion(current, payload.version);
  if (conflict) throw new AppError('VERSION_CONFLICT', undefined, conflict);
  if (v.data['狀態'] === UNIT_INACTIVE && current['狀態'] !== UNIT_INACTIVE &&
      findUnit([current], setting_('預設保管單位'))) {
    throw new AppError('BAD_REQUEST', current['簡寫'] + ' 是預設保管單位，請先在設定改預設單位再停用');
  }
  const fields = ['中文名稱', '英文名稱', '主管職稱', '主管職稱英文', '上層單位', '狀態'];
  const result = applyChanges(current, v.data, fields, actor.email, nowText);
  if (!result.changed) return publicRow_(current);
  writeRow_(sh, current._row, result.row);
  writeLog_(actor, '修改單位', '單位', originalCode, result.before, result.after, '', '網頁');
  return publicRow_(result.row);
}
