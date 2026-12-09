const test = require('node:test');
const assert = require('node:assert');
const {
  nextRoomCode, roomLabel, validateRoom, parseRoomSheet, roomUrl, pieceUrl, splitPiece, parsePieceRange, pieceText,
  roomCountSummary, missingPieces, compactNumbers, roomsText, lastSeenPieces, spotCompare,
} = require('./room.js');

const BASE = 'https://cgu-coic-asset.github.io/';

test('房間代碼：最大號＋1，不重用', () => {
  assert.strictEqual(nextRoomCode([]), 'R001');
  assert.strictEqual(nextRoomCode(['R001', 'R052', 'X9']), 'R053');
  assert.strictEqual(nextRoomCode(['R999']), 'R1000');
});

test('房間名稱：名稱已含房號時不重複', () => {
  assert.strictEqual(roomLabel({ 大樓: '管理大樓', 樓層: '14F', 房號: 'B1420', 名稱: '資訊技術辦公室' }), '管理大樓 14F B1420 資訊技術辦公室');
  assert.strictEqual(roomLabel({ 大樓: '管理大樓', 樓層: '14F', 房號: 'B1410', 名稱: 'B1410 室' }), '管理大樓 14F B1410 室');
  assert.strictEqual(roomLabel({ 名稱: '主任辦公室' }), '主任辦公室');
});

test('房間檢查：名稱必填、同大樓同名不可重複', () => {
  const all = [{ 房間代碼: 'R001', 大樓: '管理大樓', 名稱: 'AI電腦教室' }];
  assert.strictEqual(validateRoom({ 名稱: ' ' }, all, '').ok, false);
  assert.strictEqual(validateRoom({ 大樓: '管理大樓', 名稱: 'AI電腦教室' }, all, '').ok, false);
  assert.strictEqual(validateRoom({ 大樓: '管理大樓', 名稱: 'AI電腦教室' }, all, 'R001').ok, true, '改自己可以');
  const v = validateRoom({ 大樓: '第二醫學大樓', 名稱: ' AI電腦教室 ', 狀態: '亂填' }, all, '');
  assert.strictEqual(v.ok, true);
  assert.strictEqual(v.data['名稱'], 'AI電腦教室');
  assert.strictEqual(v.data['狀態'], '啟用');
});

test('房間清單 Excel：確認後的名稱優先，沒有名稱的列略過', () => {
  const r = parseRoomSheet([
    { 房間代碼: 'R001', 大樓: '管理大樓', 樓層: '3F', 房號: '', 房間名稱: 'AI系研究生實驗室', '確認後的名稱（要改才填）': '' },
    { 房間代碼: 'r002', 大樓: '管理大樓', 房間名稱: 'B0306', '確認後的名稱（要改才填）': 'B0306 研究室' },
    { 房間代碼: '', 名稱: '1202 教室' },
    { 房間代碼: 'R009', 房間名稱: '' },
  ]);
  assert.strictEqual(r.length, 3);
  assert.strictEqual(r[0]['名稱'], 'AI系研究生實驗室');
  assert.strictEqual(r[1]['房間代碼'], 'R002');
  assert.strictEqual(r[1]['名稱'], 'B0306 研究室');
  assert.strictEqual(r[2]['房間代碼'], '');
});

test('QR：房間、件貼紙網址與拆流水號', () => {
  assert.strictEqual(roomUrl(BASE, 'R001'), BASE + '?R001');
  assert.strictEqual(pieceUrl(BASE, '000123', 45), BASE + '?C000123.045');
  assert.strictEqual(pieceUrl(BASE, '000123', 1200), BASE + '?C000123.1200');
  assert.deepStrictEqual(splitPiece('000123.045'), { key: '000123', piece: 45 });
  assert.deepStrictEqual(splitPiece('000123'), { key: '000123', piece: 0 });
  assert.deepStrictEqual(splitPiece('D000000256-WIREX257@D100'), { key: 'D000000256-WIREX257@D100', piece: 0 });
});

test('流水號範圍', () => {
  assert.deepStrictEqual(parsePieceRange('', 5), [1, 2, 3, 4, 5]);
  assert.deepStrictEqual(parsePieceRange('1-3, 7、9～10', 9), [1, 2, 3, 7, 9]);
  assert.deepStrictEqual(parsePieceRange('5-3', 9), [3, 4, 5]);
  assert.strictEqual(parsePieceRange('a', 9), null);
  assert.strictEqual(pieceText(45, 114), '045/114');
  assert.strictEqual(pieceText(7, 1200), '0007/1200');
});

