const test = require('node:test');
const assert = require('node:assert');
const {
  DEFAULT_UNITS, findUnit, validateUnit, unitLabel, supervisorTitle, itemLoanPolicy, itemPolicyErrors, splitByUnit,
} = require('./unit.js');

const units = DEFAULT_UNITS.map((u) => Object.assign({}, u));

test('單位：新增檢查必填、簡寫格式與不重複（不分大小寫）、上層單位存在', () => {
  const ok = validateUnit({ 簡寫: 'CSIE', 中文名稱: '資訊工程學系', 主管職稱: '系主任', 主管職稱英文: 'Chair', 上層單位: 'coic' }, units, '');
  assert.ok(ok.ok, ok.errors.join());
  assert.strictEqual(ok.data['上層單位'], 'COIC');
  assert.strictEqual(ok.data['狀態'], '啟用');
  assert.match(validateUnit({ 簡寫: 'doai', 中文名稱: 'x', 主管職稱: 'y' }, units, '').errors.join(), /已經有了/);
  assert.match(validateUnit({ 簡寫: '1AB', 中文名稱: 'x', 主管職稱: 'y' }, units, '').errors.join(), /英文開頭/);
  assert.match(validateUnit({ 簡寫: 'AB', 中文名稱: '', 主管職稱: '' }, units, '').errors.join(), /請填寫中文名稱.*請填寫主管職稱/);
  assert.match(validateUnit({ 簡寫: 'AB', 中文名稱: 'x', 主管職稱: 'y', 上層單位: 'NOPE' }, units, '').errors.join(), /找不到上層單位/);
});

test('單位：修改不能改簡寫、不能指向自己或形成循環', () => {
  const edit = Object.assign({}, units[0], { 主管職稱英文: 'Dean of College' });
  assert.ok(validateUnit(edit, units, 'COIC').ok);
  assert.match(validateUnit(Object.assign({}, edit, { 簡寫: 'COIC2' }), units, 'COIC').errors.join(), /不能修改/);
  assert.match(validateUnit(Object.assign({}, edit, { 上層單位: 'COIC' }), units, 'COIC').errors.join(), /不能是自己/);
  assert.match(validateUnit(Object.assign({}, edit, { 上層單位: 'DoAI' }), units, 'COIC').errors.join(), /循環/);
});

test('單位：顯示名稱與主管簽名格', () => {
  assert.strictEqual(unitLabel(units, 'doai'), '人工智慧學系 DoAI');
  assert.strictEqual(unitLabel(units, 'X'), 'X');
  assert.deepStrictEqual(supervisorTitle(findUnit(units, 'HDS')), { zh: '保管單位主管：所長', en: 'Head of Custodial Unit: Director' });
});

test('物品借用設定：空白用預設（固定資產需主管簽、清冊物品是主要設備）', () => {
  const fixed = itemLoanPolicy({ 資產編號: '3140101-03-000123' }, 'COIC');
  assert.deepStrictEqual([fixed.unit, fixed.needApproval, fixed.level], ['COIC', true, '主要設備']);
  assert.deepStrictEqual(fixed.defaults, { unit: true, approval: true, level: true });
  const custody = itemLoanPolicy({ 保管品鍵: 'P1' }, 'COIC');
  assert.deepStrictEqual([custody.needApproval, custody.level], [false, '主要設備']);
  const cable = itemLoanPolicy({}, 'COIC');
  assert.deepStrictEqual([cable.needApproval, cable.level], [false, '耗材附件']);
  const set = itemLoanPolicy({ 保管單位: 'HDS', 需主管簽核: '否', 設備等級: '耗材附件', 資產編號: 'X' }, 'COIC');
  assert.deepStrictEqual([set.unit, set.needApproval, set.level], ['HDS', false, '耗材附件']);
  assert.deepStrictEqual(set.defaults, { unit: false, approval: false, level: false });
});

test('物品三欄檢查：單位要存在且啟用；空白＝回到預設', () => {
  const withOff = units.concat([{ 簡寫: 'OLD', 中文名稱: '舊單位', 主管職稱: '主任', 狀態: '停用' }]);
  assert.deepStrictEqual(itemPolicyErrors({ 保管單位: 'HDS', 需主管簽核: '是', 設備等級: '主要設備' }, withOff), []);
  assert.deepStrictEqual(itemPolicyErrors({ 保管單位: '', 需主管簽核: '', 設備等級: '' }, withOff), []);
  assert.match(itemPolicyErrors({ 保管單位: 'OLD' }, withOff).join(), /已停用/);
  assert.match(itemPolicyErrors({ 保管單位: 'NOPE' }, withOff).join(), /找不到/);
  assert.match(itemPolicyErrors({ 需主管簽核: '要' }, withOff).join(), /是.*否/);
  assert.match(itemPolicyErrors({ 設備等級: '貴重' }, withOff).join(), /設備等級/);
});

test('拆單：依保管單位分組，保持順序；有一件需主管簽核整張就要', () => {
  const groups = splitByUnit([
    { 物品ID: 'I1', 資產編號: 'F1' },
    { 物品ID: 'I2', 保管單位: 'HDS' },
    { 物品ID: 'I3' },
    { 物品ID: 'I4', 保管單位: 'hds', 需主管簽核: '否' },
  ], 'DoAI');
  assert.deepStrictEqual(groups.map((g) => [g.unit, g.needApproval, g.items.map((i) => i['物品ID'])]), [
    ['DoAI', true, ['I1', 'I3']],
    ['HDS', false, ['I2', 'I4']],
  ]);
  assert.deepStrictEqual(splitByUnit([], 'DoAI'), []);
});
