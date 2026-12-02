/**
 * 讀取結果快取：常用的清單、單張資料整份存在 CacheService（壓縮後分段，每段 < 100KB），下次同樣的請求直接回傳。
 * 鍵含「資料版本」：任何寫入動作、每日與每月排程都會換版本，舊的快取自然用不到；
 * 直接在試算表手動改資料不會換版本，最多 RESPONSE_CACHE_TTL 秒後更新（畫面按「重新整理」會略過快取）。
 * 鍵也含操作者 Email、角色與今天日期（逾期、剩幾天等依日期計算的結果隔天會重算）。
 */

var RESPONSE_CACHE_ACTIONS = [
  'public.list', 'public.get', 'my.assets', 'admin.list', 'unit.list',
  'asset.list', 'asset.get', 'photo.list', 'fixed.records', 'managed.overview', 'selfcheck.data',
  'loan.list', 'loan.get', 'loan.reminders', 'case.list', 'inventory.batches', 'inventory.batch', 'inventory.active',
  'temp.list', 'temp.get', 'l02.data', 'l02.output', 'wait.list', 'case.get', 'clearance.data',
];
var RESPONSE_CACHE_TTL = 600;
var RESPONSE_CACHE_CHUNK = 90000;
var RESPONSE_CACHE_MAX_CHUNKS = 60;
var DATA_VERSION_KEY_ = 'dv';

function dataVersion_() {
  const cache = CacheService.getScriptCache();
  let v = cache.get(DATA_VERSION_KEY_);
  if (!v) {
    v = newDataVersion_();
    cache.put(DATA_VERSION_KEY_, v, 21600);
  }
  return v;
}

function newDataVersion_() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

/** 資料變了：之後的讀取都重新從試算表算。 */
function bumpDataVersion_() {
  try { CacheService.getScriptCache().put(DATA_VERSION_KEY_, newDataVersion_(), 21600); } catch (e) { /* 快取服務暫時失敗不影響寫入 */ }
}

function responseCacheKey_(req, actor) {
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  return 'r:' + md5Hex_([dataVersion_(), req.action, JSON.stringify(req.payload || {}), actor.role, actor.email, today, APP_VERSION].join('\n'));
}

/** 有快取就回傳，沒有就執行 compute 並存起來。req.fresh 為 true 時略過讀快取（仍會存新結果）。 */
function cachedResponse_(req, actor, compute) {
  let key;
  try {
    key = responseCacheKey_(req, actor);
    if (!req.fresh) {
      const hit = cacheGetJson_(key);
      if (hit !== null) return hit;
    }
  } catch (e) {
    return compute();
  }
  const data = compute();
  try { cachePutJson_(key, data); } catch (e) { /* 太大或快取失敗：下次重算 */ }
  return data;
}

function cachePutJson_(key, obj) {
  const gz = Utilities.gzip(Utilities.newBlob(JSON.stringify(obj), 'application/json'));
  const b64 = Utilities.base64Encode(gz.getBytes());
  const n = Math.ceil(b64.length / RESPONSE_CACHE_CHUNK);
  if (n > RESPONSE_CACHE_MAX_CHUNKS) return;
  const parts = {};
  for (let i = 0; i < n; i++) parts[key + ':' + i] = b64.slice(i * RESPONSE_CACHE_CHUNK, (i + 1) * RESPONSE_CACHE_CHUNK);
  const cache = CacheService.getScriptCache();
  cache.putAll(parts, RESPONSE_CACHE_TTL);
  cache.put(key, String(n), RESPONSE_CACHE_TTL);
}

/** 讀回快取；沒有或有段落被清掉時回傳 null。 */
function cacheGetJson_(key) {
  const cache = CacheService.getScriptCache();
  const head = cache.get(key);
  if (!head) return null;
  const n = parseInt(head, 10);
  const keys = [];
  for (let i = 0; i < n; i++) keys.push(key + ':' + i);
  const parts = cache.getAll(keys);
  let b64 = '';
  for (let i = 0; i < n; i++) {
    if (parts[keys[i]] === undefined) return null;
    b64 += parts[keys[i]];
  }
  const blob = Utilities.newBlob(Utilities.base64Decode(b64), 'application/x-gzip');
  return JSON.parse(Utilities.ungzip(blob).getDataAsString('UTF-8'));
}
