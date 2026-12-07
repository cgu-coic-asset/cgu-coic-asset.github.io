/**
 * QR 貼紙 CSV（純邏輯，前後端共用）。QR 碼由 BarTender 依「QR網址」欄產生，系統只匯出資料。
 * 欄位：QR網址、黑框、編號、NAME1、（NAME2）、保管人（40×25 mm 雙排貼紙）。
 * 名稱寬度以中文字為 2 計（英數字依字形約 0.6～1.8，見 charWidth），由 web/config.json 的 labelNameWidths 設定：
 * [32] 只印一行，[32, 32] 印兩行；超過以「…」結尾。
 * 名稱用 assetName（有名稱修正就用修正後的）。
 */

if (typeof module !== 'undefined' && typeof ASSET_TYPES === 'undefined') {
  var ASSET_TYPES = require('./types.js').ASSET_TYPES;
  var assetName = require('./assetList.js').assetName;
  var qrKey = require('./assetList.js').qrKey;
}

var LABEL_COLUMNS = ['QR網址', '黑框', '編號', 'NAME1', 'NAME2', '保管人'];

/** 依名稱行數決定欄位（只有一行時沒有 NAME2）。 */
function labelColumns(widths) {
  return widths && widths.length === 1 ? ['QR網址', '黑框', '編號', 'NAME1', '保管人'] : LABEL_COLUMNS;
}
var LABEL_WIDTH1 = 25;
var LABEL_WIDTH2 = 16;

/**
 * 字元寬度（中文字＝2）。一般比例字型裡英數字不是剛好中文的一半：
 * 大寫約 1.3、小寫約 1.05、數字約 1.1，i l . 等窄字約 0.6，W M 等寬字約 1.8。
 * 實印後覺得太長或太短，改 web/config.json 的寬度即可。
 */
var LABEL_NARROW = ' .,:;\'!|iljI';
var LABEL_SEMI = '()[]{}-/frt"`';
var LABEL_WIDE = 'WMmw@%';

function charWidth(ch) {
  const c = ch.codePointAt(0);
  if (c >= 0x1100 && !(c >= 0xff61 && c <= 0xffdc)) return 2;
  if (LABEL_NARROW.indexOf(ch) !== -1) return 0.6;
  if (LABEL_SEMI.indexOf(ch) !== -1) return 0.75;
  if (LABEL_WIDE.indexOf(ch) !== -1) return 1.8;
  if (/[A-Z]/.test(ch)) return 1.3;
  if (/[0-9]/.test(ch)) return 1.1;
  if (/[a-z]/.test(ch)) return 1.05;
  return 1;
}

function textWidth(text) {
  let w = 0;
  for (const ch of String(text || '')) w += charWidth(ch);
  return w;
}

/** 取前面不超過 width 的部分，回傳 [取到的, 剩下的]。 */
function takeWidth_(chars, width) {
  let w = 0;
  let i = 0;
  while (i < chars.length && w + charWidth(chars[i]) <= width) { w += charWidth(chars[i]); i++; }
  return i;
}

/**
 * 名稱分兩行。第一行盡量不把英文字或數字切斷（往前找空白或中英交界，最多退 8 格）。
 * 回傳 [NAME1, NAME2]。
 */
function splitLabelName(text, width1, width2) {
  const w1 = width1 || LABEL_WIDTH1;
  const w2 = width2 || LABEL_WIDTH2;
  const chars = Array.from(String(text || '').replace(/\s+/g, ' ').trim());
  let cut = takeWidth_(chars, w1);
  if (cut < chars.length) {
    const isWord = (ch) => /[A-Za-z0-9]/.test(ch || '');
    if (isWord(chars[cut - 1]) && isWord(chars[cut])) {
      let back = cut;
      let moved = 0;
      while (back > 0 && isWord(chars[back - 1]) && moved < 8) { back--; moved++; }
      if (back > 0 && moved < 8) cut = back;
    }
  }
  const line1 = chars.slice(0, cut).join('').trim();
  const rest = chars.slice(cut).join('').trim();
  const restChars = Array.from(rest);
  if (textWidth(rest) <= w2) return [line1, rest];
  const keep = takeWidth_(restChars, w2 - 2);
  return [line1, restChars.slice(0, keep).join('').trim() + '…'];
}

/** 名稱只印一行：超過寬度就截斷並以「…」結尾。 */
function fitLabelName(text, width) {
  const chars = Array.from(String(text || '').replace(/\s+/g, ' ').trim());
  if (textWidth(chars.join('')) <= width) return chars.join('');
  return chars.slice(0, takeWidth_(chars, width - 2)).join('').trim() + '…';
}

/** QR 網址：<qrBase>?<F|C|I><鍵>。 */
function labelUrl(qrBase, type, key) {
  const base = String(qrBase || '').replace(/\/?$/, '/');
  return base + '?' + ASSET_TYPES[type].qr + encodeURIComponent(key);
}

/**
 * 一筆資料轉成貼紙欄位。
 * 固定資產：黑框＝系所編號（系所借用的，例 CB-001），沒有就用部門代號，編號＝資產編號；保管品：黑框＝部門、編號＝材料編號；
 * 系所物品：黑框＝系所編號、編號＝連結的資產編號或材料編號（無帳留白）、保管人沒有時用經管人。
 * managerName：Email → 姓名（系所物品沒有保管人時用）；widths：[NAME1 寬度, NAME2 寬度]。
 */
