/**
 * 保管單位與物品借用設定（純邏輯，前後端共用）。
 * - 單位：Super 在畫面增減、停用；簡寫是物品參照用的鍵，建立後不能改。主管職稱印在借用申請單的主管簽名格。
 * - 系所物品三個欄位：保管單位、需主管簽核、設備等級。空白時用預設：
 *   保管單位＝設定「預設保管單位」；需主管簽核＝連結固定資產才要；設備等級＝連結學校清冊（固定資產、保管品）是主要設備，無帳物品是耗材附件。
 * - 一張申請含不同保管單位的物品時拆成多張，每張只找一位主管簽。
 */

var UNIT_ACTIVE = '啟用';
var UNIT_INACTIVE = '停用';
var UNIT_STATES = [UNIT_ACTIVE, UNIT_INACTIVE];
var UNIT_CODE_RE = /^[A-Za-z][A-Za-z0-9]{0,9}$/;

/** 單位分頁可編輯的欄位與長度上限。 */
var UNIT_FIELDS = [
  { name: '簡寫', max: 10, required: true },
  { name: '中文名稱', max: 50, required: true },
  { name: '英文名稱', max: 100, required: false },
  { name: '主管職稱', max: 20, required: true },
  { name: '主管職稱英文', max: 50, required: false },
  { name: '上層單位', max: 10, required: false },
  { name: '狀態', max: 4, required: true },
];

/** 第一次使用時建立的單位（2026-11-28 確認）。 */
var DEFAULT_UNITS = [
  { '簡寫': 'COIC', '中文名稱': '智慧運算學院', '英文名稱': 'College of Intelligent Computing', '主管職稱': '院長', '主管職稱英文': 'Dean', '上層單位': '', '狀態': UNIT_ACTIVE },
  { '簡寫': 'DoAI', '中文名稱': '人工智慧學系', '英文名稱': 'Department of Artificial Intelligence', '主管職稱': '系主任', '主管職稱英文': 'Chair', '上層單位': 'COIC', '狀態': UNIT_ACTIVE },
  { '簡寫': 'HDS', '中文名稱': '健康數據科學研究所', '英文名稱': 'Institute of Health Data Science', '主管職稱': '所長', '主管職稱英文': 'Director', '上層單位': 'COIC', '狀態': UNIT_ACTIVE },
];

var ITEM_LEVEL_MAJOR = '主要設備';
var ITEM_LEVEL_MINOR = '耗材附件';
var ITEM_LEVELS = [ITEM_LEVEL_MAJOR, ITEM_LEVEL_MINOR];
var YES_NO = ['是', '否'];

function findUnit(units, code) {
  const c = String(code || '').trim().toLowerCase();
  if (!c) return null;
  return (units || []).find(function (u) { return String(u['簡寫']).toLowerCase() === c; }) || null;
}

/** 新增或修改單位前檢查。input：表單值；units：現有單位；originalCode：修改時的原簡寫（新增留空）。 */
function validateUnit(input, units, originalCode) {
  const errors = [];
  const data = {};
  const src = input || {};
  UNIT_FIELDS.forEach(function (f) {
    const v = String(src[f.name] === undefined || src[f.name] === null ? '' : src[f.name]).replace(/\s+/g, ' ').trim().slice(0, f.max);
    data[f.name] = v;
  });
  if (!data['狀態']) data['狀態'] = UNIT_ACTIVE;
  UNIT_FIELDS.forEach(function (f) { if (f.required && !data[f.name]) errors.push('請填寫' + f.name); });
  const others = (units || []).filter(function (u) { return !originalCode || String(u['簡寫']).toLowerCase() !== String(originalCode).toLowerCase(); });
  if (originalCode) {
    if (data['簡寫'] !== originalCode) errors.push('簡寫建立後不能修改');
  } else if (data['簡寫']) {
    if (!UNIT_CODE_RE.test(data['簡寫'])) errors.push('簡寫只能是英文開頭的英數字（最多 10 字），例：DoAI');
    else if (findUnit(others, data['簡寫'])) errors.push('簡寫 ' + data['簡寫'] + ' 已經有了');
  }
  if (UNIT_STATES.indexOf(data['狀態']) === -1) errors.push('狀態只能是啟用或停用');
  if (data['上層單位']) {
    const parent = findUnit(others, data['上層單位']);
    if (String(data['上層單位']).toLowerCase() === String(data['簡寫']).toLowerCase()) errors.push('上層單位不能是自己');
    else if (!parent) errors.push('找不到上層單位 ' + data['上層單位']);
    else {
      data['上層單位'] = parent['簡寫'];
      // 不可形成循環：往上找不能回到自己
      const seen = {};
      let p = parent;
      while (p && p['上層單位'] && !seen[p['簡寫']]) {
        seen[p['簡寫']] = true;
        if (String(p['上層單位']).toLowerCase() === String(data['簡寫']).toLowerCase()) { errors.push('上層單位會形成循環'); break; }
        p = findUnit(others, p['上層單位']);
      }
    }
  }
  return { ok: !errors.length, errors: errors, data: data };
}

