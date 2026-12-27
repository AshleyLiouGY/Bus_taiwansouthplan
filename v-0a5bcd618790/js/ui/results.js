// 「可以搭的車」畫面：找直達路線、定時查詢、畫出列表
import { T, POLL, WALK, LOAD } from '../config.js';
import { dist } from '../geo/line.js';
import { taipeiDay, DAY_ENDS_MS } from '../engine/timetable.js';
import { goHash, trackHash } from './router.js';
import { browserTimer } from '../timer.js';
import { createPoller } from '../live/poller.js';
import { recall } from '../live/kept.js';
import { keyRefused } from '../live/refused.js';
import { bySubRoutes, byStopsAndSubRoutes } from '../tdx/client.js';
import { createRouteFiles } from './route-files.js';
import { el, header, setText } from './dom.js';
import { clockTime, routeName, waitText } from './format.js';
import { createBanner } from './banner.js';
import { listRows, listPlan, tripOf } from './rows.js';
import { arrangeChanges, asLoading, placeOf } from './change-rows.js';
import { UNDECIDED, answered, tooLong, startOver, gaveUpOn, decide, placed, allOver } from './change-choice.js';
import { findWays, worthRiding } from './find-ways.js';
import { createListView } from './list-view.js';
import { addRecent, loadRecent, saveRecent, tripEntry } from './recent.js';

export { listRows, listPlan, tripOf };

const message = (text) => el('p', { class: 'message' }, text);

// 換了一天就不一樣：過了半夜，第一段看得到早上的車；過了 dayEndsHour 點，第二段的時刻表才算新的一天
const serviceDays = (now) => `${taipeiDay(now)}|${taipeiDay(now - DAY_ENDS_MS)}`;

// 列表一種車一列：別的縣市同名的、另一個方向是另一列
export const rowOf = (entry) => `${entry.src}|${routeName(entry)}|${entry.dir}`;

// 去目的地畫面的按鈕
const goLink = (ends, words) => el('p', { class: 'wider' }, el('a', { class: 'button', href: goHash(...ends) }, words));

// 兩站當成兩個地點找，附近 WALK.placeM 公尺的站也算：有列表上沒有的車就給一個按鈕去目的地畫面。
// 列表是空的時，目的地畫面要放寬到 WALK.wideM 才有直達車、或轉一次到得了，也給一個。只看索引，不查詢。listed 是列表上的走法
function widerLink(ctx, from, to, listed) {
  const ends = [from, to].map((group) => {
    const { name, lat, lon } = ctx.catalog.stopEnd(group);
    return { kind: 'point', name, lat, lon, group: null };
  });
  const apart = dist(...ends.map((e) => [e.lat, e.lon]));
  const entries = new Map(ctx.index.routes.map((r) => [r.id, r]));
  const row = (way) => rowOf(entries.get(way.routeId));
  const shown = new Set(listed.map(row));
  const kinds = (ways) => new Set(ways.map(row).filter((key) => !shown.has(key))).size;
  const button = (m, count) => goLink(ends, `附近 ${m.toLocaleString('en-US')} 公尺內${listed.length ? '還' : ''}有 ${count} 種車`);
  const more = kinds(ctx.catalog.directBetween(...ends).filter((way) => worthRiding(way, apart)));
  if (more) return button(WALK.placeM, more);
  if (listed.length) return null;
  const { direct, changes } = findWays(ctx, ...ends);
  if (direct.length) return button(WALK.wideM, kinds(direct));
  return changes.length ? goLink(ends, '找轉一次的走法') : null;
}

// 查詢只看索引，不等路線檔：進離站依子路線查（過了上車站的紀錄也要拿到），
// 預估查上車站的站牌，限這些子路線。stops 是上車站組裡的站牌，routes 是直達的路線
export function listTargets(stops, routes) {
  const sources = new Map(); // 來源 → 子路線
  for (const { src, subUid } of routes) {
    if (!sources.has(src)) sources.set(src, new Set());
    sources.get(src).add(subUid);
  }
  return [...sources].map(([src, set]) => [src, [...set]]).flatMap(([src, subs]) => [
    { kind: 'A2', src, subs, stops: null, filter: bySubRoutes(subs) },
    { kind: 'N1', src, subs, stops, filter: byStopsAndSubRoutes(stops, subs) },
  ]);
}