test('點數彙總：同一件以最後一次為準，手動數量同間以最後一次為準', () => {
  const recs = [
    { 保管品鍵: 'K1', 序號: '1', 房間代碼: 'R001', 盤點時間: '2026-12-09 10:00:00', 狀態: '有效' },
    { 保管品鍵: 'K1', 序號: '2', 房間代碼: 'R001', 盤點時間: '2026-12-09 10:00:01', 狀態: '有效' },
    { 保管品鍵: 'K1', 序號: '1', 房間代碼: 'R002', 盤點時間: '2026-12-09 11:00:00', 狀態: '有效' }, // 搬走
    { 保管品鍵: 'K1', 序號: '3', 房間代碼: 'R002', 盤點時間: '2026-12-09 11:00:01', 狀態: '作廢' },
    { 保管品鍵: 'K1', 序號: '', 房間代碼: 'R003', 數量: '5', 盤點時間: '2026-12-09 12:00:00', 狀態: '有效' },
    { 保管品鍵: 'K1', 序號: '', 房間代碼: 'R003', 數量: '4', 盤點時間: '2026-12-09 12:10:00', 狀態: '有效' },
    { 保管品鍵: 'K2', 序號: '', 房間代碼: 'R001', 數量: '0', 盤點時間: '2026-12-09 12:10:00', 狀態: '有效' },
  ];
  const s = roomCountSummary(recs);
  assert.deepStrictEqual(s.K1.pieces, { 1: 'R002', 2: 'R001' });
  assert.deepStrictEqual(s.K1.rooms, { R002: 1, R001: 1, R003: 4 });
  assert.strictEqual(s.K1.total, 6);
  assert.strictEqual(s.K2.total, 0, '手動填 0＝取消');
  assert.deepStrictEqual(missingPieces(s.K1, 5), [3, 4, 5]);
  assert.strictEqual(compactNumbers([1, 2, 3, 7, 9, 10]), '1-3、7、9-10');
});

test('各間分布文字', () => {
  const rooms = [{ 房間代碼: 'R001', 名稱: 'AI電腦教室' }, { 房間代碼: 'R002', 名稱: 'B1420 資訊技術辦公室' }];
  assert.strictEqual(roomsText({ R001: 8, R002: 12 }, rooms), 'B1420 資訊技術辦公室×12、AI電腦教室×8');
  assert.strictEqual(roomsText({ R099: 1 }, rooms), 'R099×1');
});

test('隨手盤：每件最後所在與比對', () => {
  const last = lastSeenPieces([
    { 保管品鍵: 'K1', 序號: '1', 房間代碼: 'R001', 盤點時間: '2026-12-01 10:00:00', 狀態: '有效' },
    { 保管品鍵: 'K1', 序號: '2', 房間代碼: 'R001', 盤點時間: '2026-12-01 10:00:00', 狀態: '有效' },
    { 保管品鍵: 'K1', 序號: '3', 房間代碼: 'R001', 盤點時間: '2026-12-01 10:00:00', 狀態: '有效' },
    { 保管品鍵: 'K1', 序號: '3', 房間代碼: 'R002', 盤點時間: '2026-12-05 10:00:00', 狀態: '作廢' },
    { 保管品鍵: 'K1', 序號: '4', 房間代碼: 'R002', 盤點時間: '2026-12-02 10:00:00', 狀態: '有效' },
    { 保管品鍵: 'K1', 序號: '', 房間代碼: 'R001', 數量: '9', 盤點時間: '2026-12-02 10:00:00', 狀態: '有效' },
  ]);
  assert.deepStrictEqual(Object.keys(last).sort(), ['K1#1', 'K1#2', 'K1#3', 'K1#4']);
  assert.strictEqual(last['K1#3'].room, 'R001', '作廢的不算');
  const c = spotCompare(last, 'R001', [{ key: 'K1', piece: 1 }, { key: 'K1', piece: 4 }, { key: 'K1', piece: 9 }, { key: 'K1', piece: 1 }]);
  assert.deepStrictEqual(c.stay, [{ key: 'K1', piece: 1 }]);
  assert.deepStrictEqual(c.moved, [{ key: 'K1', piece: 4, from: 'R002' }]);
  assert.deepStrictEqual(c.unknown, [{ key: 'K1', piece: 9 }]);
  assert.deepStrictEqual(c.missing.map((x) => x.piece).sort(), [2, 3]);
});
