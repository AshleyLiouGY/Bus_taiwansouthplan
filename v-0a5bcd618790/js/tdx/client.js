// TDX 登入與查詢。金鑰只放在 storage，不寫進網址、紀錄或錯誤訊息
import { LIMIT, TDX } from '../config.js';
import { createQueue } from './queue.js';

const KEY = 'bus.tdx.key';
const USAGE = 'bus.tdx.usage';
const STARTS = 'bus.tdx.starts';
const WORKED = 'bus.tdx.worked'; // 現在這組金鑰登入成功過。只是記號，不放金鑰
const TOKEN_PRIORITY = -Infinity; // 沒有憑證什麼都查不了，排最前面

const MESSAGES = { nokey: '尚未設定金鑰', badkey: '金鑰錯誤或已失效', limit: '超過查詢次數限制',
  offline: '連不上 TDX', server: 'TDX 回應異常' };

export class TdxError extends Error {
  // network：瀏覽器直接擋下或連不上（fetch 丟出 TypeError）；stage：'token' 或 'data'
  // worked：被拒絕的是登入成功過的金鑰
  constructor(code, { stage = null, status = null, network = false, worked = false } = {}) {
    super(MESSAGES[code]);
    this.name = 'TdxError';
    Object.assign(this, { code, stage, status, network }, worked && { worked });
  }
}

const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
export const byRoute = (uid) => `RouteUID eq ${quote(uid)}`;
export const byStops = (uids) => uids.map((uid) => `StopUID eq ${quote(uid)}`).join(' or ');
export const bySubRoutes = (uids) => uids.map((uid) => `SubRouteUID eq ${quote(uid)}`).join(' or ');
// 有上限的站牌查詢：只要這些子路線的
export const byStopsAndSubRoutes = (stops, subs) => `(${byStops(stops)}) and (${bySubRoutes(subs)})`;
export const byRouteName = (name) => `RouteName/Zh_tw eq ${quote(name)}`;
// 查路線畫面上寫的名稱：有的是路線名，有的是子路線名（6188A 在 TDX 是路線 6188 的子路線）
export const byShownName = (name) => `${byRouteName(name)} or SubRouteName/Zh_tw eq ${quote(name)}`;

function readJson(storage, key) {
  try {
    return JSON.parse(storage.getItem(key));
  } catch {
    return null;
  }
}

export function storageHistory(storage) {
  return {
    load: () => {
      const saved = readJson(storage, STARTS);
      return Array.isArray(saved) ? saved : [];
    },
    save: (starts) => {
      try {
        storage.setItem(STARTS, JSON.stringify(starts));
      } catch { /* 存不進去時只是重新載入後忘記次數 */ }
    },
  };
}

function buildUrl(kind, src, filter, select) {
  const area = src === 'InterCity' ? src : `City/${encodeURIComponent(src)}`;
  let url = `${TDX.base}${TDX.endpoints[kind]}/${area}?$format=JSON`;
  if (filter) url += `&$filter=${encodeURIComponent(filter)}`;
  if (select) url += `&$select=${encodeURIComponent(select)}`;
  return url;
}