export function mount(root, { from, to }, ctx) {
  const { catalog, index } = ctx;
  const groups = index.groups;
  if (!groups[from] || !groups[to]) {
    ctx.redirect('#/');
    return () => {};
  }
  const title = `${groups[from].name} 到 ${groups[to].name}`;
  const [start, end] = [from, to].map((group) => ({ kind: 'group', group }));
  root.append(header(title, ctx.wayBack.get(goHash(start, end))));
  if (from === to) {
    root.append(message('起站和訖站是同一站'));
    return () => {};
  }
  saveRecent(ctx.storage, addRecent(loadRecent(ctx.storage), tripEntry(groups, from, to), groups));
  const found = catalog.direct(from, to);
  const wider = widerLink(ctx, from, to, found);
  if (!found.length) {
    root.append(message(`這兩站之間沒有直達車，附近 ${T.nearGroupM} 公尺內的站也沒有`), ...(wider ? [wider] : []));
    return () => {};
  }
  // 用的不是選的那一站時，列上要寫去哪一站；離多遠等路線檔讀到再量
  const near = (used, chosen) => (used === chosen ? null
    : { name: groups[used].name, from: [groups[chosen].lat, groups[chosen].lon], m: null });
  const unmount = watch(root, found, ctx, { pair: `${from}-${to}`, back: `#/from/${from}/to/${to}`,
    near: (t) => ({ boardNear: near(t.fromGroup, from), alightNear: near(t.toGroup, to) }) });
  if (wider) root.append(wider);
  return unmount;
}

// 兩次查詢之間順序、收合和列不列都不動，只有文字在變。不在 order 裡的不列。回傳列出來的
export function renderResults(view, rows, order) {
  const listed = order ? rows.filter((r) => order.has(r.key))
    .sort((a, b) => order.get(a.key).at - order.get(b.key).at)
    .map((r) => ({ ...r, fold: order.get(r.key).fold })) : rows;
  view.render(listed);
  return listed;
}

