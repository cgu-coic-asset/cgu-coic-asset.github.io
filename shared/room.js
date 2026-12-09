/**
 * 房間與依房間點數（純邏輯，前後端共用）。
 * - 房間：門口貼房間 QR（?R001）。房間代碼系統給號（R001、R002…），建立後不改；名稱、樓層等可改，不用就停用。
 * - 保管品件貼紙：同一筆保管品每件一張，QR 帶流水號（?C000123.045＝QR碼 000123 的第 45 件），貼紙印品名與「045/114」。
 * - 依房間點數：進房間先掃房間 QR，再掃桌椅的件貼紙；同一件以最後一次掃到的房間為準（搬走了就算到新房間）。
 *   沒貼紙的可以在那一間手動填數量（同一間同一筆以最後一次填的為準，填 0＝取消）。
 *   每筆的實際數量＝掃到的件數＋各間手動數量，寫成盤點結果時一併記各間分布。
 * - 隨手盤：不必有盤點批次，平常隨時掃一間，和「每件最後一次被掃到的房間」比對（還在、搬進來、沒掃到）。
 *   紀錄的批次編號記「隨手盤」，只更新每件最後所在房間，不寫盤點結果、不改帳。
 */

var ROOM_ACTIVE = '啟用';
var ROOM_INACTIVE = '停用';
var ROOM_STATES = [ROOM_ACTIVE, ROOM_INACTIVE];
var ROOM_CODE_RE = /^R\d{3,}$/;
var ROOM_FIELDS = ['大樓', '樓層', '房號', '名稱', '備註'];
var COUNT_VALID = '有效';
var COUNT_VOID = '作廢';
var PIECE_MAX = 9999;
var SPOT_BATCH = '隨手盤';

function roomPad_(n, width) {
  const s = String(n);
  return s.length >= width ? s : ('0000000000' + s).slice(-width);
}

/** 下一個房間代碼：現有最大號＋1（停用的也算，代碼不重用）。 */
function nextRoomCode(codes) {
  let max = 0;
  (codes || []).forEach(function (c) {
    const m = String(c || '').match(/^R(\d+)$/);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  });
  return 'R' + roomPad_(max + 1, 3);
}

/** 畫面與貼紙用的房間名稱：「管理大樓 14F B1420 資訊技術辦公室」（名稱已含房號時不重複）。 */
function roomLabel(room) {
  if (!room) return '';
  const name = String(room['名稱'] || '').trim();
  const no = String(room['房號'] || '').trim();
  return [room['大樓'], room['樓層'], no && name.indexOf(no) === -1 ? no : '', name]
    .map(function (x) { return String(x || '').trim(); }).filter(Boolean).join(' ');
}

/** 檢查房間；回傳 { ok, errors, data }。名稱必填；同大樓同名稱不可重複（避免掃錯）。 */
function validateRoom(input, all, originalCode) {
  const data = {};
  ROOM_FIELDS.forEach(function (k) { data[k] = String((input || {})[k] || '').replace(/\s+/g, ' ').trim(); });
  data['狀態'] = ROOM_STATES.indexOf((input || {})['狀態']) === -1 ? ROOM_ACTIVE : input['狀態'];
  const errors = [];
  if (!data['名稱']) errors.push('房間名稱不可空白');
  if (data['名稱'].length > 50) errors.push('房間名稱太長（最多 50 字）');
  const dup = (all || []).find(function (r) {
    return r['房間代碼'] !== originalCode && String(r['名稱'] || '').trim() === data['名稱'] && String(r['大樓'] || '').trim() === data['大樓'];
  });
  if (dup) errors.push('已經有同名的房間：' + dup['房間代碼'] + ' ' + roomLabel(dup));
  return { ok: !errors.length, errors: errors, data: data };
}

/** 房間清單 Excel（房間清單草稿）轉成房間資料；「確認後的名稱」有填就用它。標題可用「房間名稱」或「名稱」。 */
function parseRoomSheet(rows) {
  const out = [];
  (rows || []).forEach(function (r) {
    const get = function () {
      for (let i = 0; i < arguments.length; i++) {
        const v = r[arguments[i]];
        if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
      }
      return '';
    };
    const name = get('確認後的名稱（要改才填）', '確認後的名稱', '房間名稱', '名稱');
    if (!name) return;
    const code = get('房間代碼', '代碼').toUpperCase();
    out.push({
      房間代碼: ROOM_CODE_RE.test(code) ? code : '', 大樓: get('大樓'), 樓層: get('樓層'), 房號: get('房號'),
      名稱: name, 備註: get('備註'), 狀態: get('狀態') === ROOM_INACTIVE ? ROOM_INACTIVE : ROOM_ACTIVE,
    });
  });
  return out;
}

