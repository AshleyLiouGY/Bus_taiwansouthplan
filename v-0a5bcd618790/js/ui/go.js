// 目的地的結果畫面：兩端是我的位置、站組或地點。列表和站到站用同一套（results.js）
import { WALK, PLACES, LIMIT } from '../config.js';
import { dist } from '../geo/line.js';
import { walkSec } from '../engine/arrive.js';
import { el, header, setText } from './dom.js';
import { clockTime, noChangeText } from './format.js';
import { goHash } from './router.js';
import { findWays } from './find-ways.js';
import { changeTrips } from './change-trips.js';
import { nextLegOf } from './next-leg.js';
import { listTargets, watch, rowOf } from './results.js';
import { addRecent, loadRecent, saveRecent, goEntry } from './recent.js';

const ME = '我的位置';
// 沒找到、或搭公車很久時，才知道別種車可能更快
const ONLY_BUS = '只找公車，沒有算火車和捷運';
const message = (text) => el('p', { class: 'message' }, text);
const note = (text) => el('p', { class: 'note' }, text);
const thousands = (n) => n.toLocaleString('en-US');

// 從頭拿到第一個放不下的為止
function takeWhile(list, fits) {
  const end = list.findIndex((item) => !fits(item));
  return end === -1 ? list : list.slice(0, end);
}

// 伺服器不收太長的網址：直達車照走路少的順序拿，再拿轉車（changes，每種是第一段的幾條支線），拿到上限就停。
// 一種轉車的支線要嘛全拿、要嘛都不拿。left 是因此整個沒列出的直達路線有幾個
export function capWays(found, index, changes = []) {
  const entries = new Map(index.routes.map((r) => [r.id, r]));
  const listed = [];
  const stops = new Set();
  function take(ways) {
    const routes = [...listed, ...ways.map((way) => entries.get(way.routeId))];
    const added = ways.flatMap((way) => index.groups[way.fromGroup].stops);
    const tooLong = () => listTargets([...new Set([...stops, ...added])], routes)
      .some((t) => encodeURIComponent(t.filter).length > LIMIT.filterChars);
    // 第一種一定列
    if (listed.length && (routes.length > PLACES.mostWays || tooLong())) return false;
    listed.push(...routes.slice(listed.length));
    added.forEach((uid) => stops.add(uid));
    return true;
  }
  const ways = takeWhile(found, (way) => take([way]));
  const shown = new Set(listed.map(rowOf));
  const cut = found.slice(ways.length).map((way) => rowOf(entries.get(way.routeId)));
  return { ways, left: new Set(cut.filter((row) => !shown.has(row))).size,
    changes: ways.length < found.length ? [] : takeWhile(changes, take) };
}

const nameOf = (end, groups) => (end.kind === 'me' ? ME : end.kind === 'group' ? groups[end.group].name : end.name);

export function mountGo(root, { from, to }, ctx) {
  const { groups } = ctx.index;
  if ([from, to].some((e) => e.kind === 'group' && !groups[e.group])) {
    ctx.redirect('#/');
    return () => {};
  }
  // 兩端都是選的站，就是原本的站到站
  if (from.kind === 'group' && to.kind === 'group') {
    ctx.redirect(`#/from/${from.group}/to/${to.group}`);
    return () => {};
  }
  const body = el('div');
  const address = goHash(from, to);
  root.append(header(`${nameOf(from, groups)} 到 ${nameOf(to, groups)}`, ctx.wayBack.get(address)), body);
  let close = null;
  let left = false; // 離開畫面了：晚到的位置不算

  // 「重新找」也走這裡：照目前的位置重來一次
  const show = (position) => {
    close?.();
    body.replaceChildren();
    close = showWays(body, { from, to }, position, ctx, () => show(ctx.where.newest() ?? position));
  };

  // 失敗時不自己再問，按了才問。回傳畫面上的第一個節點，認得出是不是同一個失敗畫面
  function failed(why) {
    const what = from.kind === 'me' ? '起點' : '目的地';
    const lost = why === 'denied' ? '沒有拿到你的位置' : '找不到你的位置';
    // 黃色的是比較可能成功的那個：拒絕過的再問多半還是拒絕
    const denied = why === 'denied';
    body.replaceChildren(message(`${lost}，請自己輸入${what}`), el('div', { class: 'actions' },
      el('a', { class: denied ? 'button primary' : 'button', href: '#/' }, '自己輸入'),
      el('button', { type: 'button', class: denied ? '' : 'primary', onclick: locate }, '再試一次')));
    return body.firstChild;
  }

  function locate() {
    body.replaceChildren(message('正在找你的位置'));
    ctx.where.ask().then((position) => { if (!left) show(position); }, (error) => {
      if (left) return;
      const shown = failed(error.why);
      // 詢問視窗開著也在計時：之後才回答的，人還停在這個失敗畫面就照辦
      const same = () => !left && body.firstChild === shown;
      error.later?.then((position) => { if (same()) show(position); }, (late) => { if (same()) failed(late.why); });
    });
  }

  const needed = from.kind === 'me' || to.kind === 'me';
  // 回到剛離開的同一個畫面（從追蹤回列表）：手上的位置放多久都用，列表不丟掉，也不自己問
  const back = ctx.leftGo === address;
  // 剛問過的直接用，不用再等
  const known = needed ? ctx.where.last() ?? (back ? ctx.where.newest() : null) : null;
  // 剛才拿不到、手上也沒有新的：不自己再問，按「再試一次」才問
  const trouble = needed && !known ? ctx.where.trouble() : null;
  if (trouble) failed(trouble);
  else if (needed && !known) locate();
  else show(known);

  return () => {
    left = true;
    ctx.leftGo = address; // 只記在記憶體，首頁會清掉
    close?.();
  };
}