// 站到站和目的地共用。found：每種走法，轉車的第一段帶著 change（change-trips.js）。
// pair：記憶的鍵；back：追蹤畫面回到哪個網址；near(way)：列上下車站的 boardNear、alightNear；list：列表的選項；
// after：接在列表下面的說明；scope：接在更新時間後面，說找了哪些車；onRows(列出來的, 全部)：每次畫完呼叫，回傳一列都沒有時要唸的字；
// onStart(remeasure)：之後走路距離變了用 remeasure(way → 新的欄位) 改；
// extra(row)：點一列時，除了那輛車還要帶給追蹤畫面的
export function watch(root, found, ctx, { pair, back, near, list = {}, after = null, scope = '',
  onRows = () => '', onStart = () => {}, extra = () => ({}) }) {
  const { client, clock, visibility, index, timer = browserTimer } = ctx;
  const { groups } = index;
  if (!ctx.memories.has(pair)) ctx.memories.set(pair, new Map());
  const memory = ctx.memories.get(pair);
  const entries = new Map(index.routes.map((r) => [r.id, r]));
  // 路線檔讀到之前，列上能寫的先寫
  const listed = found.map((t) => {
    const entry = entries.get(t.routeId);
    const { src, dir, subUid } = entry;
    return { ...t, src, subUid, name: routeName(entry), subName: entry.subName, dir, to: entry.to,
      ...near(t), state: 'waiting' };
  });

  // 轉車的第二段，各自管自己的路線檔
  const changes = [...new Set(found.map((t) => t.change).filter(Boolean))];

  const answers = new Map(); // 查詢目標 → {kind, src, records, at}
  const errors = new Map(); // 查詢目標 → 最近一次的錯誤
  const aside = new Map(); // 很久沒看之前的回答：新查詢失敗時才拿回來
  let seenAt = null; // 上一次看著列表的時間
  let resuming = false; // 很久沒看之後，還在等新的回答
  let directs = null; // 直達車由上到下 [{key, place, fold}]。和沒有轉車時一樣：收到回答、或自己的路線檔晚到時才重排
  let choice = UNDECIDED; // 列哪些轉車（change-choice.js）
  let limit = null; // 等太久的計時
  let resting = null; // 每一種今天都沒車了，不再問：記著是哪一天（serviceDays）；平常是 null
  let poller = null;
  let halted = !client.hasKey();
  if (halted) errors.set('key', { code: 'nokey' });

  // 「再試一次」：從停下的地方重新開始查
  const banner = createBanner({ retry: () => {
    halted = false;
    errors.clear();
    ask();
    refresh(false);
  } });
  // 追蹤畫面先跟列上寫的那輛車，左上角可以回到這裡
  const view = createListView({ ...list, onOpen: (row) => {
    ctx.picks.set(trackHash(row.routeId, row.fromIdx, row.toIdx), { plate: row.plate, back: { href: back, text: '回列表' }, ...extra(row) });
  } });
  const wait = el('p', { class: 'wait', hidden: true }); // 在等查詢次數
  const updated = el('p', { class: 'updated' });
  const live = el('p', { class: 'sr-only', 'aria-live': 'polite' });
  root.append(banner.root, wait, view.root, ...(after ? [after] : []), updated, live);

  const keyOf = (target) => `${target.kind}|${target.src}`;
  const records = (kind) => [...answers.values()].filter((a) => a.kind === kind).flatMap((a) => a.records);
  const dataAt = () => (answers.size ? Math.min(...[...answers.values()].map((a) => a.at)) : null);

  // 還沒有該來源的資料時不能說它狀態不明。預估查不到就寫沒有資料；
  // 進離站還沒回答也沒失敗時先等著，免得把已經過站的車列出來
  function pending(src) {
    if (!answers.has(`N1|${src}`)) return halted || errors.has(`N1|${src}`) ? 'blocked' : 'waiting';
    return !halted && !answers.has(`A2|${src}`) && !errors.has(`A2|${src}`) ? 'waiting' : null;
  }

  // 寫著讀取中的列在等哪些查詢
  const needs = () => [...new Set(listed.map((t) => t.src))].filter((src) => pending(src) === 'waiting')
    .flatMap((src) => ['N1', 'A2'].map((kind) => `${kind}|${src}`)).filter((key) => !answers.has(key));

  const files = createRouteFiles({ count: listed.length,
    load: (i) => ctx.catalog.route(listed[i].routeId).then((route) => tripOf(listed[i], route)),
    onChange: (i) => refresh(!files.failed(i) && !listed[i].change) });
  // 讀不到的路線檔再讀一次
  const readAgain = () => [files, ...changes].forEach((f) => f.retry());
  const trips = () => listed.map((t, i) => files.get(i) ?? (files.failed(i) ? { ...t, state: 'failed' } : t));

  // 一列的路線檔還在第一次讀、或來源還沒回答，整列寫讀取中
  function current() {
    const all = trips();
    const keyOfRow = (t) => `${t.src}|${t.name}|${t.dir}`;
    const unread = new Set(all.filter((t) => t.state === 'waiting').map(keyOfRow));
    return all.map((t) => {
      if (t.state === 'failed') return t;
      const state = pending(t.src) ?? (unread.has(keyOfRow(t)) ? 'waiting' : null);
      return state ? { ...t, state } : t;
    });
  }

  // 很久沒看（手機收在口袋）：之前的回答不拿來選車，和剛打開一樣重新等
  function checkGap() {
    if (visibility.hidden()) return; // 沒在看
    const now = clock.now();
    if (seenAt !== null && now - seenAt > T.giveUpSec * 1000 && !halted && answers.size) forget();
    seenAt = now;
  }

  // 之前的回答不算了，全部重新等。新查詢失敗時才拿回來
  function forget() {
    for (const [key, answer] of answers) aside.set(key, answer);
    answers.clear();
    errors.clear();
    resuming = true;
    choice = startOver(choice);
    timer.clear(limit);
    if (resting !== null) ask();
  }

  // 從頭開始查
  function ask() {
    resting = null;
    poller?.start(listPlan(new Set(targets.map((t) => t.src)).size), targets);
  }

  // 收到回答了：要再決定一次列哪些轉車，路線檔最多等 LOAD.slowMs
  function heard() {
    if (!changes.length) return;
    choice = answered(choice);
    waitForFiles();
  }

  function waitForFiles() {
    timer.clear(limit);
    limit = timer.set(() => {
      choice = tooLong(choice);
      refresh(false);
    }, LOAD.slowMs);
  }

  // 開始讀第二段。決定以後才要讀的，也只等一樣久
  function startReading(rows) {
    rows.forEach(({ change }) => change.read(() => refresh(false)));
    if (rows.length && choice.listed && !choice.due) waitForFiles();
  }

  // resort：直達車要不要重排，也唸出排第一的
  function refresh(resort) {
    // 隱藏時不畫也不讓 listRows 記任何事，回到畫面時會再畫
    if (visibility.hidden()) return;
    checkGap();
    const now = clock.now();
    // 不再問了：畫面停在那裡，換了一天再重新問
    if (resting !== null) {
      if (resting === serviceDays(now)) return;
      forget();
    }
    const rows = arrangeChanges(listRows({ trips: current(), ests: records('N1'), evts: records('A2'), memory, now }), now,
      (row) => choice.late || gaveUpOn(choice, row));

    // 很久沒看之後，全部等到之前維持原來的順序
    if (resuming && !listed.some((t) => pending(t.src) === 'waiting')) resuming = false;
    const own = rows.filter((r) => !r.change);
    if ((resort && !resuming) || !directs || own.some((r) => !directs.some((d) => d.key === r.key))) {
      directs = own.map((r) => ({ key: r.key, place: placeOf(r), fold: r.fold }));
    }
    const { state, chosen, shown: picked, asLoading: guessing, start } = decide(choice, rows);
    choice = state;
    startReading(start);
    const shown = renderResults(view, guessing ? rows.map((r) => (r.change ? asLoading(r) : r)) : rows, placed(directs, picked));
    const none = onRows(shown, rows);
    banner.show([...errors.values()], dataAt());
    setText(wait, waitText(client.waitMs?.(needs()) ?? 0));
    wait.hidden = !wait.textContent;
    setText(updated, [answers.size && `更新於 ${clockTime(dataAt())}`, scope].filter(Boolean).join('・'));
    if ((resort || chosen) && answers.size) {
      const [first] = shown;
      setText(live, first ? `${first.change ? '轉車，先搭 ' : ''}${first.name} ${first.main}` : none);
    }
    // 每一種今天都沒車了：問了也列不出來，不再問
    if (chosen && poller && !halted && !errors.size && allOver(rows, now)) {
      poller.stop();
      resting = serviceDays(now);
    }
  }

  function onData({ kind, target, records: list, now }) {
    checkGap();
    aside.delete(keyOf(target));
    answers.set(keyOf(target), { kind, src: target.src, records: list, at: now });
    ctx.kept.add({ ...target, records: list, at: now });
    errors.delete(keyOf(target));
    heard();
    refresh(true);
    readAgain();
  }

  function onError({ target, error }) {
    checkGap();
    const before = needs().length;
    errors.set(keyOf(target), error);
    if (keyRefused(error, client)) halted = true;
    // 查不到新的：舊的列回來。金鑰不能用時不會再查，全部拿回來
    for (const [key, answer] of aside) {
      if ((halted || key === keyOf(target)) && !answers.has(key)) answers.set(key, answer);
    }
    // 失敗不是答案，順序不動。還沒決定過列哪些轉車的，知道等不到了就要決定
    if (choice.listed === null && needs().length < before) heard();
    refresh(false);
    readAgain();
  }

  // 在查詢重新開始前掛上：一回到畫面就先換成讀取中
  const unwatch = visibility.onChange(() => {
    if (visibility.hidden()) return;
    // 沒在看的時候等到了時間：那時還不知道要讀哪些，重新等
    if (choice.due && choice.late) heard();
    refresh(false);
    readAgain();
  });
  // 一輪查詢，之後不重開
  const stops = [...new Set(found.map((t) => t.fromGroup))].flatMap((group) => groups[group].stops);
  const targets = listTargets(stops, listed);
  // 剛才查到的先寫出來，查詢照常從頭開始
  for (const { target, records: list, at } of recall(ctx.kept, targets, clock.now())) {
    answers.set(keyOf(target), { kind: target.kind, src: target.src, records: list, at });
  }
  if (halted || answers.size) heard();
  refresh(true);
  files.start();
  if (!halted) {
    poller = createPoller({ source: ctx.source, clock, visibility, timer: ctx.timer, onData, onError });
    ask();
  }

  const tick = setInterval(() => refresh(false), POLL.tickSec * 1000);
  // 直接改原來的物件：列的記憶也指著它們，已離站的列才會跟著改。順序照舊，下一次回答才重排
  onStart((measure) => {
    listed.forEach((t, i) => {
      for (const trip of [t, files.get(i)]) if (trip) Object.assign(trip, measure(trip));
    });
    refresh(false);
  });

  return () => {
    unwatch?.();
    [files, ...changes].forEach((f) => f.close());
    clearInterval(tick);
    timer.clear(limit);
    poller?.stop();
  };
}