/** 房間 QR 網址：<qrBase>?R001。 */
function roomUrl(qrBase, code) {
  return String(qrBase || '').replace(/\/?$/, '/') + '?' + code;
}

/** 保管品件貼紙 QR 網址：<qrBase>?C000123.045。 */
function pieceUrl(qrBase, qrCode, n) {
  return String(qrBase || '').replace(/\/?$/, '/') + '?C' + qrCode + '.' + roomPad_(n, 3);
}

/** 掃到的保管品鍵拆出流水號：'000123.045' → { key: '000123', piece: 45 }；沒有流水號 piece 為 0。 */
function splitPiece(key) {
  const m = String(key || '').match(/^(\d{6})\.(\d{1,4})$/);
  if (!m) return { key: String(key || ''), piece: 0 };
  return { key: m[1], piece: parseInt(m[2], 10) };
}

/**
 * 流水號範圍：'1-20, 45' → [1..20, 45]（排序、去重、只取 1～max）。空白＝全部。看不懂回傳 null。
 */
function parsePieceRange(text, max) {
  const total = Math.min(Math.max(parseInt(max, 10) || 0, 0), PIECE_MAX);
  const t = String(text || '').replace(/[,，、\s]+/g, ',').replace(/[－~～]/g, '-').replace(/^,|,$/g, '');
  const seen = {};
  if (!t) {
    const all = [];
    for (let i = 1; i <= total; i++) all.push(i);
    return all;
  }
  const parts = t.split(',');
  for (let i = 0; i < parts.length; i++) {
    const m = parts[i].match(/^(\d+)(?:-(\d+))?$/);
    if (!m) return null;
    let a = parseInt(m[1], 10);
    let b = m[2] ? parseInt(m[2], 10) : a;
    if (a > b) { const x = a; a = b; b = x; }
    for (let n = Math.max(a, 1); n <= Math.min(b, total); n++) seen[n] = true;
  }
  return Object.keys(seen).map(Number).sort(function (x, y) { return x - y; });
}

/** 件貼紙序號文字：045/114（位數跟總數，至少 3 位）。 */
function pieceText(n, total) {
  const w = Math.max(3, String(total).length);
  return roomPad_(n, w) + '/' + roomPad_(total, w);
}

/**
 * 點數紀錄彙總。records：房間點數分頁的列（只算有效的），欄位 保管品鍵、序號、房間代碼、數量、盤點時間。
 * 回傳 { 保管品鍵: { pieces: { 序號: 房間代碼 }, manual: { 房間代碼: 數量 }, rooms: { 房間代碼: 數量 }, total } }。
 * 件：同一件以盤點時間最晚的為準；手動：同一間同一筆以最晚的為準。
 */
function roomCountSummary(records) {
  const pieceAt = {};
  const manualAt = {};
  const out = {};
  const get = function (k) { return out[k] || (out[k] = { pieces: {}, manual: {}, rooms: {}, total: 0 }); };
  (records || []).forEach(function (r) {
    if (r['狀態'] && r['狀態'] !== COUNT_VALID) return;
    const k = String(r['保管品鍵'] || '');
    const room = String(r['房間代碼'] || '');
    if (!k || !room) return;
    const at = String(r['盤點時間'] || '');
    const n = parseInt(r['序號'], 10) || 0;
    if (n > 0) {
      const pk = k + '#' + n;
      if (pieceAt[pk] !== undefined && pieceAt[pk] > at) return;
      pieceAt[pk] = at;
      get(k).pieces[n] = room;
    } else {
      const mk = k + '#' + room;
      if (manualAt[mk] !== undefined && manualAt[mk] > at) return;
      manualAt[mk] = at;
      get(k).manual[room] = Math.max(parseInt(r['數量'], 10) || 0, 0);
    }
  });
  Object.keys(out).forEach(function (k) {
    const s = out[k];
    Object.keys(s.pieces).forEach(function (n) { s.rooms[s.pieces[n]] = (s.rooms[s.pieces[n]] || 0) + 1; });
    Object.keys(s.manual).forEach(function (room) { if (s.manual[room]) s.rooms[room] = (s.rooms[room] || 0) + s.manual[room]; });
    s.total = Object.keys(s.rooms).reduce(function (sum, room) { return sum + s.rooms[room]; }, 0);
  });
  return out;
}

