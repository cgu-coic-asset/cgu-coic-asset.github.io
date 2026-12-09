/**
 * 資產管理系統前端。
 * 網址：QR 貼紙為 /?F<資產編號>、/?C<保管品 6 位數 QR碼>、/?I<物品ID>，載入時轉成內部路由 #/asset/F/<編號>。
 * 訪客看公開資訊（public.get）；Admin、Super 看管理頁（asset.get）。站內掃描頁 #/scan 用相機辨識後導到同一路由。
 * 公開頁 #/public（訪客首頁）：開放借用的系所物品清單（public.list），只有公開欄位與代表照片縮圖。
 * 盤點：#/inventory 批次清單與建立、#/inventory/<批次> 進度與未盤清單；資產頁「盤點」對話框；User 在「我名下的財產」自行盤點。
 * 異常案件：#/cases（處理中／已結案，Super 結案）；資產頁與批次頁「登記異常」。
 * 借用 A：公開清單選件數 → #/apply 申請 → 借用單（可列印）；#/loan 以單號＋手機查詢重印。
 * 借用管理：#/loans（申請中／借出中／已結束）、#/loans/<單號>（借出核對、照片、簽核單）、#/loans/<單號>/print。
 * 系統維運（Super）：#/system 備份、NAS 確認、容量、照片清理、個資遮蔽、LOG 封存；首頁警示。
 * 操作紀錄（Super）：#/logs 或 #/logs/<對象鍵>，依人、日期、資產、動作篩選，匯出 CSV。
 * 資產自主盤點資料表：#/selfcheck 或 #/selfcheck/<批次>，固定資產每件一頁，列印或存 PDF，或匯出 Word（每檔 50 件）。
 * 權限判斷只用來決定顯示什麼；真正的權限檢查在後端。
 */

const TOKEN_KEY = 'asset.idToken';
const state = { config: null, token: null, tokenExp: 0, me: guest() };

function guest() {
  return { email: '', name: '', role: ROLE_GUEST, loggedIn: false, codes: [] };
}

// ---------- 工具 ----------

const $ = (sel) => document.querySelector(sel);

function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** 圖示：index.html 的 SVG sprite。small＝18px。 */
function icon(name, small) {
  return '<svg class="i' + (small ? ' s' : '') + '" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
}

/** 類型圖示（fixed／custody／minor，見 shared/assetList.js assetKind）。 */
function kindIcon(kind) {
  return '<svg class="i" aria-hidden="true"><use href="#t-' + (kind || 'minor') + '"/></svg>';
}

let toastTimer;
function toast(msg, bad) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast show' + (bad ? ' bad' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast'; }, bad ? 5000 : 2500);
}

function storeGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
function storeSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* 私密瀏覽等情況，不保存也能用 */ } }
function storeDel(k) { try { localStorage.removeItem(k); } catch (e) { /* 同上 */ } }

function tokenExpiry(token) {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(part)).exp || 0;
  } catch (e) { return 0; }
}

// ---------- 後端呼叫 ----------

class ApiError extends Error {
  constructor(code, message, detail) { super(message); this.code = code; this.detail = detail; }
}

/** 只讀取的動作；其他動作（寫入）送出前清掉畫面快取。 */
const READ_ACTIONS = new Set(['version', 'whoami', 'system.resetPreview', 'batch', 'clearance.data', 'case.get', 'case.file', 'renew.info', 'renew.file', 'wait.list', 'l02.data', 'l02.output', 'l02.file', 'fixed.file', 'temp.list', 'temp.get', 'temp.file', 'public.list', 'public.get', 'public.photo', 'my.assets', 'admin.list', 'unit.list', 'room.list', 'room.counts', 'room.spot',
  'asset.list', 'asset.get', 'photo.list', 'photo.get', 'fixed.records', 'managed.overview', 'selfcheck.data', 'loan.list', 'loan.get',
  'loan.reminders', 'loan.lookup', 'loan.find', 'loan.scan', 'case.list', 'inventory.batches', 'inventory.batch', 'inventory.active', 'log.query',
  'system.status', 'system.alerts', 'handover.status', 'handover.preview', 'handover.download', 'import.current']);

/**
 * opts.fresh：略過後端快取（「重新整理」用）。opts.timeout：毫秒，超過丟 TIMEOUT（背景上傳用）。
 * opts.quiet：寫入後不預先載入（連續盤點時每件都觸發會拖慢）。
 */
async function api(action, payload, opts) {
  if (state.token && Date.now() / 1000 > state.tokenExp - 60) signedOut('登入已過期，請重新登入');
  if (!READ_ACTIONS.has(action)) clearViewCache();
  // 讀取一律有上限，不會永遠停在「載入中」；寫入不設（中途放棄反而不知道有沒有寫進去）
  const limit = (opts && opts.timeout) || (READ_ACTIONS.has(action) ? (action === 'batch' ? READ_TIMEOUT_MS * 2 : READ_TIMEOUT_MS) : 0);
  const ctrl = limit && window.AbortController ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), limit) : null;
  let res, r;
  try {
    res = await fetch(state.config.apiUrl, {
      method: 'POST', // 不設 Content-Type，維持簡單請求、避免跨網域預檢
      body: JSON.stringify({ action, idToken: state.token || undefined, payload, fresh: opts && opts.fresh ? true : undefined }),
      signal: ctrl ? ctrl.signal : undefined,
    });
    r = await res.json();
  } catch (e) {
    if (e && e.name === 'AbortError') throw new ApiError('TIMEOUT', '系統等太久沒有回應，請稍後按「重試」');
    if (res && !res.ok) throw new ApiError('INTERNAL', '伺服器暫時無法回應（' + res.status + '）');
    throw new ApiError('NETWORK', '無法連線，請確認網路後再試');
  } finally {
    clearTimeout(timer);
  }
  if (r.ok) {
    if (!READ_ACTIONS.has(action) && !(opts && opts.quiet)) schedulePrefetch(1500);
    return r.data;
  }
  const err = r.error || {};
  if (err.code === 'UNAUTHENTICATED' && state.token) signedOut(err.message);
  throw new ApiError(err.code, err.message || ERROR_MESSAGES.INTERNAL, err.detail);
}

// ---------- 畫面快取：看過的頁面先顯示上次的資料，背景再抓新的 ----------

const READ_TIMEOUT_MS = 60000;
const PREFETCH_WAIT_MS = 15000; // 頁面等預先載入最多這麼久，之後自己抓
const viewCache = new Map();
const viewInflight = new Map();
let viewCacheGen = 0;
const VIEW_CACHE_FRESH_MS = 15000;

function clearViewCache() {
  viewCache.clear();
  viewCacheGen++;
}

/**
 * 讀取並記住結果。有記住的就馬上回傳（畫面立即出現），超過 15 秒再在背景抓新的；
 * 新資料和舊的不同、且還停在同一頁時呼叫 rerun() 重畫。沒記住的就等後端。
 * opts.persist：存到瀏覽器（只給不含個資的公開資料），下次開網站也能先顯示。
 */
async function apiView(action, payload, rerun, opts) {
  const key = action + ' ' + JSON.stringify(payload || {});
  const persist = opts && opts.persist;
  const seq = state.viewSeq;
  let hit = viewCache.get(key);
  if (!hit && persist) {
    const saved = storeGet('swr:' + key);
    if (saved) hit = { json: saved, at: 0 };
  }
  const remember = (json) => {
    viewCache.set(key, { json, at: Date.now() });
    if (persist) storeSet('swr:' + key, json);
  };
  if (hit) {
    if (Date.now() - hit.at > VIEW_CACHE_FRESH_MS) {
      const gen = viewCacheGen;
      api(action, payload).then((d) => {
        if (gen !== viewCacheGen) return; // 期間有寫入，這份可能是舊的
        const json = JSON.stringify(d);
        remember(json);
        if (json !== hit.json && seq === state.viewSeq && rerun) rerun();
      }).catch(() => { /* 背景更新失敗就維持目前畫面 */ });
    }
    return JSON.parse(hit.json);
  }
  // 預先載入正在抓這一份：等它，不重複發請求
  if (viewInflight.has(key)) {
    try {
      const json = await Promise.race([viewInflight.get(key), new Promise((_, reject) => setTimeout(() => reject(new Error('wait')), PREFETCH_WAIT_MS))]);
      return JSON.parse(json);
    } catch (e) { /* 預先載入失敗或太久就自己抓 */ }
  }
  const d = await api(action, payload);
  remember(JSON.stringify(d));
  return d;
}

// ---------- 預先載入：登入後與每次寫入後，背景一次抓好常用頁面的資料 ----------

let prefetchTimer = null;

function schedulePrefetch(ms) {
  clearTimeout(prefetchTimer);
  prefetchTimer = setTimeout(prefetch, ms || 300);
}

/** 依角色決定要先抓哪些（鍵和 apiView／loadAssets 用的一樣）。 */
function prefetchCalls(me) {
  const calls = [];
  const add = (action, payload, perm) => { if (can(me.role, perm)) calls.push({ action, payload: payload || {} }); };
  add('loan.reminders', {}, 'loan.manage');
  add('loan.list', {}, 'loan.manage');
  if (me.temp !== false) add('temp.list', {}, 'loan.manage');
  add('managed.overview', {}, 'asset.view');
  add('case.list', {}, 'case.open');
  add('inventory.batches', {}, 'inventory.record');
  if (me.role === ROLE_USER) add('my.assets', {}, 'self.view');
  if (me.role === ROLE_QUERY) add('clearance.data', {}, 'clearance.view');
  const type = ASSET_TYPES[storeGet('asset.listType')] ? storeGet('asset.listType') : 'FIXED';
  if (can(me.role, 'asset.view') && !(state.assets && state.assets[type])) calls.push({ action: 'asset.list', payload: { type } });
  return calls.filter((c) => c.action === 'asset.list' || !viewCache.has(c.action + ' ' + JSON.stringify(c.payload)));
}

async function prefetch() {
  const me = state.me;
  if (!me || !me.loggedIn || me.role === ROLE_GUEST) return;
  const calls = prefetchCalls(me);
  if (!calls.length) return;
  const gen = viewCacheGen;
  const keys = calls.map((c) => c.action + ' ' + JSON.stringify(c.payload));
  const p = api('batch', { calls });
  const assetCall = calls.find((c) => c.action === 'asset.list');
  if (assetCall) assetsInflight[assetCall.payload.type] = p;
  // 每一份各自的等待點，畫面這時點進去就等這一份
  keys.forEach((k, i) => {
    if (calls[i].action !== 'asset.list') {
      viewInflight.set(k, p.then((r) => {
        if (!r.results[i].ok) throw new Error('prefetch');
        return JSON.stringify(r.results[i].data);
      }));
    }
  });
  try {
    const r = await p;
    if (gen !== viewCacheGen) return; // 期間有寫入，這批可能是舊的
    r.results.forEach((res, i) => {
      if (!res.ok) return;
      if (calls[i].action === 'asset.list') {
        state.assets = state.assets || {};
        state.assets[calls[i].payload.type] = res.data;
        rememberUnits(res.data);
      } else {
        viewCache.set(keys[i], { json: JSON.stringify(res.data), at: Date.now() });
      }
    });
  } catch (e) {
    /* 預先載入失敗不影響使用 */
  } finally {
    keys.forEach((k) => viewInflight.delete(k));
    if (assetCall) delete assetsInflight[assetCall.payload.type];
  }
}

// ---------- 登入 ----------

function restoreToken() {
  const t = storeGet(TOKEN_KEY);
  if (t && tokenExpiry(t) > Date.now() / 1000 + 60) {
    state.token = t;
    state.tokenExp = tokenExpiry(t);
  } else if (t) {
    storeDel(TOKEN_KEY);
  }
}

async function onCredential(resp) {
  state.token = resp.credential;
  state.tokenExp = tokenExpiry(resp.credential);
  storeSet(TOKEN_KEY, resp.credential);
  await loadMe();
  render();
  schedulePrefetch(300);
}

async function loadMe() {
  if (!state.token) { state.me = guest(); return; }
  try {
    state.me = await api('whoami');
    storeSet(ME_KEY, JSON.stringify(state.me));
  } catch (e) {
    if (e.code !== 'UNAUTHENTICATED') toast(e.message, true);
  }
  renderWho();
}

const ME_KEY = 'asset.me';

/** 上次登入時記下的帳號資料（同一個 Email 才用），讓畫面不必等後端確認就先出現。 */
function cachedMe() {
  try {
    const me = JSON.parse(storeGet(ME_KEY) || 'null');
    const part = state.token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const email = String(JSON.parse(decodeURIComponent(escape(atob(part)))).email || '').toLowerCase();
    return me && me.loggedIn && me.email === email ? me : null;
  } catch (e) { return null; }
}

function signedOut(message) {
  state.token = null;
  state.tokenExp = 0;
  state.me = guest();
  storeDel(TOKEN_KEY);
  storeDel(ME_KEY);
  clearViewCache();
  state.assets = {};
  if (message) toast(message, true);
  renderWho();
}

function signOut() {
  if (window.google && google.accounts) google.accounts.id.disableAutoSelect();
  signedOut();
  toast('已登出');
  render();
}

function initGoogle() {
  if (!window.google || !google.accounts) return setTimeout(initGoogle, 150);
  google.accounts.id.initialize({
    client_id: state.config.clientId,
    callback: onCredential,
    auto_select: true,
    cancel_on_tap_outside: true,
  });
  renderWho();
}

function renderWho() {
  queueKick(300); // 登入、登出、換帳號時：有待上傳的就開始傳
  const box = $('#who');
  const me = state.me;
  if (me.loggedIn) {
    const roleChip = me.role === ROLE_GUEST ? '' : '<span class="chip accent" title="' + esc(ROLE_LABELS[me.role]) + '">' + esc(me.role) + '</span>';
    // 管理者在「更多」登出；其他人頂列留登出鍵
    const withOut = !can(me.role, 'asset.view');
    box.innerHTML = '<span class="name">' + esc(me.name || me.email) + '</span>' + roleChip +
      (withOut ? '<button type="button" id="signOut">' + t('登出') + '</button>' : '');
    if (withOut) $('#signOut').onclick = signOut;
    return;
  }
  box.innerHTML = '<div id="gisButton"></div>';
  if (window.google && google.accounts) {
    google.accounts.id.renderButton($('#gisButton'), {
      theme: 'outline', size: 'medium', text: 'signin', shape: 'pill', locale: isEn() ? 'en' : 'zh-TW',
    });
  }
}

// ---------- 路由 ----------

/** QR 網址（?F…／?C…）轉成內部路由。 */
function routeFromQr() {
  const loan = parseQrText(location.search);
  if (loan && (loan.type === 'LOAN' || loan.type === 'TEMP')) {
    state.lookupId = loan.key;
    history.replaceState(null, '', location.pathname + (loan.type === 'TEMP' ? '#/temp/' : '#/renew/') + encodeURIComponent(loan.key));
    return;
  }
  const room = location.search.match(/^\?(R\d{3,})$/i);
  if (room) { history.replaceState(null, '', location.pathname + '#/room/' + room[1].toUpperCase()); return; }
  const m = location.search.match(/^\?([FCI])(.+)$/);
  if (!m) return;
  // 保管品件貼紙 ?C000123.045：開那筆保管品（流水號只在依房間點數用）
  const key = m[1] === 'C' ? splitPiece(decodeURIComponent(m[2])).key : decodeURIComponent(m[2]);
  history.replaceState(null, '', location.pathname + '#/asset/' + m[1] + '/' + encodeURIComponent(key));
}

const routes = [
  { re: /^#?\/?$/, view: viewHome },
  { re: /^#\/asset\/([FCI])\/(.+)$/, view: viewAsset },
  { re: /^#\/scan$/, view: viewScan },
  { re: /^#\/public$/, view: viewPublicList },
  { re: /^#\/apply$/, view: viewApply },
  { re: /^#\/loan$/, view: viewLoanLookup },
  { re: /^#\/loan\/([^/]+)$/, view: viewApplicantLoan },
  { re: /^#\/wait$/, view: viewWaitForm },
  { re: /^#\/renew\/([^/]+)$/, view: viewRenew },
  { re: /^#\/waitlist$/, view: viewWaitlist, perm: 'loan.manage' },
  { re: /^#\/inventory$/, view: viewInventory, perm: 'inventory.record' },
  { re: /^#\/inventory\/([^/]+)$/, view: viewBatch, perm: 'inventory.record' },
  { re: /^#\/inventory\/([^/]+)\/scan$/, view: viewBatchScan, perm: 'inventory.record' },
  { re: /^#\/inventory\/([^/]+)\/rooms(?:\/(R\d{3,}))?$/, view: viewRoomCount, perm: 'inventory.record' },
  { re: /^#\/inventory\/([^/]+)\/photos$/, view: viewPhotoBench, perm: 'inventory.record' },
  { re: /^#\/cases$/, view: viewCases, perm: 'case.open' },
  { re: /^#\/clearance$/, view: viewClearance, perm: 'clearance.view' },
  { re: /^#\/cases\/([^/]+)$/, view: viewCase, perm: 'case.open' },
  { re: /^#\/cases\/([^/]+)\/l04$/, view: viewCaseL04, perm: 'case.open' },
  { re: /^#\/loans$/, view: viewLoans, perm: 'loan.manage' },
  { re: /^#\/temp$/, view: viewTempList, perm: 'loan.manage' },
  { re: /^#\/temp\/new$/, view: (v) => viewTempEdit(v, []), perm: 'loan.manage' },
  { re: /^#\/temp\/([^/]+)\/print$/, view: viewTempPrint, perm: 'loan.manage' },
  { re: /^#\/temp\/([^/]+)$/, view: viewTempEdit, perm: 'loan.manage' },
  { re: /^#\/managed$/, view: viewManaged, perm: 'asset.view' },
  { re: /^#\/selfcheck(?:\/([^/]+))?$/, view: viewSelfCheck, perm: 'asset.view' },
  { re: /^#\/l02$/, view: (v, p) => viewL02(v, p), perm: 'asset.view' },
  { re: /^#\/l02\/out\/([^/]+)$/, view: viewL02Output, perm: 'asset.view' },
  { re: /^#\/l02\/asset\/([^/]+)$/, view: viewL02Asset, perm: 'asset.view' },
  { re: /^#\/logs(?:\/(.+))?$/, view: viewLogs, perm: 'log.view' },
  { re: /^#\/system$/, view: viewSystem, perm: 'system.manage' },
  { re: /^#\/fixed\/([^/]+)$/, view: viewFixedRecords, perm: 'fixed.record' },
  { re: /^#\/loans\/([^/]+)$/, view: viewLoan, perm: 'loan.manage' },
  { re: /^#\/loans\/([^/]+)\/print$/, view: viewLoanPrint, perm: 'loan.manage' },
  { re: /^#\/loans\/([^/]+)\/l05$/, view: viewLoanL05, perm: 'loan.manage' },
  { re: /^#\/loans\/([^/]+)\/l06$/, view: viewLoanL06, perm: 'loan.manage' },
  { re: /^#\/loans\/([^/]+)\/l03\/(\d+)$/, view: viewLoanL03, perm: 'loan.manage' },
  { re: /^#\/admins$/, view: viewAdmins, perm: 'user.manage' },
  { re: /^#\/mine$/, view: viewMine, perm: 'self.view' },
  { re: /^#\/import$/, view: viewImport, perm: 'asset.import' },
  { re: /^#\/assets$/, view: viewAssets, perm: 'asset.view' },
  { re: /^#\/fixedlabels$/, view: viewFixedLabels, perm: 'asset.view' },
  { re: /^#\/rooms$/, view: viewRooms, perm: 'asset.view' },
  { re: /^#\/room\/(R\d{3,})$/, view: viewRoom, perm: 'asset.view' },
  { re: /^#\/room\/(R\d{3,})\/spot$/, view: viewRoomSpot, perm: 'inventory.record' },
  { re: /^#\/units$/, view: viewUnits, perm: 'asset.view' },
  { re: /^#\/more$/, view: viewMore },
];

function render() {
  stopScanner();
  const lblPage = document.getElementById('fixedLabelPage');
  if (lblPage) lblPage.remove();
  // 每次換頁加一；非同步載入完成時若已換到別頁（例：連續掃好幾張貼紙），舊的結果不畫，避免蓋掉新的頁面
  state.viewSeq = (state.viewSeq || 0) + 1;
  watchLoading(state.viewSeq);
  const hash = location.hash || '#/';
  const view = $('#view');
  renderChrome(hash);
  for (const r of routes) {
    const m = hash.match(r.re);
    if (!m) continue;
    if (r.perm && !can(state.me.role, r.perm)) {
      view.innerHTML = '<div class="card center"><h2>需要權限</h2><p class="muted">' +
        (state.me.loggedIn ? '您沒有權限使用這個頁面。' : '請先登入。') + '</p>' +
        // 借用人掃到自己借用單上的 QR：改用單號＋手機查詢
        (/^#\/loans\/[^/]+$/.test(hash) ? '<p class="meta">' + t('借用人請用單號與手機查詢。') + '</p><a class="btn primary" href="#/loan">' + t('查詢借用單') + '</a> ' : '') +
        '<a class="btn" href="#/">回首頁</a></div>';
      return;
    }
    r.view(view, m.slice(1).map(decodeURIComponent));
    window.scrollTo(0, 0);
    return;
  }
  view.innerHTML = '<div class="card center"><h2>找不到這個網址</h2><p class="muted">請確認網址或 QR 貼紙是否正確。</p>' +
    '<a class="btn primary" href="#/">回首頁</a></div>';
}

/**
 * 保護：換頁 20 秒後畫面還停在「載入中…」，就在下面加提示與「重試」按鈕（任何頁面都適用）。
 * 原因多半是系統剛部署或忙碌，重試會重新抓。
 */
function watchLoading(seq) {
  const check = () => {
    if (seq !== state.viewSeq) return;
    const view = $('#view');
    if (!view || view.querySelector('#loadRetry')) return;
    const p = view.querySelector('p.muted');
    const loading = p && /載入中|Loading/.test(p.textContent);
    // 讀取逾時後，頁面會換成錯誤訊息，這時也補上重試按鈕
    const timedOut = view.textContent.indexOf(t('系統等太久沒有回應，請稍後按「重試」')) !== -1;
    if (!loading && !timedOut) return;
    view.insertAdjacentHTML('beforeend', '<div class="card" id="loadRetry">' + (loading ? '<p>' + t('等比較久，系統可能剛更新或忙碌中。') + '</p>' : '') +
      '<button type="button" class="primary">' + t('重試') + '</button></div>');
    $('#loadRetry button').onclick = () => { clearViewCache(); if (state.assets) state.assets = {}; render(); };
  };
  // 20 秒還在載入；預先載入 15 秒＋讀取 60 秒後可能逾時，再查兩次
  [20000, 80000, 140000].forEach((ms) => setTimeout(check, ms));
}

// ---------- 頁面 ----------

// ----- 選單、頂列、分頁列 -----

/**
 * 全部功能（首頁與「更多」共用）。group：main＝常用大磁磚、docs＝文件與資料、settings＝設定（帳號、系統）。
 * show(me)：誰看得到。
 */
const MENU = [
  { href: '#/loans', title: '借用', sub: '申請、借出、歸還', icon: 'swap', group: 'main', show: (me) => can(me.role, 'loan.manage') },
  { href: '#/temp', title: '臨時借用', sub: '建檔期間先借先記、對帳統計', icon: 'doc', group: 'main', show: (me) => can(me.role, 'loan.manage') && me.temp !== false },
  { href: '#/inventory', title: '盤點', sub: '批次、進度、未盤清單', icon: 'check', group: 'main', show: (me) => can(me.role, 'inventory.record') },
  { href: '#/assets', title: '資產清單', sub: '查詢、編輯、經管人', icon: 'list', group: 'main', show: (me) => can(me.role, 'asset.view') },
  { href: '#/managed', title: '我經管的', sub: '借出、在庫、點數差異', icon: 'user', group: 'main', show: (me) => can(me.role, 'asset.view') },
  { href: '#/mine', title: '我名下的財產', sub: '查看、自行盤點', icon: 'user', group: 'main', show: (me) => me.role === ROLE_USER || (can(me.role, 'asset.view') && (me.codes || []).length > 0) },
  { href: '#/scan', title: '掃描 QR', sub: '查看設備資訊', icon: 'scan', group: 'main', show: (me) => me.role === ROLE_USER },
  { href: '#/public', title: '可借設備', sub: '訪客看到的畫面', icon: 'box', group: 'main', show: (me) => me.role === ROLE_USER },
  { href: '#/clearance', title: '未歸還清單', sub: '離校清查：未還物品與未結案件', icon: 'users', group: 'main', show: (me) => me.role === ROLE_QUERY },
  { href: '#/clearance', title: '未歸還清單', sub: '離校清查、列印核對、匯出', icon: 'users', group: 'docs', show: (me) => can(me.role, 'asset.view') },
  { href: '#/cases', title: '異常案件', sub: '登記、Super 結案', icon: 'alert', group: 'docs', show: (me) => can(me.role, 'case.open') },
  { href: '#/l02', title: '借用記錄表', sub: 'L02 定期輸出、配合年度盤點', icon: 'doc', group: 'docs', show: (me) => can(me.role, 'asset.view') },
  { href: '#/selfcheck', title: '盤點資料表', sub: '資產自主盤點，每件一頁列印', icon: 'doc', group: 'docs', show: (me) => can(me.role, 'asset.view') },
  { href: '#/import', title: '匯入學校清冊', sub: 'Excel', icon: 'upload', group: 'docs', show: (me) => can(me.role, 'asset.import') },
  { href: '#/public', title: '可借設備', sub: '訪客看到的畫面', icon: 'box', group: 'docs', show: (me) => can(me.role, 'asset.view') },
  { href: '#/admins', title: '帳號', sub: 'Super、Admin、User', icon: 'users', group: 'settings', show: (me) => can(me.role, 'admin.manage') },
  { href: '#/admins', title: 'User 帳號', sub: '綁定保管人代號', icon: 'users', group: 'settings', show: (me) => me.role === ROLE_ADMIN },
  { href: '#/rooms', title: '房間', sub: '房間清單、門口房間 QR（依房間點數）', icon: 'org', group: 'settings', show: (me) => can(me.role, 'asset.view') },
  { href: '#/units', title: '保管單位', sub: '單位、主管職稱（申請單簽名格）', icon: 'org', group: 'settings', show: (me) => can(me.role, 'admin.manage') },
  { href: '#/system', title: '系統維運', sub: '備份、NAS、容量、清理、遮蔽', icon: 'gear', group: 'settings', show: (me) => can(me.role, 'system.manage') },
  { href: '#/temp', title: '臨時借用（已停用）', sub: '查舊單、重新啟用', icon: 'doc', group: 'settings', show: (me) => can(me.role, 'system.manage') && me.temp === false },
  { href: '#/logs', title: '操作紀錄', sub: '查詢 LOG、匯出', icon: 'history', group: 'settings', show: (me) => can(me.role, 'log.view') },
];
const MENU_GROUPS = { docs: '文件與資料', settings: '設定' };

function menuFor(group) {
  return MENU.filter((m) => m.group === group && m.show(state.me));
}

function tile(m) {
  return '<a class="tile" href="' + m.href + '"><span class="ic">' + icon(m.icon) + '</span><span class="tx"><strong>' + esc(m.title) +
    '</strong><span class="sub">' + esc(m.sub) + '</span></span></a>';
}

function menuRows(items) {
  return items.length ? '<nav class="rows">' + items.map((m) => '<a href="' + m.href + '">' + '<span class="ic">' + icon(m.icon, true) + '</span>' +
    '<span class="tx">' + esc(m.title) + '<small>' + esc(m.sub) + '</small></span><span class="chev">' + icon('chev', true) + '</span></a>').join('') + '</nav>' : '';
}

/** 底部分頁列（手機）／左側選單（桌機）的項目；訪客、未開通沒有。 */
function tabItems() {
  const me = state.me;
  if (can(me.role, 'asset.view')) {
    return [
      { href: '#/', label: '首頁', icon: 'home', match: /^#?\/?$/ },
      { href: '#/loans', label: '借用', icon: 'swap', match: /^#\/(loans|apply|loan|temp|waitlist)\b/ },
      { href: '#/scan', label: '掃描', icon: 'scan', match: /^#\/scan/, scan: true },
      { href: '#/assets', label: '清單', icon: 'list', match: /^#\/(assets|asset)\b/ },
      { href: '#/more', label: '更多', icon: 'more', match: /^#\/(more|inventory|managed|selfcheck|l02|clearance|cases|import|admins|units|system|logs|fixed|mine)\b/ },
    ];
  }
  if (me.role === ROLE_USER) {
    return [
      { href: '#/', label: '首頁', icon: 'home', match: /^#?\/?$/ },
      { href: '#/scan', label: '掃描', icon: 'scan', match: /^#\/scan/, scan: true },
      { href: '#/public', label: '可借設備', icon: 'box', match: /^#\/(public|apply|loan|wait|renew)\b/ },
    ];
  }
  return [];
}

/** 每次換頁更新頂列（返回鍵、學院名稱）與分頁列。 */
function renderChrome(hash) {
  const brand = (state.config && state.config.brand) || {};
  const staff = can(state.me.role, 'asset.view') || state.me.role === ROLE_QUERY;
  document.documentElement.lang = isEn() ? 'en' : 'zh-Hant';
  $('#brandText').innerHTML = esc(staff ? brand.title || '資產管理' : t('設備借用')) + '<small>' + esc(t(brand.unit || '智慧運算學院')) + '</small>';
  $('#back').setAttribute('aria-label', t('返回'));
  // 中英切換只給前台（訪客、保管人）；按鈕顯示另一個語言
  const lb = $('#langBtn');
  lb.hidden = staff;
  lb.textContent = isEn() ? '中文' : 'EN';
  lb.lang = isEn() ? 'zh-Hant' : 'en';
  lb.setAttribute('aria-label', isEn() ? '切換成中文' : 'Switch to English');
  const home = /^#?\/?$/.test(hash) || (!state.me.loggedIn && /^#\/public$/.test(hash));
  $('#back').hidden = home;
  const tabs = tabItems();
  const bar = $('#tabbar');
  bar.hidden = !tabs.length;
  document.body.classList.toggle('has-tabbar', tabs.length > 0);
  bar.innerHTML = tabs.map((x) => '<a href="' + x.href + '"' + (x.match.test(hash) ? ' aria-current="page"' : '') + '>' +
    (x.scan ? '<span class="scanbtn">' + icon(x.icon) + '</span>' : icon(x.icon)) + esc(t(x.label)) + '</a>').join('');
}

/** 返回：站內有上一頁就回上一頁，否則回首頁。 */
function goBack() {
  if (state.navCount > 1) {
    state.navCount -= 2; // 返回觸發的 hashchange 會再加一
    history.back();
  } else location.hash = '#/';
}

function greeting() {
  const h = new Date().getHours();
  return h < 11 ? '早安' : h < 14 ? '午安' : h < 18 ? '午安' : '晚安';
}

function viewHome(view) {
  const me = state.me;
  const role = me.role;
  if (!me.loggedIn || role === ROLE_GUEST) {
    view.innerHTML = '';
    viewPublicList(view, [], t(me.loggedIn ? '您的帳號尚未開通，請聯絡系辦。' : '管理者與保管人請按右上角登入。'));
    return;
  }
  const staff = can(role, 'asset.view');
  const main = menuFor('main');
  view.innerHTML = '<div class="hello">' + greeting() + '，' + esc(me.name || me.email) + '</div>' +
    (staff ? '<div id="sysAlerts"></div><div class="kpis" id="kpis">' +
      ['申請待借出', '逾期未還', '異常處理中'].map((t) => '<span class="kpi"><b>…</b><span>' + t + '</span></span>').join('') + '</div><div id="reminders"></div>' : '') +
    (main.length ? '<h3 class="sec">' + (staff ? '常用' : '我的財產') + '</h3><div class="grid">' + main.map(tile).join('') + '</div>' : '') +
    Object.keys(MENU_GROUPS).map((g) => {
      const items = menuFor(g);
      return items.length ? '<h3 class="sec">' + MENU_GROUPS[g] + '</h3>' + menuRows(items) : '';
    }).join('');
  if (can(role, 'loan.manage')) loadReminders();
  if (can(role, 'system.manage')) loadSystemAlerts();
}

/** 「更多」：全部功能清單與登出。 */
function viewMore(view) {
  const me = state.me;
  if (!me.loggedIn) { location.hash = '#/'; return; }
  view.innerHTML = '<h1>更多</h1>' + ['main'].concat(Object.keys(MENU_GROUPS)).map((g) => {
    const items = menuFor(g);
    return items.length ? '<h3 class="sec">' + (MENU_GROUPS[g] || '常用') + '</h3>' + menuRows(items) : '';
  }).join('') +
    '<h3 class="sec">帳號</h3><div class="rows"><a href="#/more" id="moreOut"><span class="ic">' + icon('logout', true) + '</span><span class="tx">登出<small>' +
    esc(me.email) + '・' + esc(ROLE_LABELS[me.role] || me.role) + '</small></span></a></div>';
  $('#moreOut').onclick = (ev) => { ev.preventDefault(); signOut(); };
}

/** 首頁提醒：申請中太久、逾期未還。 */
async function loadReminders() {
  let r;
  try { r = await apiView('loan.reminders', {}, loadReminders); } catch (e) { return; }
  const k = $('#kpis');
  if (k && r.counts) {
    const c = r.counts;
    const card = (n, label, href, tone) => '<a class="kpi' + (n ? ' ' + tone : '') + '" href="' + href + '"><b>' + n + '</b><span>' + label + '</span></a>';
    k.innerHTML = card(c.applied, '申請待借出', '#/loans', 'warn') + card(c.overdue, '逾期未還', '#/loans', 'bad') + card(c.openCases, '異常處理中', '#/cases', 'bad');
  } else if (k) k.remove(); // 舊版後端沒有統計
  const box = $('#reminders');
  const pending = (r.pending || []).filter((x) => !x.signLate); // 補簽逾期的已列在逾期
  const renewing = (r.renewals || []).length;
  if (box && !r.stale.length && !r.overdue.length && !pending.length && !renewing) box.innerHTML = '';
  if (!box || (!r.stale.length && !r.overdue.length && !pending.length && !renewing)) return;
  const item = (x, text) => '<li><a href="#/loans/' + encodeURIComponent(x.id) + '"><strong>' + esc(x.id) + ' ' + esc(x.name) + '</strong></a>' +
    '<div class="meta">' + text + '｜' + esc(x.phone) + '</div></li>';
  box.innerHTML = '<h3 class="sec">待處理</h3><div class="card"><ul class="list">' +
    r.overdue.map((x) => item(x, x.signLate ? '<span class="chip bad">補簽逾期 ' + x.days + ' 天</span> 補簽期限 ' + esc(x.signBy)
      : '<span class="chip bad">逾期 ' + x.days + ' 天</span> 預計歸還 ' + esc(x.due))).join('') +
    pending.map((x) => item(x, '<span class="chip warn">待補簽核</span> 期限 ' + esc(x.signBy) + '（剩 ' + x.days + ' 天）')).join('') +
    (r.renewals || []).map((x) => item(x, '<span class="chip warn">續借申請待確認</span> ' + esc(x.req))).join('') +
    r.stale.map((x) => item(x, '<span class="chip warn">申請中 ' + x.days + ' 天</span> 預計借出 ' + esc(x.from))).join('') + '</ul></div>';
}

// ----- 可借設備清單（公開頁）-----

/** 免登入的可借設備清單：只有開放借用的系所物品，欄位由 shared/publicView.js 決定。 */
async function viewPublicList(view, params, note) {
  view.innerHTML = '<h1>' + t('可借設備') + '</h1><p class="muted">' + t('載入中…') + '</p>';
  let data;
  try {
    data = await apiView('public.list', {}, () => viewPublicList(view, params, note), { persist: true });
  } catch (e) {
    view.innerHTML = '<h1>' + t('可借設備') + '</h1><div class="card"><p>' + esc(tMsg(e.message)) + '</p></div>';
    return;
  }
  const groups = groupPublicItems(data.items);
  const ui = state.pubUi || (state.pubUi = { only: false });
  view.innerHTML = '<h1>' + esc(t('{0}可借設備', data.unit ? t(data.unit) + (isEn() ? ' — ' : ' ') : '')) + '</h1>' +
    (note ? '<p class="meta muted">' + esc(note) + '</p>' : '') +
    '<div class="intro">' + icon('info', true) + '<span>' + esc(t('選好數量後按下方「申請借用」，印出申請單找老師與主管簽名，再帶到系辦。')) +
    ' <a href="#/loan">' + esc(t('查詢已申請的')) + '</a></span></div>' +
    '<div class="searchrow"><label class="field">' + icon('search', true) + '<input id="pubQ" type="search" placeholder="' + esc(t('搜尋名稱、規格、編號')) + '" aria-label="' + esc(t('搜尋設備')) + '"></label>' +
    '<a class="btn" href="#/scan" aria-label="' + esc(t('掃描 QR')) + '">' + icon('scan', true) + '</a></div>' +
    '<div class="seg" role="group" aria-label="' + esc(t('顯示')) + '"><button type="button" data-only="0">' + esc(t('全部')) + '</button><button type="button" data-only="1">' + esc(t('現在可借')) + '</button></div>' +
    '<div id="pubList"></div>';
  // 綠＝充足；琥珀＝已借出一部分、只剩 1 件或兩成以下；紅＝現在不能借
  const waits = data.waits || {};
  const tone = (g) => !g.lendable ? 'bad' : g.lendable < g.total && (g.lendable === 1 || g.lendable / g.total <= 0.2) ? 'warn' : 'ok';
  const draw = () => {
    view.querySelectorAll('[data-only]').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.only === '1') === ui.only)));
    const words = $('#pubQ').value.toLowerCase().split(/\s+/).filter(Boolean);
    const list = groups.filter((g) => {
      if (ui.only && !g.lendable) return false;
      const text = (g.name + ' ' + g.spec + ' ' + g.items.map((i) => i.code).join(' ')).toLowerCase();
      return words.every((w) => text.indexOf(w) !== -1);
    });
    $('#pubList').innerHTML = list.map((g) => {
      const k = groupKey(g);
      const n = cart[k] || 0;
      const chip = '<span class="chip ' + tone(g) + '">' + esc(g.lendable ? t('可借 {0}／共 {1}', g.lendable, g.total) : t('目前不能借（共 {0}）', g.total)) + '</span>';
      return '<div class="pubcard"><span class="kind" title="' + esc(t(ASSET_KIND_LABELS[g.kind] || '')) + '">' + kindIcon(g.kind) + '</span><div class="bd">' +
        '<strong>' + esc(g.name) + '</strong><div class="meta">' + esc(g.spec || ' ') + '</div>' +
        '<div class="line3">' + chip + (g.lendable ? '<span class="stepper" data-g="' + esc(k) + '">' +
        '<button type="button" data-d="-1" aria-label="' + esc(t('少借一件 {0}', g.name)) + '"' + (n ? '' : ' disabled') + '>−</button>' +
        '<output aria-live="polite">' + n + '</output>' +
        '<button type="button" data-d="1" aria-label="' + esc(t('多借一件 {0}', g.name)) + '"' + (n < g.lendable ? '' : ' disabled') + '>＋</button></span>'
        : '<button type="button" class="small" data-wait="' + esc(k) + '">' + esc(t('登記候補')) + '</button>') + '</div>' +
        (waits[k] ? '<div class="meta">' + esc(t('{0} 人候補中', waits[k].people)) + '</div>' : '') + '</div></div>';
    }).join('') || '<div class="card"><p class="muted" style="margin:0">' + esc(t(groups.length ? '沒有符合的設備。' : '目前沒有開放借用的設備。')) + '</p></div>';
    $('#pubList').querySelectorAll('[data-wait]').forEach((b) => {
      b.onclick = () => { state.waitGroup = groups.find((x) => groupKey(x) === b.dataset.wait); location.hash = '#/wait'; };
    });
    $('#pubList').querySelectorAll('.stepper button').forEach((b) => {
      b.onclick = () => {
        const k = b.parentNode.dataset.g;
        const g = groups.find((x) => groupKey(x) === k);
        const n = Math.max(0, Math.min(g.lendable, (cart[k] || 0) + Number(b.dataset.d)));
        if (n) cart[k] = n; else delete cart[k];
        draw();
        drawCart();
      };
    });
  };
  view.querySelectorAll('[data-only]').forEach((b) => { b.onclick = () => { ui.only = b.dataset.only === '1'; draw(); }; });
  const cart = state.cart || (state.cart = {});
  const drawCart = () => {
    const n = Object.values(cart).reduce((a, b) => a + b, 0);
    $('#cartBar').hidden = !n;
    $('#cartN').textContent = n;
  };
  view.insertAdjacentHTML('beforeend', '<div class="cartbar" id="cartBar" hidden><span>' + t('已選 {0} 件', '<strong id="cartN">0</strong>') + '</span>' +
    '<button type="button" class="primary" id="cartGo">' + esc(t('申請借用')) + ' ' + icon('chev', true) + '</button></div>');
  $('#cartGo').onclick = () => {
    // 每組取編號最前面的 N 件可借的
    state.applyItems = [];
    groups.forEach((g) => {
      const n = cart[groupKey(g)] || 0;
      g.items.filter((it) => it.loan === '可借用').slice(0, n).forEach((it) => state.applyItems.push({ id: it.key, code: it.code, name: g.name, spec: g.spec }));
    });
    if (!state.applyItems.length) { toast(t('請先選要借的件數'), true); return; }
    location.hash = '#/apply';
  };
  // 清單重新載入後，已不能借的件數要縮回
  groups.forEach((g) => { const k = groupKey(g); if (cart[k] > g.lendable) { if (g.lendable) cart[k] = g.lendable; else delete cart[k]; } });
  Object.keys(cart).forEach((k) => { if (!groups.some((g) => groupKey(g) === k)) delete cart[k]; });
  $('#pubQ').oninput = draw;
  draw();
  drawCart();
}

function groupKey(g) {
  return g.name + '\n' + g.spec;
}

// ----- 借用申請（公開）-----

async function viewApply(view) {
  const items = state.applyItems || [];
  if (!items.length) {
    view.innerHTML = '<h1>' + t('申請借用') + '</h1><div class="card"><p>' + t('還沒有選物品。') + '</p></div><a class="btn primary" href="#/public">' + t('到可借設備選物品') + '</a>';
    return;
  }
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const field = (f) => {
    const id = 'ap_' + f.name;
    if (f.name === '身分') {
      return '<label for="' + id + '">' + t('身分') + '</label><select id="' + id + '">' + LOAN_IDENTITIES.map((v) => '<option value="' + v + '">' + t(v) + '</option>').join('') + '</select>';
    }
    const type = f.name.indexOf('日') !== -1 ? 'date' : f.name === 'Email' ? 'email' : f.name === '手機' || f.name === '分機' ? 'tel' : 'text';
    const extra = type === 'date' ? ' min="' + today + '"' : '';
    const input = f.name === '用途' || f.name === '備註'
      ? '<textarea id="' + esc(id) + '" rows="2" maxlength="' + f.max + '"></textarea>'
      : '<input id="' + esc(id) + '" type="' + type + '" maxlength="' + f.max + '"' + extra + (f.name === 'Email' ? ' autocomplete="email"' : f.name === '借用人姓名' ? ' autocomplete="name"' : '') + '>';
    const label = f.name === '指導教授' ? esc(t('指導教授（學生必填）')) : esc(t(f.name)) + (f.required ? '' : t('（選填）'));
    return '<div id="apf_' + esc(f.name) + '"><label for="' + esc(id) + '">' + label + '</label>' + input + '</div>';
  };
  view.innerHTML = '<h1>' + t('申請借用') + '</h1><div class="card"><h2>' + t('借用物品（{0} 件）', items.length) + '</h2><ul class="list">' +
    items.map((it) => '<li><span class="code">' + esc(it.code || '未編號') + '</span> ' + esc(it.name) + (it.spec ? '<div class="meta">' + esc(it.spec) + '</div>' : '') + '</li>').join('') +
    '</ul><a class="small" href="#/public">' + t('修改選擇') + '</a></div>' +
    '<form class="card" id="apForm" novalidate>' + LOAN_APPLICANT_FIELDS.map(field).join('') +
    // 防機器人：人看不到、不會填的欄位
    '<div class="hp" aria-hidden="true"><label for="apWebsite">' + t('網站') + '</label><input id="apWebsite" name="website" tabindex="-1" autocomplete="off"></div>' +
    '<p class="meta muted">' + esc(t('送出後會產生借用單號，請印出（或存 PDF），找指導教授與保管單位主管簽名後帶到系辦。物品屬於不同保管單位時會分成幾張，每張各找一位主管簽。資料只用於本次借用管理。')) + '</p>' +
    '<div id="apErr" class="meta" style="color:var(--bad)"></div>' +
    '<div class="row" style="justify-content:flex-end"><button class="primary" type="submit" id="apGo">' + t('送出申請') + '</button></div></form>';
  $('#ap_預計借出日').value = today;
  // 教職員沒有指導教授
  const syncIdentity = () => { $('#apf_指導教授').hidden = $('#ap_身分').value === LOAN_IDENTITY_STAFF; };
  $('#ap_身分').onchange = syncIdentity;
  syncIdentity();
  const openedAt = Date.now();
  $('#apForm').onsubmit = async (ev) => {
    ev.preventDefault();
    // 表單開著跨過午夜時，借出日預設的「今天」已經是昨天：自動改成今天，不擋
    const nowDay = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    const fromEl = $('#ap_預計借出日');
    if (fromEl.value && fromEl.value < nowDay) fromEl.value = nowDay;
    fromEl.min = nowDay;
    $('#ap_預計歸還日').min = nowDay;
    const payload = { items: items.map((it) => it.id), _meta: { hp: $('#apWebsite').value, elapsed: Math.round((Date.now() - openedAt) / 1000) } };
    LOAN_APPLICANT_FIELDS.forEach((f) => { payload[f.name] = $('#ap_' + f.name).value; });
    const check = validateLoanRequest(payload, nowDay);
    if (!check.ok) { $('#apErr').innerHTML = check.errors.map((m) => esc(tMsg(m))).join('<br>'); return; }
    $('#apErr').textContent = '';
    $('#apGo').disabled = true;
    try {
      const data = await api('loan.apply', payload);
      state.applyItems = [];
      state.cart = {};
      renderLoanSlip(view, data, true);
    } catch (e) {
      $('#apGo').disabled = false;
      $('#apErr').innerHTML = esc(tMsg(e.message));
    }
  };
}

/**
 * 借用人查詢：有單號用單號＋手機；單子掉了、忘了單號用學號（職號）＋手機列出自己進行中的單。
 * 只在還需要簽名時給單子重印（見 applicantStep）：申請中或待補主管簽名 → L01；續借申請中 → L06（到續借頁印）；
 * 借出中 → 應還日與申請續借；結束的只看狀態。
 */
function viewLoanLookup(view) {
  const byId = storeGet('loan.lookupMode') !== 'sid';
  view.innerHTML = '<h1>' + t('查詢借用單') + '</h1>' +
    '<div class="tabs"><button type="button" data-mode="id" class="' + (byId ? 'on' : '') + '">' + t('用單號查') + '</button>' +
    '<button type="button" data-mode="sid" class="' + (byId ? '' : 'on') + '">' + t('單子掉了、忘了單號') + '</button></div>' +
    '<form class="card" id="lkForm">' +
    (byId ? '<label for="lkId">' + t('借用單號（例 L20261116-01）') + '</label><input id="lkId" autocapitalize="characters">'
      : '<p class="meta">' + t('用申請時填的學號（職號）與手機列出您的借用單：可重印需要簽名的單子，已歸還的可印歸還收據。') + '</p>' +
        '<label for="lkSid">' + t('學號或職號') + '</label><input id="lkSid" autocapitalize="characters" autocomplete="off">') +
    '<label for="lkPhone">' + t('申請時填的手機') + '</label><input id="lkPhone" type="tel">' +
    '<div class="row" style="margin-top:12px;justify-content:flex-end"><button class="primary" type="submit">' + t('查詢') + '</button></div></form>' +
    '<div id="lkList"></div><a class="btn" href="#/public">' + t('回可借設備') + '</a>';
  view.querySelectorAll('[data-mode]').forEach((b) => { b.onclick = () => { storeSet('loan.lookupMode', b.dataset.mode); viewLoanLookup(view); }; });
  if (byId && state.lookupId) $('#lkId').value = state.lookupId;
  if (state.renewPhone) $('#lkPhone').value = state.renewPhone;
  $('#lkForm').onsubmit = async (ev) => {
    ev.preventDefault();
    const phone = $('#lkPhone').value;
    try {
      if (byId) { await openApplicantLoan($('#lkId').value, phone); return; }
      const data = await api('loan.find', { sid: $('#lkSid').value, phone });
      state.renewPhone = phone;
      $('#lkList').innerHTML = '<div class="card"><h2>' + t('您的借用單') + '</h2><ul class="list">' + data.loans.map((l) =>
        '<li><strong>' + esc(l['借用單號']) + '</strong> <span class="chip">' + esc(t(l['狀態'])) + '</span>' +
        '<div class="meta">' + esc(l.items.join('、')) + '</div><div class="meta">' + esc(t('借用期間')) + ' ' + esc(l['預計借出日']) + ' ～ ' + esc(l['預計歸還日']) + '</div>' +
        '<div class="row" style="margin-top:6px"><button type="button" class="small primary" data-open="' + esc(l['借用單號']) + '">' + esc(stepLabel(l.step, l['狀態'])) + '</button></div></li>').join('') +
        '</ul></div>';
      $('#lkList').querySelectorAll('[data-open]').forEach((b) => { b.onclick = () => openApplicantLoan(b.dataset.open, phone).catch((e) => toast(tMsg(e.message), true)); });
    } catch (e) {
      toast(tMsg(e.message), true);
    }
  };
}

function stepLabel(step, status) {
  return step === 'L01' ? t('重印借用申請單（L01）') : step === 'L06' ? t('重印續借申請單（L06）') : step === 'RENEW' ? t('查看／申請續借') :
    status === LOAN_RETURNED ? t('查看／列印歸還收據') : t('查看');
}

/** 先確認單號與手機對得上，再換到這張單的網址（「回查詢」才回得去）。 */
async function openApplicantLoan(id, phone) {
  const data = await api('loan.lookup', { id, phone });
  state.renewPhone = phone;
  state.applicantLoan = data;
  location.hash = '#/loan/' + encodeURIComponent(data.loan['借用單號']);
}

/** 一張單（借用人）：依進度給該簽的單子，或狀態與續借。沒有手機（直接開網址）就回查詢頁。 */
async function viewApplicantLoan(view, params) {
  const id = String(params[0] || '').toUpperCase();
  let data = state.applicantLoan && state.applicantLoan.loan['借用單號'] === id ? state.applicantLoan : null;
  if (!data) {
    if (!state.renewPhone) { state.lookupId = id; storeSet('loan.lookupMode', 'id'); location.replace('#/loan'); return; }
    try { data = await api('loan.lookup', { id, phone: state.renewPhone }); } catch (e) {
      state.lookupId = id; storeSet('loan.lookupMode', 'id'); toast(tMsg(e.message), true); location.replace('#/loan'); return;
    }
  }
  state.applicantLoan = null;
  const l = data.loan;
  // 換掉這一頁的網址，按返回才會回查詢頁、不會又被轉回續借頁
  if (l.step === 'L06') { location.replace('#/renew/' + encodeURIComponent(l.currentCert || l['借用單號'])); return; }
  if (l.step === 'L01') {
    renderLoanSlip(view, data, false, '#/loan', t('回查詢'));
    view.insertAdjacentHTML('afterbegin', '<div class="card no-print"><strong>' + esc(l['狀態'] === LOAN_OUT ? t('已借出，但還缺主管簽名：請重印這張找主管簽名後交到系辦。') :
      t('申請中：請重印這張找老師與主管簽名，再帶到系辦借出。')) + '</strong></div>');
    return;
  }
  // 管理員已處理（借出、歸還、作廢）：不再給申請單，只看狀態
  view.innerHTML = '<h1>' + t('借用單') + ' ' + esc(l['借用單號']) + '</h1><div class="card"><div class="row spread"><span class="chip">' + esc(t(l['狀態'])) + '</span>' +
    (l.step === 'RENEW' ? '<span>' + esc(t('應還日期')) + ' <strong>' + esc(l['預計歸還日']) + '</strong></span>' : '') + '</div>' +
    '<ul class="list">' + (l.details || []).map((d) => '<li>' + esc(d['名稱']) + ' <span class="meta">' + esc(d['系所編號'] || '') + '</span></li>').join('') + '</ul>' +
    '<p class="meta">' + esc(l.step === 'RENEW' ? t('借用證明由系辦借出時印給您；遺失請洽系辦。要延長借用請按「申請續借」。') : t('這張單已經結束。')) + '</p>' +
    ((l.returns || []).length ? '<h2>' + esc(t('歸還收據')) + '</h2><ul class="list">' + l.returns.map((b) => '<li><div class="row spread"><span><strong>' + esc(b.no) + '</strong> ' +
      esc(String(b.time).slice(0, 16)) + (b.closing ? '｜' + esc(t('全部歸還')) : '') + '</span><button type="button" class="small" data-l03="' + b.n + '">' + esc(t('列印歸還收據')) + '</button></div></li>').join('') + '</ul>' : '') +
    '<div class="row">' + (l.step === 'RENEW' ? '<a class="btn primary" href="#/renew/' + encodeURIComponent(l.currentCert || l['借用單號']) + '">' + esc(t('申請續借')) + '</a>' : '') +
    '<a class="btn" href="#/loan">' + esc(t('回查詢')) + '</a></div></div>';
  // 借用人只能印收執聯（不含手機、照片與歷程）
  view.querySelectorAll('[data-l03]').forEach((btn) => {
    btn.onclick = () => {
      const batch = l.returns.find((b) => String(b.n) === btn.dataset.l03);
      view.innerHTML = l03Html({ loan: l, details: l.details || [], batch, returns: l.returns, cases: l.cases, unit: data.unit, office: false }) +
        '<div class="row no-print" style="margin-top:12px"><button type="button" class="primary" id="slipPrint">' + esc(t('列印')) + '</button>' +
        '<a class="btn" href="#/loan">' + esc(t('回查詢')) + '</a></div>';
      $('#slipPrint').onclick = () => window.print();
      drawSlipQrs(view);
    };
  });
}

/**
 * 借用單（可列印，A4 直式）。第 1 頁固定一頁：表頭與單號 QR、借用人資料、物品（6 件以內直接列；多的只印概要）、規定、簽名；
 * 物品超過 6 件時細項從第 2 頁起，每頁 15 件。同一次申請拆成多張時每張各自分頁。
 */
function renderLoanSlip(view, data, fresh, backHref, backText) {
  const loans = data.loans || [data.loan];
  const ids = loans.map((l) => l['借用單號']);
  view.innerHTML = (fresh ? '<div class="card no-print"><strong>' + t('已送出申請。') + '</strong><div class="meta">' + t('借用單號 {0}', '<strong>' + esc(ids.join('、')) + '</strong>') +
      (ids.length > 1 ? t('（物品屬於不同保管單位，分成 {0} 張，每張各找一位主管簽名）', ids.length) : '') +
      esc(t('。請按「列印借用單」印出或存成 PDF，簽好後帶到系辦借出。之後可用單號與手機在「查詢借用單」再印一次。')) + '</div></div>' : '') +
    loans.map((l) => slipHtml(l, data)).join('') +
    '<div class="row no-print" style="margin-top:12px"><button type="button" class="primary" id="slipPrint">' + t('列印借用單') + '</button><a class="btn" href="' +
    esc(backHref || '#/public') + '">' + esc(backText || t('回可借設備')) + '</a></div>';
  view.querySelectorAll('.slip-page').forEach((p, i) => { if (i) p.classList.add('pb'); });
  $('#slipPrint').onclick = () => window.print();
  drawSlipQrs(view);
}

/** 借用單 QR：網址 <qrBase>?L<借用單號>，管理者掃了直接叫出這張單。 */
function loanQrUrl(id) {
  return String(state.config.qrBase || (location.origin + '/')).replace(/\/?$/, '/') + '?L' + id;
}

async function drawSlipQrs(root) {
  const boxes = Array.from(root.querySelectorAll('[data-qr]'));
  if (!boxes.length) return;
  try {
    if (!window.qrcode) await loadScript(QRCODE_URL);
  } catch (e) {
    boxes.forEach((b) => { b.textContent = b.dataset.qr; });
    return;
  }
  boxes.forEach((b) => {
    const qr = qrcode(0, 'M');
    qr.addData(b.dataset.qr);
    qr.make();
    b.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
  });
}

function slipHtml(l, data) {
  // 列印的表單一律中英並陳（bi：「借用人姓名 Name」）
  const id = l['借用單號'];
  const unit = findUnit(data.units, l['保管單位']);
  const staff = l['身分'] === LOAN_IDENTITY_STAFF;
  const group = (l.group || []).length > 1 ? l.group : [];
  const sup = supervisorTitle(unit);
  const details = l.details || [];
  const plan = loanSlipPages(details);
  const total = 1 + plan.pages.length;
  const pageNo = (n) => '第 ' + n + '／' + total + ' 頁 <span class="en">Page ' + n + ' of ' + total + '</span>';
  const title = esc(data.unit || '') + ' 設備借用申請單';
  const titleEn = esc(EN[data.unit] || '') + ' — Equipment Loan Application';
  const unitText = unit ? esc(unit['中文名稱'] + ' ' + unit['簡寫']) + (unit['英文名稱'] ? ' <span class="en">' + esc(unit['英文名稱']) + '</span>' : '') : esc(l['保管單位'] || '');

  const f = (label, value, wide) => '<div class="f' + (wide ? ' wide' : '') + '"><span class="k">' + label + '</span><span class="v">' + value + '</span></div>';
  const days = l['預計借出日'] && l['預計歸還日'] ? daysBetween(l['預計借出日'], l['預計歸還日']) : 0;
  const cells = [
    f(bi('身分'), l['身分'] ? esc(l['身分']) + ' <span class="en">' + esc(EN[l['身分']] || '') + '</span>' : ''),
    f(bi('系所單位'), esc(l['系所單位'] || '')),
    f(bi('借用人姓名'), esc(l['借用人姓名'] || '')),
    f(bi('學號或職號'), esc(l['學號或職號'] || '')),
    f('手機／分機 <span class="en">Mobile / Ext.</span>', esc(l['手機'] || '') + (l['分機'] ? ' ／ ' + esc(l['分機']) : '')),
    f('Email', esc(l['Email'] || '')),
  ];
  if (!staff) cells.push(f(bi('指導教授'), esc(l['指導教授'] || '')));
  cells.push(f(bi('使用地點'), esc(l['使用地點'] || '')));
  cells.push(f('借用期間 <span class="en">Period</span>', esc(l['預計借出日'] || '') + ' ～ ' + esc(l['預計歸還日'] || '') +
    (days > 0 ? '（' + days + ' 天 <span class="en">days</span>）' : ''), cells.length % 2 === 0));
  cells.push(f(bi('用途'), esc(l['用途'] || ''), true));
  if (l['備註']) cells.push(f(bi('備註'), esc(l['備註']), true));

  const colgroup = '<colgroup><col style="width:7%"><col style="width:17%"><col><col style="width:12%"><col style="width:13%"><col style="width:12%"></colgroup>';
  const itemTable = (rows) => '<table class="grid-table slip-items">' + colgroup +
    '<thead><tr><th>#</th><th>系所編號 <span class="en">Equip. No.</span></th><th>名稱／規格 <span class="en">Item</span></th>' +
    '<th>借出核對 <span class="en">Checked</span></th><th>歸還日期 <span class="en">Returned</span></th><th>歸還經手 <span class="en">Staff</span></th></tr></thead><tbody>' +
    rows.map((r) => '<tr><td>' + r.no + '</td><td><strong>' + esc(r.d['系所編號'] || '') + '</strong></td><td>' + esc(r.d['名稱']) +
      (r.d['規格'] ? '<div class="meta">' + esc(r.d['規格']) + '</div>' : '') + '</td><td></td><td>' + esc((r.d['歸還時間'] || '').slice(0, 10)) + '</td><td></td></tr>').join('') +
    '</tbody></table>';

  let items;
  if (plan.inline) {
    items = itemTable(plan.rows);
  } else {
    const sum = loanItemSummary(details);
    const shown = sum.slice(0, 6);
    const codes = (g) => g.codes.length > 4 ? g.codes.slice(0, 3).join('、') + ' … ' + g.codes[g.codes.length - 1] : g.codes.join('、');
    items = '<table class="grid-table slip-sum"><colgroup><col><col style="width:12%"><col style="width:38%"></colgroup>' +
      '<thead><tr><th>名稱／規格 <span class="en">Item</span></th><th>數量 <span class="en">Qty</span></th><th>系所編號 <span class="en">Equip. No.</span></th></tr></thead><tbody>' +
      shown.map((g) => '<tr><td>' + esc(g.name) + (g.spec ? '<div class="meta">' + esc(g.spec) + '</div>' : '') + '</td><td><strong>' + g.count + '</strong></td><td>' + esc(codes(g)) + '</td></tr>').join('') +
      (sum.length > shown.length ? '<tr><td colspan="3">… 另有 ' + (sum.length - shown.length) + ' 種 <span class="en">' + (sum.length - shown.length) + ' more kinds</span></td></tr>' : '') +
      '</tbody></table>' +
      '<div class="slip-see">借用細項共 ' + details.length + ' 件，詳第 2' + (total > 2 ? '～' + total : '') + ' 頁' +
      '<span class="en">Itemized list of ' + details.length + ' items on page' + (total > 2 ? 's 2–' + total : ' 2') + '</span></div>';
  }

  const head = (n, sub) => '<div class="slip-head"><div class="slip-qr" data-qr="' + esc(loanQrUrl(id)) + '" aria-label="QR"></div>' +
    '<div class="slip-title"><h1>' + title + (sub ? '<small>' + sub + '</small>' : '') + '<span class="en">' + titleEn + '</span></h1>' +
    '<div class="meta">借用單號 <span class="en">Loan No.</span>：<strong class="slip-id">' + esc(id) + '</strong>　' +
    '申請時間 <span class="en">Applied</span>：' + esc(l['申請時間'] || '') + '</div></div>' +
    '<div class="slip-form">表單 COIC-L01<br>版本 2026.11<br>' + pageNo(n) + '</div></div>';

  const page1 = '<div class="slip-page">' + head(1, '') +
    '<div class="meta slip-unit">保管單位 <span class="en">Custodial Unit</span>：<strong>' + unitText + '</strong>' +
    '　狀態 <span class="en">Status</span>：' + esc(l['狀態'] || '') + ' <span class="en">' + esc(EN[l['狀態']] || '') + '</span>' +
    (group.length ? '<br>本次申請共 ' + group.length + ' 張 <span class="en">' + group.length + ' forms in this application</span>：' + esc(group.join('、')) : '') + '</div>' +
    '<h2 class="slip-h">一、借用人資料 <span class="en">Borrower</span></h2><div class="slip-info">' + cells.join('') + '</div>' +
    '<h2 class="slip-h">二、借用物品 <span class="en">Items</span>（共 ' + details.length + ' 件 <span class="en">' + details.length + ' items</span>）</h2>' + items +
    '<p class="meta slip-terms">借用人同意妥善使用並於預計歸還日前歸還，不得轉借他人；遺失或損壞應立即通知系辦，並依規定賠償。' +
    '<span class="en" style="display:block">The borrower shall use the equipment with care, return it by the due date and not lend it to others. Report any loss or damage to the office immediately; compensation follows university rules.</span></p>' +
    '<h2 class="slip-h">三、簽核 <span class="en">Signatures</span></h2>' +
    '<div class="signs"><div>借用人簽名 <span class="en">Borrower</span><span></span></div>' +
    (staff ? '<div class="na">指導教授 <span class="en">Advisor</span><span>不適用 N/A</span></div>' : '<div>指導教授 <span class="en">Advisor</span><span></span></div>') +
    (l['需主管簽核'] === '是' ? '<div>' + esc(sup.zh) + ' <span class="en">' + esc(sup.en) + '</span><span></span></div>' : '') +
    '<div>借出經手人 <span class="en">Issued by</span><span></span></div><div>借出日期 <span class="en">Date</span><span></span></div>' +
    '<div>全部歸還確認 <span class="en">All returned</span><span></span></div></div></div>';

  const more = plan.pages.map((rows, i) => '<div class="slip-page">' + head(i + 2, '借用細項 <span class="en">Item List</span>') +
    '<div class="meta slip-unit">借用人 <span class="en">Borrower</span>：<strong>' + esc(l['借用人姓名'] || '') + '</strong> ' + esc(l['學號或職號'] || '') +
    '　保管單位 <span class="en">Unit</span>：' + unitText + '　第 ' + rows[0].no + '～' + rows[rows.length - 1].no + ' 件，共 ' + details.length + ' 件</div>' +
    itemTable(rows) + '</div>').join('');

  return '<div class="slip">' + page1 + more + '</div>';
}

/** 依序載入縮圖（一次一張，避免同時打太多請求）。 */
async function loadThumbs(root) {
  const imgs = Array.from(root.querySelectorAll('img[data-photo]'));
  for (const img of imgs) {
    if (!img.isConnected) return;
    try { img.src = await photoSrc(img.dataset.photo, 'public.photo', true); } catch (e) { img.remove(); }
  }
}

// ----- 我名下的財產 -----

async function viewMine(view) {
  view.innerHTML = '<h1>我名下的財產</h1><p class="muted">載入中…</p>';
  let data;
  try {
    data = await apiView('my.assets', {}, () => viewMine(view));
  } catch (e) {
    view.innerHTML = '<h1>我名下的財產</h1><div class="card"><p>' + esc(e.message) + '</p></div>';
    return;
  }
  if (!data.codes.length) {
    view.innerHTML = '<h1>我名下的財產</h1><div class="card"><p>您的帳號還沒有綁定保管人代號，請聯絡系辦設定。</p></div>';
    return;
  }
  const type = storeGet('asset.mineType') === 'CUSTODY' ? 'CUSTODY' : 'FIXED';
  view.innerHTML = '<h1>我名下的財產</h1><p class="meta muted">保管人代號 ' + esc(data.codes.join('、')) +
    '，資料來自學校清冊（含所有部門）。若和實際不符，請聯絡系辦。</p><div class="tabs">' +
    ['FIXED', 'CUSTODY'].map((t) => '<button type="button" data-type="' + t + '" class="' + (t === type ? 'on' : '') + '">' +
      IMPORT_TEMPLATES[t].label + ' ' + data[t].length + '</button>').join('') + '</div>' +
    '<div class="card"><input id="mQ" type="search" placeholder="搜尋名稱、編號、位置…"></div><div id="mList"></div>';
  view.querySelectorAll('[data-type]').forEach((b) => {
    b.onclick = () => { storeSet('asset.mineType', b.dataset.type); viewMine(view); };
  });
  const inv = (data.inventory || {})[type];
  const scope = inv ? scopeKeys(type, data[type], inv.batch) : {};
  const draw = () => {
    const list = filterAssets(type, data[type], { q: $('#mQ').value });
    const invNote = inv ? '<div class="card"><strong>盤點中：' + esc(inv.batch['名稱']) + '</strong><div class="meta">範圍 ' + esc(inv.batch['範圍說明']) +
      (inv.batch['截止日'] ? '｜截止 ' + fmtDate(inv.batch['截止日']) : '') + '｜請對名下每件按「自行盤點」拍照回報；Admin 看照片不合格會退回。</div></div>' : '';
    $('#mList').innerHTML = invNote + '<div class="card"><ul class="list">' + (list.map((r) => {
      const serial = displaySerial(r);
      const lines = type === 'FIXED'
        ? [assetKey(type, r), r['廠牌規格'], serial.text && (serial.isPurchaseNo ? '請購案號 ' : '序號 ') + serial.text]
        : [r['材料編號'], '帳面 ' + r['帳面數量'] + ' ' + (r['單位'] || '')];
      const lastCheck = r['最近盤點日'] ? '最近盤點 ' + fmtDate(r['最近盤點日']) +
        (type === 'FIXED' ? ' ' + (r['最近盤點結果'] || '') : (r['最近盤點數量'] ? ' 實點 ' + r['最近盤點數量'] : '')) : '尚未盤點';
      const key = assetKey(type, r);
      const result = inv ? inv.results[key] : null;
      const localChip = inv ? localInvChip(inv.batch['批次編號'], type, key) : '';
      const canSelf = inv && scope[key] && ['已盤', '待核可'].indexOf(inventoryState(result)) === -1 && !localChip;
      return '<li><strong>' + esc(assetName(type, r)) + '</strong><div class="meta">' + lines.filter(Boolean).map(esc).join('｜') +
        '</div><div class="meta">位置：' + esc(currentLocation(r) || '未填') + '｜部門 ' + esc(r['部門代號']) + '｜' + esc(lastCheck) +
        (r['經管人'] ? '｜經管 ' + esc(r['經管人']) : '') + '</div><div class="row chips">' + statusChips(r) + inventoryChips(result) + localChip +
        (canSelf ? '<button type="button" class="small" data-inv="' + esc(key) + '">自行盤點</button>' : '') +
        (type === 'FIXED' ? '<a class="btn small" href="#/fixed/' + encodeURIComponent(key) + '">借用與送修</a>' : '') + '</div></li>';
    }).join('') || '<li class="muted">沒有資料</li>') + '</ul></div>';
    $('#mList').querySelectorAll('[data-inv]').forEach((b) => {
      const r = data[type].find((x) => assetKey(type, x) === b.dataset.inv);
      b.onclick = () => inventoryDialog(type, r, [inv.batch], () => viewMine(view));
    });
  };
  $('#mQ').oninput = draw;
  draw();
}

/** 批次範圍內的資產鍵：{ 鍵: true }（範圍＝清單篩選，和 filterAssets 同一套）。 */
function scopeKeys(type, rows, batch) {
  let f = {};
  try { f = JSON.parse(batch['範圍'] || '{}'); } catch (e) { f = {}; }
  const out = {};
  filterAssets(type, rows, f, state.me.email).forEach((r) => { out[assetKey(type, r)] = true; });
  return out;
}

/** 本次批次的盤點狀態標籤。 */
function inventoryChips(result) {
  const st = inventoryState(result);
  if (!st) return '';
  if (st === '退回') return '<span class="chip bad" title="' + esc(result['退回原因'] || '') + '">盤點被退回</span>';
  if (st === '待核可') return '<span class="chip warn" title="' + esc(result['照片不足原因'] || '') + '">已盤・照片不足待核可</span>';
  if (st === '待補照片') return '<span class="chip warn">已勾選・待補照片</span>';
  return '<span class="chip ' + (isAbnormal(result) ? 'warn' : 'ok') + '">已盤 ' + esc(result['結果']) +
    (result['實際數量'] ? ' ' + esc(result['實際數量']) : '') + '</span>' +
    (result['方式'] === INV_SELF ? '<span class="chip">自行盤點</span>' : '');
}

async function viewAsset(view, params) {
  const type = typeFromQr(params[0]);
  const key = params[1];
  const label = ASSET_TYPES[type].label;
  if (!can(state.me.role, 'asset.view')) return viewPublicAsset(view, type, key);
  state.lastAssetKey = params[0] + '/' + key;
  view.innerHTML = '<h1>' + esc(label) + ' ' + esc(key) + '</h1><p class="muted">載入中…</p>';
  const seq = state.viewSeq;
  let data;
  try {
    data = await api('asset.get', { type, key });
  } catch (e) {
    if (seq !== state.viewSeq) return;
    view.innerHTML = '<h1>' + esc(label) + ' ' + esc(key) + '</h1><div class="card"><p>' + esc(e.message) + '</p></div>' +
      '<a class="btn" href="#/assets">回資產清單</a>';
    return;
  }
  if (seq !== state.viewSeq) return;
  rememberUnits(data);
  renderAssetDetail(view, type, data.rows, data.managers, data.items, data.inventory, data.cases);
}

/** 訪客、尚未開通的帳號、User 掃 QR 看到的公開資訊（欄位由 shared/publicView.js 決定）。 */
async function viewPublicAsset(view, type, key) {
  const label = ASSET_TYPES[type].label;
  view.innerHTML = '<h1>' + esc(t(label)) + '</h1><p class="muted">' + t('載入中…') + '</p>';
  const seq = state.viewSeq;
  let data;
  try {
    data = await api('public.get', { type, key });
  } catch (e) {
    if (seq !== state.viewSeq) return;
    view.innerHTML = '<h1>' + esc(t(label)) + '</h1><div class="card"><p>' +
      esc(e.code === 'NOT_FOUND' ? t('找不到這個編號，請確認 QR 貼紙是否正確。') : tMsg(e.message)) + '</p></div>' +
      loginHint() + '<a class="btn" href="#/">' + t('回首頁') + '</a>';
    return;
  }
  if (seq !== state.viewSeq) return;
  const a = data.asset;
  const kv = (k, v) => v && String(v).trim() ? '<tr><th>' + esc(k) + '</th><td>' + v + '</td></tr>' : '';
  const chip = a.lendable ? 'ok' : a.loan === '借出中' ? 'warn' : '';
  view.innerHTML = '<div class="detail-head card"><div class="row"><span class="chip ' + chip + '">' + esc(t(a.loan)) + '</span></div>' +
    '<h1>' + esc(a.name) + '</h1><div class="meta">' + (a.code ? '<span class="code">' + esc(a.code) + '</span> ' : '') + esc(a.spec || '') + '</div></div>' +
    (data.photoId ? '<div class="group" style="padding:10px"><img class="photo-full" id="pubPhoto" alt="' + t('代表照片') + '"></div>' : '') +
    '<div class="group"><table class="kv">' + kv(t('類型'), esc(t(a.label))) + kv(t('編號'), '<strong>' + esc(a.code || t('（未編號）')) + '</strong>') +
    kv(t('規格'), esc(a.spec)) + kv(t('單位'), esc(t(data.unit))) + '</table></div>' +
    (a.lendable ? '<div class="intro">' + icon('info', true) + '<span>' + esc(t('這件設備開放借用，請到「可借設備」申請。')) + ' <a href="#/public">' + t('可借設備') + '</a></span></div>' : '') +
    loginHint() + '<div class="row"><a class="btn" href="#/scan">' + icon('scan', true) + t('再掃一件') + '</a><a class="btn" href="#/">' + t('回首頁') + '</a></div>';
  if (data.photoId) {
    photoSrc(data.photoId, 'public.photo').then((src) => { const img = $('#pubPhoto'); if (img) img.src = src; })
      .catch(() => { const img = $('#pubPhoto'); if (img) img.remove(); });
  }
}

function loginHint() {
  const me = state.me;
  if (!me.loggedIn) return '<p class="meta muted">' + t('管理者請按右上角登入，登入後會直接進入這件的管理頁。') + '</p>';
  if (me.role === ROLE_USER) return '<p class="meta muted">保管人請到「<a href="#/mine">我名下的財產</a>」查看完整資料。</p>';
  return '<p class="meta muted">' + t('您的帳號尚未開通，請聯絡系辦。') + '</p>';
}

/** 在螢幕上顯示這件的 QR（內容與貼紙相同）：手機掃螢幕即可測試，貼紙掉了也能臨時用。 */
async function showQrDialog(type, row) {
  const url = labelUrl(state.config.qrBase, type, qrKey(type, row));
  const dlg = $('#dialog');
  const form = $('#dialogForm');
  form.innerHTML = '<h2>' + esc(assetName(type, row)) + '</h2><div class="qrbox" id="qrBox"><p class="muted">產生中…</p></div>' +
    '<p class="meta center" style="word-break:break-all">' + esc(url) + '</p>' +
    (type === 'CUSTODY' && !row['QR碼'] ? '<p class="meta muted">這筆保管品還沒有 QR 短碼（匯出貼紙時會自動補），這裡暫用保管品鍵。</p>' : '') +
    '<div class="row" style="margin-top:12px;justify-content:flex-end"><button value="cancel">關閉</button></div>';
  dlg.showModal();
  try {
    if (!window.qrcode) await loadScript(QRCODE_URL);
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    $('#qrBox').innerHTML = qr.createSvgTag({ cellSize: 6, margin: 4, scalable: true });
  } catch (e) {
    $('#qrBox').innerHTML = '<p>' + esc(e.message) + '</p>';
  }
}

const QRCODE_URL = 'https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js';

// ----- 掃描 QR（站內相機）-----

const JSQR_URL = 'https://cdnjs.cloudflare.com/ajax/libs/jsQR/1.4.0/jsQR.min.js';
let scanner = null;

function stopScanner() {
  if (!scanner) return;
  scanner.stopped = true;
  if (scanner.stream) scanner.stream.getTracks().forEach((t) => t.stop());
  scanner = null;
}

/** 掃到或輸入的文字 → 資產頁；看不懂回傳 false。 */
function gotoQr(text, manual) {
  const p = parseQrText(text);
  if (!p) {
    toast(t(manual ? '看不懂這個編號' : '這不是本系統的 QR 貼紙'), true);
    return false;
  }
  if (p.type === 'LOAN' || p.type === 'TEMP') {
    state.lookupId = p.key;
    location.hash = (p.type === 'TEMP' ? '#/temp/' : '#/renew/') + encodeURIComponent(p.key);
    return true;
  }
  if (p.type === 'ROOM') { location.hash = '#/room/' + p.key; return true; }
  location.hash = '#/asset/' + ASSET_TYPES[p.type].qr + '/' + encodeURIComponent(p.key);
  return true;
}

function viewScan(view) {
  view.innerHTML = '<h1>' + t('掃描 QR 貼紙') + '</h1>' +
    '<div class="card"><div class="scanbox"><video id="scanVideo" playsinline muted autoplay></video><div class="scanframe"></div></div>' +
    '<p class="meta muted" id="scanMsg" style="margin:8px 0 0">' + t('正在開啟相機…') + '</p></div>' +
    '<div class="card"><h2>' + t('或輸入編號') + '</h2><form id="scanForm" class="row">' +
    '<input id="scanInput" data-scan class="grow1" placeholder="' + esc(t('資產編號、保管品 QR碼、系所編號（CB-001）')) + '" autocomplete="off" autocapitalize="characters">' +
    '<button class="primary" type="submit">' + t('查詢') + '</button></form></div>';
  $('#scanForm').onsubmit = (ev) => { ev.preventDefault(); gotoQr($('#scanInput').value, true); };
  startScanner($('#scanVideo'), $('#scanMsg'));
}

/**
 * 畫面上白框（.scanframe：左右各內縮 20%、上下各內縮 15%）對應到影片原始像素的範圍。
 * 影片用 object-fit: cover 填滿，超出的部分被裁掉，所以先算看得到的範圍再內縮。
 * 只辨識框內的 QR：一張紙上貼很多張貼紙時，才不會掃到旁邊那張。
 */
function scanRegion(video) {
  const vw = video.videoWidth, vh = video.videoHeight;
  const cw = video.clientWidth || vw, ch = video.clientHeight || vh;
  const k = Math.max(cw / vw, ch / vh);
  const visW = cw / k, visH = ch / k;
  const x0 = (vw - visW) / 2, y0 = (vh - visH) / 2;
  // 比白框稍大一點（內縮 15%、10%），貼紙邊緣略超出框也掃得到
  return { x: Math.round(x0 + visW * 0.15), y: Math.round(y0 + visH * 0.10), w: Math.round(visW * 0.70), h: Math.round(visH * 0.80) };
}

/** 開後鏡頭連續辨識：有 BarcodeDetector（Android Chrome）直接用，否則載入 jsQR（iPhone Safari）。只認框內、離中心最近的那一個。 */
async function startScanner(video, msg, onText) {
  stopScanner();
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    msg.textContent = t('這個瀏覽器不支援相機，請用手機相機 App 掃描，或在下方輸入編號。');
    return;
  }
  const s = { stopped: false, stream: null };
  scanner = s;
  try {
    s.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false,
    });
  } catch (e) {
    if (scanner === s) scanner = null;
    msg.textContent = t('無法開啟相機（{0}）。請用手機相機 App 掃描，或在下方輸入編號。', e.name === 'NotAllowedError' ? t('沒有允許使用相機') : e.message);
    return;
  }
  if (s.stopped) { s.stream.getTracks().forEach((t) => t.stop()); return; }
  video.srcObject = s.stream;
  try { await video.play(); } catch (e) { /* 使用者已離開 */ }

  let detect = null;
  if (window.BarcodeDetector) {
    try {
      const formats = await BarcodeDetector.getSupportedFormats();
      if (formats.indexOf('qr_code') !== -1) {
        const d = new BarcodeDetector({ formats: ['qr_code'] });
        detect = async () => {
          if (!video.videoWidth) return '';
          const box = scanRegion(video);
          const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
          let best = null, bestDist = Infinity;
          (await d.detect(video)).forEach((c) => {
            const b = c.boundingBox;
            const x = b.x + b.width / 2, y = b.y + b.height / 2;
            if (x < box.x || x > box.x + box.w || y < box.y || y > box.y + box.h) return;
            const dist = (x - cx) * (x - cx) + (y - cy) * (y - cy);
            if (dist < bestDist) { best = c; bestDist = dist; }
          });
          return best ? best.rawValue : '';
        };
      }
    } catch (e) { detect = null; }
  }
  if (!detect) {
    try { if (!window.jsQR) await loadScript(JSQR_URL); } catch (e) { msg.textContent = t('無法載入掃描元件，請在下方輸入編號。'); return; }
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    detect = async () => {
      if (!video.videoWidth) return '';
      const box = scanRegion(video);
      const scale = Math.min(1, 640 / box.w);
      canvas.width = Math.round(box.w * scale);
      canvas.height = Math.round(box.h * scale);
      ctx.drawImage(video, box.x, box.y, box.w, box.h, 0, 0, canvas.width, canvas.height);
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const r = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
      return r ? r.data : '';
    };
  }
  if (s.stopped) return;
  msg.textContent = t('把要掃的那一張 QR 放在白框中間（同一張紙上有多張貼紙時，只認框內的）。');
  const tick = async () => {
    if (s.stopped) return;
    let text = '';
    try { text = await detect(); } catch (e) { text = ''; }
    if (s.stopped) return;
    if (text) {
      if (parseQrText(text) && onText) {
        // 對話框連續掃描：同一張貼紙 1.5 秒內不重複處理
        if (text !== s.last || Date.now() - s.lastAt > 1500) {
          if (navigator.vibrate) navigator.vibrate(80);
          s.last = text; s.lastAt = Date.now();
          if (!onText(text)) { stopScanner(); return; }
        }
        setTimeout(tick, 300);
        return;
      }
      if (parseQrText(text)) {
        stopScanner();
        if (navigator.vibrate) navigator.vibrate(80);
        gotoQr(text);
        return;
      }
      msg.textContent = t('這不是本系統的 QR 貼紙：{0}', text.slice(0, 60));
    }
    setTimeout(tick, 150);
  };
  tick();
}

// ----- QR 掃描器（USB／藍牙，當鍵盤用）-----
//
// 掃描器把貼紙內容（網址）一個字一個字打進來再按 Enter，所以：
// 1. 頁面上有 data-scan 的輸入格（連續掃描盤點、借還核對、掃描頁）：焦點不在文字欄時（按過按鈕、選單），打的字接回那一格，Enter 送出。
// 2. 沒有 data-scan、焦點也不在文字欄：很快打完（每字間隔很短）再按 Enter 的當作掃描，直接開那件資產或那張單。
// 3. 在搜尋格掃到 QR 網址：按 Enter 時換成編號（資產編號、保管品 QR碼、物品ID、單號），搜尋照常。
// 輸入法要切成英文：注音開著時字會被組字吃掉，這裡沒辦法補救，只在掃描格提示。

const SCAN_KEY_GAP_MS = 60;
const QR_URL_RE = /^https?:\/\/\S*\?[FCILR]\S+$/i;

function isTextField(el) {
  if (!el) return false;
  if (el.tagName === 'TEXTAREA' || el.isContentEditable) return true;
  return el.tagName === 'INPUT' && ['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color'].indexOf(el.type) === -1;
}

function installScannerKeys() {
  let buf = '';
  let first = 0;
  let last = 0;
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    const a = document.activeElement;
    if (e.key === 'Enter' && isTextField(a) && !a.hasAttribute('data-scan') && QR_URL_RE.test(a.value.trim())) {
      const p = parseQrText(a.value);
      if (p) { a.value = p.key; a.dispatchEvent(new Event('input', { bubbles: true })); }
      return;
    }
    if (isTextField(a) || $('#dialog').open) return;
    if (e.key.length !== 1 && e.key !== 'Enter') return;
    const target = Array.from(document.querySelectorAll('input[data-scan]')).find((x) => x.offsetParent !== null && !x.disabled);
    if (target) {
      e.preventDefault();
      target.focus();
      if (e.key !== 'Enter') target.value += e.key;
      else if (target.form) target.form.requestSubmit();
      return;
    }
    const now = Date.now();
    if (e.key === 'Enter') {
      const text = buf;
      const fast = text.length >= 4 && now - last < 200 && (last - first) / (text.length - 1) < SCAN_KEY_GAP_MS;
      buf = '';
      if (fast && parseQrText(text)) { e.preventDefault(); gotoQr(text); }
      return;
    }
    if (now - last > 200) { buf = ''; first = now; }
    buf += e.key;
    last = now;
  }, true);
}

/** 掃描器輸入格（借還核對用）：id 前綴 prefix，Enter 送出；訊息顯示在下方。 */
function scanField(prefix, placeholder, button) {
  return '<form id="' + prefix + 'Hw" class="row" style="margin:6px 0"><input id="' + prefix + 'HwInput" data-scan class="grow1" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="' +
    esc(placeholder) + '"><button type="submit">' + esc(button) + '</button></form><p class="meta" id="' + prefix + 'HwMsg" style="margin:0 0 6px"></p>';
}

/** 接上 scanField：check(text) 回傳 { ok, msg }；成功、失敗有提示音，送出後清空、游標留在原格。 */
function bindScanField(prefix, check) {
  const form = $('#' + prefix + 'Hw');
  if (!form) return;
  const input = $('#' + prefix + 'HwInput');
  input.addEventListener('compositionstart', () => { $('#' + prefix + 'HwMsg').innerHTML = '<span style="color:var(--bad)">✖ 注音輸入法開著：請切成英文再掃</span>'; });
  form.onsubmit = (ev) => {
    ev.preventDefault();
    const text = input.value.trim();
    input.value = '';
    if (!text) return;
    const r = check(text);
    beep(r.ok);
    const msg = $('#' + prefix + 'HwMsg');
    if (msg) msg.innerHTML = r.ok ? '<span style="color:var(--ok)">' + esc(r.msg) + '</span>' : '<span style="color:var(--bad)">✖ ' + esc(r.msg) + '</span>';
    const again = $('#' + prefix + 'HwInput');
    if (again) again.focus();
  };
}

function fmtDate(v) {
  return /^\d{8}$/.test(v || '') ? v.slice(0, 4) + '/' + v.slice(4, 6) + '/' + v.slice(6) : (v || '');
}

function managerLabel(email, managers) {
  if (!email) return '';
  const m = (managers || []).find((x) => x.email === String(email).toLowerCase());
  return m && m.name ? m.name : email;
}

function statusChips(r) {
  const st = assetStatus(r);
  // 在庫且可借合成一個綠色標籤；借出琥珀、停借報廢紅色
  const main = st === '在庫' && isLendable(r) ? '<span class="chip ok">在庫可借</span> '
    : '<span class="chip ' + (st === '在庫' ? '' : st === '借出' ? 'warn' : 'bad') + '">' + esc(st) + '</span> ' +
      (st === '在庫' && r['開放借用'] === '是' ? '<span class="chip">開放借用</span> ' : '');
  return main +
    (isMoved(r) ? '<span class="chip warn">已移位</span> ' : '') +
    (r['來源狀態'] === '待確認' ? '<span class="chip warn">清冊沒有・待確認</span> ' : '');
}

/** 清單上的位置文字：已移位時同時列出清冊位置。 */
function locationText(r) {
  return isMoved(r) ? '目前 ' + r['目前位置'] + '（清冊 ' + (r['存放位置'] || '未填') + '）' : (r['存放位置'] || '');
}

function renderAssetDetail(view, type, rows, managers, pieces, inventory, cases) {
  const main = rows[0];
  const openCases = (cases || []).filter(isCaseOpen);
  const caseHtml = (cases || []).length ? '<div class="card"><h2>異常案件</h2><ul class="list">' + cases.map((c) => caseItemHtml(c, managers, false)).join('') + '</ul></div>' : '';
  const batches = (inventory && inventory.batches) || [];
  const invHtml = batches.map((b) => {
    const r = (inventory.results || {})[b['批次編號']];
    return '<div class="meta">' + esc(b['名稱']) + '：' + (localInvChip(b['批次編號'], b['類型'], b['類型'] === type ? assetKey(type, main) : main['資產編號']) ||
      inventoryChips(r) || '<span class="chip warn">未盤</span>') + '</div>';
  }).join('');
  const serial = displaySerial(main);
  const kv = (k, v) => v && String(v).trim() ? '<tr><th>' + esc(k) + '</th><td>' + v + '</td></tr>' : '';
  const custodian = esc(main['保管人代號']) + ' ' + esc(main['保管人姓名']);
  // 依用途分組（每組一張小表）；沒有值的列不顯示，整組都空就不顯示
  const group = (title, body) => body ? '<div class="group"><h2>' + esc(title) + '</h2><table class="kv">' + body + '</table></div>' : '';
  const keeper = kv('部門', esc(main['部門代號'])) + (main['保管人代號'] ? kv('保管人', custodian) : '') +
    kv('經管人', esc(managerLabel(main['經管人'], managers)));
  const lastInv = type === 'CUSTODY'
    ? kv('最近點數', esc(fmtDate(main['最近盤點日']) + (main['最近盤點數量'] ? ' 實點 ' + main['最近盤點數量'] : '')))
    : kv('最近盤點', esc(fmtDate(main['最近盤點日']) + ' ' + (main['最近盤點結果'] || '')));
  let code;
  let sub;
  let groups;
  if (type === 'FIXED') {
    const linked = (pieces || [])[0];
    code = main['資產編號'];
    sub = main['廠牌規格'];
    groups = group('基本', (main['名稱修正'] ? kv('學校清冊名稱', esc(main['資產名稱'])) : '') + kv('資產編號', esc(main['資產編號'])) +
      (linked ? kv('系所編號', '<a class="code" href="#/asset/I/' + encodeURIComponent(linked['物品ID']) + '">' +
        esc(linked['系所編號'] || linked['物品ID']) + '</a>（系所借用）') : '') +
      kv('廠牌規格', esc(main['廠牌規格'])) + kv(serial.isPurchaseNo ? '請購案號（無產品序號）' : '產品序號', esc(serial.text)) +
      (serial.isPurchaseNo ? '' : kv('請購案號', esc(main['請購案號']))) + kv('配件', esc(main['配件'])) + kv('開放借用', esc(main['開放借用'] || '否'))) +
      group('保管', keeper + locationRows(main, kv)) +
      group('財產', kv('驗收取得日', fmtDate(main['驗收取得日'])) + kv('耐用年數', esc(main['耐用年數'])) +
        kv('保固期限', fmtDate(main['保固期限'])) + kv('取得價值', esc(main['取得價值'])) + kv('研究計劃編號', esc(main['研究計劃編號'])));
  } else if (type === 'ITEM') {
    const link = main['保管品鍵']
      ? '保管品 <a href="#/asset/C/' + encodeURIComponent(main['保管品鍵']) + '">' + esc(main['材料編號'] || main['保管品鍵']) + '</a> ' + esc(main['保管品名稱'] || '')
      : main['資產編號']
        ? '固定資產 <a href="#/asset/F/' + encodeURIComponent(main['資產編號']) + '">' + esc(main['資產編號']) + '</a> ' + esc(main['資產名稱'] || '')
        : '無帳物品（不在學校清冊）';
    code = main['系所編號'] || '未編號';
    sub = main['規格'];
    groups = group('基本', kv('系所編號', '<strong>' + esc(main['系所編號'] || '（未編號）') + '</strong>') + kv('物品ID', esc(main['物品ID'])) +
      kv('規格', esc(main['規格'])) + kv('對應', link)) +
      group('借用設定', kv('開放借用', esc(main['開放借用'] || '否')) + itemPolicyRows(main, kv)) +
      group('保管', keeper + kv('目前位置', esc(main['目前位置'])));
  } else {
    code = main['材料編號'];
    sub = '帳面 ' + main['帳面數量'] + ' ' + (main['單位'] || '');
    groups = group('基本', (main['名稱修正'] ? kv('學校清冊名稱', esc(main['品名規格'])) : '') + kv('材料編號', '<strong>' + esc(main['材料編號']) + '</strong>') +
      kv('帳面數量', esc(main['帳面數量'] + ' ' + (main['單位'] || ''))) + kv('來源最後異動日', fmtDate(main['來源最後異動日'])) +
      kv('開放借用', esc(main['開放借用'] || '否'))) +
      group('保管', keeper + locationRows(main, kv));
  }
  groups += group('盤點', lastInv + (invHtml ? '<tr><th>進行中批次</th><td>' + invHtml + '</td></tr>' : '')) + group('備註', kv('備註', esc(main['備註'])));
  const additions = rows.slice(1).map((r) => '<li><strong>增值 ' + esc(r['增值次數']) + '</strong> ' + esc(r['資產名稱']) +
    '<div class="meta">' + esc(r['廠牌規格']) + '｜' + fmtDate(r['驗收取得日']) + '</div></li>').join('');
  const canPhoto = can(state.me.role, 'photo.upload');
  const act = (id, ic, label, extra) => '<button type="button" id="' + id + '"' + (extra || '') + '>' + icon(ic) + '<span>' + esc(label) + '</span></button>';

  view.innerHTML = '<div class="detail-head card">' +
    '<div class="row spread" style="align-items:flex-start;flex-wrap:nowrap"><div class="row" style="gap:4px">' + statusChips(main) + '</div>' +
    (can(state.me.role, 'asset.edit') ? '<button type="button" id="aEdit" class="small">編輯</button>' : '') + '</div>' +
    '<h1>' + esc(assetName(type, main)) + '</h1>' +
    '<div class="meta">' + (code ? '<span class="code">' + esc(code) + '</span> ' : '') + esc(sub || '') + '</div>' +
    '<div class="actions">' +
    act('aInv', 'check', '盤點', batches.length ? '' : ' disabled title="沒有進行中的盤點批次"') +
    (canPhoto ? act('aPhoto', 'camera', '拍照') : '') +
    act('aQr', 'qr', 'QR') +
    (can(state.me.role, 'case.open') && assetStatus(main) !== '報廢' ? act('aCase', 'alert', openCases.length ? '異常 ' + openCases.length : '登記異常') : '') +
    '</div></div>' +
    groups +
    (additions ? '<div class="group"><h2>增值紀錄</h2><ul class="list">' + additions + '</ul></div>' : '') +
    (type === 'CUSTODY' ? piecesCardHtml(main, pieces || []) : '') + caseHtml +
    menuRows([].concat(
      type === 'FIXED' ? [{ href: '#/fixed/' + encodeURIComponent(main['資產編號']), title: '借用與送修紀錄', sub: '學校借用記錄表', icon: 'swap' }] : [],
      can(state.me.role, 'log.view') ? [{ href: '#/logs/' + encodeURIComponent(assetKey(type, main)), title: '操作紀錄', sub: '這件資產的所有修改', icon: 'history' }] : [])) +
    '<div class="group photos"><button type="button" class="disclose" id="aPhotos" aria-expanded="false" aria-controls="photoPanel">' + icon('camera', true) +
    '<span class="tx">建檔照片</span>' + icon('chev', true) + '</button><div id="photoPanel" hidden><div id="photoBox"><p class="muted">載入中…</p></div>' +
    (canPhoto ? photoButtonsHtml() : '') + '<ul class="list" id="upList"></ul></div></div>' +
    '<p class="meta muted" style="margin:8px 4px">版本 ' + esc(main['版本']) + '｜最後修改 ' + esc(main['修改時間'] || main['建立時間']) + ' ' +
    esc(main['修改者'] || main['建立者']) + (main['最後匯入批次'] ? '｜匯入批次 ' + esc(main['最後匯入批次']) : '') + '</p>';
  // 照片收在最下面，點開才載入
  const photoKey = photoAssetKey(type, main);
  let photosLoaded = false;
  const openPhotos = (open) => {
    $('#photoPanel').hidden = !open;
    $('#aPhotos').setAttribute('aria-expanded', String(open));
    if (open && !photosLoaded) { photosLoaded = true; loadPhotos(type, photoKey); }
  };
  $('#aPhotos').onclick = () => openPhotos($('#photoPanel').hidden);
  if (canPhoto) {
    bindPhotoButtons(type, photoKey);
    $('#aPhoto').onclick = () => { openPhotos(true); $('#pCam').click(); };
  }
  if (type === 'CUSTODY' && $('#pcNew')) $('#pcNew').onclick = () => createPiecesDialog(main, pieces || []);
  $('#aQr').onclick = () => showQrDialog(type, main);
  if (batches.length) $('#aInv').onclick = () => inventoryDialog(type, main, batches, () => viewAsset(view, [ASSET_TYPES[type].qr, assetKey(type, main)]));
  if ($('#aCase')) $('#aCase').onclick = () => openCaseDialog(type, main, {}, () => viewAsset(view, [ASSET_TYPES[type].qr, assetKey(type, main)]));
  const editBtn = $('#aEdit');
  if (editBtn) editBtn.onclick = () => editAsset(type, main, managers, (updated) => {
    rows[0] = updated;
    const cache = state.assets && state.assets[type];
    if (cache) {
      const i = cache.rows.findIndex((r) => importRowKey(type, r) === importRowKey(type, updated));
      if (i >= 0) cache.rows[i] = updated;
    }
    renderAssetDetail(view, type, rows, managers, pieces);
  });
}

/** 清冊的存放位置與實際的目前位置；兩者不同時都列出。 */
function locationRows(row, kv) {
  const now = String(row['目前位置'] || '').trim();
  if (!now || now === row['存放位置']) return kv('存放位置', esc(row['存放位置']));
  return kv('目前位置', '<strong>' + esc(now) + '</strong>') + kv('存放位置（清冊）', esc(row['存放位置']));
}

function managerOptions(managers, selected, extra) {
  return (extra || '') + managers.map((m) => '<option value="' + esc(m.email) + '"' +
    (m.email === String(selected || '').toLowerCase() ? ' selected' : '') + '>' + esc(m.name || m.email) + '</option>').join('');
}

function editAsset(type, row, managers, done) {
  const dlg = $('#dialog');
  const form = $('#dialogForm');
  const isItem = type === 'ITEM';
  form.innerHTML = '<h2>編輯 ' + esc(isItem ? (row['系所編號'] || row['物品ID']) : assetKey(type, row)) + '</h2>' +
    (isItem
      ? '<label for="eCode">系所編號（例 COIC-001；留空＝未編號）</label><input id="eCode" value="' + esc(row['系所編號']) + '">' +
        '<label for="eName">名稱</label><input id="eName" value="' + esc(row['名稱']) + '">' +
        '<label for="eSpec">規格</label><input id="eSpec" value="' + esc(row['規格']) + '">' +
        '<label for="eLoc">目前位置</label><input id="eLoc" value="' + esc(row['目前位置']) + '">' +
        '<label for="eUnit">保管單位（借用申請單的主管簽名格）</label><select id="eUnit">' + policyOptions('保管單位', row, row['保管單位']) + '</select>' +
        '<label for="eAppr">需主管簽核</label><select id="eAppr">' + policyOptions('需主管簽核', row, row['需主管簽核']) + '</select>' +
        '<label for="eLevel">設備等級（損壞遺失時的預設處理方式）</label><select id="eLevel">' + policyOptions('設備等級', row, row['設備等級']) + '</select>'
      : '<p class="meta muted">規格、保管人、存放位置以學校清冊為準，請用匯入更新。清冊名稱有缺字錯字時，填「名稱修正」。</p>' +
        '<label for="eFix">名稱修正（留空＝用清冊名稱）</label><input id="eFix" value="' + esc(row['名稱修正']) + '" placeholder="' + esc(sourceName(type, row)) + '">' +
        '<label for="eLoc">目前位置（實際放的地方；清冊：' + esc(row['存放位置'] || '未填') + '）</label>' +
        '<input id="eLoc" value="' + esc(row['目前位置']) + '" placeholder="和清冊相同就留空">') +
    (type === 'FIXED' ? '<label for="eAcc">配件（借用記錄表表頭用）</label><input id="eAcc" value="' + esc(row['配件']) + '">' : '') +
    '<label for="eOpen">開放借用</label><select id="eOpen">' + ASSET_OPEN_VALUES.map((v) =>
      '<option' + (v === (row['開放借用'] || '否') ? ' selected' : '') + '>' + v + '</option>').join('') + '</select>' +
    '<label for="eMgr">經管人（實際負責保管、借用的管理者）</label><select id="eMgr">' +
    managerOptions(managers, row['經管人'], '<option value="">（未指定）</option>') + '</select>' +
    '<label for="eNote">備註</label><textarea id="eNote" rows="2">' + esc(row['備註']) + '</textarea>' +
    '<label for="eReason">修改原因（必填，會記入紀錄）</label><input id="eReason" required>' +
    '<div class="row" style="margin-top:14px;justify-content:flex-end">' +
    '<button value="cancel" formnovalidate>取消</button><button class="primary" id="eSave" value="save">儲存</button></div>';
  $('#eSave').onclick = async (ev) => {
    ev.preventDefault();
    if (!$('#eReason').value.trim()) { toast('請填寫修改原因', true); return; }
    ev.target.disabled = true;
    try {
      const updated = await api('asset.update', {
        type, rowKey: importRowKey(type, row), version: row['版本'], reason: $('#eReason').value,
        changes: Object.assign(
          { 目前位置: $('#eLoc').value, 開放借用: $('#eOpen').value, 經管人: $('#eMgr').value, 備註: $('#eNote').value },
          isItem ? { 系所編號: $('#eCode').value, 名稱: $('#eName').value, 規格: $('#eSpec').value, 保管單位: $('#eUnit').value, 需主管簽核: $('#eAppr').value, 設備等級: $('#eLevel').value } : { 名稱修正: $('#eFix').value },
          $('#eAcc') ? { 配件: $('#eAcc').value } : {}),
      });
      dlg.close();
      toast('已儲存');
      done(updated);
    } catch (e) {
      ev.target.disabled = false;
      toast(e.message, true);
      if (e.code === 'VERSION_CONFLICT') { dlg.close(); render(); }
    }
  };
  dlg.showModal();
}

// ----- 照片 -----

/** 讀 JPEG 內建的拍攝時間（EXIF DateTimeOriginal，沒有就退回 DateTime）。 */
async function readExifDate(file) {
  try {
    const v = new DataView(await file.slice(0, 256 * 1024).arrayBuffer());
    if (v.getUint16(0) !== 0xFFD8) return '';
    let off = 2;
    while (off + 10 < v.byteLength) {
      const marker = v.getUint16(off);
      const len = v.getUint16(off + 2);
      if (marker === 0xFFE1 && v.getUint32(off + 4) === 0x45786966) return parseTiff(v, off + 10) || '';
      if ((marker & 0xFF00) !== 0xFF00) return '';
      off += 2 + len;
    }
  } catch (e) { /* 讀不到就只記上傳時間 */ }
  return '';
}

function parseTiff(v, start) {
  const le = v.getUint16(start) === 0x4949;
  const u16 = (o) => v.getUint16(start + o, le);
  const u32 = (o) => v.getUint32(start + o, le);
  const ifd = (o) => {
    const tags = {};
    const n = u16(o);
    for (let i = 0; i < n; i++) { const e = o + 2 + i * 12; tags[u16(e)] = { count: u32(e + 4), at: e + 8 }; }
    return tags;
  };
  const ascii = (t) => {
    const o = t.count > 4 ? u32(t.at) : t.at;
    let s = '';
    for (let i = 0; i < t.count - 1; i++) s += String.fromCharCode(v.getUint8(start + o + i));
    return s;
  };
  const ifd0 = ifd(u32(4));
  if (ifd0[0x8769]) { const ex = ifd(u32(ifd0[0x8769].at)); if (ex[0x9003]) return ascii(ex[0x9003]); }
  return ifd0[0x0132] ? ascii(ifd0[0x0132]) : '';
}

/** 壓縮成長邊 1600 像素的 JPEG（依照片方向轉正）。 */
async function compressImage(file, maxEdge = 1600, quality = 0.8) {
  let bmp;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch (e) {
    throw new Error('無法讀取這個檔案（請用一般 JPEG 照片；iPhone 請在設定改為「最相容」）');
  }
  const scale = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale);
  const h = Math.round(bmp.height * scale);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d').drawImage(bmp, 0, 0, w, h);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', quality));
  if (!blob) throw new Error('照片壓縮失敗');
  return blob;
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result).split(',')[1]);
    fr.onerror = () => reject(new Error('讀取照片失敗'));
    fr.readAsDataURL(blob);
  });
}

function photoButtonsHtml() {
  // 新版 Android 相片選擇器沒有相機選項，拍照要另一個加 capture 的按鈕
  return '<div class="row" style="margin-top:10px"><button type="button" class="primary" id="pCamBtn">📷 拍照</button>' +
    '<button type="button" id="pLibBtn">🖼 從相簿選</button></div>' +
    '<input id="pCam" type="file" accept="image/*" capture="environment" hidden>' +
    '<input id="pLib" type="file" accept="image/*" multiple hidden>';
}

function bindPhotoButtons(type, key) {
  $('#pCamBtn').onclick = () => $('#pCam').click();
  $('#pLibBtn').onclick = () => $('#pLib').click();
  const onPick = async (ev) => {
    const files = [...ev.target.files];
    ev.target.value = '';
    for (const f of files) await uploadOne(type, key, f);
    loadPhotos(type, key);
  };
  $('#pCam').onchange = onPick;
  $('#pLib').onchange = onPick;
}

/** 上傳一張：成功才算數；失敗顯示原因與重試按鈕，不會留下紀錄。 */
async function uploadOne(type, key, file) {
  const li = document.createElement('li');
  li.className = 'meta';
  $('#upList').appendChild(li);
  const show = (text, retry) => {
    li.innerHTML = esc(file.name) + '：' + text + (retry ? ' <button type="button">重試</button>' : '');
    if (retry) li.querySelector('button').onclick = async () => { li.remove(); await uploadOne(type, key, file); loadPhotos(type, key); };
  };
  try {
    show('處理中…');
    const takenAt = await readExifDate(file);
    const blob = await compressImage(file);
    show('上傳中…（' + Math.round(blob.size / 1024) + ' KB）');
    const rec = await api('photo.upload', {
      type, key, purpose: '建檔', base64: await blobToBase64(blob), takenAt, originalName: file.name,
    });
    show('✔ 已存為 ' + esc(rec['檔名']) + (rec['拍攝時間'] ? '，拍攝 ' + esc(rec['拍攝時間']) : '，讀不到拍攝時間'));
    const cache = state.assets && state.assets[type];
    if (cache) {
      const k = type + ':' + key;
      cache.photoCounts = cache.photoCounts || {};
      cache.photoCounts[k] = cache.photoCounts[k] || {};
      cache.photoCounts[k]['建檔'] = (cache.photoCounts[k]['建檔'] || 0) + 1;
    }
  } catch (e) {
    show('<span style="color:var(--bad)">✖ ' + esc(e.message) + '（沒有存檔）</span>', e.code !== 'DUPLICATE');
  }
}

const photoCache = {};

async function photoSrc(id, action, thumb) {
  const k = thumb ? id + ':thumb' : id;
  if (!photoCache[k]) {
    photoCache[k] = api(action || 'photo.get', { id, thumb: !!thumb }).then((r) => 'data:' + (r.mime || 'image/jpeg') + ';base64,' + r.base64);
  }
  return photoCache[k];
}

async function loadPhotos(type, key) {
  const box = $('#photoBox');
  if (!box) return;
  let list;
  try {
    list = (await api('photo.list', { type, key })).filter((p) => p['用途'] === '建檔');
  } catch (e) {
    box.innerHTML = '<p>' + esc(e.message) + '</p>';
    return;
  }
  if (!list.length) { box.innerHTML = '<p class="muted">還沒有建檔照片。</p>'; return; }
  box.innerHTML = '<div class="thumbs">' + list.map((p, i) => '<button type="button" class="thumb" data-i="' + i + '">' +
    '<img alt="' + esc(p['檔名']) + '"><span>' + esc((p['拍攝時間'] || p['上傳時間']).slice(0, 10)) + '</span></button>').join('') + '</div>';
  box.querySelectorAll('.thumb').forEach((b) => {
    const p = list[Number(b.dataset.i)];
    photoSrc(p['照片編號']).then((src) => { b.querySelector('img').src = src; }).catch(() => { b.querySelector('span').textContent = '讀取失敗'; });
    b.onclick = () => showPhoto(type, key, p);
  });
}

function showPhoto(type, key, p) {
  const dlg = $('#dialog');
  const form = $('#dialogForm');
  const canVoid = can(state.me.role, 'photo.upload');
  form.innerHTML = '<img class="photo-full" alt="' + esc(p['檔名']) + '">' +
    '<div class="meta">' + esc(p['檔名']) + '｜拍攝 ' + esc(p['拍攝時間'] || '不明') + '｜上傳 ' + esc(p['上傳時間']) + ' ' +
    esc(p['上傳者']) + (p['原始檔名'] ? '｜原檔 ' + esc(p['原始檔名']) : '') + '</div>' +
    (canVoid ? '<label for="vReason">作廢原因（拍錯、模糊等；檔案仍保留在雲端與 NAS）</label><input id="vReason">' : '') +
    '<div class="row" style="margin-top:12px;justify-content:flex-end">' +
    (canVoid ? '<button type="button" id="vGo">作廢這張</button>' : '') + '<button value="cancel">關閉</button></div>';
  photoSrc(p['照片編號']).then((src) => { form.querySelector('img').src = src; });
  if (canVoid) {
    $('#vGo').onclick = async (ev) => {
      if (!$('#vReason').value.trim()) { toast('請填寫作廢原因', true); return; }
      ev.target.disabled = true;
      try {
        await api('photo.void', { id: p['照片編號'], reason: $('#vReason').value });
        dlg.close();
        toast('已作廢');
        const cache = state.assets && state.assets[type];
        const c = cache && cache.photoCounts && cache.photoCounts[type + ':' + key];
        if (c && c['建檔']) c['建檔']--;
        loadPhotos(type, key);
      } catch (e) {
        ev.target.disabled = false;
        toast(e.message, true);
      }
    };
  }
  dlg.showModal();
}

// ----- 資產清單 -----

const LIST_PAGE = 100;

const assetsInflight = {};

async function loadAssets(type, force) {
  state.assets = state.assets || {};
  if (!force && state.assets[type]) return state.assets[type];
  // 預先載入正在抓這一類：等它
  if (!force && assetsInflight[type]) {
    await assetsInflight[type].catch(() => {});
    if (state.assets[type]) return state.assets[type];
  }
  const data = await api('asset.list', { type }, { fresh: !!force });
  state.assets[type] = data;
  rememberUnits(data);
  return data;
}

/** 後端有回傳單位清單時記下來（物品頁、編輯、批次修改、借用單列印用）。 */
function rememberUnits(data) {
  if (!data || !data.units) return;
  state.units = data.units;
  if (data.defaultUnit !== undefined) state.defaultUnit = data.defaultUnit;
}

/** 物品的保管單位、需主管簽核、設備等級（表格列；用預設的標示「預設」）。 */
function itemPolicyRows(row, kv) {
  const p = itemLoanPolicy(row, state.defaultUnit);
  const d = (flag) => flag ? ' <span class="muted">（預設）</span>' : '';
  return kv('保管單位', esc(unitLabel(state.units, p.unit)) + d(p.defaults.unit)) +
    kv('需主管簽核', (p.needApproval ? '是' : '否') + d(p.defaults.approval)) + kv('設備等級', esc(p.level) + d(p.defaults.level));
}

/** 三個借用設定的下拉選單選項；第一個是空白＝用預設（顯示預設值）。 */
function policyOptions(field, row, selected) {
  const blank = Object.assign({}, row || {}, { 保管單位: '', 需主管簽核: '', 設備等級: '' });
  const p = itemLoanPolicy(blank, state.defaultUnit);
  const def = field === '保管單位' ? unitLabel(state.units, p.unit) : field === '需主管簽核' ? (p.needApproval ? '是' : '否') : p.level;
  const opt = (v, label) => '<option value="' + esc(v) + '"' + (v === (selected || '') ? ' selected' : '') + '>' + esc(label) + '</option>';
  const values = field === '保管單位'
    ? (state.units || []).filter((u) => u['狀態'] === UNIT_ACTIVE || u['簡寫'] === selected).map((u) => [u['簡寫'], u['中文名稱'] + ' ' + u['簡寫'] + (u['狀態'] === UNIT_ACTIVE ? '' : '（已停用）')])
    : (field === '需主管簽核' ? YES_NO : ITEM_LEVELS).map((v) => [v, v]);
  return opt('', (row ? '預設：' : '回到預設') + (row ? def : '')) + values.map((v) => opt(v[0], v[1])).join('');
}

async function viewAssets(view) {
  const saved = storeGet('asset.listType');
  const type = ASSET_TYPES[saved] ? saved : 'FIXED';
  state.assetUi = state.assetUi || {};
  const ui = state.assetUi[type] || (state.assetUi[type] = { f: {}, shown: LIST_PAGE, selected: new Set() });
  view.innerHTML = '<div class="row spread"><h1>資產清單</h1><span class="row"><span id="lNewBox"></span>' +
    '<button type="button" id="lReload" title="重新載入" aria-label="重新整理">' + icon('refresh', true) + '</button></span></div>' +
    '<div class="seg" role="group" aria-label="類型">' + Object.keys(ASSET_TYPES).map((t) =>
    '<button type="button" data-type="' + t + '" aria-pressed="' + (t === type) + '">' + ASSET_TYPES[t].label + '</button>').join('') +
    '</div><div id="lBody"><p class="muted">載入中…</p></div>';
  view.querySelectorAll('[data-type]').forEach((b) => {
    b.onclick = () => { storeSet('asset.listType', b.dataset.type); viewAssets(view); };
  });
  $('#lReload').onclick = async () => { await loadAssets(type, true).catch((e) => toast(e.message, true)); viewAssets(view); };
  let data;
  try {
    data = await loadAssets(type);
  } catch (e) {
    $('#lBody').innerHTML = '<div class="card"><p>' + esc(e.message) + '</p></div>';
    return;
  }
  renderAssetList(type, data, ui);
}

function renderAssetList(type, data, ui) {
  const f = ui.f;
  const sel = (id, field, opts, first) => '<select id="' + id + '" data-f="' + field + '">' + first +
    opts.map((o) => '<option value="' + esc(o.value) + '"' + (f[field] === o.value ? ' selected' : '') + '>' +
      esc(o.label) + '</option>').join('') + '</select>';
  const rows = data.rows;
  const mgrOpts = [{ value: 'me', label: '我經管的' }, { value: 'none', label: '未指定經管人' }]
    .concat(data.managers.map((m) => ({ value: m.email, label: '經管人：' + (m.name || m.email) })));
  // 新增系所物品放標題列；保管品的單件到該保管品頁「建立單件」
  $('#lNewBox').innerHTML = type === 'ITEM' && can(state.me.role, 'asset.edit')
    ? '<button type="button" class="primary" id="iNew" title="保管品的單件請到該保管品頁面「建立單件」">＋ 新增</button>' : '';
  $('#lBody').innerHTML = '<div class="searchrow"><label class="field">' + icon('search', true) +
    '<input id="fQ" type="search" placeholder="編號、名稱、規格、序號、位置、保管人" aria-label="搜尋" value="' + esc(f.q || '') + '"></label>' +
    '<button type="button" id="fOpen">' + icon('filter', true) + '篩選<span class="badge" id="fCount" hidden></span></button></div>' +
    '<div class="active-filters" id="fChips"></div>' +
    '<dialog class="sheet" id="fSheet" aria-labelledby="fSheetTitle"><div class="row spread"><h2 id="fSheetTitle">篩選</h2>' +
    '<button type="button" id="fClose" aria-label="關閉">' + icon('x', true) + '</button></div><div class="fgrid">' +
    sel('fMgr', '經管人', mgrOpts, '<option value="">經管人：不限</option>') +
    sel('fStatus', '狀態', distinctValues(rows, '狀態'), '<option value="">狀態：不限</option>') +
    sel('fDept', '部門代號', distinctValues(rows, '部門代號'), '<option value="">部門：不限</option>') +
    sel('fCust', '保管人代號', distinctValues(rows, '保管人代號'), '<option value="">保管人：不限</option>') +
    sel('fLoc', '位置', distinctValues(rows, '位置'), '<option value="">位置（實際）：不限</option>') +
    sel('fPhoto', '建檔照片', [{ value: '有', label: '建檔照片：已拍' }, { value: '缺', label: '建檔照片：未拍' }],
      '<option value="">建檔照片：不限</option>') +
    sel('fOpen', '開放借用', [{ value: '可借', label: '現在可借' }, { value: '是', label: '開放借用：是' }, { value: '否', label: '開放借用：否' }],
      '<option value="">開放借用：不限</option>') +
    sel('fCase', '異常案件', [{ value: '處理中', label: '異常案件：處理中' }], '<option value="">異常案件：不限</option>') +
    (type === 'ITEM' ? sel('fLoan', '借用', [{ value: '借出中', label: '借用：借出中' }, { value: '逾期', label: '借用：逾期未還' }], '<option value="">借用：不限</option>') : '') +
    (data.inventory ? sel('fInv', '盤點', [{ value: '已盤', label: '本次已盤' }, { value: '未盤', label: '本次未盤（範圍內）' }, { value: '自行', label: '自行盤點' },
      { value: '退回', label: '被退回' }, { value: '待補照片', label: '已勾選待補照片' }, { value: '待核可', label: '照片不足待核可' }, { value: '異常', label: '結果異常' }], '<option value="">盤點（' + esc(data.inventory.batch['名稱']) + '）：不限</option>') : '') +
    '<label class="radio"><input type="checkbox" data-c="已移位"' + (f['已移位'] ? ' checked' : '') + '> 只看實際位置和清冊不同</label>' +
    '<label class="radio"><input type="checkbox" data-c="待確認"' + (f['待確認'] ? ' checked' : '') + '> 只看清冊沒有（待確認）</label>' +
    '</div><div class="row spread" style="margin-top:14px"><button type="button" id="fReset">清除全部</button>' +
    '<button type="button" class="primary" id="fDone">看結果</button></div></dialog><div id="lResult"></div>';

  if ($('#iNew')) $('#iNew').onclick = () => createItemDialog(data.managers);
  // 已套用的條件：下拉選單取選項文字，勾選框取標籤文字；點 × 清除
  const drawChips = () => {
    const chips = [];
    document.querySelectorAll('#lBody select[data-f]').forEach((el) => {
      if (el.value) chips.push({ key: el.dataset.f, text: el.options[el.selectedIndex].text, clear: () => { el.value = ''; f[el.dataset.f] = ''; } });
    });
    document.querySelectorAll('#lBody input[data-c]').forEach((el) => {
      if (el.checked) chips.push({ key: el.dataset.c, text: el.parentNode.textContent.trim(), clear: () => { el.checked = false; f[el.dataset.c] = false; } });
    });
    $('#fCount').hidden = !chips.length;
    $('#fCount').textContent = chips.length;
    $('#fChips').innerHTML = chips.map((c, i) => '<button type="button" class="fchip" data-i="' + i + '" aria-label="移除條件 ' + esc(c.text) + '">' +
      esc(c.text) + icon('x', true) + '</button>').join('');
    $('#fChips').querySelectorAll('[data-i]').forEach((b) => { b.onclick = () => { chips[+b.dataset.i].clear(); update(); }; });
  };
  const update = () => { ui.shown = LIST_PAGE; drawChips(); drawAssetResults(type, data, ui); };
  $('#fOpen').onclick = () => $('#fSheet').showModal();
  $('#fDone').onclick = () => $('#fSheet').close();
  $('#fClose').onclick = () => $('#fSheet').close();
  $('#fSheet').addEventListener('click', (ev) => { if (ev.target === $('#fSheet')) $('#fSheet').close(); });
  $('#fReset').onclick = () => {
    Object.keys(f).forEach((k) => { if (k !== 'q') delete f[k]; });
    document.querySelectorAll('#lBody select[data-f]').forEach((el) => { el.value = ''; });
    document.querySelectorAll('#lBody input[data-c]').forEach((el) => { el.checked = false; });
    update();
  };
  drawChips();
  let timer;
  $('#fQ').oninput = () => { f.q = $('#fQ').value; clearTimeout(timer); timer = setTimeout(update, 200); };
  document.querySelectorAll('#lBody select[data-f]').forEach((el) => {
    el.onchange = () => { f[el.dataset.f] = el.value; update(); };
  });
  document.querySelectorAll('#lBody input[data-c]').forEach((el) => {
    el.onchange = () => { f[el.dataset.c] = el.checked; update(); };
  });
  drawAssetResults(type, data, ui);
}

function drawAssetResults(type, data, ui) {
  const inv = { openCases: data.openCases || {}, loans: data.loans || {} };
  if (data.inventory) { inv.results = data.inventory.results; inv.scope = data.invScope || (data.invScope = scopeKeys(type, data.rows, data.inventory.batch)); }
  const list = filterAssets(type, data.rows, ui.f, state.me.email, data.photoCounts, inv);
  if (type === 'ITEM') list.sort((a, b) => compareItemCodes(a['系所編號'], b['系所編號']) || (a['物品ID'] < b['物品ID'] ? -1 : 1));
  const canEdit = can(state.me.role, 'asset.edit');
  const prefix = ASSET_TYPES[type].qr;
  const items = list.slice(0, ui.shown).map((r) => {
    const k = importRowKey(type, r);
    const serial = displaySerial(r);
    const stats = type === 'CUSTODY' && (data.itemStats || {})[r['保管品鍵']];
    const meta = type === 'FIXED'
      ? [assetKey(type, r), locationText(r), r['保管人姓名'] || r['保管人代號'], serial.text && (serial.isPurchaseNo ? '請購 ' : 'S/N ') + serial.text]
      : type === 'ITEM'
        ? [r['規格'], r['材料編號'] || r['資產編號'] || '無帳', r['目前位置'], r['保管人姓名']]
        : [r['材料編號'], r['帳面數量'] + ' ' + (r['單位'] || '') + (stats ? '（單件 ' + stats['件數'] + '，借出 ' + stats['借出'] + '）' : ''),
          r['保管人姓名'] || r['保管人代號'], locationText(r) || r['部門代號']];
    const title = type === 'ITEM'
      ? '<span class="code">' + esc(r['系所編號'] || '未編號') + '</span> ' + esc(r['名稱'])
      : (type === 'FIXED' && r['系所編號'] ? '<span class="code">' + esc(r['系所編號']) + '</span> ' : '') + esc(assetName(type, r));
    const mgr = managerLabel(r['經管人'], data.managers);
    const nPhoto = ((data.photoCounts || {})[type + ':' + assetKey(type, r)] || {})['建檔'] || 0;
    return '<li class="asset-item">' +
      (canEdit ? '<input type="checkbox" data-k="' + esc(k) + '" data-v="' + esc(r['版本']) + '"' + (ui.selected.has(k) ? ' checked' : '') + ' aria-label="勾選">' : '') +
      '<a href="#/asset/' + prefix + '/' + encodeURIComponent(assetKey(type, r)) + '"><span class="kind sm">' + kindIcon(assetKind(type, r)) + '</span><span class="ab">' +
      '<div><strong>' + title + '</strong></div>' +
      '<div class="meta">' + meta.filter(Boolean).map(esc).join('｜') + '</div>' +
      '<div class="row chips">' + statusChips(r) + (mgr ? '<span class="chip">經管：' + esc(mgr) + '</span>' : '') +
      (type === 'ITEM' ? '<span class="chip">' + esc(itemLoanPolicy(r, data.defaultUnit).unit) + (itemLoanPolicy(r, data.defaultUnit).needApproval ? '・主管簽' : '') + '</span>' : '') +
      (nPhoto ? '<span class="chip">建檔照片 ' + nPhoto + '</span>' : '') + (inv.results ? inventoryChips(inv.results[assetKey(type, r)]) : '') +
      (inv.openCases[type + ':' + assetKey(type, r)] ? '<span class="chip bad">異常處理中</span>' : '') +
      (inv.loans[assetKey(type, r)] ? '<span class="chip ' + (inv.loans[assetKey(type, r)].overdue ? 'bad' : 'warn') + '">' + esc(inv.loans[assetKey(type, r)].id) +
        ' 還 ' + esc(inv.loans[assetKey(type, r)].due) + (inv.loans[assetKey(type, r)].overdue ? ' 逾期' : '') + '</span>' : '') + '</div></span></a></li>';
  }).join('');

  $('#lResult').innerHTML = '<div class="row spread meta" style="margin:4px 2px 8px"><span>共 ' + list.length + ' 筆' +
    (canEdit ? '，已勾選 <strong id="selCount">' + ui.selected.size + '</strong> 筆' : '') + '</span>' +
    '<span class="row">' + (canEdit ? '<button type="button" id="selAll">全選篩選結果</button><button type="button" id="selNone">清除勾選</button>' : '') +
    '<button type="button" id="lLabels" title="勾選的；沒勾選就是目前篩選結果">匯出貼紙 Excel</button>' +
    (type === 'FIXED' ? '<button type="button" id="lFixedLabels" title="學校貼紙內容＋QR，A4 標籤紙；勾選的，沒勾選就是目前篩選結果">列印合併貼紙</button>' : '') +
    (type === 'CUSTODY' ? '<button type="button" id="lPieceLabels" title="每件一張、QR 帶流水號（依房間點數用）；勾選的，沒勾選就是目前篩選結果">匯出件貼紙 Excel</button>' : '') + '</span>' +
    '</div><div class="card"><ul class="list">' + (items || '<li class="muted">沒有符合的資料</li>') + '</ul>' +
    (list.length > ui.shown ? '<div class="center" style="margin-top:8px"><button type="button" id="lMore">再顯示 ' +
      Math.min(LIST_PAGE, list.length - ui.shown) + ' 筆（還有 ' + (list.length - ui.shown) + '）</button></div>' : '') + '</div>' +
    (canEdit ? '<div class="batchbar" id="batchBar"' + (ui.selected.size ? '' : ' hidden') + '>' +
      '<select id="bField" aria-label="要改的欄位">' + (type === 'ITEM' ? ['系所編號'] : type === 'FIXED' ? ['建立系所物品'] : []).concat(batchFields(type), ['名稱取代'], type === 'ITEM' ? [ITEM_DELETE_FIELD] : [])
        .map((x) => '<option' + (x === ui.batchField ? ' selected' : '') + '>' + x + '</option>').join('') +
      '</select><span id="bValueBox" class="grow"></span><button class="primary" type="button" id="bGo">套用</button></div>' : '');

  if ($('#lMore')) $('#lMore').onclick = () => { ui.shown += LIST_PAGE; drawAssetResults(type, data, ui); };
  const chosen = () => (ui.selected.size
    ? list.concat(data.rows).filter((r, i, a) => ui.selected.has(importRowKey(type, r)) && a.indexOf(r) === i)
    : list);
  $('#lLabels').onclick = () => exportLabels(type, data, chosen());
  if ($('#lFixedLabels')) $('#lFixedLabels').onclick = () => { state.fixedLabelRows = chosen(); location.hash = '#/fixedlabels'; };
  if ($('#lPieceLabels')) $('#lPieceLabels').onclick = () => exportPieceLabels(chosen());
  if (!canEdit) return;
  const versions = {};
  data.rows.forEach((r) => { versions[importRowKey(type, r)] = r['版本']; });
  const refreshBar = () => {
    $('#selCount').textContent = ui.selected.size;
    $('#batchBar').hidden = !ui.selected.size;
  };
  document.querySelectorAll('#lResult input[data-k]').forEach((cb) => {
    cb.onchange = () => { if (cb.checked) ui.selected.add(cb.dataset.k); else ui.selected.delete(cb.dataset.k); refreshBar(); };
  });
  $('#selAll').onclick = () => { list.forEach((r) => ui.selected.add(importRowKey(type, r))); drawAssetResults(type, data, ui); };
  $('#selNone').onclick = () => { ui.selected.clear(); drawAssetResults(type, data, ui); };
  const fillValues = () => {
    ui.batchField = $('#bField').value;
    if (ui.batchField === '名稱取代') {
      $('#bValueBox').innerHTML = '<input id="bFind" placeholder="找（例：周邊 統）" autocomplete="off">' +
        '<input id="bValue" placeholder="換成（例：周邊系統）" autocomplete="off">';
      return;
    }
    if (ui.batchField === ITEM_DELETE_FIELD) {
      $('#bValueBox').innerHTML = '<input id="bValue" value="建錯" placeholder="原因（例：建錯、重複建立）" autocomplete="off">';
      return;
    }
    if (ui.batchField === '系所編號' || ui.batchField === '建立系所物品') {
      $('#bValueBox').innerHTML = '<input id="bValue" placeholder="前綴，例 COIC、CB（依勾選順序接續編號' +
        (ui.batchField === '建立系所物品' ? '；留空之後再編' : '') + '）" autocomplete="off">';
      return;
    }
    if (ui.batchField === '目前位置') {
      // 從已用過的位置名稱挑，名稱才會一致；空白＝回到清冊位置
      $('#bValueBox').innerHTML = '<input id="bValue" list="bLocs" placeholder="選或輸入位置；空白＝回到清冊位置" autocomplete="off">' +
        '<datalist id="bLocs">' + distinctValues(data.rows, '位置').map((o) => '<option value="' + esc(o.value) + '">').join('') + '</datalist>';
      return;
    }
    if (['保管單位', '需主管簽核', '設備等級'].indexOf(ui.batchField) !== -1) {
      $('#bValueBox').innerHTML = '<select id="bValue" aria-label="改成">' + policyOptions(ui.batchField, null, '') + '</select>';
      return;
    }
    $('#bValueBox').innerHTML = '<select id="bValue" aria-label="改成">' + (ui.batchField === '開放借用'
      ? '<option value="是">是（開放借用）</option><option value="否">否（不外借）</option>'
      : managerOptions(data.managers, '', '<option value="">取消經管人</option>')) + '</select>';
  };
  $('#bField').onchange = fillValues;
  fillValues();
  $('#bGo').onclick = async (ev) => {
    const field = $('#bField').value;
    const value = $('#bValue').value;
    const shown = field === '經管人' ? (value ? managerLabel(value, data.managers) : '（取消）')
      : field === '目前位置' && !value.trim() ? '（回到清冊位置）' : !value && ['保管單位', '需主管簽核', '設備等級'].indexOf(field) !== -1 ? '（回到預設）' : value;
    ev.target.disabled = true;
    if (field === '名稱取代') {
      try {
        const r = await api('asset.replaceName', {
          type, find: $('#bFind').value, replace: value, items: [...ui.selected].map((k) => ({ rowKey: k, version: versions[k] })),
        });
        toast('已修正 ' + r.updated + ' 筆名稱');
        ui.selected.clear();
        await loadAssets(type, true);
      } catch (e) {
        toast(e.message, true);
        if (e.code === 'VERSION_CONFLICT') await loadAssets(type, true).catch(() => {});
      }
      renderAssetList(type, state.assets[type], ui);
      return;
    }
    if (field === '建立系所物品') {
      // 固定資產給學生借（例：Chromebook）：一對一建立系所物品，借還時會同步這件固定資產
      try {
        const rows = await api('item.fromFixed', { prefix: value, codes: [...ui.selected] });
        toast('已建立 ' + rows.length + ' 件系所物品' + (rows[0]['系所編號'] ? '（' + rows[0]['系所編號'] + ' 起）' : ''));
        ui.selected.clear();
        if (state.assets) delete state.assets.ITEM;
        await loadAssets(type, true);
      } catch (e) {
        toast(e.message, true);
      }
      renderAssetList(type, state.assets[type], ui);
      return;
    }
    if (field === ITEM_DELETE_FIELD) {
      await deleteItems([...ui.selected], value, data, ui);
      ev.target.disabled = false;
      return;
    }
    if (field === '系所編號') {
      const keys = [...ui.selected];
      const already = keys.filter((k) => (data.rows.find((r) => r['物品ID'] === k) || {})['系所編號']).length;
      try {
        if (already && !confirm(already + ' 件已經有編號，會改成新的號碼（舊貼紙要重印）。確定？')) throw new Error('已取消');
        const r = await api('item.number', { prefix: value, items: keys.map((k) => ({ rowKey: k, version: versions[k] })) });
        toast('已編號 ' + r.codes[0] + (r.codes.length > 1 ? ' ～ ' + r.codes[r.codes.length - 1] : ''));
        ui.selected.clear();
        await loadAssets(type, true);
      } catch (e) {
        toast(e.message, true);
        if (e.code === 'VERSION_CONFLICT') await loadAssets(type, true).catch(() => {});
      }
      renderAssetList(type, state.assets[type], ui);
      return;
    }
    try {
      const r = await api('asset.assign', {
        type, field, value, items: [...ui.selected].map((k) => ({ rowKey: k, version: versions[k] })),
        reason: '批次修改' + field + '：' + shown,
      });
      toast('已更新 ' + r.updated + ' 筆');
      ui.selected.clear();
      await loadAssets(type, true);
    } catch (e) {
      toast(e.message, true);
      if (e.code === 'VERSION_CONFLICT') await loadAssets(type, true).catch(() => {});
    }
    renderAssetList(type, state.assets[type], ui);
  };
}

const ITEM_DELETE_FIELD = '刪除（建錯的）';

/** 勾選刪除系所物品：先問後端哪些能刪（沒有任何紀錄的），確認後再刪；有紀錄的跳過。 */
async function deleteItems(ids, reason, data, ui) {
  if (!reason.trim()) { toast('請填原因', true); return; }
  let chk;
  try { chk = await api('item.delete', { ids, dryRun: true }); } catch (e) { toast(e.message, true); return; }
  const code = (id) => { const r = data.rows.find((x) => x['物品ID'] === id); return r ? (r['系所編號'] || id) + ' ' + r['名稱'] : id; };
  const dlg = $('#dialog');
  const form = $('#dialogForm');
  form.innerHTML = '<h2>刪除系所物品</h2>' +
    (chk.ok.length ? '<p>可以刪除 <strong>' + chk.ok.length + '</strong> 件（沒有借用、盤點、異常、臨時借用紀錄）。建檔照片一起刪除（雲端檔案移到垃圾桶）。刪掉的編號不會再發，<strong>已印的貼紙請撕掉</strong>。</p>' +
      '<details><summary>要刪除的</summary><ul class="list">' + chk.ok.map((id) => '<li>' + esc(code(id)) + '</li>').join('') + '</ul></details>' :
      '<p>勾選的物品都有紀錄，不能刪除。</p>') +
    (chk.blocked.length ? '<p class="meta" style="margin-top:8px">跳過 ' + chk.blocked.length + ' 件（有紀錄的請改「開放借用：否」，或遺失、損壞走異常案件報廢）：</p><ul class="list">' +
      chk.blocked.map((b) => '<li><div>' + esc((b.code || b.id) + ' ' + (b.name || '')) + '</div><div class="meta">' + esc(b.reasons.join('、')) + '</div></li>').join('') + '</ul>' : '') +
    '<div class="row" style="margin-top:14px;justify-content:flex-end"><button value="cancel" formnovalidate>取消</button>' +
    (chk.ok.length ? '<button type="button" class="danger" id="idGo">刪除 ' + chk.ok.length + ' 件</button>' : '') + '</div>';
  dlg.showModal();
  if (!$('#idGo')) return;
  $('#idGo').onclick = async (ev) => {
    ev.target.disabled = true;
    try {
      const r = await api('item.delete', { ids: chk.ok, reason });
      dlg.close();
      toast('已刪除 ' + r.deleted.length + ' 件' + (r.blocked.length ? '，跳過 ' + r.blocked.length + ' 件' : ''));
      r.ok.forEach((id) => ui.selected.delete(id));
      await loadAssets('ITEM', true);
      renderAssetList('ITEM', state.assets.ITEM, ui);
    } catch (e) { ev.target.disabled = false; toast(e.message, true); }
  };
}

// ----- 盤點的本機草稿與上傳佇列 -----
//
// 手機或電腦隨時可能關機、斷線，所以：
// 1. 每拍一張就存進這台裝置（IndexedDB 的 drafts），關機重開打開同一件可以接著拍。
// 2. 按「送出」時先把整筆（照片＋結果）存進 queue，存好才關閉畫面；之後在背景依序上傳。
// 3. 每筆有送出編號，後端收過同一個編號只存一次：上傳成功但回覆沒收到就關機，重送也不會重複。
// 4. 網路斷線、逾時、系統忙碌：自動重試（間隔漸長）；登入過期：暫停，重新登入後繼續。
//    資料有問題（批次作廢、找不到資產…）：標「失敗」，留在裝置上，可重試、下載照片或手動刪除，不會自動刪。
// 5. 後端確認收到後才從裝置刪除；在那之前畫面一律顯示「待上傳」，不算已盤。

const INV_DB = 'asset-inventory';
let invDbPromise = null;

function invDb() {
  if (!invDbPromise) {
    invDbPromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) { reject(new Error('這個瀏覽器不能在本機存資料')); return; }
      // 版本 2：加照片匣（tray，電腦補照片工作台匯入的照片）與工作台配對（work）
      const req = indexedDB.open(INV_DB, 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('drafts')) db.createObjectStore('drafts', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('queue')) db.createObjectStore('queue', { keyPath: 'submitId' });
        if (!db.objectStoreNames.contains('tray')) db.createObjectStore('tray', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('work')) db.createObjectStore('work', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('無法開啟本機資料庫'));
      req.onblocked = () => reject(new Error('本機資料庫被其他分頁佔用，請關掉其他分頁'));
    }).catch((e) => { invDbPromise = null; throw e; });
    // 請瀏覽器不要在空間不足時自動清掉（不保證，但能降低機會）
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* 不支援就算了 */ }
  }
  return invDbPromise;
}

/** 一個交易做完（complete）才算存好；ops(stores) 在交易內執行。 */
async function invTx(names, mode, ops) {
  const db = await invDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(names, mode);
    const stores = {};
    names.forEach((n) => { stores[n] = tx.objectStore(n); });
    let out;
    try { out = ops(stores); } catch (e) { reject(e); return; }
    tx.oncomplete = () => resolve(out instanceof IDBRequest ? out.result : out);
    tx.onerror = () => reject(tx.error || new Error('本機存檔失敗'));
    tx.onabort = () => reject(tx.error || new Error('本機存檔失敗（空間可能不足）'));
  });
}

const invGet = (store, id) => invTx([store], 'readonly', (s) => s[store].get(id));
const invAll = (store) => invTx([store], 'readonly', (s) => s[store].getAll());
const invPut = (store, obj) => invTx([store], 'readwrite', (s) => { s[store].put(obj); });
const invDel = (store, id) => invTx([store], 'readwrite', (s) => { s[store].delete(id); });

/** 上傳成功：照片匣裡這次送出用到的照片刪掉（已在系統裡）。 */
async function trayUploaded(submitId) {
  const used = (await invAll('tray')).filter((p) => p.submitId === submitId);
  if (!used.length) return;
  await invTx(['tray'], 'readwrite', (st) => { used.forEach((p) => st.tray.delete(p.id)); });
  if (window.wbOnUploaded) window.wbOnUploaded(used.map((p) => p.id));
}

function newSubmitId() {
  const r = window.crypto && crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
  return 'S' + r.replace(/[^A-Za-z0-9-]/g, '');
}

function localTimeText(d) {
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

const invQueue = { items: [], drafts: [], running: false, timer: null, loaded: false, onChange: [] };

/** 重試的錯誤：網路、逾時、忙碌、系統暫時錯誤。其他（資料有問題）停下來等人處理。 */
const QUEUE_RETRY_CODES = new Set(['NETWORK', 'TIMEOUT', 'LOCK_TIMEOUT', 'INTERNAL']);
const QUEUE_MAX_AUTO_TRIES = 8;
const QUEUE_GROUP_MAX = 5;
const QUEUE_GROUP_BYTES = 6 * 1024 * 1024; // base64 後約 8 MB

async function queueLoad() {
  try {
    invQueue.items = (await invAll('queue')).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    invQueue.drafts = await invAll('drafts');
  } catch (e) {
    invQueue.items = invQueue.items || [];
  }
  invQueue.loaded = true;
  queueChanged();
}

function queueChanged() {
  renderQueueBadge();
  // 回呼回傳 false 就移除；回呼裡新加的（重畫頁面時）要保留
  const fns = invQueue.onChange;
  invQueue.onChange = [];
  const keep = fns.filter((fn) => fn() !== false);
  invQueue.onChange = keep.concat(invQueue.onChange);
}

/** 這台裝置上，目前帳號這件在這批次的待上傳狀態：''、'待上傳'、'上傳中'、'失敗'。 */
function localInvState(batchId, type, key) {
  const it = invQueue.items.find((q) => q.owner === state.me.email && q.payload.batchId === batchId && q.payload.type === type && q.payload.key === key);
  return it ? it.status : '';
}

function localInvChip(batchId, type, key) {
  const st = localInvState(batchId, type, key);
  if (!st) return '';
  return '<span class="chip ' + (st === '失敗' ? 'bad' : 'warn') + '">' + (st === '失敗' ? '上傳失敗・存在本機' : '已存本機・' + st) + '</span>';
}

function myQueueItems() {
  return invQueue.items.filter((q) => q.owner === state.me.email);
}

function queueKick(delay) {
  clearTimeout(invQueue.timer);
  invQueue.timer = setTimeout(queueRun, delay || 0);
}

async function queueRun() {
  if (invQueue.running) return;
  if (!invQueue.loaded) await queueLoad();
  if (!state.me || !state.me.loggedIn || !navigator.onLine) return;
  invQueue.running = true;
  const doneTypes = new Set();
  try {
    for (;;) {
      const now = Date.now();
      // 一次最多 5 件、照片合計約 8 MB：省下每件各自連線與排隊的時間
      const ready = myQueueItems().filter((q) => q.status !== '失敗' && (!q.retryAt || q.retryAt <= now));
      if (!ready.length) break;
      const group = [];
      let bytes = 0;
      for (const q of ready) {
        const size = q.photos.reduce((n, p) => n + (p.blob ? p.blob.size : 0), 0);
        if (group.length && (group.length >= QUEUE_GROUP_MAX || bytes + size > QUEUE_GROUP_BYTES)) break;
        group.push(q);
        bytes += size;
      }
      group.forEach((q) => { q.status = '上傳中'; });
      queueChanged();
      let results;
      let stop = false;
      try {
        const items = [];
        for (const q of group) {
          const photos = [];
          for (const p of q.photos) photos.push({ slot: p.slot, base64: await blobToBase64(p.blob), takenAt: p.takenAt, originalName: p.originalName });
          items.push(Object.assign({}, q.payload, { submitId: q.submitId, at: q.at, photos }));
        }
        results = (await api('inventory.submitMany', { items }, { timeout: 240000, quiet: true })).results;
      } catch (e) {
        // 整個請求失敗（斷線、逾時…）：這幾件都照錯誤處理
        results = group.map(() => ({ ok: false, error: { code: e.code, message: e.message } }));
      }
      for (let i = 0; i < group.length; i++) {
        const q = group[i];
        const res = results[i] || { ok: false, error: { code: 'INTERNAL', message: '系統沒有回覆這一件' } };
        if (res.ok) {
          await invDel('queue', q.submitId);
          invQueue.items = invQueue.items.filter((x) => x !== q);
          await trayUploaded(q.submitId).catch(() => {});
          doneTypes.add(q.payload.type);
          if (res.data.linkedBatch) doneTypes.add('FIXED');
          if (res.data.result && res.data.result['狀態'] === RESULT_PENDING) toast(q.label + '：已上傳，照片不足待 Super 核可');
          continue;
        }
        const code = res.error.code;
        q.tries = (q.tries || 0) + 1;
        q.error = res.error.message || ERROR_MESSAGES.INTERNAL;
        q.errorAt = localTimeText(new Date());
        if (code === 'UNAUTHENTICATED') {
          q.status = '待上傳';
          q.error = '登入過期，重新登入後會繼續上傳';
          stop = true;
        } else if (QUEUE_RETRY_CODES.has(code) && q.tries < QUEUE_MAX_AUTO_TRIES) {
          q.status = '待上傳';
          q.retryAt = Date.now() + Math.min(120000, 5000 * Math.pow(2, q.tries - 1));
          if (code === 'NETWORK') stop = true;
        } else {
          q.status = '失敗';
          toast(q.label + ' 上傳失敗：' + q.error + '（資料仍在這台裝置）', true);
        }
        try { await invPut('queue', q); } catch (err) { /* 記狀態失敗不影響資料本身 */ }
      }
      queueChanged();
      if (stop) break;
    }
  } finally {
    invQueue.running = false;
    // 上傳完的類型：清單資料下次重新抓（不在每件之後抓，避免連續盤點時一直重抓 4000 筆）
    if (doneTypes.size && !myQueueItems().some((q) => q.status !== '失敗')) {
      doneTypes.forEach((t) => { if (state.assets) delete state.assets[t]; });
      clearViewCache();
    }
    queueChanged();
    const waiting = myQueueItems().filter((q) => q.status === '待上傳' && q.retryAt);
    if (waiting.length) queueKick(Math.max(1000, Math.min(...waiting.map((q) => q.retryAt)) - Date.now()));
  }
}

window.addEventListener('online', () => queueKick(500));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') queueKick(500); });
window.addEventListener('beforeunload', (ev) => {
  if (myQueueItems().some((q) => q.status !== '失敗')) { ev.preventDefault(); ev.returnValue = ''; }
});

function renderQueueBadge() {
  let el = $('#invQueueBadge');
  if (!el) {
    el = document.createElement('button');
    el.type = 'button';
    el.id = 'invQueueBadge';
    el.className = 'queuebadge';
    el.onclick = showQueueDialog;
    document.body.appendChild(el);
  }
  const mine = state.me && state.me.loggedIn ? myQueueItems() : [];
  const failed = mine.filter((q) => q.status === '失敗').length;
  const pending = mine.length - failed;
  const drafts = state.me && state.me.loggedIn ? invQueue.drafts.filter((d) => d.owner === state.me.email).length : 0;
  const others = invQueue.items.length - mine.length;
  if (!mine.length && !drafts && !others) { el.hidden = true; return; }
  el.hidden = false;
  el.classList.toggle('bad', failed > 0);
  el.textContent = failed ? '⚠ 上傳失敗 ' + failed + (pending ? '・待上傳 ' + pending : '')
    : pending ? (mine.some((q) => q.status === '上傳中') ? '⬆ 上傳中 ' : '⬆ 待上傳 ') + pending + (navigator.onLine ? '' : '（離線）')
      : drafts ? '📝 未送出 ' + drafts : '其他帳號待上傳 ' + others;
}

/** 待上傳清單：狀態、錯誤、重試、下載照片、刪除；未送出的草稿。 */
function showQueueDialog() {
  const dlg = $('#dialog');
  const form = $('#dialogForm');
  const mine = myQueueItems();
  const others = invQueue.items.length - mine.length;
  const drafts = invQueue.drafts.filter((d) => d.owner === state.me.email);
  const li = (q) => '<li><strong>' + esc(q.label) + '</strong><div class="meta">' + esc(q.batchName || q.payload.batchId) + '｜盤點時間 ' + esc(q.at) +
    '｜照片 ' + q.photos.length + '｜結果 ' + esc(q.payload.result) + '</div>' +
    '<div class="row chips"><span class="chip ' + (q.status === '失敗' ? 'bad' : 'warn') + '">' + esc(q.status) + '</span>' +
    (q.error ? '<span class="meta">' + esc(q.error) + (q.errorAt ? '（' + esc(q.errorAt) + '）' : '') + '</span>' : '') + '</div>' +
    '<div class="row" style="margin-top:6px"><button type="button" class="small" data-retry="' + esc(q.submitId) + '">重試</button>' +
    '<button type="button" class="small" data-save="' + esc(q.submitId) + '">下載照片</button>' +
    '<button type="button" class="small" data-drop="' + esc(q.submitId) + '">刪除</button></div></li>';
  const dli = (d) => '<li><strong>' + esc(d.label || d.key) + '</strong><div class="meta">已拍 ' + Object.keys(d.photos || {}).length + ' 張｜' + esc(d.savedAt || '') + '</div>' +
    '<div class="row" style="margin-top:6px"><a class="btn small primary" data-open="' + esc(d.id) + '" href="#/asset/' + ASSET_TYPES[d.type].qr + '/' + encodeURIComponent(d.key) + '">打開繼續</a>' +
    '<button type="button" class="small" data-ddrop="' + esc(d.id) + '">放棄</button></div></li>';
  form.innerHTML = '<h2>這台裝置上的盤點資料</h2>' +
    '<p class="meta muted">已送出的盤點先存在這台裝置，再自動上傳；上傳成功才會從這裡消失。上傳完成前請不要清除瀏覽器資料。' +
    (navigator.onLine ? '' : '<br><strong>目前離線</strong>，有網路後會自動上傳。') + '</p>' +
    '<h3>待上傳（' + mine.length + '）</h3><ul class="list">' + (mine.map(li).join('') || '<li class="muted">沒有</li>') + '</ul>' +
    (drafts.length ? '<h3>拍到一半、還沒送出（' + drafts.length + '）</h3><ul class="list">' + drafts.map(dli).join('') + '</ul>' : '') +
    (others ? '<p class="meta">另有 ' + others + ' 筆是其他帳號在這台裝置盤的，要用那個帳號登入才會上傳。</p>' : '') +
    '<div class="row" style="margin-top:12px;justify-content:flex-end">' + (mine.length ? '<button type="button" id="qAll">全部重試</button>' : '') + '<button value="cancel">關閉</button></div>';
  dlg.showModal();
  const retry = (q) => { q.status = '待上傳'; q.retryAt = 0; q.tries = 0; q.error = ''; };
  if ($('#qAll')) $('#qAll').onclick = async () => { for (const q of mine) { retry(q); await invPut('queue', q).catch(() => {}); } dlg.close(); queueKick(); };
  form.querySelectorAll('[data-retry]').forEach((b) => {
    b.onclick = async () => { const q = mine.find((x) => x.submitId === b.dataset.retry); retry(q); await invPut('queue', q).catch(() => {}); dlg.close(); queueKick(); };
  });
  form.querySelectorAll('[data-save]').forEach((b) => {
    b.onclick = () => {
      const q = mine.find((x) => x.submitId === b.dataset.save);
      q.photos.forEach((p, i) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(p.blob);
        a.download = '盤點_' + q.payload.key + '_' + q.at.replace(/\D/g, '') + '_' + (i + 1) + '.jpg';
        document.body.appendChild(a); a.click(); a.remove();
      });
    };
  });
  form.querySelectorAll('[data-drop]').forEach((b) => {
    b.onclick = async () => {
      const q = mine.find((x) => x.submitId === b.dataset.drop);
      if (!confirm('刪除「' + q.label + '」這筆盤點？\n照片與結果會從這台裝置刪掉，系統裡不會有這筆（要重新盤）。')) return;
      await invDel('queue', q.submitId);
      invQueue.items = invQueue.items.filter((x) => x !== q);
      queueChanged();
      showQueueDialog();
    };
  });
  form.querySelectorAll('[data-open]').forEach((a) => { a.onclick = () => dlg.close(); });
  form.querySelectorAll('[data-ddrop]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm('放棄這件已拍的照片？')) return;
      await invDel('drafts', b.dataset.ddrop);
      invQueue.drafts = invQueue.drafts.filter((d) => d.id !== b.dataset.ddrop);
      queueChanged();
      showQueueDialog();
    };
  });
}

// ----- 盤點 -----

const DEFAULT_BATCH_NAMES = { FIXED: '年度固定資產盤點', CUSTODY: '保管品點數', ITEM: '系所物品盤點' };

async function viewInventory(view) {
  view.innerHTML = '<h1>盤點</h1><p class="muted">載入中…</p>';
  let data;
  try {
    data = await apiView('inventory.batches', {}, () => viewInventory(view));
  } catch (e) {
    view.innerHTML = '<h1>盤點</h1><div class="card"><p>' + esc(e.message) + '</p></div>';
    return;
  }
  const active = data.batches.filter(isBatchActive);
  const voided = data.batches.filter(isBatchVoid);
  const closed = data.batches.filter((b) => !isBatchActive(b) && !isBatchVoid(b));
  const isSuper = can(state.me.role, 'inventory.approve');
  const item = (b) => '<li><a href="#/inventory/' + encodeURIComponent(b['批次編號']) + '"><strong>' + esc(b['名稱']) + '</strong>' +
    (b.pendingCount ? ' <span class="chip warn">待核可 ' + b.pendingCount + '</span>' : '') +
    '<div class="meta">' + esc(ASSET_TYPES[b['類型']].label) + '｜範圍 ' + esc(b['範圍說明']) + '｜' + fmtDate(b['開始日']) +
    (b['截止日'] ? ' ～ ' + fmtDate(b['截止日']) : '') + '｜' + esc(b['批次編號']) + (b['作廢原因'] ? '｜作廢：' + esc(b['作廢原因']) : '') + '</div></a></li>';
  const pendingTotal = data.batches.filter((b) => !isBatchVoid(b)).reduce((n, b) => n + (b.pendingCount || 0), 0);
  const photoOn = invPhotoOn();
  view.innerHTML = '<h1>盤點</h1><div class="row" style="margin-bottom:10px"><button type="button" class="primary" id="bNew">＋ 建立批次</button>' +
    '<a class="btn" href="#/scan">掃描 QR</a></div>' +
    (isSuper && pendingTotal ? '<div class="card"><strong>照片不足、待你核可的有 ' + pendingTotal + ' 件</strong><div class="meta">進批次頁的「待核可」區處理。</div></div>' : '') +
    '<div class="card"><div class="row spread"><div><strong>保管品、系所物品盤點：' + (photoOn ? '要拍照' : '不用拍照') + '</strong>' +
      '<div class="meta">固定資產（含連結固定資產的系所物品）一律三張，可先掃描勾選、照片之後補。</div></div>' +
      (can(state.me.role, 'system.manage') ? '<button type="button" class="small" id="invPhotoBtn">改成' + (photoOn ? '不用拍照' : '要拍照') + '</button>' : '') + '</div></div>' +
    '<div class="card"><h2>進行中</h2><ul class="list">' + (active.map(item).join('') || '<li class="muted">沒有進行中的批次。建立批次後，資產頁的「盤點」才會開啟。</li>') + '</ul></div>' +
    (closed.length ? '<details><summary>已結束（' + closed.length + '）</summary><div class="card"><ul class="list">' + closed.map(item).join('') + '</ul></div></details>' : '') +
    (voided.length ? '<details><summary>已作廢・不算正式盤點（' + voided.length + '）</summary><div class="card"><p class="meta muted">測試或建錯的批次。結果與照片保留當紀錄，不列入盤點資料表與最近盤點；Super 可還原或永久刪除。</p><ul class="list">' + voided.map(item).join('') + '</ul></div></details>' : '');
  $('#bNew').onclick = () => createBatchDialog(data.managers);
  if ($('#invPhotoBtn')) $('#invPhotoBtn').onclick = async (ev) => {
    const on = !photoOn;
    if (!confirm(on ? '保管品、系所物品盤點改成要拍照（至少一張全貌；不足要填原因送 Super 核可）？' : '保管品、系所物品盤點改成不用拍照（照片選填，勾選或掃描就算已盤）？\n固定資產照舊要三張。')) return;
    ev.target.disabled = true;
    try {
      await api('inventory.setPhoto', { on });
      state.me.invPhoto = on;
      toast(on ? '已改成要拍照' : '已改成不用拍照');
      state.viewSeq++;
      viewInventory(view);
    } catch (e) { ev.target.disabled = false; toast(e.message, true); }
  };
}

/** 設定「盤點照片」：保管品、系所物品要不要拍照。後端還沒回這個欄位（舊版）時當作要拍。 */
function invPhotoOn() {
  return state.me.invPhoto !== false;
}

function createBatchDialog(managers) {
  const dlg = $('#dialog');
  const form = $('#dialogForm');
  const year = new Date().getFullYear();
  form.innerHTML = '<h2>建立盤點批次</h2>' +
    '<label for="bType">類型</label><select id="bType">' + Object.keys(ASSET_TYPES).map((t) => '<option value="' + t + '">' + ASSET_TYPES[t].label + '</option>').join('') + '</select>' +
    '<label for="bName">名稱</label><input id="bName" value="' + year + ' ' + DEFAULT_BATCH_NAMES.FIXED + '">' +
    '<p class="meta muted">範圍：留空＝全部。範圍只影響「應盤幾件、未盤清單」，範圍外的資產也能盤。</p>' +
    '<div id="bScope"><p class="meta muted">載入選項…</p></div>' +
    '<label for="bEnd">截止日（提醒用，不會自動結束）</label><input id="bEnd" type="date">' +
    '<div class="row" style="margin-top:14px;justify-content:flex-end"><button value="cancel" formnovalidate>取消</button>' +
    '<button type="button" class="primary" id="bCreate">建立</button></div>';
  dlg.showModal();
  const fillScope = async () => {
    const type = $('#bType').value;
    if (!$('#bName').value || Object.values(DEFAULT_BATCH_NAMES).some((n) => $('#bName').value.endsWith(n))) $('#bName').value = year + ' ' + DEFAULT_BATCH_NAMES[type];
    $('#bScope').innerHTML = '<p class="meta muted">載入選項…</p>';
    let data;
    try { data = await loadAssets(type); } catch (e) { $('#bScope').innerHTML = '<p>' + esc(e.message) + '</p>'; return; }
    const opt = (id, field, label, opts) => '<label for="' + id + '">' + label + '</label><select id="' + id + '" data-s="' + field + '"><option value="">不限</option>' +
      opts.map((o) => '<option value="' + esc(o.value) + '">' + esc(o.label) + '</option>').join('') + '</select>';
    $('#bScope').innerHTML = opt('sDept', '部門代號', '部門', distinctValues(data.rows, '部門代號')) +
      opt('sCust', '保管人代號', '保管人', distinctValues(data.rows, '保管人代號')) +
      opt('sMgr', '經管人', '經管人', [{ value: 'me', label: '我經管的' }].concat(managers.map((m) => ({ value: m.email, label: m.name || m.email })))) +
      opt('sLoc', '位置', '實際位置', distinctValues(data.rows, '位置'));
  };
  $('#bType').onchange = fillScope;
  fillScope();
  $('#bCreate').onclick = async (ev) => {
    const scope = {};
    form.querySelectorAll('[data-s]').forEach((el) => { if (el.value) scope[el.dataset.s] = el.value; });
    ev.target.disabled = true;
    try {
      const b = await api('inventory.createBatch', { type: $('#bType').value, name: $('#bName').value, scope, endDate: $('#bEnd').value });
      dlg.close();
      toast('已建立 ' + b['批次編號']);
      if (state.assets) delete state.assets[b['類型']];
      location.hash = '#/inventory/' + encodeURIComponent(b['批次編號']);
    } catch (e) {
      ev.target.disabled = false;
      toast(e.message, true);
    }
  };
}

async function viewBatch(view, params) {
  const id = params[0];
  view.innerHTML = '<h1>盤點批次</h1><p class="muted">載入中…</p>';
  const seq = state.viewSeq;
  let data, assets;
  try {
    data = await api('inventory.batch', { id });
    assets = await loadAssets(data.batch['類型']);
  } catch (e) {
    view.innerHTML = '<h1>盤點批次</h1><div class="card"><p>' + esc(e.message) + '</p></div><a class="btn" href="#/inventory">回盤點</a>';
    return;
  }
  if (seq !== state.viewSeq) return;
  const b = data.batch;
  const type = b['類型'];
  const prefix = ASSET_TYPES[type].qr;
  const active = isBatchActive(b);
  const voided = isBatchVoid(b);
  const isSuper = can(state.me.role, 'inventory.approve');
  const byKey = {};
  assets.rows.forEach((r) => { byKey[assetKey(type, r)] = r; });
  const scope = scopeKeys(type, assets.rows, b);
  const latest = latestResults(data.results, id);
  const st = batchStats(Object.keys(scope), latest);
  const queued = st.missing.filter((k) => localInvState(id, type, k));
  const missing = st.missing.filter((k) => !localInvState(id, type, k));
  const pct = st.total ? Math.round(st.done / st.total * 100) : 0;
  const name = (k) => { const r = byKey[k]; return r ? assetName(type, r) : '（清單沒有）'; };
  const link = (k, text) => '<a href="#/asset/' + prefix + '/' + encodeURIComponent(k) + '">' + text + '</a>';
  const code = (k) => { const r = byKey[k]; return type === 'CUSTODY' && r ? r['材料編號'] : type === 'ITEM' && r ? (r['系所編號'] || k) : k; };
  const where = (k) => byKey[k] ? '｜' + esc(currentLocation(byKey[k]) || '位置未填') + (byKey[k]['保管人姓名'] ? '｜' + esc(byKey[k]['保管人姓名']) : '') : '';
  const canMark = active && !voided;
  // 不用拍照的類型（設定「盤點照片」不要）：勾選直接算已盤；連結固定資產的系所物品仍記待補照片
  const noPhoto = type !== 'FIXED' && !requiredPhotoCount(type, {}, invPhotoOn());
  const missLi = (k) => '<li>' + (canMark && byKey[k] && !localInvState(id, type, k) ? '<label class="radio" style="float:right"><input type="checkbox" data-pick="' + esc(k) + '"> 勾選</label>' : '') +
    link(k, '<strong>' + esc(name(k)) + '</strong>') + '<div class="meta">' + esc(code(k)) + where(k) +
    (inventoryState(latest[k]) === '退回' ? '｜<span class="chip bad">被退回：' + esc(latest[k]['退回原因']) + '</span>' : '') + '</div>' +
    (localInvState(id, type, k) ? '<div class="row chips">' + localInvChip(id, type, k) + '</div>'
      : active && byKey[k] ? '<div class="row"><button type="button" class="small primary" data-inv="' + esc(k) + '">盤點</button></div>' : '') + '</li>';
  const needLi = (k) => {
    const r = latest[k];
    return '<li>' + link(k, '<strong>' + esc(name(k)) + '</strong>') + '<div class="meta">' + esc(code(k)) + where(k) + '｜' + esc(r['盤點時間']) + '｜' +
      esc(managerLabel(r['盤點人'], data.managers) || r['盤點人']) + '</div><div class="row chips"><span class="chip warn">待補照片・' + esc(r['結果']) + '</span>' +
      (localInvState(id, type, k) ? localInvChip(id, type, k) : active && byKey[k] ? '<button type="button" class="small primary" data-fill="' + esc(k) + '">補照片</button>' +
        '<button type="button" class="small" data-reject="' + esc(r['結果編號']) + '">取消勾選</button>' : '') + '</div></li>';
  };
  const pendLi = (k) => {
    const r = latest[k];
    const photos = String(r['照片編號'] || '').split(',').filter(Boolean);
    return '<li>' + link(k, '<strong>' + esc(name(k)) + '</strong>') + '<div class="meta">' + esc(code(k)) + '｜' + esc(r['盤點時間']) + '｜' +
      esc(managerLabel(r['盤點人'], data.managers) || r['盤點人']) + '｜照片 ' + photos.length + '／' + inventoryPhotoSlots(type, byKey[k] || {}).length + '</div>' +
      '<div>原因：' + esc(r['照片不足原因']) + '</div><div class="row chips"><span class="chip">' + esc(r['結果']) + '</span>' +
      (photos.length ? '<button type="button" class="small" data-photos="' + esc(photos.join(',')) + '">看照片</button>' : '') +
      (isSuper && !voided ? '<button type="button" class="small primary" data-approve="' + esc(r['結果編號']) + '">核可</button><button type="button" class="small" data-reject="' + esc(r['結果編號']) + '">退回重拍</button>'
        : '<span class="meta">等 Super 核可</span>') + '</div></li>';
  };
  const results = data.results.map((r) => {
    const photos = String(r['照片編號'] || '').split(',').filter(Boolean);
    const rst = inventoryState(r);
    const dim = rst !== '已盤' && rst !== '待核可';
    const isLatest = latest[r['資產鍵']] && latest[r['資產鍵']]['結果編號'] === r['結果編號'];
    return '<li' + (dim || !isLatest ? ' style="opacity:.6"' : '') + '>' + link(r['資產鍵'], '<strong>' + esc(name(r['資產鍵'])) + '</strong>') +
      '<div class="meta">' + esc(code(r['資產鍵'])) + '｜' + esc(r['盤點時間']) + '｜' + esc(managerLabel(r['盤點人'], data.managers) || r['盤點人']) +
      (r['實際位置'] ? '｜位置 ' + esc(r['實際位置']) : '') + (r['備註'] ? '｜' + esc(r['備註']) : '') + (!isLatest && !dim ? '｜已被後來的結果取代' : '') +
      (r['核可者'] ? '｜照片不足，' + esc(managerLabel(r['核可者'], data.managers) || r['核可者']) + ' 核可' : '') + '</div>' +
      '<div class="row chips"><span class="chip ' + (rst === '退回' ? 'bad' : rst === '待核可' ? 'warn' : r['結果'] === '正常' ? 'ok' : 'warn') + '">' +
      esc(rst === '退回' ? '退回：' + r['退回原因'] : rst === '待核可' ? '待核可・' + r['結果'] : r['狀態'] === RESULT_VOID ? '作廢・' + r['結果'] : r['結果']) +
      (r['實際數量'] ? ' ' + esc(r['實際數量']) : '') + '</span>' + (r['方式'] === INV_SELF ? '<span class="chip">自行盤點</span>' : '') +
      (photos.length ? '<button type="button" class="small" data-photos="' + esc(photos.join(',')) + '">照片 ' + photos.length + '</button>' : '') +
      (active && rst === '已盤' && isLatest ? '<button type="button" class="small" data-reject="' + esc(r['結果編號']) + '">退回</button>' : '') +
      (isAbnormal(r) && isLatest && !voided && byKey[r['資產鍵']] && can(state.me.role, 'case.open') ? '<button type="button" class="small" data-case="' + esc(r['資產鍵']) + '" data-result="' + esc(r['結果編號']) + '" data-kind="' + esc(r['結果']) + '">登記異常</button>' : '') + '</div></li>';
  }).join('');
  const rel = (b['來源批次'] ? '<div class="meta">補盤自 <a href="#/inventory/' + encodeURIComponent(b['來源批次']) + '">' + esc(b['來源批次']) + '</a></div>' : '') +
    (b['轉入批次'] ? '<div class="meta">未盤的已轉到補盤批次 <a href="#/inventory/' + encodeURIComponent(b['轉入批次']) + '">' + esc(b['轉入批次']) + '</a></div>' : '');
  view.innerHTML = '<h1>' + esc(b['名稱']) + '</h1><p class="meta muted">' + esc(ASSET_TYPES[type].label) + '｜範圍 ' + esc(b['範圍說明']) + '｜' + fmtDate(b['開始日']) +
    (b['截止日'] ? ' ～ ' + fmtDate(b['截止日']) : '') + '｜' + esc(b['批次編號']) + '｜' + esc(b['狀態']) + (b['結束時間'] && !active ? ' ' + esc(b['結束時間']) : '') + '</p>' + rel +
    (voided ? '<div class="card" style="border-color:var(--bad)"><strong>已作廢，不算正式盤點</strong><div class="meta">原因：' + esc(b['作廢原因']) + '</div>' +
      (isSuper ? '<div class="row" style="margin-top:8px"><button type="button" id="bRestore">還原</button><button type="button" id="bPurge">永久刪除</button></div>' : '') + '</div>' : '') +
    '<div class="card"><div class="row spread"><strong>進度 ' + st.done + '／' + st.total + '（' + pct + '%）' + (queued.length ? '，另 ' + queued.length + ' 件待上傳' : '') + '</strong>' +
    '<span class="row">' + (active ? '<a class="btn primary" href="#/inventory/' + encodeURIComponent(id) + '/scan">連續掃描盤點</a>' +
      (type === 'CUSTODY' ? '<a class="btn" href="#/inventory/' + encodeURIComponent(id) + '/rooms">依房間點數</a>' : '') +
      '<a class="btn" href="#/inventory/' + encodeURIComponent(id) + '/photos">電腦補照片</a><button type="button" id="bClose">結束批次</button>' : '') +
    (type === 'FIXED' && !voided ? '<a class="btn" href="#/selfcheck/' + encodeURIComponent(id) + '">盤點資料表</a>' : '') +
    (isSuper && !voided ? '<button type="button" id="bVoid">作廢（測試批次）</button>' : '') + '</span></div>' +
    '<div class="progress"><div style="width:' + pct + '%"></div></div>' +
    '<div class="row chips" style="margin-top:8px"><span class="chip warn">未盤 ' + missing.length + '</span>' +
    (st.needPhoto.length ? '<span class="chip warn">待補照片 ' + st.needPhoto.length + '</span>' : '') +
    (st.pending.length ? '<span class="chip warn">待核可 ' + st.pending.length + '</span>' : '') + '<span class="chip">自行盤點 ' + st.self + '</span>' +
    '<span class="chip bad">被退回 ' + st.rejected + '</span><span class="chip warn">結果異常 ' + st.abnormal + '</span>' +
    (st.extra.length ? '<span class="chip">範圍外盤到 ' + st.extra.length + '</span>' : '') + '</div>' +
    '<p class="meta muted" style="margin:8px 0 0">資產清單可用「盤點」篩選看本次已盤、未盤、待補照片、待核可、自行盤點、被退回、結果異常。「待補照片」不算已盤。</p></div>' +
    (st.needPhoto.length ? '<div class="card"><div class="row spread"><h2>已勾選・待補照片（' + st.needPhoto.length + '）</h2>' +
      (active ? '<a class="btn small" href="#/inventory/' + encodeURIComponent(id) + '/photos">到電腦補照片</a>' : '') + '</div><ul class="list">' + st.needPhoto.map(needLi).join('') + '</ul></div>' : '') +
    (st.pending.length ? '<div class="card"><h2>照片不足・待 Super 核可（' + st.pending.length + '）</h2><ul class="list">' + st.pending.map(pendLi).join('') + '</ul></div>' : '') +
    (queued.length ? '<div class="card"><h2>這台裝置待上傳（' + queued.length + '）</h2><ul class="list">' + queued.map(missLi).join('') + '</ul></div>' : '') +
    '<div class="card"><div class="row spread"><h2>未盤（' + missing.length + '）</h2>' + (canMark && missing.length ? '<label class="radio"><input type="checkbox" id="pickAll"> 全選</label>' : '') + '</div>' +
    (canMark && missing.length ? '<div class="row" id="markBar" hidden style="margin-bottom:8px"><span id="markCount"></span><select id="markResult">' +
      INVENTORY_RESULTS[type].map((r) => '<option>' + r + '</option>').join('') + '</select><button type="button" class="primary small" id="markBtn">' + (noPhoto ? '標記已盤（不拍照）' : '標記已盤・照片之後補') + '</button></div>' : '') +
    '<ul class="list">' + (missing.map(missLi).join('') || '<li class="muted">範圍內全部盤完。</li>') + '</ul></div>' +
    '<div class="card"><h2>盤點結果（' + data.results.length + '）</h2><ul class="list">' + (results || '<li class="muted">還沒有結果。</li>') + '</ul></div>' +
    '<a class="btn" href="#/inventory">回盤點</a>';
  const again = () => { state.viewSeq++; viewBatch(view, params); };
  // 背景上傳的狀態變了：還停在這頁就重畫（上傳完成時重新抓批次結果）
  let lastQueue = queued.join(',');
  invQueue.onChange.push(() => {
    if (seq !== state.viewSeq) return false;
    const now = st.missing.filter((k) => localInvState(id, type, k)).join(',');
    if (now !== lastQueue) { lastQueue = now; again(); return false; }
    return true;
  });
  view.querySelectorAll('[data-inv]').forEach((btn) => {
    btn.onclick = () => inventoryDialog(type, byKey[btn.dataset.inv], [b], () => {}, { onClose: (saved) => { if (saved) again(); } });
  });
  if ($('#bClose')) $('#bClose').onclick = () => closeBatchDialog(b, missing.concat(queued), st.pending.length, queued.length, again, st.needPhoto);
  const picks = () => [...view.querySelectorAll('[data-pick]:checked')].map((x) => x.dataset.pick);
  const syncBar = () => { if ($('#markBar')) { $('#markBar').hidden = !picks().length; $('#markCount').textContent = '已勾 ' + picks().length + ' 件'; } };
  view.querySelectorAll('[data-pick]').forEach((x) => { x.onchange = syncBar; });
  if ($('#pickAll')) $('#pickAll').onchange = () => { view.querySelectorAll('[data-pick]').forEach((x) => { x.checked = $('#pickAll').checked; }); syncBar(); };
  if ($('#markBtn')) $('#markBtn').onclick = async (ev) => {
    const keys = picks();
    if (!confirm(noPhoto ? '把 ' + keys.length + ' 件標成已盤（結果：' + $('#markResult').value + '）？' + (type === 'CUSTODY' ? '\n實際數量照帳面（找不到記 0）；數量不符請逐件盤。' : '\n連結固定資產的系所物品仍要拍照，會記為待補照片。')
      : '把 ' + keys.length + ' 件標成「已盤・待補照片」（結果：' + $('#markResult').value + '）？\n照片補齊前不算已盤，也不會印在盤點資料表。')) return;
    ev.target.disabled = true;
    try {
      const r = await api('inventory.markMany', { batchId: id, type, keys, result: $('#markResult').value });
      toast((r.done ? '已盤 ' + r.done + ' 件' + (r.marked ? '、' : '') : '') + (r.marked || !r.done ? '待補照片 ' + r.marked + ' 件' : '') + (r.skipped.length ? '，跳過 ' + r.skipped.length + ' 件（' + r.skipped.map((x) => x.key + ' ' + x.reason).slice(0, 3).join('、') + '）' : ''));
      again();
    } catch (e) { ev.target.disabled = false; toast(e.message, true); }
  };
  view.querySelectorAll('[data-fill]').forEach((btn) => {
    const k = btn.dataset.fill;
    btn.onclick = () => inventoryDialog(type, byKey[k], [b], () => {}, { prefill: { result: latest[k]['結果'], note: latest[k]['備註'] }, onClose: (saved) => { if (saved) again(); } });
  });
  if ($('#bVoid')) $('#bVoid').onclick = async () => {
    const reason = prompt('作廢「' + b['名稱'] + '」？\n作廢後這批次的結果全部不算正式盤點（不進盤點資料表、資產的最近盤點改回之前的），資料與照片保留，可以還原。\n請填原因（例：測試用）：');
    if (!reason || !reason.trim()) return;
    try { await api('inventory.voidBatch', { id, reason }); toast('已作廢'); again(); } catch (e) { toast(e.message, true); }
  };
  if ($('#bRestore')) $('#bRestore').onclick = async () => {
    if (!confirm('還原「' + b['名稱'] + '」？結果回到作廢前的狀態，批次變成「已結束」（要再盤請轉補盤或建新批次）。')) return;
    try { await api('inventory.restoreBatch', { id }); toast('已還原'); again(); } catch (e) { toast(e.message, true); }
  };
  if ($('#bPurge')) $('#bPurge').onclick = async () => {
    const c = prompt('永久刪除會刪掉這批次、全部結果與盤點照片（雲端檔移到垃圾桶），不能復原。\n請輸入批次編號 ' + id + ' 確認：');
    if (!c) return;
    try {
      const r = await api('inventory.purgeBatch', { id, confirm: c });
      toast('已刪除：結果 ' + r.results + ' 筆、照片 ' + r.photos + ' 張');
      location.hash = '#/inventory';
    } catch (e) { toast(e.message, true); }
  };
  view.querySelectorAll('[data-photos]').forEach((btn) => { btn.onclick = () => showPhotoIds(btn.dataset.photos.split(',')); });
  view.querySelectorAll('[data-case]').forEach((btn) => {
    const kind = { '找不到': '遺失', '損壞': '損壞', '數量不符': '數量短少' }[btn.dataset.kind] || '其他';
    btn.onclick = () => openCaseDialog(type, byKey[btn.dataset.case], { caseType: kind, source: '盤點', sourceId: btn.dataset.result,
      description: '盤點結果：' + btn.dataset.kind + '（' + b['名稱'] + '）' }, again);
  });
  view.querySelectorAll('[data-approve]').forEach((btn) => {
    btn.onclick = async () => {
      btn.disabled = true;
      try { await api('inventory.approve', { resultId: btn.dataset.approve }); toast('已核可'); again(); } catch (e) { btn.disabled = false; toast(e.message, true); }
    };
  });
  view.querySelectorAll('[data-reject]').forEach((btn) => {
    btn.onclick = () => {
      const reason = prompt('退回原因（照片不合格、拍錯件等）；退回後這件回到未盤：');
      if (!reason || !reason.trim()) return;
      api('inventory.reject', { resultId: btn.dataset.reject, reason }).then(() => { toast('已退回'); again(); }).catch((e) => toast(e.message, true));
    };
  });
}

/** 結束批次：未盤的可一併轉到新的補盤批次，原批次就能結案。 */
function closeBatchDialog(b, missOnly, pendingCount, queuedCount, after, needPhotoKeys) {
  const dlg = $('#dialog');
  const form = $('#dialogForm');
  const needN = (needPhotoKeys || []).length;
  const missingKeys = missOnly.concat(needPhotoKeys || []);
  const n = missingKeys.length;
  form.innerHTML = '<h2>結束「' + esc(b['名稱']) + '」</h2>' +
    (n ? '<label class="row"><input type="checkbox" id="cfFollow" checked> 未盤的 ' + n + ' 件轉到新的補盤批次</label>' +
      '<div id="cfBox"><label for="cfName">補盤批次名稱</label><input id="cfName" value="' + esc(followUpName(b['名稱'])) + '">' +
      '<label for="cfEnd">補盤截止日（提醒用）</label><input id="cfEnd" type="date"></div>'
      : '<p>範圍內都盤完了。</p>') +
    '<ul class="meta">' +
    (n ? '<li>不轉的話，這 ' + n + ' 件在這批次保持未盤。</li>' : '') +
    (needN ? '<li><strong>還有 ' + needN + ' 件「已勾選・待補照片」</strong>，不算已盤；' + (n ? '已包含在上面要轉補盤的件數裡。' : '') + '</li>' : '') +
    (pendingCount ? '<li>待核可 ' + pendingCount + ' 件：結束後 Super 仍可核可或退回。</li>' : '') +
    (queuedCount ? '<li>這台裝置還有 ' + queuedCount + ' 件待上傳：只要是結束前盤的，之後上傳仍會算在這批次。</li>' : '') +
    '<li>其他人的手機若還有沒上傳的，也一樣：結束前盤的照收。</li></ul>' +
    '<div class="row" style="margin-top:14px;justify-content:flex-end"><button value="cancel" formnovalidate>取消</button>' +
    '<button type="button" class="primary" id="cfOk">結束批次</button></div>';
  dlg.showModal();
  if ($('#cfFollow')) $('#cfFollow').onchange = () => { $('#cfBox').hidden = !$('#cfFollow').checked; };
  $('#cfOk').onclick = async (ev) => {
    const follow = $('#cfFollow') && $('#cfFollow').checked;
    ev.target.disabled = true;
    try {
      const r = await api('inventory.closeBatch', { id: b['批次編號'], version: b['版本'],
        followUp: follow ? { keys: missingKeys, name: $('#cfName').value, endDate: $('#cfEnd').value } : undefined });
      dlg.close();
      if (r.followUp) { toast('已結束，補盤批次 ' + r.followUp['批次編號']); location.hash = '#/inventory/' + encodeURIComponent(r.followUp['批次編號']); }
      else { toast('已結束'); after(); }
    } catch (e) {
      ev.target.disabled = false;
      toast(e.message, true);
    }
  };
}

/** 從掃到的鍵找清單裡那一列（保管品可用 6 位數 QR碼，系所物品可用系所編號）。 */
function findRowByScan(type, rows, key) {
  const k = String(key || '').toUpperCase();
  return rows.find((r) => assetKey(type, r).toUpperCase() === k ||
    (type === 'CUSTODY' && String(r['QR碼'] || '') === key) || (type === 'ITEM' && String(r['系所編號'] || '').toUpperCase() === k)) || null;
}

/**
 * 連續掃描盤點，兩種模式（Admin、Super 可切換，記在這台裝置）：
 * - 相機逐件：相機一直開著，掃到就直接開盤點畫面（不必先進資產頁），送出後自動回到掃描。上傳在背景。
 * - 掃描器快速：USB／藍牙 QR 掃描器當鍵盤，掃一張記一件、不開畫面（inventory.markMany）：
 *   要拍照的（固定資產、連結固定資產的系所物品）記「已勾選・待補照片」，照片到電腦補照片工作台補；
 *   不用拍照的（設定「盤點照片」不要時的保管品、系所物品）直接算已盤，保管品數量照帳面。
 *   幾件湊一批送出；還沒送到的存在這台裝置，重新打開這頁會接著送。
 * 資產清單用進來時抓的那一份，不每件重抓。
 */
async function viewBatchScan(view, params) {
  const id = params[0];
  view.innerHTML = '<h1>連續掃描盤點</h1><p class="muted">載入中…</p>';
  const seq = state.viewSeq;
  let data, assets, fixedRows = null;
  try {
    data = await apiView('inventory.batch', { id }, null);
    assets = await loadAssets(data.batch['類型']);
  } catch (e) {
    view.innerHTML = '<h1>連續掃描盤點</h1><div class="card"><p>' + esc(e.message) + '</p></div><a class="btn" href="#/inventory">回盤點</a>';
    return;
  }
  if (seq !== state.viewSeq) return;
  const b = data.batch;
  const type = b['類型'];
  if (!isBatchActive(b)) { location.replace('#/inventory/' + encodeURIComponent(id)); return; }
  const rows = assets.rows.slice();
  const scope = scopeKeys(type, rows, b);
  const latest = latestResults(data.results, id);
  const codeOf = (row, key) => type === 'CUSTODY' ? row['材料編號'] : type === 'ITEM' ? (row['系所編號'] || key) : key;
  const canHw = can(state.me.role, 'inventory.record');
  let mode = 'cam';
  try { if (canHw && localStorage.getItem('invScanMode') === 'hw') mode = 'hw'; } catch (e) { /* 不能存就用預設 */ }
  view.innerHTML = '<h1>' + esc(b['名稱']) + '</h1>' +
    (canHw ? '<div class="tabs" id="bsModes"><button type="button" data-mode="cam">📷 相機逐件</button><button type="button" data-mode="hw">⌨ 掃描器快速</button></div>' : '') +
    '<div id="bsBody"></div>' +
    '<div class="card"><div class="row spread"><strong id="bsCount"></strong><a class="btn small" href="#/inventory/' + encodeURIComponent(id) + '">回批次</a></div>' +
    '<ul class="list" id="bsList"></ul></div>';

  /** 掃到的文字 → { p, row }；連結固定資產的系所物品在固定資產批次裡＝那件固定資產。 */
  const resolveScan = async (text) => {
    const p = parseQrText(text);
    let row = null;
    if (p && p.type === type) row = findRowByScan(type, rows, p.key);
    else if (p && p.type === 'ITEM' && type === 'FIXED') {
      if (!fixedRows) fixedRows = (await loadAssets('ITEM')).rows;
      const item = findRowByScan('ITEM', fixedRows, p.key);
      if (item && item['資產編號']) row = findRowByScan('FIXED', rows, item['資產編號']);
    }
    return { p, row };
  };
  const notFound = (p, manual) => p ? '這張不是本批次（' + ASSET_TYPES[type].label + '）的資產，或清單裡沒有' : (manual ? '看不懂這個編號' : '這不是本系統的 QR 貼紙');

  // ----- 清單：相機模式列這次盤的（含背景上傳狀態）；掃描器模式列這次掃的與送出結果 -----
  const doneHere = []; // 相機模式這次盤的
  const hw = { log: [], pending: [], sending: false, timer: null }; // log：{ key, name, code, result, status, note }
  const pendKey = 'invHwPending|' + state.me.email + '|' + id;
  const savePending = () => {
    try { localStorage.setItem(pendKey, JSON.stringify(hw.pending.map((x) => ({ key: x.key, result: x.result })))); } catch (e) { /* 只是保險 */ }
  };
  const drawList = () => {
    if (seq !== state.viewSeq) return false;
    const st = batchStats(Object.keys(scope), latest);
    const local = Object.keys(scope).filter((k) => inventoryState(latest[k]) !== '已盤' && localInvState(id, type, k)).length;
    $('#bsCount').textContent = '已盤 ' + st.done + (local ? '＋待上傳 ' + local : '') + (st.needPhoto.length ? '｜待補照片 ' + st.needPhoto.length : '') + '／' + st.total;
    if (mode === 'hw') {
      const chip = (x) => x.status === '送出中' ? '<span class="chip">送出中</span>' : x.status === '待重送' ? '<span class="chip warn">沒送到，稍後重送</span>'
        : x.status === '已盤' ? '<span class="chip ok">已盤・' + esc(x.result) + '</span>' : x.status === '待補照片' ? '<span class="chip warn">待補照片・' + esc(x.result) + '</span>'
          : '<span class="chip bad">' + esc(x.status) + '</span>';
      $('#bsList').innerHTML = hw.log.slice().reverse().map((x) => '<li><strong>' + esc(x.name) + '</strong><div class="meta">' + esc(x.code) + (x.note ? '｜' + esc(x.note) : '') + '</div>' +
        '<div class="row chips">' + chip(x) + '</div></li>').join('') || '<li class="muted">掃一張貼紙開始。</li>';
    } else {
      $('#bsList').innerHTML = doneHere.slice().reverse().map((d) => '<li><strong>' + esc(d.name) + '</strong><div class="meta">' + esc(d.code) + '</div><div class="row chips">' +
        (localInvChip(id, type, d.key) || '<span class="chip ok">已上傳</span>') + '</div></li>').join('') || '<li class="muted">掃一張貼紙開始。</li>';
    }
    return true;
  };
  invQueue.onChange.push(drawList);

  // ----- 相機逐件 -----
  let busy = false;
  const openScanned = async (text, manual) => {
    const { p, row } = await resolveScan(text);
    if (!row) { toast(notFound(p, manual), true); return; } // 相機繼續掃
    const key = assetKey(type, row);
    const note = inventoryState(latest[key]) === '已盤' || localInvState(id, type, key) ? '這件本批次已盤過，再送出以這次為準。' : !scope[key] ? '這件不在批次範圍內（會記為範圍外盤到）。' : '';
    if (note) toast(note);
    stopScanner();
    inventoryDialog(type, row, [b], () => {
      doneHere.push({ key, name: assetName(type, row), code: codeOf(row, key) });
      drawList();
    }, { onClose: () => { if (seq === state.viewSeq && mode === 'cam') { $('#scanInput').value = ''; startScanner($('#scanVideo'), $('#scanMsg'), onScan); } } });
  };
  const open = async (text, manual) => {
    if (busy) return;
    busy = true;
    try { await openScanned(text, manual); } finally { busy = false; }
  };
  // 掃到時：開畫面前先停相機（open 裡做）；這裡回傳 true 讓掃描器繼續等下一張（沒找到時）
  const onScan = (t) => { open(t); return true; };
  const renderCam = () => {
    $('#bsBody').innerHTML = '<div class="card"><div class="scanbox"><video id="scanVideo" playsinline muted autoplay></video><div class="scanframe"></div></div>' +
      '<p class="meta muted" id="scanMsg" style="margin:8px 0 0">正在開啟相機…</p></div>' +
      '<div class="card"><form id="scanForm" class="row"><input id="scanInput" data-scan class="grow1" placeholder="或輸入編號" autocomplete="off" autocapitalize="characters">' +
      '<button class="primary" type="submit">盤點</button></form></div>';
    $('#scanForm').onsubmit = (ev) => { ev.preventDefault(); open($('#scanInput').value, true); };
    startScanner($('#scanVideo'), $('#scanMsg'), onScan);
  };

  // ----- 掃描器快速 -----
  const needPhoto = (row) => requiredPhotoCount(type, row, invPhotoOn()) > 0;
  const flush = async () => {
    clearTimeout(hw.timer);
    if (hw.sending || !hw.pending.length) return;
    hw.sending = true;
    const group = hw.pending.filter((x) => x.result === hw.pending[0].result).slice(0, 15);
    try {
      const r = await api('inventory.markMany', { batchId: id, type, keys: group.map((x) => x.key), result: group[0].result }, { quiet: true });
      const skipped = {};
      r.skipped.forEach((s) => { skipped[s.key] = s.reason; });
      group.forEach((x) => {
        // 之前送過（斷線重送、上次沒收到回應）：伺服器已經有了，照樣算成功
        const again = skipped[x.key] === (x.photo ? '待補照片' : '已盤');
        if (skipped[x.key] && !again) { x.status = '跳過：' + skipped[x.key]; return; }
        x.status = x.photo ? '待補照片' : '已盤';
        latest[x.key] = { '狀態': x.photo ? RESULT_NEED_PHOTO : RESULT_VALID, '結果': x.result };
      });
      hw.pending = hw.pending.filter((x) => group.indexOf(x) === -1);
      if (state.assets) delete state.assets[type];
    } catch (e) {
      if (['NETWORK', 'TIMEOUT', 'INTERNAL', 'LOCK_TIMEOUT'].indexOf(e.code) === -1) {
        // 批次已結束、沒有權限等：重送也不會成功
        group.forEach((x) => { x.status = '沒送出：' + e.message; });
        hw.pending = hw.pending.filter((x) => group.indexOf(x) === -1);
        if (seq === state.viewSeq) toast(e.message, true);
      } else {
        group.forEach((x) => { x.status = '待重送'; });
        if (seq === state.viewSeq) toast('沒送到（' + e.message + '），5 秒後重送', true);
        hw.retry = true;
      }
    }
    hw.sending = false;
    savePending();
    drawList();
    if (hw.pending.length) hw.timer = setTimeout(flush, hw.retry ? 5000 : 0);
    hw.retry = false;
  };
  const hwScan = async (text) => {
    const msg = $('#hwMsg');
    const raw = String(text || '').trim();
    if (!raw) return;
    if (/[㄀-ㄯˇˊˋ˙]/.test(raw)) {
      beep(false);
      msg.innerHTML = '<span style="color:var(--bad)">✖ 掃到注音符號：請把輸入法切成英文再掃</span>';
      return;
    }
    const { p, row } = await resolveScan(raw);
    if (!row) { beep(false); msg.innerHTML = '<span style="color:var(--bad)">✖ ' + esc(notFound(p, false)) + '：' + esc(raw.slice(0, 60)) + '</span>'; return; }
    const key = assetKey(type, row);
    const name = assetName(type, row);
    const code = codeOf(row, key);
    if (hw.log.some((x) => x.key === key && !/^跳過/.test(x.status))) { beep(false); msg.innerHTML = '<span style="color:var(--warn)">⚠ 剛剛掃過：' + esc(name) + '（' + esc(code) + '）</span>'; return; }
    const st = inventoryState(latest[key]);
    if (st === '已盤' || st === '待核可' || st === '待補照片' || localInvState(id, type, key)) {
      beep(false);
      msg.innerHTML = '<span style="color:var(--warn)">⚠ 本批次' + esc(st || '已盤（待上傳）') + '：' + esc(name) + '（' + esc(code) + '）。要改結果請用相機逐件。</span>';
      return;
    }
    const x = { key, name, code, result: $('#hwResult').value, status: '送出中', photo: needPhoto(row), note: scope[key] ? '' : '範圍外' };
    hw.log.push(x);
    hw.pending.push(x);
    savePending();
    beep(true);
    msg.innerHTML = '<span style="color:var(--ok)">✔ ' + esc(name) + '（' + esc(code) + '）' + (x.photo ? '・照片之後補' : '') + '</span>';
    drawList();
    clearTimeout(hw.timer);
    hw.timer = setTimeout(flush, hw.pending.length >= 15 ? 0 : 1500);
  };
  const renderHw = () => {
    stopScanner();
    const anyPhoto = type === 'FIXED' || invPhotoOn();
    const results = INVENTORY_RESULTS[type].filter((r) => r !== '數量不符');
    $('#bsBody').innerHTML = '<div class="card"><form id="hwForm"><label for="hwInput">掃描器輸入（游標要在這一格）</label>' +
      '<input id="hwInput" data-scan autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="掃貼紙…" style="font-size:1.2em">' +
      '<p class="meta" id="hwMsg" style="margin:8px 0 0"></p></form>' +
      '<label for="hwResult">接下來掃到的結果</label><select id="hwResult">' + results.map((r) => '<option>' + r + '</option>').join('') + '</select>' +
      '<p class="meta muted" style="margin:8px 0 0">' + (type === 'FIXED' ? '掃到記為「已勾選・待補照片」，補齊三張照片才算已盤：之後到批次頁「到電腦補照片」或逐件補。'
        : anyPhoto ? '目前設定要拍照：掃到記為「已勾選・待補照片」，補照片後才算已盤。'
          : '掃到直接算已盤（不拍照）' + (type === 'CUSTODY' ? '，實際數量照帳面；數量不符請用相機逐件填數量。' : '；連結固定資產的仍記待補照片。')) +
      '掃描器要設成掃完按 Enter，電腦輸入法要切成英文。</p></div>';
    const input = $('#hwInput');
    $('#hwForm').onsubmit = (ev) => { ev.preventDefault(); const v = input.value; input.value = ''; hwScan(v); };
    input.addEventListener('compositionstart', () => { $('#hwMsg').innerHTML = '<span style="color:var(--bad)">✖ 注音輸入法開著：請切成英文再掃</span>'; });
    input.addEventListener('blur', () => { if (mode === 'hw' && !$('#dialog').open) $('#hwMsg').innerHTML = '<span style="color:var(--warn)">⚠ 游標離開掃描格，掃描器打字會跑到別處；點一下上面那格（或直接掃，會自動帶回）</span>'; });
    input.addEventListener('focus', () => { if (/游標離開/.test($('#hwMsg').textContent)) $('#hwMsg').textContent = ''; });
    input.focus();
  };

  const setMode = (m) => {
    mode = m;
    try { localStorage.setItem('invScanMode', m); } catch (e) { /* 不能存就算了 */ }
    view.querySelectorAll('[data-mode]').forEach((x) => x.classList.toggle('on', x.dataset.mode === m));
    if (m === 'hw') renderHw(); else renderCam();
    drawList();
  };
  view.querySelectorAll('[data-mode]').forEach((x) => { x.onclick = () => { if (mode !== x.dataset.mode) setMode(x.dataset.mode); }; });

  // 上次沒送到的（關掉分頁、斷線）接著送
  let left = [];
  try { left = JSON.parse(localStorage.getItem(pendKey) || '[]'); } catch (e) { left = []; }
  left.forEach((s) => {
    const row = rows.find((r) => assetKey(type, r) === s.key);
    if (!row || ['已盤', '待核可', '待補照片'].indexOf(inventoryState(latest[s.key])) !== -1) return;
    const x = { key: s.key, name: assetName(type, row), code: codeOf(row, s.key), result: s.result, status: '送出中', photo: needPhoto(row), note: '上次沒送到' };
    hw.log.push(x);
    hw.pending.push(x);
  });
  if (left.length) savePending();
  setMode(mode);
  if (hw.pending.length) { if (mode !== 'hw') setMode('hw'); flush(); }
}

let beepCtx = null;

/** 掃描器模式的提示音：成功短高音，失敗低音＋震動（手機）。 */
function beep(ok) {
  try {
    beepCtx = beepCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = beepCtx.createOscillator();
    const g = beepCtx.createGain();
    o.type = ok ? 'sine' : 'square';
    o.frequency.value = ok ? 1320 : 260;
    g.gain.value = 0.08;
    o.connect(g);
    g.connect(beepCtx.destination);
    o.start();
    o.stop(beepCtx.currentTime + (ok ? 0.08 : 0.35));
  } catch (e) { /* 沒聲音也能用 */ }
  if (!ok && navigator.vibrate) navigator.vibrate([60, 60, 60]);
}

/** 看幾張照片（盤點結果用）。 */
function showPhotoIds(ids) {
  const dlg = $('#dialog');
  const form = $('#dialogForm');
  form.innerHTML = ids.map((id, i) => '<img class="photo-full" data-i="' + i + '" alt="照片 ' + (i + 1) + '" style="margin-bottom:8px">').join('') +
    '<div class="row" style="justify-content:flex-end"><button value="cancel">關閉</button></div>';
  ids.forEach((id, i) => photoSrc(id).then((src) => { const img = form.querySelector('[data-i="' + i + '"]'); if (img) img.src = src; }).catch(() => {}));
  dlg.showModal();
}

/**
 * 盤點一件：選批次 → 每格一張照片 → 結果、數量（保管品）、目前位置、備註 → 送出。
 * 照片拍好就存在這台裝置（草稿）；送出時整筆存進待上傳佇列就關閉，背景上傳（見上方「本機草稿與上傳佇列」）。
 * 照片不足要填原因，上傳後待 Super 核可。這台裝置不能本機存檔時（私密瀏覽等），改成當場上傳、等完成才關閉。
 * batches：可盤的進行中批次；done：送出後呼叫；opts.onClose：對話框關閉時（送出或取消）呼叫。
 */
function inventoryDialog(type, row, batches, done, opts) {
  const dlg = $('#dialog');
  const form = $('#dialogForm');
  const own = batches.filter((b) => b['類型'] === type);
  const slots = inventoryPhotoSlots(type, row);
  const need = requiredPhotoCount(type, row, invPhotoOn()); // 0：照片選填（設定「盤點照片」不要）
  const key = assetKey(type, row);
  const label = assetName(type, row) + '（' + (type === 'CUSTODY' ? row['材料編號'] : type === 'ITEM' ? (row['系所編號'] || key) : key) + '）';
  const draftId = state.me.email + '|' + type + '|' + key;
  const photos = slots.map(() => null); // { blob, takenAt, originalName }
  const results = INVENTORY_RESULTS[type];
  let local = true; // 能不能存在這台裝置
  form.innerHTML = '<h2>盤點 ' + esc(assetName(type, row)) + '</h2><div class="meta" style="margin-bottom:6px">' + esc(type === 'CUSTODY' ? row['材料編號'] : type === 'ITEM' ? (row['系所編號'] || key) : key) +
    (type === 'ITEM' && row['資產編號'] ? '｜連結固定資產 ' + esc(row['資產編號']) + '，視同盤點該固定資產（三張照片）' : '') + '</div>' +
    (own.length > 1 ? '<label for="iBatch">批次</label><select id="iBatch">' + own.map((b) => '<option value="' + esc(b['批次編號']) + '">' + esc(b['名稱']) + '</option>').join('') + '</select>'
      : own.length ? '<div class="meta">批次：' + esc(own[0]['名稱']) + '<input id="iBatch" type="hidden" value="' + esc(own[0]['批次編號']) + '"></div>'
        : '<p>沒有這個類型的進行中批次。</p>') +
    '<div id="iLocal" class="meta"></div>' +
    (need ? '' : '<div class="meta muted">照片選填（系統設定：' + esc(ASSET_TYPES[type].label) + '盤點不用拍照）</div>') +
    '<div class="slots">' + slots.map((name, i) => '<div class="slot" data-i="' + i + '"><div class="slot-img"><span class="muted">' + esc(name) + '</span></div>' +
      '<div class="row"><button type="button" class="small primary" data-cam="' + i + '">📷</button><button type="button" class="small" data-lib="' + i + '">🖼</button></div>' +
      '<div class="meta slot-msg"></div></div>').join('') + '</div>' +
    '<input id="iFile" type="file" accept="image/*" hidden>' +
    '<div id="iShortBox" hidden><label for="iShort">照片不足的原因（拍不到哪一張、為什麼；送 Super 核可）</label><input id="iShort" maxlength="300" placeholder="例：在機櫃內拍不到廠牌型號"></div>' +
    (type === 'CUSTODY' ? '<label for="iQty">實際數量（帳面 ' + esc(row['帳面數量']) + ' ' + esc(row['單位'] || '') + '）</label><input id="iQty" type="number" inputmode="numeric" min="0" value="' + esc(row['帳面數量']) + '">' : '') +
    '<label for="iResult">結果</label><select id="iResult">' + results.map((r) => '<option>' + r + '</option>').join('') + '</select>' +
    '<label for="iLoc">目前位置（實際放的地方；清冊：' + esc(row['存放位置'] || '未填') + '）</label><input id="iLoc" value="' + esc(currentLocation(row)) + '" placeholder="和清冊相同就照填">' +
    '<label for="iNote">備註</label><input id="iNote">' +
    '<div class="row" style="margin-top:14px;justify-content:flex-end"><button type="button" id="iCancel">取消</button>' +
    '<button type="button" class="primary" id="iSave"' + (own.length ? '' : ' disabled') + '>送出盤點</button></div>';
  dlg.showModal();
  let closedBySave = false;
  dlg.addEventListener('close', function onClose() {
    dlg.removeEventListener('close', onClose);
    if (opts && opts.onClose) opts.onClose(closedBySave);
  });

  const fields = () => ({ batchId: $('#iBatch') ? $('#iBatch').value : '', result: $('#iResult').value, quantity: $('#iQty') ? $('#iQty').value : '',
    location: $('#iLoc').value, note: $('#iNote').value, shortReason: $('#iShort').value });
  const count = () => photos.filter(Boolean).length;
  const refreshShort = () => { $('#iShortBox').hidden = !(need && count() > 0 && count() < need); };
  const showPhoto = (i) => {
    const slot = form.querySelector('.slot[data-i="' + i + '"]');
    const img = slot.querySelector('.slot-img');
    const msg = slot.querySelector('.slot-msg');
    if (photos[i]) {
      img.innerHTML = '<img src="' + URL.createObjectURL(photos[i].blob) + '" alt="">';
      msg.textContent = local ? '✔ 已存在本機（' + Math.round(photos[i].blob.size / 1024) + ' KB）' : '✔ ' + Math.round(photos[i].blob.size / 1024) + ' KB';
    } else {
      img.innerHTML = '<span class="muted">' + esc(slots[i]) + '</span>';
      msg.textContent = '';
    }
    refreshShort();
  };
  // 草稿：每拍一張、每改一個欄位就存；關機重開打開同一件會帶回來
  const saveDraft = async () => {
    if (!local) return;
    const ph = {};
    photos.forEach((p, i) => { if (p) ph[i] = p; });
    const d = { id: draftId, owner: state.me.email, type, key, label, photos: ph, fields: fields(), savedAt: localTimeText(new Date()) };
    await invPut('drafts', d);
    invQueue.drafts = invQueue.drafts.filter((x) => x.id !== draftId).concat([d]);
    queueChanged();
  };
  let fieldTimer = null;
  form.querySelectorAll('input:not([type=file]), select').forEach((el) => {
    el.addEventListener('input', () => { clearTimeout(fieldTimer); fieldTimer = setTimeout(() => saveDraft().catch(() => {}), 400); });
  });
  const pre = (opts && opts.prefill) || {};
  if (pre.result && results.indexOf(pre.result) !== -1) $('#iResult').value = pre.result;
  if (pre.note) $('#iNote').value = pre.note;
  invGet('drafts', draftId).then((d) => {
    if (d && Object.keys(d.photos || {}).length) {
      Object.keys(d.photos).forEach((i) => { if (Number(i) < slots.length) photos[Number(i)] = d.photos[i]; });
      const f = d.fields || {};
      if (f.batchId && $('#iBatch') && own.some((b) => b['批次編號'] === f.batchId)) $('#iBatch').value = f.batchId;
      if (f.result && results.indexOf(f.result) !== -1) $('#iResult').value = f.result;
      if ($('#iQty') && f.quantity !== undefined && f.quantity !== '') $('#iQty').value = f.quantity;
      if (f.location !== undefined) $('#iLoc').value = f.location;
      if (f.note) $('#iNote').value = f.note;
      if (f.shortReason) $('#iShort').value = f.shortReason;
      slots.forEach((_, i) => showPhoto(i));
      $('#iLocal').innerHTML = '<span class="chip warn">帶回上次拍到一半的 ' + count() + ' 張（' + esc(d.savedAt) + '）</span>';
    }
  }).catch(() => {
    local = false;
    $('#iLocal').innerHTML = '<span class="chip bad">這個瀏覽器不能在本機存資料（可能是私密瀏覽）：送出時會當場上傳，請等完成再關機</span>';
  });

  if ($('#iQty')) {
    $('#iQty').oninput = () => { const s = suggestCustodyResult($('#iQty').value, row['帳面數量']); if (s) $('#iResult').value = s; };
  }
  let picking = -1;
  const fileInput = $('#iFile');
  form.querySelectorAll('[data-cam]').forEach((b) => { b.onclick = () => { picking = Number(b.dataset.cam); fileInput.setAttribute('capture', 'environment'); fileInput.click(); }; });
  form.querySelectorAll('[data-lib]').forEach((b) => { b.onclick = () => { picking = Number(b.dataset.lib); fileInput.removeAttribute('capture'); fileInput.click(); }; });
  fileInput.onchange = async () => {
    const file = fileInput.files[0];
    fileInput.value = '';
    if (!file || picking < 0) return;
    const i = picking;
    const msg = form.querySelector('.slot[data-i="' + i + '"] .slot-msg');
    try {
      msg.textContent = '處理中…';
      const takenAt = await readExifDate(file);
      const blob = await compressImage(file, 1280, 0.75);
      photos[i] = { slot: i, blob, takenAt, originalName: file.name };
      showPhoto(i);
      if (local) {
        try { await saveDraft(); } catch (e) {
          msg.innerHTML = '<span style="color:var(--bad)">✖ 本機存檔失敗：' + esc(e.message) + '（照片仍在畫面上，送出後會當場上傳）</span>';
          local = false;
        }
      }
    } catch (e) {
      photos[i] = null;
      showPhoto(i);
      msg.innerHTML = '<span style="color:var(--bad)">✖ ' + esc(e.message) + '</span>';
    }
  };
  $('#iCancel').onclick = async () => {
    if (count() && local) {
      // 預設保留：關機或按錯都不會丟照片
      if (confirm('已拍 ' + count() + ' 張。要放棄這些照片嗎？\n按「取消」會保留在這台裝置，下次打開這件可以接著拍。')) {
        await invDel('drafts', draftId).catch(() => {});
        invQueue.drafts = invQueue.drafts.filter((x) => x.id !== draftId);
        queueChanged();
      }
    } else if (count() && !confirm('已拍的照片沒有存在本機，關閉就會不見。確定關閉？')) return;
    dlg.close();
  };
  $('#iSave').onclick = async (ev) => {
    const f = fields();
    const input = { result: f.result, photoCount: count(), quantity: f.quantity, shortReason: f.shortReason, photoOn: invPhotoOn() };
    const err = validateInventoryInput(type, row, input);
    if (err) { toast(err, true); if (count() && count() < need) $('#iShort').focus(); return; }
    const batch = own.find((b) => b['批次編號'] === f.batchId);
    const item = {
      submitId: newSubmitId(), owner: state.me.email, createdAt: new Date().toISOString(), at: localTimeText(new Date()),
      label, batchName: batch ? batch['名稱'] : f.batchId, status: '待上傳', tries: 0,
      payload: { type, key, batchId: f.batchId, result: f.result, quantity: f.quantity, location: f.location, note: f.note, shortReason: f.shortReason },
      photos: photos.filter(Boolean),
    };
    ev.target.disabled = true;
    if (local) {
      try {
        // 同一個交易：放進佇列、刪掉草稿；交易完成才算存好
        await invTx(['queue', 'drafts'], 'readwrite', (st) => { st.queue.put(item); st.drafts.delete(draftId); });
        invQueue.items.push(item);
        invQueue.drafts = invQueue.drafts.filter((x) => x.id !== draftId);
        closedBySave = true;
        dlg.close();
        toast('已存在本機，背景上傳中：' + assetName(type, row));
        queueChanged();
        queueKick();
        done();
        return;
      } catch (e) {
        local = false;
        toast('本機存檔失敗（' + e.message + '），改為直接上傳，請稍候…', true);
      }
    }
    // 沒辦法存本機：當場上傳，失敗就停在畫面上可以再按一次（同一個送出編號，不會重複）
    ev.target.textContent = '上傳中…請勿關閉';
    try {
      const ph = [];
      for (const p of item.photos) ph.push({ slot: p.slot, base64: await blobToBase64(p.blob), takenAt: p.takenAt, originalName: p.originalName });
      $('#iSave').dataset.sid = $('#iSave').dataset.sid || item.submitId;
      const r = await api('inventory.submit', Object.assign({}, item.payload, { submitId: $('#iSave').dataset.sid, at: item.at, photos: ph }), { timeout: 180000, quiet: true });
      closedBySave = true;
      dlg.close();
      toast('已盤點：' + r.result['結果'] + (r.result['狀態'] === RESULT_PENDING ? '（待 Super 核可）' : '') + (r.linkedBatch ? '（固定資產批次也已記錄）' : ''));
      if (state.assets) { delete state.assets[type]; if (r.linkedBatch) delete state.assets.FIXED; }
      done();
    } catch (e) {
      ev.target.disabled = false;
      ev.target.textContent = '再送一次';
      toast(e.message, true);
    }
  };
}

// ----- 電腦補照片工作台（M1-16）-----
//
// 照片來源不一（手機傳來、學生拍好集中），也不照順序拍，所以：
// 1. 照片一次拖進「照片匣」：匯入就縮成長邊 1280 存在這台電腦（IndexedDB），關機不丟。
// 2. 右邊選品項，按格子或在大圖裡按 1／2／3 把照片放進去；大圖可滑動換張、放大看局部。
// 3. 背景找照片裡的 QR 貼紙，找到就放進那件的「編號貼紙」格當建議（虛線，按「採用」才算）；
//    同一時間（前後 2 分鐘）拍的列為「候選」。找不到也沒關係，照樣手動配。
// 4. 送出走同一個背景上傳佇列；上傳成功後照片匣裡用到的照片自動刪除。檔名由系統改成「資產編號_格位_日期.jpg」。

const WB_NEAR_MS = 2 * 60 * 1000;

function photoTimeMs(p) {
  const t = Date.parse(String(p.takenAt || '').replace(' ', 'T'));
  return isNaN(t) ? (p.lastModified || p.addedAt || 0) : t;
}

async function viewPhotoBench(view, params) {
  const id = params[0];
  view.innerHTML = '<h1>電腦補照片</h1><p class="muted">載入中…</p>';
  const seq = state.viewSeq;
  let data, assets;
  try {
    data = await api('inventory.batch', { id });
    assets = await loadAssets(data.batch['類型']);
  } catch (e) {
    view.innerHTML = '<h1>電腦補照片</h1><div class="card"><p>' + esc(e.message) + '</p></div><a class="btn" href="#/inventory">回盤點</a>';
    return;
  }
  const b = data.batch;
  const type = b['類型'];
  if (!isBatchActive(b)) {
    view.innerHTML = '<h1>電腦補照片</h1><div class="card"><p>這個批次已經不是進行中，不能再補照片。</p></div><a class="btn" href="#/inventory/' + encodeURIComponent(id) + '">回批次</a>';
    return;
  }
  const owner = state.me.email;
  const workId = owner + '|' + id;
  let work, tray;
  try {
    work = (await invGet('work', workId)) || { id: workId, assign: {}, suggest: {} };
    tray = (await invAll('tray')).filter((p) => p.owner === owner && p.batchId === id);
  } catch (e) {
    view.innerHTML = '<h1>電腦補照片</h1><div class="card"><p>這個瀏覽器不能在本機存資料（可能是私密瀏覽），工作台需要本機存檔才不會在關機時遺失照片。請改用一般視窗。</p></div>';
    return;
  }
  if (seq !== state.viewSeq) return;
  const rows = assets.rows;
  const byKey = {};
  rows.forEach((r) => { byKey[assetKey(type, r)] = r; });
  const scope = scopeKeys(type, rows, b);
  const latest = latestResults(data.results, id);
  const keys = Object.keys(scope).concat(Object.keys(latest).filter((k) => !scope[k] && byKey[k]));
  const slotsOf = (k) => inventoryPhotoSlots(type, byKey[k]);
  const code = (k) => { const r = byKey[k]; return type === 'CUSTODY' && r ? r['材料編號'] : type === 'ITEM' && r ? (r['系所編號'] || k) : k; };
  const ui = { trayFilter: storeGet('wb.trayFilter') || '未使用', itemFilter: '缺照片', q: '', cur: null, target: null, fields: {} };
  const urls = new Map();
  const thumbUrl = (p) => { if (!urls.has(p.id)) urls.set(p.id, URL.createObjectURL(p.thumb || p.blob)); return urls.get(p.id); };
  const alive = () => seq === state.viewSeq;

  // ---- 配對 ----
  const usedBy = () => {
    const m = {};
    Object.keys(work.assign).forEach((k) => (work.assign[k] || []).forEach((pid, i) => { if (pid) m[pid] = { key: k, slot: i }; }));
    return m;
  };
  const saveWork = () => invPut('work', work).catch((e) => toast('本機存檔失敗：' + e.message, true));
  const assign = (k, slot, pid, suggested) => {
    Object.keys(work.assign).forEach((kk) => {
      const a = work.assign[kk];
      a.forEach((x, i) => { if (x === pid) { a[i] = ''; (work.suggest[kk] || [])[i] = false; } });
    });
    const n = slotsOf(k).length;
    work.assign[k] = work.assign[k] || new Array(n).fill('');
    work.suggest[k] = work.suggest[k] || new Array(n).fill(false);
    work.assign[k][slot] = pid;
    work.suggest[k][slot] = !!suggested;
    saveWork();
  };
  const unassign = (k, slot) => {
    if (!work.assign[k]) return;
    work.assign[k][slot] = '';
    if (work.suggest[k]) work.suggest[k][slot] = false;
    saveWork();
  };
  const assignedCount = (k) => (work.assign[k] || []).filter(Boolean).length;
  const itemState = (k) => inventoryState(latest[k]);
  const needs = (k) => ['', '退回', '待補照片'].indexOf(itemState(k)) !== -1 && !localInvState(id, type, k);

  // ---- 版面 ----
  view.innerHTML = '<h1>電腦補照片：' + esc(b['名稱']) + '</h1>' +
    '<p class="meta muted">把照片拖進左邊照片匣（可一次幾百張），右邊選品項後，點格子再點照片，或打開大圖按 1／2／3 放進格子。照片只存在這台電腦，送出後在背景上傳，上傳完自動從照片匣移除。</p>' +
    '<div class="wb"><section class="card wb-tray" id="wbTray">' +
    '<div class="row spread"><h2>照片匣 <span id="wbTrayCount"></span></h2><span class="row">' +
    '<select id="wbTrayFilter">' + ['未使用', '候選', '有 QR', '已使用', '全部'].map((f) => '<option' + (f === ui.trayFilter ? ' selected' : '') + '>' + f + '</option>').join('') + '</select>' +
    '<button type="button" class="primary small" id="wbAdd">＋ 加入照片</button><input id="wbFiles" type="file" accept="image/*" multiple hidden></span></div>' +
    '<p class="meta" id="wbMsg">也可以直接把照片檔拖到這裡。</p><div class="wb-grid" id="wbGrid"></div>' +
    '<div class="row" style="margin-top:8px"><button type="button" class="small" id="wbClear">清空未使用的照片</button></div></section>' +
    '<section class="wb-side"><div class="card" id="wbCur"></div>' +
    '<div class="card"><div class="row spread"><h2>品項</h2><button type="button" class="small" id="wbSendAll"></button></div>' +
    '<div class="row"><select id="wbItemFilter">' + ['缺照片', '待補照片', '已配好', '全部'].map((f) => '<option>' + f + '</option>').join('') + '</select>' +
    '<input id="wbQ" class="grow1" type="search" placeholder="搜尋名稱、編號"></div><ul class="list wb-items" id="wbItems"></ul></div>' +
    '<a class="btn" href="#/inventory/' + encodeURIComponent(id) + '">回批次</a></section></div>';

  // ---- 照片匣 ----
  const sortedTray = () => tray.slice().sort((x, y) => photoTimeMs(x) - photoTimeMs(y) || String(x.name).localeCompare(String(y.name)));
  const nearCur = () => {
    if (!ui.cur) return new Set();
    const anchors = tray.filter((p) => p.qr === ui.cur || (work.assign[ui.cur] || []).indexOf(p.id) !== -1).map(photoTimeMs).filter(Boolean);
    const out = new Set();
    if (!anchors.length) return out;
    tray.forEach((p) => { const t = photoTimeMs(p); if (t && anchors.some((a) => Math.abs(a - t) <= WB_NEAR_MS)) out.add(p.id); });
    return out;
  };
  const filteredTray = () => {
    const used = usedBy();
    const near = ui.trayFilter === '候選' ? nearCur() : null;
    return sortedTray().filter((p) => {
      const isUsed = !!used[p.id] || !!p.submitId;
      if (ui.trayFilter === '未使用') return !isUsed;
      if (ui.trayFilter === '已使用') return isUsed;
      if (ui.trayFilter === '有 QR') return !!p.qr;
      if (ui.trayFilter === '候選') return near.has(p.id) && !isUsed;
      return true;
    });
  };
  const renderTray = () => {
    if (!alive()) return;
    const used = usedBy();
    const list = filteredTray();
    const unusedN = tray.filter((p) => !used[p.id] && !p.submitId).length;
    $('#wbTrayCount').textContent = '（未使用 ' + unusedN + '／共 ' + tray.length + '）';
    $('#wbGrid').innerHTML = list.map((p) => {
      const u = used[p.id];
      return '<button type="button" class="wb-thumb' + (u ? ' used' : '') + (p.submitId ? ' sent' : '') + '" draggable="true" data-pid="' + esc(p.id) + '" title="' + esc(p.name + ' ' + (p.takenAt || '')) + '">' +
        '<img src="' + thumbUrl(p) + '" alt="">' + (p.qr ? '<span class="wb-qr">QR ' + esc(code(p.qr) || p.qr) + '</span>' : '') +
        (u ? '<span class="wb-used">' + esc(code(u.key)) + '・' + (u.slot + 1) + '</span>' : p.submitId ? '<span class="wb-used">已送出</span>' : '') + '</button>';
    }).join('') || '<p class="muted">' + (tray.length ? '這個篩選沒有照片。' : '還沒有照片。按「加入照片」或把檔案拖進來。') + '</p>';
    $('#wbGrid').querySelectorAll('[data-pid]').forEach((el) => {
      el.onclick = () => {
        if (ui.cur && ui.target !== null) {
          assign(ui.cur, ui.target, el.dataset.pid, false);
          const a = work.assign[ui.cur];
          const nextEmpty = a.indexOf('');
          ui.target = nextEmpty === -1 ? null : nextEmpty;
          renderAll();
          return;
        }
        openViewer(filteredTray().map((p) => p.id), el.dataset.pid);
      };
      el.ondragstart = (ev) => { ev.dataTransfer.setData('text/x-photo', el.dataset.pid); ev.dataTransfer.effectAllowed = 'move'; };
    });
  };

  // ---- 目前品項 ----
  const defaultResult = (k) => (itemState(k) === '待補照片' && latest[k]['結果']) || INVENTORY_RESULTS[type][0];
  const fieldsOf = (k) => {
    if (!ui.fields[k]) ui.fields[k] = { result: defaultResult(k), location: currentLocation(byKey[k] || {}), quantity: byKey[k] ? byKey[k]['帳面數量'] || '' : '', shortReason: '', note: (latest[k] && latest[k]['備註']) || '' };
    return ui.fields[k];
  };
  const renderCur = () => {
    if (!alive()) return;
    const box = $('#wbCur');
    const k = ui.cur;
    if (!k) { box.innerHTML = '<p class="muted">從下面的清單選一個品項。</p>'; return; }
    const r = byKey[k];
    const slots = slotsOf(k);
    const a = work.assign[k] || [];
    const sg = work.suggest[k] || [];
    const f = fieldsOf(k);
    const byId = {};
    tray.forEach((p) => { byId[p.id] = p; });
    box.innerHTML = '<div class="row spread"><strong>' + esc(assetName(type, r)) + '</strong>' + (inventoryChips(latest[k]) || '<span class="chip warn">未盤</span>') + localInvChip(id, type, k) + '</div>' +
      '<div class="meta">' + esc(code(k)) + '｜' + esc(currentLocation(r) || '位置未填') + (r['保管人姓名'] ? '｜' + esc(r['保管人姓名']) : '') + '</div>' +
      '<div class="slots">' + slots.map((name, i) => {
        const p = a[i] ? byId[a[i]] : null;
        return '<div class="slot"><div class="slot-img wb-slot' + (ui.target === i ? ' target' : '') + (p && sg[i] ? ' suggested' : '') + '" data-slot="' + i + '">' +
          (p ? '<img src="' + thumbUrl(p) + '" alt="">' : '<span class="muted">' + (i + 1) + ' ' + esc(name) + '</span>') + '</div>' +
          '<div class="row">' + (p ? (sg[i] ? '<button type="button" class="small primary" data-accept="' + i + '">採用</button>' : '') +
            '<button type="button" class="small" data-unset="' + i + '">移除</button>' : '<span class="meta">' + (ui.target === i ? '點左邊照片放進來' : '點格子後選照片') + '</span>') + '</div></div>';
      }).join('') + '</div>' +
      (type === 'CUSTODY' ? '<label>實際數量（帳面 ' + esc(r['帳面數量']) + '）<input id="wbQty" type="number" min="0" value="' + esc(f.quantity) + '"></label>' : '') +
      '<label>結果<select id="wbResult">' + INVENTORY_RESULTS[type].map((x) => '<option' + (x === f.result ? ' selected' : '') + '>' + x + '</option>').join('') + '</select></label>' +
      '<label>目前位置<input id="wbLoc" value="' + esc(f.location) + '"></label>' +
      (assignedCount(k) && assignedCount(k) < slots.length ? '<label>照片不足的原因（送 Super 核可）<input id="wbShort" value="' + esc(f.shortReason) + '" placeholder="例：在機櫃內拍不到廠牌型號"></label>' : '') +
      '<div class="row" style="margin-top:10px;justify-content:flex-end"><button type="button" id="wbNext">下一件 →</button>' +
      '<button type="button" class="primary" id="wbSend"' + (assignedCount(k) && !localInvState(id, type, k) ? '' : ' disabled') + '>送出這件（Enter）</button></div>';
    const bind = (sel, field) => { if ($(sel)) $(sel).oninput = () => { f[field] = $(sel).value; }; };
    bind('#wbQty', 'quantity'); bind('#wbResult', 'result'); bind('#wbLoc', 'location'); bind('#wbShort', 'shortReason');
    if ($('#wbResult')) $('#wbResult').onchange = () => { f.result = $('#wbResult').value; };
    box.querySelectorAll('[data-slot]').forEach((el) => {
      const i = Number(el.dataset.slot);
      el.onclick = () => {
        if (a[i]) { openViewer(filteredTray().map((p) => p.id).concat(a[i]), a[i]); return; }
        ui.target = ui.target === i ? null : i;
        renderCur();
      };
      el.ondragover = (ev) => { ev.preventDefault(); el.classList.add('over'); };
      el.ondragleave = () => el.classList.remove('over');
      el.ondrop = (ev) => {
        ev.preventDefault();
        el.classList.remove('over');
        const pid = ev.dataTransfer.getData('text/x-photo');
        if (pid) { assign(k, i, pid, false); renderAll(); }
      };
    });
    box.querySelectorAll('[data-accept]').forEach((el) => { el.onclick = () => { work.suggest[k][Number(el.dataset.accept)] = false; saveWork(); renderAll(); }; });
    box.querySelectorAll('[data-unset]').forEach((el) => { el.onclick = () => { unassign(k, Number(el.dataset.unset)); renderAll(); }; });
    $('#wbNext').onclick = () => selectNext();
    $('#wbSend').onclick = () => sendItem(k).then((okSent) => { if (okSent) selectNext(); });
  };

  // ---- 品項清單 ----
  const filteredItems = () => {
    const q = ui.q.trim().toLowerCase();
    return keys.filter((k) => {
      const r = byKey[k];
      if (!r) return false;
      if (q && (assetName(type, r) + ' ' + code(k) + ' ' + k).toLowerCase().indexOf(q) === -1) return false;
      if (ui.itemFilter === '缺照片') return needs(k);
      if (ui.itemFilter === '待補照片') return itemState(k) === '待補照片' && !localInvState(id, type, k);
      if (ui.itemFilter === '已配好') return assignedCount(k) >= slotsOf(k).length && !localInvState(id, type, k);
      return true;
    }).sort((x, y) => (itemState(y) === '待補照片') - (itemState(x) === '待補照片') || String(code(x)).localeCompare(String(code(y)), 'zh-Hant', { numeric: true }));
  };
  const readyKeys = () => keys.filter((k) => byKey[k] && assignedCount(k) >= slotsOf(k).length && !localInvState(id, type, k) && !(work.suggest[k] || []).some(Boolean));
  const renderItems = () => {
    if (!alive()) return;
    const list = filteredItems();
    const ready = readyKeys();
    $('#wbSendAll').textContent = '送出全部配好的（' + ready.length + '）';
    $('#wbSendAll').disabled = !ready.length;
    $('#wbItems').innerHTML = list.slice(0, 300).map((k) => {
      const n = slotsOf(k).length;
      const c = assignedCount(k);
      const dots = new Array(n).fill(0).map((_, i) => (work.assign[k] || [])[i] ? ((work.suggest[k] || [])[i] ? '◌' : '●') : '○').join('');
      return '<li class="' + (k === ui.cur ? 'on' : '') + '" data-key="' + esc(k) + '" data-drop="1"><strong>' + esc(assetName(type, byKey[k])) + '</strong> <span class="wb-dots" title="已配 ' + c + '／' + n + '">' + dots + '</span>' +
        '<div class="meta">' + esc(code(k)) + '｜' + esc(currentLocation(byKey[k]) || '') + '</div><div class="row chips">' +
        (localInvChip(id, type, k) || inventoryChips(latest[k]) || '<span class="chip warn">未盤</span>') + '</div></li>';
    }).join('') + (list.length > 300 ? '<li class="muted">只顯示前 300 件，請用搜尋縮小範圍。</li>' : '') || '<li class="muted">沒有符合的品項。</li>';
    $('#wbItems').querySelectorAll('[data-key]').forEach((el) => {
      el.onclick = () => select(el.dataset.key);
      // 照片直接拖到品項上：放進第一個空格
      el.ondragover = (ev) => { ev.preventDefault(); el.classList.add('over'); };
      el.ondragleave = () => el.classList.remove('over');
      el.ondrop = (ev) => {
        ev.preventDefault();
        el.classList.remove('over');
        const pid = ev.dataTransfer.getData('text/x-photo');
        const k = el.dataset.key;
        if (!pid) return;
        const a = work.assign[k] || new Array(slotsOf(k).length).fill('');
        const i = a.indexOf('');
        if (i === -1) { toast('這件三格都有照片了，請先移除一張', true); return; }
        assign(k, i, pid, false);
        select(k);
      };
    });
  };
  const renderAll = () => { renderTray(); renderCur(); renderItems(); };
  const select = (k) => {
    ui.cur = k;
    const a = work.assign[k] || [];
    const empty = slotsOf(k).findIndex((_, i) => !a[i]);
    ui.target = empty === -1 ? null : empty;
    renderAll();
  };
  const selectNext = () => {
    const list = filteredItems().filter((k) => k !== ui.cur && needs(k));
    if (list.length) select(list[0]); else { ui.cur = null; renderAll(); toast('這個篩選的品項都處理完了'); }
  };

  // ---- 送出 ----
  const sendItem = async (k, quiet) => {
    const r = byKey[k];
    const slots = slotsOf(k);
    const a = work.assign[k] || [];
    const f = fieldsOf(k);
    if ((work.suggest[k] || []).some(Boolean)) { if (!quiet) toast('有虛線的建議照片還沒「採用」，請確認後再送出', true); return false; }
    const byId = {};
    tray.forEach((p) => { byId[p.id] = p; });
    const photos = [];
    a.forEach((pid, i) => { const p = byId[pid]; if (p) photos.push({ slot: i, blob: p.blob, takenAt: p.takenAt, originalName: p.name }); });
    const err = validateInventoryInput(type, r, { result: f.result, photoCount: photos.length, quantity: f.quantity, shortReason: f.shortReason, photoOn: invPhotoOn() });
    if (err) { if (!quiet) toast(assetName(type, r) + '：' + err, true); return false; }
    const item = {
      submitId: newSubmitId(), owner, createdAt: new Date().toISOString(), at: localTimeText(new Date()),
      label: assetName(type, r) + '（' + code(k) + '）', batchName: b['名稱'], status: '待上傳', tries: 0,
      payload: { type, key: k, batchId: id, result: f.result, quantity: f.quantity, location: f.location, note: f.note, shortReason: photos.length < slots.length ? f.shortReason : '' },
      photos,
    };
    const usedIds = a.filter(Boolean);
    const trayRecs = tray.filter((p) => usedIds.indexOf(p.id) !== -1).map((p) => Object.assign(p, { submitId: item.submitId }));
    delete work.assign[k];
    delete work.suggest[k];
    try {
      // 同一個交易：放進上傳佇列、照片標成已送出、清掉這件的配對；交易完成才算存好
      await invTx(['queue', 'tray', 'work'], 'readwrite', (st) => { st.queue.put(item); trayRecs.forEach((p) => st.tray.put(p)); st.work.put(work); });
    } catch (e) {
      work.assign[k] = a;
      trayRecs.forEach((p) => { p.submitId = ''; });
      toast('本機存檔失敗，沒有送出：' + e.message, true);
      return false;
    }
    invQueue.items.push(item);
    delete ui.fields[k];
    queueChanged();
    queueKick();
    if (!quiet) toast('已排入上傳：' + item.label);
    return true;
  };
  $('#wbSendAll').onclick = async () => {
    const ready = readyKeys();
    if (!confirm('送出 ' + ready.length + ' 件配好三張照片的品項？結果用各件右側設定（預設「' + INVENTORY_RESULTS[type][0] + '」，已勾選的照原本勾的）。')) return;
    let n = 0;
    for (const k of ready) { if (await sendItem(k, true)) n++; }
    toast('已排入上傳 ' + n + ' 件' + (n < ready.length ? '，' + (ready.length - n) + ' 件沒送（請逐件檢查）' : ''));
    if (ui.cur && !needs(ui.cur)) ui.cur = null;
    renderAll();
  };

  // ---- 匯入照片 ----
  const importFiles = async (files) => {
    const list = [...files].filter((f) => /^image\//.test(f.type) || /\.(jpe?g|png|heic|heif|webp)$/i.test(f.name));
    if (!list.length) return;
    const seen = new Set(tray.map((p) => p.name + '|' + p.size + '|' + p.lastModified));
    let done = 0, skipped = 0, failed = 0;
    for (const file of list) {
      if (!alive()) return;
      $('#wbMsg').textContent = '匯入中 ' + (done + skipped + failed + 1) + '／' + list.length + '…（可以先開始配對）';
      if (seen.has(file.name + '|' + file.size + '|' + file.lastModified)) { skipped++; continue; }
      try {
        const takenAt = normalizeExifDate(await readExifDate(file));
        const blob = await compressImage(file, 1280, 0.75);
        const thumb = await compressImage(blob, 240, 0.7);
        const rec = { id: 'T' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8), owner, batchId: id, blob, thumb, name: file.name, size: file.size,
          lastModified: file.lastModified, takenAt, addedAt: Date.now(), qr: '', qrChecked: false, submitId: '' };
        await invPut('tray', rec);
        tray.push(rec);
        seen.add(file.name + '|' + file.size + '|' + file.lastModified);
        done++;
        if (done % 10 === 0) renderTray();
      } catch (e) {
        failed++;
      }
    }
    $('#wbMsg').textContent = '匯入 ' + done + ' 張' + (skipped ? '，跳過重複 ' + skipped + ' 張' : '') + (failed ? '，' + failed + ' 張讀不到（iPhone 請設定「最相容」或先轉 JPEG）' : '') + (done ? '。正在背景找 QR 貼紙…' : '。');
    renderTray();
    qrLoop();
  };
  $('#wbAdd').onclick = () => $('#wbFiles').click();
  $('#wbFiles').onchange = () => { const f = $('#wbFiles').files; importFiles(f).then(() => { $('#wbFiles').value = ''; }); };
  const trayBox = $('#wbTray');
  trayBox.ondragover = (ev) => { if (ev.dataTransfer.types.indexOf('Files') !== -1) { ev.preventDefault(); trayBox.classList.add('over'); } };
  trayBox.ondragleave = () => trayBox.classList.remove('over');
  trayBox.ondrop = (ev) => {
    trayBox.classList.remove('over');
    if (!ev.dataTransfer.files.length) return;
    ev.preventDefault();
    importFiles(ev.dataTransfer.files);
  };
  $('#wbTrayFilter').onchange = () => { ui.trayFilter = $('#wbTrayFilter').value; storeSet('wb.trayFilter', ui.trayFilter); renderTray(); };
  $('#wbItemFilter').onchange = () => { ui.itemFilter = $('#wbItemFilter').value; renderItems(); };
  $('#wbQ').oninput = () => { ui.q = $('#wbQ').value; renderItems(); };
  const removePhotos = async (ids) => {
    await invTx(['tray'], 'readwrite', (st) => { ids.forEach((x) => st.tray.delete(x)); });
    ids.forEach((x) => { if (urls.has(x)) { URL.revokeObjectURL(urls.get(x)); urls.delete(x); } });
    tray = tray.filter((p) => ids.indexOf(p.id) === -1);
    Object.keys(work.assign).forEach((k) => work.assign[k].forEach((pid, i) => { if (ids.indexOf(pid) !== -1) unassign(k, i); }));
  };
  $('#wbClear').onclick = async () => {
    const used = usedBy();
    const ids = tray.filter((p) => !used[p.id] && !p.submitId).map((p) => p.id);
    if (!ids.length || !confirm('從照片匣移除 ' + ids.length + ' 張沒有用到的照片？（只刪這台電腦裡的副本，原始檔不受影響）')) return;
    await removePhotos(ids);
    renderAll();
  };

  // ---- 背景找 QR ----
  let qrRunning = false;
  let itemRows = null;
  const qrLoop = async () => {
    if (qrRunning) return;
    qrRunning = true;
    let detect = null;
    try {
      if (window.BarcodeDetector && (await BarcodeDetector.getSupportedFormats()).indexOf('qr_code') !== -1) {
        const d = new BarcodeDetector({ formats: ['qr_code'] });
        detect = async (blob) => { const bmp = await createImageBitmap(blob); const r = await d.detect(bmp); return r.map((x) => x.rawValue); };
      }
    } catch (e) { detect = null; }
    if (!detect) {
      try { if (!window.jsQR) await loadScript(JSQR_URL); } catch (e) { qrRunning = false; return; }
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      detect = async (blob) => {
        const bmp = await createImageBitmap(blob);
        canvas.width = bmp.width; canvas.height = bmp.height;
        ctx.drawImage(bmp, 0, 0);
        const r = jsQR(ctx.getImageData(0, 0, bmp.width, bmp.height).data, bmp.width, bmp.height);
        return r ? [r.data] : [];
      };
    }
    let found = 0;
    for (const p of tray.filter((x) => !x.qrChecked)) {
      if (!alive()) break;
      let key = '';
      try {
        for (const text of await detect(p.blob)) {
          const q = parseQrText(text);
          if (!q) continue;
          let row = null;
          if (q.type === type) row = findRowByScan(type, rows, q.key);
          else if (q.type === 'ITEM' && type === 'FIXED') {
            if (!itemRows) itemRows = (await loadAssets('ITEM')).rows;
            const it = findRowByScan('ITEM', itemRows, q.key);
            if (it && it['資產編號']) row = findRowByScan('FIXED', rows, it['資產編號']);
          }
          if (row) { key = assetKey(type, row); break; }
        }
      } catch (e) { /* 這張讀不到就略過 */ }
      p.qr = key;
      p.qrChecked = true;
      invPut('tray', p).catch(() => {});
      if (key) {
        found++;
        // 放進那件的「編號貼紙」格當建議（那格空著、照片沒被用才放）
        const slots = slotsOf(key);
        const si = Math.max(0, slots.indexOf('編號貼紙'));
        if (!(work.assign[key] || [])[si] && !usedBy()[p.id] && !p.submitId && needs(key)) assign(key, si, p.id, true);
        renderAll();
      }
    }
    qrRunning = false;
    if (alive() && found) $('#wbMsg').textContent = '找到 ' + found + ' 張照片裡的 QR 貼紙，已放進各件的「編號貼紙」格（虛線＝建議，請確認後按「採用」）。篩「候選」可看同一時間拍的照片。';
  };

  // ---- 大圖 ----
  const openViewer = (ids, startId) => {
    let list = ids.filter((x, i) => ids.indexOf(x) === i);
    let idx = Math.max(0, list.indexOf(startId));
    let zoom = 1, tx = 0, ty = 0;
    let bigUrl = null;
    const ov = document.createElement('div');
    ov.className = 'viewer';
    ov.innerHTML = '<div class="vbar"><span class="vinfo"></span><span class="row vslots"></span><span class="row"><button type="button" class="small" data-act="del">移出照片匣</button>' +
      '<button type="button" class="small" data-act="close">關閉（Esc）</button></span></div><div class="vstage"><img alt=""></div>' +
      '<div class="vnav"><button type="button" data-act="prev">←</button><span class="vpos"></span><button type="button" data-act="next">→</button>' +
      '<span class="meta">滾輪或雙指放大、拖曳移動、0 還原；1／2／3 放進目前品項；Enter 送出這件</span></div>';
    document.body.appendChild(ov);
    const img = ov.querySelector('img');
    const stage = ov.querySelector('.vstage');
    const apply = () => { img.style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(' + zoom + ')'; };
    const byId = () => { const m = {}; tray.forEach((p) => { m[p.id] = p; }); return m; };
    const show = () => {
      const m = byId();
      list = list.filter((x) => m[x]);
      if (!list.length) { close(); return; }
      idx = Math.min(idx, list.length - 1);
      const p = m[list[idx]];
      if (bigUrl) URL.revokeObjectURL(bigUrl);
      bigUrl = URL.createObjectURL(p.blob);
      img.src = bigUrl;
      zoom = 1; tx = 0; ty = 0; apply();
      const u = usedBy()[p.id];
      ov.querySelector('.vinfo').innerHTML = '<strong>' + esc(p.name) + '</strong> <span class="meta">' + esc(p.takenAt || '無拍攝時間') + (p.qr ? '｜QR ' + esc(code(p.qr)) : '') +
        (u ? '｜已放在 ' + esc(code(u.key)) + ' 第 ' + (u.slot + 1) + ' 格' : p.submitId ? '｜已送出' : '') + '</span>';
      ov.querySelector('.vpos').textContent = (idx + 1) + '／' + list.length;
      const k = ui.cur;
      ov.querySelector('.vslots').innerHTML = k ? '<span class="meta">放進 ' + esc(code(k)) + '：</span>' + slotsOf(k).map((name, i) =>
        '<button type="button" class="small' + ((work.assign[k] || [])[i] === p.id ? ' primary' : '') + '" data-slot="' + i + '">' + (i + 1) + ' ' + esc(name) + '</button>').join('')
        : '<span class="meta">先在右邊選品項，才能放進格子</span>';
      ov.querySelectorAll('[data-slot]').forEach((x) => { x.onclick = () => put(Number(x.dataset.slot)); });
    };
    const go = (d) => { idx = (idx + d + list.length) % list.length; show(); };
    const put = (i) => {
      const k = ui.cur;
      if (!k) { toast('先在右邊選品項', true); return; }
      if (i >= slotsOf(k).length) return;
      if (byId()[list[idx]].submitId) { toast('這張已經送出了', true); return; }
      assign(k, i, list[idx], false);
      renderAll();
      // 跳到下一張還沒用的
      const used = usedBy();
      const m = byId();
      for (let s = 1; s <= list.length; s++) {
        const j = (idx + s) % list.length;
        if (!used[list[j]] && m[list[j]] && !m[list[j]].submitId) { idx = j; break; }
      }
      show();
    };
    const close = () => {
      document.removeEventListener('keydown', onKey, true);
      if (bigUrl) URL.revokeObjectURL(bigUrl);
      ov.remove();
    };
    const onKey = (ev) => {
      if (!alive()) { close(); return; }
      if (ev.target && /INPUT|SELECT|TEXTAREA/.test(ev.target.tagName)) return;
      const k = ev.key;
      if (k === 'Escape') close();
      else if (k === 'ArrowRight') go(1);
      else if (k === 'ArrowLeft') go(-1);
      else if (/^[1-9]$/.test(k)) put(Number(k) - 1);
      else if (k === '0') { zoom = 1; tx = 0; ty = 0; apply(); }
      else if (k === '+' || k === '=') { zoom = Math.min(8, zoom * 1.25); apply(); }
      else if (k === '-') { zoom = Math.max(1, zoom / 1.25); if (zoom === 1) { tx = 0; ty = 0; } apply(); }
      else if (k === 'Enter' && ui.cur) { sendItem(ui.cur).then((okSent) => { if (okSent) { selectNext(); show(); } }); }
      else if (k === 'Delete' || k === 'Backspace') ov.querySelector('[data-act="del"]').click();
      else return;
      ev.preventDefault();
      ev.stopPropagation();
    };
    document.addEventListener('keydown', onKey, true);
    ov.querySelector('[data-act="close"]').onclick = close;
    ov.querySelector('[data-act="prev"]').onclick = () => go(-1);
    ov.querySelector('[data-act="next"]').onclick = () => go(1);
    ov.querySelector('[data-act="del"]').onclick = async () => {
      const p = byId()[list[idx]];
      if (p.submitId) { toast('這張已經送出，上傳完會自動移除', true); return; }
      await removePhotos([p.id]);
      renderAll();
      show();
    };
    // 縮放：滾輪以游標為中心；拖曳移動；雙指縮放；沒放大時左右滑動換張
    stage.onwheel = (ev) => {
      ev.preventDefault();
      const rect = img.getBoundingClientRect();
      const cx = ev.clientX - rect.left - rect.width / 2, cy = ev.clientY - rect.top - rect.height / 2;
      const nz = Math.min(8, Math.max(1, zoom * (ev.deltaY < 0 ? 1.2 : 1 / 1.2)));
      const k = nz / zoom;
      tx -= cx * (k - 1); ty -= cy * (k - 1);
      zoom = nz;
      if (zoom === 1) { tx = 0; ty = 0; }
      apply();
    };
    const pts = new Map();
    let start = null;
    stage.onpointerdown = (ev) => {
      stage.setPointerCapture(ev.pointerId);
      pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      start = { x: ev.clientX, y: ev.clientY, tx, ty, zoom, dist: pts.size === 2 ? pinchDist() : 0 };
    };
    const pinchDist = () => { const [a, c] = [...pts.values()]; return Math.hypot(a.x - c.x, a.y - c.y) || 1; };
    stage.onpointermove = (ev) => {
      if (!pts.has(ev.pointerId) || !start) return;
      pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (pts.size === 2) {
        if (!start.dist) start.dist = pinchDist();
        zoom = Math.min(8, Math.max(1, start.zoom * pinchDist() / start.dist));
        apply();
      } else if (zoom > 1) {
        tx = start.tx + ev.clientX - start.x; ty = start.ty + ev.clientY - start.y;
        apply();
      }
    };
    stage.onpointerup = stage.onpointercancel = (ev) => {
      const s = start;
      pts.delete(ev.pointerId);
      if (!pts.size && s && s.zoom === 1 && zoom === 1) {
        const dx = ev.clientX - s.x;
        if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
      }
      if (!pts.size) start = null;
    };
    stage.ondblclick = () => { zoom = zoom > 1 ? 1 : 2.5; if (zoom === 1) { tx = 0; ty = 0; } apply(); };
    show();
  };

  // 上傳完成：照片匣移除用到的照片；佇列狀態變了就更新清單
  window.wbOnUploaded = (ids) => {
    if (!alive()) return;
    ids.forEach((x) => { if (urls.has(x)) { URL.revokeObjectURL(urls.get(x)); urls.delete(x); } });
    tray = tray.filter((p) => ids.indexOf(p.id) === -1);
    renderTray();
  };
  invQueue.onChange.push(() => { if (!alive()) return false; renderItems(); renderCur(); return true; });
  const first = filteredItems()[0];
  if (first) select(first); else renderAll();
  qrLoop();
}

// ----- 異常案件 -----

function caseItemHtml(c, managers, withAsset) {
  const open = isCaseOpen(c);
  const type = c['類型'];
  const link = withAsset && ASSET_TYPES[type] ? '<a href="#/asset/' + ASSET_TYPES[type].qr + '/' + encodeURIComponent(c['資產鍵']) + '">' + esc(ASSET_TYPES[type].label + ' ' + c['資產鍵']) + '</a>｜' : '';
  return '<li><div class="row chips"><span class="chip ' + (open ? 'bad' : 'ok') + '">' + esc(c['狀態']) + '</span><strong>' + esc(c['異常類型']) + '</strong>' +
    (c['來源'] && c['來源'] !== '現場' ? '<span class="chip">' + esc(c['來源']) + '</span>' : '') + (c['處理方式'] ? '<span class="chip">' + esc(c['處理方式']) + '</span>' : '') + '</div>' +
    '<div class="meta">' + link + esc(c['案件編號']) + '｜' + esc(c['登記時間']) + ' ' + esc(managerLabel(c['登記人'], managers) || c['登記人']) + '</div>' +
    '<div>' + esc(c['說明']) + '</div>' +
    (open ? '' : '<div class="meta">結案：' + esc(c['處理結果']) + '｜' + esc(c['結案時間']) + ' ' + esc(managerLabel(c['結案人'], managers) || c['結案人']) +
      (c['結案說明'] ? '｜' + esc(c['結案說明']) : '') + '</div>') +
    '<div class="row" style="margin-top:6px"><a class="btn small' + (open ? ' primary' : '') + '" href="#/cases/' + encodeURIComponent(c['案件編號']) + '">' +
      (open ? (can(state.me.role, 'case.close') ? '處理／結案' : '處理方式與附件') : '查看／L04') + '</a></div></li>';
}

async function viewCases(view) {
  view.innerHTML = '<h1>異常案件</h1><p class="muted">載入中…</p>';
  let data;
  try {
    data = await apiView('case.list', {}, () => viewCases(view));
  } catch (e) {
    view.innerHTML = '<h1>異常案件</h1><div class="card"><p>' + esc(e.message) + '</p></div>';
    return;
  }
  const open = data.cases.filter(isCaseOpen);
  const closed = data.cases.filter((c) => !isCaseOpen(c));
  view.innerHTML = '<h1>異常案件</h1><p class="meta muted">登記：在資產頁或盤點批次頁按「登記異常」，資產會自動停借。' +
    (can(state.me.role, 'case.close') ? '結案後解除停借（結果為報廢則改報廢）。' : '結案由 Super 執行。') + '</p>' +
    '<div class="card"><h2>未結案（處理中、待裁定 ' + open.length + '）</h2><ul class="list">' + (open.map((c) => caseItemHtml(c, data.managers, true)).join('') || '<li class="muted">沒有處理中的案件。</li>') + '</ul></div>' +
    (closed.length ? '<details><summary>已結案（' + closed.length + '）</summary><div class="card"><ul class="list">' + closed.map((c) => caseItemHtml(c, data.managers, true)).join('') + '</ul></div></details>' : '');
}

/** 登記異常。preset：{ caseType, description, source, sourceId }。 */
function openCaseDialog(type, row, preset, done) {
  const dlg = $('#dialog');
  const form = $('#dialogForm');
  form.innerHTML = '<h2>登記異常：' + esc(assetName(type, row)) + '</h2><div class="meta">' + esc(type === 'CUSTODY' ? row['材料編號'] : type === 'ITEM' ? (row['系所編號'] || row['物品ID']) : row['資產編號']) +
    '｜目前狀態 ' + esc(assetStatus(row)) + (assetStatus(row) === '在庫' ? '→ 登記後停借' : '') + '</div>' +
    '<label for="cType">異常類型</label><select id="cType">' + CASE_TYPES.map((t) => '<option' + (t === preset.caseType ? ' selected' : '') + '>' + t + '</option>').join('') + '</select>' +
    '<label for="cDesc">說明（必填）</label><textarea id="cDesc" rows="3">' + esc(preset.description || '') + '</textarea>' +
    '<div class="row" style="margin-top:14px;justify-content:flex-end"><button value="cancel" formnovalidate>取消</button><button type="button" class="primary" id="cGo">登記</button></div>';
  dlg.showModal();
  $('#cGo').onclick = async (ev) => {
    if (!$('#cDesc').value.trim()) { toast('請填寫說明', true); return; }
    ev.target.disabled = true;
    try {
      const c = await api('case.open', { type, key: assetKey(type, row), caseType: $('#cType').value, description: $('#cDesc').value, source: preset.source || '現場', sourceId: preset.sourceId || '' });
      dlg.close();
      toast('已登記 ' + c['案件編號']);
      if (state.assets) delete state.assets[type];
      done();
    } catch (e) {
      ev.target.disabled = false;
      toast(e.message, true);
    }
  };
}

// ----- 臨時借用（建檔期間）-----
// 管理者代填；物品可自由輸入或從已建檔資產帶入（只帶資料，不改資產狀態）。設定關掉後不能新增。

function downloadCsv(text, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

function tempItemsText(items, max) {
  const names = items.map((i) => (i['編號'] ? i['編號'] + ' ' : '') + i['名稱'] + (i['數量'] > 1 ? ' ×' + i['數量'] : ''));
  return names.slice(0, max).join('、') + (names.length > max ? ' 等 ' + names.length + ' 項' : '');
}

async function viewTempList(view) {
  view.innerHTML = '<h1>臨時借用</h1><p class="muted">載入中…</p>';
  let data;
  try { data = await apiView('temp.list', {}, () => viewTempList(view)); } catch (e) {
    view.innerHTML = '<h1>臨時借用</h1><div class="card"><p>' + esc(e.message) + '</p></div>';
    return;
  }
  const today = taipeiToday();
  const tabs = [TEMP_OUT, TEMP_RETURNED, TEMP_VOID];
  const tab = tabs.indexOf(storeGet('asset.tempTab')) === -1 ? TEMP_OUT : storeGet('asset.tempTab');
  const st = data.stats;
  const isSuper = can(state.me.role, 'system.manage');
  view.innerHTML = '<div class="row spread"><h1>臨時借用</h1>' + (data.enabled ? '<a class="btn primary" href="#/temp/new">新增臨時借用</a>' : '') + '</div>' +
    '<div class="intro">' + icon('info', true) + '<span>建檔期間用：物品可以直接打字，也可以從已建檔的資產帶入（只帶資料，不改資產狀態）。印出臨時借用單請借用人簽名；正式上線後可用下方統計與匯出對帳。</span></div>' +
    (data.enabled ? '' : '<div class="card"><strong>臨時借用已停用</strong><div class="meta">不能新增；舊單仍可查詢、修改、歸還。</div></div>') +
    '<div class="stats"><div class="stat"><strong class="accent">' + st.open + '</strong><span>借出中（張）</span></div>' +
    '<div class="stat"><strong class="' + (st.overdue ? 'bad' : '') + '">' + st.overdue + '</strong><span>逾期（張）</span></div>' +
    '<div class="stat"><strong>' + st.qtyOut + '</strong><span>借出中物品（件）</span></div></div>' +
    '<div class="tabs" style="margin-top:12px">' + tabs.map((t) => '<button type="button" data-tab="' + t + '" class="' + (t === tab ? 'on' : '') + '">' + t + ' ' +
      data.loans.filter((l) => l['狀態'] === t).length + '</button>').join('') + '</div>' +
    '<div class="card"><input id="tmQ" type="search" placeholder="單號、借用人、學號、物品…"></div><div id="tmList"></div>' +
    '<details class="card"><summary><strong>借出中物品統計</strong>（依名稱＋規格，對帳用）</summary>' +
    (st.groups.length ? '<table class="grid-table"><colgroup><col><col style="width:12%"><col style="width:14%"><col style="width:14%"><col style="width:26%"></colgroup>' +
      '<thead><tr><th>名稱／規格</th><th>件數</th><th>已建檔</th><th>未建檔</th><th>單號</th></tr></thead><tbody>' +
      st.groups.map((g) => '<tr><td>' + esc(g.name) + (g.spec ? '<div class="meta">' + esc(g.spec) + '</div>' : '') + (g.codes.length ? '<div class="meta">' + esc(g.codes.join('、')) + '</div>' : '') +
        '</td><td><strong>' + g.qty + '</strong></td><td>' + g.linked + '</td><td>' + (g.free ? '<strong style="color:var(--warn)">' + g.free + '</strong>' : 0) + '</td><td>' +
        g.loans.map((id) => '<a href="#/temp/' + encodeURIComponent(id) + '">' + esc(id) + '</a>').join('<br>') + '</td></tr>').join('') + '</tbody></table>'
      : '<p class="muted">目前沒有借出中的物品。</p>') + '</details>' +
    '<div class="row"><button type="button" id="tmCsv">匯出全部明細 CSV</button>' +
    (isSuper ? '<button type="button" class="' + (data.enabled ? 'danger' : 'primary') + '" id="tmToggle">' + (data.enabled ? '停用臨時借用' : '重新啟用臨時借用') + '</button>' : '') + '</div>';
  view.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => { storeSet('asset.tempTab', b.dataset.tab); viewTempList(view); }; });
  const draw = () => {
    const words = $('#tmQ').value.toLowerCase().split(/\s+/).filter(Boolean);
    const list = data.loans.filter((l) => l['狀態'] === tab).filter((l) => {
      const text = [l['單號'], l['借用人姓名'], l['學號或職號'], l['系所單位']].concat(l.items.map((i) => i['名稱'] + ' ' + i['編號'])).join(' ').toLowerCase();
      return words.every((w) => text.indexOf(w) !== -1);
    });
    $('#tmList').innerHTML = '<div class="card"><ul class="list">' + (list.map((l) => '<li><a href="#/temp/' + encodeURIComponent(l['單號']) + '" style="color:inherit;text-decoration:none">' +
      '<div class="row spread"><strong>' + esc(l['單號']) + ' ' + esc(l['借用人姓名']) + '</strong>' +
      (tempIsOverdue(l, today) ? '<span class="chip bad">逾期</span>' : '<span class="chip">' + esc(l['狀態']) + '</span>') + '</div>' +
      '<div class="meta">' + esc(l['借出日']) + ' ～ ' + esc(l['預計歸還日']) + (l['歸還日'] ? '｜歸還 ' + esc(l['歸還日']) : '') + (l['系所單位'] ? '｜' + esc(l['系所單位']) : '') + '</div>' +
      '<div class="meta">' + esc(tempItemsText(l.items, 4)) + '</div></a></li>').join('') || '<li class="muted">沒有臨時借用單</li>') + '</ul></div>';
  };
  $('#tmQ').oninput = draw;
  draw();
  $('#tmCsv').onclick = () => {
    const cols = ['單號', '狀態', '借用人姓名', '學號或職號', '系所單位', '手機', 'Email', '借出日', '預計歸還日', '歸還日', '名稱', '規格', '編號', '類型', '數量', '已還', '物品備註', '經手人', '作廢原因'];
    const rows = [];
    data.loans.slice().reverse().forEach((l) => l.items.forEach((i) => rows.push(Object.assign({}, l, {
      '名稱': i['名稱'], '規格': i['規格'], '編號': i['編號'], '類型': i['類型'] ? ASSET_TYPES[i['類型']].label : '未建檔', '數量': i['數量'], '已還': i['已還'], '物品備註': i['備註'],
    }))));
    downloadCsv(logCsv(cols, rows), '臨時借用_' + today.replace(/-/g, '') + '.csv');
  };
  if ($('#tmToggle')) $('#tmToggle').onclick = async (ev) => {
    ev.target.disabled = true;
    try {
      await api('temp.setEnabled', { on: !data.enabled });
      state.me.temp = !data.enabled;
      storeSet(ME_KEY, JSON.stringify(state.me));
      toast(data.enabled ? '已停用臨時借用' : '已重新啟用臨時借用');
      viewTempList(view);
    } catch (e) { ev.target.disabled = false; toast(e.message, true); }
  };
}

async function viewTempEdit(view, params) {
  const id = params && params[0];
  let loan, enabled = true;
  if (id) {
    view.innerHTML = '<h1>臨時借用 ' + esc(id) + '</h1><p class="muted">載入中…</p>';
    try {
      // 編輯畫面不用畫面快取：背景更新重畫會把正在填的內容洗掉
      const data = await api('temp.get', { id });
      loan = data.loan;
      enabled = data.enabled;
    } catch (e) {
      view.innerHTML = '<h1>臨時借用</h1><div class="card"><p>' + esc(e.message) + '</p></div><a class="btn" href="#/temp">回臨時借用</a>';
      return;
    }
  } else {
    const today = taipeiToday();
    loan = { '身分': LOAN_IDENTITY_STUDENT, '借出日': today, '預計歸還日': reapplyDates({}, today).to, '狀態': '', items: [{ '名稱': '', '數量': 1 }], files: [] };
    enabled = state.me.temp !== false;
  }
  renderTempEdit(view, loan, enabled);
}

function renderTempEdit(view, loan, enabled) {
  const id = loan['單號'] || '';
  const isVoid = loan['狀態'] === TEMP_VOID;
  const items = (loan.items || []).map((i) => Object.assign({}, i));
  if (!items.length) items.push({ '名稱': '', '數量': 1 });
  const field = (k, label, type, wide) => '<label class="' + (wide ? 'wide' : '') + '">' + label + '<input data-f="' + k + '" type="' + (type || 'text') + '" value="' + esc(loan[k] || '') + '"' + (isVoid ? ' disabled' : '') + '></label>';
  view.innerHTML = '<div class="row spread"><h1>' + (id ? '臨時借用 ' + esc(id) : '新增臨時借用') + '</h1>' + (id ? '<span class="chip ' + (isVoid ? '' : 'accent') + '">' + esc(loan['狀態']) + '</span>' : '') + '</div>' +
    (!id && !enabled ? '<div class="card"><strong>臨時借用已停用，不能新增。</strong></div>' : '') +
    (isVoid ? '<div class="card"><strong>已作廢</strong><div class="meta">原因：' + esc(loan['作廢原因']) + '</div></div>' : '') +
    '<div class="card"><h2>借用人</h2><div class="fgrid tform">' +
    '<label>身分<select data-f="身分"' + (isVoid ? ' disabled' : '') + '>' + LOAN_IDENTITIES.map((x) => '<option' + (x === loan['身分'] ? ' selected' : '') + '>' + x + '</option>').join('') + '</select></label>' +
    field('借用人姓名', '姓名（必填）') + field('學號或職號', '學號或職號') + field('系所單位', '系所單位') + field('手機', '手機', 'tel') + field('分機', '分機') +
    field('Email', 'Email', 'email') + field('指導教授', '指導教授') + field('用途', '用途', 'text', true) + field('使用地點', '使用地點') +
    field('借出日', '借出日（必填）', 'date') + field('預計歸還日', '預計歸還日（必填）', 'date') + field('備註', '備註', 'text', true) + '</div></div>' +
    '<div class="card"><div class="row spread"><h2 style="margin:0">物品</h2>' + (isVoid ? '' : '<button type="button" class="small" id="tAdd">＋ 新增一列</button>') + '</div>' +
    (isVoid ? '' : '<div class="tpick"><input id="tFind" type="search" placeholder="從已建檔帶入：搜尋資產編號、系所編號、材料編號、名稱…" autocomplete="off"><ul class="list" id="tFound"></ul></div>') +
    '<ul class="list" id="tItems"></ul></div>' +
    (id ? '<div class="card"><h2>附件（現況照片、簽好的單）</h2><ul class="list">' + ((loan.files || []).map((f, i) => '<li><button type="button" class="small" data-file="' + esc(f) + '">附件 ' + (i + 1) + '</button></li>').join('') ||
      '<li class="muted">還沒有附件。可拍照或上傳簽好的臨時借用單（照片或 PDF），不強制。</li>') + '</ul>' +
      (isVoid ? '' : '<div class="row" style="margin-top:8px"><button type="button" id="tUp">' + icon('camera', true) + ' 上傳附件</button><input type="file" id="tFile" accept="image/*,application/pdf" hidden></div>') + '</div>' : '') +
    '<div id="tErr" class="meta" style="color:var(--bad);margin:6px 0"></div>' +
    '<div class="row">' + (isVoid || (!id && !enabled) ? '' : '<button type="button" class="primary" id="tSave">' + (id ? '儲存' : '建立並列印') + '</button>') +
    (id ? '<a class="btn" href="#/temp/' + encodeURIComponent(id) + '/print">列印臨時借用單</a>' : '') +
    (id && loan['狀態'] === TEMP_OUT ? '<button type="button" id="tReturnAll">全部歸還</button>' : '') +
    (id && !isVoid ? '<button type="button" class="danger" id="tVoid">作廢</button>' : '') +
    '<a class="btn" href="#/temp">回臨時借用</a></div>';

  const collect = () => {
    const out = {};
    view.querySelectorAll('[data-f]').forEach((el) => { out[el.dataset.f] = el.value; });
    return out;
  };
  const drawItems = () => {
    $('#tItems').innerHTML = items.map((it, i) => '<li class="titem"><div class="row spread"><strong>' + (i + 1) + '.</strong>' +
      (it['類型'] ? '<span class="chip accent">已建檔 ' + esc(ASSET_TYPES[it['類型']].label) + '</span>' : '<span class="chip">未建檔</span>') +
      (isVoid ? '' : '<button type="button" class="small" data-del="' + i + '" aria-label="刪除這列">' + icon('x', true) + '</button>') + '</div>' +
      '<div class="fgrid tform"><label class="wide">名稱<input data-i="' + i + '" data-k="名稱" value="' + esc(it['名稱'] || '') + '"' + (isVoid ? ' disabled' : '') + '></label>' +
      '<label>規格／序號<input data-i="' + i + '" data-k="規格" value="' + esc(it['規格'] || '') + '"' + (isVoid ? ' disabled' : '') + '></label>' +
      '<label>編號<input data-i="' + i + '" data-k="編號" value="' + esc(it['編號'] || '') + '"' + (isVoid ? ' disabled' : '') + '></label>' +
      '<label>數量<input data-i="' + i + '" data-k="數量" type="number" min="1" value="' + esc(it['數量'] || 1) + '"' + (isVoid ? ' disabled' : '') + '></label>' +
      '<label>備註<input data-i="' + i + '" data-k="備註" value="' + esc(it['備註'] || '') + '"' + (isVoid ? ' disabled' : '') + '></label>' +
      (id ? '<label class="radio"><input type="checkbox" data-i="' + i + '" data-k="已還"' + (it['已還'] === '是' ? ' checked' : '') + (isVoid ? ' disabled' : '') + '> 已歸還</label>' : '') +
      '</div></li>').join('');
    $('#tItems').querySelectorAll('[data-k]').forEach((el) => {
      el.oninput = el.onchange = () => {
        const it = items[+el.dataset.i];
        it[el.dataset.k] = el.type === 'checkbox' ? (el.checked ? '是' : '') : el.value;
      };
    });
    $('#tItems').querySelectorAll('[data-del]').forEach((b) => {
      b.onclick = () => { items.splice(+b.dataset.del, 1); if (!items.length) items.push({ '名稱': '', '數量': 1 }); drawItems(); };
    });
  };
  drawItems();
  if ($('#tAdd')) $('#tAdd').onclick = () => { items.push({ '名稱': '', '數量': 1 }); drawItems(); };

  // 從已建檔帶入：第一次聚焦時載入三種清單（之後用記住的）
  if ($('#tFind')) {
    let pool = null;
    const load = async () => {
      if (pool) return pool;
      $('#tFound').innerHTML = '<li class="muted">載入已建檔資料…</li>';
      const types = ['ITEM', 'FIXED', 'CUSTODY'];
      const lists = await Promise.all(types.map((t) => loadAssets(t).catch(() => ({ rows: [] }))));
      pool = [];
      types.forEach((t, k) => (lists[k].rows || []).forEach((r) => {
        if (assetStatus(r) === '報廢') return;
        const code = t === 'ITEM' ? (r['系所編號'] || r['物品ID']) : t === 'FIXED' ? r['資產編號'] : (r['材料編號'] || '');
        const spec = r['規格'] || r['廠牌規格'] || '';
        pool.push({ t, r, code, name: assetName(t, r) || '', spec, text: [code, assetName(t, r), spec, r['系所編號'], r['物品ID'], r['QR碼'], r['保管人姓名']].join(' ').toLowerCase() });
      }));
      return pool;
    };
    let timer;
    let pickOnEnter = false;
    $('#tFind').onkeydown = (ev) => {
      if (ev.key !== 'Enter') return;
      ev.preventDefault();
      pickOnEnter = true;
      $('#tFind').dispatchEvent(new Event('input'));
    };
    $('#tFind').onfocus = () => { load().then(() => { if (!$('#tFind').value) $('#tFound').innerHTML = ''; }); };
    $('#tFind').oninput = () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const words = $('#tFind').value.toLowerCase().split(/\s+/).filter(Boolean);
        if (!words.length) { $('#tFound').innerHTML = ''; return; }
        const all = await load();
        const hits = all.filter((p) => words.every((w) => p.text.indexOf(w) !== -1)).slice(0, 15);
        $('#tFound').innerHTML = hits.map((p, k) => '<li><button type="button" class="small" data-hit="' + k + '">帶入</button> <span class="code">' + esc(p.code) + '</span> ' +
          esc(p.name) + (p.spec ? ' <span class="meta">' + esc(p.spec) + '</span>' : '') + ' <span class="chip">' + esc(ASSET_TYPES[p.t].label) + '</span></li>').join('') ||
          '<li class="muted">找不到，請直接在下方打字</li>';
        // 掃描器掃貼紙（或打完整編號按 Enter）只找到一件：直接帶入
        const auto = pickOnEnter && hits.length === 1;
        pickOnEnter = false;
        $('#tFound').querySelectorAll('[data-hit]').forEach((b) => {
          b.onclick = () => {
            const p = hits[+b.dataset.hit];
            const row = { '名稱': p.name, '規格': p.spec, '編號': p.code, '類型': p.t, '鍵': assetKey(p.t, p.r), '數量': 1, '備註': '' };
            const blank = items.findIndex((x) => !String(x['名稱'] || '').trim());
            if (blank !== -1) items[blank] = row; else items.push(row);
            drawItems();
            $('#tFind').value = '';
            $('#tFound').innerHTML = '';
            toast('已帶入 ' + (p.code || p.name));
          };
        });
        if (auto) { $('#tFound').querySelector('[data-hit]').click(); beep(true); $('#tFind').focus(); }
      }, 200);
    };
  }

  const save = async (btn, extra) => {
    const payload = Object.assign(collect(), { items: items.map((x) => Object.assign({}, x, extra || {})) });
    if (id) { payload.id = id; payload.version = loan['版本']; }
    const check = validateTempLoan(payload, taipeiToday());
    if (!check.ok) { $('#tErr').innerHTML = check.errors.map(esc).join('<br>'); return; }
    $('#tErr').textContent = '';
    btn.disabled = true;
    try {
      const r = await api('temp.save', payload);
      if (!id) { location.hash = '#/temp/' + encodeURIComponent(r.loan['單號']) + '/print'; return; }
      toast(r.loan['狀態'] === TEMP_RETURNED ? '已儲存（全部歸還）' : '已儲存');
      renderTempEdit(view, r.loan, enabled);
    } catch (e) { btn.disabled = false; $('#tErr').textContent = e.message; }
  };
  if ($('#tSave')) $('#tSave').onclick = (ev) => save(ev.target);
  if ($('#tReturnAll')) $('#tReturnAll').onclick = (ev) => save(ev.target, { '已還': '是' });
  if ($('#tVoid')) $('#tVoid').onclick = () => {
    const dlg = $('#dialog');
    $('#dialogForm').innerHTML = '<h2>作廢 ' + esc(id) + '</h2><label for="tvReason">原因</label><input id="tvReason" maxlength="200" placeholder="例：打錯、沒借成">' +
      '<div class="row" style="margin-top:14px;justify-content:flex-end"><button value="cancel" formnovalidate>取消</button><button type="button" class="danger" id="tvGo">作廢</button></div>';
    dlg.showModal();
    $('#tvGo').onclick = async (ev) => {
      if (!$('#tvReason').value.trim()) { toast('請寫作廢原因', true); return; }
      ev.target.disabled = true;
      try {
        const r = await api('temp.void', { id, version: loan['版本'], reason: $('#tvReason').value });
        dlg.close();
        toast('已作廢');
        renderTempEdit(view, r.loan, enabled);
      } catch (e) { ev.target.disabled = false; toast(e.message, true); }
    };
  };
  view.querySelectorAll('[data-file]').forEach((b) => {
    b.onclick = async () => {
      try {
        const f = await api('temp.file', { id, fileId: b.dataset.file });
        const bin = atob(f.base64); const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        window.open(URL.createObjectURL(new Blob([arr], { type: f.mime })), '_blank');
      } catch (e) { toast(e.message, true); }
    };
  });
  if ($('#tUp')) {
    $('#tUp').onclick = () => $('#tFile').click();
    $('#tFile').onchange = async () => {
      const file = $('#tFile').files[0];
      $('#tFile').value = '';
      if (!file) return;
      try {
        toast('上傳中…');
        let blob = file, mime = file.type;
        if (mime !== 'application/pdf') { blob = await compressImage(file, 2400, 0.85); mime = 'image/jpeg'; }
        const r = await api('temp.attach', { id, base64: await blobToBase64(blob), mime, name: file.name });
        toast('已上傳 ' + r.name);
        viewTempEdit(view, [id]);
      } catch (e) { toast(e.message, true); }
    };
  }
}

async function viewTempPrint(view, params) {
  view.innerHTML = '<p class="muted">載入中…</p>';
  let data;
  try { data = await apiView('temp.get', { id: params[0] }); } catch (e) {
    view.innerHTML = '<div class="card"><p>' + esc(e.message) + '</p></div>';
    return;
  }
  const l = data.loan;
  view.innerHTML = tempSlipHtml(l, data.unit) +
    '<div class="row no-print" style="margin-top:12px"><button type="button" class="primary" id="slipPrint">列印臨時借用單</button>' +
    '<a class="btn" href="#/temp/' + encodeURIComponent(l['單號']) + '">回臨時借用單</a><a class="btn" href="#/temp">回臨時借用</a></div>';
  view.querySelectorAll('.slip-page').forEach((p, i) => { if (i) p.classList.add('pb'); });
  $('#slipPrint').onclick = () => window.print();
  drawSlipQrs(view);
}

/** 臨時借用單（A4 直式，版面同借用申請單）：第 1 頁固定一頁，物品超過 6 列只印概要，細項從第 2 頁起。 */
function tempSlipHtml(l, unitName) {
  const id = l['單號'];
  const staff = l['身分'] === LOAN_IDENTITY_STAFF;
  const items = l.items || [];
  const plan = loanSlipPages(items);
  const total = 1 + plan.pages.length;
  const qty = items.reduce((n, i) => n + (+i['數量'] || 1), 0);
  const pageNo = (n) => '第 ' + n + '／' + total + ' 頁 <span class="en">Page ' + n + ' of ' + total + '</span>';
  const f = (label, value, wide) => '<div class="f' + (wide ? ' wide' : '') + '"><span class="k">' + label + '</span><span class="v">' + value + '</span></div>';
  const days = l['借出日'] && l['預計歸還日'] ? daysBetween(l['借出日'], l['預計歸還日']) : 0;
  const cells = [
    f(bi('身分'), l['身分'] ? esc(l['身分']) + ' <span class="en">' + esc(EN[l['身分']] || '') + '</span>' : ''),
    f(bi('系所單位'), esc(l['系所單位'] || '')),
    f(bi('借用人姓名'), esc(l['借用人姓名'] || '')),
    f(bi('學號或職號'), esc(l['學號或職號'] || '')),
    f('手機／分機 <span class="en">Mobile / Ext.</span>', esc(l['手機'] || '') + (l['分機'] ? ' ／ ' + esc(l['分機']) : '')),
    f('Email', esc(l['Email'] || '')),
  ];
  if (!staff) cells.push(f(bi('指導教授'), esc(l['指導教授'] || '')));
  cells.push(f(bi('使用地點'), esc(l['使用地點'] || '')));
  cells.push(f('借用期間 <span class="en">Period</span>', esc(l['借出日'] || '') + ' ～ ' + esc(l['預計歸還日'] || '') +
    (days > 0 ? '（' + days + ' 天 <span class="en">days</span>）' : ''), cells.length % 2 === 0));
  cells.push(f(bi('用途'), esc(l['用途'] || ''), true));
  if (l['備註']) cells.push(f(bi('備註'), esc(l['備註']), true));

  const colgroup = '<colgroup><col style="width:6%"><col style="width:16%"><col><col style="width:8%"><col style="width:11%"><col style="width:12%"><col style="width:11%"></colgroup>';
  const itemTable = (rows) => '<table class="grid-table slip-items">' + colgroup +
    '<thead><tr><th>#</th><th>編號 <span class="en">No.</span></th><th>名稱／規格 <span class="en">Item</span></th><th>數量 <span class="en">Qty</span></th>' +
    '<th>借出核對 <span class="en">Checked</span></th><th>歸還日期 <span class="en">Returned</span></th><th>歸還經手 <span class="en">Staff</span></th></tr></thead><tbody>' +
    rows.map((r) => '<tr><td>' + r.no + '</td><td><strong>' + esc(r.d['編號'] || '') + '</strong></td><td>' + esc(r.d['名稱']) +
      (r.d['規格'] ? '<div class="meta">' + esc(r.d['規格']) + '</div>' : '') + (r.d['備註'] ? '<div class="meta">' + esc(r.d['備註']) + '</div>' : '') +
      '</td><td>' + esc(r.d['數量']) + '</td><td></td><td>' + (r.d['已還'] === '是' ? esc(l['歸還日'] || '已還') : '') + '</td><td></td></tr>').join('') + '</tbody></table>';
  let body;
  if (plan.inline) body = itemTable(plan.rows);
  else {
    const sum = [];
    items.forEach((i) => {
      let g = sum.find((x) => x.name === i['名稱'] && x.spec === (i['規格'] || ''));
      if (!g) { g = { name: i['名稱'], spec: i['規格'] || '', qty: 0 }; sum.push(g); }
      g.qty += +i['數量'] || 1;
    });
    body = '<table class="grid-table slip-sum"><colgroup><col><col style="width:14%"></colgroup><thead><tr><th>名稱／規格 <span class="en">Item</span></th><th>數量 <span class="en">Qty</span></th></tr></thead><tbody>' +
      sum.slice(0, 6).map((g) => '<tr><td>' + esc(g.name) + (g.spec ? '<div class="meta">' + esc(g.spec) + '</div>' : '') + '</td><td><strong>' + g.qty + '</strong></td></tr>').join('') +
      (sum.length > 6 ? '<tr><td colspan="2">… 另有 ' + (sum.length - 6) + ' 種 <span class="en">' + (sum.length - 6) + ' more kinds</span></td></tr>' : '') + '</tbody></table>' +
      '<div class="slip-see">借用細項共 ' + items.length + ' 項，詳第 2' + (total > 2 ? '～' + total : '') + ' 頁' +
      '<span class="en">Itemized list of ' + items.length + ' lines on page' + (total > 2 ? 's 2–' + total : ' 2') + '</span></div>';
  }
  const head = (n, sub) => '<div class="slip-head"><div class="slip-qr" data-qr="' + esc(loanQrUrl(id)) + '" aria-label="QR"></div>' +
    '<div class="slip-title"><h1>' + esc(unitName || '') + ' 設備臨時借用單' + (sub ? '<small>' + sub + '</small>' : '') +
    '<span class="en">' + esc(EN[unitName] || '') + ' — Temporary Equipment Loan Form</span></h1>' +
    '<div class="meta">單號 <span class="en">No.</span>：<strong class="slip-id">' + esc(id) + '</strong>　經手人 <span class="en">Issued by</span>：' + esc(l['經手人'] || '') + '</div></div>' +
    '<div class="slip-form">表單 COIC-T01<br>版本 2026.12<br>' + pageNo(n) + '</div></div>';
  const page1 = '<div class="slip-page">' + head(1, '') +
    '<div class="meta slip-unit">本單為系統建檔期間的臨時借用紀錄。<span class="en">Temporary loan record used while the equipment inventory is being set up.</span>' +
    (l['狀態'] === TEMP_VOID ? '<br><strong>已作廢 VOID</strong>：' + esc(l['作廢原因']) : '') + '</div>' +
    '<h2 class="slip-h">一、借用人資料 <span class="en">Borrower</span></h2><div class="slip-info">' + cells.join('') + '</div>' +
    '<h2 class="slip-h">二、借用物品 <span class="en">Items</span>（共 ' + qty + ' 件 <span class="en">' + qty + ' pcs</span>）</h2>' + body +
    '<p class="meta slip-terms">借用人同意妥善使用並於預計歸還日前歸還，不得轉借他人；遺失或損壞應立即通知系辦，並依規定賠償。' +
    '<span class="en" style="display:block">The borrower shall use the equipment with care, return it by the due date and not lend it to others. Report any loss or damage to the office immediately; compensation follows university rules.</span></p>' +
    '<h2 class="slip-h">三、簽名 <span class="en">Signatures</span></h2>' +
    '<div class="signs"><div>借用人簽名 <span class="en">Borrower</span><span></span></div>' +
    (staff ? '<div class="na">指導教授 <span class="en">Advisor</span><span>不適用 N/A</span></div>' : '<div>指導教授 <span class="en">Advisor</span><span></span></div>') +
    '<div>借出經手人 <span class="en">Issued by</span><span></span></div><div>借出日期 <span class="en">Date</span><span></span></div>' +
    '<div>歸還經手人 <span class="en">Received by</span><span></span></div><div>全部歸還日期 <span class="en">All returned</span><span></span></div></div></div>';
  const more = plan.pages.map((rows, i) => '<div class="slip-page">' + head(i + 2, '借用細項 <span class="en">Item List</span>') +
    '<div class="meta slip-unit">借用人 <span class="en">Borrower</span>：<strong>' + esc(l['借用人姓名'] || '') + '</strong> ' + esc(l['學號或職號'] || '') +
    '　第 ' + rows[0].no + '～' + rows[rows.length - 1].no + ' 項，共 ' + items.length + ' 項</div>' + itemTable(rows) + '</div>').join('');
  return '<div class="slip">' + page1 + more + '</div>';
}

// ----- 借用記錄表 L02（M2-10）-----
// 定期輸出的固定資產借用／送修紀錄清冊：選期間與條件 → 預覽（憑證缺漏提醒）→ 建立輸出紀錄並列印 → 上傳簽好的掃描檔。

function openBase64File(f) {
  const bin = atob(f.base64); const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  window.open(URL.createObjectURL(new Blob([arr], { type: f.mime })), '_blank');
}

async function uploadPicked(file, action, payload) {
  let blob = file, mime = file.type;
  if (mime !== 'application/pdf') { blob = await compressImage(file, 2400, 0.85); mime = 'image/jpeg'; }
  return api(action, Object.assign({}, payload, { base64: await blobToBase64(blob), mime, name: file.name }));
}

async function viewL02(view, params, filter) {
  view.innerHTML = '<h1>借用記錄表</h1><p class="muted">載入中…</p>';
  let data;
  try { data = await api('l02.data', filter || {}); } catch (e) {
    view.innerHTML = '<h1>借用記錄表</h1><div class="card"><p>' + esc(e.message) + '</p></div>';
    return;
  }
  const f = data.filter;
  const s = data.summary;
  const ay = academicYearStart(data.today);
  const prevAy = (+ay.slice(0, 4) - 1) + '-08-01';
  const opt = (list, cur, all) => '<option value="">' + all + '</option>' + list.map((o) => '<option value="' + esc(o.code) + '"' + (o.code === cur ? ' selected' : '') + '>' +
    esc(o.code + (o.name ? ' ' + o.name : '')) + '</option>').join('');
  const missing = [];
  data.groups.forEach((g) => g.rows.forEach((r) => { if (!r['已上傳']) missing.push({ g, r }); }));
  view.innerHTML = '<h1>借用記錄表</h1>' +
    '<div class="intro">' + icon('info', true) + '<span>學校「儀器設備校內/校外借用記錄表」（COIC-L02）：每學年配合年度盤點輸出一次。期間內有交集的借用、送修紀錄每筆一列（期間前借出、期間內歸還或期末仍借出都算），本期沒有紀錄的資產不印；頁底只有製表人簽名，每筆的簽名在原始憑證上。</span></div>' +
    '<div class="card"><div class="fgrid tform">' +
    '<label>期間起<input id="l2From" type="date" value="' + esc(f.from) + '"></label><label>期間迄<input id="l2To" type="date" value="' + esc(f.to) + '"></label>' +
    '<label>保管人<select id="l2Cust">' + opt(data.options.custodians, f.custodian, '全部') + '</select></label>' +
    '<label>部門<select id="l2Dept">' + opt(data.options.depts, f.dept, '全部') + '</select></label>' +
    '<label>事件<select id="l2Ev"><option value="">借用與送修</option>' + FR_EVENTS.map((x) => '<option' + (x === f.event ? ' selected' : '') + '>' + x + '</option>').join('') + '</select></label></div>' +
    '<div class="row" style="margin-top:8px"><button type="button" class="small" data-p="' + data.defaultPeriod.from + '|' + data.defaultPeriod.to + '">上次輸出隔天～今天</button>' +
    '<button type="button" class="small" data-p="' + ay + '|' + data.today + '">本學年至今</button>' +
    '<button type="button" class="small" data-p="' + prevAy + '|' + (+ay.slice(0, 4)) + '-07-31">上學年</button>' +
    '<button type="button" class="primary" id="l2Go">預覽</button></div></div>' +
    '<div class="stats"><div class="stat"><strong class="accent">' + s.assets + '</strong><span>資產（件）</span></div><div class="stat"><strong>' + s.records + '</strong><span>紀錄（筆）</span></div>' +
    '<div class="stat"><strong>' + s.borrow + '／' + s.repair + '</strong><span>借用／送修</span></div><div class="stat"><strong class="' + (s.missing ? 'bad' : '') + '">' + s.missing + '</strong><span>憑證未上傳</span></div>' +
    '<div class="stat"><strong>' + s.open + '</strong><span>期末仍進行中</span></div></div>' +
    (missing.length ? '<details class="card"><summary><strong style="color:var(--bad)">憑證未上傳 ' + missing.length + ' 筆</strong>（輸出前建議先補上傳）</summary><ul class="list">' +
      missing.map((m) => '<li><a href="#/fixed/' + encodeURIComponent(m.g.asset['資產編號']) + '">' + esc(m.g.asset['資產編號']) + ' ' + esc(m.g.asset['名稱']) + '</a>' +
        '<div class="meta">' + esc(m.r['紀錄編號']) + '｜' + esc(m.r['事件']) + '｜' + esc(m.r['憑證']) +
        (m.r['來源'] === FR_SOURCE_LOAN_A ? '（到借用單上傳簽好的單）' : '（到該資產的借用與送修紀錄上傳）') + '</div></li>').join('') + '</ul></details>' : '') +
    '<div class="row"><button type="button" class="primary" id="l2Make"' + (s.assets ? '' : ' disabled') + '>建立輸出紀錄並列印</button>' +
    '<span class="meta muted">會產生輸出編號（O日期-序號），之後可重印並上傳簽好的掃描檔</span></div>' +
    '<div class="card"><h2>歷次輸出</h2><ul class="list">' + (data.outputs.map((o) => '<li><div class="row spread"><a href="#/l02/out/' + encodeURIComponent(o['輸出編號']) + '"><strong>' +
      esc(o['輸出編號']) + '</strong></a><span class="chip ' + (o['掃描檔'] ? 'ok' : 'warn') + '">' + (o['掃描檔'] ? '已上傳簽名掃描' : '待上傳簽名掃描') + '</span></div>' +
      '<div class="meta">' + esc(o['期間起']) + ' ～ ' + esc(o['期間迄']) + '｜' + esc(o['件數']) + ' 件 ' + esc(o['筆數']) + ' 筆｜憑證未上傳 ' + esc(o['憑證未上傳']) + '｜製表 ' + esc(o['製表人']) + '</div></li>').join('') ||
      '<li class="muted">還沒有輸出過</li>') + '</ul></div>' +
    (s.assets ? '<h2 class="no-print">預覽</h2>' + l02Html(data.groups, { unit: data.unit, from: f.from, to: f.to, outputId: '', preparer: '' }) : '');
  const read = () => ({ from: $('#l2From').value, to: $('#l2To').value, custodian: $('#l2Cust').value, dept: $('#l2Dept').value, event: $('#l2Ev').value });
  view.querySelectorAll('[data-p]').forEach((b) => { b.onclick = () => { const [a, z] = b.dataset.p.split('|'); $('#l2From').value = a; $('#l2To').value = z; viewL02(view, params, read()); }; });
  $('#l2Go').onclick = () => viewL02(view, params, read());
  $('#l2Make').onclick = async (ev) => {
    const cur = read();
    ev.target.disabled = true;
    try {
      const r = await api('l02.create', cur);
      location.hash = '#/l02/out/' + encodeURIComponent(r.output['輸出編號']);
    } catch (e) { ev.target.disabled = false; toast(e.message, true); }
  };
  view.querySelectorAll('.slip-page').forEach((p, i) => { if (i) p.classList.add('pb'); });
}

/** 重印某次輸出，並上傳簽好的掃描檔。 */
async function viewL02Output(view, params) {
  const id = params[0];
  view.innerHTML = '<p class="muted">載入中…</p>';
  let data;
  try { data = await api('l02.output', { id }); } catch (e) {
    view.innerHTML = '<div class="card"><p>' + esc(e.message) + '</p></div><a class="btn" href="#/l02">回借用記錄表</a>';
    return;
  }
  const o = data.output;
  const files = String(o['掃描檔'] || '').split(',').filter(Boolean);
  view.innerHTML = '<div class="card no-print"><h2>輸出 ' + esc(o['輸出編號']) + '</h2><div class="meta">期間 ' + esc(o['期間起']) + ' ～ ' + esc(o['期間迄']) + '｜' +
    esc(o['件數']) + ' 件 ' + esc(o['筆數']) + ' 筆｜製表 ' + esc(o['製表人']) + '｜建立 ' + esc(o['建立時間']) + '</div>' +
    '<p class="meta">列印後由製表人簽名，掃描或拍照上傳到這裡。重印時依當時的條件重新整理，之後補上傳的憑證會顯示已上傳。</p>' +
    '<div class="row">' + files.map((f, i) => '<button type="button" class="small" data-file="' + esc(f) + '">簽名掃描 ' + (i + 1) + '</button>').join('') +
    '<button type="button" id="l2Up">' + icon('upload', true) + ' 上傳簽好的掃描檔</button><input type="file" id="l2File" accept="image/*,application/pdf" hidden></div></div>' +
    l02Html(data.groups, { unit: data.unit, from: o['期間起'], to: o['期間迄'], outputId: o['輸出編號'], preparer: o['製表人'] }) +
    '<div class="row no-print" style="margin-top:12px"><button type="button" class="primary" id="slipPrint">列印借用記錄表</button><a class="btn" href="#/l02">回借用記錄表</a></div>';
  view.querySelectorAll('.slip-page').forEach((p, i) => { if (i) p.classList.add('pb'); });
  $('#slipPrint').onclick = () => window.print();
  view.querySelectorAll('[data-file]').forEach((b) => { b.onclick = async () => { try { openBase64File(await api('l02.file', { id, fileId: b.dataset.file })); } catch (e) { toast(e.message, true); } }; });
  $('#l2Up').onclick = () => $('#l2File').click();
  $('#l2File').onchange = async () => {
    const file = $('#l2File').files[0];
    $('#l2File').value = '';
    if (!file) return;
    try { toast('上傳中…'); await uploadPicked(file, 'l02.attach', { id }); toast('已上傳'); viewL02Output(view, params); } catch (e) { toast(e.message, true); }
  };
}

/** 單件資產的借用記錄表（全部期間，不建立輸出紀錄）。 */
async function viewL02Asset(view, params) {
  const key = params[0];
  view.innerHTML = '<p class="muted">載入中…</p>';
  let data;
  try { data = await api('l02.data', { key }); } catch (e) {
    view.innerHTML = '<div class="card"><p>' + esc(e.message) + '</p></div>';
    return;
  }
  const back = '<a class="btn" href="#/fixed/' + encodeURIComponent(key) + '">回借用與送修紀錄</a>';
  if (!data.groups.length) { view.innerHTML = '<div class="card"><p>這件資產還沒有借用或送修紀錄。</p></div>' + back; return; }
  view.innerHTML = l02Html(data.groups, { unit: data.unit, from: '', to: '', outputId: '', preparer: '' }) +
    '<div class="row no-print" style="margin-top:12px"><button type="button" class="primary" id="slipPrint">列印借用記錄表</button>' + back + '</div>';
  view.querySelectorAll('.slip-page').forEach((p, i) => { if (i) p.classList.add('pb'); });
  $('#slipPrint').onclick = () => window.print();
}

/** L02 版面：多件時第一頁彙總（製表人簽在彙總頁），每件一張表、每頁 12 筆，每頁底印輸出編號、財產編號與頁碼。 */
function l02Html(groups, meta) {
  const PER = 12;
  const pages = [];
  const multi = groups.length > 1;
  if (multi) pages.push({ kind: 'sum' });
  groups.forEach((g) => {
    for (let i = 0; i < g.rows.length; i += PER) pages.push({ kind: 'asset', g, rows: g.rows.slice(i, i + PER), first: i === 0, last: i + PER >= g.rows.length });
  });
  const total = pages.length;
  const period = meta.from ? esc(meta.from) + ' ～ ' + esc(meta.to) : '全部期間 All';
  const sign = '<p class="meta" style="margin-top:4mm">上列紀錄經與系統資料及原始憑證核對無誤。<span class="en" style="display:block">The records above have been checked against the system and the original signed documents.</span></p>' +
    '<div class="signs" style="grid-template-columns:1fr 1fr"><div>製表人 <span class="en">Prepared by</span>' + (meta.preparer ? '（' + esc(meta.preparer) + '）' : '') + '<span></span></div>' +
    '<div>日期 <span class="en">Date</span><span></span></div></div>';
  const top = (sub) => '<div class="slip-head noqr"><div class="slip-title"><h1>' + esc(meta.unit || '') + ' 儀器設備校內／校外借用記錄表' + (sub ? '<small>' + sub + '</small>' : '') +
    '<span class="en">' + esc(EN[meta.unit] || '') + ' — Equipment On-/Off-Campus Loan Record</span></h1>' +
    '<div class="meta">記錄期間 <span class="en">Period</span>：<strong>' + period + '</strong>　輸出 <span class="en">Output</span>：<strong>' + esc(meta.outputId || '（預覽）') + '</strong></div></div>' +
    '<div class="slip-form">表單 COIC-L02<br>版本 2026.12<br>定期輸出</div></div>';
  const foot = (n, key) => '<div class="l02-foot">輸出 ' + esc(meta.outputId || '預覽') + (key ? '｜財產編號 ' + esc(key) : '') + '｜列印 ' + taipeiToday() +
    '｜第 ' + n + '／' + total + ' 頁 <span class="en">Page ' + n + ' of ' + total + '</span></div>';
  const date = (d) => d ? esc(String(d).slice(0, 10).replace(/-/g, '/')) : '';
  const md = (d) => d ? esc(String(d).slice(5, 10).replace('-', '/')) : '';
  return '<div class="slip l02">' + pages.map((p, i) => {
    const n = i + 1;
    if (p.kind === 'sum') {
      const s = l02Summary(groups.map((g) => ({ rows: g.rows.map((r) => ({ rec: { '事件': r['事件'], '狀態': r['狀態'] }, voucher: { uploaded: r['已上傳'] } })) })));
      return '<div class="slip-page">' + top('彙總 <span class="en">Summary</span>') +
        '<p class="meta">本次共 ' + s.assets + ' 件資產、' + s.records + ' 筆紀錄（借用 ' + s.borrow + '、送修 ' + s.repair + '）；憑證未上傳 ' + s.missing + ' 筆；期末仍進行中 ' + s.open + ' 筆。本期沒有紀錄的資產不印。</p>' +
        '<table class="grid-table"><colgroup><col style="width:18%"><col style="width:13%"><col><col style="width:16%"><col style="width:8%"><col style="width:10%"></colgroup>' +
        '<thead><tr><th>財產編號 <span class="en">Asset No.</span></th><th>系所編號 <span class="en">Equip. No.</span></th><th>名稱 <span class="en">Equipment</span></th>' +
        '<th>保管人 <span class="en">Custodian</span></th><th>筆數 <span class="en">Rec.</span></th><th>憑證缺 <span class="en">Missing</span></th></tr></thead><tbody>' +
        groups.map((g) => '<tr><td>' + esc(g.asset['資產編號']) + '</td><td>' + esc(g.asset['系所編號']) + '</td><td>' + esc(g.asset['名稱']) + '</td><td>' +
          esc(g.asset['保管人代號'] + ' ' + g.asset['保管人姓名']) + '</td><td>' + g.rows.length + '</td><td>' + (g.rows.filter((r) => !r['已上傳']).length || '') + '</td></tr>').join('') +
        '</tbody></table>' + sign + foot(n, '') + '</div>';
    }
    const a = p.g.asset;
    const head = '<table class="grid-table l02-asset"><colgroup><col style="width:13%"><col style="width:20%"><col style="width:13%"><col><col style="width:12%"><col style="width:20%"></colgroup><tbody>' +
      '<tr><th>財產編號 <span class="en">Asset No.</span></th><td><strong>' + esc(a['資產編號']) + '</strong></td><th>儀器設備名稱 <span class="en">Equipment</span></th><td colspan="3">' +
      esc(a['名稱']) + (a['廠牌規格'] ? '（' + esc(a['廠牌規格']) + '）' : '') + '</td></tr>' +
      '<tr><th>系所編號 <span class="en">Equip. No.</span></th><td>' + esc(a['系所編號'] || '—') + '</td><th>' + (a['序號是請購案號'] ? '請購案號' : '序號') + ' <span class="en">Serial No.</span></th><td>' +
      esc(a['序號'] || '') + '</td><th>保管人 <span class="en">Custodian</span></th><td>' + esc(a['保管人代號'] + ' ' + a['保管人姓名']) + '</td></tr>' +
      '<tr><th>配件 <span class="en">Accessories</span></th><td colspan="5">' + esc(a['配件'] || '') + '</td></tr></tbody></table>';
    const rows = '<table class="grid-table l02-rows"><colgroup><col style="width:14.5%"><col style="width:11%"><col><col style="width:10%"><col style="width:12%"><col style="width:12%"><col style="width:6%"><col style="width:17%"></colgroup>' +
      '<thead><tr><th>紀錄編號 <span class="en">Record</span></th><th>事件・原因・地點 <span class="en">Event / Reason / Place</span></th><th>借用人・部門（廠商） <span class="en">Borrower / Dept. (Vendor)</span></th>' +
      '<th>預計期間 <span class="en">Planned</span></th><th>借出・經辦 <span class="en">Out / Staff</span></th><th>歸還・經辦 <span class="en">Returned / Staff</span></th><th>狀況 <span class="en">Cond.</span></th>' +
      '<th>簽名憑證 <span class="en">Signed Proof</span></th></tr></thead><tbody>' +
      p.rows.map((r) => '<tr><td>' + esc(r['紀錄編號']) + '</td><td>' + esc(r['事件']) + '・' + esc(r['原因']) + '<br>' + esc(r['地點']) + '</td><td>' + esc(r['借用人']) + '<br>' + esc(r['借用部門或廠商']) +
        '</td><td>' + md(r['預計開始']) + '～' + md(r['預計結束']) + '</td><td>' + date(r['借出日']) + '<br>' + esc(r['經辦']) + '</td><td>' +
        (r['狀態'] === FR_OPEN ? '進行中 <span class="en">Open</span>' : date(r['歸還日期']) + '<br>' + esc(r['歸還經辦'])) + '</td><td>' + esc(r['歸還狀況'] || '') + '</td><td>' + esc(r['憑證']) + '<br>' +
        (r['已上傳'] ? '✓ 已上傳' : '<strong>✗ 憑證未上傳</strong>') + '</td></tr>').join('') + '</tbody></table>';
    const tail = p.last ? '<p class="meta">本件本期 ' + p.g.rows.length + ' 筆（借用 ' + p.g.rows.filter((r) => r['事件'] !== '送修').length + '、送修 ' +
      p.g.rows.filter((r) => r['事件'] === '送修').length + '）；目前狀態：' + esc(a['狀態']) + '。</p>' + (multi ? '' : sign) : '';
    return '<div class="slip-page">' + top(p.first ? '' : '（續）<span class="en">(cont.)</span>') + head + rows + tail + foot(n, a['資產編號']) + '</div>';
  }).join('') + '</div>';
}


// ----- 候補（M2-16）-----

/** 訪客登記候補：可借設備某款全部不能借時。 */
function viewWaitForm(view) {
  const g = state.waitGroup;
  if (!g) { location.hash = '#/public'; return; }
  const openedAt = Date.now();
  const f = (name, label, type, req) => '<label for="wt_' + name + '">' + esc(t(label)) + (req ? '' : esc(t('（選填）'))) + '</label><input id="wt_' + name + '" type="' + (type || 'text') + '"' +
    (name === 'Email' ? ' autocomplete="email"' : name === '手機' ? ' autocomplete="tel"' : '') + '>';
  view.innerHTML = '<h1>' + esc(t('登記候補')) + '</h1>' +
    '<div class="card"><strong>' + esc(g.name) + '</strong><div class="meta">' + esc(g.spec || '') + '</div>' +
    '<p class="meta">' + esc(t('這款目前都借出或已有人申請。登記後，有可借的會依登記先後寄信通知您，再到網站申請（先申請先借）。')) + '</p></div>' +
    '<form class="card" id="wtForm"><label for="wt_件數">' + esc(t('需要幾件')) + '</label><input id="wt_件數" type="number" min="1" max="' + Math.min(g.total, WAIT_MAX_QTY) + '" value="1">' +
    f('借用人姓名', '借用人姓名', 'text', true) + f('學號或職號', '學號或職號', 'text', false) + f('系所單位', '系所單位', 'text', false) +
    f('手機', '手機', 'tel', true) + f('Email', 'Email', 'email', true) + f('備註', '備註', 'text', false) +
    '<div class="hp" aria-hidden="true"><label>' + t('網站') + '<input id="wtWebsite" tabindex="-1" autocomplete="off"></label></div>' +
    '<div id="wtErr" class="meta" style="color:var(--bad);margin-top:6px"></div>' +
    '<div class="row" style="margin-top:12px;justify-content:flex-end"><a class="btn" href="#/public">' + esc(t('回可借設備')) + '</a><button class="primary" id="wtGo" type="submit">' + esc(t('登記候補')) + '</button></div></form>';
  $('#wtForm').onsubmit = async (ev) => {
    ev.preventDefault();
    const payload = { '名稱': g.name, '規格': g.spec || '', _meta: { hp: $('#wtWebsite').value, elapsed: Math.round((Date.now() - openedAt) / 1000) } };
    ['件數', '借用人姓名', '學號或職號', '系所單位', '手機', 'Email', '備註'].forEach((k) => { payload[k] = $('#wt_' + k).value; });
    const check = validateWaitRequest(payload);
    if (!check.ok) { $('#wtErr').innerHTML = check.errors.map((m) => esc(tMsg(m))).join('<br>'); return; }
    $('#wtGo').disabled = true;
    try {
      const r = await api('wait.add', payload);
      state.waitGroup = null;
      view.innerHTML = '<h1>' + esc(t('已登記候補')) + '</h1><div class="card"><p>' + esc(t('候補編號 {0}', r.id)) + '</p><p class="meta">' +
        esc(r.ahead ? t('前面還有 {0} 人在等這款。', r.ahead) : t('您是第一位候補。')) + ' ' + esc(t('有可借的會寄信到您的 Email，請留意信件（也看看垃圾信件匣）。')) + '</p></div>' +
        '<a class="btn primary" href="#/public">' + esc(t('回可借設備')) + '</a>';
    } catch (e) {
      $('#wtGo').disabled = false;
      $('#wtErr').innerHTML = esc(tMsg(e.message));
    }
  };
}

/** 管理：候補名單。 */
async function viewWaitlist(view) {
  view.innerHTML = '<h1>候補</h1><p class="muted">載入中…</p>';
  let data;
  try { data = await apiView('wait.list', {}, () => viewWaitlist(view)); } catch (e) {
    view.innerHTML = '<h1>候補</h1><div class="card"><p>' + esc(e.message) + '</p></div>';
    return;
  }
  const tabs = [[WAIT_WAITING], [WAIT_NOTIFIED], [WAIT_CANCELLED, WAIT_EXPIRED]];
  const names = ['等待中', '已通知', '已結束'];
  const tab = Math.min(2, Number(storeGet('asset.waitTab') || 0));
  const list = data.entries.filter((e) => tabs[tab].indexOf(e['狀態']) !== -1);
  view.innerHTML = '<div class="row spread"><h1>候補</h1><button type="button" id="wtCheck">立即檢查並通知</button></div>' +
    '<p class="meta muted">訪客在可借設備清單登記；有同款可借時（歸還、作廢、每天 3 點）依登記先後寄信通知，通知後就離開隊伍。等待中的候補會擋同款續借。</p>' +
    '<div class="tabs">' + names.map((n, i) => '<button type="button" data-t="' + i + '" class="' + (i === tab ? 'on' : '') + '">' + n + ' ' +
      data.entries.filter((e) => tabs[i].indexOf(e['狀態']) !== -1).length + '</button>').join('') + '</div>' +
    '<div class="card"><ul class="list">' + (list.map((e) => {
      const avail = data.available[waitKey(e['名稱'], e['規格'])] || 0;
      return '<li><div class="row spread"><strong>' + esc(e['候補編號']) + ' ' + esc(e['名稱']) + (e['規格'] ? ' <span class="meta">' + esc(e['規格']) + '</span>' : '') + ' ×' + esc(e['件數']) + '</strong>' +
        '<span class="chip">' + esc(e['狀態']) + '</span></div>' +
        '<div class="meta">' + esc(e['借用人姓名']) + (e['學號或職號'] ? '（' + esc(e['學號或職號']) + '）' : '') + '｜' + esc(e['手機']) + '｜' + esc(e['Email']) +
        (e['系所單位'] ? '｜' + esc(e['系所單位']) : '') + '</div><div class="meta">登記 ' + esc(String(e['登記時間']).slice(0, 16)) +
        (e['通知時間'] ? '｜通知 ' + esc(String(e['通知時間']).slice(0, 16)) : '') + (e['結束原因'] ? '｜' + esc(e['結束原因']) : '') +
        (e['狀態'] === WAIT_WAITING ? '｜目前可借 ' + avail + ' 件' : '') + (e['備註'] ? '｜' + esc(e['備註']) : '') + '</div>' +
        (e['狀態'] === WAIT_WAITING ? '<div class="row" style="margin-top:6px"><button type="button" class="small danger" data-cancel="' + esc(e['候補編號']) + '">取消候補</button></div>' : '') + '</li>';
    }).join('') || '<li class="muted">沒有資料</li>') + '</ul></div><a class="btn" href="#/loans">回借用</a>';
  view.querySelectorAll('[data-t]').forEach((b) => { b.onclick = () => { storeSet('asset.waitTab', b.dataset.t); viewWaitlist(view); }; });
  view.querySelectorAll('[data-cancel]').forEach((b) => {
    b.onclick = async () => {
      b.disabled = true;
      try { await api('wait.cancel', { id: b.dataset.cancel, reason: '管理者取消' }); toast('已取消'); viewWaitlist(view); } catch (e) { b.disabled = false; toast(e.message, true); }
    };
  });
  $('#wtCheck').onclick = async (ev) => {
    ev.target.disabled = true;
    try {
      const r = await api('wait.check', {});
      toast('已通知 ' + r.notified + ' 位' + (r.expired ? '，過期 ' + r.expired + ' 筆' : ''));
      viewWaitlist(view);
    } catch (e) { ev.target.disabled = false; toast(e.message, true); }
  };
}

// ----- 續借（M2-15）-----

/** 掃 L05／L01 的 QR 或從查詢頁進來：管理者轉到借用單；借用人驗證手機後申請續借。 */
async function viewRenew(view, params) {
  const scanned = String(params[0] || '').toUpperCase();
  if (can(state.me.role, 'loan.manage')) {
    try {
      const d = await apiView('loan.get', { id: baseLoanId(scanned) });
      if (isCertOutdated(d.loan, scanned)) toast('這張借用證明已失效，已續借為 ' + currentCertId(d.loan), true);
    } catch (e) { /* 借用單頁會顯示錯誤 */ }
    location.replace('#/loans/' + encodeURIComponent(baseLoanId(scanned)));
    return;
  }
  view.innerHTML = '<h1>' + esc(t('續借')) + '</h1><form class="card" id="rnForm"><div class="meta">' + esc(t('借用單號')) + ' <strong>' + esc(scanned) + '</strong></div>' +
    '<label for="rnPhone">' + esc(t('申請時填的手機')) + '</label><input id="rnPhone" type="tel" autocomplete="tel" value="' + esc(state.renewPhone || '') + '">' +
    '<div class="row" style="margin-top:12px;justify-content:flex-end"><button class="primary" type="submit">' + esc(t('查詢')) + '</button></div></form>' +
    '<a class="btn" href="#/public">' + esc(t('回可借設備')) + '</a>';
  const go = async () => {
    const phone = $('#rnPhone').value;
    try {
      const info = await api('renew.info', { id: scanned, phone });
      state.renewPhone = phone;
      renderRenew(view, info, phone);
    } catch (e) { toast(tMsg(e.message), true); }
  };
  $('#rnForm').onsubmit = (ev) => { ev.preventDefault(); go(); };
  if (state.renewPhone) go();
}

function renderRenew(view, info, phone) {
  const l = info.loan;
  const id = l['借用單號'];
  const itemsHtml = '<ul class="list">' + info.items.map((it) => '<li><strong>' + esc(it['系所編號']) + '</strong> ' + esc(it['名稱']) +
    (it['規格'] ? ' <span class="meta">' + esc(it['規格']) + '</span>' : '') + (it.waiting ? ' <span class="chip bad">' + esc(t('有人候補')) + '</span>' : '') + '</li>').join('') + '</ul>';
  const head = (info.outdated ? '<div class="card" style="border-color:var(--bad)"><strong style="color:var(--bad)">' + esc(t('這張借用證明已失效')) + '</strong><div class="meta">' +
      esc(t('已續借，目前有效的是 {0}，請以新的借用證明為準。', info.current)) + '</div></div>' : '') +
    '<div class="card"><div class="row spread"><strong>' + esc(info.current) + '</strong><span class="chip">' + esc(t(l['狀態'])) + '</span></div>' +
    '<div class="meta">' + esc(t('應還日期')) + ' <strong>' + esc(l['預計歸還日']) + '</strong>｜' + esc(t('已續借 {0} 次（上限 {1} 次）', info.times - 1, RENEW_MAX_TIMES)) + '</div>' + itemsHtml + '</div>';
  if (info.pending) {
    const p = info.pending;
    view.innerHTML = '<h1>' + esc(t('續借')) + '</h1>' + head + '<div class="card"><strong>' + esc(t('續借申請等系辦確認')) + '</strong><div class="meta">' +
      esc(t('續借至')) + ' ' + esc(p['續借至']) + '｜' + esc(t('申請編號')) + ' ' + esc(p['申請編號']) + '</div><p class="meta">' +
      esc(t('請列印續借申請單（L06），找指導教授簽名後交到系辦；系辦確認後會印新的借用證明。')) + '</p>' +
      '<button type="button" class="primary" id="rnL06">' + esc(t('列印續借申請單 L06')) + '</button></div>';
    $('#rnL06').onclick = () => showL06(view, { loan: l, request: p, items: info.items, unit: info.unit, units: info.units });
    return;
  }
  if (info.blockers.length) {
    view.innerHTML = '<h1>' + esc(t('續借')) + '</h1>' + head + '<div class="card"><strong>' + esc(t('目前不能線上續借')) + '</strong><ul>' +
      info.blockers.map((b) => '<li>' + esc(tMsg(b)) + '</li>').join('') + '</ul></div><a class="btn" href="#/public">' + esc(t('回可借設備')) + '</a>';
    return;
  }
  const photos = [];
  view.innerHTML = '<h1>' + esc(t('續借')) + '</h1>' + head +
    '<form class="card" id="rnReq"><label for="rnTo">' + esc(t('續借至')) + '</label><input id="rnTo" type="date" min="' + esc(l['預計歸還日']) + '" max="' + esc(info.maxTo) + '" value="' + esc(info.maxTo) + '">' +
    '<div class="meta">' + esc(t('每次最長 {0} 個月，最晚 {1}。', RENEW_MAX_MONTHS, info.maxTo)) + (info.needSupervisor ? ' ' + esc(t('已超過續借上限，這次需要保管單位主管簽名。')) : '') + '</div>' +
    '<label for="rnWhy">' + esc(t('續借原因')) + '</label><input id="rnWhy" maxlength="300">' +
    '<label>' + esc(t('現況照片（{0}～{1} 張，拍設備全貌與配件）', RENEW_MIN_PHOTOS, RENEW_MAX_PHOTOS)) + '</label>' +
    '<div class="row"><button type="button" id="rnShot">' + icon('camera', true) + ' ' + esc(t('拍照或選照片')) + '</button><span class="meta" id="rnCount"></span>' +
    '<input type="file" id="rnFile" accept="image/*" capture="environment" hidden></div>' +
    '<div id="rnErr" class="meta" style="color:var(--bad);margin-top:6px"></div>' +
    '<div class="row" style="margin-top:12px;justify-content:flex-end"><button class="primary" type="submit" id="rnGo">' + esc(t('送出續借申請')) + '</button></div></form>';
  const showCount = () => { $('#rnCount').textContent = t('已上傳 {0} 張', photos.length); };
  showCount();
  $('#rnShot').onclick = () => { if (photos.length >= RENEW_MAX_PHOTOS) { toast(t('現況照片最多 {0} 張', RENEW_MAX_PHOTOS), true); return; } $('#rnFile').click(); };
  $('#rnFile').onchange = async () => {
    const file = $('#rnFile').files[0];
    $('#rnFile').value = '';
    if (!file) return;
    try {
      toast(t('上傳中…'));
      const blob = await compressImage(file, 1600, 0.8);
      const r = await api('renew.photo', { id, phone, base64: await blobToBase64(blob) });
      photos.push(r.fileId);
      showCount();
    } catch (e) { toast(tMsg(e.message), true); }
  };
  $('#rnReq').onsubmit = async (ev) => {
    ev.preventDefault();
    const input = { to: $('#rnTo').value, reason: $('#rnWhy').value, photoCount: photos.length };
    const c = renewCheck(Object.assign({}, l, { '續借次數': String(info.times - 1) }), input, { today: info.today });
    if (c.errors.length) { $('#rnErr').innerHTML = c.errors.map((m) => esc(tMsg(m))).join('<br>'); return; }
    $('#rnGo').disabled = true;
    try {
      const r = await api('renew.request', { id, phone, to: input.to, reason: input.reason, photoIds: photos });
      showL06(view, r);
    } catch (e) { $('#rnGo').disabled = false; $('#rnErr').innerHTML = esc(tMsg(e.message)).replace(/；/g, '<br>'); }
  };
}

/** 顯示 L06 列印頁（借用人送出後，或管理者從借用單頁）。data：{ loan, request, items, unit, units }。 */
function showL06(view, data, backHref) {
  view.innerHTML = (backHref ? '' : '<div class="card no-print"><strong>' + esc(t('已送出續借申請。')) + '</strong><div class="meta">' +
      esc(t('請列印續借申請單（L06），找指導教授簽名後交到系辦；系辦確認後會印新的借用證明。')) + '</div></div>') +
    l06Html(data) + '<div class="row no-print" style="margin-top:12px"><button type="button" class="primary" id="slipPrint">' + esc(t('列印續借申請單 L06')) + '</button>' +
    '<a class="btn" href="' + esc(backHref || '#/public') + '">' + esc(backHref ? '回借用單' : t('回可借設備')) + '</a></div>';
  $('#slipPrint').onclick = () => window.print();
  drawSlipQrs(view);
}

/** L06 續借申請單（一頁，中英並陳）。 */
function l06Html(data) {
  const l = data.loan;
  const q = data.request;
  const staff = l['身分'] === LOAN_IDENTITY_STAFF;
  const sup = supervisorTitle(findUnit(data.units, l['保管單位']));
  const needSup = q['需主管簽核'] === '是';
  const f = (label, value, wide) => '<div class="f' + (wide ? ' wide' : '') + '"><span class="k">' + label + '</span><span class="v">' + value + '</span></div>';
  const items = data.items || [];
  return '<div class="slip"><div class="slip-page"><div class="slip-head"><div class="slip-qr" data-qr="' + esc(loanQrUrl(l['借用單號'])) + '" aria-label="QR"></div>' +
    '<div class="slip-title"><h1>' + esc(data.unit || '') + ' 設備續借申請單<span class="en">' + esc(EN[data.unit] || '') + ' — Equipment Loan Extension Request</span></h1>' +
    '<div class="meta">續借單號 <span class="en">Extension No.</span>：<strong class="slip-id">' + esc(l['借用單號'] + '-R' + q['次數']) + '</strong>（申請 ' + esc(q['申請編號']) + '）　申請日期 <span class="en">Date</span>：' +
    esc(String(q['申請時間']).slice(0, 10)) + '</div></div><div class="slip-form">表單 COIC-L06<br>版本 2026.12<br>第 ' + esc(q['次數']) + ' 次續借／上限 ' + RENEW_MAX_TIMES + ' 次<br>' +
    '<span class="en">Extension ' + esc(q['次數']) + ' of ' + RENEW_MAX_TIMES + '</span></div></div>' +
    '<div class="slip-info" style="margin-top:3mm">' + f(bi('借用人姓名'), esc(l['借用人姓名']) + '（' + esc(l['學號或職號']) + '）') + f(bi('指導教授'), staff ? '不適用 N/A' : esc(l['指導教授'] || '')) +
    f('原應還日期 <span class="en">Current Due Date</span>', '<strong>' + esc(q['原應還日']) + '</strong>') +
    f('續借至 <span class="en">Extend to</span>', '<strong>' + esc(q['續借至']) + '</strong>（最長 ' + RENEW_MAX_MONTHS + ' 個月 <span class="en">max. ' + RENEW_MAX_MONTHS + ' months</span>）') +
    f('續借原因 <span class="en">Reason</span>', esc(q['原因']), true) + '</div>' +
    '<h2 class="slip-h">續借物品 <span class="en">Items to Extend</span>（共 ' + items.length + ' 件）</h2>' +
    '<table class="grid-table"><colgroup><col style="width:6%"><col style="width:18%"><col><col style="width:30%"></colgroup><thead><tr><th>#</th><th>系所編號 <span class="en">Equip. No.</span></th>' +
    '<th>名稱／規格 <span class="en">Item</span></th><th>系辦確認 <span class="en">Office Check</span></th></tr></thead><tbody>' +
    items.map((it, i) => '<tr><td>' + (i + 1) + '</td><td><strong>' + esc(it['系所編號']) + '</strong></td><td>' + esc(it['名稱']) + (it['規格'] ? '<div class="meta">' + esc(it['規格']) + '</div>' : '') +
      '</td><td>□ 看照片 <span class="en">Photos</span>　□ 現場看 <span class="en">In person</span></td></tr>').join('') + '</tbody></table>' +
    '<p class="meta">現況照片 ' + esc(q.photos || 0) + ' 張已上傳。送出時系統已檢查：無人候補同款設備' + (needSup ? '；已超過續借上限，需保管單位主管簽核。' : '、未超過續借上限。') +
    '<span class="en" style="display:block">' + esc(q.photos || 0) + ' photos uploaded. No one is waiting for these items' + (needSup ? '; the extension limit is exceeded, so the head of unit must approve.' : '; extension limit not exceeded.') + '</span></p>' +
    '<h2 class="slip-h">簽核 <span class="en">Signatures</span></h2><div class="signs">' +
    '<div>借用人簽名／日期 <span class="en">Borrower / Date</span><small class="meta">設備現況良好，同意續借期間適用原借用規定。</small><span></span></div>' +
    (staff ? '<div class="na">指導教授 <span class="en">Advisor</span><span>不適用 N/A</span></div>' : '<div>指導教授 <span class="en">Advisor</span><span></span></div>') +
    (needSup ? '<div>' + esc(sup.zh) + ' <span class="en">' + esc(sup.en) + '</span><span></span></div>' : '<div class="na">保管單位主管 <span class="en">Head of Unit</span><span>不適用 N/A（未超過續借上限）</span></div>') +
    '<div>系辦確認／日期 <span class="en">Confirmed by Staff / Date</span><span></span></div></div>' +
    '<p class="meta slip-terms">系辦確認後會印出新的借用證明（L05），原證明失效。<span class="en" style="display:block">After confirmation a new loan certificate (L05) is issued and the old one becomes invalid.</span></p></div></div>';
}

/** 借用單頁：續借申請（核准、退回、上傳 L06）與續借紀錄。 */
function renewCardHtml(data) {
  const list = data.renewals || [];
  if (!list.length) return '';
  const p = list.find((r) => r['狀態'] === RENEW_PENDING);
  const done = list.filter((r) => r !== p);
  return (p ? '<div class="card" id="rnCard"><h2><span class="chip warn">續借申請</span> 第 ' + esc(p['次數']) + ' 次' + (p['需主管簽核'] === '是' ? '（超過上限，需主管簽）' : '') + '</h2>' +
      '<div class="meta">' + esc(p['原應還日']) + ' → <strong>' + esc(p['續借至']) + '</strong>｜原因：' + esc(p['原因']) + '｜申請 ' + esc(String(p['申請時間']).slice(0, 16)) + '</div>' +
      '<div class="row" style="margin-top:6px">' + p.photoIds.map((f, i) => '<button type="button" class="small" data-rf="' + esc(p['申請編號']) + '|' + esc(f) + '">現況照片 ' + (i + 1) + '</button>').join('') +
      p.scans.map((f, i) => '<button type="button" class="small" data-rf="' + esc(p['申請編號']) + '|' + esc(f) + '">L06 掃描 ' + (i + 1) + '</button>').join('') + '</div>' +
      '<div class="row" style="margin-top:6px"><a class="btn small" href="#/loans/' + encodeURIComponent(p['借用單號']) + '/l06">列印 L06</a>' +
      '<button type="button" class="small" id="rnUp">' + icon('upload', true) + ' 上傳簽好的 L06</button><input type="file" id="rnUpFile" accept="image/*,application/pdf" hidden></div>' +
      '<div class="row" style="margin-top:6px">' + RENEW_CHECKS.map((c) => '<label class="radio"><input type="radio" name="rnCheck" value="' + c + '"> ' + c + '</label>').join('') + '</div>' +
      '<div class="row" style="margin-top:8px;justify-content:flex-end"><button type="button" class="danger" id="rnReject">退回</button><button type="button" class="primary" id="rnApprove">核准續借</button></div></div>' : '') +
    (done.length ? '<div class="card"><h2>續借紀錄</h2><ul class="list">' + done.map((r) => '<li><strong>' + esc(r['續借編號'] || r['申請編號']) + '</strong> <span class="chip">' + esc(r['狀態']) + '</span>' +
      '<div class="meta">' + esc(r['原應還日']) + ' → ' + esc(r['續借至']) + '｜' + esc(r['原因']) + (r['核准時間'] ? '｜核准 ' + esc(String(r['核准時間']).slice(0, 16)) + ' ' + esc(r['確認方式']) : '') +
      (r['退回原因'] ? '｜退回：' + esc(r['退回原因']) : '') + '｜經辦 ' + esc(r['經辦']) + '</div></li>').join('') + '</ul></div>' : '');
}

function bindRenewCard(view, data) {
  const id = data.loan['借用單號'];
  view.querySelectorAll('[data-rf]').forEach((b) => {
    b.onclick = async () => { const [reqId, fileId] = b.dataset.rf.split('|'); try { openBase64File(await api('renew.file', { reqId, fileId })); } catch (e) { toast(e.message, true); } };
  });
  const p = (data.renewals || []).find((r) => r['狀態'] === RENEW_PENDING);
  if (!p || !$('#rnCard')) return;
  $('#rnUp').onclick = () => $('#rnUpFile').click();
  $('#rnUpFile').onchange = async () => {
    const file = $('#rnUpFile').files[0];
    $('#rnUpFile').value = '';
    if (!file) return;
    try { toast('上傳中…'); await uploadPicked(file, 'renew.uploadL06', { reqId: p['申請編號'] }); toast('已上傳'); viewLoan(view, [id]); } catch (e) { toast(e.message, true); }
  };
  $('#rnApprove').onclick = async (ev) => {
    const check = (view.querySelector('input[name=rnCheck]:checked') || {}).value;
    const errs = renewApproveErrors(check, p.scans.length);
    if (errs.length) { toast(errs.join('；'), true); return; }
    ev.target.disabled = true;
    try {
      await api('renew.approve', { reqId: p['申請編號'], check });
      toast('已核准續借，請列印新的借用證明');
      location.hash = '#/loans/' + encodeURIComponent(id) + '/l05';
    } catch (e) { ev.target.disabled = false; toast(e.message, true); }
  };
  $('#rnReject').onclick = () => {
    const dlg = $('#dialog');
    $('#dialogForm').innerHTML = '<h2>退回續借</h2><label for="rjWhy">原因（會寄給借用人）</label><input id="rjWhy" maxlength="200" placeholder="例：有人候補、設備需檢修">' +
      '<div class="row" style="margin-top:14px;justify-content:flex-end"><button value="cancel" formnovalidate>取消</button><button type="button" class="danger" id="rjGo">退回</button></div>';
    dlg.showModal();
    $('#rjGo').onclick = async (ev) => {
      if (!$('#rjWhy').value.trim()) { toast('請寫退回原因', true); return; }
      ev.target.disabled = true;
      try { const r = await api('renew.reject', { reqId: p['申請編號'], reason: $('#rjWhy').value }); dlg.close(); toast('已退回'); renderLoan(view, r); } catch (e) { ev.target.disabled = false; toast(e.message, true); }
    };
  };
}

async function viewLoanL06(view, params) {
  view.innerHTML = '<p class="muted">載入中…</p>';
  let data;
  try { data = await api('loan.get', { id: params[0] }); } catch (e) { view.innerHTML = '<div class="card"><p>' + esc(e.message) + '</p></div>'; return; }
  const q = (data.renewals || [])[0];
  if (!q) { view.innerHTML = '<div class="card"><p>這張單沒有續借申請。</p></div>'; return; }
  const items = data.details.filter((d) => d['狀態'] === DETAIL_OUT).map((d) => ({ 系所編號: d['系所內部編號'] || d.item['系所編號'], 名稱: d['名稱'], 規格: d.item['規格'] }));
  showL06(view, { loan: data.loan, request: Object.assign({}, q, { photos: q.photoIds.length }), items, unit: data.unit, units: data.units }, '#/loans/' + encodeURIComponent(params[0]));
}

// ----- 異常案件處理方式、裁定、L04（M2-17）-----

async function viewCase(view, params) {
  const id = params[0];
  view.innerHTML = '<h1>異常案件 ' + esc(id) + '</h1><p class="muted">載入中…</p>';
  let data;
  try { data = await api('case.get', { id }); } catch (e) {
    view.innerHTML = '<div class="card"><p>' + esc(e.message) + '</p></div><a class="btn" href="#/cases">回異常案件</a>';
    return;
  }
  renderCase(view, data);
}

function renderCase(view, data) {
  const c = data.case;
  const id = c['案件編號'];
  const open = isCaseOpen(c);
  const a = data.asset;
  const b = data.borrower;
  const type = c['類型'];
  const isSuper = can(state.me.role, 'case.close');
  const needMethod = CASE_DAMAGE_TYPES.indexOf(c['異常類型']) !== -1 || !!c['處理方式'];
  const kv = (k, v) => v ? '<tr><th>' + esc(k) + '</th><td>' + v + '</td></tr>' : '';
  const inp = (key, label, value, type2) => '<label>' + label + '<input data-cf="' + key + '" type="' + (type2 || 'text') + '" value="' + esc(value || '') + '"' + (open ? '' : ' disabled') + '></label>';
  view.innerHTML = '<div class="row spread"><h1>異常案件 ' + esc(id) + '</h1><span class="chip ' + (open ? 'bad' : 'ok') + '">' + esc(c['狀態']) + '</span></div>' +
    '<div class="card"><table class="kv">' +
    kv('資產', '<a href="#/asset/' + ASSET_TYPES[type].qr + '/' + encodeURIComponent(c['資產鍵']) + '">' + esc(ASSET_TYPES[type].label + ' ' + (a['系所編號'] || a['資產編號'] || a['材料編號'] || c['資產鍵'])) + '</a> ' +
      esc(a['名稱'] || '') + (a['規格'] ? ' <span class="meta">' + esc(a['規格']) + '</span>' : '')) +
    kv('異常類型', esc(c['異常類型'])) + kv('來源', esc(c['來源'] + (c['來源編號'] ? ' ' + c['來源編號'] : ''))) +
    kv('借用人', b ? esc(b['借用人姓名'] + '（' + b['學號或職號'] + '）' + b['手機']) + '｜<a href="#/loans/' + encodeURIComponent(b['借用單號']) + '">' + esc(b['借用單號']) + '</a>' : '') +
    kv('說明', esc(c['說明'])) + kv('登記', esc(c['登記時間'] + ' ' + (managerLabel(c['登記人'], data.managers) || c['登記人']))) +
    (open ? '' : kv('結案', esc(c['處理結果'] + '｜' + c['結案時間'] + ' ' + (managerLabel(c['結案人'], data.managers) || c['結案人']) + (c['結案說明'] ? '｜' + c['結案說明'] : '')))) +
    '</table><div class="row" style="margin-top:8px"><a class="btn" href="#/cases/' + encodeURIComponent(id) + '/l04">列印送審附件 L04</a></div></div>' +
    (needMethod ? '<div class="card"><h2>處理方式與裁定</h2>' +
      '<label>設備等級<select data-cf="level"' + (open ? '' : ' disabled') + '>' + [CASE_LEVEL_MAJOR, CASE_LEVEL_MINOR].map((x) => '<option' + (x === c['設備等級'] ? ' selected' : '') + '>' + x + '</option>').join('') + '</select></label>' +
      '<div class="meta muted">預設：主要設備 → 送校裁定；耗材附件 → 賠償同規格品。選「送學院會議裁定」時案件為待裁定。三種都由 Super 結案。</div>' +
      '<div class="row" style="margin:6px 0">' + CASE_METHODS.map((m) => '<label class="radio"><input type="radio" name="cMethod" value="' + m + '"' + (m === c['處理方式'] ? ' checked' : '') + (open ? '' : ' disabled') + '> ' + m + '</label>').join('') + '</div>' +
      '<div class="fgrid tform" id="cFields"></div>' +
      (open ? '<div class="row" style="justify-content:flex-end;margin-top:8px"><button type="button" class="primary" id="cSave">儲存</button></div>' : '') + '</div>' : '') +
    '<div class="card"><h2>附件</h2><p class="meta muted">會議紀錄、核示文件、賠償品照片、簽好的 L04 等。</p><div class="row">' +
    c.files.map((f, i) => '<button type="button" class="small" data-cfile="' + esc(f) + '">附件 ' + (i + 1) + '</button>').join('') +
    '<button type="button" class="small" id="cUp">' + icon('upload', true) + ' 上傳</button><input type="file" id="cFile" accept="image/*,application/pdf" hidden></div></div>' +
    (open && isSuper ? '<div class="card"><h2>結案（Super）</h2><label for="cResult">處理結果</label><select id="cResult">' + CASE_RESULTS.map((r) => '<option>' + r + '</option>').join('') + '</select>' +
      '<p class="meta muted">報廢：資產改為報廢。其他：這件沒有別的未結案件時，停借改回在庫。</p><label for="cNote">結案說明</label><textarea id="cNote" rows="2"></textarea>' +
      '<div id="cErr" class="meta" style="color:var(--bad);margin-top:6px"></div><div class="row" style="justify-content:flex-end;margin-top:8px"><button type="button" class="primary" id="cClose">結案</button></div></div>' : '') +
    '<div class="row spread"><a class="btn" href="#/cases">回異常案件</a>' +
    (can(state.me.role, 'case.purge') ? '<button type="button" class="danger" id="cPurge">永久刪除（測試案件）</button>' : '') + '</div>';
  const drawFields = () => {
    if (!$('#cFields')) return;
    const m = (view.querySelector('input[name=cMethod]:checked') || {}).value || '';
    const cur = (k) => { const el = view.querySelector('[data-cf="' + k + '"]'); return el ? el.value : undefined; };
    const val = (k, field) => cur(k) !== undefined ? cur(k) : c[field];
    $('#cFields').innerHTML = m === CASE_METHOD_REPLACE ? inp('received', '收到的賠償品名規格', val('received', '收到品名規格')) :
      m === CASE_METHOD_COLLEGE ? inp('meetingDate', '會議日期', val('meetingDate', '會議日期'), 'date') + inp('decision', '裁定結果', val('decision', '裁定結果')) :
      m === CASE_METHOD_UNIV ? inp('refNo', '核示文號', val('refNo', '文號')) + inp('decision', '裁定結果', val('decision', '裁定結果')) : '<p class="meta muted">還沒選處理方式</p>';
  };
  drawFields();
  view.querySelectorAll('input[name=cMethod]').forEach((r) => { r.onchange = drawFields; });
  const collect = () => {
    const out = { method: (view.querySelector('input[name=cMethod]:checked') || {}).value || '' };
    view.querySelectorAll('[data-cf]').forEach((el) => { out[el.dataset.cf] = el.value; });
    return out;
  };
  if ($('#cSave')) $('#cSave').onclick = async (ev) => {
    ev.target.disabled = true;
    try { const r = await api('case.update', Object.assign({ id, version: c['版本'] }, collect())); toast('已儲存'); renderCase(view, r); } catch (e) { ev.target.disabled = false; toast(e.message, true); }
  };
  view.querySelectorAll('[data-cfile]').forEach((btn) => { btn.onclick = async () => { try { openBase64File(await api('case.file', { id, fileId: btn.dataset.cfile })); } catch (e) { toast(e.message, true); } }; });
  $('#cUp').onclick = () => $('#cFile').click();
  $('#cFile').onchange = async () => {
    const file = $('#cFile').files[0];
    $('#cFile').value = '';
    if (!file) return;
    try { toast('上傳中…'); const r = await uploadPicked(file, 'case.attach', { id }); toast('已上傳'); renderCase(view, r); } catch (e) { toast(e.message, true); }
  };
  if ($('#cPurge')) $('#cPurge').onclick = () => {
    const dlg = $('#dialog');
    const form = $('#dialogForm');
    form.innerHTML = '<h2>永久刪除 ' + esc(id) + '</h2><p class="meta">只用在測試或建錯的案件。案件與附件都會刪除，不能復原；資產狀態當作這個案件沒發生過' +
      '（停借改回在庫，結案結果是報廢的改回在庫）。操作紀錄會留下案件內容摘要。真的異常請用結案，不要刪除。</p>' +
      '<label for="pReason">原因</label><input id="pReason" value="測試資料" maxlength="200">' +
      '<label for="pConfirm">輸入案件編號 ' + esc(id) + ' 確認</label><input id="pConfirm" autocomplete="off" autocapitalize="characters">' +
      '<div class="row" style="margin-top:14px;justify-content:flex-end"><button value="cancel" formnovalidate>取消</button><button type="button" class="danger" id="pGo">永久刪除</button></div>';
    dlg.showModal();
    $('#pGo').onclick = async (ev) => {
      if ($('#pConfirm').value.trim().toUpperCase() !== id) { toast('案件編號不符', true); return; }
      if (!$('#pReason').value.trim()) { toast('請填原因', true); return; }
      ev.target.disabled = true;
      try {
        const r = await api('case.delete', { id, confirm: $('#pConfirm').value, reason: $('#pReason').value });
        dlg.close();
        toast('已永久刪除' + (r.status ? '，資產改為' + r.status : ''));
        if (state.assets) delete state.assets[type];
        location.hash = '#/cases';
      } catch (e) { ev.target.disabled = false; toast(e.message, true); }
    };
  };
  if ($('#cClose')) $('#cClose').onclick = async (ev) => {
    const fields = needMethod ? collect() : {};
    const merged = Object.assign({}, c, needMethod ? { '處理方式': fields.method, '收到品名規格': fields.received !== undefined ? fields.received : c['收到品名規格'],
      '會議日期': fields.meetingDate !== undefined ? fields.meetingDate : c['會議日期'], '文號': fields.refNo !== undefined ? fields.refNo : c['文號'],
      '裁定結果': fields.decision !== undefined ? fields.decision : c['裁定結果'] } : {});
    const errs = caseCloseErrors(merged, $('#cResult').value, c.files.length);
    if (errs.length) { $('#cErr').innerHTML = errs.map(esc).join('<br>'); return; }
    ev.target.disabled = true;
    try {
      await api('case.close', Object.assign({ id, version: c['版本'], result: $('#cResult').value, note: $('#cNote').value }, fields));
      toast('已結案');
      if (state.assets) delete state.assets[type];
      viewCase(view, [id]);
    } catch (e) { ev.target.disabled = false; $('#cErr').innerHTML = esc(e.message).replace(/；/g, '<br>'); }
  };
}

async function viewCaseL04(view, params) {
  view.innerHTML = '<p class="muted">載入中…</p>';
  let data;
  try { data = await api('case.get', { id: params[0] }); } catch (e) { view.innerHTML = '<div class="card"><p>' + esc(e.message) + '</p></div>'; return; }
  view.innerHTML = l04Html(data) + '<div class="row no-print" style="margin-top:12px"><button type="button" class="primary" id="slipPrint">列印 L04</button>' +
    '<a class="btn" href="#/cases/' + encodeURIComponent(params[0]) + '">回案件</a></div>';
  $('#slipPrint').onclick = () => window.print();
}

/** L04 異常案件送審附件（一頁，中英並陳）。 */
function l04Html(data) {
  const c = data.case;
  const a = data.asset;
  const b = data.borrower;
  const box = (on) => on ? '☑' : '☐';
  const f = (label, value, wide) => '<div class="f' + (wide ? ' wide' : '') + '"><span class="k">' + label + '</span><span class="v">' + value + '</span></div>';
  const typeMap = { '損壞': '損壞 Damaged', '遺失': '遺失 Lost', '數量短少': '缺件 Missing Parts', '其他': '其他 Other' };
  const inv = a['資產編號'] ? a['資產編號'] + '（固定資產）' : a['材料編號'] ? a['材料編號'] + '（保管品）' : '—';
  return '<div class="slip"><div class="slip-page"><div class="slip-head noqr"><div class="slip-title"><h1>' + esc(data.unit || '') + ' 異常案件送審附件' +
    '<span class="en">' + esc(EN[data.unit] || '') + ' — Damage / Loss Report</span></h1>' +
    '<div class="meta">案件編號 <span class="en">Case No.</span>：<strong class="slip-id">' + esc(c['案件編號']) + '</strong>　來源 <span class="en">Source</span>：' +
    esc(c['來源'] + (b ? ' 借用單 ' + b['借用單號'] : c['來源編號'] ? ' ' + c['來源編號'] : '')) + '　登記日期：' + esc(String(c['登記時間']).slice(0, 10)) + '</div></div>' +
    '<div class="slip-form">表單 COIC-L04<br>版本 2026.12</div></div>' +
    '<h2 class="slip-h">一、設備資料 <span class="en">Equipment</span></h2><div class="slip-info">' +
    f('系所編號 <span class="en">Equip. No.</span>', esc(a['系所編號'] || '—')) + f('財產編號 <span class="en">Inventory No.</span>', esc(inv)) +
    f('名稱／規格 <span class="en">Item</span>', esc(a['名稱'] || '') + (a['規格'] ? '（' + esc(a['規格']) + '）' : ''), true) +
    f('設備等級 <span class="en">Category</span>', box(c['設備等級'] === CASE_LEVEL_MAJOR) + ' 主要設備 Major　' + box(c['設備等級'] === CASE_LEVEL_MINOR) + ' 耗材附件 Consumable', true) +
    (b ? f(bi('借用人姓名'), esc(b['借用人姓名'] + '（' + b['學號或職號'] + '）')) + f('手機 <span class="en">Mobile</span>', esc(b['手機'])) : '') + '</div>' +
    '<h2 class="slip-h">二、事件說明 <span class="en">Incident</span></h2><div class="slip-info">' +
    f('類型 <span class="en">Type</span>', ['損壞', '遺失', '數量短少', '其他'].map((t) => box(c['異常類型'] === t || (t === '其他' && !typeMap[c['異常類型']])) + ' ' + typeMap[t]).join('　') +
      (typeMap[c['異常類型']] ? '' : '（' + esc(c['異常類型']) + '）'), true) +
    f('發生時間 <span class="en">When</span>', '') + f('發生地點 <span class="en">Where</span>', '') +
    f('經過 <span class="en">Description</span>', esc(c['說明']) + '<br><br><br>', true) + '</div>' +
    (b ? '<h2 class="slip-h">三、借用人聲明 <span class="en">Borrower\'s Statement</span></h2><p class="meta">本人確認以上所述屬實，並同意依裁定結果辦理賠償或修復。' +
      '<span class="en" style="display:block">I confirm the above is true and agree to compensate or repair as decided.</span></p>' +
      '<div class="signs" style="grid-template-columns:1fr"><div>借用人簽名／日期 <span class="en">Borrower / Date</span><span></span></div></div>' : '') +
    '<h2 class="slip-h">' + (b ? '四' : '三') + '、處理方式與裁定（系辦填寫） <span class="en">Handling &amp; Decision (Office Use)</span></h2><div class="slip-info">' +
    f('處理方式 <span class="en">Handling</span>', box(c['處理方式'] === CASE_METHOD_REPLACE) + ' 賠償同規格品（耗材、附件）<span class="en">Replace with same specification</span>　收到品名規格：' +
      esc(c['收到品名規格'] || '＿＿＿＿＿＿') + '<br>' + box(c['處理方式'] === CASE_METHOD_COLLEGE) + ' 送學院會議討論後裁定 <span class="en">Decided by college meeting</span>　會議日期：' +
      esc(c['會議日期'] || '＿＿＿＿') + '<br>' + box(c['處理方式'] === CASE_METHOD_UNIV) + ' 經核示送校裁定（主要設備）<span class="en">Referred to the university</span>', true) +
    f('裁定結果 <span class="en">Decision</span>', esc(c['裁定結果'] || ''), true) + f('文號 <span class="en">Ref. No.</span>', esc(c['文號'] || '')) +
    f('結案日期 <span class="en">Closed</span>', esc(String(c['結案時間'] || '').slice(0, 10))) + '</div>' +
    '<div class="signs" style="margin-top:4mm"><div>經辦 <span class="en">Staff</span><span></span></div><div>經管人 <span class="en">Equipment Manager</span><span></span></div></div>' +
    '<p class="meta slip-terms">會議紀錄或核示文件請上傳到系統案件 ' + esc(c['案件編號']) + '；三種處理方式都由 Super 在系統結案。結案前借用人列在未歸還清單。</p></div></div>';
}

// ----- 未歸還清單（M2-18，離校清查）-----

async function viewClearance(view) {
  view.innerHTML = '<h1>未歸還清單</h1><p class="muted">載入中…</p>';
  let data;
  try { data = await apiView('clearance.data', {}, () => viewClearance(view)); } catch (e) {
    view.innerHTML = '<h1>未歸還清單</h1><div class="card"><p>' + esc(e.message) + '</p></div>';
    return;
  }
  const ui = state.clrUi || (state.clrUi = { q: '', sort: '學號', desc: false, overdue: false, cases: false, identity: '', temp: true });
  const manage = can(state.me.role, 'loan.manage');
  view.innerHTML = '<div class="row spread no-print"><h1>未歸還清單</h1><span class="row"><button type="button" id="clPrint">列印</button><button type="button" id="clCsv">匯出 CSV</button></span></div>' +
    '<p class="meta muted no-print">全部還沒還、或還有未結異常案件的借用單，每張一列（含建檔期間的臨時借用）。學號一律轉大寫、去空白。列印與匯出都依目前的排序和篩選，最右「核對」欄供紙本比對離校、延畢名單。</p>' +
    '<div class="card no-print"><div class="fgrid tform">' +
    '<label>搜尋學號或姓名<input id="clQ" type="search" value="' + esc(ui.q) + '"></label>' +
    '<label>排序<select id="clSort">' + CLEARANCE_SORTS.map((k) => '<option' + (k === ui.sort ? ' selected' : '') + '>' + k + '</option>').join('') + '</select></label>' +
    '<label>身分<select id="clId"><option value="">全部</option>' + LOAN_IDENTITIES.map((x) => '<option' + (x === ui.identity ? ' selected' : '') + '>' + x + '</option>').join('') + '</select></label></div>' +
    '<div class="row" style="margin-top:6px"><label class="radio"><input type="checkbox" id="clDesc"' + (ui.desc ? ' checked' : '') + '> 反向排序</label>' +
    '<label class="radio"><input type="checkbox" id="clOver"' + (ui.overdue ? ' checked' : '') + '> 只看逾期</label>' +
    '<label class="radio"><input type="checkbox" id="clCase"' + (ui.cases ? ' checked' : '') + '> 只看有未結案件</label>' +
    '<label class="radio"><input type="checkbox" id="clTemp"' + (ui.temp ? ' checked' : '') + '> 含臨時借用</label></div></div>' +
    '<div id="clBody"></div>';
  let shown = [];
  const draw = () => {
    ui.q = $('#clQ').value; ui.sort = $('#clSort').value; ui.identity = $('#clId').value;
    ui.desc = $('#clDesc').checked; ui.overdue = $('#clOver').checked; ui.cases = $('#clCase').checked; ui.temp = $('#clTemp').checked;
    shown = sortClearance(filterClearance(data.rows, { q: ui.q, overdue: ui.overdue, cases: ui.cases, identity: ui.identity, temp: ui.temp }), ui.sort, ui.desc);
    const s = clearanceStats(shown);
    const scope = [ui.overdue ? '只看逾期' : '', ui.cases ? '只看有未結案件' : '', ui.identity, ui.q ? '搜尋「' + ui.q + '」' : '', ui.temp ? '' : '不含臨時借用'].filter(Boolean).join('、') || '全部未結（未還、未結案件）';
    const idLink = (r) => !manage ? esc(r.id) : '<a href="#/' + (r.temp ? 'temp/' : 'loans/') + encodeURIComponent(r.id) + '">' + esc(r.id) + '</a>';
    $('#clBody').innerHTML = '<div class="clr-head"><h2>' + esc(data.unit || '') + ' 設備未歸還清單 <span class="en">Outstanding Equipment Loans</span></h2>' +
      '<div class="meta">統計時間 <span class="en">As of</span>：' + esc(data.asOf) + '　排序 <span class="en">Sorted by</span>：' + esc(ui.sort) + (ui.desc ? '（反向）' : '') +
      '　範圍 <span class="en">Scope</span>：' + esc(scope) + '</div></div>' +
      '<div class="stats"><div class="stat"><strong class="accent">' + s.people + '</strong><span>人</span></div><div class="stat"><strong>' + s.loans + '</strong><span>借用單（張）</span></div>' +
      '<div class="stat"><strong>' + s.items + '</strong><span>未還物品（件）</span></div><div class="stat"><strong class="' + (s.overdue ? 'bad' : '') + '">' + s.overdue + '</strong><span>逾期（張）</span></div>' +
      '<div class="stat"><strong class="' + (s.cases ? 'bad' : '') + '">' + s.cases + '</strong><span>未結案件</span></div></div>' +
      '<div class="tablewrap"><table class="grid-table clr"><colgroup><col style="width:4%"><col style="width:10%"><col style="width:8%"><col style="width:11%"><col style="width:14%"><col><col style="width:10%"><col style="width:11%"><col style="width:10%"><col style="width:4.5%"><col style="width:4.5%"></colgroup>' +
      '<thead><tr><th>No.</th><th>學號／職號 <span class="en">ID</span></th><th>姓名 <span class="en">Name</span></th><th>系所／身分 <span class="en">Dept.</span></th><th>單號 <span class="en">Loan No.</span></th>' +
      '<th>未還物品 <span class="en">Items</span></th><th>借出 <span class="en">Out</span></th><th>應還 <span class="en">Due</span></th><th>未結案件 <span class="en">Open Case</span></th><th>續借 <span class="en">Ext.</span></th><th>核對 ✓</th></tr></thead><tbody>' +
      (shown.map((r, i) => '<tr><td>' + (i + 1) + '</td><td>' + esc(r['學號']) + '</td><td>' + esc(r['姓名']) + '</td><td>' + esc(r['系所']) + (r['身分'] ? '<div class="meta">' + esc(r['身分']) + '</div>' : '') +
        '</td><td>' + idLink(r) + (r.temp ? '<div class="meta">臨時借用</div>' : '') + '</td><td>' + (esc(r['物品'].join('、')) || '—') + '</td><td>' + esc(r['借出日']) + '</td><td>' + esc(r['應還日'] || '—') +
        (r['逾期天數'] ? '<div><strong style="color:var(--bad)">逾期 ' + r['逾期天數'] + ' 天</strong></div>' : '') + '</td><td>' +
        (r['案件'].map((c) => esc(c.id) + '<div class="meta">' + esc(c['狀態']) + '</div>').join('') || '—') + '</td><td>' + (esc(r['續借']) || '—') + '</td><td></td></tr>').join('') ||
        '<tr><td colspan="11" class="muted">沒有符合的資料</td></tr>') + '</tbody></table></div>' +
      '<p class="meta">本表以統計時間為準。同一人有多張借用單時分列，學號相同者相鄰。<span class="en">As of the time above; one row per loan.</span></p>';
  };
  ['#clQ'].forEach((s) => { $(s).oninput = draw; });
  ['#clSort', '#clId', '#clDesc', '#clOver', '#clCase', '#clTemp'].forEach((s) => { $(s).onchange = draw; });
  draw();
  $('#clPrint').onclick = () => window.print();
  $('#clCsv').onclick = () => downloadCsv(logCsv(CLEARANCE_CSV_COLUMNS, clearanceCsvRows(shown)), '未歸還清單_' + data.today.replace(/-/g, '') + '.csv');
}

// ----- 借用管理（借用 A）-----

/** 單張借用單的作廢、重新申請、立即刪除按鈕。 */
function bindLoanAdmin(view, data) {
  const l = data.loan;
  const id = l['借用單號'];
  const dlg = $('#dialog');
  const form = $('#dialogForm');
  const reload = () => viewLoan(view, [id]);
  if ($('#lnVoid')) $('#lnVoid').onclick = () => {
    form.innerHTML = '<h2>作廢 ' + esc(id) + '</h2><p class="meta">物品會馬上回到可借清單。這張單進回收區，' + data.keepDays + ' 天內可以重新申請，之後永久刪除。</p>' +
      '<label for="vReason">原因</label><select id="vReason"><option value="">請選擇</option>' + VOID_REASONS.map((r) => '<option>' + r + '</option>').join('') + '</select>' +
      '<label for="vNote">說明（原因選「其他」時必填）</label><input id="vNote" maxlength="200">' +
      '<div id="vErr" class="meta" style="color:var(--bad);margin-top:6px"></div>' +
      '<div class="row" style="margin-top:14px;justify-content:flex-end"><button value="cancel" formnovalidate>取消</button><button type="button" class="danger" id="vGo">作廢</button></div>';
    dlg.showModal();
    $('#vGo').onclick = async (ev) => {
      const err = voidReasonError($('#vReason').value, $('#vNote').value);
      if (err) { $('#vErr').textContent = err; return; }
      ev.target.disabled = true;
      try {
        await api('loan.void', { id, reason: $('#vReason').value, note: $('#vNote').value });
        dlg.close();
        toast('已作廢，物品已回到可借清單');
        reload();
      } catch (e) { ev.target.disabled = false; $('#vErr').textContent = e.message; }
    };
  };
  if ($('#lnApprove')) {
    $('#lnApprove').onclick = () => $('#lnApproveFile').click();
    $('#lnApproveFile').onchange = async () => {
      const file = $('#lnApproveFile').files[0];
      $('#lnApproveFile').value = '';
      if (!file) return;
      try {
        toast('上傳中…');
        let blob = file, mime = file.type;
        if (mime !== 'application/pdf') { blob = await compressImage(file, 2400, 0.85); mime = 'image/jpeg'; }
        await api('loan.uploadScan', { id, base64: await blobToBase64(blob), mime, name: file.name });
        const fresh = await api('loan.get', { id });
        const r = await api('loan.approve', { id, version: fresh.loan['版本'] });
        toast('已完成補簽核');
        renderLoan(view, r);
      } catch (e) { toast(e.message, true); }
    };
  }
  if ($('#lnPurge')) $('#lnPurge').onclick = () => {
    form.innerHTML = '<h2>永久刪除 ' + esc(id) + '</h2><p class="meta">借用單、明細與上傳過的簽核單都會刪除，不能復原（操作紀錄只留單號與件數）。</p>' +
      '<label for="pConfirm">輸入單號 ' + esc(id) + ' 確認</label><input id="pConfirm" autocomplete="off" autocapitalize="characters">' +
      '<div class="row" style="margin-top:14px;justify-content:flex-end"><button value="cancel" formnovalidate>取消</button><button type="button" class="danger" id="pGo">永久刪除</button></div>';
    dlg.showModal();
    $('#pGo').onclick = async (ev) => {
      if ($('#pConfirm').value.trim().toUpperCase() !== id) { toast('單號不符', true); return; }
      ev.target.disabled = true;
      try {
        await api('loan.purge', { id });
        dlg.close();
        toast('已永久刪除');
        location.hash = '#/loans';
      } catch (e) { ev.target.disabled = false; toast(e.message, true); }
    };
  };
  if ($('#lnReapply')) $('#lnReapply').onclick = () => {
    const d = reapplyDates(l, taipeiToday());
    form.innerHTML = '<h2>重新申請 ' + esc(id) + '</h2><p class="meta">借用人 ' + esc(l['借用人姓名']) + '（' + esc(l['學號或職號']) + '），共 ' +
      data.details.length + ' 件。借用人資料沿用；物品由系統重新配，產生新單號並重新計算申請期限。</p>' +
      '<div class="row"><label class="grow1">預計借出日<input id="raFrom" type="date" min="' + taipeiToday() + '" value="' + d.from + '"></label>' +
      '<label class="grow1">預計歸還日<input id="raTo" type="date" min="' + taipeiToday() + '" value="' + d.to + '"></label></div>' +
      '<div id="raMsg" class="meta" style="margin-top:6px"></div>' +
      '<div class="row" style="margin-top:14px;justify-content:flex-end"><button value="cancel" formnovalidate>取消</button><button type="button" class="primary" id="raGo">重新申請</button></div>';
    dlg.showModal();
    let partial = false;
    $('#raGo').onclick = async (ev) => {
      ev.target.disabled = true;
      try {
        const r = await api('loan.reapply', { id, from: $('#raFrom').value, to: $('#raTo').value, partial });
        if (r.needConfirm) {
          partial = true;
          $('#raMsg').innerHTML = '<strong style="color:var(--bad)">同款可借的不夠：</strong>' + r.missing.map((m) => esc(m.name + (m.spec ? '（' + m.spec + '）' : '')) + ' 少 ' + m.count + ' 件').join('、') +
            '。<br>目前可配 ' + r.available + '／' + r.total + ' 件，要用這些件數申請嗎？再按一次「重新申請」確定。';
          ev.target.textContent = '用 ' + r.available + ' 件重新申請';
          ev.target.disabled = false;
          return;
        }
        dlg.close();
        toast('已重新申請為 ' + r.loans.map((x) => x['借用單號']).join('、') + (r.missing.length ? '（部分物品不足）' : ''));
        renderLoanSlip(view, r, false, '#/loans/' + encodeURIComponent(r.loans[0]['借用單號']), '開啟新借用單');
      } catch (e) { ev.target.disabled = false; $('#raMsg').textContent = e.message; }
    };
  };
}

const LOAN_TABS = [['申請中', [LOAN_APPLIED]], ['借出中', [LOAN_OUT]], ['已歸還', [LOAN_RETURNED]], ['回收區', [LOAN_VOID]]];
const taipeiToday = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);

async function viewLoans(view) {
  view.innerHTML = '<h1>借用</h1><p class="muted">載入中…</p>';
  let data;
  try { data = await apiView('loan.list', {}, () => viewLoans(view)); } catch (e) { view.innerHTML = '<h1>借用</h1><div class="card"><p>' + esc(e.message) + '</p></div>'; return; }
  const saved = Number(storeGet('asset.loanTab') || 0);
  const tab = LOAN_TABS[saved] ? saved : 0;
  view.innerHTML = '<h1>借用</h1><div class="tabs">' + LOAN_TABS.map((t, i) => '<button type="button" data-t="' + i + '" class="' + (i === tab ? 'on' : '') + '">' +
    t[0] + ' ' + data.loans.filter((l) => t[1].indexOf(l['狀態']) !== -1).length + '</button>').join('') + '</div>' +
    '<div class="card"><div class="row"><input id="loQ" class="grow1" type="search" placeholder="單號、借用人、學號、系所編號…"><a class="btn" href="#/public">可借設備</a>' +
    '<a class="btn" href="#/waitlist">候補</a>' + (can(state.me.role, 'system.manage') ? '<button type="button" id="loMail">提醒信</button>' : '') + '</div></div><div id="loList"></div>';
  view.querySelectorAll('[data-t]').forEach((b) => { b.onclick = () => { storeSet('asset.loanTab', b.dataset.t); viewLoans(view); }; });
  const draw = () => {
    const words = $('#loQ').value.toLowerCase().split(/\s+/).filter(Boolean);
    const list = data.loans.filter((l) => LOAN_TABS[tab][1].indexOf(l['狀態']) !== -1).filter((l) => {
      const text = [l['借用單號'], l['借用人姓名'], l['學號或職號'], l['系所單位']].concat(l.items.map((i) => i.code)).join(' ').toLowerCase();
      return words.every((w) => text.indexOf(w) !== -1);
    });
    $('#loList').innerHTML = '<div class="card"><ul class="list">' + (list.map((l) => '<li><a href="#/loans/' + encodeURIComponent(l['借用單號']) + '" style="color:inherit;text-decoration:none">' +
      '<div class="row spread"><strong>' + esc(l['借用單號']) + ' ' + esc(l['借用人姓名']) + '</strong>' +
      (l['續借申請'] ? '<span class="chip warn">續借申請</span>' : isApprovalPending(l) ? '<span class="chip warn">待補簽核</span>' : '<span class="chip">' + esc(l['狀態']) + '</span>') + '</div>' +
      (l['狀態'] === LOAN_VOID ? '<div class="meta">' + esc(l['作廢原因'] || VOID_REASON_EXPIRED) + '｜' + voidLeftText(l, data.keepDays) + '</div>' : '') +
      '<div class="meta">' + esc(l['系所單位']) + '｜' + esc(l['預計借出日']) + ' ～ ' + esc(l['預計歸還日']) + '｜申請 ' + esc(String(l['申請時間']).slice(0, 16)) + '</div>' +
      '<div class="codes" style="margin-top:4px">' + l.items.map((i) => '<span class="chip">' + esc(i.code) + '</span>').join('') + '</div></a></li>').join('') ||
      '<li class="muted">沒有借用單</li>') + '</ul></div>';
  };
  $('#loQ').oninput = draw;
  // 調閱：輸入完整單號（含續借 -R1、歸還收據 -T2、申請 -Q1）按 Enter 直接開
  $('#loQ').onkeydown = (ev) => {
    if (ev.key !== 'Enter') return;
    const m = $('#loQ').value.trim().toUpperCase().match(/^(L\d{8}-\d+)(?:-[RTQ]\d+)?$/);
    if (m) { ev.preventDefault(); location.hash = '#/loans/' + encodeURIComponent(m[1]); }
  };
  draw();
  if ($('#loMail')) $('#loMail').onclick = showReminderPreview;
  if (LOAN_TABS[tab][1][0] === LOAN_VOID) {
    $('#loList').insertAdjacentHTML('beforebegin', '<p class="meta muted">作廢的單（手動作廢、申請中超過期限自動作廢）放在這裡，' + data.keepDays +
      ' 天後永久刪除；期間可以打開單子「重新申請」，不用重填借用人資料。</p>');
  }
}

/** Super：預覽今天的提醒信、手動寄出（平常每天 3 點排程自動寄）。 */
async function showReminderPreview() {
  const dlg = $('#dialog');
  const form = $('#dialogForm');
  form.innerHTML = '<h2>今天的提醒信</h2><p class="muted">產生中…</p>';
  dlg.showModal();
  let p;
  try { p = await api('loan.reminderPreview', {}); } catch (e) { form.innerHTML = '<h2>提醒信</h2><p>' + esc(e.message) + '</p><div class="row" style="justify-content:flex-end"><button value="cancel">關閉</button></div>'; return; }
  const mailBox = (to, subject, body) => '<details class="mailbox"><summary><strong>' + esc(subject) + '</strong><div class="meta">寄給 ' + esc(to) + '</div></summary><pre>' + esc(body) + '</pre></details>';
  const total = p.borrower.length + (p.digest ? 1 : 0);
  form.innerHTML = '<h2>今天的提醒信（' + esc(p.today) + '）</h2>' +
    '<p class="meta">每天 3 點自動寄出。借用人的到期提醒、補簽提醒，同一個日期只寄一次；管理者彙整每天有事項就寄。今日剩餘寄信額度 ' + p.quota + '。</p>' +
    '<h3 class="sec">給借用人（' + p.borrower.length + '）</h3>' + (p.borrower.map((b) => mailBox(b.to, b.subject, b.body)).join('') || '<p class="muted">沒有</p>') +
    '<h3 class="sec">管理者每日彙整</h3>' + (p.digest ? mailBox(p.digest.to.join('、'), p.digest.subject, p.digest.body) : '<p class="muted">今天沒有逾期、待補簽或即將到期的單</p>') +
    '<div class="row" style="margin-top:14px;justify-content:flex-end"><button value="cancel" formnovalidate>關閉</button>' +
    (total ? '<button type="button" class="primary" id="rmSend">立即寄出 ' + total + ' 封</button>' : '') + '</div>';
  if ($('#rmSend')) $('#rmSend').onclick = async (ev) => {
    ev.target.disabled = true;
    try {
      const r = await api('loan.reminderSend', {});
      dlg.close();
      toast('已寄出 ' + r.sent + ' 封' + (r.skipped ? '，' + r.skipped + ' 封未寄出' : ''), !!r.skipped);
    } catch (e) { ev.target.disabled = false; toast(e.message, true); }
  };
}

function voidLeftText(l, keepDays) {
  const left = voidDaysLeft(l, taipeiToday(), keepDays);
  return left < 0 ? '沒有作廢時間，不會自動刪除' : left === 0 ? '今天會永久刪除' : '剩 ' + left + ' 天永久刪除';
}

async function viewLoanL05(view, params) {
  view.innerHTML = '<p class="muted">載入中…</p>';
  let data;
  try { data = await apiView('loan.get', { id: params[0] }); } catch (e) {
    view.innerHTML = '<div class="card"><p>' + esc(e.message) + '</p></div>';
    return;
  }
  const id = data.loan['借用單號'];
  if (!data.loan['借出時間']) {
    view.innerHTML = '<div class="card"><p>這張單還沒借出，沒有借用證明。</p></div><a class="btn" href="#/loans/' + encodeURIComponent(id) + '">回借用單</a>';
    return;
  }
  view.innerHTML = l05Html(data) +
    '<div class="row no-print" style="margin-top:12px"><button type="button" class="primary" id="slipPrint">列印借用證明</button>' +
    '<a class="btn" href="#/loans/' + encodeURIComponent(id) + '">回借用單</a></div>';
  view.querySelectorAll('.slip-page').forEach((p, i) => { if (i) p.classList.add('pb'); });
  $('#slipPrint').onclick = () => window.print();
  drawSlipQrs(view);
}

/** 星期：「二 Tue」。 */
function weekdayText(dateText) {
  const d = new Date(Date.parse(dateText + 'T00:00:00Z')).getUTCDay();
  return '日一二三四五六'[d] + ' <span class="en">' + ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d] + '</span>';
}

/** L05 借用證明（借用人收執）：應還日大字、借出物品、簽核狀態、待補簽核期限、借用人簽收與經手人簽名。 */
function l05Html(data) {
  const l = data.loan;
  const id = l['借用單號'];
  const items = data.details.filter((d) => d['狀態'] === DETAIL_OUT || d['狀態'] === DETAIL_RETURNED);
  // 第 1 頁印前 8 件，其餘從第 2 頁起每頁 18 件
  const rows = items.map((d, i) => ({ no: i + 1, d }));
  const first = rows.slice(0, 8);
  const rest = [];
  for (let i = 8; i < rows.length; i += 18) rest.push(rows.slice(i, i + 18));
  const total = 1 + rest.length;
  const pageNo = (n) => '第 ' + n + '／' + total + ' 頁 <span class="en">Page ' + n + ' of ' + total + '</span>';
  const unitName = data.unit || '';
  const sup = supervisorTitle(findUnit(data.units, l['保管單位']));
  const scans = String(l['簽核單'] || '').split(',').filter(Boolean).length;
  const cert = currentCertId(l);
  const lastRenew = (data.renewals || []).find((r) => r['狀態'] === RENEW_APPROVED);
  const head = (n, sub) => '<div class="slip-head"><div class="slip-qr" data-qr="' + esc(loanQrUrl(cert)) + '" aria-label="QR"></div>' +
    '<div class="slip-title"><h1>' + esc(unitName) + ' 設備借用證明' + (sub ? '<small>' + sub + '</small>' : '') +
    '<span class="en">' + esc(EN[unitName] || '') + ' — Equipment Loan Certificate</span></h1>' +
    '<div class="meta">借用單號 <span class="en">Loan No.</span>：<strong class="slip-id">' + esc(cert) + '</strong>　借出時間 <span class="en">Issued</span>：' +
    esc(String(l['借出時間']).slice(0, 16)) + '</div>' +
    (lastRenew ? '<div class="meta"><strong>第 ' + esc(lastRenew['次數']) + ' 次續借</strong>：取代先前的借用證明，原證明於 ' + esc(String(lastRenew['核准時間']).slice(0, 16)) + ' 失效。' +
      '<span class="en"> Extension ' + esc(lastRenew['次數']) + ' — replaces the previous certificate, which became invalid at ' + esc(String(lastRenew['核准時間']).slice(0, 16)) + '.</span></div>' : '') + '</div>' +
    '<div class="slip-form">表單 COIC-L05<br>版本 2026.12<br>借用人收執 <span class="en">Borrower copy</span><br>' + pageNo(n) + '</div></div>';
  const colgroup = '<colgroup><col style="width:6%"><col style="width:16%"><col><col style="width:20%"><col style="width:24%"></colgroup>';
  const table = (rows) => '<table class="grid-table slip-items">' + colgroup +
    '<thead><tr><th>#</th><th>系所編號 <span class="en">Equip. No.</span></th><th>名稱／規格 <span class="en">Item</span></th>' +
    '<th>財產編號 <span class="en">Inventory No.</span></th><th>配件／外觀 <span class="en">Accessories / Condition</span></th></tr></thead><tbody>' +
    rows.map((r) => '<tr><td>' + r.no + '</td><td><strong>' + esc(r.d['系所內部編號'] || r.d.item['系所編號'] || '') + '</strong></td><td>' + esc(r.d['名稱']) +
      (r.d.item['規格'] ? '<div class="meta">' + esc(r.d.item['規格']) + '</div>' : '') + '</td><td>' + esc(r.d.item['資產編號'] || '—') + '</td><td>' +
      esc(r.d['備註'] || '') + '</td></tr>').join('') + '</tbody></table>';
  const signText = [
    l['指導教授已簽'] === SIGN_NA ? '指導教授不適用 Advisor N/A' : '指導教授' + (l['指導教授已簽'] === SIGN_YES ? '已簽 Advisor signed' : '未簽 Advisor not signed'),
    l['主管已簽'] === SIGN_NA ? '不需主管簽核 No head approval required' : sup.zh.replace('保管單位主管：', '') + (l['主管已簽'] === SIGN_YES ? '已簽 signed' : '待補簽 pending'),
    '申請單掃描檔 ' + scans + ' 個 Signed form files: ' + scans,
  ].join('｜');
  const page1 = '<div class="slip-page">' + head(1, '') +
    '<div class="l05-top"><div class="slip-info l05-who">' +
    '<div class="f wide"><span class="k">借用人 <span class="en">Borrower</span></span><span class="v"><strong>' + esc(l['借用人姓名']) + '</strong>（' + esc(l['學號或職號']) + '）　' +
      esc(l['系所單位'] || '') + '</span></div>' +
    '<div class="f wide"><span class="k">手機 <span class="en">Mobile</span></span><span class="v">' + esc(l['手機'] || '') + (l['分機'] ? ' ／ 分機 ' + esc(l['分機']) : '') + '</span></div>' +
    '<div class="f wide"><span class="k">保管單位 <span class="en">Unit</span></span><span class="v">' + esc(unitLabel(data.units, l['保管單位']) || '') + '</span></div></div>' +
    '<div class="l05-due"><span>應還日期 <span class="en">Due Date</span></span><strong>' + esc(l['預計歸還日']) + '</strong><span>（' + weekdayText(l['預計歸還日']) + '）</span></div></div>' +
    '<h2 class="slip-h">借出物品 <span class="en">Items Issued</span>（共 ' + items.length + ' 件 <span class="en">' + items.length + ' items</span>）</h2>' +
    table(first) + (!rest.length ? '' :
      '<div class="slip-see">其餘 ' + (items.length - 8) + ' 件詳第 2' + (total > 2 ? '～' + total : '') + ' 頁<span class="en">Remaining ' + (items.length - 8) +
      ' items on page' + (total > 2 ? 's 2–' + total : ' 2') + '</span></div>') +
    '<p class="meta">簽核 <span class="en">Approval</span>：' + esc(signText) + '</p>' +
    (isApprovalPending(l) ? '<div class="slip-see l05-pending">待補簽核 Approval Pending：' + esc(sup.zh) + ' 尚未簽核，請於 ' + esc(l['補簽期限']) +
      ' 前補簽並交回系辦，逾期視同逾期未還。<span class="en">Head of unit approval is pending. Submit it by ' + esc(l['補簽期限']) +
      ' or the loan will be treated as overdue.</span></div>' : '') +
    '<div class="signs"><div>借用人簽收 <span class="en">Received by Borrower</span><small class="meta">已核對物品、配件與外觀 Items checked</small><span></span></div>' +
    '<div>借出經手人簽名 <span class="en">Issued by Staff</span><span></span></div>' +
    '<div>時間 <span class="en">Time</span>：　　月　　日　　時　　分<span></span></div></div>' +
    '<p class="meta slip-terms">到期前 3 天系統會寄信提醒。要續借請在到期前掃上方 QR 申請（需驗證手機）；有人候補同款時不能續借。遺失或損壞應立即通知系辦，並依規定賠償。' +
    '<span class="en" style="display:block">A reminder is emailed 3 days before the due date. To extend, scan the QR code above before the due date (mobile number required); no extension if others are waiting. Report any loss or damage immediately; compensation follows university rules.</span></p></div>';
  const more = rest.map((rows, i) => '<div class="slip-page">' + head(i + 2, '借出物品（續）<span class="en">Items (cont.)</span>') +
    '<div class="meta slip-unit">借用人 <span class="en">Borrower</span>：<strong>' + esc(l['借用人姓名']) + '</strong>　應還日期 <span class="en">Due</span>：<strong>' + esc(l['預計歸還日']) +
    '</strong>　第 ' + rows[0].no + '～' + rows[rows.length - 1].no + ' 件，共 ' + items.length + ' 件</div>' + table(rows) + '</div>').join('');
  return '<div class="slip">' + page1 + more + '</div>';
}

// ----- L03 歸還收據（2026-12-04）：每次歸還一張，兩份內容不同 -----
// 系辦存查聯：本次歸還＋整張單的歷程（申請、借出、續借、每次歸還、異常案件，各附時間與單號）與每件最早、最後的照片檔名，供日後調閱。
// 借用人收執聯：本次歸還的物品與狀況、還沒還的、結案或未結案件說明；借用人可在「查詢借用單」自己重印。

/** 明細的顯示欄位（管理端 loan.get 與借用人 loan.lookup 的欄位名稱不同）。 */
function detailView(d) {
  const item = d.item || {};
  return { id: d['明細編號'], code: d['系所內部編號'] || d['系所編號'] || item['系所編號'] || '', name: d['名稱'] || item['名稱'] || '',
    spec: d['規格'] || item['規格'] || '', asset: item['資產編號'] || '', status: d['狀態'], photos: d.photos || [] };
}

/** 案件目前的處理情形（L03 用）：已結案寫處理結果與日期，未結寫狀態。 */
function l03CaseState(c, office) {
  if (c['狀態'] !== '已結案') return { ok: false, text: c['狀態'] || '處理中', en: c['狀態'] === '待裁定' ? 'Pending decision' : 'In progress' };
  const extra = office ? [c['收到品名規格'], c['裁定結果']].filter(Boolean).join('；') : '';
  return { ok: true, text: '已結案' + (c['處理結果'] ? '：' + c['處理結果'] : '') + (extra ? '（' + extra + '）' : '') +
    (c['結案時間'] ? '，' + String(c['結案時間']).slice(0, 10) : ''), en: 'Closed' };
}

/**
 * 異常案件處理情形（L03 用）：列出相關案件與目前狀態（以列印當時為準），
 * 這樣缺件、損壞處理完後重印，就看得到已結案，不會只看到「缺件」。未結的另外寫清楚不代表已處理完畢。
 */
function l03CasesHtml(cases, detailIds, codeOf, office) {
  const mine = (cases || []).filter((c) => !detailIds || detailIds.indexOf(c['來源編號']) !== -1);
  if (!mine.length) return '';
  const open = mine.filter((c) => c['狀態'] !== '已結案');
  return '<h2 class="slip-h">異常案件處理情形 <span class="en">Case status</span>（' + esc(taipeiToday()) + ' 列印時 <span class="en">as of printing</span>）</h2>' +
    '<table class="grid-table slip-items l03-small"><thead><tr><th>案件編號 <span class="en">Case</span></th><th>物品 <span class="en">Item</span></th><th>類型 <span class="en">Type</span></th>' +
    (office ? '<th>處理方式</th>' : '') + '<th>處理情形 <span class="en">Status</span></th></tr></thead><tbody>' +
    mine.map((c) => {
      const st = l03CaseState(c, office);
      return '<tr><td>' + esc(c['案件編號']) + '</td><td>' + esc(codeOf(c['來源編號']) || '') + '</td><td>' + esc(c['異常類型'] || '') + '</td>' +
        (office ? '<td>' + esc(c['處理方式'] || '—') + '</td>' : '') + '<td><strong style="color:var(--' + (st.ok ? 'ok' : 'bad') + ')">' + esc(st.text) + '</strong> <span class="en">' + st.en + '</span></td></tr>';
    }).join('') + '</tbody></table>' +
    (open.length ? '<div class="slip-see l05-pending">尚有異常案件 ' + esc(open.map((c) => c['案件編號'] + '（' + (c['狀態'] || '處理中') + '）').join('、')) +
      '：結案前借用人仍列在未歸還清單，本收據不代表已全部處理完畢。<span class="en">Open case(s) ' + esc(open.map((c) => c['案件編號']).join(', ')) +
      ': the borrower stays on the outstanding list until closed; this receipt is not a final clearance.</span></div>'
      : '<p class="meta">以上異常案件均已處理完畢。<span class="en">All cases above have been closed.</span></p>');
}

/**
 * 一張 L03。ctx：{ loan, details, batch（returns 的一筆）, unit, cases, office（系辦存查聯）, renewals, returns, managers }。
 */
function l03Html(ctx) {
  const l = ctx.loan;
  const id = l['借用單號'];
  const b = ctx.batch;
  const all = ctx.details.map(detailView);
  const mine = all.filter((d) => b.detailIds.indexOf(d.id) !== -1);
  const later = new Set((ctx.returns || []).filter((x) => x.n > b.n).reduce((a, x) => a.concat(x.detailIds), []));
  // 這次之後還沒還的：當時還在外面的（目前借出中，或之後幾批才還的）
  const left = all.filter((d) => d.status === DETAIL_OUT || later.has(d.id));
  const who = (email) => managerLabel(email, ctx.managers) || email || '';
  const copy = ctx.office ? '系辦存查聯 <span class="en">Office copy</span>' : '借用人收執聯 <span class="en">Borrower copy</span>';
  const closing = b.closing && !left.length;
  const head = '<div class="slip-head"><div class="slip-qr" data-qr="' + esc(loanQrUrl(id)) + '" aria-label="QR"></div>' +
    '<div class="slip-title"><h1>' + esc(ctx.unit || '') + ' 設備歸還收據<span class="en">' + esc(EN[ctx.unit] || '') + ' — Equipment Return Receipt</span></h1>' +
    '<div class="meta">收據編號 <span class="en">Receipt No.</span>：<strong class="slip-id">' + esc(b.no) + '</strong>　借用單號 <span class="en">Loan No.</span>：' + esc(id) +
    '　歸還時間 <span class="en">Returned</span>：' + esc(String(b.time).slice(0, 16)) + '</div></div>' +
    '<div class="slip-form">表單 COIC-L03<br>版本 2026.12<br>' + copy + '</div></div>';
  const who1 = '<div class="slip-info l05-who"><div class="f wide"><span class="k">借用人 <span class="en">Borrower</span></span><span class="v"><strong>' + esc(l['借用人姓名']) + '</strong>（' +
    esc(l['學號或職號']) + '）　' + esc(l['系所單位'] || '') + (ctx.office && l['手機'] ? '　手機 ' + esc(l['手機']) : '') + '</span></div>' +
    '<div class="f wide"><span class="k">經辦 <span class="en">Received by</span></span><span class="v">' + esc(ctx.office ? who(b.handler) : (b.handler || '')) + '</span></div></div>';
  const rows = mine.map((d, i) => {
    const cond = (b.conditions || {})[d.id] || '';
    const back = d.photos.filter((p) => p.purpose === '歸還').map((p) => p.name);
    return '<tr><td>' + (i + 1) + '</td><td><strong>' + esc(d.code) + '</strong></td><td>' + esc(d.name) + (d.spec ? '<div class="meta">' + esc(d.spec) + '</div>' : '') + '</td>' +
      (ctx.office ? '<td>' + esc(d.asset || '—') + '</td>' : '') + '<td><strong' + (cond && cond !== '正常' ? ' style="color:var(--bad)"' : '') + '>' + esc(cond) + '</strong>' +
      (ctx.cases || []).filter((c) => c['來源編號'] === d.id).map((c) => {
        const st = l03CaseState(c, false);
        return '<div class="meta" style="color:var(--' + (st.ok ? 'ok' : 'bad') + ')">→ ' + esc(c['案件編號'] + ' ' + st.text) + '</div>';
      }).join('') + '</td>' +
      (ctx.office ? '<td class="meta">' + esc(back.join('、')) + '</td>' : '') + '</tr>';
  }).join('');
  const table = '<table class="grid-table slip-items"><thead><tr><th>#</th><th>系所編號 <span class="en">No.</span></th><th>名稱／規格 <span class="en">Item</span></th>' +
    (ctx.office ? '<th>財產編號 <span class="en">Inventory No.</span></th>' : '') + '<th>狀況 <span class="en">Condition</span></th>' +
    (ctx.office ? '<th>歸還照片 <span class="en">Return photos</span></th>' : '') + '</tr></thead><tbody>' + rows + '</tbody></table>';
  const openCase = (ctx.cases || []).some((c) => c['狀態'] !== '已結案');
  const status = closing
    ? (openCase ? '<div class="l03-done">物品全部歸還；異常案件另案處理 <span class="en">All items returned — open case(s) handled separately</span></div>'
      : (ctx.cases || []).length ? '<div class="l03-done">全部歸還，異常案件已處理完畢，本單結案 <span class="en">All items returned and all cases closed — loan closed</span></div>'
      : '<div class="l03-done">全部歸還，本單結案 <span class="en">All items returned — loan closed</span></div>')
    : left.length ? '<p><strong>尚未歸還 <span class="en">Still on loan</span>（' + left.length + ' 件）</strong>：' + esc(left.map((d) => d.code + ' ' + d.name).join('、')) + '</p>' : '';
  const codeOf = (detailId) => (all.find((d) => d.id === detailId) || {}).code;
  const caseNote = l03CasesHtml(ctx.cases, ctx.office ? null : mine.map((d) => d.id).concat(left.map((d) => d.id)), codeOf, ctx.office);
  let history = '';
  if (ctx.office) {
    const ev = loanHistory(ctx);
    history = '<h2 class="slip-h">借用歷程 <span class="en">History</span></h2><table class="grid-table slip-items l03-small"><colgroup><col style="width:17%"><col style="width:13%"><col style="width:27%"><col style="width:11%"><col></colgroup>' +
      '<thead><tr><th>時間</th><th>事件</th><th>單號／文件</th><th>經手</th><th>說明</th></tr></thead><tbody>' +
      ev.map((e) => '<tr><td>' + esc(String(e.time || '').slice(0, 16)) + '</td><td>' + esc(e.what) + '</td><td>' + esc(e.doc || '') + '</td><td>' + esc(e.by || '') + '</td><td class="meta">' + esc(e.note || '') + '</td></tr>').join('') +
      '</tbody></table>' +
      '<h2 class="slip-h">照片檔名索引 <span class="en">Photo index</span>（雲端與 NAS：照片／系所物品或固定資產／編號）</h2><table class="grid-table slip-items l03-small"><colgroup><col style="width:16%"><col><col></colgroup><thead><tr><th>系所編號</th><th>最早（借出）</th><th>最後（歸還）</th></tr></thead><tbody>' +
      all.filter((d) => d.photos.length).map((d) => {
        const out = d.photos.filter((p) => p.purpose === '借出').map((p) => p.name).sort();
        const back = d.photos.filter((p) => p.purpose === '歸還').map((p) => p.name).sort();
        return '<tr><td>' + esc(d.code) + '</td><td class="meta">' + esc(out[0] || '—') + (out.length > 1 ? ' 等 ' + out.length + ' 張' : '') + '</td><td class="meta">' +
          esc(back[back.length - 1] || '—') + (back.length > 1 ? ' 等 ' + back.length + ' 張' : '') + '</td></tr>';
      }).join('') + '</tbody></table>';
  }
  const signs = ctx.office
    ? '<div class="signs l03-signs"><div>借用人簽名 <span class="en">Borrower</span><small class="meta">確認歸還物品與狀況 Items and condition confirmed</small><span></span></div>' +
      '<div>經辦簽名 <span class="en">Staff</span><span></span></div><div>時間 <span class="en">Time</span>：　　月　　日　　時　　分<span></span></div></div>'
    : '<div class="signs"><div>經辦簽名或系辦章 <span class="en">Staff signature / office stamp</span><span></span></div><div>日期 <span class="en">Date</span><span></span></div></div>';
  const terms = ctx.office ? '' : '<p class="meta slip-terms">本收據證明上列物品已於上述時間歸還；內容以系辦存查聯為準。離校清查以系統「未歸還清單」為準。' +
    '<span class="en" style="display:block">This receipt confirms the items above were returned at the time shown; the office copy prevails. Departure clearance follows the system’s outstanding list.</span></p>';
  return '<div class="slip"><div class="slip-page">' + head + who1 + '<h2 class="slip-h">本次歸還 <span class="en">Items returned</span>（' + mine.length + ' 件）</h2>' + table +
    status + caseNote + history + signs + terms + '</div></div>';
}

/** 一張單的歷程（時間排序）：申請、借出、補簽、續借、每次歸還、異常案件、作廢。 */
function loanHistory(ctx) {
  const l = ctx.loan;
  const id = l['借用單號'];
  const who = (email) => managerLabel(email, ctx.managers) || email || '';
  const ev = [{ time: l['申請時間'], what: '申請', doc: 'L01 ' + id, note: l['預計借出日'] + ' ～ ' + (l['預計歸還日'] || '') }];
  if (l['借出時間']) {
    const issuer = (ctx.details || []).map((d) => d['借出經手人']).find(Boolean);
    const scans = String(l['簽核單'] || '').split(',').filter(Boolean).length;
    ev.push({ time: l['借出時間'], what: '借出', doc: 'L05 ' + id, by: who(issuer), note: '簽核單掃描 ' + scans + ' 個' + (l['主管已簽'] === SIGN_NO ? '；主管待補簽' : '') });
  }
  if (l['補簽完成時間']) ev.push({ time: l['補簽完成時間'], what: '主管補簽完成', doc: 'L01 ' + id });
  (ctx.renewals || []).slice().reverse().forEach((r) => {
    ev.push({ time: r['申請時間'] || r['建立時間'], what: '續借申請', doc: 'L06 ' + (r['申請編號'] || ''), note: '至 ' + (r['續借至'] || '') });
    if (r['狀態'] === RENEW_APPROVED) ev.push({ time: r['核准時間'], what: '續借核准', doc: 'L05 ' + (r['續借編號'] || ''), by: who(r['經辦']), note: '新應還日 ' + (r['續借至'] || '') });
    else if (r['狀態'] && r['狀態'] !== RENEW_PENDING) ev.push({ time: r['修改時間'], what: '續借' + r['狀態'], doc: r['申請編號'] || '' });
  });
  (ctx.returns || []).forEach((b) => {
    const bad = b.detailIds.filter((x) => ((b.conditions || {})[x] || '正常') !== '正常').length;
    ev.push({ time: b.time, what: b.closing ? '歸還（結案）' : '分批歸還', doc: 'L03 ' + b.no, by: who(b.handler), note: b.detailIds.length + ' 件' + (bad ? '，' + bad + ' 件異常' : '') });
  });
  (ctx.cases || []).forEach((c) => {
    ev.push({ time: c['登記時間'], what: '異常案件', doc: 'L04 ' + c['案件編號'], note: c['異常類型'] + (c['處理方式'] ? '｜' + c['處理方式'] : '') });
    if (c['結案時間']) ev.push({ time: c['結案時間'], what: '案件結案', doc: c['案件編號'], note: [c['處理結果'], c['收到品名規格'], c['裁定結果']].filter(Boolean).join('；') });
  });
  if (l['狀態'] === LOAN_VOID) ev.push({ time: l['修改時間'], what: '作廢', note: l['作廢原因'] || '' });
  return ev.filter((e) => e.time).sort((a, b) => String(a.time).localeCompare(String(b.time)));
}

/** 管理：列印某次歸還的 L03（預設兩聯都印，可只印一聯）。 */
async function viewLoanL03(view, params) {
  view.innerHTML = '<p class="muted">載入中…</p>';
  let data;
  try { data = await apiView('loan.get', { id: params[0] }); } catch (e) {
    view.innerHTML = '<div class="card"><p>' + esc(e.message) + '</p></div>';
    return;
  }
  const id = data.loan['借用單號'];
  const batch = (data.returns || []).find((b) => String(b.n) === String(params[1])) || (data.returns || []).slice(-1)[0];
  if (!batch) {
    view.innerHTML = '<div class="card"><p>這張單還沒有歸還紀錄。</p></div><a class="btn" href="#/loans/' + encodeURIComponent(id) + '">回借用單</a>';
    return;
  }
  const which = storeGet('l03.copies') || 'both';
  const ctx = Object.assign({}, data, { batch });
  const html = (which !== 'borrower' ? l03Html(Object.assign({}, ctx, { office: true })) : '') +
    (which !== 'office' ? l03Html(Object.assign({}, ctx, { office: false, batch: Object.assign({}, batch, { handler: managerLabel(batch.handler, data.managers) || batch.handler }) })) : '');
  view.innerHTML = '<div class="card no-print"><div class="row spread"><strong>' + esc(batch.no) + ' 歸還收據</strong><label>列印 <select id="l03Which">' +
    [['both', '兩聯（系辦存查＋借用人收執）'], ['office', '只印系辦存查聯'], ['borrower', '只印借用人收執聯']].map(([v, t2]) => '<option value="' + v + '"' + (v === which ? ' selected' : '') + '>' + t2 + '</option>').join('') +
    '</select></label></div><p class="meta">存查聯請借用人與經辦簽名後留存（可在借用單頁上傳掃描檔）；收執聯經辦簽名或蓋章後交給借用人。</p></div>' + html +
    '<div class="row no-print" style="margin-top:12px"><button type="button" class="primary" id="slipPrint">列印</button><a class="btn" href="#/loans/' + encodeURIComponent(id) + '">回借用單</a></div>';
  view.querySelectorAll('.slip-page').forEach((p, i) => { if (i) p.classList.add('pb'); });
  $('#l03Which').onchange = () => { storeSet('l03.copies', $('#l03Which').value); viewLoanL03(view, params); };
  $('#slipPrint').onclick = () => window.print();
  drawSlipQrs(view);
}

/** 借用單頁：歸還收據與歷程、照片檔名（調閱用）。 */
function loanRecordsHtml(data) {
  const id = data.loan['借用單號'];
  const returns = data.returns || [];
  const ev = loanHistory(data);
  const photos = data.details.map(detailView).filter((d) => d.photos.length);
  return '<div class="card"><h2>歸還收據 L03</h2>' + (returns.length ? '<ul class="list">' + returns.map((b) => '<li><div class="row spread"><span><strong>' + esc(b.no) + '</strong> ' +
    esc(String(b.time).slice(0, 16)) + '｜' + b.detailIds.length + ' 件' + (b.closing ? '｜<span class="chip ok">結案</span>' : '') + '</span><a class="btn small" href="#/loans/' + encodeURIComponent(id) + '/l03/' + b.n + '">列印 L03</a></div></li>').join('') + '</ul>'
    : '<p class="muted">還沒有歸還。每次歸還後會產生一張 L03（系辦存查聯＋借用人收執聯）。</p>') + '</div>' +
    '<details class="card"><summary><strong>歷程與文件（調閱）</strong></summary><table class="grid-table" style="margin-top:8px"><thead><tr><th>時間</th><th>事件</th><th>單號／文件</th><th>經手</th><th>說明</th></tr></thead><tbody>' +
    ev.map((e) => '<tr><td>' + esc(String(e.time).slice(0, 16)) + '</td><td>' + esc(e.what) + '</td><td>' + historyDocLink(id, e.doc, returns, data.cases) + '</td><td>' + esc(e.by || '') + '</td><td class="meta">' + esc(e.note || '') + '</td></tr>').join('') +
    '</tbody></table>' + (photos.length ? '<h3>照片</h3><ul class="list">' + photos.map((d) => '<li><strong>' + esc(d.code) + ' ' + esc(d.name) + '</strong><div class="row chips">' +
      d.photos.map((p) => '<button type="button" class="small" data-photo="' + esc(p.id) + '" title="' + esc(p.name) + '">' + esc(p.purpose) + '：' + esc(p.name) + '</button>').join('') + '</div></li>').join('') + '</ul>' : '') + '</details>';
}

/** 歷程裡的單號連到可列印的頁面。 */
function historyDocLink(id, doc, returns, cases) {
  const text = esc(doc || '');
  const m = String(doc || '').match(/^(L0\d) (\S+)$/);
  if (!m) return text;
  const base = '#/loans/' + encodeURIComponent(id);
  if (m[1] === 'L01') return '<a href="' + base + '/print">' + text + '</a>';
  if (m[1] === 'L05') return '<a href="' + base + '/l05">' + text + '</a>';
  if (m[1] === 'L06') return '<a href="' + base + '/l06">' + text + '</a>';
  if (m[1] === 'L03') { const b = (returns || []).find((x) => x.no === m[2]); return b ? '<a href="' + base + '/l03/' + b.n + '">' + text + '</a>' : text; }
  if (m[1] === 'L04') return '<a href="#/cases/' + encodeURIComponent(m[2]) + '/l04">' + text + '</a>';
  return text;
}

async function viewLoanPrint(view, params) {
  view.innerHTML = '<p class="muted">載入中…</p>';
  try {
    const data = await api('loan.get', { id: params[0] });
    const details = data.details.filter((d) => d['狀態'] !== DETAIL_VOID).map((d) => Object.assign({}, d, { '規格': d.item['規格'] }));
    const loan = Object.assign(loanForApplicant(data.loan, details), { group: data.group });
    renderLoanSlip(view, { loan, unit: data.unit, units: data.units }, false, '#/loans/' + encodeURIComponent(params[0]), '回借用單');
  } catch (e) {
    view.innerHTML = '<div class="card"><p>' + esc(e.message) + '</p></div>';
  }
}

async function viewLoan(view, params) {
  const id = params[0];
  view.innerHTML = '<h1>借用單 ' + esc(id) + '</h1><p class="muted">載入中…</p>';
  let data;
  try { data = await apiView('loan.get', { id }, () => viewLoan(view, params)); } catch (e) {
    view.innerHTML = '<h1>借用單</h1><div class="card"><p>' + esc(e.message) + '</p></div><a class="btn" href="#/loans">回借用</a>';
    return;
  }
  renderLoan(view, data);
}

function renderLoan(view, data) {
  renderLoanBody(view, data);
  bindLoanAdmin(view, data);
  bindRenewCard(view, data);
  // 歸還收據、歷程與照片（調閱）：放在頁尾「回借用」按鈕前
  const back = [...view.querySelectorAll('a.btn')].reverse().find((a) => a.getAttribute('href') === '#/loans');
  const html = loanRecordsHtml(data);
  if (back) back.insertAdjacentHTML('beforebegin', html); else view.insertAdjacentHTML('beforeend', html);
  view.querySelectorAll('[data-photo]').forEach((b) => { b.onclick = () => showPhotoIds([b.dataset.photo]); });
}

function renderLoanBody(view, data) {
  const l = data.loan;
  const id = l['借用單號'];
  const applying = l['狀態'] === LOAN_APPLIED;
  const kv = (k, v) => v ? '<tr><th>' + esc(k) + '</th><td>' + esc(v) + '</td></tr>' : '';
  // 借出作業的畫面狀態：每筆明細選哪件、是否核對、照片
  const lines = data.details.filter((d) => d['狀態'] === DETAIL_APPLIED).map((d) => ({
    d, itemId: d['資產鍵'], verified: false,
    photos: d.photos.filter((p) => p.purpose === '借出' && p.key === d['資產鍵']).map((p) => p.id),
  }));
  const codeOf = (line) => {
    if (!line.itemId) return '';
    if (line.itemId === line.d['資產鍵']) return line.d.item['系所編號'] || line.itemId;
    const c = (line.d.candidates || []).find((x) => x['物品ID'] === line.itemId);
    return (c && c['系所編號']) || line.itemId;
  };
  const head = '<h1>借用單 ' + esc(id) + '</h1><div class="row" style="margin:-4px 0 10px"><span class="chip accent">' + esc(l['狀態']) + '</span></div>' +
    '<div class="card"><table class="kv">' + kv('借用人', l['借用人姓名'] + '（' + l['學號或職號'] + '）') + kv('系所單位', l['系所單位']) +
    kv('身分', l['身分']) + kv('手機', l['手機'] + (l['分機'] ? '　分機 ' + l['分機'] : '')) + kv('Email', l['Email']) + kv('指導教授', l['指導教授']) +
    kv('用途', l['用途']) + kv('使用地點', l['使用地點']) +
    kv('保管單位', l['保管單位'] ? unitLabel(data.units, l['保管單位']) + (l['需主管簽核'] === '是' ? '（需主管簽核：' + supervisorTitle(findUnit(data.units, l['保管單位'])).zh.replace('保管單位主管：', '') + '）' : '（不需主管簽核）') : '') +
    ((data.group || []).length > 1 ? '<tr><th>同次申請</th><td>' + data.group.map((g) => g === id ? esc(g) : '<a href="#/loans/' + encodeURIComponent(g) + '">' + esc(g) + '</a>').join('、') + '</td></tr>' : '') +
    kv('預計期間', l['預計借出日'] + ' ～ ' + l['預計歸還日']) + kv('申請時間', l['申請時間']) + kv('借出時間', l['借出時間']) + kv('結案時間', l['結案時間']) + kv('備註', l['備註']) +
    kv('作廢原因', l['狀態'] === LOAN_VOID ? l['作廢原因'] || VOID_REASON_EXPIRED : '') +
    kv('簽核', l['指導教授已簽'] ? '指導教授 ' + l['指導教授已簽'] + '｜主管 ' + l['主管已簽'] + (l['補簽完成時間'] ? '（補簽 ' + l['補簽完成時間'] + '）' : '') : '') +
    '</table><div class="row" style="margin-top:8px"><a class="btn" href="#/loans/' + encodeURIComponent(id) + '/print">列印申請單 L01</a>' +
    (l['借出時間'] && l['狀態'] !== LOAN_VOID ? '<a class="btn primary" href="#/loans/' + encodeURIComponent(id) + '/l05">列印借用證明 L05</a>' : '') +
    (applying ? '<button type="button" class="danger" id="lnVoid">作廢</button>' : '') + '</div></div>' +
    (isApprovalPending(l) ? '<div class="card"><h2>' + (isApprovalLate(l, taipeiToday()) ? '<span class="chip bad">補簽逾期</span> ' : '<span class="chip warn">待補簽核</span> ') +
      '先借後補簽</h2><p class="meta">' + esc(supervisorTitle(findUnit(data.units, l['保管單位'])).zh) + ' 尚未簽核，期限 <strong>' + esc(l['補簽期限']) +
      '</strong>，過了當逾期處理。補簽後請上傳簽好的申請單，再按下方按鈕。</p>' +
      '<div class="row"><button type="button" class="primary" id="lnApprove">上傳簽好的單並完成補簽</button><input type="file" id="lnApproveFile" accept="image/*,application/pdf" hidden></div></div>' : '') +
    renewCardHtml(data) +
    (l['狀態'] === LOAN_VOID ? '<div class="card"><h2>回收區</h2><p class="meta">這張單已作廢，物品已回到可借清單。' + esc(voidLeftText(l, data.keepDays)) +
      '。要恢復請按「重新申請」：沿用借用人資料，物品重新配（原本那件還能借就用原本的，否則換同款），產生新單號，這張隨即刪除。</p>' +
      '<div class="row"><button type="button" class="primary" id="lnReapply">重新申請</button>' +
      (can(state.me.role, 'loan.purge') ? '<button type="button" class="danger" id="lnPurge">立即永久刪除</button>' : '') + '</div></div>' : '');

  if (!applying) {
    const rows = data.details.map((d) => '<li><div class="row spread"><strong><span class="code">' + esc(d['系所內部編號'] || d['資產鍵']) + '</span> ' + esc(d['名稱']) + '</strong>' +
      '<span class="chip">' + esc(d['狀態']) + '</span></div><div class="meta">' + (d['借出時間'] ? '借出 ' + esc(d['借出時間']) + ' ' + esc(d['借出經手人']) : '') +
      (d['申請物品'] ? '｜換件（原申請 ' + esc(d['申請物品']) + '）' : '') + (d['歸還時間'] ? '｜歸還 ' + esc(d['歸還時間']) : '') + (d['備註'] ? '｜' + esc(d['備註']) : '') + '</div>' +
      (d.photos.length ? '<button type="button" class="small" data-photos="' + esc(d.photos.map((p) => p.id).join(',')) + '">照片 ' + d.photos.length + '</button>' : '') + '</li>').join('');
    const scans = String(l['簽核單'] || '').split(',').filter(Boolean);
    const outs = data.details.filter((d) => d['狀態'] === DETAIL_OUT);
    const returnCard = outs.length ? '<div class="card"><div class="row spread"><h2 style="margin:0">歸還（尚未歸還 ' + outs.length + ' 件）</h2>' +
      '<button type="button" class="primary" id="rtScan">📷 掃 QR 核對</button></div>' +
      '<p class="meta muted">掃要歸還的物品（掃到不在這張單的會被擋）或勾選，每件拍 ' + RETURN_MIN_PHOTOS + ' 張、選狀況。可分批歸還；損壞、缺件會自動登記異常案件。</p>' +
      scanField('rt', '掃描器掃貼紙，或輸入系所編號後按 Enter', '核對') +
      '<ul class="list" id="rtLines"></ul><input type="file" id="rtFile" accept="image/*" hidden>' +
      '<div id="rtErr" class="meta" style="color:var(--bad);margin-top:6px"></div>' +
      '<div class="row" style="justify-content:flex-end;margin-top:8px"><button type="button" class="primary" id="rtGo">歸還勾選的物品</button></div></div>' : '';
    view.innerHTML = head + returnCard + '<div class="card"><h2>物品</h2><ul class="list">' + rows + '</ul></div>' +
      (l['狀態'] === LOAN_VOID ? '' : '<div class="card"><h2>簽核單掃描檔</h2><ul class="list">' + (scans.map((f, i) => '<li><button type="button" class="small" data-scan="' + esc(f) + '">簽核單 ' + (i + 1) + '</button></li>').join('') ||
        '<li class="muted">還沒有上傳。借出時簽好的借用單請掃描或拍照上傳。</li>') + '</ul>' +
        '<div class="row" style="margin-top:8px"><button type="button" class="primary" id="scanUp">上傳簽核單（照片或 PDF）</button><input type="file" id="scanFile" accept="image/*,application/pdf" hidden></div></div>') +
      '<a class="btn" href="#/loans">回借用</a>';
    view.querySelectorAll('[data-photos]').forEach((b) => { b.onclick = () => showPhotoIds(b.dataset.photos.split(',')); });
    view.querySelectorAll('[data-scan]').forEach((b) => {
      b.onclick = async () => {
        try {
          const f = await api('loan.scan', { id, fileId: b.dataset.scan });
          const bin = atob(f.base64); const arr = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          window.open(URL.createObjectURL(new Blob([arr], { type: f.mime })), '_blank');
        } catch (e) { toast(e.message, true); }
      };
    });
    if (outs.length) bindReturn(view, data, outs);
    if ($('#scanUp')) {
      $('#scanUp').onclick = () => $('#scanFile').click();
      $('#scanFile').onchange = async () => {
        const file = $('#scanFile').files[0];
        $('#scanFile').value = '';
        if (!file) return;
        try {
          toast('上傳中…');
          let blob = file, mime = file.type;
          if (mime !== 'application/pdf') { blob = await compressImage(file, 2400, 0.85); mime = 'image/jpeg'; }
          const r = await api('loan.uploadScan', { id, base64: await blobToBase64(blob), mime, name: file.name });
          toast('已上傳 ' + r.name);
          viewLoan(view, [id]);
        } catch (e) { toast(e.message, true); }
      };
    }
    return;
  }

  view.innerHTML = head + '<div class="card"><div class="row spread"><h2 style="margin:0">借出核對</h2><button type="button" class="primary" id="coScan">📷 掃 QR 核對</button></div>' +
    '<p class="meta muted">每件：掃貼紙 QR（或勾「已核對」）、拍 ' + CHECKOUT_MIN_PHOTOS + ' 張借出照片。可換成同款的其他件，或設為不借。勾選簽核並上傳簽好的申請單 L01 後按「借出」，接著印借用證明 L05 請借用人簽收。</p>' +
    scanField('co', '掃描器掃貼紙，或輸入系所編號後按 Enter', '核對') +
    '<ul class="list" id="coLines"></ul><input type="file" id="coFile" accept="image/*" hidden>' +
    '<h3 class="sec">簽核（借用申請單 L01）</h3>' +
    (l['身分'] === LOAN_IDENTITY_STAFF ? '<div class="meta">教職員借用：指導教授不適用</div>' : '<label class="radio"><input type="checkbox" id="coAdv"> 指導教授已簽</label>') +
    (l['需主管簽核'] === '是' ? '<label class="radio"><input type="checkbox" id="coSup"> ' + esc(supervisorTitle(findUnit(data.units, l['保管單位'])).zh) + ' 已簽</label>' +
      '<div class="meta muted">主管還沒簽也可以先借（先借後補簽）：不勾，借出後 ' + LATE_SIGN_DAYS + ' 天內補簽（依設定），過了當逾期。</div>'
      : '<div class="meta">這張單不需主管簽核（指導教授＋經辦核定）</div>') +
    '<div class="row" style="margin-top:6px"><button type="button" id="coScanUp">' + icon('upload', true) + ' 上傳簽好的申請單（照片或 PDF）</button>' +
    '<span class="meta" id="coScanCount"></span><input type="file" id="coScanFile" accept="image/*,application/pdf" hidden></div>' +
    '<label for="coNote">借出備註</label><input id="coNote">' +
    '<div id="coErr" class="meta" style="color:var(--bad);margin-top:6px"></div>' +
    '<div class="row" style="justify-content:flex-end;margin-top:8px"><button type="button" class="primary" id="coGo">借出</button></div></div>' +
    '<a class="btn" href="#/loans">回借用</a>';

  const drawLines = () => {
    $('#coLines').innerHTML = lines.map((line, i) => {
      const d = line.d;
      const opts = '<option value="' + esc(d['資產鍵']) + '">' + esc((d.item['系所編號'] || d['資產鍵']) + '（申請的）') + '</option>' +
        (d.candidates || []).map((c) => '<option value="' + esc(c['物品ID']) + '"' + (c['物品ID'] === line.itemId ? ' selected' : '') + '>換成 ' + esc(c['系所編號'] || c['物品ID']) + '</option>').join('') +
        '<option value=""' + (!line.itemId ? ' selected' : '') + '>（不借這件）</option>';
      const st = d.item['狀態'] !== '在庫' || d.item['開放借用'] !== '是' ? '<span class="chip bad">申請的這件目前' + esc(d.item['狀態']) + (d.item['開放借用'] !== '是' ? '、不開放' : '') + '，請換件或不借</span>' : '';
      return '<li data-i="' + i + '"><div><strong><span class="code">' + esc(codeOf(line) || '不借') + '</span> ' + esc(d['名稱']) + '</strong>' +
        (d.item['資產編號'] ? '<span class="chip">連結固定資產 ' + esc(d.item['資產編號']) + '</span>' : '') + ' ' + st + '</div>' +
        '<div class="row" style="margin-top:6px"><select data-sel="' + i + '" style="width:auto">' + opts + '</select>' +
        (line.itemId ? '<label class="radio"><input type="checkbox" data-ver="' + i + '"' + (line.verified ? ' checked' : '') + '> 已核對實物</label>' +
          '<button type="button" class="small primary" data-cam="' + i + '">📷</button><button type="button" class="small" data-lib="' + i + '">🖼</button>' +
          '<span class="chip ' + (line.photos.length >= CHECKOUT_MIN_PHOTOS ? 'ok' : 'warn') + '">照片 ' + line.photos.length + '／' + CHECKOUT_MIN_PHOTOS + '</span>' +
          (line.photos.length ? '<button type="button" class="small" data-see="' + i + '">看照片</button>' : '') : '') + '</div>' +
        '<div class="meta" data-msg="' + i + '"></div></li>';
    }).join('');
    $('#coLines').querySelectorAll('[data-sel]').forEach((el) => {
      el.value = lines[+el.dataset.sel].itemId;
      el.onchange = () => {
        const line = lines[+el.dataset.sel];
        line.itemId = el.value; line.verified = false;
        line.photos = line.d.photos.filter((p) => p.purpose === '借出' && p.key === line.itemId).map((p) => p.id);
        drawLines();
      };
    });
    $('#coLines').querySelectorAll('[data-ver]').forEach((el) => { el.onchange = () => { lines[+el.dataset.ver].verified = el.checked; }; });
    $('#coLines').querySelectorAll('[data-see]').forEach((el) => { el.onclick = () => showPhotoIds(lines[+el.dataset.see].photos); });
    $('#coLines').querySelectorAll('[data-cam],[data-lib]').forEach((el) => {
      el.onclick = () => {
        picking = +(el.dataset.cam || el.dataset.lib);
        if (el.dataset.cam !== undefined) $('#coFile').setAttribute('capture', 'environment'); else $('#coFile').removeAttribute('capture');
        $('#coFile').click();
      };
    });
  };
  let picking = -1;
  $('#coFile').onchange = async () => {
    const file = $('#coFile').files[0];
    $('#coFile').value = '';
    if (!file || picking < 0) return;
    const line = lines[picking];
    const msg = $('#coLines').querySelector('[data-msg="' + picking + '"]');
    try {
      msg.textContent = '上傳中…';
      const takenAt = await readExifDate(file);
      const blob = await compressImage(file);
      const rec = await api('loan.photo', { loanId: id, detailId: line.d['明細編號'], itemId: line.itemId, purpose: '借出', base64: await blobToBase64(blob), takenAt, originalName: file.name });
      line.photos.push(rec['照片編號']);
      line.d.photos.push({ id: rec['照片編號'], purpose: '借出', key: line.itemId, name: rec['檔名'] });
      drawLines();
    } catch (e) {
      msg.innerHTML = '<span style="color:var(--bad)">✖ ' + esc(e.message) + '</span>';
    }
  };
  // 掃 QR（相機或掃描器）：符合某筆目前選的物品→已核對；符合某筆的候選→換成那件並核對。回傳 { ok, msg }。
  const coCheck = (text) => {
    const p = parseQrText(text);
    if (!p || p.type !== 'ITEM') return { ok: false, msg: '不是系所物品的貼紙' };
    {
      const k = p.key;
      const match = (id2, code) => id2 === k || (code && code === k);
      let line = lines.find((ln) => ln.itemId && (match(ln.itemId, codeOf(ln))));
      if (!line) {
        line = lines.find((ln) => !ln.verified && (ln.d.candidates || []).some((c) => match(c['物品ID'], c['系所編號'])));
        if (line) {
          const c = line.d.candidates.find((x) => match(x['物品ID'], x['系所編號']));
          line.itemId = c['物品ID'];
          line.photos = line.d.photos.filter((ph) => ph.purpose === '借出' && ph.key === line.itemId).map((ph) => ph.id);
        }
      }
      if (!line) return { ok: false, msg: k + ' 不在這張借用單，也不是可換的同款物品' };
      line.verified = true;
      return { ok: true, msg: '✔ ' + codeOf(line) + ' 已核對（' + lines.filter((ln) => ln.itemId && ln.verified).length + '／' + lines.filter((ln) => ln.itemId).length + '）' };
    }
  };
  $('#coScan').onclick = () => {
    const dlg = $('#dialog');
    const form = $('#dialogForm');
    form.innerHTML = '<h2>掃 QR 核對</h2><div class="scanbox"><video id="coVideo" playsinline muted autoplay></video><div class="scanframe"></div></div>' +
      '<p class="meta" id="coMsg">正在開啟相機…</p><div class="row" style="justify-content:flex-end"><button value="cancel">完成</button></div>';
    dlg.showModal();
    dlg.addEventListener('close', () => { stopScanner(); drawLines(); }, { once: true });
    startScanner($('#coVideo'), $('#coMsg'), (text) => {
      const r = coCheck(text);
      $('#coMsg').textContent = r.msg;
      if (!r.ok && navigator.vibrate) navigator.vibrate([60, 60, 60]);
      return true;
    });
  };
  bindScanField('co', (text) => { const r = coCheck(text); drawLines(); return r; });
  let scanCount = String(l['簽核單'] || '').split(',').filter(Boolean).length;
  const showScans = () => { $('#coScanCount').textContent = scanCount ? '已上傳 ' + scanCount + ' 個檔案' : '還沒上傳'; };
  showScans();
  $('#coScanUp').onclick = () => $('#coScanFile').click();
  $('#coScanFile').onchange = async () => {
    const file = $('#coScanFile').files[0];
    $('#coScanFile').value = '';
    if (!file) return;
    try {
      toast('上傳中…');
      let blob = file, mime = file.type;
      if (mime !== 'application/pdf') { blob = await compressImage(file, 2400, 0.85); mime = 'image/jpeg'; }
      const r = await api('loan.uploadScan', { id, base64: await blobToBase64(blob), mime, name: file.name });
      scanCount++;
      l['版本'] = String((+l['版本'] || 0) + 1); // 上傳會改借用單版本
      showScans();
      toast('已上傳 ' + r.name);
    } catch (e) { toast(e.message, true); }
  };
  $('#coGo').onclick = async (ev) => {
    const payloadLines = lines.map((ln) => ({ detailId: ln.d['明細編號'], itemId: ln.itemId, verified: ln.verified, photoIds: ln.photos, photoCount: ln.photos.length }));
    const signs = { advisor: !!($('#coAdv') && $('#coAdv').checked), supervisor: !!($('#coSup') && $('#coSup').checked) };
    const errs = checkoutErrors(lines.map((ln) => ln.d), payloadLines).concat(checkoutApproval(l, signs, scanCount).errors);
    if (errs.length) { $('#coErr').innerHTML = errs.map(esc).join('<br>'); return; }
    $('#coErr').textContent = '';
    ev.target.disabled = true;
    try {
      const r = await api('loan.checkout', { id, version: l['版本'], lines: payloadLines, note: $('#coNote').value, signs });
      if (state.assets) delete state.assets.ITEM;
      toast(isApprovalPending(r.loan) ? '已借出（待補簽核，期限 ' + r.loan['補簽期限'] + '），請列印借用證明' : '已借出，請列印借用證明請借用人簽收');
      location.hash = '#/loans/' + encodeURIComponent(id) + '/l05';
    } catch (e) {
      ev.target.disabled = false;
      $('#coErr').innerHTML = esc(e.message).replace(/；/g, '<br>');
    }
  };
  drawLines();
}

/** 借用單頁的歸還區：勾選、掃描核對（還錯件擋）、照片、狀況。 */
function bindReturn(view, data, outs) {
  const l = data.loan;
  const id = l['借用單號'];
  const lines = outs.map((d) => ({ d, on: false, verified: false, condition: '正常', note: '',
    photos: d.photos.filter((p) => p.purpose === '歸還').map((p) => p.id) }));
  const code = (d) => d['系所內部編號'] || d['資產鍵'];
  let picking = -1;
  const draw = () => {
    $('#rtLines').innerHTML = lines.map((ln, i) => '<li><div class="row"><label class="radio"><input type="checkbox" data-on="' + i + '"' + (ln.on ? ' checked' : '') + '> <strong><span class="code">' +
      esc(code(ln.d)) + '</span> ' + esc(ln.d['名稱']) + '</strong></label>' + (ln.verified ? '<span class="chip ok">已核對</span>' : '') + '</div>' +
      (ln.on ? '<div class="row" style="margin-top:6px"><label class="radio"><input type="checkbox" data-ver="' + i + '"' + (ln.verified ? ' checked' : '') + '> 已核對實物</label>' +
        '<select data-cond="' + i + '" style="width:auto">' + RETURN_CONDITIONS.map((c) => '<option' + (c === ln.condition ? ' selected' : '') + '>' + c + '</option>').join('') + '</select>' +
        '<button type="button" class="small primary" data-cam="' + i + '">📷</button><button type="button" class="small" data-lib="' + i + '">🖼</button>' +
        '<span class="chip ' + (ln.photos.length >= RETURN_MIN_PHOTOS ? 'ok' : 'warn') + '">照片 ' + ln.photos.length + '／' + RETURN_MIN_PHOTOS + '</span></div>' +
        (ln.condition !== '正常' ? '<input data-note="' + i + '" placeholder="說明（必填）" value="' + esc(ln.note) + '" style="margin-top:6px">' : '') : '') +
      '<div class="meta" data-msg="' + i + '"></div></li>').join('');
    const q = (sel, fn) => $('#rtLines').querySelectorAll(sel).forEach(fn);
    q('[data-on]', (el) => { el.onchange = () => { lines[+el.dataset.on].on = el.checked; draw(); }; });
    q('[data-ver]', (el) => { el.onchange = () => { lines[+el.dataset.ver].verified = el.checked; }; });
    q('[data-cond]', (el) => { el.onchange = () => { lines[+el.dataset.cond].condition = el.value; draw(); }; });
    q('[data-note]', (el) => { el.oninput = () => { lines[+el.dataset.note].note = el.value; }; });
    q('[data-cam],[data-lib]', (el) => {
      el.onclick = () => {
        picking = +(el.dataset.cam || el.dataset.lib);
        if (el.dataset.cam !== undefined) $('#rtFile').setAttribute('capture', 'environment'); else $('#rtFile').removeAttribute('capture');
        $('#rtFile').click();
      };
    });
  };
  $('#rtFile').onchange = async () => {
    const file = $('#rtFile').files[0];
    $('#rtFile').value = '';
    if (!file || picking < 0) return;
    const ln = lines[picking];
    const msg = $('#rtLines').querySelector('[data-msg="' + picking + '"]');
    try {
      msg.textContent = '上傳中…';
      const takenAt = await readExifDate(file);
      const blob = await compressImage(file);
      const rec = await api('loan.photo', { loanId: id, detailId: ln.d['明細編號'], itemId: ln.d['資產鍵'], purpose: '歸還', base64: await blobToBase64(blob), takenAt, originalName: file.name });
      ln.photos.push(rec['照片編號']);
      draw();
    } catch (e) { msg.innerHTML = '<span style="color:var(--bad)">✖ ' + esc(e.message) + '</span>'; }
  };
  // 掃 QR（相機或掃描器）核對歸還：不在這張單借出中的擋下。回傳 { ok, msg }。
  const rtCheck = (text) => {
    const p = parseQrText(text);
    const ln = p && p.type === 'ITEM' && lines.find((x) => x.d['資產鍵'] === p.key || code(x.d) === p.key);
    if (!ln) return { ok: false, msg: (p ? p.key : String(text).slice(0, 40)) + ' 不在這張借用單的借出中物品（還錯件）' };
    ln.on = true; ln.verified = true;
    return { ok: true, msg: '✔ ' + code(ln.d) + ' 已核對（本次 ' + lines.filter((x) => x.on).length + ' 件）' };
  };
  $('#rtScan').onclick = () => {
    const dlg = $('#dialog');
    const form = $('#dialogForm');
    form.innerHTML = '<h2>掃 QR 核對歸還</h2><div class="scanbox"><video id="rtVideo" playsinline muted autoplay></video><div class="scanframe"></div></div>' +
      '<p class="meta" id="rtMsg">正在開啟相機…</p><div class="row" style="justify-content:flex-end"><button value="cancel">完成</button></div>';
    dlg.showModal();
    dlg.addEventListener('close', () => { stopScanner(); draw(); }, { once: true });
    startScanner($('#rtVideo'), $('#rtMsg'), (text) => {
      const r = rtCheck(text);
      $('#rtMsg').innerHTML = r.ok ? esc(r.msg) : '<span style="color:var(--bad)">✖ ' + esc(r.msg) + '</span>';
      if (!r.ok && navigator.vibrate) navigator.vibrate([60, 60, 60]);
      return true;
    });
  };
  bindScanField('rt', (text) => { const r = rtCheck(text); draw(); return r; });
  $('#rtGo').onclick = async (ev) => {
    const picked = lines.filter((x) => x.on);
    const payload = picked.map((x) => ({ detailId: x.d['明細編號'], verified: x.verified, photoIds: x.photos, photoCount: x.photos.length, condition: x.condition, note: x.note }));
    const errs = returnErrors(outs, payload);
    if (errs.length) { $('#rtErr').innerHTML = errs.map(esc).join('<br>'); return; }
    ev.target.disabled = true;
    try {
      const r = await api('loan.return', { id, version: l['版本'], lines: payload });
      toast((r.loan['狀態'] === LOAN_RETURNED ? '全部歸還，已結案' : '已歸還 ' + picked.length + ' 件') + '，請列印 L03 歸還收據');
      if (state.assets) delete state.assets.ITEM;
      const last = (r.returns || []).slice(-1)[0];
      if (last) { location.hash = '#/loans/' + encodeURIComponent(id) + '/l03/' + last.n; return; }
      renderLoan(view, r);
    } catch (e) {
      ev.target.disabled = false;
      $('#rtErr').innerHTML = esc(e.message).replace(/；/g, '<br>');
    }
  };
  draw();
}

// ----- 我經管的 -----

async function viewManaged(view) {
  view.innerHTML = '<h1>我經管的</h1><p class="muted">載入中…</p>';
  let data;
  try { data = await apiView('managed.overview', {}, () => viewManaged(view)); } catch (e) { view.innerHTML = '<h1>我經管的</h1><div class="card"><p>' + esc(e.message) + '</p></div>'; return; }
  const onlyIssues = storeGet('asset.managedIssues') === '1';
  const items = data.items.slice().sort((a, b) => compareItemCodes(a['系所編號'], b['系所編號']));
  const out = items.filter((r) => r.loan);
  const overdue = out.filter((r) => r.loan.overdue);
  const inStock = items.filter((r) => !r.loan && assetStatus(r) === '在庫');
  const custodyIssues = data.custody.filter((c) => c.summary.issues.length);
  const fixedOut = data.fixed.filter((f) => f.record);
  const lastInv = (r) => r['最近盤點日'] ? '盤點 ' + fmtDate(r['最近盤點日']) + ' ' + (r['最近盤點結果'] || '') : '未盤點';
  const itemLi = (r) => '<li><a href="#/asset/I/' + encodeURIComponent(r['物品ID']) + '" style="color:inherit;text-decoration:none"><strong><span class="code">' +
    esc(r['系所編號'] || '未編號') + '</span> ' + esc(r['名稱']) + '</strong></a><div class="meta">' +
    (r.loan ? '<a href="#/loans/' + encodeURIComponent(r.loan.id) + '">' + esc(r.loan.id) + '</a> ' + esc(r.loan.name) + ' ' + esc(r.loan.phone) +
      '｜借出 ' + esc(r.loan.out) + '｜預計歸還 ' + esc(r.loan.due) + (r.loan.overdue ? ' <span class="chip bad">逾期</span>' : '')
      : esc(assetStatus(r)) + (r.lastReturn ? '｜上次歸還 ' + esc(r.lastReturn) : '')) + '｜' + esc(lastInv(r)) + '</div></li>';
  const sum = (n, label, cls) => '<div class="stat"><strong class="' + (cls || '') + '">' + n + '</strong><span>' + label + '</span></div>';
  const custodyLi = (c) => {
    const s = c.summary;
    return '<li><a href="#/asset/C/' + encodeURIComponent(c['保管品鍵']) + '" style="color:inherit;text-decoration:none"><strong>' + esc(assetName('CUSTODY', c)) + '</strong></a>' +
      '<div class="meta">' + esc(c['材料編號']) + '｜帳面 ' + s.book + '｜已編號 ' + s.numbered + '（借出 ' + s.out + '、在庫 ' + s.inStock + '）｜' +
      (s.counted === null ? '未點數' : '點數 ' + s.counted + '（' + fmtDate(c['最近盤點日']) + '）') + '</div>' +
      (s.issues.length ? '<div class="row chips">' + s.issues.map((t) => '<span class="chip warn">' + esc(t) + '</span>').join('') + '</div>' : '') + '</li>';
  };
  const fixedLi = (f) => '<li><a href="#/fixed/' + encodeURIComponent(f['資產編號']) + '" style="color:inherit;text-decoration:none"><strong>' + esc(assetName('FIXED', f)) + '</strong></a>' +
    '<div class="meta">' + esc(f['資產編號']) + '｜' + esc(assetStatus(f)) + (f.record ? '｜' + esc(f.record.event) + ' ' + esc(f.record.who) + ' ' + esc(f.record.from) + ' ～ ' + esc(f.record.to || '') +
      (f.record.overdue ? ' <span class="chip bad">逾期</span>' : '') : '') + '｜' + esc(lastInv(f)) + '</div></li>';
  const showItems = onlyIssues ? overdue : items;
  const showCustody = onlyIssues ? custodyIssues : data.custody;
  const showFixed = onlyIssues ? data.fixed.filter((f) => f.record && f.record.overdue) : data.fixed;
  view.innerHTML = '<h1>我經管的</h1><div class="stats">' + sum(items.length, '系所物品') + sum(out.length, '借出中', 'accent') +
    sum(overdue.length, '逾期', overdue.length ? 'bad' : '') + sum(inStock.length, '在庫') + sum(custodyIssues.length, '保管品有差異', custodyIssues.length ? 'warn' : '') +
    sum(fixedOut.length, '固定資產借出／送修') + '</div>' +
    '<label class="radio" style="margin:8px 0"><input type="checkbox" id="mgIssues"' + (onlyIssues ? ' checked' : '') + '> 只看有差異或逾期</label>' +
    '<div class="card"><h2>系所物品（' + showItems.length + '）</h2><ul class="list">' + (showItems.map(itemLi).join('') || '<li class="muted">沒有</li>') + '</ul></div>' +
    '<div class="card"><h2>保管品（' + showCustody.length + '）</h2><ul class="list">' + (showCustody.map(custodyLi).join('') || '<li class="muted">沒有</li>') + '</ul></div>' +
    '<div class="card"><h2>固定資產（' + showFixed.length + '）</h2><ul class="list">' + (showFixed.map(fixedLi).join('') || '<li class="muted">沒有</li>') + '</ul></div>' +
    '<p class="meta muted">經管人在資產清單指定。系所物品連結的保管品由您經管的也列在這裡。</p>';
  $('#mgIssues').onchange = () => { storeSet('asset.managedIssues', $('#mgIssues').checked ? '1' : '0'); viewManaged(view); };
}

// ----- 借用 B：固定資產借用與送修紀錄 -----

async function viewFixedRecords(view, params) {
  const key = params[0];
  view.innerHTML = '<h1>借用與送修紀錄</h1><p class="muted">載入中…</p>';
  let data;
  try { data = await apiView('fixed.records', { key }, () => viewFixedRecords(view, params)); } catch (e) {
    view.innerHTML = '<h1>借用與送修紀錄</h1><div class="card"><p>' + esc(e.message) + '</p></div><a class="btn" href="#/">回首頁</a>';
    return;
  }
  const a = data.asset;
  const back = can(state.me.role, 'asset.view') ? '#/asset/F/' + encodeURIComponent(a['資產編號']) : '#/mine';
  const rec = (r) => {
    const open = r['狀態'] === FR_OPEN;
    return '<li><div class="row spread"><strong>' + esc(r['事件']) + '（' + esc(r['地點']) + '）' + esc(r['借用部門或廠商']) + '</strong>' +
      '<span class="chip ' + (open ? 'accent' : 'ok') + '">' + esc(r['狀態']) + '</span></div>' +
      '<div class="meta">' + esc(r['紀錄編號']) + '｜原因 ' + esc(r['原因']) + '｜' + esc(r['預計開始']) + ' ～ ' + esc(r['預計結束'] || '') +
      '｜借用人 ' + esc(r['借用人']) + '｜經辦 ' + esc(r['經辦']) + (r['來源'] === FR_SOURCE_LOAN_A ? '｜系所物品借用' : '') + '</div>' +
      (r['備註'] ? '<div class="meta">' + esc(r['備註']) + '</div>' : '') +
      (open ? '' : '<div class="meta">歸還 ' + esc(r['歸還日期']) + '｜經辦 ' + esc(r['歸還經辦']) + '｜' + esc(r['歸還狀況']) + (r['歸還說明'] ? '：' + esc(r['歸還說明']) : '') + '</div>') +
      (open && r['來源'] !== FR_SOURCE_LOAN_A ? '<div class="row" style="margin-top:6px"><button type="button" class="small" data-edit="' + esc(r['紀錄編號']) + '">修改</button>' +
        '<button type="button" class="small primary" data-ret="' + esc(r['紀錄編號']) + '">歸還／送修回來</button></div>' : '') +
      (r['來源'] === FR_SOURCE_LOAN_A ? '<div class="meta">簽名憑證：借用單的 L05（在借用單上傳）</div>' :
        '<div class="row" style="margin-top:6px"><span class="meta">簽名憑證（' + (r['事件'] === '送修' ? '送修單' : '借用單') + '）：</span>' +
        String(r['簽核單'] || '').split(',').filter(Boolean).map((f, i) => '<button type="button" class="small" data-vf="' + esc(r['紀錄編號']) + '|' + esc(f) + '">掃描 ' + (i + 1) + '</button>').join('') +
        '<button type="button" class="small" data-vup="' + esc(r['紀錄編號']) + '">' + icon('upload', true) + ' 上傳</button></div>') + '</li>';
  };
  view.innerHTML = '<h1>' + esc(a['名稱']) + '</h1><p class="meta muted">' + esc(a['資產編號']) + '｜' + esc(a['廠牌規格'] || '') + '｜保管人 ' + esc(a['保管人'] || '') +
    (a['配件'] ? '｜配件 ' + esc(a['配件']) : '') + '</p><div class="row" style="margin:-4px 0 10px"><span class="chip">' + esc(a['狀態']) + '</span></div>' +
    '<div class="card"><div class="row spread"><h2 style="margin:0">借用與送修紀錄</h2>' +
    (a['狀態'] === '在庫' ? '<span class="row"><button type="button" class="primary" data-new="借用">＋ 借用</button><button type="button" data-new="送修">＋ 送修</button></span>'
      : '<span class="meta muted">目前' + esc(a['狀態']) + '，在庫才能新增</span>') + '</div>' +
    '<p class="meta muted">依學校「儀器設備校內/校外借用記錄表」。每次新增、修改都會自動記錄。</p>' +
    '<ul class="list">' + (data.records.map(rec).join('') || '<li class="muted">還沒有紀錄</li>') + '</ul><input type="file" id="vFile" accept="image/*,application/pdf" hidden></div>' +
    '<div class="row"><a class="btn" href="' + back + '">返回</a>' + (can(state.me.role, 'asset.view') && data.records.length ? '<a class="btn" href="#/l02/asset/' +
      encodeURIComponent(a['資產編號']) + '">列印借用記錄表（本件全部期間）</a>' : '') + '</div>';
  const reload = () => viewFixedRecords(view, params);
  view.querySelectorAll('[data-new]').forEach((b) => { b.onclick = () => fixedRecordDialog(a, null, b.dataset.new, reload); });
  view.querySelectorAll('[data-edit]').forEach((b) => { b.onclick = () => fixedRecordDialog(a, data.records.find((r) => r['紀錄編號'] === b.dataset.edit), null, reload); });
  view.querySelectorAll('[data-ret]').forEach((b) => { b.onclick = () => fixedReturnDialog(data.records.find((r) => r['紀錄編號'] === b.dataset.ret), reload); });
  view.querySelectorAll('[data-vf]').forEach((b) => {
    b.onclick = async () => { const [rid, fid] = b.dataset.vf.split('|'); try { openBase64File(await api('fixed.file', { id: rid, fileId: fid })); } catch (e) { toast(e.message, true); } };
  });
  let upFor = '';
  view.querySelectorAll('[data-vup]').forEach((b) => { b.onclick = () => { upFor = b.dataset.vup; $('#vFile').click(); }; });
  $('#vFile').onchange = async () => {
    const file = $('#vFile').files[0];
    $('#vFile').value = '';
    if (!file || !upFor) return;
    try { toast('上傳中…'); await uploadPicked(file, 'fixed.attach', { id: upFor }); toast('已上傳'); reload(); } catch (e) { toast(e.message, true); }
  };
}

/** 新增（event）或修改（rec）紀錄。 */
function fixedRecordDialog(asset, rec, event, done) {
  const dlg = $('#dialog');
  const form = $('#dialogForm');
  const ev = rec ? rec['事件'] : event;
  const v = (k) => esc(rec ? rec[k] : '');
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const opts = (list, cur) => list.map((x) => '<option' + (x === cur ? ' selected' : '') + '>' + x + '</option>').join('');
  form.innerHTML = '<h2>' + (rec ? '修改' : '新增') + ev + '：' + esc(asset['資產編號']) + '</h2>' +
    '<label for="frDept">' + (ev === '送修' ? '維修廠商' : '借用部門') + '</label><input id="frDept" value="' + v('借用部門或廠商') + '">' +
    // 送修的原因固定「維修」，不另外選；借用選上課／實驗／其他（舊資料借用＋維修照舊顯示）
    (ev === '送修' ? '' : '<label for="frReason">原因</label><select id="frReason">' +
      opts(FR_LOAN_REASONS.concat(rec && FR_LOAN_REASONS.indexOf(rec['原因']) === -1 ? [rec['原因']] : []), rec ? rec['原因'] : '上課') + '</select>') +
    '<label for="frPlace">地點</label><select id="frPlace">' + opts(FR_PLACES, rec ? rec['地點'] : (ev === '送修' ? '校外' : '校內')) + '</select>' +
    '<div class="row"><div class="grow1"><label for="frFrom">預計開始</label><input id="frFrom" type="date" value="' + (rec ? v('預計開始') : today) + '"></div>' +
    '<div class="grow1"><label for="frTo">預計結束</label><input id="frTo" type="date" value="' + v('預計結束') + '"></div></div>' +
    '<label for="frWho">' + (ev === '送修' ? '送修聯絡人' : '借用人') + '</label><input id="frWho" value="' + v('借用人') + '">' +
    '<label for="frBy">經辦</label><input id="frBy" value="' + (rec ? v('經辦') : esc(state.me.name || '')) + '">' +
    '<label for="frNote">備註</label><input id="frNote" value="' + v('備註') + '">' +
    '<div id="frErr" class="meta" style="color:var(--bad);margin-top:6px"></div>' +
    '<div class="row" style="margin-top:12px;justify-content:flex-end"><button value="cancel" formnovalidate>取消</button><button type="button" class="primary" id="frGo">儲存</button></div>';
  dlg.showModal();
  $('#frGo').onclick = async (e) => {
    const fields = { '事件': ev, '借用部門或廠商': $('#frDept').value, '原因': ev === '送修' ? FR_REPAIR_REASON : $('#frReason').value, '地點': $('#frPlace').value,
      '預計開始': $('#frFrom').value, '預計結束': $('#frTo').value, '借用人': $('#frWho').value, '經辦': $('#frBy').value, '備註': $('#frNote').value };
    const check = validateFixedRecord(fields, !rec);
    if (check.errors.length) { $('#frErr').innerHTML = check.errors.map(esc).join('<br>'); return; }
    e.target.disabled = true;
    try {
      if (rec) await api('fixed.update', { id: rec['紀錄編號'], version: rec['版本'], changes: fields });
      else await api('fixed.add', Object.assign({ key: asset['資產編號'] }, fields));
      dlg.close();
      toast('已儲存');
      if (state.assets) delete state.assets.FIXED;
      done();
    } catch (err) { e.target.disabled = false; $('#frErr').innerHTML = esc(err.message).replace(/；/g, '<br>'); }
  };
}

function fixedReturnDialog(rec, done) {
  const dlg = $('#dialog');
  const form = $('#dialogForm');
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  form.innerHTML = '<h2>' + esc(rec['事件']) + '歸還：' + esc(rec['紀錄編號']) + '</h2>' +
    '<label for="frrDate">歸還日期</label><input id="frrDate" type="date" value="' + today + '">' +
    '<label for="frrBy">經辦</label><input id="frrBy" value="' + esc(state.me.name || '') + '">' +
    '<label for="frrCond">狀況</label><select id="frrCond">' + FR_CONDITIONS.map((c) => '<option>' + c + '</option>').join('') + '</select>' +
    '<label for="frrNote">說明（故障必填；故障會自動登記異常案件）</label><input id="frrNote">' +
    '<div id="frrErr" class="meta" style="color:var(--bad);margin-top:6px"></div>' +
    '<div class="row" style="margin-top:12px;justify-content:flex-end"><button value="cancel" formnovalidate>取消</button><button type="button" class="primary" id="frrGo">確認歸還</button></div>';
  dlg.showModal();
  $('#frrGo').onclick = async (e) => {
    const fields = { '歸還日期': $('#frrDate').value, '歸還經辦': $('#frrBy').value, '歸還狀況': $('#frrCond').value, '歸還說明': $('#frrNote').value };
    const check = validateFixedReturn(fields, rec['預計開始']);
    if (check.errors.length) { $('#frrErr').innerHTML = check.errors.map(esc).join('<br>'); return; }
    e.target.disabled = true;
    try {
      await api('fixed.return', Object.assign({ id: rec['紀錄編號'], version: rec['版本'] }, fields));
      dlg.close();
      toast('已歸還');
      if (state.assets) delete state.assets.FIXED;
      done();
    } catch (err) { e.target.disabled = false; $('#frrErr').innerHTML = esc(err.message).replace(/；/g, '<br>'); }
  };
}

// ----- 貼紙 -----

/**
 * 匯出 BarTender 用的貼紙 Excel（QR 由 BarTender 產生）。
 * 用 Excel 而不是 CSV：每格都存成文字，資產編號開頭的 0 不會被去掉。
 */
async function exportLabels(type, data, rows) {
  if (!rows.length) { toast('沒有要匯出的資料', true); return; }
  if (type === 'CUSTODY') {
    // 保管品鍵太長，QR 改用 6 位數短碼；還沒有的先請後端補上
    rows = await ensureCustodyQr(rows);
    if (!rows) return;
  }
  try {
    if (!window.XLSX) await loadScript(SHEETJS_URL);
  } catch (e) {
    toast(e.message, true);
    return;
  }
  const qrBase = state.config.qrBase || (location.origin + '/');
  const widths = state.config.labelNameWidths || [32];
  const nameOf = (email) => managerLabel(email, data.managers);
  const body = [labelColumns(widths)].concat(rows.map((r) => labelRow(qrBase, type, r, nameOf, widths)));
  const ws = XLSX.utils.aoa_to_sheet(body.map((r) => r.map((v) => String(v == null ? '' : v))));
  // 每格標成文字格式（@），在 Excel 打開再存檔也不會變成數字
  Object.keys(ws).forEach((k) => { if (k[0] !== '!') { ws[k].t = 's'; ws[k].z = '@'; } });
  ws['!cols'] = body[0].map((h) => ({ wch: h === 'QR網址' ? 48 : h.startsWith('NAME') ? 34 : 14 }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '貼紙');
  const d = new Date();
  const ymd = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
  // bookSST：用一般文字儲存格（和在 Excel 打字一樣）；cellStyles：套用文字格式 @
  XLSX.writeFile(wb, '貼紙_' + ASSET_TYPES[type].label + '_' + ymd + '_' + rows.length + '筆.xlsx', { bookSST: true, cellStyles: true });
  const noCode = type === 'ITEM' ? rows.filter((r) => !r['系所編號']).length : 0;
  toast('已匯出 ' + rows.length + ' 筆' + (noCode ? '（其中 ' + noCode + ' 筆還沒有系所編號）' : ''), noCode > 0);
}

// ----- 固定資產合併貼紙 -----

/** 學校貼紙左上角的校名與 logo（logo 取自學校貼紙 PDF）。 */
const FIXED_LABEL_SCHOOL = '長庚大學';
const FIXED_LABEL_LOGO = 'cgu-logo.png';

/**
 * 固定資產合併貼紙：照學校固定資產貼紙的內容，右邊加本系統 QR（2.6×2.6 cm，四周留靜區），
 * 印在 A4 標籤紙（99.1×33.8 mm，2 欄 8 列）。要印的資產由資產清單「列印合併貼紙」帶進來。
 * 列印時頁面邊界設為 0（只在這一頁，換頁就拿掉），版面全部以 mm 定位。
 */
async function viewFixedLabels(view) {
  const items = fixedLabelAssets(state.fixedLabelRows || []);
  if (!items.length) {
    view.innerHTML = '<h1>列印合併貼紙</h1><div class="card"><p>請先到資產清單（固定資產）勾選要印的資產，再按「列印合併貼紙」。</p>' +
      '<a class="btn primary" href="#/assets">到資產清單</a></div>';
    return;
  }
  const d = new Date();
  const printDate = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
  const noValue = items.filter((r) => !r['取得價值']).length;
  const slots = Array.from({ length: FIXED_SHEET.perPage }, (_, i) => i + 1);
  view.innerHTML = '<div class="no-print"><h1>列印合併貼紙</h1><div class="card"><div class="form">' +
    '<label>從第幾格開始印（用剩的標籤紙，前面空著）<select id="flStart">' +
    slots.map((n) => '<option value="' + n + '">第 ' + n + ' 格（第 ' + Math.ceil(n / 2) + ' 列' + (n % 2 ? '左' : '右') + '）</option>').join('') + '</select></label>' +
    '<label class="radio"><input type="checkbox" id="flGuide"> 印對位框（先用白紙印一張，疊在標籤紙上對光檢查位置）</label></div>' +
    '<p class="meta">共 <strong>' + items.length + '</strong> 張，<span id="flPages"></span>。列印時請選「實際大小（100%）」、邊界「無」，用 Chrome 或 Edge。</p>' +
    (noValue ? '<p class="meta" style="color:var(--warn)">有 ' + noValue + ' 件沒有取得價值，貼紙上會空白。匯入財產目錄時一起給學校的固定資產貼紙 PDF 就會補上（學校帳上本來就空白的除外）。</p>' : '') +
    '<div class="row"><button type="button" class="primary" id="flPrint">列印</button><a class="btn" href="#/assets">返回清單</a></div></div></div>' +
    '<div class="fl-wrap"><div id="flSheets"></div></div>';

  // 這一頁列印時 A4、邊界 0（加在最後，蓋過其他頁的 @page 設定）
  const style = document.createElement('style');
  style.id = 'fixedLabelPage';
  style.textContent = '@media print { @page { size: A4; margin: 0; } }';
  document.head.appendChild(style);

  try {
    if (!window.qrcode) await loadScript(QRCODE_URL);
  } catch (e) {
    toast('QR 產生器載入失敗，請重新整理再試：' + e.message, true);
    return;
  }
  const qrBase = state.config.qrBase || (location.origin + '/');
  const labels = items.map((r) => fixedLabelData(qrBase, r));
  const qrSvg = (url) => {
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    return qr.createSvgTag({ cellSize: 1, margin: 0, scalable: true });
  };
  const cell = (l) => {
    if (!l) return '<div class="fl-label"></div>';
    return '<div class="fl-label"><div class="fl-logo"><img src="' + FIXED_LABEL_LOGO + '" alt=""><b>' + FIXED_LABEL_SCHOOL + '</b></div>' +
      '<div class="fl-date">' + printDate + '</div><div class="fl-text">' +
      '<p class="fl-head">部門代號：' + esc(l.dept) + '　資產編號：' + esc(l.code) + '</p>' +
      l.lines.map((x) => '<p><span>' + esc(x[0]) + '：</span><span>' + esc(x[1]) + '</span></p>').join('') +
      '</div><div class="fl-qr">' + qrSvg(l.url) + '</div></div>';
  };
  const draw = () => {
    const pages = fixedLabelPages(labels, $('#flStart').value);
    $('#flPages').textContent = pages.length + ' 頁 A4';
    $('#flSheets').innerHTML = pages.map((p) => '<div class="fl-sheet' + ($('#flGuide').checked ? ' guide' : '') + '">' + p.map(cell).join('') + '</div>').join('');
    // 字多放不下時縮小字級（名稱很長、欄位多的）
    // 第一行（不換行）量實際寬度，留約 1 mm 餘裕：列印和螢幕的字寬可能差一點，不要貼到 QR
    $('#flSheets').querySelectorAll('.fl-text').forEach((el) => {
      const head = el.querySelector('.fl-head');
      let fs = 3;
      while ((el.scrollHeight > el.clientHeight || head.offsetWidth > el.clientWidth - 4) && fs > 1.6) {
        fs -= 0.1;
        el.style.fontSize = fs.toFixed(1) + 'mm';
      }
    });
  };
  $('#flStart').onchange = draw;
  $('#flGuide').onchange = draw;
  $('#flPrint').onclick = () => window.print();
  // 字型載入後再量，縮字才準
  if (document.fonts && document.fonts.ready) await document.fonts.ready;
  draw();
}

// ----- 房間、保管品件貼紙、依房間點數 -----

/** 保管品還沒有 QR 短碼的先請後端補上；回傳換成最新資料的 rows（失敗回傳 null，已提示）。 */
async function ensureCustodyQr(rows) {
  if (!rows.some((r) => !r['QR碼'])) return rows;
  try {
    await api('asset.ensureQr', {});
    const fresh = await loadAssets('CUSTODY', true);
    const byKey = {};
    fresh.rows.forEach((r) => { byKey[r['保管品鍵']] = r; });
    return rows.map((r) => byKey[r['保管品鍵']] || r);
  } catch (e) {
    toast(e.message, true);
    return null;
  }
}

function ymdToday() {
  const d = new Date();
  return d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
}

/** 裝置時間 yyyy-MM-dd HH:mm:ss（盤點時間；後端會擋未來時間）。 */
function localStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

/** 文字陣列存成 Excel（每格文字格式，BarTender 讀）。 */
async function saveTextXlsx(body, sheetName, fileName, widths) {
  if (!window.XLSX) await loadScript(SHEETJS_URL);
  const ws = XLSX.utils.aoa_to_sheet(body.map((r) => r.map((v) => String(v == null ? '' : v))));
  Object.keys(ws).forEach((k) => { if (k[0] !== '!') { ws[k].t = 's'; ws[k].z = '@'; } });
  ws['!cols'] = widths.map((w) => ({ wch: w }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  XLSX.writeFile(wb, fileName, { bookSST: true, cellStyles: true });
}

/**
 * 保管品件貼紙（BarTender 用 Excel）：每件一張，QR 帶流水號（?C000123.045）。
 * 欄位：QR網址、品名、材料編號、序號（045/114）、保管人。可只印某段流水號（補印用）。
 */
async function exportPieceLabels(rows) {
  rows = rows.filter((r) => (parseInt(r['帳面數量'], 10) || 0) > 0);
  if (!rows.length) { toast('沒有帳面數量大於 0 的保管品', true); return; }
  const dlg = $('#dialog');
  const form = $('#dialogForm');
  const total = rows.reduce((s, r) => s + (parseInt(r['帳面數量'], 10) || 0), 0);
  form.innerHTML = '<h2>匯出件貼紙 Excel</h2><p class="meta">' + rows.length + ' 筆保管品，依帳面數量每件一張，共 <strong id="plCount">' + total + '</strong> 張。' +
    '貼紙 QR 帶流水號，依房間點數時每件分得開；手機一般掃描會打開那筆保管品。</p>' +
    '<label for="plRange">流水號範圍（空白＝全部；補印用，例 1-20、45；套用到每一筆）</label><input id="plRange" autocomplete="off" placeholder="全部">' +
    '<div id="plErr" class="meta" style="color:var(--bad)"></div>' +
    '<div class="row" style="margin-top:14px;justify-content:flex-end"><button value="cancel" formnovalidate>取消</button><button class="primary" id="plGo" value="go">匯出</button></div>';
  const plan = () => {
    const list = [];
    for (const r of rows) {
      const nums = parsePieceRange($('#plRange').value, r['帳面數量']);
      if (!nums) return null;
      list.push({ r, nums });
    }
    return list;
  };
  $('#plRange').oninput = () => {
    const p = plan();
    $('#plErr').textContent = p ? '' : '看不懂範圍，例：1-20、45';
    $('#plCount').textContent = p ? p.reduce((s, x) => s + x.nums.length, 0) : '—';
  };
  $('#plGo').onclick = async (ev) => {
    ev.preventDefault();
    const p = plan();
    if (!p) return;
    const n = p.reduce((s, x) => s + x.nums.length, 0);
    if (!n) { $('#plErr').textContent = '範圍內沒有任何一張'; return; }
    ev.target.disabled = true;
    const fresh = await ensureCustodyQr(p.map((x) => x.r));
    if (!fresh) { ev.target.disabled = false; return; }
    const qrBase = state.config.qrBase || (location.origin + '/');
    const width = (state.config.labelNameWidths || [32])[0];
    const body = [['QR網址', '品名', '材料編號', '序號', '保管人']];
    fresh.forEach((r, i) => {
      const book = parseInt(r['帳面數量'], 10) || 0;
      p[i].nums.forEach((num) => body.push([pieceUrl(qrBase, r['QR碼'], num), fitLabelName(assetName('CUSTODY', r), width), r['材料編號'], pieceText(num, book), r['保管人姓名'] || '']));
    });
    try {
      await saveTextXlsx(body, '件貼紙', '件貼紙_保管品_' + ymdToday() + '_' + n + '張.xlsx', [44, 34, 16, 12, 10]);
      dlg.close();
      toast('已匯出 ' + n + ' 張');
    } catch (e) {
      ev.target.disabled = false;
      $('#plErr').textContent = e.message;
    }
  };
  dlg.showModal();
}

async function loadRoomList() {
  const data = await api('room.list', {});
  state.rooms = data.rooms;
  return data.rooms;
}

/** 房間清單：新增、修改、停用、匯入 Excel、匯出門口房間 QR 貼紙（BarTender）。 */
async function viewRooms(view) {
  view.innerHTML = '<h1>房間</h1><p class="muted">載入中…</p>';
  let rooms;
  try { rooms = await loadRoomList(); } catch (e) {
    view.innerHTML = '<h1>房間</h1><div class="card"><p>' + esc(e.message) + '</p></div><a class="btn" href="#/more">回更多</a>';
    return;
  }
  const canEdit = can(state.me.role, 'asset.edit');
  view.innerHTML = '<h1>房間</h1><div class="card"><p class="meta muted">門口貼房間 QR，依房間點數（保管品盤點）時先掃房間再掃桌椅。' +
    '房間代碼系統給號（R001…），印在 QR 上，建立後不改；名稱、樓層可以改，不用了就停用。</p>' +
    (canEdit ? '<div class="row" style="flex-wrap:wrap"><button class="primary" type="button" id="rmNew">新增房間</button>' +
      '<label class="btn" style="margin:0">匯入房間清單 Excel<input type="file" id="rmFile" accept=".xlsx,.xls" hidden></label>' +
      '<button type="button" id="rmQr">匯出房間 QR Excel</button></div>' : '') +
    '<div class="searchrow" style="margin-top:10px"><label class="field">' + icon('search', true) + '<input id="rmQ" type="search" placeholder="搜尋代碼、大樓、名稱" aria-label="搜尋房間"></label></div>' +
    '<label class="radio"><input type="checkbox" id="rmOff"> 顯示停用的</label></div>' +
    '<div class="card"><p class="meta" id="rmCount"></p><ul class="list" id="rmList"></ul></div>';
  const shown = () => {
    const q = $('#rmQ').value.trim().toLowerCase();
    return rooms.filter((r) => ($('#rmOff').checked || r['狀態'] !== ROOM_INACTIVE) &&
      (!q || (r['房間代碼'] + ' ' + roomLabel(r) + ' ' + (r['備註'] || '')).toLowerCase().indexOf(q) !== -1));
  };
  const draw = () => {
    const list = shown();
    $('#rmCount').textContent = '共 ' + list.length + ' 間' + (rooms.length !== list.length ? '（全部 ' + rooms.length + ' 間）' : '');
    $('#rmList').innerHTML = list.map((r) => '<li><div class="row spread"><a href="#/room/' + esc(r['房間代碼']) + '"><strong><span class="code">' + esc(r['房間代碼']) + '</span> ' + esc(r['名稱']) + '</strong></a>' +
      '<span class="row">' + (r['狀態'] === ROOM_INACTIVE ? '<span class="chip warn">停用</span>' : '') +
      (canEdit ? '<button type="button" class="small" data-code="' + esc(r['房間代碼']) + '">修改</button>' : '') + '</span></div>' +
      '<div class="meta">' + esc([r['大樓'], r['樓層'], r['房號']].filter(Boolean).join(' ') || '（未填大樓、樓層）') + (r['備註'] ? '｜' + esc(r['備註']) : '') + '</div></li>').join('') ||
      '<li class="muted">' + (rooms.length ? '沒有符合的房間' : '還沒有房間。可以一間一間新增，或匯入房間清單 Excel。') + '</li>';
    view.querySelectorAll('[data-code]').forEach((b) => { b.onclick = () => editRoom(rooms.find((r) => r['房間代碼'] === b.dataset.code), rooms, () => viewRooms(view)); });
  };
  $('#rmQ').oninput = draw;
  $('#rmOff').onchange = draw;
  draw();
  if (!canEdit) return;
  $('#rmNew').onclick = () => editRoom(null, rooms, () => viewRooms(view));
  $('#rmQr').onclick = async () => {
    const list = shown().filter((r) => r['狀態'] !== ROOM_INACTIVE);
    if (!list.length) { toast('沒有要匯出的房間', true); return; }
    const qrBase = state.config.qrBase || (location.origin + '/');
    try {
      await saveTextXlsx([['QR網址', '房間代碼', '名稱', '位置']].concat(list.map((r) => [roomUrl(qrBase, r['房間代碼']), r['房間代碼'], r['名稱'],
        [r['大樓'], r['樓層'], r['房號']].filter(Boolean).join(' ')])), '房間QR', '房間QR_' + ymdToday() + '_' + list.length + '間.xlsx', [36, 10, 30, 24]);
      toast('已匯出 ' + list.length + ' 間（目前搜尋結果中啟用的）');
    } catch (e) { toast(e.message, true); }
  };
  $('#rmFile').onchange = async () => {
    const file = $('#rmFile').files[0];
    $('#rmFile').value = '';
    if (!file) return;
    try {
      if (!window.XLSX) await loadScript(SHEETJS_URL);
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      const name = wb.SheetNames.indexOf('房間清單') !== -1 ? '房間清單' : wb.SheetNames[0];
      const list = parseRoomSheet(XLSX.utils.sheet_to_json(wb.Sheets[name], { defval: '', raw: false }));
      if (!list.length) { toast('「' + name + '」分頁沒有房間（要有「房間名稱」或「名稱」欄）', true); return; }
      const known = list.filter((x) => x['房間代碼'] && rooms.some((r) => r['房間代碼'] === x['房間代碼'])).length;
      if (!confirm('從「' + name + '」匯入 ' + list.length + ' 間：已存在的代碼或同名房間會更新（約 ' + known + ' 間），其他新增並給新代碼。\n草稿上的代碼不一定沿用，以系統給的為準。確定匯入？')) return;
      const r = await api('room.import', { rooms: list });
      toast('新增 ' + r.added.length + ' 間、更新 ' + r.updated.length + ' 間' + (r.errors.length ? '；' + r.errors.length + ' 列沒匯入：' + r.errors.slice(0, 3).join('；') : ''), r.errors.length > 0);
      viewRooms(view);
    } catch (e) { toast(e.message, true); }
  };
}

function editRoom(r, rooms, done) {
  const dlg = $('#dialog');
  const form = $('#dialogForm');
  const v = (k) => esc(r ? r[k] || '' : '');
  form.innerHTML = '<h2>' + (r ? '修改 ' + esc(r['房間代碼']) : '新增房間') + '</h2>' +
    '<label for="rmName">名稱</label><input id="rmName" maxlength="50" value="' + v('名稱') + '" placeholder="例：資訊技術辦公室、AI電腦教室">' +
    '<label for="rmBld">大樓</label><input id="rmBld" maxlength="30" value="' + v('大樓') + '" placeholder="例：管理大樓" list="rmBlds">' +
    '<datalist id="rmBlds">' + uniqValues(rooms.map((x) => x['大樓'])).map((x) => '<option value="' + esc(x) + '">').join('') + '</datalist>' +
    '<label for="rmFloor">樓層</label><input id="rmFloor" maxlength="10" value="' + v('樓層') + '" placeholder="例：14F">' +
    '<label for="rmNo">房號</label><input id="rmNo" maxlength="20" value="' + v('房號') + '" placeholder="例：B1420">' +
    '<label for="rmNote">備註</label><input id="rmNote" maxlength="200" value="' + v('備註') + '">' +
    '<label for="rmState">狀態</label><select id="rmState">' + ROOM_STATES.map((x) => '<option' + ((r ? r['狀態'] : ROOM_ACTIVE) === x ? ' selected' : '') + '>' + x + '</option>').join('') + '</select>' +
    '<div id="rmErr" class="meta" style="color:var(--bad)"></div>' +
    '<div class="row" style="margin-top:14px;justify-content:flex-end"><button value="cancel" formnovalidate>取消</button><button class="primary" id="rmSave" value="save">儲存</button></div>';
  $('#rmSave').onclick = async (ev) => {
    ev.preventDefault();
    const room = { 名稱: $('#rmName').value, 大樓: $('#rmBld').value, 樓層: $('#rmFloor').value, 房號: $('#rmNo').value, 備註: $('#rmNote').value, 狀態: $('#rmState').value };
    const check = validateRoom(room, rooms, r ? r['房間代碼'] : '');
    if (!check.ok) { $('#rmErr').innerHTML = check.errors.map(esc).join('<br>'); return; }
    ev.target.disabled = true;
    try {
      const saved = await api('room.save', { room, code: r ? r['房間代碼'] : '', version: r ? r['版本'] : '' });
      dlg.close();
      toast(r ? '已儲存' : '已新增 ' + saved['房間代碼']);
      done();
    } catch (e) {
      ev.target.disabled = false;
      $('#rmErr').textContent = e.message;
    }
  };
  dlg.showModal();
}

function uniqValues(list) {
  return list.map((x) => String(x || '').trim()).filter((x, i, a) => x && a.indexOf(x) === i).sort();
}

/** 掃門口房間 QR 打開：房間資訊；有進行中的保管品批次時可直接到這間點數。 */
async function viewRoom(view, params) {
  const code = params[0];
  view.innerHTML = '<h1>房間 ' + esc(code) + '</h1><p class="muted">載入中…</p>';
  let rooms, batches = [];
  try {
    rooms = await loadRoomList();
    if (can(state.me.role, 'inventory.record')) batches = (await api('inventory.batches', {})).batches || [];
  } catch (e) {
    view.innerHTML = '<h1>房間 ' + esc(code) + '</h1><div class="card"><p>' + esc(e.message) + '</p></div>';
    return;
  }
  const r = rooms.find((x) => x['房間代碼'] === code);
  if (!r) {
    view.innerHTML = '<h1>房間 ' + esc(code) + '</h1><div class="card"><p>找不到這個房間（可能還沒建立）。</p><a class="btn" href="#/rooms">房間清單</a></div>';
    return;
  }
  const custodyBatches = batches.filter((b) => b['類型'] === 'CUSTODY' && isBatchActive(b));
  view.innerHTML = '<h1>' + esc(r['名稱']) + '</h1><div class="card"><table class="kv">' +
    '<tr><th>房間代碼</th><td><span class="code">' + esc(r['房間代碼']) + '</span>' + (r['狀態'] === ROOM_INACTIVE ? ' <span class="chip warn">停用</span>' : '') + '</td></tr>' +
    '<tr><th>位置</th><td>' + esc([r['大樓'], r['樓層'], r['房號']].filter(Boolean).join(' ') || '—') + '</td></tr>' +
    (r['備註'] ? '<tr><th>備註</th><td>' + esc(r['備註']) + '</td></tr>' : '') + '</table></div>' +
    (can(state.me.role, 'inventory.record') && r['狀態'] !== ROOM_INACTIVE ? '<div class="card"><h2>隨手盤</h2><p class="meta muted">平常隨時掃一輪這間的件貼紙，和上次記錄比對（還在、搬進來、沒掃到）；只更新位置，不算正式盤點。</p>' +
      '<a class="btn primary" href="#/room/' + esc(code) + '/spot">隨手盤這間</a></div>' : '') +
    (custodyBatches.length ? '<div class="card"><h2>在這間點數</h2><div class="row" style="flex-wrap:wrap">' + custodyBatches.map((b) =>
      '<a class="btn primary" href="#/inventory/' + encodeURIComponent(b['批次編號']) + '/rooms/' + esc(code) + '">' + esc(b['名稱']) + '</a>').join('') + '</div></div>'
      : can(state.me.role, 'inventory.record') ? '<div class="card"><p class="meta muted">目前沒有進行中的保管品盤點批次。到「盤點」建立保管品批次後，就能在這裡點數。</p></div>' : '') +
    '<a class="btn" href="#/rooms">房間清單</a>';
}

/**
 * 隨手盤（不必有盤點批次）：在某間掃一輪件貼紙，和每件最後一次被掃到的房間比對。
 * 還在／搬進來（原在哪）／新的（沒掃過）；按「這間掃完了」才列出上次在這間、這次沒掃到的（待確認，不算遺失）。
 * 掃到的件記成「隨手盤」紀錄，只更新最後所在房間，不寫盤點結果、不改帳。
 */
async function viewRoomSpot(view, params) {
  const code = params[0];
  view.innerHTML = '<h1>隨手盤</h1><p class="muted">載入中…</p>';
  const seq = state.viewSeq;
  let data, assets;
  try {
    data = await api('room.spot', {});
    assets = await loadAssets('CUSTODY');
  } catch (e) {
    view.innerHTML = '<h1>隨手盤</h1><div class="card"><p>' + esc(e.message) + '</p></div><a class="btn" href="#/room/' + esc(code) + '">回房間</a>';
    return;
  }
  if (seq !== state.viewSeq) return;
  const roomBy = {};
  data.rooms.forEach((r) => { roomBy[r['房間代碼']] = r; });
  const room = roomBy[code];
  if (!room) { view.innerHTML = '<h1>隨手盤</h1><div class="card"><p>找不到房間 ' + esc(code) + '。</p></div><a class="btn" href="#/rooms">房間清單</a>'; return; }
  const rows = assets.rows;
  const rowBy = {};
  rows.forEach((r) => { rowBy[r['保管品鍵']] = r; });
  const lastSeen = {};
  data.lastSeen.forEach((x) => { lastSeen[x.key + '#' + x.piece] = x; });
  const expected = Object.keys(lastSeen).filter((k) => lastSeen[k].room === code).length;
  const scanned = []; // { id, key, piece }
  let pending = [];
  let done = false;
  let sending = false;
  let timer = null;
  let cam = false;
  const roomName = (c) => roomBy[c] ? roomBy[c]['名稱'] : c;
  const nameOf = (k) => rowBy[k] ? assetName('CUSTODY', rowBy[k]) : k;
  const bookOf = (k) => rowBy[k] ? parseInt(rowBy[k]['帳面數量'], 10) || 0 : 0;
  const tag = (x) => nameOf(x.key) + ' ' + pieceText(x.piece, Math.max(bookOf(x.key), x.piece));

  view.innerHTML = '<h1>隨手盤：' + esc(room['名稱']) + '</h1>' +
    '<div class="card"><p class="meta muted">' + esc(roomLabel(room)) + '｜上次記錄在這間的有 <strong>' + expected + '</strong> 件。' +
    '掃這間的件貼紙，和每件最後一次被掃到的房間比對；只更新位置，不算正式盤點。</p>' +
    '<form id="spForm"><input id="spInput" data-scan autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="掃件貼紙…（換房間就掃那間的房間 QR）" style="font-size:1.2em"></form>' +
    '<p class="meta" id="spMsg" style="margin:8px 0 0"></p>' +
    '<div class="row" style="margin-top:8px;flex-wrap:wrap"><button type="button" id="spCam">📷 相機</button><button type="button" id="spUndo">取消上一筆</button>' +
    '<button type="button" class="primary" id="spDone">這間掃完了</button><span class="meta" id="spQueue"></span></div>' +
    '<div id="spCamBox" hidden><div class="scanbox" style="margin-top:8px"><video id="spVideo" playsinline muted autoplay></video><div class="scanframe"></div></div><p class="meta muted" id="spCamMsg"></p></div></div>' +
    '<div class="card"><h2 id="spHead">比對</h2><div id="spResult"></div></div>' +
    '<a class="btn" href="#/room/' + esc(code) + '">回房間</a>';

  const say = (ok, text) => {
    $('#spMsg').innerHTML = '<span style="color:var(' + (ok === true ? '--ok' : ok === false ? '--bad' : '--warn') + ')">' + (ok === true ? '✔ ' : ok === false ? '✖ ' : '⚠ ') + esc(text) + '</span>';
  };
  const group = (title, list, tone, extra) => {
    if (!list.length) return '';
    const by = {};
    list.forEach((x) => { (by[x.key] = by[x.key] || []).push(x); });
    return '<h3 style="margin:12px 0 4px">' + title + ' <span class="chip ' + tone + '">' + list.length + '</span></h3><ul class="list">' +
      Object.keys(by).map((k) => '<li><strong>' + esc(nameOf(k)) + '</strong><div class="meta">' + esc(rowBy[k] ? rowBy[k]['材料編號'] : k) + '｜' +
        esc(by[k].map((x) => pieceText(x.piece, Math.max(bookOf(k), x.piece)).split('/')[0] + (extra ? extra(x) : '')).join('、')) + '</div></li>').join('') + '</ul>';
  };
  const draw = () => {
    if (seq !== state.viewSeq) return;
    const c = spotCompare(lastSeen, code, scanned);
    $('#spHead').textContent = '比對：這次掃到 ' + scanned.length + ' 件' + (done ? '（已掃完）' : '');
    $('#spResult').innerHTML = (group('搬進來（上次在別間）', c.moved, 'warn', (x) => '←' + roomName(x.from)) +
      group('新的（之前沒掃過）', c.unknown, '', null) + group('還在', c.stay, 'ok', null) +
      (done ? group('沒掃到（上次在這間，待確認：可能搬走或漏掃）', c.missing, 'bad', null) || '<p class="meta" style="color:var(--ok)">上次在這間的都掃到了。</p>'
        : (expected ? '<p class="meta muted">掃完按「這間掃完了」，才會列出上次在這間、這次沒掃到的（還有 ' + c.missing.length + ' 件）。</p>' : ''))) ||
      '<p class="muted">掃一張件貼紙開始。</p>';
    $('#spQueue').textContent = pending.length ? '待送出 ' + pending.length + (sending ? '（送出中…）' : '') : '';
  };
  const flush = async () => {
    clearTimeout(timer);
    if (sending || !pending.length) return;
    sending = true;
    const batch = pending.slice(0, 50);
    let retry = false;
    try {
      const r = await api('room.scan', { batchId: SPOT_BATCH, entries: batch }, { quiet: true });
      const fin = {};
      r.saved.forEach((x) => { fin[x] = true; });
      r.skipped.forEach((x) => { fin[x.id] = true; });
      pending = pending.filter((e) => !fin[e.id]);
      if (r.skipped.length && seq === state.viewSeq) toast('有 ' + r.skipped.length + ' 筆沒存：' + r.skipped[0].reason, true);
    } catch (e) {
      if (['NETWORK', 'TIMEOUT', 'INTERNAL', 'LOCK_TIMEOUT'].indexOf(e.code) === -1) { pending = pending.filter((x) => batch.indexOf(x) === -1); toast('沒送出：' + e.message, true); } else { retry = true; toast('沒送到，5 秒後重送', true); }
    }
    sending = false;
    draw();
    if (pending.length && seq === state.viewSeq) timer = setTimeout(flush, retry ? 5000 : 0);
  };
  const handle = (text) => {
    const raw = String(text || '').trim();
    if (!raw) return;
    if (/[㄀-ㄯˇˊˋ˙]/.test(raw)) { beep(false); say(false, '掃到注音符號：請把輸入法切成英文再掃'); return; }
    const p = parseQrText(raw);
    if (p && p.type === 'ROOM') {
      if (p.key === code) { beep(true); say(true, '就是這間'); return; }
      if (pending.length) flush();
      location.hash = '#/room/' + p.key + '/spot';
      return;
    }
    if (!p || p.type !== 'CUSTODY') { beep(false); say(false, '這不是件貼紙：' + raw.slice(0, 60)); return; }
    const row = findRowByScan('CUSTODY', rows, p.key);
    if (!row) { beep(false); say(false, '清單裡沒有這筆保管品：' + p.key); return; }
    if (!p.piece) { beep(false); say(false, '這是整筆的貼紙（沒有流水號），隨手盤只比對件貼紙'); return; }
    const key = row['保管品鍵'];
    if (scanned.some((x) => x.key === key && x.piece === p.piece)) { beep(false); say(null, '剛掃過：' + tag({ key, piece: p.piece })); return; }
    const e = { id: 'S' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), key, piece: p.piece, room: code, qty: 1, at: localStamp() };
    scanned.push({ id: e.id, key, piece: p.piece });
    pending.push(e);
    const before = lastSeen[key + '#' + p.piece];
    beep(true);
    say(before && before.room !== code ? null : true, tag({ key, piece: p.piece }) + (before ? (before.room === code ? '・還在' : '・原在 ' + roomName(before.room)) : '・之前沒掃過'));
    draw();
    clearTimeout(timer);
    timer = setTimeout(flush, pending.length >= 20 ? 0 : 1500);
  };
  const input = $('#spInput');
  $('#spForm').onsubmit = (ev) => { ev.preventDefault(); const v = input.value; input.value = ''; handle(v); };
  input.addEventListener('compositionstart', () => say(false, '注音輸入法開著：請切成英文再掃'));
  $('#spCam').onclick = () => {
    cam = !cam;
    $('#spCamBox').hidden = !cam;
    $('#spCam').textContent = cam ? '關閉相機' : '📷 相機';
    if (cam) startScanner($('#spVideo'), $('#spCamMsg'), (t) => { handle(t); return true; });
    else stopScanner();
  };
  $('#spUndo').onclick = async () => {
    const last = scanned.pop();
    if (!last) { toast('這次還沒有掃到東西', true); return; }
    if (pending.some((e) => e.id === last.id)) pending = pending.filter((e) => e.id !== last.id);
    else {
      try { await api('room.undo', { batchId: SPOT_BATCH, ids: [last.id] }); } catch (e) { scanned.push(last); toast(e.message, true); return; }
    }
    say(null, '已取消：' + tag(last));
    draw();
  };
  $('#spDone').onclick = () => { done = true; stopScanner(); cam = false; $('#spCamBox').hidden = true; $('#spCam').textContent = '📷 相機'; flush(); draw(); };
  input.focus();
  draw();
}

/**
 * 依房間點數（保管品批次）：進房間掃門口房間 QR（或選房間），再掃桌椅的件貼紙。
 * 掃到一件記一件（同一件以最後一次的房間為準）；沒貼紙的在這間手動填數量。幾件湊一批送出，沒送到的存在這台裝置。
 * 「寫入盤點結果」把每筆的總數與各間分布寫成盤點結果（可重複，以最後一次為準）。
 */
async function viewRoomCount(view, params) {
  const id = params[0];
  view.innerHTML = '<h1>依房間點數</h1><p class="muted">載入中…</p>';
  const seq = state.viewSeq;
  let data, assets;
  try {
    data = await api('room.counts', { batchId: id });
    assets = await loadAssets('CUSTODY');
  } catch (e) {
    view.innerHTML = '<h1>依房間點數</h1><div class="card"><p>' + esc(e.message) + '</p></div><a class="btn" href="#/inventory/' + encodeURIComponent(id) + '">回批次</a>';
    return;
  }
  if (seq !== state.viewSeq) return;
  const b = data.batch;
  const active = isBatchActive(b);
  const rooms = data.rooms.filter((r) => r['狀態'] !== ROOM_INACTIVE);
  const roomBy = {};
  data.rooms.forEach((r) => { roomBy[r['房間代碼']] = r; });
  const rows = assets.rows;
  const rowBy = {};
  rows.forEach((r) => { rowBy[r['保管品鍵']] = r; });
  const records = data.records.slice();
  const pendKey = 'roomPending|' + state.me.email + '|' + id;
  const roomKey = 'roomCurrent|' + id;
  let pending = [];
  try { pending = JSON.parse(localStorage.getItem(pendKey) || '[]'); } catch (e) { pending = []; }
  let room = params[1] || '';
  if (!room) { try { room = localStorage.getItem(roomKey) || ''; } catch (e) { room = ''; } }
  if (!roomBy[room]) room = '';
  const log = []; // 這次掃的：{ id, text, ok }
  let sending = false;
  let timer = null;
  let cam = false;

  const savePending = () => { try { localStorage.setItem(pendKey, JSON.stringify(pending)); } catch (e) { /* 只是保險 */ } };
  const asRecord = (e, state2) => ({ 保管品鍵: e.key, 序號: e.piece ? String(e.piece) : '', 房間代碼: e.room, 數量: String(e.qty), 盤點時間: e.at, 送出編號: e.id, 狀態: '有效', _local: state2 });
  const summary = () => roomCountSummary(records.concat(pending.map((e) => asRecord(e, true))));
  const nameOf = (k) => rowBy[k] ? assetName('CUSTODY', rowBy[k]) : k;
  const codeOf = (k) => rowBy[k] ? rowBy[k]['材料編號'] : '';
  const newId = () => 'S' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  view.innerHTML = '<h1>' + esc(b['名稱']) + '・依房間點數</h1>' +
    (active ? '' : '<div class="card" style="border-color:var(--warn)"><strong>批次已結束，只能看結果。</strong></div>') +
    '<div class="card"><label for="rcRoom">目前房間（掃門口房間 QR 也會切換）</label><select id="rcRoom" style="width:100%;min-width:0"><option value="">（請選房間或掃房間 QR）</option>' +
    rooms.map((r) => '<option value="' + esc(r['房間代碼']) + '">' + esc(r['房間代碼'] + ' ' + roomLabel(r)) + '</option>').join('') + '</select>' +
    (rooms.length ? '' : '<p class="meta" style="color:var(--warn)">還沒有房間，請先到「更多 → 房間」建立或匯入。</p>') +
    (active ? '<form id="rcForm" style="margin-top:10px"><label for="rcInput">掃描器輸入（游標要在這一格；手機可按下方「相機」）</label>' +
      '<input id="rcInput" data-scan autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="掃房間或桌椅貼紙…" style="font-size:1.2em"></form>' +
      '<p class="meta" id="rcMsg" style="margin:8px 0 0"></p>' +
      '<div class="row" style="margin-top:8px;flex-wrap:wrap"><button type="button" id="rcCam">📷 相機</button><button type="button" id="rcUndo">取消上一筆</button>' +
      '<span class="meta" id="rcQueue"></span></div>' +
      '<div id="rcCamBox" hidden><div class="scanbox" style="margin-top:8px"><video id="rcVideo" playsinline muted autoplay></video><div class="scanframe"></div></div>' +
      '<p class="meta muted" id="rcCamMsg"></p></div>' : '') + '</div>' +
    '<div class="card"><h2 id="rcHereTitle">這一間</h2><ul class="list" id="rcHere"></ul>' +
    (active ? '<details style="margin-top:8px"><summary>沒貼紙的：手動填這間的數量</summary>' +
      '<select id="rcManKey" style="margin-top:8px;width:100%;min-width:0"><option value="">選保管品…</option>' + rows.slice().sort((x, y) => assetName('CUSTODY', x).localeCompare(assetName('CUSTODY', y), 'zh-Hant'))
        .map((r) => '<option value="' + esc(r['保管品鍵']) + '">' + esc(assetName('CUSTODY', r) + '｜' + r['材料編號'] + '｜' + (r['保管人姓名'] || r['保管人代號'])) + '</option>').join('') + '</select>' +
      '<div class="row" style="margin-top:8px"><input id="rcManQty" type="number" min="0" step="1" inputmode="numeric" style="width:7em" placeholder="數量"><button type="button" id="rcManGo">記這間</button></div>' +
      '<p class="meta muted">同一間同一筆以最後一次填的為準；填 0＝取消。掃到「整筆」的舊貼紙（沒有流水號）也會帶到這裡。</p></details>' : '') + '</div>' +
    '<div class="card"><div class="row spread" style="flex-wrap:wrap"><h2 style="margin:0">全部</h2>' +
    (active ? '<button type="button" class="primary" id="rcApply">寫入盤點結果</button>' : '') + '</div>' +
    '<p class="meta muted">實際數量＝掃到的件數＋各間手動數量。寫入後每筆的盤點結果記總數與各間分布，可重複寫入（以最後一次為準）；沒點到的不寫。</p>' +
    '<ul class="list" id="rcAll"></ul></div>' +
    '<a class="btn" href="#/inventory/' + encodeURIComponent(id) + '">回批次</a>';

  const say = (ok, text) => {
    const m = $('#rcMsg');
    if (m) m.innerHTML = '<span style="color:var(' + (ok === true ? '--ok' : ok === false ? '--bad' : '--warn') + ')">' + (ok === true ? '✔ ' : ok === false ? '✖ ' : '⚠ ') + esc(text) + '</span>';
  };
  const draw = () => {
    if (seq !== state.viewSeq) return;
    const s = summary();
    $('#rcRoom').value = room;
    $('#rcHereTitle').textContent = room ? '這一間：' + (roomBy[room] ? roomBy[room]['名稱'] : room) : '這一間（還沒選房間）';
    const here = Object.keys(s).filter((k) => s[k].rooms[room]).sort((x, y) => s[y].rooms[room] - s[x].rooms[room]);
    $('#rcHere').innerHTML = room ? (here.map((k) => {
      const pieces = Object.keys(s[k].pieces).filter((n) => s[k].pieces[n] === room).length;
      const man = s[k].manual[room] || 0;
      return '<li><div class="row spread"><strong>' + esc(nameOf(k)) + '</strong><strong>' + s[k].rooms[room] + '</strong></div>' +
        '<div class="meta">' + esc(codeOf(k)) + '｜掃到 ' + pieces + (man ? '＋手動 ' + man : '') + '</div></li>';
    }).join('') || '<li class="muted">這間還沒點到東西。</li>') : '<li class="muted">先掃門口的房間 QR，或在上面選房間。</li>';
    const keys = Object.keys(s).filter((k) => s[k].total || Object.keys(s[k].manual).length);
    keys.sort((x, y) => nameOf(x).localeCompare(nameOf(y), 'zh-Hant'));
    $('#rcAll').innerHTML = keys.map((k) => {
      const book = rowBy[k] ? parseInt(rowBy[k]['帳面數量'], 10) || 0 : 0;
      const miss = Object.keys(s[k].pieces).length ? missingPieces(s[k], book) : [];
      const tone = s[k].total === book ? 'ok' : 'warn';
      return '<li><div class="row spread"><strong>' + esc(nameOf(k)) + '</strong><span class="chip ' + tone + '">' + s[k].total + '／帳面 ' + book + '</span></div>' +
        '<div class="meta">' + esc(codeOf(k)) + '｜' + esc(roomsText(s[k].rooms, data.rooms) || '—') + '</div>' +
        (miss.length && miss.length < book ? '<div class="meta" style="color:var(--warn)">還沒掃到：' + esc(compactNumbers(miss)) + '</div>' : '') + '</li>';
    }).join('') || '<li class="muted">還沒點到任何保管品。</li>';
    const q = $('#rcQueue');
    if (q) q.textContent = pending.length ? '待送出 ' + pending.length + ' 筆' + (sending ? '（送出中…）' : '') : '';
  };

  const flush = async () => {
    clearTimeout(timer);
    if (sending || !pending.length) return;
    sending = true;
    const group = pending.slice(0, 50);
    let retry = false;
    try {
      const r = await api('room.scan', { batchId: id, entries: group }, { quiet: true });
      const ok = {};
      r.saved.forEach((x) => { ok[x] = true; });
      const bad = {};
      r.skipped.forEach((x) => { bad[x.id] = x.reason; });
      group.forEach((e) => { if (ok[e.id]) records.push(asRecord(e, false)); });
      pending = pending.filter((e) => !ok[e.id] && !bad[e.id]);
      if (r.skipped.length && seq === state.viewSeq) toast('有 ' + r.skipped.length + ' 筆沒存：' + r.skipped.slice(0, 2).map((x) => x.reason).join('；'), true);
    } catch (e) {
      if (['NETWORK', 'TIMEOUT', 'INTERNAL', 'LOCK_TIMEOUT'].indexOf(e.code) === -1) {
        pending = pending.filter((x) => group.indexOf(x) === -1);
        if (seq === state.viewSeq) toast('沒送出：' + e.message, true);
      } else {
        retry = true;
        if (seq === state.viewSeq) toast('沒送到（' + e.message + '），5 秒後重送', true);
      }
    }
    sending = false;
    savePending();
    draw();
    if (pending.length && seq === state.viewSeq) timer = setTimeout(flush, retry ? 5000 : 0);
  };
  const queue = (e) => {
    pending.push(e);
    log.push(e.id);
    savePending();
    draw();
    clearTimeout(timer);
    timer = setTimeout(flush, pending.length >= 20 ? 0 : 1500);
  };
  const setRoom = (code) => {
    room = code;
    try { localStorage.setItem(roomKey, code); } catch (e) { /* 不能存就算了 */ }
    draw();
  };

  const handle = (text) => {
    const raw = String(text || '').trim();
    if (!raw) return;
    if (/[㄀-ㄯˇˊˋ˙]/.test(raw)) { beep(false); say(false, '掃到注音符號：請把輸入法切成英文再掃'); return; }
    const p = parseQrText(raw);
    if (p && p.type === 'ROOM') {
      if (!roomBy[p.key]) { beep(false); say(false, '找不到房間 ' + p.key + '（請先到「房間」建立）'); return; }
      if (roomBy[p.key]['狀態'] === ROOM_INACTIVE) { beep(false); say(false, p.key + ' 已停用'); return; }
      beep(true);
      setRoom(p.key);
      say(true, '進入 ' + p.key + ' ' + roomLabel(roomBy[p.key]));
      return;
    }
    if (!p || p.type !== 'CUSTODY') { beep(false); say(false, '這不是房間或保管品的貼紙：' + raw.slice(0, 60)); return; }
    const row = findRowByScan('CUSTODY', rows, p.key);
    if (!row) { beep(false); say(false, '清單裡沒有這筆保管品：' + p.key); return; }
    if (!room) { beep(false); say(false, '先掃門口的房間 QR（或選房間）'); return; }
    const key = row['保管品鍵'];
    if (!p.piece) {
      beep(null);
      const sel = $('#rcManKey');
      sel.value = key;
      sel.closest('details').open = true;
      $('#rcManQty').focus();
      say(null, '這是整筆的貼紙（沒有流水號）：' + assetName('CUSTODY', row) + '，請在下方填這間的數量');
      return;
    }
    const book = parseInt(row['帳面數量'], 10) || 0;
    const s = summary()[key];
    const was = s && s.pieces[p.piece];
    if (was === room) { beep(false); say(null, '這件剛點過：' + assetName('CUSTODY', row) + ' ' + pieceText(p.piece, book)); return; }
    queue({ id: newId(), key, piece: p.piece, room, qty: 1, at: localStamp() });
    beep(true);
    say(true, assetName('CUSTODY', row) + ' ' + pieceText(p.piece, book) + (was ? '（原在 ' + (roomBy[was] ? roomBy[was]['名稱'] : was) + '）' : '') +
      (p.piece > book ? '・流水號超過帳面數量' : ''));
  };

  $('#rcRoom').onchange = () => setRoom($('#rcRoom').value);
  if (active) {
    const input = $('#rcInput');
    $('#rcForm').onsubmit = (ev) => { ev.preventDefault(); const v = input.value; input.value = ''; handle(v); };
    input.addEventListener('compositionstart', () => say(false, '注音輸入法開著：請切成英文再掃'));
    $('#rcCam').onclick = () => {
      cam = !cam;
      $('#rcCamBox').hidden = !cam;
      $('#rcCam').textContent = cam ? '關閉相機' : '📷 相機';
      if (cam) startScanner($('#rcVideo'), $('#rcCamMsg'), (t) => { handle(t); return true; });
      else stopScanner();
    };
    $('#rcUndo').onclick = async () => {
      const last = log.pop();
      if (!last) { toast('這次還沒有掃到東西', true); return; }
      const inQueue = pending.find((e) => e.id === last);
      if (inQueue) {
        pending = pending.filter((e) => e.id !== last);
        savePending();
      } else {
        try { await api('room.undo', { batchId: id, ids: [last] }); } catch (e) { log.push(last); toast(e.message, true); return; }
        const i = records.findIndex((r) => r['送出編號'] === last);
        if (i !== -1) records.splice(i, 1);
      }
      say(null, '已取消上一筆');
      draw();
    };
    $('#rcManGo').onclick = () => {
      const key = $('#rcManKey').value;
      const qty = $('#rcManQty').value.trim();
      if (!room) { toast('先選房間', true); return; }
      if (!key) { toast('請選保管品', true); return; }
      if (!/^\d+$/.test(qty)) { toast('數量要填整數（0＝取消）', true); return; }
      queue({ id: newId(), key, piece: 0, room, qty: parseInt(qty, 10), at: localStamp() });
      $('#rcManQty').value = '';
      say(true, nameOf(key) + '：這間記 ' + qty);
    };
    $('#rcApply').onclick = async (ev) => {
      if (pending.length) { await flush(); if (pending.length) { toast('還有 ' + pending.length + ' 筆沒送出，請稍後再寫入', true); return; } }
      const n = Object.keys(summary()).filter((k) => summary()[k].total).length;
      if (!n) { toast('還沒點到任何保管品', true); return; }
      if (!confirm('把 ' + n + ' 筆保管品的點數寫成盤點結果（實際數量＝總數，和帳面不同記「數量不符」）？\n可以之後再點、再寫入，以最後一次為準。')) return;
      ev.target.disabled = true;
      try {
        const r = await api('room.apply', { batchId: id });
        toast('已寫入 ' + r.written.length + ' 筆' + (r.skipped.length ? '，跳過 ' + r.skipped.length + ' 筆（' + r.skipped.slice(0, 2).map((x) => x.key + ' ' + x.reason).join('、') + '）' : ''), r.skipped.length > 0);
        if (state.assets) delete state.assets.CUSTODY;
      } catch (e) { toast(e.message, true); }
      ev.target.disabled = false;
    };
    input.focus();
  }
  draw();
  if (pending.length) flush();
}

// ----- 系所物品 -----

/** 保管品詳細頁：已建立的單件與統計。 */
function piecesCardHtml(custody, pieces) {
  const active = pieces.filter((p) => assetStatus(p) !== '報廢');
  const lent = active.filter((p) => assetStatus(p) === '借出').length;
  const book = Number(custody['帳面數量']) || 0;
  const sorted = active.slice().sort((a, b) => compareItemCodes(a['系所編號'], b['系所編號']));
  return '<div class="card"><h2>系所物品（可借用單件）</h2><p class="meta">帳面 ' + esc(custody['帳面數量']) + '｜已建單件 ' +
    active.length + '｜借出 ' + lent + '｜在庫 ' + (active.length - lent) + (book > active.length ? '｜尚未建立 ' + (book - active.length) : '') + '</p>' +
    (sorted.length ? '<div class="codes">' + sorted.map((p) => '<a class="chip' + (assetStatus(p) === '借出' ? ' accent' : '') + '" href="#/asset/I/' +
      encodeURIComponent(p['物品ID']) + '">' + esc(p['系所編號'] || p['物品ID']) + '</a>').join(' ') + '</div>' : '') +
    (can(state.me.role, 'asset.edit') && book > active.length ? '<div class="row" style="margin-top:10px"><button type="button" id="pcNew">建立單件</button></div>' : '') +
    '</div>';
}

function createPiecesDialog(custody, pieces) {
  const remain = (Number(custody['帳面數量']) || 0) - pieces.filter((p) => assetStatus(p) !== '報廢').length;
  const dlg = $('#dialog');
  const form = $('#dialogForm');
  form.innerHTML = '<h2>從保管品建立單件</h2><div class="meta muted">' + esc(custody['品名規格']) + '</div>' +
    '<label for="pcCount">件數（最多 ' + remain + '）</label><input id="pcCount" type="number" min="1" max="' + remain + '" value="' + remain + '">' +
    '<label for="pcPrefix">系所編號前綴（選填，例 COIC；有填就接續編號，留空之後再編）</label><input id="pcPrefix" autocomplete="off">' +
    '<p class="meta muted">名稱、部門、保管人、經管人、目前位置會帶入保管品的資料，建立後可再改。</p>' +
    '<div class="row" style="margin-top:14px;justify-content:flex-end"><button value="cancel" formnovalidate>取消</button>' +
    '<button class="primary" id="pcGo" value="save">建立</button></div>';
  $('#pcGo').onclick = async (ev) => {
    ev.preventDefault();
    ev.target.disabled = true;
    try {
      const rows = await api('item.fromCustody', { key: custody['保管品鍵'], count: $('#pcCount').value, prefix: $('#pcPrefix').value });
      dlg.close();
      toast('已建立 ' + rows.length + ' 件' + (rows[0]['系所編號'] ? '（' + rows[0]['系所編號'] + ' 起）' : ''));
      if (state.assets) { delete state.assets.ITEM; delete state.assets.CUSTODY; }
      render();
    } catch (e) {
      ev.target.disabled = false;
      toast(e.message, true);
    }
  };
  dlg.showModal();
}

/** 逐筆新增（既有紙本編號、無帳物品）。 */
function createItemDialog(managers) {
  const dlg = $('#dialog');
  const form = $('#dialogForm');
  form.innerHTML = '<h2>新增系所物品</h2>' +
    '<label for="nCode">系所編號（選填；紙本的「NX2 #8」輸入後會存成 NX2-008）</label><input id="nCode" autocomplete="off">' +
    '<label for="nName">名稱</label><input id="nName" required placeholder="例：HDMI 線">' +
    '<label for="nSpec">規格</label><input id="nSpec" placeholder="例：3 公尺">' +
    '<label for="nLoc">目前位置</label><input id="nLoc">' +
    '<label for="nMgr">經管人</label><select id="nMgr">' + managerOptions(managers, state.me.email, '<option value="">（未指定）</option>') + '</select>' +
    '<label for="nUnit">保管單位</label><select id="nUnit">' + policyOptions('保管單位', {}, '') + '</select>' +
    '<label for="nAppr">需主管簽核</label><select id="nAppr">' + policyOptions('需主管簽核', {}, '') + '</select>' +
    '<label for="nLevel">設備等級</label><select id="nLevel">' + policyOptions('設備等級', {}, '') + '</select>' +
    '<label for="nCount">件數（同樣的東西一次建多件；有填系所編號時只能 1 件）</label><input id="nCount" type="number" min="1" max="200" value="1">' +
    '<label for="nNote">備註</label><input id="nNote">' +
    '<div class="row" style="margin-top:14px;justify-content:flex-end"><button value="cancel" formnovalidate>取消</button>' +
    '<button class="primary" id="nGo" value="save">建立</button></div>';
  $('#nGo').onclick = async (ev) => {
    ev.preventDefault();
    const count = Math.max(1, Math.min(200, parseInt($('#nCount').value, 10) || 1));
    if ($('#nCode').value.trim() && count > 1) { toast('有填系所編號時只能建 1 件；多件請建好後用批次編號', true); return; }
    if (!$('#nName').value.trim()) { toast('請填名稱', true); return; }
    ev.target.disabled = true;
    const def = {
      系所編號: $('#nCode').value, 名稱: $('#nName').value, 規格: $('#nSpec').value, 目前位置: $('#nLoc').value,
      經管人: $('#nMgr').value, 備註: $('#nNote').value, 保管單位: $('#nUnit').value, 需主管簽核: $('#nAppr').value, 設備等級: $('#nLevel').value,
    };
    try {
      const rows = await api('item.create', { items: Array.from({ length: count }, () => def) });
      dlg.close();
      toast('已建立 ' + rows.length + ' 件');
      if (state.assets) delete state.assets.ITEM;
      render();
    } catch (e) {
      ev.target.disabled = false;
      toast(e.message, true);
    }
  };
  dlg.showModal();
}

// ----- 保管單位 -----

async function viewUnits(view) {
  view.innerHTML = '<h1>保管單位</h1><p class="muted">載入中…</p>';
  let data;
  try { data = await api('unit.list', {}); } catch (e) {
    view.innerHTML = '<h1>保管單位</h1><div class="card"><p>' + esc(e.message) + '</p></div><a class="btn" href="#/">回首頁</a>';
    return;
  }
  rememberUnits(data);
  const canEdit = can(state.me.role, 'unit.manage');
  const parentOf = (u) => u['上層單位'] ? unitLabel(data.units, u['上層單位']) : '';
  view.innerHTML = '<h1>保管單位</h1><div class="card"><p class="meta muted">系所物品的保管單位決定借用申請單由哪位主管簽（例：人工智慧學系 → 系主任 Chair）。' +
    '一次申請含不同單位的物品會分成幾張。物品沒指定單位時用預設單位 <strong>' + esc(unitLabel(data.units, data.defaultUnit)) + '</strong>（在系統設定「預設保管單位」修改）。' +
    '單位不能刪除；不再使用請停用，已指定的物品照常顯示。</p>' +
    '<ul class="list">' + data.units.map((u, i) => '<li><div class="row spread"><strong>' + esc(u['中文名稱']) + ' <span class="code">' + esc(u['簡寫']) + '</span></strong>' +
      '<span class="row">' + (u['狀態'] === UNIT_ACTIVE ? '' : '<span class="chip warn">停用</span>') +
      '<span class="chip">物品 ' + ((data.counts || {})[u['簡寫']] || 0) + ' 件</span>' +
      (canEdit ? '<button type="button" data-i="' + i + '">修改</button>' : '') + '</span></div>' +
      '<div class="meta">' + [u['英文名稱'], '主管：' + u['主管職稱'] + (u['主管職稱英文'] ? ' ' + u['主管職稱英文'] : ''), parentOf(u) && '上層：' + parentOf(u)].filter(Boolean).map(esc).join('｜') +
      '</div></li>').join('') + '</ul>' +
    (canEdit ? '<div class="row" style="margin-top:10px"><button class="primary" type="button" id="uNew">新增單位</button></div>' : '<p class="meta muted">只有 Super 可以新增或修改。</p>') +
    '</div><a class="btn" href="#/">回首頁</a>';
  if (!canEdit) return;
  $('#uNew').onclick = () => editUnit(null, data.units, () => viewUnits(view));
  view.querySelectorAll('[data-i]').forEach((b) => { b.onclick = () => editUnit(data.units[+b.dataset.i], data.units, () => viewUnits(view)); });
}

function editUnit(u, units, done) {
  const dlg = $('#dialog');
  const form = $('#dialogForm');
  const v = (k) => esc(u ? u[k] || '' : '');
  const parents = units.filter((x) => !u || x['簡寫'] !== u['簡寫']);
  form.innerHTML = '<h2>' + (u ? '修改 ' + esc(u['簡寫']) : '新增單位') + '</h2>' +
    '<label for="uCode">簡寫（英文開頭英數字，例 DoAI；建立後不能改）</label><input id="uCode" maxlength="10" value="' + v('簡寫') + '"' + (u ? ' disabled' : '') + '>' +
    '<label for="uZh">中文名稱</label><input id="uZh" maxlength="50" value="' + v('中文名稱') + '" placeholder="例：人工智慧學系">' +
    '<label for="uEn">英文名稱</label><input id="uEn" maxlength="100" value="' + v('英文名稱') + '" placeholder="例：Department of Artificial Intelligence">' +
    '<label for="uTitle">主管職稱</label><input id="uTitle" maxlength="20" value="' + v('主管職稱') + '" placeholder="例：系主任">' +
    '<label for="uTitleEn">主管職稱英文</label><input id="uTitleEn" maxlength="50" value="' + v('主管職稱英文') + '" placeholder="例：Chair">' +
    '<label for="uParent">上層單位</label><select id="uParent"><option value="">（無）</option>' + parents.map((x) =>
      '<option value="' + esc(x['簡寫']) + '"' + (u && u['上層單位'] === x['簡寫'] ? ' selected' : '') + '>' + esc(x['中文名稱'] + ' ' + x['簡寫']) + '</option>').join('') + '</select>' +
    '<label for="uState">狀態</label><select id="uState">' + UNIT_STATES.map((x) => '<option' + ((u ? u['狀態'] : UNIT_ACTIVE) === x ? ' selected' : '') + '>' + x + '</option>').join('') + '</select>' +
    '<div id="uErr" class="meta" style="color:var(--bad)"></div>' +
    '<div class="row" style="margin-top:14px;justify-content:flex-end"><button value="cancel" formnovalidate>取消</button><button class="primary" id="uSave" value="save">儲存</button></div>';
  $('#uSave').onclick = async (ev) => {
    ev.preventDefault();
    const unit = { 簡寫: u ? u['簡寫'] : $('#uCode').value, 中文名稱: $('#uZh').value, 英文名稱: $('#uEn').value, 主管職稱: $('#uTitle').value,
      主管職稱英文: $('#uTitleEn').value, 上層單位: $('#uParent').value, 狀態: $('#uState').value };
    const check = validateUnit(unit, units, u ? u['簡寫'] : '');
    if (!check.ok) { $('#uErr').innerHTML = check.errors.map(esc).join('<br>'); return; }
    ev.target.disabled = true;
    try {
      await api('unit.save', { unit, originalCode: u ? u['簡寫'] : '', version: u ? u['版本'] : '' });
      dlg.close();
      toast('已儲存');
      if (state.assets) delete state.assets.ITEM;
      done();
    } catch (e) {
      ev.target.disabled = false;
      $('#uErr').textContent = e.message;
    }
  };
  dlg.showModal();
}

// ----- 帳號 -----

function levelOptions(selected) {
  const levels = state.me.role === ROLE_SUPER ? ACCOUNT_LEVELS : [ROLE_USER];
  return levels.map((l) => '<option value="' + l + '"' + (l === selected ? ' selected' : '') + '>' + esc(ROLE_LABELS[l]) + '</option>').join('');
}

async function viewAdmins(view) {
  const isSuper = state.me.role === ROLE_SUPER;
  const title = isSuper ? '帳號' : 'User 帳號';
  view.innerHTML = '<h1>' + title + '</h1><p class="muted">載入中…</p>';
  let rows;
  try {
    rows = await api('admin.list');
  } catch (e) {
    view.innerHTML = '<h1>' + title + '</h1><div class="card"><p>' + esc(e.message) + '</p></div>';
    return;
  }
  const order = { Super: 0, Admin: 1, User: 2 };
  rows.sort((a, b) => (order[a['等級']] ?? 3) - (order[b['等級']] ?? 3) || String(a['姓名']).localeCompare(String(b['姓名'])));
  const items = rows.map((a, i) =>
    '<li class="row spread"><div><div>' + esc(a['姓名'] || '（未填姓名）') + ' ' +
    '<span class="chip accent">' + esc(ROLE_LABELS[a['等級']] || a['等級']) + '</span> ' +
    '<span class="chip ' + (a['狀態'] === '啟用' ? 'ok' : 'bad') + '">' + esc(a['狀態']) + '</span></div>' +
    '<div class="meta">' + esc(a['Email']) + (a['保管人代號'] ? '｜保管人代號 ' + esc(a['保管人代號']) : '') +
    (a['備註'] ? '｜' + esc(a['備註']) : '') + '</div></div>' +
    '<button type="button" data-edit="' + i + '">編輯</button></li>').join('');

  view.innerHTML = '<h1>' + title + '</h1>' +
    '<div class="card"><p class="meta muted" style="margin-top:0">Super：系統管理（帳號、備份、紀錄）。Admin：管理者（入檔、盤點、借還）。' +
    'User：保管人，只看得到綁定的保管人代號名下的財產，盤點期間可自行盤點。' + (isSuper ? '' : '您可以新增與修改 User 帳號。') + '</p>' +
    '<ul class="list">' + (items || '<li class="muted">目前沒有帳號</li>') + '</ul></div>' +
    '<div class="card"><h2>新增帳號</h2><form id="addForm">' +
    '<label for="aEmail">Google 帳號 Email</label><input id="aEmail" type="email" required autocomplete="off">' +
    '<label for="aName">姓名</label><input id="aName" required>' +
    '<label for="aLevel">等級</label><select id="aLevel">' + levelOptions(ROLE_USER) + '</select>' +
    '<label for="aCodes">保管人代號（User 必填；多個用逗號分隔，例 D000000256）</label><input id="aCodes" autocomplete="off">' +
    '<label for="aNote">備註（例如：職員、工讀生、教師）</label><input id="aNote">' +
    '<div class="row" style="margin-top:12px"><button class="primary" type="submit">新增</button></div></form></div>';

  view.querySelectorAll('[data-edit]').forEach((b) => {
    b.onclick = () => editAdmin(rows[Number(b.dataset.edit)]);
  });
  $('#addForm').onsubmit = async (ev) => {
    ev.preventDefault();
    const btn = ev.submitter; btn.disabled = true;
    try {
      await api('admin.add', {
        email: $('#aEmail').value, name: $('#aName').value, level: $('#aLevel').value,
        custodianCodes: $('#aCodes').value, note: $('#aNote').value,
      });
      toast('已新增');
      viewAdmins(view);
    } catch (e) {
      toast(e.message, true);
      btn.disabled = false;
    }
  };
}

function editAdmin(a) {
  const dlg = $('#dialog');
  const form = $('#dialogForm');
  const opt = (list, v) => list.map((x) => '<option' + (x === v ? ' selected' : '') + '>' + x + '</option>').join('');
  form.innerHTML = '<h2>編輯帳號</h2><div class="meta muted">' + esc(a['Email']) + '</div>' +
    '<label for="eName">姓名</label><input id="eName" value="' + esc(a['姓名']) + '">' +
    '<label for="eLevel">等級</label><select id="eLevel">' + levelOptions(a['等級']) + '</select>' +
    '<label for="eCodes">保管人代號（多個用逗號分隔）</label><input id="eCodes" value="' + esc(a['保管人代號']) + '">' +
    '<label for="eStatus">狀態</label><select id="eStatus">' + opt(['啟用', '停用'], a['狀態']) + '</select>' +
    '<label for="eNote">備註</label><input id="eNote" value="' + esc(a['備註']) + '">' +
    '<label for="eReason">修改原因（會記入紀錄）</label><input id="eReason">' +
    '<div class="row" style="margin-top:14px;justify-content:flex-end">' +
    '<button value="cancel" formnovalidate>取消</button><button class="primary" id="eSave" value="save">儲存</button></div>';
  $('#eSave').onclick = async (ev) => {
    ev.preventDefault();
    ev.target.disabled = true;
    try {
      await api('admin.update', {
        email: a['Email'], version: a['版本'], reason: $('#eReason').value,
        changes: {
          姓名: $('#eName').value, 等級: $('#eLevel').value, 狀態: $('#eStatus').value, 備註: $('#eNote').value,
          保管人代號: $('#eCodes').value,
        },
      });
      dlg.close();
      toast('已儲存');
    } catch (e) {
      ev.target.disabled = false;
      toast(e.message, true);
      if (e.code !== 'VERSION_CONFLICT') return;
      dlg.close();
    }
    if (a['Email'] === state.me.email) await loadMe();
    render();
  };
  dlg.showModal();
}

// ----- 匯入 -----

const SHEETJS_URL = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
const IMPORT_SHOW_MAX = 300;

function loadScript(url) {
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = url;
    el.onload = resolve;
    el.onerror = () => reject(new Error('無法載入程式元件，請確認網路後再試'));
    document.head.appendChild(el);
  });
}

/** 讀 Excel 第一個分頁為「標題 → 文字」的列；日期轉成 yyyy/mm/dd 文字。 */
async function readExcel(file) {
  if (!window.XLSX) await loadScript(SHEETJS_URL);
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: 'array', cellDates: true });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, { defval: '', raw: false, dateNF: 'yyyy/mm/dd' });
  let bin = '';
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return { rows, base64: btoa(bin), sheetName: wb.SheetNames[0] };
}

async function viewImport(view) {
  const type = storeGet('asset.importType') === 'CUSTODY' ? 'CUSTODY' : 'FIXED';
  view.innerHTML = '<h1>匯入學校清冊</h1>' +
    '<div class="card"><div class="row">' +
    ['FIXED', 'CUSTODY'].map((t) => '<label class="radio"><input type="radio" name="iType" value="' + t + '"' +
      (t === type ? ' checked' : '') + '> ' + IMPORT_TEMPLATES[t].label + '</label>').join('') +
    '</div><label for="iFile">Excel 檔（格式見匯入範本；PDF 請先用轉檔程式轉成 Excel）</label>' +
    '<input id="iFile" type="file" accept=".xlsx,.xls">' +
    '<p class="muted small">只會比對、更新檔案裡有的欄位；系統上的狀態、經管人、備註、照片不會被改。' +
    '檔案沒有的資料只標成「待確認」，不會刪除。</p></div>' +
    '<div id="iPreview"></div><div id="iBatches"></div>';
  view.querySelectorAll('[name=iType]').forEach((r) => {
    r.onchange = () => { storeSet('asset.importType', r.value); viewImport(view); };
  });
  $('#iFile').onchange = () => { if ($('#iFile').files[0]) previewImport(type, $('#iFile').files[0]); };
  try {
    const cur = await api('import.current', { type });
    renderBatches(cur.batches);
  } catch (e) {
    $('#iBatches').innerHTML = '<div class="card"><p>' + esc(e.message) + '</p></div>';
  }
}

function renderBatches(batches) {
  if (!batches.length) { $('#iBatches').innerHTML = ''; return; }
  $('#iBatches').innerHTML = '<div class="card"><h2>最近的匯入</h2><ul class="list">' + batches.map((b) =>
    '<li><div>' + esc(b['批次編號']) + ' <span class="chip">' + esc(b['狀態']) + '</span></div><div class="meta">' +
    esc(b['匯入時間']) + '｜' + esc(b['匯入者']) + '｜' + esc(b['來源檔名']) + '｜新增 ' + esc(b['新增數']) +
    '、變更 ' + esc(b['變更數']) + '、待確認 ' + esc(b['消失數']) + '</div></li>').join('') + '</ul></div>';
}

async function previewImport(type, file) {
  const box = $('#iPreview');
  box.innerHTML = '<div class="card"><p class="muted">讀取與比對中…</p></div>';
  let excel, cur;
  try {
    [excel, cur] = await Promise.all([readExcel(file), api('import.current', { type })]);
  } catch (e) {
    box.innerHTML = '<div class="card"><p>' + esc(e.message) + '</p></div>';
    return;
  }
  const parsed = parseImportRows(type, excel.rows, { defaultDept: cur.defaultDept });
  const errors = parsed.issues.filter((i) => i.level === 'error');
  const warnings = parsed.issues.filter((i) => i.level === 'warning');
  const issueList = (list) => '<ul class="list">' + list.slice(0, IMPORT_SHOW_MAX).map((i) =>
    '<li class="meta">第 ' + i.row + ' 列｜' + esc(i.field) + '｜' + esc(i.message) + '</li>').join('') +
    more(list.length) + '</ul>';

  let html = '<div class="card"><h2>' + esc(file.name) + '</h2><div class="meta">分頁「' + esc(excel.sheetName) + '」，' +
    excel.rows.length + ' 列；可匯入 ' + parsed.records.length + ' 筆</div>';
  if (parsed.unknownColumns.length) {
    html += '<p class="meta">略過的欄位：' + esc(parsed.unknownColumns.join('、')) + '</p>';
  }
  if (errors.length) {
    html += '<details open><summary><span class="chip bad">錯誤 ' + errors.length + '</span> 這些列不會匯入，請修正檔案後重新選擇</summary>' +
      issueList(errors) + '</details>';
  }
  if (warnings.length) {
    html += '<details><summary><span class="chip warn">提醒 ' + warnings.length + '</span> 可以匯入，但請先看過</summary>' +
      issueList(warnings) + '</details>';
  }
  html += '</div>';
  if (!parsed.records.length) { box.innerHTML = html; return; }

  const diff = diffImport(type, parsed.records, parsed.fields, cur.rows);
  const signature = diffSignature(diff);
  const nameField = type === 'FIXED' ? '資產名稱' : '品名規格';
  const showKey = (k) => esc(k.replace(/#0$/, '').replace('#', '（增值 ') + (/#[1-9]/.test(k) ? '）' : ''));
  const section = (title, chipClass, list, line) => '<details' + (list.length && list.length <= 20 ? ' open' : '') +
    '><summary><span class="chip ' + chipClass + '">' + title + ' ' + list.length + '</span></summary><ul class="list">' +
    list.slice(0, IMPORT_SHOW_MAX).map(line).join('') + more(list.length) + '</ul></details>';

  html += '<div class="card"><h2>與系統比對</h2><div class="meta">比對範圍：部門 ' + esc(diff.scope.join('、') || '（無）') +
    '；其他部門的資料不受影響。未變 ' + diff.unchanged + ' 筆。</div>' +
    section('新增', 'ok', diff.added, (r) => '<li><strong>' + showKey(importRowKey(type, r)) + '</strong> ' +
      esc(r[nameField]) + '<div class="meta">' + esc(r['保管人姓名'] || r['保管人代號']) + '｜' + esc(r['存放位置'] || r['部門代號']) + '</div></li>') +
    section('變更', 'accent', diff.changed, (c) => '<li><strong>' + showKey(c.key) + '</strong><div class="meta">' +
      Object.keys(c.after).map((f) => esc(f) + '：' + esc(c.before[f] || '（空白）') + ' → ' + esc(c.after[f] || '（空白）')).join('<br>') +
      '</div></li>') +
    section('檔案沒有 → 標為待確認', 'bad', diff.missing, (m) => '<li><strong>' + showKey(m.key) + '</strong> ' + esc(m.name) + '</li>');

  const total = diff.added.length + diff.changed.length + diff.missing.length;
  if (!total) {
    html += '<p>系統資料和檔案一致，不需要匯入。</p></div>';
    box.innerHTML = html;
    return;
  }
  html += '<label for="iReason">說明（選填，會記入紀錄；例：115 年 3 月財產目錄）</label><input id="iReason">' +
    '<div class="row" style="margin-top:12px"><button class="primary" id="iGo">確認匯入（新增 ' + diff.added.length +
    '、變更 ' + diff.changed.length + '、待確認 ' + diff.missing.length + '）</button></div></div>';
  box.innerHTML = html;

  $('#iGo').onclick = async (ev) => {
    ev.target.disabled = true;
    ev.target.textContent = '寫入中，請勿關閉頁面…';
    try {
      const r = await api('import.commit', {
        type, fileName: file.name, fileBase64: excel.base64, rows: excel.rows, signature, reason: $('#iReason').value,
      });
      box.innerHTML = '<div class="card"><h2>匯入完成</h2><p>批次 ' + esc(r.batchId) + '：新增 ' + r.added + '、變更 ' +
        r.changed + '、待確認 ' + r.missing + '、未變 ' + r.unchanged + '。</p><p class="meta">原始檔已存到雲端「匯入檔」資料夾，' +
        '每筆變更都已寫入操作紀錄。</p></div>';
      $('#iFile').value = '';
      toast('匯入完成');
      renderBatches((await api('import.current', { type })).batches);
    } catch (e) {
      toast(e.message, true);
      ev.target.disabled = false;
      ev.target.textContent = '重新預覽';
      ev.target.onclick = () => previewImport(type, file);
    }
  };
}

function more(n) {
  return n > IMPORT_SHOW_MAX ? '<li class="meta">…另有 ' + (n - IMPORT_SHOW_MAX) + ' 筆未列出</li>' : '';
}

// ---------- 啟動 ----------

(async function start() {
  try {
    state.config = await (await fetch('config.json', { cache: 'no-store' })).json();
  } catch (e) {
    $('#view').innerHTML = '<div class="card center"><p>無法載入設定，請重新整理。</p></div>';
    return;
  }
  routeFromQr();
  installScannerKeys();
  restoreToken();
  renderWho();
  initGoogle();
  state.navCount = 1;
  window.addEventListener('hashchange', () => { state.navCount++; render(); });
  $('#back').onclick = goBack;
  $('#langBtn').onclick = () => { setLang(isEn() ? 'zh' : 'en'); renderWho(); render(); };
  const known = state.token ? cachedMe() : null;
  if (known) {
    // 先用上次的帳號資料畫面，背景確認；角色變了才重畫
    state.me = known;
    renderWho();
    render();
    const before = JSON.stringify(known);
    loadMe().then(() => { if (JSON.stringify(state.me) !== before) render(); });
    schedulePrefetch(300);
    return;
  }
  if (state.token) await loadMe();
  render();
  schedulePrefetch(300);
})();

// ---------- 資產自主盤點資料表（M3-01） ----------

/** 讀原圖並縮成長邊 maxSide 的 JPEG（列印、Word 用；避免幾百張原圖占滿記憶體）。回傳 { url, w, h }。 */
async function photoScaled(id, maxSide) {
  const r = await api('photo.get', { id });
  const img = new Image();
  img.src = 'data:image/jpeg;base64,' + r.base64;
  await img.decode();
  const k = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * k);
  c.height = Math.round(img.naturalHeight * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return { url: c.toDataURL('image/jpeg', 0.85), w: c.width, h: c.height };
}

async function viewSelfCheck(view, params) {
  view.innerHTML = '<h1>資產自主盤點資料表</h1><p class="muted">載入中…</p>';
  // 「-」＝使用者選了不指定批次（和沒帶參數的預設不同）
  const batchId = params[0] && params[0] !== '-' ? params[0] : '';
  let data;
  try { data = await api('selfcheck.data', { batchId }); } catch (e) {
    view.innerHTML = '<h1>資產自主盤點資料表</h1><div class="card"><p>' + esc(e.message) + '</p></div><a class="btn" href="#/">回首頁</a>';
    return;
  }
  // 沒指定批次時預設最新的進行中固定資產批次
  if (!params[0]) {
    const act = data.batches.find((b) => isBatchActive(b));
    if (act) { location.replace('#/selfcheck/' + encodeURIComponent(act['批次編號'])); return; }
  }
  const uniq = (arr) => arr.filter((v, i) => v && arr.indexOf(v) === i).sort();
  const custodians = uniq(data.rows.map((r) => r['保管人代號']));
  const nameOf = {};
  data.rows.forEach((r) => { nameOf[r['保管人代號']] = r['保管人姓名']; });
  const places = uniq(data.rows.map((r) => r['位置']));
  const opt = (v, label, cur) => '<option value="' + esc(v) + '"' + (v === cur ? ' selected' : '') + '>' + esc(label) + '</option>';
  const f = { c: storeGet('asset.scCustodian') || '', p: storeGet('asset.scPlace') || '', s: storeGet('asset.scState') || '' };
  if (custodians.indexOf(f.c) === -1) f.c = '';
  if (places.indexOf(f.p) === -1) f.p = '';

  view.innerHTML = '<div class="no-print"><h1>資產自主盤點資料表</h1>' +
    '<div class="card"><div class="form">' +
    '<label>盤點批次<select id="scBatch">' + opt('', '不指定批次（照片用前次盤點與建檔）', batchId) +
    data.batches.map((b) => opt(b['批次編號'], b['名稱'] + '（' + b['批次編號'] + '，' + b['狀態'] + '）', batchId)).join('') + '</select></label>' +
    '<label>保管人<select id="scCust">' + opt('', '全部', f.c) + custodians.map((c) => opt(c, c + ' ' + (nameOf[c] || ''), f.c)).join('') + '</select></label>' +
    '<label>放置位置<select id="scPlace">' + opt('', '全部', f.p) + places.map((p) => opt(p, p, f.p)).join('') + '</select></label>' +
    '<label>盤點狀態<select id="scState">' + opt('', '全部', f.s) + SC_STATES.map((x) => opt(x, x, f.s)).join('') + '</select></label>' +
    '</div><p class="meta muted">' + (data.batch ? '範圍：' + esc(data.batch['範圍說明']) + '。' : '') +
    '照片依序用本次盤點、最近一次盤點、建檔照片遞補，照片下標示拍攝日與來源；遞補不算已盤。盤點日期只填本次已盤的，其餘請手寫。分機請手寫。</p>' +
    '<div class="row spread"><span id="scCount"></span><span class="row"><button type="button" class="primary" id="scPrint">列印／存 PDF</button>' +
    '<a class="btn" href="' + (data.batch ? '#/inventory/' + encodeURIComponent(batchId) : '#/') + '">返回</a></span></div>' +
    '<div class="meta muted" id="scProgress"></div></div>' +
    '<div class="card"><h2>匯出 Word</h2><p class="meta muted">可在 Word 修改後再印。照片縮成長邊 ' + DOCX_PHOTO_SIDE + ' 像素，每檔最多 ' + DOCX_MAX_PAGES +
    ' 件；件數多時分成多個檔案，逐一下載。</p><div class="row" id="scWord"></div><div class="meta muted" id="scWordMsg"></div></div></div><div id="scPages"></div>';

  $('#scBatch').onchange = () => { location.hash = '#/selfcheck/' + encodeURIComponent($('#scBatch').value || '-'); };
  let run = 0;
  const draw = () => {
    f.c = $('#scCust').value; f.p = $('#scPlace').value; f.s = $('#scState').value;
    storeSet('asset.scCustodian', f.c); storeSet('asset.scPlace', f.p); storeSet('asset.scState', f.s);
    const rows = data.rows.filter((r) => (!f.c || r['保管人代號'] === f.c) && (!f.p || r['位置'] === f.p) && (!f.s || r.entry.state === f.s));
    const counts = {};
    rows.forEach((r) => { counts[r.entry.state] = (counts[r.entry.state] || 0) + 1; });
    $('#scCount').innerHTML = '<strong>' + rows.length + ' 頁</strong> <span class="muted">' +
      SC_STATES.filter((x) => counts[x]).map((x) => x + ' ' + counts[x]).join('、') + '</span>';
    $('#scPages').innerHTML = rows.map(selfCheckPage).join('') || '<div class="card no-print"><p class="muted">沒有符合的資產。</p></div>';
    const chunks = docxChunks(rows);
    const depts = rows.map((r) => r['部門代號']).filter((v, i, a) => v && a.indexOf(v) === i);
    const base = selfCheckFileName(new Date().getFullYear() + '0101', depts.length === 1 ? depts[0] : '', batchId);
    $('#scWord').innerHTML = chunks.map((c, i) => '<button type="button" data-part="' + i + '">' +
      (chunks.length > 1 ? '第 ' + (i + 1) + ' 份（' + (i * DOCX_MAX_PAGES + 1) + '～' + (i * DOCX_MAX_PAGES + c.length) + '）' : '下載 Word（' + c.length + ' 件）') + '</button>').join('') ||
      '<span class="muted">沒有資產可匯出。</span>';
    $('#scWord').querySelectorAll('button[data-part]').forEach((b) => {
      b.onclick = () => exportSelfCheckDocx(chunks[+b.dataset.part], base + (chunks.length > 1 ? '_' + (+b.dataset.part + 1) : '') + '.docx', b);
    });
    loadSelfCheckPhotos(++run, () => run);
  };
  ['#scCust', '#scPlace', '#scState'].forEach((s) => { $(s).onchange = draw; });
  $('#scPrint').onclick = () => window.print();
  draw();
}

function selfCheckPage(r) {
  const e = r.entry;
  const ph = (p, big) => '<figure class="sc-ph' + (big ? ' big' : '') + '">' +
    (p.id ? '<img data-sc="' + esc(p.id) + '" alt="' + esc(p.slot) + '">' : '<div class="sc-none">（沒有照片）</div>') +
    '<figcaption>' + esc(p.slot) + (p.label ? '　' + esc(p.label) : '') + '</figcaption></figure>';
  // 欄寬與合併照學校範本：第 1、3 列左右各半（右格跨兩欄）
  return '<section class="sc-page"><div class="sc-head"><h2 class="sc-title">資產自主盤點資料表</h2>' +
    (e.pending ? '<span class="sc-pending">' + esc(e.pending) + '</span>' : '') + '</div>' +
    '<table class="sc-table"><colgroup><col style="width:50%"><col style="width:28%"><col style="width:22%"></colgroup>' +
    '<tr><td>設備名稱：' + esc(r['名稱']) + '</td><td colspan="2">數量：1</td></tr>' +
    '<tr><td>設備編號：' + esc(r['資產編號']) + '</td><td>保管人：' + esc(r['保管人姓名']) + '</td><td>分機：</td></tr>' +
    '<tr><td>放置位置：' + esc(r['位置']) + '</td><td colspan="2">盤點日期：' + esc(e.date || '　　/　　/　　') + '</td></tr>' +
    '<tr><td colspan="3">佐證照片：(必須能辨識設備資產編號、廠牌型號及全貌)</td></tr>' +
    '<tr><td colspan="3" class="sc-photos">' + ph(e.photos[0], true) + '<div class="sc-two">' + ph(e.photos[1]) + ph(e.photos[2]) + '</div></td></tr>' +
    '</table></section>';
}

const JSZIP_URL = 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js';

/** 匯出一份 Word：逐張讀照片縮成長邊 800，組成 .docx 下載。 */
async function exportSelfCheckDocx(rows, fileName, button) {
  const msg = $('#scWordMsg');
  const buttons = Array.from(document.querySelectorAll('#scWord button'));
  buttons.forEach((b) => { b.disabled = true; });
  try {
    if (!window.JSZip) await loadScript(JSZIP_URL);
    const zip = new JSZip();
    const media = [];
    const ids = [];
    rows.forEach((r) => r.entry.photos.forEach((p) => { if (p.id && ids.indexOf(p.id) === -1) ids.push(p.id); }));
    const scaled = {};
    let done = 0, failed = 0, next = 0;
    const worker = async () => {
      while (next < ids.length) {
        const id = ids[next++];
        try { scaled[id] = await photoScaled(id, DOCX_PHOTO_SIDE); } catch (e) { failed++; }
        done++;
        msg.textContent = '讀取照片 ' + done + '／' + ids.length + (failed ? '（' + failed + ' 張失敗，會顯示沒有照片）' : '');
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    const ridOf = {};
    const pages = rows.map((r) => Object.assign({}, r, {
      images: r.entry.photos.map((p, i) => {
        const sc = p.id && scaled[p.id];
        if (!sc) return null;
        if (!ridOf[p.id]) {
          ridOf[p.id] = 'rIdImg' + (media.length + 1);
          const name = 'photo' + (media.length + 1) + '.jpg';
          media.push({ rid: ridOf[p.id], name });
          zip.file('word/media/' + name, sc.url.split(',')[1], { base64: true });
        }
        return Object.assign({ rid: ridOf[p.id], name: p.slot + '.jpg' }, docxFit(sc.w, sc.h, i === 0 ? DOCX_BOX_BIG : DOCX_BOX_SMALL));
      }),
    }));
    const parts = selfCheckDocxParts(pages, media);
    Object.keys(parts).forEach((k) => zip.file(k, parts[k]));
    msg.textContent = '產生檔案…';
    const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    msg.textContent = '已下載 ' + fileName + '（' + rows.length + ' 件，' + (blob.size / 1048576).toFixed(1) + ' MB）' + (failed ? '，' + failed + ' 張照片讀取失敗' : '');
    button.classList.add('ok');
  } catch (e) {
    msg.textContent = '匯出失敗：' + e.message;
  } finally {
    buttons.forEach((b) => { b.disabled = false; });
  }
}

/** 逐張讀照片（同時 3 張）；篩選改變後舊的工作停下。 */
async function loadSelfCheckPhotos(myRun, currentRun) {
  const imgs = Array.from(document.querySelectorAll('img[data-sc]'));
  const total = imgs.length;
  let done = 0, failed = 0, next = 0;
  const show = () => {
    const el = $('#scProgress');
    if (el && myRun === currentRun()) el.textContent = total ? '照片 ' + done + '／' + total + (failed ? '（' + failed + ' 張讀取失敗）' : '') + (done < total ? '，讀完再列印' : '，已就緒') : '';
  };
  show();
  const worker = async () => {
    while (next < imgs.length && myRun === currentRun()) {
      const img = imgs[next++];
      try { img.src = (await photoScaled(img.dataset.sc, 1200)).url; } catch (e) { failed++; img.replaceWith(Object.assign(document.createElement('div'), { className: 'sc-none', textContent: '（照片讀取失敗）' })); }
      done++;
      show();
    }
  };
  await Promise.all([worker(), worker(), worker()]);
}

// ---------- 操作紀錄（M3-03，Super） ----------

const logFilter = { year: '', from: '', to: '', who: '', key: '', action: '', objectType: '', q: '' };

async function viewLogs(view, params) {
  if (params[0]) Object.assign(logFilter, { key: params[0], from: '', to: '', who: '', action: '', objectType: '', q: '' });
  view.innerHTML = '<h1>操作紀錄</h1><p class="muted">載入中…</p>';
  let data;
  try { data = await api('log.query', { year: logFilter.year, filter: logFilter }); } catch (e) {
    view.innerHTML = '<h1>操作紀錄</h1><div class="card"><p>' + esc(e.message) + '</p></div><a class="btn" href="#/">回首頁</a>';
    return;
  }
  logFilter.year = data.year;
  const opt = (v, label, cur) => '<option value="' + esc(v) + '"' + (v === cur ? ' selected' : '') + '>' + esc(label) + '</option>';
  const years = data.years.indexOf(data.year) === -1 ? [data.year].concat(data.years) : data.years;
  const pretty = (t) => {
    if (!t) return '';
    try { const o = JSON.parse(t); return typeof o === 'object' && o ? Object.keys(o).map((k) => k + '：' + (typeof o[k] === 'object' ? JSON.stringify(o[k]) : o[k])).join('\n') : String(o); }
    catch (e) { return t; }
  };
  const items = data.rows.map((r) => {
    const before = pretty(r['改前']), after = pretty(r['改後']);
    return '<li><div class="row spread"><strong>' + esc(r['動作']) + '</strong><span class="meta">' + esc(r['時間']) + '</span></div>' +
      '<div class="meta">' + esc(r['操作者姓名'] || r['操作者Email']) + (r['操作者姓名'] ? ' ' + esc(r['操作者Email']) : '') + '｜' + esc(r['對象類型']) +
      (r['對象鍵'] ? ' <a href="#/logs/' + encodeURIComponent(r['對象鍵']) + '">' + esc(r['對象鍵']) + '</a>' : '') + (r['來源'] && r['來源'] !== '網頁' ? '｜' + esc(r['來源']) : '') + '</div>' +
      (r['原因'] ? '<div class="meta">原因：' + esc(r['原因']) + '</div>' : '') +
      (before || after ? '<details><summary class="meta">改前／改後</summary><div class="logdiff"><pre>' + esc(before || '（無）') + '</pre><pre>' + esc(after || '（無）') + '</pre></div></details>' : '') + '</li>';
  }).join('');
  view.innerHTML = '<h1>操作紀錄</h1><div class="card"><div class="form">' +
    '<label>年份<select id="lgYear">' + years.map((y) => opt(y, y + ' 年', data.year)).join('') + '</select></label>' +
    '<label>起日<input type="date" id="lgFrom" value="' + esc(logFilter.from) + '"></label>' +
    '<label>迄日<input type="date" id="lgTo" value="' + esc(logFilter.to) + '"></label>' +
    '<label>操作者<input id="lgWho" list="lgWhoList" placeholder="Email 或姓名" value="' + esc(logFilter.who) + '"></label>' +
    '<datalist id="lgWhoList">' + data.facets.actors.map((a) => '<option value="' + esc(a.email) + '">' + esc(a.name) + '</option>').join('') + '</datalist>' +
    '<label>資產（對象鍵）<input id="lgKey" placeholder="資產編號、保管品鍵、物品ID、單號…" value="' + esc(logFilter.key) + '"></label>' +
    '<label>動作<select id="lgAction">' + opt('', '全部', logFilter.action) + data.facets.actions.map((a) => opt(a, a, logFilter.action)).join('') + '</select></label>' +
    '<label>對象類型<select id="lgType">' + opt('', '全部', logFilter.objectType) + data.facets.objectTypes.map((a) => opt(a, a, logFilter.objectType)).join('') + '</select></label>' +
    '<label>關鍵字<input id="lgQ" placeholder="任何欄位（含改前、改後、原因）" value="' + esc(logFilter.q) + '"></label>' +
    '</div><div class="row" style="margin-top:8px"><button type="button" class="primary" id="lgGo">查詢</button><button type="button" id="lgClear">清除條件</button>' +
    '<button type="button" id="lgCsv"' + (data.total ? '' : ' disabled') + '>匯出 CSV</button></div><div class="meta muted" id="lgMsg"></div></div>' +
    '<div class="card"><h2>符合 ' + data.total + ' 筆' + (data.total > data.rows.length ? '（顯示最新 ' + data.rows.length + ' 筆，請縮小條件或匯出）' : '') + '</h2>' +
    '<ul class="list">' + (items || '<li class="muted">沒有符合的紀錄。</li>') + '</ul></div><a class="btn" href="#/">回首頁</a>';
  const read = () => Object.assign(logFilter, {
    year: $('#lgYear').value, from: $('#lgFrom').value, to: $('#lgTo').value, who: $('#lgWho').value.trim(), key: $('#lgKey').value.trim(),
    action: $('#lgAction').value, objectType: $('#lgType').value, q: $('#lgQ').value.trim(),
  });
  const go = () => { read(); if (location.hash === '#/logs') viewLogs(view, []); else location.hash = '#/logs'; };
  $('#lgGo').onclick = go;
  $('#lgYear').onchange = go;
  ['#lgWho', '#lgKey', '#lgQ'].forEach((s) => { $(s).onkeydown = (e) => { if (e.key === 'Enter') go(); }; });
  $('#lgClear').onclick = () => { Object.assign(logFilter, { from: '', to: '', who: '', key: '', action: '', objectType: '', q: '' }); go(); };
  $('#lgCsv').onclick = async () => {
    read();
    $('#lgMsg').textContent = '匯出中…';
    try {
      const all = await api('log.query', { year: logFilter.year, filter: logFilter, export: true });
      const blob = new Blob([logCsv(all.columns, all.rows)], { type: 'text/csv;charset=utf-8' });
      const d = new Date();
      const stamp = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0') + '-' + String(d.getHours()).padStart(2, '0') + String(d.getMinutes()).padStart(2, '0');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'LOG_' + logFilter.year + '_' + stamp + '.csv';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      $('#lgMsg').textContent = '已匯出 ' + all.rows.length + ' 筆' + (all.total > all.rows.length ? '（共 ' + all.total + ' 筆，超過上限只匯出最新的）' : '') + '；改前、改後過長的已截斷，完整內容在試算表。';
    } catch (e) { $('#lgMsg').textContent = '匯出失敗：' + e.message; }
  };
}

// ---------- 系統維運（M4，Super） ----------

/** Super 首頁警示：容量達門檻、NAS 確認日太久、最近一次備份失敗或超過 35 天。 */
async function loadSystemAlerts() {
  let r;
  try { r = await api('system.alerts'); } catch (e) { return; }
  const box = $('#sysAlerts');
  if (!box) return;
  const items = [];
  if (r.capacity.level) items.push('<span class="chip ' + (r.capacity.level >= 85 ? 'bad' : 'warn') + '">雲端容量 ' + r.capacity.pct + '%</span> ' + esc(r.capacity.usedText));
  const daysSince = (d) => d ? Math.floor((Date.parse(r.today) - Date.parse(String(d).slice(0, 10))) / 86400000) : null;
  const nas = daysSince(r.nasDate);
  if (nas === null || nas > NAS_REMIND_DAYS) items.push('<span class="chip warn">NAS 待確認</span> ' + (r.nasDate ? '上次 ' + esc(r.nasDate) : '尚未確認過'));
  const b = r.lastBackup;
  if (!b || String(b.result).indexOf('成功') !== 0 || daysSince(b.time) > 35) {
    items.push('<span class="chip warn">備份</span> ' + (b ? esc(String(b.time).slice(0, 10)) + ' ' + esc(b.result) : '還沒有備份'));
  }
  if (!items.length) return;
  box.innerHTML = '<div class="card"><h2>系統提醒</h2><ul class="list">' + items.map((x) => '<li>' + x + '</li>').join('') +
    '</ul><a class="btn" href="#/system">到系統維運</a></div>';
}

async function viewSystem(view) {
  view.innerHTML = '<h1>系統維運</h1><p class="muted">載入中…</p>';
  let d;
  try { d = await api('system.status'); } catch (e) {
    view.innerHTML = '<h1>系統維運</h1><div class="card"><p>' + esc(e.message) + '</p></div><a class="btn" href="#/">回首頁</a>';
    return;
  }
  const cap = d.capacity;
  const c = d.cleanup;
  const toArchive = d.logYears.filter((y) => +y < +d.today.slice(0, 4) && d.archivedLogs.indexOf(y) === -1);
  const photoLi = (p) => '<li><div>' + esc(p.path) + '</div><div class="meta">' + esc(p.purpose) + '｜上傳 ' + esc(p.uploaded) + '</div></li>';
  const more = (shown, total) => total > shown ? '<li class="muted">…另 ' + (total - shown) + ' 張</li>' : '';
  view.innerHTML = '<h1>系統維運</h1>' +
    '<div class="card"><h2>雲端容量</h2><p><strong>' + (cap.pct === null ? '無法取得' : cap.pct + '%') + '</strong> ' + esc(cap.usedText) +
    (cap.level ? ' <span class="chip ' + (cap.level >= 85 ? 'bad' : 'warn') + '">已達 ' + cap.level + '% 警示</span>' : '') + '</p>' +
    '<p class="meta muted">警示門檻 ' + esc(d.settings.thresholds || '70,85,95') + '%（設定分頁「容量警示門檻」）。容量吃緊時先確認 NAS 同步，再清理到期照片。</p></div>' +

    '<div class="card"><h2>備份</h2><p class="meta muted">每月 1 號凌晨自動備份（資料與照片清單，不含照片；照片由 NAS 同步），保留最新 ' + BACKUP_KEEP + ' 份，更舊的移到雲端垃圾桶。</p>' +
    '<ul class="list">' + (d.backups.slice(0, 6).map((b) => '<li><div class="row spread"><strong>' + esc(b['檔名']) + '</strong><span class="chip ' +
      (String(b['結果']).indexOf('成功') === 0 ? 'ok' : 'bad') + '">' + esc(b['結果']) + '</span></div><div class="meta">' + esc(b['時間']) + '｜' + esc(b['類型']) +
      (b['資料筆數'] !== '' ? '｜資料 ' + esc(b['資料筆數']) + ' 筆、照片紀錄 ' + esc(b['照片數']) + ' 筆' : '') + '</div></li>').join('') || '<li class="muted">還沒有備份。</li>') + '</ul>' +
    '<div class="row"><button type="button" class="primary" id="syBackup">立即備份</button></div></div>' +

    '<div class="card"><h2>NAS 同步確認</h2><p>目前 NAS 確認日：<strong>' + esc(d.nasDate || '尚未確認') + '</strong></p>' +
    '<p class="meta muted">每月到 NAS 確認「資產管理系統」資料夾（照片、借用）已同步到最新後再按。系統只會清理這天以前上傳的照片。</p>' +
    '<div class="row"><button type="button" id="syNas">NAS 已同步（設為今天）</button></div></div>' +

    '<div class="card"><h2>雲端照片清理</h2>' + (c.blocked ? '<p class="muted">' + esc(c.blocked) + '</p>' :
      '<p>可清理 <strong>' + c.count + '</strong> 項：盤點照片 ' + c.inventoryTotal + '、借還照片 ' + c.loanTotal + '、簽核單 ' + c.scans.length + '</p>' +
      '<p class="meta muted">規則：建檔照片永久保留；盤點照片上傳滿一年且不是該件最近一次盤點的；借還照片與簽核單在借用單結案滿 ' + esc(d.settings.loanYears || '1') +
      ' 年。都必須早於 NAS 確認日。清理是把雲端檔移到垃圾桶（30 天內可救回），之後只剩 NAS 上的檔案。</p>' +
      (c.count ? '<details><summary>查看清單</summary><ul class="list">' + c.inventory.map(photoLi).join('') + more(c.inventory.length, c.inventoryTotal) +
        c.loan.map(photoLi).join('') + more(c.loan.length, c.loanTotal) +
        c.scans.map((x) => '<li><div>簽核單（借用單 ' + esc(x.loanId) + '）</div></li>').join('') + '</ul></details>' +
        '<div class="row" style="margin-top:8px"><button type="button" class="danger" id="syClean">清理 ' + c.count + ' 項</button></div>' : '')) + '</div>' +

    '<div class="card"><h2>個資遮蔽</h2><p class="meta muted">借用單已歸還（或已作廢）並結案滿 ' + esc(d.settings.maskYears || '2') +
    ' 年，借用人姓名、學號、手機、Email 改成「王○明、09xx-xxx-123」形式，借還紀錄保留。遮蔽後無法復原，借用人也不能再用單號＋手機查詢。</p>' +
    (d.mask.length ? '<details><summary>待遮蔽 ' + d.mask.length + ' 張</summary><ul class="list">' + d.mask.map((m) => '<li>' + esc(m.id) + ' ' + esc(m.name) +
      '<div class="meta">' + esc(m.status) + '｜結案 ' + esc(m.closed) + '</div></li>').join('') + '</ul></details>' +
      '<div class="row" style="margin-top:8px"><button type="button" class="danger" id="syMask">遮蔽 ' + d.mask.length + ' 張</button></div>' : '<p class="muted">沒有待遮蔽的借用單。</p>') + '</div>' +

    '<div class="card"><h2>LOG 封存</h2><p class="meta muted">LOG 每年一檔。每年 1 月的排程會把去年的移到「資料/LOG封存」並鎖定分頁，查詢照常。</p>' +
    '<p>有 LOG 的年份：' + (d.logYears.map((y) => esc(y) + (d.archivedLogs.indexOf(y) !== -1 ? '（已封存）' : '')).join('、') || '無') + '</p>' +
    (toArchive.length ? '<div class="row"><button type="button" id="syArchive">封存 ' + toArchive.join('、') + ' 年</button></div>' : '') + '</div>' +
    '<div class="card"><h2>交接與重建</h2><div id="hoBox"><p class="muted">載入中…</p></div></div>' +
    '<div class="card"><h2>資料重置（正式上線前）</h2><p class="meta muted">把測試期的資料全部清掉，重新匯入學校清冊、重新建檔。會清空固定資產、保管品、系所物品、照片、盤點、借用、異常案件、臨時借用、候補、續借、借用記錄表輸出；' +
    '雲端的資產照片與借用、案件檔案移到垃圾桶（30 天內可救回，NAS 上的不會刪）。保留帳號、設定、保管單位、備份紀錄與操作紀錄。執行前自動備份，備份失敗就不動。' +
    '重置後新建的系所物品 ID 接續舊號，<strong>舊貼紙要撕掉重印</strong>；各手機尚未上傳的盤點照片也請先送完或捨棄。</p>' +
    '<div class="row"><button type="button" class="danger" id="syReset">資料重置…</button></div></div>' +
    '<div class="meta muted" id="syMsg"></div><a class="btn" href="#/">回首頁</a>';
  loadHandover();

  const run = async (btn, action, payload, done) => {
    btn.disabled = true;
    $('#syMsg').textContent = '處理中…';
    try { const r = await api(action, payload); toast(done(r)); viewSystem(view); }
    catch (e) { toast(e.message, true); btn.disabled = false; $('#syMsg').textContent = ''; }
  };
  $('#syBackup').onclick = (e) => run(e.target, 'system.backup', {}, (r) => '已備份 ' + r.name + (r.removed.length ? '，移除舊備份 ' + r.removed.length + ' 份' : ''));
  $('#syNas').onclick = (e) => {
    if (!confirm('確定 NAS 上的「資產管理系統」資料夾已同步到最新？')) return;
    run(e.target, 'system.nasConfirm', {}, (r) => 'NAS 確認日設為 ' + r.nasDate);
  };
  if ($('#syClean')) $('#syClean').onclick = (e) => {
    if (!confirm('把 ' + c.count + ' 項移到雲端垃圾桶？請先確認 NAS 上有這些檔案。')) return;
    run(e.target, 'system.cleanup', { count: c.count }, (r) => '已清理照片 ' + r.photos + '、簽核單 ' + r.scans + (r.remaining ? '，還有 ' + r.remaining + ' 項請再按一次' : ''));
  };
  if ($('#syMask')) $('#syMask').onclick = (e) => {
    if (!confirm('遮蔽 ' + d.mask.length + ' 張借用單的借用人個資？這個動作無法復原。')) return;
    run(e.target, 'system.mask', { ids: d.mask.map((m) => m.id) }, (r) => '已遮蔽 ' + r.masked + ' 張' + (r.fixedRecords ? '（固定資產紀錄 ' + r.fixedRecords + ' 筆）' : ''));
  };
  if ($('#syArchive')) $('#syArchive').onclick = (e) => run(e.target, 'system.archiveLogs', {}, (r) => r.archived.length ? '已封存 ' + r.archived.join('、') + ' 年' : '沒有要封存的');
  $('#syReset').onclick = async (e) => {
    e.target.disabled = true;
    let p;
    try { p = await api('system.resetPreview'); } catch (err) { toast(err.message, true); e.target.disabled = false; return; }
    e.target.disabled = false;
    const dlg = $('#dialog');
    const form = $('#dialogForm');
    const total = p.sheets.reduce((n, x) => n + x.rows, 0);
    form.innerHTML = '<h2>資料重置</h2>' + (total ? '<p>會清除以下資料（共 ' + total + ' 筆），先自動備份：</p><ul class="list">' +
      p.sheets.map((x) => '<li class="row spread"><span>' + esc(x.book + '／' + x.sheet) + '</span><strong>' + x.rows + '</strong></li>').join('') + '</ul>' :
      '<p>資料已經是空的；按下去只會繼續把剩下的雲端檔案移到垃圾桶。</p>') +
      '<p class="meta" style="color:var(--bad)">清除後網站上看不到這些資料，只能從備份包還原。</p>' +
      '<label for="rsConfirm">輸入「' + esc(p.confirmText) + '」確認</label><input id="rsConfirm" autocomplete="off">' +
      '<div id="rsMsg" class="meta" style="margin-top:6px"></div>' +
      '<div class="row" style="margin-top:14px;justify-content:flex-end"><button value="cancel" formnovalidate>取消</button><button type="button" class="danger" id="rsGo">清除</button></div>';
    dlg.showModal();
    $('#rsGo').onclick = async (ev) => {
      if ($('#rsConfirm').value.trim() !== p.confirmText) { toast('確認文字不符', true); return; }
      ev.target.disabled = true;
      $('#rsMsg').textContent = '備份並清除中，檔案多時要幾分鐘，請不要關閉…';
      try {
        const r = await api('system.reset', { confirm: p.confirmText });
        state.assets = {};
        dlg.close();
        toast((r.backup ? '已備份 ' + r.backup + '，' : '') + '資料已清空，雲端檔案移到垃圾桶 ' + r.trashed + ' 個' + (r.more ? '；檔案還沒清完，請再按一次「資料重置」' : ''));
        viewSystem(view);
      } catch (err) { ev.target.disabled = false; $('#rsMsg').textContent = ''; toast(err.message, true); }
    };
  };
}

// ----- 交接精靈（M4-07） -----

function downloadBase64(base64, name, mime) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type: mime }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

async function loadHandover() {
  const box = $('#hoBox');
  if (!box) return;
  let h;
  try { h = await api('handover.status'); } catch (e) { box.innerHTML = '<p>' + esc(e.message) + '</p>'; return; }
  const empty = !h.blockers.length;
  const mb = (n) => (n / 1048576).toFixed(1) + ' MB';
  box.innerHTML =
    '<h3>同帳號交接（B）</h3><p class="meta muted">新舊 Super 當面交接帳號與驗證器時，下載一份最新備份交給新 Super 保存，並依交接 SOP 核對。</p>' +
    '<div class="row"><button type="button" id="hoDown"' + (h.backups.length ? '' : ' disabled') + '>下載最新備份</button></div>' +
    '<h3 style="margin-top:14px">新帳號重建（A）</h3>' +
    (empty ? '<ol class="meta"><li>照 <code>docs/重建步驟.md</code> 第 0～6 步重建空系統，並用這個帳號登入。</li>' +
      '<li>把 NAS「備份」資料夾裡最新的備份包上傳到雲端「資產管理系統/備份」，按下方「預覽」再「還原資料」。</li>' +
      '<li>把 NAS 的「照片」「借用」資料夾上傳到雲端「資產管理系統」，分別改名為「' + HANDOVER_PHOTO_SOURCE + '」「' + HANDOVER_LOAN_SOURCE + '」，再按「連結照片與簽核單」。</li>' +
      '<li>看核對報告，全部「符合」才算完成。</li></ol>' +
      '<label>備份包<select id="hoFile">' + (h.backups.map((b) => '<option value="' + esc(b.id) + '">' + esc(b.name) + '（' + mb(b.size) + '）</option>').join('') ||
        '<option value="">「備份」資料夾沒有備份包</option>') + '</select></label>' +
      '<div class="row" style="margin-top:8px"><button type="button" id="hoPreview"' + (h.backups.length ? '' : ' disabled') + '>預覽</button></div><div id="hoPrev"></div>'
      : '<p class="meta muted">這個系統已經有資料，不能還原（還原只用在全新帳號）：' + esc(h.blockers.slice(0, 5).join('、')) + (h.blockers.length > 5 ? '…' : '') + '</p>') +
    '<p class="meta">還原來源資料夾：' + HANDOVER_PHOTO_SOURCE + ' ' + (h.sources.photos ? '✔' : '✖') + '、' + HANDOVER_LOAN_SOURCE + ' ' + (h.sources.loans ? '✔' : '✖') + '</p>' +
    '<div class="row"><button type="button" id="hoRelink"' + (h.sources.photos || h.sources.loans ? '' : ' disabled') + '>連結照片與簽核單</button></div>' +
    '<div class="meta muted" id="hoMsg"></div>' +
    (h.records.length ? '<details style="margin-top:10px"><summary>交接紀錄（' + h.records.length + '）</summary><ul class="list">' + h.records.map((r) =>
      '<li><div class="row spread"><span>' + esc(r['項目']) + '</span><span class="chip ' + (String(r['核對結果']).indexOf('符合') === 0 ? 'ok' : 'bad') + '">' + esc(r['核對結果']) + '</span></div>' +
      '<div class="meta">' + esc(r['日期']) + '｜' + esc(r['新一等']) + (r['備註'] ? '｜' + esc(r['備註']) : '') + '</div></li>').join('') + '</ul></details>' : '');

  $('#hoDown').onclick = async (e) => {
    e.target.disabled = true;
    $('#hoMsg').textContent = '下載中…';
    try { const r = await api('handover.download', {}); downloadBase64(r.base64, r.name, 'application/zip'); $('#hoMsg').textContent = '已下載 ' + r.name; }
    catch (err) { $('#hoMsg').textContent = err.message; }
    e.target.disabled = false;
  };
  if ($('#hoPreview')) $('#hoPreview').onclick = async (e) => {
    const fileId = $('#hoFile').value;
    e.target.disabled = true;
    $('#hoPrev').innerHTML = '<p class="muted">讀取備份包…</p>';
    try {
      const p = await api('handover.preview', { fileId });
      const s = p.summary;
      $('#hoPrev').innerHTML = '<div class="card"><p><strong>' + esc(p.name) + '</strong>｜備份時間 ' + esc(s.time) + '｜版本 ' + esc(s.version) + '｜資料 ' + s.rows + ' 筆、照片紀錄 ' + s.photos + ' 筆</p>' +
        '<ul class="list">' + s.books.map((b) => '<li><strong>' + esc(b.name) + '</strong><div class="meta">' + b.sheets.map((x) => esc(x.title) + ' ' + x.rows).join('、') + '</div></li>').join('') + '</ul>' +
        (p.blockers.length ? '<p class="bad">系統已有資料，不能還原。</p>' :
          '<p class="meta muted">還原後，帳號名單以備份為準（你會保留為 Super）、設定以備份為準；這個帳號重建後的 LOG 接在備份 LOG 後面。</p>' +
          '<label>輸入「還原」確認<input id="hoConfirm" autocomplete="off"></label><div class="row" style="margin-top:8px"><button type="button" class="danger" id="hoRestore">還原資料</button></div>') + '</div>';
      if ($('#hoRestore')) $('#hoRestore').onclick = async (ev) => {
        ev.target.disabled = true;
        $('#hoMsg').textContent = '還原中（可能要一兩分鐘）…';
        try {
          const r = await api('handover.restore', { fileId, confirm: $('#hoConfirm').value.trim() });
          toast(r.ok ? '資料還原完成，筆數全部符合' : '資料已還原，但有分頁筆數不符，請看交接紀錄', !r.ok);
          loadHandover();
        } catch (err) { $('#hoMsg').textContent = err.message; ev.target.disabled = false; }
      };
    } catch (err) { $('#hoPrev').innerHTML = '<p>' + esc(err.message) + '</p>'; }
    e.target.disabled = false;
  };
  $('#hoRelink').onclick = async (e) => {
    e.target.disabled = true;
    let round = 0;
    try {
      for (;;) {
        round++;
        $('#hoMsg').textContent = '連結中（第 ' + round + ' 輪，每輪最多 4 分半）…';
        const r = await api('handover.relink', {});
        $('#hoMsg').textContent = '有效照片 ' + r.total + '，已連結 ' + r.linked + '，找不到 ' + r.missing.length + (r.remaining ? '，還有 ' + r.remaining + ' 張' : '') +
          '；簽核單 ' + r.scans.files + ' 個（' + r.scans.loans + ' 張借用單）';
        if (!r.remaining) { toast(r.ok ? '照片全部連結完成' : '有照片找不到，請看交接紀錄', !r.ok); break; }
      }
      loadHandover();
    } catch (err) { $('#hoMsg').textContent = err.message; e.target.disabled = false; }
  };
}

