// 一條路線一個方向上的車（設計 4.6）：畫哪些、算幾輛、各站還要多久。不碰畫面，現在時間由呼叫端傳入。
// 原則：資料裡這個方向還沒收班的車，不是在 list 就是在 lostCount 或 offCount，不會不見
import { T } from '../config.js';
import { estimate, currentStop, stopsLeft } from '../engine/tracks.js';
import { routeStatus, etaNow } from '../engine/status.js';
import { sameStop, shortest } from '../engine/place.js';
import { lineAt } from '../engine/timetable.js';
import { sameRoute, unclear } from './rows.js';
import { passedStops, passOf, isOver } from './passes.js';
import { busWords, emptyNote } from './route-text.js';

const ageSec = (t, now) => Math.max(now - t, 0) / 1000;

/** 每輛車只留最新的一筆紀錄。看不出是哪條路線、哪個方向的不算。 */
export function newestOf(records) {
  const newest = new Map();
  for (const r of records) if (r.plate && !unclear(r) && !(newest.get(r.plate)?.t >= r.t)) newest.set(r.plate, r);
  return [...newest.values()];
}

const byPlate = (records) => new Map(newestOf(records).map((r) => [r.plate, r]));

// 實際看到車時可以對照
const label = (plate) => plate.replaceAll('-', '').slice(-3);

const lookOf = ({ code }, track) => (code === 'noSignal' ? 'lost' : code === 'stale' || track.unsure ? 'vague' : 'live');

// 最新的紀錄說了算：在別的方向，或收班了
const over = (last, route) => Boolean(last) && (!sameRoute(last, route) || last.duty === 2);

// ---- 每輛車 ----

// 最後一筆紀錄是到站，之後沒有離開的證據
const cameToStop = (route, track) => track.evt?.type === 'arrive' && !track.unsure
  && sameStop(route, track.evtIdx, currentStop(track, route)) && !passedStops(track, route)(track.evtIdx);

// 到站之後的新定位還在站邊（和 status.js 的 stillThere 同一個規則）
function stillThere({ pos, evt, evtIdx, d }, route, now) {
  return pos !== null && pos.t > evt.t && ageSec(pos.t, now) <= T.staleNearSec && Math.abs(shortest(route, route.stops[evtIdx].d, d)) <= T.passedM;
}

// 到站很久、又看不出還在那裡：追蹤畫面寫的是「可能已離站」
const maybeGone = (route, track, now) => ageSec(track.evt.t, now) > T.maybeGoneSec && !stillThere(track, route, now);

const atStop = (route, track, now) => cameToStop(route, track) && !maybeGone(route, track, now);

/** 一輛要畫出來的車。已收班和失去訊號的只有 {code}。 */
function busOn(route, plate, track, now) {
  const status = routeStatus({ route, track, now });
  let { code } = status;
  if (code === 'finished' || code === 'lost') return { code };
  const passed = currentStop(track, route);
  // 各站的「已到站」也看 here，所以列表和各站說的一定一樣
  const here = atStop(route, track, now);
  if (code === 'dwelling' && !here) code = 'moving';
  else if (here && code !== 'dwelling') code = 'arrived';
  const stop = route.stops[passed];
  let { d, from, to } = estimate(track, route, now, null);
  if (here && Math.abs(shortest(route, stop.d, track.d)) <= T.passedM) d = from = to = stop.d;
  // 定位在站的前後晃動：列表說它過了那一站，地圖也不畫在那一站後面
  else if (stop && stop.d > d && stop.d - d <= T.jumpM) d = stop.d;
  const age = ageSec(track.t, now);
  return { plate, label: label(plate), after: passed, code, d, from, to: Math.max(to, d), look: lookOf(status, track), age, arrivedAt: here ? track.evt.t : null,
    words: busWords(route, { code, after: passed, nextStop: status.nextStop, unsure: track.unsure, age }) };
}

/**
 * 每輛車現在算哪一種：list 要畫出來（依路線的先後，不合併），lost、off 是失去訊號和不在路線上的車牌。
 * tracks 是這個方向的；pos 是每輛車最新的紀錄，兩個方向的都可以
 */
export function sortOut({ route, tracks, pos, now }) {
  const [list, lost, off] = [[], [], []];
  const newest = byPlate(pos);
  for (const plate of new Set([...tracks.keys(), ...newest.keys()])) {
    const last = newest.get(plate);
    if (over(last, route)) continue;
    const bus = tracks.has(plate) ? busOn(route, plate, tracks.get(plate), now) : { code: 'finished' };
    if (bus.plate) list.push(bus);
    else if (bus.code === 'lost') lost.push(plate);
    else if (last) {
      // 有紀錄，在路線上卻沒有它的位置
      const silent = ageSec(last.t, now);
      if (silent <= T.lostSec) off.push(plate);
      else if (silent <= T.finishedSec) lost.push(plate);
    }
  }
  return { list: list.sort((a, b) => a.after - b.after || a.d - b.d), lost, off };
}