// 找不到直達車：先看是不是某一端附近根本沒有站
function whyNone(ends, groups, catalog) {
  const far = ends.filter((end) => end.group === null).flatMap((end) => {
    const nearest = catalog.nearest(end);
    if (!nearest || nearest.m >= PLACES.farM) return [`${end.name}附近還沒有公車資料`];
    if (nearest.m <= WALK.wideM) return [];
    return [`離${end.name}最近的站是「${groups[nearest.group].name}」，約 ${(nearest.m / 1000).toFixed(1)} 公里`];
  });
  return [...(far.length ? far.map(message) : [message('這兩個地方之間沒有直達車'), note('直達和轉一次的走法都找不到')]), note(ONLY_BUS)];
}

// 兩端的位置都知道了：上面的說明，下面的車。有我的位置時跟著人走。回傳結束的函式
function showWays(body, params, position, ctx, again) {
  const { catalog, index } = ctx;
  const { groups } = index;
  const endOf = (end) => {
    if (end.kind === 'group') return catalog.stopEnd(end.group);
    const spot = end.kind === 'me' ? position : end;
    return { name: nameOf(end, groups), lat: spot.lat, lon: spot.lon, group: null };
  };
  const [from, to] = [endOf(params.from), endOf(params.to)];
  const apart = dist([from.lat, from.lon], [to.lat, to.lon]);
  const walkNote = note('');
  let onFoot = false; // 搭車省不了多少時，多遠都寫走路幾分
  const sayWalk = (m) => setText(walkNote, m > WALK.sameM && (onFoot || m <= WALK.footOnlyM)
    ? `走路約 ${Math.max(Math.round(walkSec(m) / 60), 1)} 分` : '');
  const vague = note('');
  const sayVague = ({ accuracyM }) => setText(vague, accuracyM > WALK.vagueM
    ? `位置不太準（誤差約 ${Math.round(accuracyM / 10) * 10} 公尺）` : '');
  const goneNote = note('');
  const gone = el('div', { class: 'away', hidden: true }, goneNote,
    el('button', { type: 'button', onclick: again }, '重新找'));
  const stale = el('div', { class: 'away stale', hidden: true });
  body.append(walkNote, vague, gone, stale);
  sayWalk(apart);
  sayVague(position ?? { accuracyM: 0 });

  // 藏了很久又不能自己問：說位置是幾點的，按了才問。被拒絕只說走路時間可能不準
  function sayStale(state) {
    stale.hidden = !state;
    if (!state) return;
    if (state.refused) {
      stale.replaceChildren(note('沒有拿到你的位置，走路時間可能不準'));
      return;
    }
    // 拒絕由 where 再通知一次；其他失敗時按鈕留著可以再按
    stale.replaceChildren(note(`你的位置是 ${clockTime(state.at)} 的`),
      el('button', { type: 'button', onclick: () => state.update().catch(() => {}) }, '更新位置'));
  }

  let remeasure = null;
  const cars = listWays(body, params, from, to, apart, ctx, {
    onStart: (fn) => { remeasure = fn; },
    onFoot: () => { onFoot = true; sayWalk(apart); },
  });
  if (!position) return cars;
  if (ctx.where.refused()) sayStale({ refused: true });

  // 列出的車和查詢不變，只有走路的部分跟著人改
  const [walk, group] = params.from.kind === 'me' ? ['walkFrom', 'fromGroup'] : ['walkTo', 'toGroup'];
  // 到我的位置時，轉車下車後走的是第二段的路：算在第一段的話，幾點到轉乘站就錯了
  const follows = (way) => !(way.change && walk === 'walkTo');
  const origin = [position.lat, position.lon];
  const other = params.from.kind === 'me' ? [to.lat, to.lon] : [from.lat, from.lon];
  let used = origin;
  const unfollow = ctx.where.follow((spot, usable) => {
    const here = [spot.lat, spot.lon];
    sayVague(spot);
    if (!usable) return;
    gone.hidden = dist(origin, here) < WALK.awayM;
    // 找車時用的位置不準、現在準多了：差很遠多半不是人走過去的
    const sharper = position.accuracyM > WALK.vagueM && spot.accuracyM < position.accuracyM;
    if (!gone.hidden) setText(goneNote, sharper ? '位置變準了，和剛才差很多' : '你已經離開原本的位置');
    if (dist(used, here) < WALK.stepM) return;
    used = here;
    sayWalk(dist(here, other));
    remeasure?.((way) => (follows(way) ? { [walk]: dist(here, [groups[way[group]].lat, groups[way[group]].lon]) } : {}));
  }, sayStale);
  return () => {
    unfollow();
    cars?.();
  };
}

