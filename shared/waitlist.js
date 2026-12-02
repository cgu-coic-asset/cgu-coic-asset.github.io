/**
 * 候補（M2-16，純邏輯，前後端共用）：可借設備清單中某款（名稱＋規格）全部不能借時可登記候補；
 * 有同款可借時依登記先後寄信通知（通知後就離開候補隊伍）；等待中的候補會擋同款續借（M2-15）。
 */

if (typeof module !== 'undefined' && typeof normalizeDate === 'undefined') {
  var normalizeDate = require('./loan.js').normalizeDate;
  var daysBetween = require('./loan.js').daysBetween;
}

var WAIT_WAITING = '等待中';
var WAIT_NOTIFIED = '已通知';
var WAIT_CANCELLED = '已取消';
var WAIT_EXPIRED = '已過期';
var WAIT_STATES = [WAIT_WAITING, WAIT_NOTIFIED, WAIT_CANCELLED, WAIT_EXPIRED];
/** 等待中超過幾天自動過期（設定「候補保留天數」）。 */
var WAIT_KEEP_DAYS = 60;
var WAIT_MAX_QTY = 20;
/** 同一支手機最多同時候補幾款。 */
var WAIT_MAX_PER_PHONE = 3;

function waitKeepDays(settingText) {
  const n = parseInt(settingText, 10);
  return n > 0 ? n : WAIT_KEEP_DAYS;
}

function waitKey(name, spec) {
  return String(name || '') + '\n' + String(spec || '');
}

function nextWaitId(existingIds, dateText) {
  const prefix = 'W' + dateText + '-';
  let max = 0;
  (existingIds || []).forEach(function (id) {
    const s = String(id || '');
    if (s.indexOf(prefix) !== 0) return;
    const n = parseInt(s.slice(prefix.length), 10);
    if (n > max) max = n;
  });
  return prefix + ('00' + (max + 1)).slice(-2);
}

/** 檢查候補登記。回傳 { ok, errors, data }。錯誤訊息和借用申請共用（前台會翻譯）。 */
function validateWaitRequest(input) {
  const src = input || {};
  const t = function (k, max) { return String(src[k] || '').replace(/\s+/g, ' ').trim().slice(0, max); };
  const data = {
    '名稱': t('名稱', 100), '規格': t('規格', 100), '借用人姓名': t('借用人姓名', 50), '學號或職號': t('學號或職號', 20),
    '系所單位': t('系所單位', 50), '手機': t('手機', 20), 'Email': t('Email', 100), '備註': t('備註', 200),
  };
  const qty = parseInt(src['件數'], 10);
  data['件數'] = qty > 0 ? Math.min(qty, WAIT_MAX_QTY) : 1;
  const errors = [];
  if (!data['名稱']) errors.push('請選擇要候補的設備');
  if (!data['借用人姓名']) errors.push('請填借用人姓名');
  if (!data['手機']) errors.push('請填手機');
  else if (!/^0\d{1,3}-?\d{6,8}$/.test(data['手機'].replace(/\s/g, ''))) errors.push('手機格式不正確（例：0912345678）');
  if (!data['Email']) errors.push('請填 Email');
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data['Email'])) errors.push('Email 格式不正確');
  if (data['學號或職號'] && !/^[A-Za-z0-9]{3,20}$/.test(data['學號或職號'])) errors.push('學號或職號只能是英數字');
  return { ok: !errors.length, errors: errors, data: data };
}

function phoneDigits_(p) {
  return String(p || '').replace(/\D/g, '');
}

/** 同手機目前等待中的筆數；同手機已在等這一款回傳 true（dup）。 */
function waitPhoneCheck(entries, phone, name, spec) {
  const d = phoneDigits_(phone);
  const mine = (entries || []).filter(function (e) { return e['狀態'] === WAIT_WAITING && phoneDigits_(e['手機']) === d; });
  return { count: mine.length, dup: mine.some(function (e) { return waitKey(e['名稱'], e['規格']) === waitKey(name, spec); }) };
}

/** 各款等待中的人數與件數：{ key: { people, qty } }。 */
function waitCounts(entries) {
  const out = {};
  (entries || []).forEach(function (e) {
    if (e['狀態'] !== WAIT_WAITING) return;
    const k = waitKey(e['名稱'], e['規格']);
    const o = out[k] || (out[k] = { people: 0, qty: 0 });
    o.people++;
    o.qty += parseInt(e['件數'], 10) || 1;
  });
  return out;
}

