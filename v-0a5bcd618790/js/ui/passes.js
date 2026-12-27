// 每輛車在一個方向上什麼時候離開每一站。它在那一站的預估說的是這一趟還是下一趟，要和這個時間比（rows.js 的 nextTrip）。
// 只從收到的紀錄記，不看現在時間
import { T } from '../config.js';
import { currentStop } from '../engine/tracks.js';
import { ringSize, mod, sameStop, shortest } from '../engine/place.js';
import { nextTrip, sameRoute, unclear } from './rows.js';

/** 有沒有離開某一站的證據：有離站紀錄、到了後面的站，或過站夠遠。回傳 (第幾站) => 是不是。 */
export function passedStops(track, route) {
  const stop = currentStop(track, route);
  const here = stop >= 0 && (track.far - route.stops[stop].d > T.passedM
    || (track.evt?.type === 'depart' && sameStop(route, track.evtIdx, stop)));
  return (idx) => {
    let behind = stop - idx;
    if (route.loop) {
      // 環上只有後面半圈算離開了，其他的是正要過去
      const ring = ringSize(route);
      behind = mod(behind, ring);
      if (behind > ring / 2) behind -= ring;
    }
    return behind > 0 || (behind === 0 && here);
  };
}

// 每一站是 {leftAt: 什麼時候離開的, unseen: 第一次看到車時它已經過站, next: 已認定在跑下一趟, d: leftAt 那一筆紀錄時車在哪裡（沿線公尺）}，
// 還不知道的是 null。趟次結束時補上的沒有 d。
// 還沒離開的（包括還在另一個方向）是 {leftAt: null, last: 上一趟的, since: 這一趟什麼時候開始的}，沒有上一趟時 last 是 null
const coming = (last = null, since = null) => ({ leftAt: null, last, since });
const gone = (leftAt, unseen = false) => ({ leftAt, unseen, next: false });
const isGone = (pass) => Boolean(pass) && pass.leftAt !== null;

const startTrip = (bus, t) => { bus.stops = bus.stops.map((pass) => (isGone(pass) ? coming(pass, t) : pass ?? coming())); };
// 這一趟結束了，沒到的站也不會到了
const endTrip = (bus, t) => { bus.stops = bus.stops.map((pass) => (isGone(pass) ? pass : gone(t))); };

const isPlaced = (track) => Boolean(track) && !track.left && !track.unsure;
// 退了很多：新的一趟（只退一點的是修正，和 engine 一樣）
const isBack = (bus, route, track) => bus.far !== null && isPlaced(track) && shortest(route, bus.far, track.far) < -T.jumpM;

// 真的在這個方向上往前跑了一段。標錯方向的車其實往另一頭走，在這裡只會越來越後面
const hasRun = (bus, route) => bus.from !== null && shortest(route, bus.from, bus.far) > T.jumpM;

// 車現在走到哪裡
function place(bus, route, record, track) {
  if (!isPlaced(track)) return;
  bus.far = track.far;
  bus.from ??= track.far;
  const passed = passedStops(track, route);
  // 只算 engine 採用的紀錄
  const departed = (idx) => record.type === 'depart' && track.evt === record && sameStop(route, idx, track.evtIdx);
  bus.stops = bus.stops.map((pass, idx) => {
    // 直線路線上只是修正位置；環上是繞了半圈，下一趟了
    if (!passed(idx)) return isGone(pass) ? (route.loop ? coming(pass, record.t) : coming()) : pass ?? coming();
    const now = isGone(pass) ? pass : { ...gone(track.t, !pass), d: track.d };
    if (!departed(idx)) return now;
    // 離站時間改用離站紀錄的，位置也要是同一筆的
    return { ...now, unseen: false, ...(record.t < now.leftAt && { leftAt: record.t, d: route.stops[idx].d }) };
  });
}