/** 還沒掃到的流水號（1～帳面數量）。 */
function missingPieces(summary, book) {
  const total = parseInt(book, 10) || 0;
  const have = (summary && summary.pieces) || {};
  const out = [];
  for (let n = 1; n <= total; n++) if (!have[n]) out.push(n);
  return out;
}

/** 連續的號碼縮寫：[1,2,3,7,9,10] → '1-3、7、9-10'。 */
function compactNumbers(list) {
  const parts = [];
  let i = 0;
  while (i < list.length) {
    let j = i;
    while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
    parts.push(i === j ? String(list[i]) : list[i] + '-' + list[j]);
    i = j + 1;
  }
  return parts.join('、');
}

/** 各間分布文字（寫進盤點結果的實際位置，最多 100 字）：「B1420 資訊技術辦公室×12、AI電腦教室×8」。 */
function roomsText(rooms, roomList) {
  const byCode = {};
  (roomList || []).forEach(function (r) { byCode[r['房間代碼']] = r; });
  const text = Object.keys(rooms || {}).sort(function (a, b) { return rooms[b] - rooms[a] || (a < b ? -1 : 1); })
    .map(function (c) { return (byCode[c] ? String(byCode[c]['名稱'] || c) : c) + '×' + rooms[c]; }).join('、');
  return text.length > 100 ? text.slice(0, 99) + '…' : text;
}

/**
 * 每件最後一次被掃到的房間（所有批次與隨手盤一起看，只算有效、有流水號的）。
 * 回傳 { '保管品鍵#序號': { key, piece, room, at, by } }。
 */
function lastSeenPieces(records) {
  const out = {};
  (records || []).forEach(function (r) {
    if (r['狀態'] && r['狀態'] !== COUNT_VALID) return;
    const n = parseInt(r['序號'], 10) || 0;
    if (!n || !r['保管品鍵'] || !r['房間代碼']) return;
    const k = r['保管品鍵'] + '#' + n;
    const at = String(r['盤點時間'] || '');
    if (out[k] && out[k].at > at) return;
    out[k] = { key: String(r['保管品鍵']), piece: n, room: String(r['房間代碼']), at: at, by: String(r['盤點人'] || '') };
  });
  return out;
}

/**
 * 隨手盤比對：lastSeen（開始前的最後所在）、room（這間）、scanned（這次在這間掃到的 [{ key, piece }]）。
 * 回傳 { stay: [...], moved: [{ key, piece, from }], unknown: [...], missing: [...] }：
 * stay 上次就在這間；moved 上次在別間；unknown 從沒掃過（新貼的）；missing 上次在這間、這次沒掃到。
 */
function spotCompare(lastSeen, room, scanned) {
  const out = { stay: [], moved: [], unknown: [], missing: [] };
  const seen = {};
  (scanned || []).forEach(function (x) {
    const k = x.key + '#' + x.piece;
    if (seen[k]) return;
    seen[k] = true;
    const before = lastSeen[k];
    if (!before) out.unknown.push({ key: x.key, piece: x.piece });
    else if (before.room === room) out.stay.push({ key: x.key, piece: x.piece });
    else out.moved.push({ key: x.key, piece: x.piece, from: before.room });
  });
  Object.keys(lastSeen || {}).forEach(function (k) {
    const v = lastSeen[k];
    if (v.room === room && !seen[k]) out.missing.push({ key: v.key, piece: v.piece, at: v.at });
  });
  return out;
}

if (typeof module !== 'undefined') {
  module.exports = {
    ROOM_ACTIVE, ROOM_INACTIVE, ROOM_STATES, ROOM_CODE_RE, COUNT_VALID, COUNT_VOID, PIECE_MAX,
    nextRoomCode, roomLabel, validateRoom, parseRoomSheet, roomUrl, pieceUrl, splitPiece, parsePieceRange, pieceText,
    roomCountSummary, missingPieces, compactNumbers, roomsText, SPOT_BATCH, lastSeenPieces, spotCompare,
  };
}