/** 單位顯示名稱：「人工智慧學系 DoAI」；找不到就回傳簡寫。 */
function unitLabel(units, code) {
  const u = findUnit(units, code);
  return u ? u['中文名稱'] + ' ' + u['簡寫'] : String(code || '');
}

/** 主管簽名格文字：{ zh: '保管單位主管：系主任', en: 'Head of Custodial Unit: Chair' }。 */
function supervisorTitle(unit) {
  const u = unit || {};
  return {
    zh: '保管單位主管' + (u['主管職稱'] ? '：' + u['主管職稱'] : ''),
    en: 'Head of Custodial Unit' + (u['主管職稱英文'] ? ': ' + u['主管職稱英文'] : ''),
  };
}

/**
 * 系所物品的借用設定（空白欄位套預設）。
 * 回傳 { unit（簡寫）, needApproval（布林）, level, defaults: { unit, approval, level 是否用預設 } }。
 */
function itemLoanPolicy(item, defaultUnit) {
  const r = item || {};
  const linkedFixed = !!String(r['資產編號'] || '').trim();
  const linkedBook = linkedFixed || !!String(r['保管品鍵'] || '').trim();
  const unit = String(r['保管單位'] || '').trim();
  const approval = String(r['需主管簽核'] || '').trim();
  const level = String(r['設備等級'] || '').trim();
  return {
    unit: unit || String(defaultUnit || ''),
    needApproval: approval ? approval === '是' : linkedFixed,
    level: ITEM_LEVELS.indexOf(level) !== -1 ? level : (linkedBook ? ITEM_LEVEL_MAJOR : ITEM_LEVEL_MINOR),
    defaults: { unit: !unit, approval: !approval, level: ITEM_LEVELS.indexOf(level) === -1 },
  };
}

/** 修改物品三個欄位前檢查；空白＝回到預設。回傳錯誤訊息陣列。 */
function itemPolicyErrors(changes, units) {
  const errors = [];
  const c = changes || {};
  if (c['保管單位'] !== undefined && String(c['保管單位']).trim()) {
    const u = findUnit(units, c['保管單位']);
    if (!u) errors.push('找不到保管單位 ' + c['保管單位']);
    else if (u['狀態'] !== UNIT_ACTIVE) errors.push('保管單位 ' + u['簡寫'] + ' 已停用');
  }
  if (c['需主管簽核'] !== undefined && c['需主管簽核'] !== '' && YES_NO.indexOf(c['需主管簽核']) === -1) errors.push('需主管簽核只能是「是」或「否」');
  if (c['設備等級'] !== undefined && c['設備等級'] !== '' && ITEM_LEVELS.indexOf(c['設備等級']) === -1) errors.push('設備等級只能是' + ITEM_LEVELS.join('或'));
  return errors;
}

/**
 * 申請依保管單位拆單。items：物品列（依勾選順序）；回傳 [{ unit, needApproval, items }]，依單位第一次出現的順序。
 * needApproval：這張單只要有一件需主管簽核就要。
 */
function splitByUnit(items, defaultUnit) {
  const groups = [];
  (items || []).forEach(function (it) {
    const p = itemLoanPolicy(it, defaultUnit);
    const key = p.unit.toLowerCase();
    let g = groups.find(function (x) { return x.unit.toLowerCase() === key; });
    if (!g) { g = { unit: p.unit, needApproval: false, items: [] }; groups.push(g); }
    g.items.push(it);
    if (p.needApproval) g.needApproval = true;
  });
  return groups;
}

if (typeof module !== 'undefined') {
  module.exports = {
    UNIT_ACTIVE, UNIT_INACTIVE, UNIT_STATES, UNIT_FIELDS, DEFAULT_UNITS, ITEM_LEVEL_MAJOR, ITEM_LEVEL_MINOR, ITEM_LEVELS, YES_NO,
    findUnit, validateUnit, unitLabel, supervisorTitle, itemLoanPolicy, itemPolicyErrors, splitByUnit,
  };
}