// 這種走法是不是放寬範圍才找得到的：上車或下車要走超過平常找站的距離
const beyondUsual = (way) => way.first.walkFrom > WALK.placeM
  || way.seconds.every((second) => second.walkTo > WALK.placeM);

// 沒有直達車時列表上面的字，只找了公車也寫在這裡。轉車一種都列不出來時說明原因，不留空白。回傳給 watch 的 onRows
function noDirect(body, changes) {
  const widened = changes.every(beyondUsual) ? `（放寬到 ${thousands(WALK.wideM)} 公尺）` : '';
  const head = note('');
  const none = message('');
  body.append(head, note(ONLY_BUS), none);
  return (shown, rows) => {
    const why = shown.length ? '' : noChangeText(rows.some((r) => r.gone || r.byTimetable));
    setText(head, why ? '沒有直達車' : `沒有直達車，下面是轉一次的走法${widened}`);
    setText(none, why);
    return why;
  };
}

// 找直達車和轉一次的走法並列出來；沒有車時說明原因，回傳 null
function listWays(body, params, from, to, apart, ctx, { onStart, onFoot }) {
  const { catalog, index } = ctx;
  const { groups } = index;
  if (apart <= WALK.sameM) {
    body.append(message('起點和目的地是同一個地方'));
    return null;
  }
  // 紀錄裡我的位置只有代號
  saveRecent(ctx.storage, addRecent(loadRecent(ctx.storage), goEntry(groups, params.from, params.to), groups));

  // 要走的路和直接走過去差不多的車不列。只在找車時看，跟著走時列不變
  const { direct, changes, tooFar, wide } = findWays(ctx, from, to);
  if (!direct.length && !changes.length) {
    if (tooFar) onFoot();
    body.append(...(tooFar ? [message('搭公車要走的路，和直接走過去差不多')] : whyNone([from, to], groups, catalog)));
    return null;
  }
  if (wide) {
    // 近的站其實有車、只是要走太多時，不能說沒有直達車
    const why = tooFar ? '附近的站沒有合適的直達車' : `${thousands(WALK.placeM)} 公尺內沒有直達車`;
    body.append(note(`${why}，放寬到 ${thousands(WALK.wideM)} 公尺`));
  }

  const { ways: listed, left, changes: legs } = capWays(direct, index, changeTrips(changes, ctx));
  const ways = [...listed, ...legs.flat()];
  const address = goHash(params.from, params.to);
  // 按過「還有 N 種」的，從追蹤畫面回來仍全部列出
  const allKey = `all|${address}`;
  // 我的位置換了上車站可能不同，之前記著的車不能沿用：鍵要看每一種走法在哪一站上車
  const boards = ways.map((w) => `${w.routeId}:${w.fromIdx}`).sort();
  return watch(body, ways, ctx, {
    onStart,
    ...(!direct.length && { onRows: noDirect(body, changes) }),
    pair: `${address}|${boards.join()}`,
    back: address,
    extra: (row) => (row.change ? { change: nextLegOf(row, params.to, ctx.clock.now()) } : {}),
    // 下車站的名稱要等路線檔讀到，先寫站組的
    near: (way) => ({ boardNear: null, alightNear: { name: groups[way.toGroup].name,
      from: [groups[way.toGroup].lat, groups[way.toGroup].lon], m: null } }),
    list: { trip: true, most: PLACES.showWays, all: ctx.memories.has(allKey), onAll: () => ctx.memories.set(allKey, true) },
    after: left ? el('p', { class: 'hint cut' }, `另外 ${left} 種走法要走比較遠，沒有列出`) : null,
    scope: direct.length ? ONLY_BUS : '', // 沒有直達車時寫在上面
  });
}
