// 連線檢查頁（web/check.html）
import { CHECK, T } from './config.js';
import { createBrowserClient, byShownName, byStops } from './tdx/client.js';
import { createClock } from './tdx/clock.js';
import { toEvt, toEsts, parseTime } from './tdx/normalize.js';
import { reportStats, delayText } from './check-stats.js';
import { sampleLoop } from './check-sample.js';
import { countBuses } from './check-count.js';
import { errorText } from './ui/format.js';

const SOURCES = { Taichung: '台中市', ChanghuaCounty: '彰化縣', YunlinCounty: '雲林縣',
  Chiayi: '嘉義市', ChiayiCounty: '嘉義縣', Tainan: '台南市', InterCity: '公路客運' };

const client = createBrowserClient();
const clock = createClock();
const $ = (id) => document.getElementById(id);
const report = []; // 「複製結果」的純文字，只放查詢結果和固定的訊息

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function heading(text) {
  $('out').append(element('h3', text));
  report.push('', `## ${text}`);
}

function line(text) {
  $('out').append(element('p', text));
  report.push(text);
}

function table(headers, rows) {
  const node = document.createElement('table');
  for (const [tag, cells] of [['th', headers], ...rows.map((row) => ['td', row])]) {
    const tr = document.createElement('tr');
    tr.append(...cells.map((cell) => element(tag, cell ?? '—')));
    node.append(tr);
    report.push(cells.map((cell) => cell ?? '—').join('\t'));
  }
  const box = element('div', '');
  box.className = 'table';
  box.append(node);
  $('out').append(box);
  return box;
}

const nothingFound = (route) => `資料裡找不到「${route}」的車：可能現在沒有車，也可能名稱不對。名稱要和查路線畫面上寫的一樣`;
const setStatus = (text) => { $('status').textContent = text; };
const clockText = (t) => (t === null ? null : new Date(t).toLocaleTimeString('zh-TW', { hour12: false }));
const seconds = (value) => (value === null ? '無法計算' : `${Math.round(value)} 秒`);

const blocked = (error) => error.code === 'offline' && error.network && navigator.onLine;

function describe(error) {
  switch (error.code) {
    case 'nokey': return '尚未儲存金鑰：兩個欄位都填好再按一次';
    case 'badkey':
      if (error.worked) return errorText(error).text;
      return error.stage === 'token'
        ? 'TDX 不接受這組金鑰，已從瀏覽器清除。請確認貼的是會員中心金鑰頁面的 Client Id 和 Client Secret，'
          + '不是登入 TDX 的帳號密碼，前後也沒有漏字'
        : `金鑰可以登入，但查詢被 TDX 拒絕（HTTP ${error.status}）`;
    case 'limit': return 'TDX 回報超過查詢次數限制，暫停 60 秒';
    case 'server': return `TDX 回應異常（HTTP ${error.status}）`;
    case 'offline':
      if (!navigator.onLine) return '這台裝置目前離線';
      if (!error.network) return '連不上 TDX';
      return (error.stage === 'token'
        ? '瀏覽器擋下了登入要求（跨網域限制），還沒拿到憑證。'
        : '瀏覽器擋下了帶憑證的查詢（跨網域限制）。')
        + '裝置有連上網路，這不是離線。（少數情況是 TDX 暫時連不上，可再試一次）';
    default: return `程式錯誤：${error.name}`;
  }
}

function observe(records) {
  clock.observe(records.map((raw) => parseTime(raw.UpdateTime)));
}

async function checkConnection() {
  heading('檢查連線');
  setStatus('查詢台南 A2（名額用完時會排隊）');
  const raw = await client.get('A2', 'Tainan', null, 1);
  observe(raw);
  line(`帶憑證查詢成功：台南 A2 共 ${raw.length} 筆`);
  table(['車牌', '子路線', '方向', '站牌', '站序', '進離站', '定位時間'],
    raw.slice(0, 5).map(toEvt).filter(Boolean).map((e) => [e.plate, e.subUid, e.dir, e.stopUid, e.seq,
      e.type === 'arrive' ? '進站' : '離站', clockText(e.t)]));

  const uids = [...new Set(raw.map((r) => r.StopUID).filter(Boolean))].slice(0, 2);
  if (!uids.length) {
    line('台南 A2 沒有站牌資料，無法測 N1');
    return;
  }
  setStatus('查詢兩個站牌的 N1');
  const rawEsts = await client.get('N1', 'Tainan', byStops(uids), 2);
  observe(rawEsts);
  const ests = rawEsts.flatMap(toEsts);
  line(`用 ${uids.length} 個站牌查 N1 成功：${rawEsts.length} 筆`);
  table(['站牌', '子路線', '方向', '車牌', '預估秒數', '站牌狀態', '資料時間'],
    ests.slice(0, 20).map((e) => [e.stopUid, e.subUid, e.dir, e.plate, e.sec, e.stopStatus, clockText(e.t)]));
}