/** 這一款有人在等（擋續借用）。 */
function hasWaiting(entries, name, spec) {
  return !!waitCounts(entries)[waitKey(name, spec)];
}

/**
 * 該通知誰：available＝{ key: 目前可借件數 }。每款依登記時間先後，可借件數夠就通知（件數不夠的先跳過、讓後面件數少的先用）。
 * 回傳要通知的候補列。
 */
function waitNotifyPlan(entries, available) {
  const left = Object.assign({}, available || {});
  return (entries || []).filter(function (e) { return e['狀態'] === WAIT_WAITING; })
    .sort(function (a, b) { return String(a['登記時間']).localeCompare(String(b['登記時間'])) || String(a['候補編號']).localeCompare(String(b['候補編號'])); })
    .filter(function (e) {
      const k = waitKey(e['名稱'], e['規格']);
      const need = parseInt(e['件數'], 10) || 1;
      if (!(left[k] >= need)) return false;
      left[k] -= need;
      return true;
    });
}

/** 通知後先讓被通知的人優先幾小時：這段期間同款的件數不再通知下一位。 */
var WAIT_HOLD_HOURS = 48;

/** 最近通知過、還在優先期內的件數：{ key: 件數 }。nowText：yyyy-MM-dd HH:mm:ss。 */
function waitHeld(entries, nowText, hours) {
  const h = hours || WAIT_HOLD_HOURS;
  const now = Date.parse(String(nowText).replace(' ', 'T') + 'Z');
  const out = {};
  (entries || []).forEach(function (e) {
    if (e['狀態'] !== WAIT_NOTIFIED || !e['通知時間']) return;
    const at = Date.parse(String(e['通知時間']).replace(' ', 'T') + 'Z');
    if (!(now - at < h * 3600000)) return;
    const k = waitKey(e['名稱'], e['規格']);
    out[k] = (out[k] || 0) + (parseInt(e['件數'], 10) || 1);
  });
  return out;
}

/** 可借件數扣掉優先期內保留給已通知者的件數。 */
function waitAvailable(available, held) {
  const out = {};
  Object.keys(available || {}).forEach(function (k) { out[k] = Math.max(0, available[k] - ((held || {})[k] || 0)); });
  return out;
}

/** 等待中超過保留天數。 */
function isWaitExpired(entry, today, keepDays) {
  if (entry['狀態'] !== WAIT_WAITING) return false;
  const d = String(entry['登記時間'] || '').slice(0, 10);
  return !!normalizeDate(d) && daysBetween(d, today) > waitKeepDays(keepDays);
}

/** 通知信（中英並陳）。 */
function waitMail(entry, siteUrl) {
  const item = entry['名稱'] + (entry['規格'] ? '（' + entry['規格'] + '）' : '');
  const lines = [
    entry['借用人姓名'] + ' 您好：', '',
    '您候補的設備「' + item + '」目前有 ' + (entry['件數'] || 1) + ' 件可以借了，請盡快到網站申請；其他人也可以申請，先申請先借。',
    'The equipment you joined the waitlist for (' + item + ') is now available. Please apply on the website soon; it is first come, first served.', '',
    '候補編號 Waitlist No.：' + entry['候補編號'],
  ];
  if (siteUrl) lines.push('申請網址 Apply：' + siteUrl);
  lines.push('', '本信由資產管理系統自動寄出，請勿直接回覆。This is an automated message.');
  return { subject: '[候補通知 Now Available] ' + entry['名稱'], body: lines.join('\n') };
}

if (typeof module !== 'undefined') {
  module.exports = {
    WAIT_WAITING, WAIT_NOTIFIED, WAIT_CANCELLED, WAIT_EXPIRED, WAIT_STATES, WAIT_KEEP_DAYS, WAIT_MAX_QTY, WAIT_MAX_PER_PHONE,
    WAIT_HOLD_HOURS, waitHeld, waitAvailable, waitKeepDays, waitKey, nextWaitId, validateWaitRequest, waitPhoneCheck, waitCounts, hasWaiting, waitNotifyPlan, isWaitExpired, waitMail,
  };
}
