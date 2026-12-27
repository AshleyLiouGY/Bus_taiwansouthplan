// 「一條路線上的所有公車」畫面：一次看一個方向，兩個方向的資料一起查。
// 有哪些車、在哪裡由 routeView 決定，寫什麼由 route-text 決定，這裡只管什麼時候查、什麼時候畫
import { T, POLL } from '../config.js';
import { browserTimer } from '../timer.js';
import { createPoller } from '../live/poller.js';
import { replaySource } from '../live/source.js';
import { createKept, recall } from '../live/kept.js';
import { keyRefused } from '../live/refused.js';
import { bySubRoutes } from '../tdx/client.js';
import { createRouteFiles } from './route-files.js';
import { el, header, setText } from './dom.js';
import { clockTime, routeName, withWait } from './format.js';
import { createBanner } from './banner.js';
import { createMapArea } from './map-area.js';
import { createMotion } from './motion.js';
import { createRouteList } from './route-list.js';
import { pinHead } from './pinned.js';
import { createRouteCard } from './route-card.js';
import { createRouteData } from './route-data.js';
import { trackHash } from './router.js';
import { routeView, sortOut, stopView, whereIs } from './route-view.js';
import { summaryWords, chosenWords, cardWords, listWords, stopLines, directionNames, subTitle } from './route-text.js';

const targetsOf = (src, subs) => ['A2', 'A1', 'N1'].map((kind) => ({ kind, src, subs, stops: null, filter: bySubRoutes(subs) }));

const readAgain = (onclick) => [el('p', { class: 'message' }, '路線資料載入失敗'),
  el('button', { type: 'button', class: 'primary', onclick }, '重新載入')];
const reading = () => el('p', { class: 'message' }, '讀取中');

export function mount(root, { routeId, replay = null }, ctx) {
  if (replay) return openReplay(root, { routeId, replay }, ctx);
  const entry = ctx.index.routes.find((r) => r.id === routeId);
  if (!entry) {
    ctx.redirect('#/');
    return () => {};
  }
  const other = ctx.index.routes.find((r) => r.id === ctx.catalog.counterpart(routeId));
  // 去程在前，換方向時按鈕不會對調
  const pair = [entry, other].filter(Boolean).sort((a, b) => a.dir - b.dir);
  return watch(root, { pair, first: pair.indexOf(entry), titles: pair.map(routeName), load: (i) => ctx.catalog.route(pair[i].id) }, ctx);
}

// 重播的路線在重播檔裡，只有一個方向，不需要金鑰
function openReplay(root, { routeId, replay }, ctx) {
  let close = null;
  const files = createRouteFiles({ count: 1, load: () => ctx.loadReplay(replay), onChange() {
    if (files.failed(0)) {
      root.replaceChildren(header('公車'), ...readAgain(() => { root.replaceChildren(header('公車'), reading()); files.retry(); }));
      return;
    }
    const file = files.get(0);
    if (file.route.id !== routeId) {
      ctx.redirect('#/');
      return;
    }
    const source = replaySource(file, { now: ctx.clock.now });
    root.replaceChildren();
    close = watch(root, { pair: [file.route], first: 0, titles: [`重播：${file.name}`], load: () => file.route, query: `?replay=${replay}`,
      live: { source, clock: source, client: null, kept: createKept() } }, ctx);
  } });
  root.append(header('公車'), reading());
  files.start();
  return () => {
    files.close();
    close?.();
  };
}

