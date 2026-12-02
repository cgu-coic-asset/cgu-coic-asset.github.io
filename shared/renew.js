/**
 * 續借（M2-15，純邏輯，前後端共用）：借用人掃 L05 QR＋手機驗證 → 新歸還日、原因、2～4 張現況照片 → 印 L06 找指導教授簽
 * → 管理者確認（看照片或現場看）、上傳簽好的 L06 → 核准：續借編號 <單號>-R<n>、應還日更新、印新 L05，舊 L05 失效。
 * 每次最長 3 個月；第 3 次起（超過上限 2 次）L06 要保管單位主管簽；有人候補同款不能續借；逾期不能線上續借。
 */

if (typeof module !== 'undefined' && typeof normalizeDate === 'undefined') {
  var normalizeDate = require('./loan.js').normalizeDate;
  var daysBetween = require('./loan.js').daysBetween;
  var LOAN_OUT = require('./loan.js').LOAN_OUT;
  var LOAN_IDENTITY_STAFF = require('./loan.js').LOAN_IDENTITY_STAFF;
}

var RENEW_PENDING = '申請中';
var RENEW_APPROVED = '已核准';
var RENEW_REJECTED = '已退回';
var RENEW_MAX_TIMES = 2;
var RENEW_MAX_MONTHS = 3;
var RENEW_MIN_PHOTOS = 2;
var RENEW_MAX_PHOTOS = 4;
var RENEW_CHECKS = ['看照片', '現場看'];

/** 加 n 個月（月底對齊：1/31 加 1 個月＝2/28 或 2/29）。 */
function addMonths(dateText, n) {
  const y = +dateText.slice(0, 4), m = +dateText.slice(5, 7) - 1 + n, d = +dateText.slice(8, 10);
  const ty = y + Math.floor(m / 12), tm = ((m % 12) + 12) % 12;
  const last = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  return ty + '-' + ('0' + (tm + 1)).slice(-2) + '-' + ('0' + Math.min(d, last)).slice(-2);
}

/** 單號去掉 -R<n>：L20261120-01-R2 → L20261120-01。 */
function baseLoanId(id) {
  return String(id || '').toUpperCase().replace(/-R\d+$/, '');
}

/** 目前有效的借用證明版本：沒續借＝單號，續借過＝<單號>-R<續借次數>。 */
function currentCertId(loan) {
  const n = parseInt(loan['續借次數'], 10) || 0;
  return loan['借用單號'] + (n ? '-R' + n : '');
}

/** 掃到的 L05 是不是舊的（已被續借取代）。 */
function isCertOutdated(loan, scannedId) {
  return String(scannedId || '').toUpperCase() !== currentCertId(loan) && baseLoanId(scannedId) === loan['借用單號'];
}

/**
 * 續借申請檢查。loan：借用單；input：{ to, reason, photoCount }；ctx：{ today, waiting（有人候補同款）, pending（已有申請中的續借）}。
 * 回傳 { errors, times（這是第幾次）, maxTo, needSupervisor }。
 */
function renewCheck(loan, input, ctx) {
  const errors = [];
  const c = ctx || {};
  const i = input || {};
  const due = normalizeDate(loan['預計歸還日']);
  const times = (parseInt(loan['續借次數'], 10) || 0) + 1;
  const maxTo = due ? addMonths(due, RENEW_MAX_MONTHS) : '';
  if (loan['狀態'] !== LOAN_OUT) errors.push('只有借出中的單可以續借');
  else if (due && due < c.today) errors.push('已經逾期，不能線上續借，請洽系辦');
  if (c.pending) errors.push('已經有一筆續借申請等系辦確認');
  if (c.waiting) errors.push('有人在候補同款設備，不能續借，請到期歸還');
  const to = normalizeDate(i.to);
  if (!to) errors.push('請填續借到哪一天');
  else if (due && to <= due) errors.push('續借日期要晚於原應還日');
  else if (maxTo && to > maxTo) errors.push('每次續借最長 ' + RENEW_MAX_MONTHS + ' 個月（最晚 ' + maxTo + '）');
  if (!String(i.reason || '').trim()) errors.push('請填續借原因');
  const n = i.photoCount || 0;
  if (n < RENEW_MIN_PHOTOS) errors.push('請上傳 ' + RENEW_MIN_PHOTOS + '～' + RENEW_MAX_PHOTOS + ' 張現況照片');
  if (n > RENEW_MAX_PHOTOS) errors.push('現況照片最多 ' + RENEW_MAX_PHOTOS + ' 張');
  return { errors: errors, times: times, maxTo: maxTo, needSupervisor: times > RENEW_MAX_TIMES };
}

/** 申請編號：<單號>-Q<序>（核准後才給續借編號 -R<n>，退回的不占號）。 */
function nextRenewRequestId(existingIds, loanId) {
  const prefix = loanId + '-Q';
  let max = 0;
  (existingIds || []).forEach(function (id) {
    const s = String(id || '');
    if (s.indexOf(prefix) !== 0) return;
    const n = parseInt(s.slice(prefix.length), 10);
    if (n > max) max = n;
  });
  return prefix + (max + 1);
}

/** 核准時管理者的檢查：確認方式、已上傳簽好的 L06。 */
function renewApproveErrors(check, scanCount) {
  const errors = [];
  if (RENEW_CHECKS.indexOf(check) === -1) errors.push('請選擇確認方式：看照片或現場看');
  if (!(scanCount > 0)) errors.push('請先上傳簽好的續借申請單（L06）');
  return errors;
}

if (typeof module !== 'undefined') {
  module.exports = {
    RENEW_PENDING, RENEW_APPROVED, RENEW_REJECTED, RENEW_MAX_TIMES, RENEW_MAX_MONTHS, RENEW_MIN_PHOTOS, RENEW_MAX_PHOTOS, RENEW_CHECKS,
    addMonths, baseLoanId, currentCertId, isCertOutdated, renewCheck, nextRenewRequestId, renewApproveErrors,
  };
}