async function checkBearing() {
  heading('檢查站牌方位');
  const rows = [];
  try {
    for (const src of ['Tainan', 'Chiayi', 'ChiayiCounty']) {
      setStatus(`查詢 ${SOURCES[src]} 站牌`);
      const stations = await client.get('Station', src, null, 4,
        { select: 'StationUID,Bearing', timeoutMs: CHECK.timeoutMs });
      const withBearing = stations.filter((s) => s.Bearing).length;
      const ratio = stations.length ? `${Math.round((withBearing / stations.length) * 100)}%` : null;
      rows.push([SOURCES[src], stations.length, withBearing, ratio]);
    }
  } finally {
    // 中途失敗也列出已經查到的
    if (rows.length) table(['地區', '站位數', '有方位', '比例'], rows);
  }
}

const measureNote = () => `延遲只計算量測開始後新出現的紀錄（收到時間減定位時間），`
  + `含最多一個查詢間隔（${CHECK.everySec} 秒）的等待；遇到排隊或查詢失敗時會更久。`;

// 目前進行中的量測；stop() 讓等待中的查詢和暫停立刻結束
let stopper = null;

function createStopper() {
  let release;
  const promise = new Promise((resolve) => { release = resolve; });
  const self = {
    stopped: false,
    stop() { self.stopped = true; release(); },
    // 停止時回傳 undefined
    race(work) {
      work.catch(() => {});
      return Promise.race([work, promise]);
    },
  };
  return self;
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// got 記下回來了幾筆紀錄
function sample(kind, src, filter, run, result, got) {
  return sampleLoop({ kind, samples: CHECK.samples, everySec: CHECK.everySec, run, result, sleep,
    get: () => client.get(kind, src, filter, 3),
    onStart: (i) => setStatus(`${kind} 第 ${i}/${CHECK.samples} 次`),
    onRaw: (raw) => { got.records += raw.length; observe(raw); },
    onFailure: (i, error) => line(`${kind} 第 ${i} 次失敗：${describe(error)}`),
    // 金鑰問題、程式錯誤，或第一次就被擋下：再試也一樣
    isFatal: (error) => ['nokey', 'badkey'].includes(error.code) || (blocked(error) && !result.ok) || !error.code,
  });
}

function showStats(kind, { ok, failed, samples }) {
  const offset = clock.offByMs();
  const stats = reportStats(samples.map((s) => ({ ...s, at: s.at - offset })),
    { maxAgeSec: T.finishedSec, minSightings: CHECK.minSightings });
  line(`${kind}：回報間隔中位數 ${seconds(stats.interval)}，新紀錄延遲中位數 ${delayText(stats)}`
    + `（新紀錄 ${stats.sightings} 筆），${stats.buses.length} 輛車（查詢成功 ${ok} 次、失敗 ${failed} 次；`
    + `略過超過 ${T.finishedSec / 60} 分鐘的舊紀錄 ${stats.skipped} 筆）`);
  if (stats.buses.length) {
    table(['車牌', '回報間隔', '新紀錄延遲'],
      stats.buses.map((b) => [b.plate, seconds(b.interval), seconds(b.delay)]));
  }
}

async function measure() {
  const src = $('source').value;
  const route = $('route').value.trim();
  if (!route) {
    return '請填路線名稱';
  }
  heading(`量回報間隔：${SOURCES[src]} ${route}`);
  line(measureNote());
  const run = createStopper();
  stopper = run;
  $('stop').disabled = false;
  const results = { A1: { ok: 0, failed: 0, samples: [] }, A2: { ok: 0, failed: 0, samples: [] } };
  const got = { records: 0 };
  try {
    for (const kind of ['A1', 'A2']) {
      await sample(kind, src, byShownName(route), run, results[kind], got);
    }
  } finally {
    // 停止或中途失敗時，保留已經收到的部分
    if (run.stopped) line('已停止，以下是部分結果');
    for (const [kind, result] of Object.entries(results)) {
      if (result.ok || result.failed) showStats(kind, result);
    }
    if (!got.records && (results.A1.ok || results.A2.ok)) line(nothingFound(route));
    const off = Math.round(clock.offByMs() / 1000);
    line(off ? `這台裝置的時間約${off > 0 ? '快' : '慢'} ${Math.abs(off)} 秒，以上已校正` : '裝置時間不需校正');
    $('stop').disabled = true;
    stopper = null;
  }
}

// 兩種回答各查一次
async function countCars() {
  const src = $('source').value;
  const route = $('route').value.trim();
  if (!route) return '請填路線名稱';
  heading(`數一數車：${SOURCES[src]} ${route}`);
  const raw = {};
  for (const kind of ['A1', 'A2']) {
    setStatus(`查詢 ${kind}（名額用完時會排隊）`);
    raw[kind] = await client.get(kind, src, byShownName(route), 1);
    observe(raw[kind]);
  }
  const now = clock.now();
  const rows = countBuses(raw, { now, finishedSec: T.finishedSec });
  if (!rows.length) {
    // 名稱打錯和真的沒有車分不出來，不能寫成 0 輛
    line(nothingFound(route));
    return;
  }
  line(`查詢時間 ${clockText(now)}`);
  table(['子路線', '方向', '資料裡的車', '已收班', `超過 ${T.finishedSec / 60} 分鐘沒有回報`, '應該看到的車數'],
    rows.map((r) => [r.name, r.dir, r.total, r.finished, r.silent, r.expected])).classList.add('wrap');
}

function showKeyState() {
  $('key-state').textContent = client.hasKey() ? '金鑰已儲存在這個瀏覽器' : '尚未儲存金鑰';
}

// 欄位有填就先存起來，並清空欄位
function saveKey() {
  const id = $('key-id').value.trim();
  const secret = $('key-secret').value.trim();
  if (!id && !secret) return true;
  if (!id || !secret) {
    setStatus('金鑰的兩個欄位都要填');
    return false;
  }
  client.setKey(id, secret);
  $('key-id').value = '';
  $('key-secret').value = '';
  showKeyState();
  return true;
}

const actions = { connect: checkConnection, bearing: checkBearing, measure, count: countCars };

let lastAction = null; // 「再試一次」要重做的

async function runAction(action) {
  lastAction = action;
  $('refused').hidden = true;
  if (!saveKey()) return;
  if (!client.hasKey()) {
    setStatus(describe({ code: 'nokey' }));
    return;
  }
  const buttons = Object.keys(actions).map($);
  for (const button of buttons) button.disabled = true;
  setStatus('');
  try {
    // 動作回傳文字表示沒有執行，顯示原因
    setStatus((await action()) ?? '完成');
  } catch (error) {
    line(describe(error));
    setStatus(describe(error));
    // 填錯的可能是登入密碼，不留在瀏覽器裡；登入成功過的金鑰留著
    if (error.worked) $('refused').hidden = false;
    else if (error.code === 'badkey' && error.stage === 'token') {
      client.clearKey();
      showKeyState();
    }
  } finally {
    for (const button of buttons) button.disabled = false;
  }
}

async function copyResults() {
  const text = ['公車連線檢查', new Date().toLocaleString('zh-TW'),
    `本月查詢 ${client.usage().calls} 次`, ...report].join('\n');
  try {
    await navigator.clipboard.writeText(text);
    setStatus('已複製結果');
  } catch {
    // 非 HTTPS 的網頁不能寫剪貼簿，改成讓使用者自己複製
    $('copy-box').hidden = false;
    $('copy-box').value = text;
    $('copy-box').select();
    setStatus('無法自動複製，請複製下面選取的文字');
  }
}

for (const [value, label] of Object.entries(SOURCES)) {
  const option = element('option', label);
  option.value = value;
  $('source').append(option);
}
$('source').value = CHECK.source;
$('route').value = CHECK.route;
$('measure-note').textContent = `量回報間隔：A1、A2 各查 ${CHECK.samples} 次，每次間隔 ${CHECK.everySec} 秒，`
  + `約需 ${Math.round(((2 * CHECK.samples - 1) * CHECK.everySec) / 60)} 分鐘。${measureNote()}`;
for (const [id, action] of Object.entries(actions)) $(id).addEventListener('click', () => runAction(action));
$('stop').addEventListener('click', () => stopper?.stop());
$('copy').addEventListener('click', copyResults);
$('retry').addEventListener('click', () => runAction(lastAction));
$('rekey').addEventListener('click', () => $('key-id').focus());
$('clear').addEventListener('click', () => {
  stopper?.stop();
  client.clearKey();
  $('key-id').value = '';
  $('key-secret').value = '';
  $('refused').hidden = true;
  showKeyState();
  setStatus('金鑰已清除');
});
showKeyState();