// 開始查，回傳結束的函式。pair 是去程和返程（或只有一個），first 是先看哪一個；live 是重播用來換掉真的來源
function watch(root, { pair, first, titles, load, query = '', live: instead }, ctx) {
  const { source, kept, client, clock, visibility, timer = browserTimer } = { ...ctx, ...instead };
  const names = directionNames(pair);
  const errors = new Map(); // 查詢種類 → 最近一次的錯誤
  let shown = first; // 看著哪一個方向
  const data = createRouteData(pair, (i) => files.get(i));
  let halted = client !== null && !client.hasKey();
  if (halted) errors.set('key', { code: 'nokey' });
  let chosen = null; // 選的那輛車的車牌，使用者關掉之前都不變
  let open = null; // 打開的是第幾站
  let laid = null; // 地圖和列表畫的是哪一個路線檔
  let a2At = -Infinity; // 最後一次到站紀錄的時間
  let awaited = null; // 剛回到畫面時，還要等哪幾種查詢回答（空的是哪一種都可以）；平常是 null
  const early = []; // 等齊之前先到的回答
  let seenAt = clock.now(); // 畫面上的狀態是什麼時候的
  let since = -Infinity; // 這之前收到的回答太舊，不能用來說沒有車
  let onMap = false; // 選的那輛車畫在地圖上
  let spoken = null; // 念過的
  let retrying = false;
  let ticking = null;

  const hashOf = (i) => `#/route/${encodeURIComponent(pair[i].id)}${query}`;
  const buttons = pair.map((_, i) => el('button', { type: 'button', class: 'tab', onclick: () => turn(i) }, names[i]));
  // 「再試一次」：從停下的地方重新開始查
  const banner = createBanner({ retry: () => {
    halted = false;
    errors.clear();
    poller?.start(POLL.route, targetsOf(src, subs));
    show();
  } });
  const problem = el('div');
  const area = createMapArea({ ...ctx.map, onBus: choose, backText: () => (onMap ? '回到公車' : '看整條路線') });
  const card = createRouteCard({ onClose: () => choose(chosen) });
  const head = el('div', { class: 'route-head' }, area.root, card.root);
  const list = createRouteList({ onBus: choose, onStop: tapStop, onBoard: board,
    viewTop: () => Math.max(head.getBoundingClientRect().bottom, 0) });
  const main = el('div', { class: 'route-main' }, head, list.root);
  const top = header(titles[first]);
  const sub = el('p', { class: 'route-sub' });
  const updated = el('p', { class: 'updated', hidden: true });
  const live = el('p', { class: 'sr-only', 'aria-live': 'polite' });
  root.append(top, sub, pair.length > 1 ? el('div', { class: 'tabs directions' }, ...buttons) : el('p', { class: 'direction' }, names[0]),
    banner.root, problem, main, updated, live);
  const unpin = pinHead(head, main);

  // ---- 畫面 ----

  // 剛回到畫面，還沒等到新的回答
  const resting = () => awaited !== null;
  // 過了多久的畫面不能當成現在的
  const old = () => resting() && clock.now() - seenAt > T.staleSec * 1000;
  // 還沒有新的回答時，照離開時的樣子
  const inputs = () => ({ ...data.inputs(shown), now: resting() ? seenAt : clock.now() });
  const stateOf = (kind) => (data.has(kind, shown, since) ? 'ok' : halted || errors.has(kind) ? 'failed' : 'waiting');

  // 動畫的每一格只算車在哪裡
  const makeMotion = () => createMotion({ frames: ctx.frames, targets: () => sortOut(inputs()).list,
    draw: (buses) => area.setBuses(buses.map((b) => ({ ...b, look: old() ? 'lost' : b.look, chosen: b.plate === chosen }))) });
  let motion = makeMotion();

  function showProblem(failed) {
    const text = failed ? 'failed' : 'reading';
    if (problem.dataset.text === text) return;
    problem.dataset.text = text;
    problem.replaceChildren(...(failed ? readAgain(() => { retrying = true; files.retry(); show(); }) : [reading()]));
  }

  // 從第 idx 站上車搭到底。循環線的最後一站再搭一圈
  const endOf = ({ stops }, idx) => (idx === stops.length - 1 ? idx - 1 : null);

  function openStop(view) {
    const { stops, loop } = view.route;
    const last = open === stops.length - 1;
    const can = stops[open].board !== -1 && (!last || loop);
    const lines = old() ? ['更新中'] : stopLines(stopView(view, open), stateOf('N1'));
    return { idx: open, lines, loading: old() || stateOf('N1') === 'waiting', href: can ? `${trackHash(view.route.id, open, endOf(view.route, open))}${query}` : null };
  }

  function show() {
    // 隱藏時不畫，回到畫面時會再畫
    if (visibility.hidden()) return;
    if (!resting()) seenAt = clock.now();
    buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === shown)));
    setText(top.querySelector('h1'), titles[shown]);
    setText(sub, subTitle(pair[shown]));
    const at = data.dataAt(shown);
    banner.show([...errors.values()], at);
    setText(updated, at === null ? '' : `更新於 ${clockTime(at)}`);
    const route = files.get(shown);
    // 不能把另一個方向的地圖留在畫面上。位置留著，地圖才量得到自己多大
    main.style.visibility = route ? '' : 'hidden';
    problem.hidden = Boolean(route);
    if (!route) {
      motion.stop();
      showProblem(files.failed(shown) && !retrying);
      return;
    }
    const moved = laid !== route;
    if (moved) {
      laid = route;
      motion.stop();
      motion = makeMotion();
      area.setBuses([]);
      area.setRoute(route);
      list.setRoute(route);
    }
    const view = inputs();
    const seen = routeView(view);
    const words = withWait(summaryWords(seen, { A2: stateOf('A2'), A1: stateOf('A1'), N1: stateOf('N1') }), client,
      ['A2', 'A1'].map((kind) => `${kind}|${src}`));
    const bus = chosen && { plate: chosen, ...chosenWords(whereIs(chosen, view, seen.list), { route, elsewhere: names[1 - shown] }) };
    onMap = seen.list.some((b) => b.plate === chosen);
    // 還在等第一次回答時照樣寫讀取中
    const rest = resting() && at !== null ? { at: seenAt, old: old() } : null;
    card.render(cardWords(words, bus, rest));
    list.render({ ...listWords(seen, rest), chosen, open: open === null ? null : openStop(view) });
    motion.refresh();
    if (moved) area.follow(chosen);
    if (!resting()) speak(words, bus);
  }

  // 第一次有結果時念摘要，之後只念選的那輛車
  function speak(words, bus) {
    const topic = bus ? `${chosen} ${bus.main}` : null;
    if (topic) {
      if (topic !== spoken) setText(live, topic);
      spoken = topic;
    } else if (spoken === null && words.icon !== 'loading') {
      spoken = '';
      setText(live, `${titles[shown]} ${words.main}`);
    } else if (spoken) spoken = '';
  }

  // ---- 使用者點的 ----

  function choose(plate) {
    chosen = chosen === plate ? null : plate;
    show();
    area.follow(chosen, { asked: true });
  }

  function tapStop(idx) {
    open = open === idx ? null : idx;
    show();
  }

  // 追蹤畫面先跟那一站寫的第一輛車，左上角可以回到這裡
  function board(idx) {
    const [bus] = stopView(inputs(), idx).buses;
    const route = files.get(shown);
    ctx.picks.set(trackHash(route.id, idx, endOf(route, idx)), { plate: bus?.plate ?? null, back: { href: hashOf(shown), text: '回路線' } });
  }

  function turn(i) {
    if (i === shown) return;
    shown = i;
    open = null;
    // 重新整理、按上一頁都還是看著這個方向；不多一筆瀏覽紀錄
    history.replaceState(null, '', hashOf(i));
    show();
  }

  // ---- 查詢和時間 ----

  // 位置和進離站只到了一種時，看起來會像少了車。等齊了才換掉離開時的樣子
  function answered(kind) {
    awaited?.delete(kind);
    if (awaited?.size && !halted) return;
    awaited = null;
    early.splice(0).forEach(data.hear);
  }

  function onData({ kind, target, records, now }) {
    if (kind === 'A2') a2At = now;
    early.push({ kind, subs: target.subs, records, at: now });
    answered(kind);
    kept.add({ ...target, records, at: now });
    errors.delete(kind);
    show();
    files.retry();
  }
  function onError({ kind, error }) {
    errors.set(kind, error);
    if (keyRefused(error, client)) halted = true;
    answered(kind);
    show();
  }
  function tick() {
    ticking = timer.set(tick, POLL.tickSec * 1000);
    show();
  }
  const unwatch = visibility.onChange(() => {
    if (visibility.hidden()) motion.stop();
    else {
      const away = (clock.now() - seenAt) / 1000;
      if (away > T.giveUpSec) since = clock.now();
      // 不會再有回答、或離開時還沒有畫面時，不必等
      // 到站紀錄還在查詢間隔內：不會有查詢，直接照時間接著走
      const fresh = clock.now() - a2At < POLL.route.A2 * 1000;
      if (!fresh && !halted && pair.some((_, i) => data.dataAt(i) !== null)) awaited = new Set(away > T.staleSec ? ['A2', 'A1'] : []);
      show();
    }
  });

  const files = createRouteFiles({ count: pair.length, load, onChange(i) {
    retrying = false;
    if (files.get(i)) data.catchUp(i);
    show();
  } });
  files.start();

  const { src } = pair[0];
  const subs = [...new Set(pair.map((r) => r.subUid))];
  // 剛才查到的先用上。追蹤畫面只查過一個方向，所以一條一條問；查詢照常從頭開始
  recall(kept, subs.flatMap((one) => targetsOf(src, [one])), clock.now())
    .forEach(({ target: { kind, subs: some }, records, at }) => {
      if (kind === 'A2') a2At = at;
      data.hear({ kind, subs: some, records, at });
    });

  let poller = null;
  show();
  ticking = timer.set(tick, POLL.tickSec * 1000);
  if (!halted) {
    poller = createPoller({ source, clock, visibility, timer: ctx.timer, onData, onError });
    poller.start(POLL.route, targetsOf(src, subs));
  }

  return () => {
    unwatch?.();
    files.close();
    timer.clear(ticking);
    poller?.stop();
    motion.stop();
    unpin();
    list.close();
    area.destroy();
  };
}