/** 選的那輛車現在怎麼了 {state, …}：不在 list 上時，原因要說得出來。參數同 sortOut。 */
export function whereIs(plate, { route, tracks, pos, now }, list) {
  const bus = list.find((b) => b.plate === plate);
  if (bus) return { state: 'here', bus };
  const track = tracks.get(plate);
  const found = pos.find((r) => r.plate === plate);
  // 只收到過沒寫方向的紀錄時，看車最後的位置
  const last = found ?? { t: track.seen, duty: track.duty };
  const age = ageSec(last.t, now);
  const elsewhere = Boolean(found) && !sameRoute(found, route);
  const state = last.duty === 2 ? 'finished' : age > T.finishedSec ? 'silent' : age > T.lostSec ? 'lost' : elsewhere ? 'elsewhere' : 'off';
  // 最後經過的站；看不出來時是 null
  const after = elsewhere || !track || track.left || track.unsure ? null : currentStop(track, route);
  return { state, age, at: last.t, elsewhere, after };
}

// ---- 各站的預估 ----

// 不能用的預估
function outdated({ route, tracks, passes, now }, est, idx) {
  if (isOver(passes, est, idx)) return true;
  const usedUp = ageSec(est.t + est.sec * 1000, now) > T.maybeGoneSec;
  const track = tracks.get(est.plate);
  // 下面的只管這一趟還沒走的
  if (!track || track.left || track.unsure || passOf(passes, est.plate, idx)) return usedUp;
  // 到站之後才有的時間，是它在站上等的發車時間
  if (cameToStop(route, track) && sameStop(route, track.evtIdx, idx) && maybeGone(route, track, now)) return usedUp || est.t <= track.evt.t || est.sec === 0;
  // 歸零很久：要有新的位置說車快到這一站了。再遠的站不知道還要多久
  return usedUp && !(ageSec(track.t, now) <= T.staleNearSec && stopsLeft(track, route, idx) <= T.nearStops);
}

/** 每一站的預估紀錄。同一支站牌停兩次時看站序。 */
export function estsByStop(route, ests) {
  const found = route.stops.map(() => []);
  const places = new Map();
  route.stops.forEach(({ uid }, i) => places.set(uid, [...(places.get(uid) ?? []), i]));
  for (const est of ests) {
    if (!sameRoute(est, route)) continue;
    const all = places.get(est.stopUid) ?? [];
    const exact = all.filter((i) => route.stops[i].seq === est.seq);
    for (const i of exact.length ? exact : all) found[i].push(est);
  }
  return found;
}

// 一站接下來的車：已經到站的在前（先到的先），其他的由近到遠，同一輛只留最早的
function coming(view, ests, idx) {
  const here = view.list.filter((bus) => bus.arrivedAt !== null && sameStop(view.route, bus.after, idx)).sort((a, b) => a.arrivedAt - b.arrivedAt);
  const buses = [...here.map(({ plate }) => ({ plate, sec: 0, arrived: true })),
    ...ests.filter((est) => est.sec !== null && !outdated(view, est, idx))
      .map((est) => ({ plate: est.plate, sec: etaNow(est, view.now), arrived: false })).sort((a, b) => a.sec - b.sec)];
  return buses.filter((bus, i) => !bus.plate || buses.findIndex((b) => b.plate === bus.plate) === i);
}

// 到過或開過這一站的車，時刻表上各扣一次。停在後面某一站的也算。
// 用第一次看到它過站的那一筆：之後塞在路上，位置越遠越不能說明它是哪一班
function seenAt({ route, tracks, passes }, list, idx) {
  const first = route.stops[0].d;
  return list.flatMap(({ plate }) => {
    const pass = passOf(passes, plate, idx);
    if (pass?.d !== undefined) return [{ t: pass.leftAt, d: pass.d - first }];
    // 還停在這一站（起站是在等發車，不算）
    const { evt, evtIdx } = tracks.get(plate);
    const there = idx > 0 && evt?.type === 'arrive' && sameStop(route, evtIdx, idx);
    return there ? [{ t: evt.t, d: route.stops[idx].d - first }] : [];
  });
}

/** 點一站時要的：{buses: [{plate, label, sec, arrived: 已經到站}], ests: 那一站的紀錄}。參數同 routeView。 */
export function stopView(view, idx) {
  const ests = estsByStop(view.route, view.ests)[idx];
  const { list } = sortOut(view);
  const buses = coming({ ...view, list }, ests, idx);
  return { buses: buses.map((bus) => ({ ...bus, label: bus.plate && label(bus.plate) })), ests, now: view.now, line: lineAt(view.route, idx, seenAt(view, list, idx)) };
}

// ---- 整個方向 ----

/**
 * tracks、pos 同 sortOut；passes 是每輛車什麼時候離開每一站；ests 是最近一次的預估，兩個方向的都可以。
 * list 是每一輛要畫的車 {plate, label, d, from, to, look, after: 在第幾站之後（-1 是第一站之前）, code, words}；
 * note 是沒有車的原因，有車時是空的；stopEta 是每站的秒數或 null，arrived 是每站有沒有車已經到站。
 */
export function routeView({ route, tracks, passes, pos, ests, now }) {
  const { list, lost, off } = sortOut({ route, tracks, pos, now });
  const byStop = estsByStop(route, ests);
  const view = { route, tracks, passes, list, now };
  const first = byStop.map((some, i) => coming(view, some, i)[0]);
  const stopEta = first.map((bus) => bus?.sec ?? null);
  const some = list.length || lost.length || off.length;
  const { text, icon } = some ? { text: '', icon: 'moving' } : emptyNote(byStop, now, stopEta.some((sec) => sec !== null), lineAt(route, route.stops.length - 1));
  return { list, lostCount: lost.length, offCount: off.length, note: text, icon, stopEta,
    arrived: first.map((bus) => Boolean(bus?.arrived)) };
}