/**
 * 記下一筆紀錄，要依時間一筆一筆給。track 是用了這筆紀錄之後的車。buses 是 Map 車牌 →
 * {t: 最新紀錄的時間, run: 'here'、'away'（在另一個方向）或 'over'（收班了）, far: 走到多遠, turnedAt: 什麼時候換方向的, paused: 換方向之前的 stops, stops: 每一站,
 * cameAt: 什麼時候來到這個方向的, from: 那時候在多遠, before: 來之前的 stops}
 */
export function remember(buses, route, record, track) {
  const { plate, t } = record;
  const here = sameRoute(record, route);
  if (!plate || (!here && unclear(record))) return;
  if (!buses.has(plate)) buses.set(plate, { t: -Infinity, run: null, far: null, turnedAt: null, paused: null, cameAt: null, from: null, before: null, stops: route.stops.map(() => null) });
  const bus = buses.get(plate);
  const newer = t > bus.t;
  if (!here) {
    if (!newer) return;
    if (bus.run === null) startTrip(bus, t);
    else if (bus.run !== 'away') {
      bus.paused = bus.stops;
      // 來了一下子又走，沒有往前跑：只是那幾筆的方向標錯，這裡沒有哪一趟結束
      if (bus.before && t - bus.cameAt < T.loopNextTripSec * 1000 && !hasRun(bus, route)) bus.stops = bus.before;
      else endTrip(bus, t);
    }
    if (bus.run !== 'away') bus.turnedAt = t;
    Object.assign(bus, { t, run: 'away' });
    return;
  }
  const over = record.duty === 2;
  if (!newer && bus.run === 'away') {
    // 換方向之前的紀錄比較晚到：那一趟已經結束。換方向之後的是方向標錯
    if (bus.far !== null || !track || t > bus.turnedAt) return;
    bus.stops = bus.stops.map(() => null);
    place(bus, route, record, track);
    endTrip(bus, bus.turnedAt);
    return;
  }
  const back = isBack(bus, route, track);
  // 離開這個方向很久才回來的（中間沒有紀錄），之前記的不能再拿回來用
  if (bus.run === 'away') Object.assign(bus, { before: t - bus.t < T.loopNextTripSec * 1000 ? bus.stops : null, cameAt: t, from: null });
  else if (back) bus.from = null;
  // 換了方向，一下子又在原來的地方：只是那幾筆的方向標錯，還是同一趟
  if (bus.run === 'away' && bus.paused && !back && t - bus.turnedAt < T.loopNextTripSec * 1000) bus.stops = bus.paused;
  else if (bus.run === 'away' || back) startTrip(bus, t);
  if (bus.run !== 'over' || (newer && !over)) place(bus, route, record, track);
  if (!newer) return;
  if (over) {
    endTrip(bus, t);
    bus.before = null;
  }
  Object.assign(bus, { t, run: over ? 'over' : 'here' });
}

/** 這輛車這一趟離開這一站了沒有：離開了是上面的 {leftAt, unseen, next}，還沒有或不知道是 null。 */
export function passOf(buses, plate, idx) {
  const pass = buses.get(plate)?.stops[idx];
  return isGone(pass) ? pass : null;
}

/** 這筆預估說的是不是已經結束的那一趟。 */
export function isOver(buses, est, idx) {
  const pass = buses.get(est.plate)?.stops[idx];
  if (!pass) return false;
  if (isGone(pass)) return !nextTrip(pass, est);
  // 這一趟開始之前的預估，照上一趟的時候怎麼算
  return pass.last !== null && est.t < pass.since && !nextTrip(pass.last, est);
}

/** 預估說是下一趟的，記下來：之後倒數到不久也還是。byStop 是每一站的預估。 */
export function markNext(buses, byStop) {
  byStop.forEach((ests, idx) => ests.forEach((est) => {
    const pass = passOf(buses, est.plate, idx);
    if (pass && nextTrip(pass, est)) pass.next = true;
  }));
}
