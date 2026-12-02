/**
 * 未歸還清單（M2-18，離校清查）：Query（系秘）、Admin、Super 可看。規則見 shared/clearance.js。
 * 只回傳清查需要的欄位（不給手機、Email）。
 */

function clearanceData_() {
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  let temps = [];
  try { temps = readRows_(tempSheet_()); } catch (e) { temps = []; }
  const rows = buildClearance(readRows_(loanSheet_()), readRows_(loanDetailSheet_()), readRows_(caseSheet_()), temps, today);
  return { rows: rows, today: today, asOf: now_().slice(0, 16), unit: setting_('單位名稱') };
}