function labelRow(qrBase, type, row, managerName, widths) {
  let box;
  let code;
  let name;
  let custodian = row['保管人姓名'] || '';
  if (type === 'ITEM') {
    box = row['系所編號'] || '';
    code = row['資產編號'] || row['材料編號'] || '';
    name = [row['名稱'], row['規格']].filter(Boolean).join(' ');
    if (!custodian && row['經管人']) custodian = (managerName && managerName(row['經管人'])) || '';
  } else {
    box = (type === 'FIXED' && row['系所編號']) || row['部門代號'] || '';
    code = type === 'FIXED' ? row['資產編號'] : row['材料編號'];
    name = assetName(type, row);
  }
  const head = [labelUrl(qrBase, type, qrKey(type, row)), box, code || ''];
  if (widths && widths.length === 1) return head.concat([fitLabelName(name, widths[0]), custodian]);
  const names = splitLabelName(name, widths && widths[0], widths && widths[1]);
  return head.concat([names[0], names[1], custodian]);
}

/** 轉成 CSV（逗號分隔、CRLF、必要時加引號；開頭加 BOM 讓 Excel／BarTender 正確讀中文）。 */
function toCsv(rows) {
  const cell = (v) => {
    const s = String(v === null || v === undefined ? '' : v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return '﻿' + rows.map(function (r) { return r.map(cell).join(','); }).join('\r\n') + '\r\n';
}

/*
 * 固定資產合併貼紙：照學校固定資產貼紙的內容，加上本系統 QR，印在 A4 標籤紙
 * （99.1×33.8 mm，2 欄 8 列，上下留白 13 mm、左右 4 mm、中間 3 mm）。一張取代學校貼紙＋QR 貼紙。
 * 名稱照學校貼紙：有貼紙名稱（學校貼紙和財產目錄不同時才有）就用它，否則用原始資產名稱；不用名稱修正。
 */
var FIXED_SHEET = { cols: 2, rows: 8, perPage: 16 };

/** 20260612 → 2026年06月12日；看不懂的原樣回傳。 */
function cnDate(ymd) {
  const m = String(ymd || '').match(/^(\d{4})(\d{2})(\d{2})$/);
  return m ? m[1] + '年' + m[2] + '月' + m[3] + '日' : String(ymd || '');
}

/** 440000 → 440,000；空白或看不懂的原樣回傳。 */
function thousands(value) {
  const s = String(value === null || value === undefined ? '' : value).trim();
  if (!/^-?\d+(\.\d+)?$/.test(s)) return s;
  const parts = s.split('.');
  return parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (parts[1] ? '.' + parts[1] : '');
}

/** 要印的固定資產：每個資產編號一張（增值紀錄不另印），照傳入順序。 */
function fixedLabelAssets(rows) {
  const seen = {};
  const out = [];
  rows.forEach(function (r) {
    const code = r['資產編號'];
    if (!code) return;
    const base = !r['增值次數'] || String(r['增值次數']) === '0';
    if (seen[code] === undefined) { seen[code] = out.length; out.push(r); } else if (base) out[seen[code]] = r;
  });
  return out;
}

/**
 * 一張貼紙的內容。lines：[[標題, 值], ...]，照學校貼紙的順序；
 * 研究計劃編號有才印；有獎補助編號時連同優先序號一起印（學校貼紙也是，優先序號可能空白）。
 */
function fixedLabelData(qrBase, row) {
  const lines = [
    ['驗收取得日', cnDate(row['驗收取得日'])],
    ['取得價值', thousands(row['取得價值'])],
    ['資產名稱', row['貼紙名稱'] || row['資產名稱'] || ''],
  ];
  if (row['研究計劃編號']) lines.push(['研究計劃編號', row['研究計劃編號']]);
  if (row['獎補助編號']) {
    lines.push(['獎補助編號', row['獎補助編號']]);
    lines.push(['優先序號', row['優先序號'] || '']);
  }
  return {
    dept: row['部門代號'] || '',
    code: row['資產編號'] || '',
    lines: lines,
    url: labelUrl(qrBase, 'FIXED', row['資產編號']),
  };
}

/**
 * 排成一頁一頁：start 為第一頁從第幾格開始（1～16，用剩的標籤紙前面空著）。
 * 回傳 [[格0, …, 格15], …]，空格為 null；格的順序為由左而右、由上而下。
 */
function fixedLabelPages(items, start) {
  const per = FIXED_SHEET.perPage;
  const skip = Math.min(Math.max(parseInt(start, 10) || 1, 1), per) - 1;
  const cells = new Array(skip).fill(null).concat(items);
  const pages = [];
  for (let i = 0; i < cells.length; i += per) {
    const page = cells.slice(i, i + per);
    while (page.length < per) page.push(null);
    pages.push(page);
  }
  return pages;
}

if (typeof module !== 'undefined') {
  module.exports = {
    LABEL_COLUMNS, LABEL_WIDTH1, LABEL_WIDTH2, labelColumns, textWidth, splitLabelName, fitLabelName, labelUrl, labelRow, toCsv,
    FIXED_SHEET, cnDate, thousands, fixedLabelAssets, fixedLabelData, fixedLabelPages,
  };
}