export function createClient({ fetch, queue, storage, now = Date.now,
  setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (id) => clearTimeout(id) }) {
  let session = null; // {token: Promise<string>, expiresAt}

  function readKey() {
    const key = readJson(storage, KEY);
    return key?.id && key?.secret ? key : null;
  }

  function usage() {
    const date = new Date(now());
    const month = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    const saved = readJson(storage, USAGE);
    return { month, calls: saved?.month === month ? Number(saved.calls) || 0 : 0 };
  }

  function countCall() {
    const { month, calls } = usage();
    try {
      storage.setItem(USAGE, JSON.stringify({ month, calls: calls + 1 }));
    } catch { /* 只影響次數顯示 */ }
  }

  // 送出並讀完回應。內容讀不出來記在 bad
  async function exchange(stage, url, init) {
    let response;
    try {
      response = await fetch(url, init);
    } catch (error) {
      // 原始錯誤可能帶有要求內容，不往外傳
      throw new TdxError('offline', { stage, network: error?.name === 'TypeError' });
    }
    if (response.status === 429) {
      queue.pauseFor(LIMIT.windowMs);
      throw new TdxError('limit', { stage, status: 429 });
    }
    const result = { status: response.status, ok: response.ok, body: null, bad: false };
    if (!response.ok) return result;
    try {
      result.body = await response.json();
    } catch {
      result.bad = true;
    }
    return result;
  }

  // 排隊送出一次查詢。request(key) 在輪到時才組出網址和內容。
  // 期限從送出算起（不含排隊），超過就中止
  function send(stage, priority, request, timeoutMs = LIMIT.timeoutMs, wanted = undefined, label = stage) {
    return queue.add(async () => {
      const key = readKey();
      if (!key) throw new TdxError('nokey');
      const [url, init] = request(key);
      countCall();
      const abort = new AbortController();
      let timer = null;
      const late = new Promise((_, reject) => {
        timer = setTimer(() => {
          reject(new TdxError('offline', { stage }));
          abort.abort();
        }, timeoutMs);
      });
      try {
        return await Promise.race([exchange(stage, url, { ...init, signal: abort.signal }), late]);
      } finally {
        clearTimer(timer);
      }
    }, priority, wanted, label);
  }

  function readBody({ ok, status, body, bad }, stage) {
    if (!ok || bad) throw new TdxError('server', { stage, status });
    return body;
  }

  async function login(own) {
    const sentAt = now();
    let used = null; // 這次登入用的金鑰
    const response = await send('token', TOKEN_PRIORITY, (key) => {
      used = key;
      return [TDX.token, {
        method: 'POST',
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: key.id, client_secret: key.secret }),
      }];
    });
    // 等回答時金鑰可能換過了：記號只說現在這一組
    const same = () => { const key = readKey(); return key?.id === used.id && key?.secret === used.secret; };
    if ([400, 401, 403].includes(response.status)) {
      const worked = same() && storage.getItem(WORKED) !== null;
      throw new TdxError('badkey', { stage: 'token', status: response.status, worked });
    }
    const body = readBody(response, 'token');
    if (!body?.access_token) throw new TdxError('server', { stage: 'token', status: response.status });
    if (same()) {
      try {
        storage.setItem(WORKED, '1');
      } catch { /* 存不進去時，之後被拒絕照第一次填的處理 */ }
    }
    own.expiresAt = sentAt + Number(body.expires_in) * 1000;
    return body.access_token;
  }

  // 同時進來的查詢共用同一個登入要求
  function currentSession() {
    if (session && !(now() >= session.expiresAt)) return session;
    const own = { expiresAt: Infinity };
    own.token = login(own);
    own.token.catch(() => { if (session === own) session = null; });
    session = own;
    return own;
  }

  async function get(kind, src, filter, priority = 9, { select, timeoutMs, wanted } = {}) {
    if (!readKey()) throw new TdxError('nokey');
    const url = buildUrl(kind, src, filter, select);
    for (let attempt = 0; attempt < 2; attempt++) {
      const used = currentSession();
      const token = await used.token;
      // 登入大家共用，不丟掉；只有查資料可以不送
      const response = await send('data', priority, () => [url, { headers: { Authorization: `Bearer ${token}` } }],
        timeoutMs, wanted, `${kind}|${src}`);
      if (response.status === 401) {
        if (session === used) session = null;
        continue;
      }
      const body = readBody(response, 'data');
      if (!Array.isArray(body)) throw new TdxError('server', { stage: 'data', status: response.status });
      return body;
    }
    // 剛剛登入成功過：金鑰留著，給「再試一次」
    throw new TdxError('badkey', { stage: 'data', status: 401, worked: true });
  }

  return {
    hasKey: () => readKey() !== null,
    setKey(id, secret) {
      const key = { id: id.trim(), secret: secret.trim() };
      // 同一組再填一次（例如 TDX 暫時有問題時），用過的記號要留著
      const old = readKey();
      if (old?.id !== key.id || old?.secret !== key.secret) storage.removeItem(WORKED);
      storage.setItem(KEY, JSON.stringify(key));
      session = null;
    },
    clearKey() {
      storage.removeItem(KEY);
      storage.removeItem(WORKED);
      session = null;
    },
    get,
    usage,
    // needs：在等哪些資料，像 'A2|Tainan'。登入還在排時，後面的都還沒開始排
    waitMs: (needs) => (needs.length ? queue.waitMs(['token', ...needs]) : 0),
  };
}

// 網頁用的組裝：瀏覽器的 fetch、localStorage，以及重新載入後仍有效的排隊限制
export function createBrowserClient() {
  const queue = createQueue({ limit: LIMIT.calls, windowMs: LIMIT.windowMs, history: storageHistory(localStorage) });
  return createClient({ fetch: (url, init) => window.fetch(url, init), queue, storage: localStorage });
}
