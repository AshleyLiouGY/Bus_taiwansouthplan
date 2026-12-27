// 組裝和換畫面。匯入時什麼都不做，由 index.html（或 tests/app.html）呼叫 startApp
import { LIMIT, LOAD } from './config.js';
import { createCatalog } from './data/catalog.js';
import { createChanges } from './data/changes.js';
import { createPlaces } from './data/places.js';
import { taipeiDay, weekday } from './engine/timetable.js';
import { createClock } from './tdx/clock.js';
import { browserTimer } from './timer.js';
import { el } from './ui/dom.js';
import { parseHash } from './ui/router.js';
import { createKept } from './live/kept.js';
import * as home from './ui/home.js';
import * as results from './ui/results.js';
import * as settings from './ui/settings.js';
import * as track from './ui/track.js';
import * as route from './ui/route.js';
import { mountGo } from './ui/go.js';
import { createWhere } from './ui/where.js';

const missing = { mount(root) {
  root.append(el('header', { class: 'top' }, el('h1', {}, '公車'), el('a', { class: 'button', href: '#/settings' }, '設定')),
    el('p', { class: 'message' }, '還沒有站牌資料'),
    el('p', { class: 'hint' }, '在電腦上執行 python tools/build_data.py 產生，再重新整理。'));
  return () => {};
} };

// 為什麼沒讀到。寫在畫面上，在手機上才查得出來
function reasonOf(error, unusable) {
  if (unusable) return `讀到了但這個瀏覽器打不開（${error.name}: ${error.message}）`;
  if (error?.why === 'status') return `網站回應 ${error.status}`;
  if (error?.why === 'broken') return '下載的檔案不完整';
  if (error?.why === 'stalled') {
    return error.got ? `下載到一半停住（讀到 ${(error.got / 1e6).toFixed(1)} MB）` : `等了 ${LIMIT.timeoutMs / 1000} 秒沒有回應`;
  }
  return '連不上網站';
}

// 不是沒有資料，是這次沒讀到：按鈕再讀一次，不重整頁面
const failed = (again, reason) => ({ mount(root) {
  root.append(el('header', { class: 'top' }, el('h1', {}, '公車'), el('a', { class: 'button', href: '#/settings' }, '設定')),
    el('p', { class: 'message' }, '站牌資料沒有載入，請檢查網路後再試一次。'),
    el('p', { class: 'hint' }, `原因：${reason}`),
    el('button', { type: 'button', class: 'primary', onclick: again }, '重新載入'));
  return () => {};
} });

// 找轉一次車的走法。每條路線一天幾班看今天星期幾，所以換日就重做；第一次用才做，不拖慢開啟
export function dailyChanges(ctx) {
  let made = null;
  return () => {
    const day = taipeiDay(ctx.clock.now());
    if (made?.day !== day) made = { day, changes: createChanges(ctx.index, { perDay: (route) => route.n?.[weekday(day)] ?? null }) };
    return made.changes;
  };
}

const SCREENS = { home, results, settings, track, route, go: { mount: mountGo } };

export async function startApp(root, deps) {
  const ctx = {
    client: deps.client, source: deps.source, visibility: deps.visibility, storage: deps.storage,
    loadReplay: deps.loadReplay, timer: deps.timer, saveFile: deps.saveFile, clock: createClock(), index: null, catalog: null,
    memories: new Map(), // 每組起訖的列表記憶，換畫面回來仍在
    kept: createKept(), // 最近收到的回答，換畫面時接著用
    // 下面兩個只在記憶體，回首頁就清掉，重新整理也沒有。照網址記，按幾次上一頁都還在
    picks: new Map(), // 追蹤的網址（trackHash）→ 最近一次從列表或路線點的 {plate, back: 左上角的連結 {href, text}, change: 轉車的第二段，見 next-leg.js}
    wayBack: new Map(), // 從第一段的車去看的下一段列表（goHash）→ 左上角回第一段的連結 {href, text}
    form: { tab: 'trip', from: { text: '', group: null }, to: { text: '', group: null }, route: '' },
    navigate: (hash) => { location.hash = hash; },
    // 網址不對：換掉它，按上一頁才不會又回到錯的網址
    redirect: (hash) => { location.replace(hash); },
  };
  ctx.changes = dailyChanges(ctx);
  const timer = deps.timer ?? browserTimer;
  ctx.where = createWhere({ geolocation: deps.geolocation, timer, visibility: deps.visibility });
  // 站牌資料讀到了才完成
  let ready;
  ctx.dataReady = new Promise((resolve) => { ready = resolve; });
  let unmount = null;
  let loading = true;
  let slow = false; // 讀很久了
  let problem = null; // 站牌資料沒拿到時要顯示的畫面

  function render() {
    const at = parseHash(location.hash);
    if (!at) {
      history.replaceState(null, '', '#/');
      render();
      return;
    }
    unmount?.();
    unmount = null;
    root.replaceChildren();
    window.scrollTo(0, 0);
    let screen = SCREENS[at.screen];
    if (at.screen !== 'settings' && !ctx.catalog) {
      if (loading) {
        root.append(el('p', { class: 'message' }, slow ? '讀取中。網路比較慢，請再等一下。' : '讀取中'));
        return;
      }
      screen = problem;
    }
    unmount = screen.mount(root, at.params, ctx);
  }

  // 設定頁不需要站牌資料，不重畫，免得清掉正在填的欄位
  const redraw = () => { if (parseHash(location.hash)?.screen !== 'settings') render(); };

  async function load() {
    loading = true;
    slow = false;
    redraw();
    const late = timer.set(() => { slow = true; redraw(); }, LOAD.slowMs);
    let index = null;
    let broken = null;
    try {
      index = await deps.loadIndex();
      ctx.catalog = createCatalog(index, deps.loadRoute);
      ctx.index = index;
      // 地名檔等使用者點欄位才讀
      ctx.places = createPlaces({ load: deps.loadPlaces, catalog: ctx.catalog });
      ready(index);
    } catch (error) {
      // 檔案讀到了卻不能用，是程式或資料的錯，不是沒有資料
      broken = index === null ? null : error;
      problem = index === null && error?.status === 404 ? missing : failed(load, reasonOf(error, broken !== null));
    }
    timer.clear(late);
    loading = false;
    redraw();
    if (broken) throw broken; // 留在主控台
  }

  window.addEventListener('hashchange', render);
  render();
  await load();
}
