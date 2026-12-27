// 每輛車（以車牌區分）沿路線的進度與預估位置。時間一律是毫秒，距離是沿線公尺。
// 「還沒到」或「已經過站」存在 Track 上（toBoard、gone），只有拿到證據才改。
import { T, SPEED } from '../config.js';
import {
  lineLength, ringSize, mod, sameStop, delta, shortest, candidates, advance, closestMove, bestPair,
} from './place.js';

// d 後方（含）最後一站。還沒到第一站時：直線路線為 -1，循環路線算在最後一站
function lastStop(route, d) {
  const i = route.stops.findLastIndex((s) => s.d <= d + 0.5);
  return i < 0 && route.loop ? route.stops.length - 1 : i;
}

/** 目前在第幾站（含）之後：依最後一次進離站或重新定位以來走到最遠的位置。 */
export const currentStop = (track, route) => lastStop(route, track.far);

/** 到上車站還有幾站。直線路線過站後為負數；循環路線繞著算。 */
export function stopsLeft(track, route, boardIdx) {
  const left = boardIdx - currentStop(track, route);
  if (!route.loop) return left;
  const around = mod(left, ringSize(route));
  // 就在本站：剛到是 0 站，剛離開是整整一圈
  return around === 0 && track.toBoard > lineLength(route) / 2 ? ringSize(route) : around;
}

const farSpeed = (route) => (route.src === 'InterCity' ? SPEED.farInterCityKmh : SPEED.farCityKmh) / 3.6;

// ---- 狀態 ----

// 循環路線繞著算時，同一處可能差個 -5e-13
const EPS = 1e-6;

const advanceTo = (track, route, d, t) => advance(route, track.d, d, (t - track.t) / 1000,
  delta(route, track.d, track.far, -lineLength(route) / 2));

// d, t 為 null 表示還沒有可用的位置。pos 是最後一筆採用的定位；held 是暫不採用的那一筆，
// unsure 時則是用來比對移動方向的起點；misses 是連續沒採用幾筆。ignoreUntil 之前（含）的進離站紀錄已作廢。
const fresh = (plate, seen, ignoreUntil) => ({ plate, d: null, far: null, t: null, speed: null, duty: null,
  evt: null, evtIdx: null, passed: 0, seen, left: false, toBoard: null, gone: null, arrivedAt: null,
  unsure: false, doubt: false, pos: null, held: null, misses: 0, ignoreUntil });

/** 第一次看到一輛車時，到上車站的有號距離。 */
export function firstToBoard(route, d, boardIdx) {
  if (boardIdx === null) return null;
  const to = route.stops[boardIdx].d - d;
  if (!route.loop) return to;
  const len = lineLength(route);
  const ahead = mod(to, len);
  const behind = len - ahead;
  return sameStop(route, lastStop(route, d), boardIdx) && behind < ahead ? -behind : ahead;
}

// 依目前的 toBoard 判斷是否已離站
function markGone(track, route, boardIdx) {
  if (boardIdx === null || track.unsure) return;
  if (track.passed >= 2 || (track.toBoard < 0 && !sameStop(route, currentStop(track, route), boardIdx))) {
    track.gone ??= { at: null };
  }
}

// 選的位置還沒過本站，但另一個走得到的位置已經過了：光看定位分不出來。sec 是離前一個位置多久
function setDoubt(track, route, boardIdx, others, sec) {
  const past = (toBoard) => toBoard < -T.crossedM;
  const reach = farSpeed(route) * sec + T.backM;
  track.doubt = boardIdx !== null && !past(track.toBoard)
    && others.some((o) => o.adv <= reach && past(track.toBoard - shortest(route, track.d, o.d)));
}

// 用了一筆定位之後
function countPassed(track, route, boardIdx) {
  if (boardIdx === null || track.unsure) return;
  if (track.toBoard < -T.passedM) track.passed += 1;
  else if (track.toBoard >= -T.crossedM) track.passed = 0;
  markGone(track, route, boardIdx);
}

// 循環路線上，走過本站超過半圈就是下一圈
function setToBoard(track, route, value) {
  track.toBoard = value;
  const len = route.loop ? lineLength(route) : 0;
  if (route.loop && value < -len / 2) {
    Object.assign(track, { toBoard: value + len, gone: null, arrivedAt: null, passed: 0 });
  }
}

// 沿路線前進到 d
function moveTo(track, route, boardIdx, d, adv, t, timed) {
  const sec = (t - track.t) / 1000;
  if (timed && sec >= T.minSpeedSec) track.speed = Math.min(Math.max(adv / sec, 0), farSpeed(route));
  if (adv > delta(route, track.d, track.far, -lineLength(route) / 2)) track.far = d;
  track.d = d;
  track.t = t;
  if (boardIdx !== null) {
    setToBoard(track, route, route.loop ? track.toBoard - adv : route.stops[boardIdx].d - d);
  }
}

// 放棄先前的進度，從 d 重新開始
function anchor(track, route, boardIdx, d, t, unsure = false) {
  if (track.evt) {
    const off = shortest(route, d, route.stops[track.evtIdx].d);
    if (off < -T.jumpM || off > T.backM) {
      Object.assign(track, { ignoreUntil: track.evt.t, evt: null, evtIdx: null });
    }
  }
  Object.assign(track, { d, far: d, t, unsure, doubt: false, speed: null, passed: 0, gone: null, arrivedAt: null,
    held: null, misses: 0,
    toBoard: firstToBoard(route, d, boardIdx) });
}

// 沒有進度可比時，取最近的候選；有兩段路都貼得上就先存疑
function firstFix(track, route, boardIdx, pos, cands) {
  const best = cands.reduce((a, b) => (b.off < a.off ? b : a));
  anchor(track, route, boardIdx, best.d, pos.t, cands.length > 1);
  if (track.unsure) track.held = pos;
  track.pos = pos;
  countPassed(track, route, boardIdx);
}

// 依一對定位重新定位
function reanchorAt(track, route, boardIdx, pos, pair, sec) {
  anchor(track, route, boardIdx, pair.d, pos.t);
  track.pos = pos;
  countPassed(track, route, boardIdx);
  setDoubt(track, route, boardIdx, pair.others, sec);
}

// 從目前位置移到定位所在；move 是 {d, adv, others}
function follow(track, route, boardIdx, pos, move, timed) {
  const sec = (pos.t - track.t) / 1000;
  moveTo(track, route, boardIdx, move.d, move.adv, pos.t, timed);
  // 只有隔很久才不計速度。循環路線隔這麼久可能已繞過一圈，上次的進度不能沿用
  if (!timed) {
    track.speed = null;
    if (route.loop) {
      Object.assign(track, { gone: null, passed: 0, arrivedAt: null, toBoard: firstToBoard(route, track.d, boardIdx) });
    }
  }
  Object.assign(track, { pos, held: null, misses: 0 });
  countPassed(track, route, boardIdx);
  setDoubt(track, route, boardIdx, move.others, sec);
}

// 兩筆定位都指向稍後面一點：只改位置，其他進度保留
function stepBack(track, route, boardIdx, pos, pair, sec) {
  if (boardIdx !== null) {
    track.toBoard = route.loop ? track.toBoard - shortest(route, track.d, pair.d)
      : route.stops[boardIdx].d - pair.d;
  }
  // 車停著
  Object.assign(track, { d: pair.d, t: pos.t, speed: 0, pos, held: null, misses: 0 });
  countPassed(track, route, boardIdx);
  setDoubt(track, route, boardIdx, pair.others, sec);
}

// 一下跳到很前面，但走到的地方稍後面也有貼得上的位置：先不相信跳過去的那個
function suspicious(track, route, move, cands) {
  return move.adv > T.jumpM && cands.some((c) => {
    const off = shortest(route, track.far, c.d);
    return off <= -T.backM && off >= -T.jumpM;
  });
}

function applyPosition(track, route, pos, boardIdx) {
  if (track.t !== null && pos.t <= track.t) return;
  if (track.held && pos.t <= track.held.t) return;
  const cands = candidates(route, pos);
  if (!cands.length) return;
  const gap = track.d === null ? null : (pos.t - track.t) / 1000;
  if (gap === null || gap > T.lostSec) {
    // 隔很久仍在原地附近：只是在等
    const waited = gap !== null && !track.unsure && closestMove(cands, (d) => {
      const adv = shortest(route, track.d, d);
      return adv >= -T.backM && adv <= T.jumpM ? adv : null;
    });
    if (waited) follow(track, route, boardIdx, pos, waited, false);
    else firstFix(track, route, boardIdx, pos, cands);
    return;
  }
  let rejected = null;
  if (!track.unsure) {
    const next = closestMove(cands, (d) => advanceTo(track, route, d, pos.t));
    if (next && !suspicious(track, route, next, cands)) {
      follow(track, route, boardIdx, pos, next, true);
      return;
    }
    rejected = next;
  }
  const from = track.held;
  const pair = from && bestPair(route, { pos: from, cands: candidates(route, from) }, { pos, cands },
    track.unsure ? null : track.d);
  if (!pair) {
    // 不讓車一直卡住：連續第三筆就當成第一次看到
    if (track.misses >= 2) firstFix(track, route, boardIdx, pos, cands);
    else {
      Object.assign(track, { held: pos, misses: track.misses + 1 });
      if (rejected) setDoubt(track, route, boardIdx, [rejected], gap);
    }
    return;
  }
  const sec = (pos.t - from.t) / 1000;
  const behind = shortest(route, track.far, pair.d);
  if (track.unsure && !pair.settled) {
    // 還分不出是哪一段；起點留著累積移動量
    anchor(track, route, boardIdx, pair.d, pos.t, true);
    Object.assign(track, { pos, held: from });
  } else if (!pair.settled && behind <= 0 && behind >= -T.jumpM) {
    stepBack(track, route, boardIdx, pos, pair, sec);
  } else {
    reanchorAt(track, route, boardIdx, pos, pair, sec);
  }
}

// 紀錄的站序。同一站牌出現多次時看 seq；seq 分不出來就取目前位置起最近的一次
function eventStop(route, evt, d) {
  const found = route.stops.flatMap((s, i) => (s.uid === evt.stopUid ? [i] : []));
  if (found.length < 2) return found[0] ?? null;
  return found.find((i) => route.stops[i].seq === evt.seq)
    ?? found.find((i) => d !== null && route.stops[i].d >= d)
    ?? found[0];
}

// 同一時間：較後面的站為準；同一站先進站再離站
function supersedes(evt, idx, track) {
  if (!track.evt) return true;
  if (evt.t !== track.evt.t) return evt.t > track.evt.t;
  return idx > track.evtIdx || (idx === track.evtIdx && track.evt.type === 'arrive' && evt.type === 'depart');
}

// 比定位新的紀錄：車就在那一站
function placeAtStop(track, route, boardIdx, evt, idx) {
  const stopD = route.stops[idx].d;
  const behind = track.d === null || track.unsure ? 0 : shortest(route, track.far, stopD);
  // 只比走到的地方後面一點：不是重新定位。進站退回站上；離站時車不倒退，但還沒到那一站就移過去
  if (behind < -EPS && behind >= -T.jumpM) {
    const step = shortest(route, track.d, stopD);
    if (evt.type === 'arrive') moveTo(track, route, boardIdx, stopD, step, evt.t, true);
    else if (step > EPS) moveTo(track, route, boardIdx, stopD, step, evt.t, false);
    else track.t = evt.t;
    Object.assign(track, { far: track.d, held: null, misses: 0 });
    return;
  }
  const adv = track.d === null ? null : advanceTo(track, route, stopD, evt.t);
  // 同一時間的紀錄沒有時間差可以判斷合不合理
  if (track.d === null || track.unsure || (adv === null && evt.t > track.t)) {
    anchor(track, route, boardIdx, stopD, evt.t);
  } else {
    const step = adv ?? shortest(route, track.d, stopD);
    moveTo(track, route, boardIdx, stopD, step, evt.t, evt.type === 'arrive');
    Object.assign(track, { far: stopD, held: null, misses: 0 });
  }
}

// 比定位舊的紀錄：從那一站重新看最後一筆定位在哪。有重看時回傳同樣說得通的其他位置，否則 null
function settleFromStop(track, route, boardIdx, evt, idx) {
  const stopD = route.stops[idx].d;
  const behind = shortest(route, track.d, stopD) > 0;
  // 目前的位置從那一站走得到，就不必重看（否則舊紀錄會把車拉回另一向）
  const fits = !track.unsure && advance(route, stopD, track.d, (track.t - evt.t) / 1000) !== null;
  const found = !fits && track.pos && track.pos.t >= evt.t && closestMove(candidates(route, track.pos),
    (d) => advance(route, stopD, d, (track.pos.t - evt.t) / 1000));
  const d = found ? found.d : behind ? stopD : track.d;
  if (boardIdx !== null) {
    if (track.unsure) track.toBoard = firstToBoard(route, d, boardIdx);
    else setToBoard(track, route, route.loop ? track.toBoard - shortest(route, track.d, d) : route.stops[boardIdx].d - d);
  }
  if (track.unsure) track.held = null;
  Object.assign(track, { d, far: d, unsure: false });
  return fits ? null : found?.others ?? [];
}

function applyEvent(track, route, evt, boardIdx) {
  if (track.ignoreUntil !== null && evt.t <= track.ignoreUntil) return;
  const idx = eventStop(route, evt, track.d);
  if (idx === null || !supersedes(evt, idx, track)) return;
  const stopD = route.stops[idx].d;
  // 比定位舊很多、卻超前很多：是上一趟的紀錄
  if (track.t !== null && track.t - evt.t > T.noSignalSec * 1000 && shortest(route, track.d, stopD) > T.jumpM) return;

  const newer = track.t === null || evt.t > track.t || (track.evt?.t === evt.t && track.t === evt.t);
  let others = null;
  if (newer) placeAtStop(track, route, boardIdx, evt, idx);
  else others = settleFromStop(track, route, boardIdx, evt, idx);
  Object.assign(track, { evt, evtIdx: idx });
  // 只有比最後一筆定位新的紀錄能解除存疑
  if (!track.pos || evt.t > track.pos.t) track.doubt = false;
  // 剛離站的車不要停在地圖上
  if (evt.type === 'depart' && track.speed === 0) track.speed = null;

  if (boardIdx === null) return;
  const atBoard = sameStop(route, idx, boardIdx);
  if (atBoard) track.toBoard = route.loop ? -shortest(route, stopD, track.d) : route.stops[boardIdx].d - track.d;
  // 紀錄那一站到上車站的有號距離
  const stopToBoard = route.loop ? track.toBoard + shortest(route, stopD, track.d) : route.stops[boardIdx].d - stopD;
  const notBeyond = atBoard || stopToBoard > 0;
  if (newer && notBeyond) Object.assign(track, { passed: 0, gone: null });
  if (atBoard && evt.type === 'arrive') track.arrivedAt = evt.t;
  else if (newer && notBeyond && !atBoard) track.arrivedAt = null;
  if (atBoard && evt.type === 'depart') track.gone = { at: evt.t };
  else if (!notBeyond) track.gone ??= { at: null };
  markGone(track, route, boardIdx);
  // 定位重看過了，存疑也重新判斷
  if (others) setDoubt(track, route, boardIdx, others, (track.pos.t - evt.t) / 1000);
}

// 紀錄是不是本路線本方向的：'match'、'other'，或欄位不明的 'unknown'
function belongs(route, r) {
  const noDir = (dir) => dir === null || dir === 255;
  if (r.subUid === null && route.subUid !== null) return 'unknown';
  if (r.subUid !== route.subUid) return 'other';
  if (noDir(route.dir)) return noDir(r.dir) ? 'match' : 'other';
  if (noDir(r.dir)) return 'unknown';
  return r.dir === route.dir ? 'match' : 'other';
}

/** 把新的定位與進離站紀錄套到每輛車上，回傳新的 Map；不改動 prev。 */
export function updateTracks(prev, { route, pos, evts, boardIdx }) {
  const tracks = new Map([...prev].map(([plate, track]) => [plate, { ...track }]));
  // 依時間套用；同時間先進站、再離站、最後定位
  const records = [
    ...evts.map((r) => ({ r, order: r.type === 'arrive' ? 0 : 1 })),
    ...pos.map((r) => ({ r, order: 2 })),
  ].filter(({ r }) => r.plate).sort((a, b) => a.r.t - b.r.t || a.order - b.order);

  // 只有在本路線出現過可用位置的車才會進 tracks
  const pending = new Map();
  for (const { r, order } of records) {
    let track = tracks.get(r.plate) ?? pending.get(r.plate);
    const kind = belongs(route, r);
    if (kind !== 'match') {
      if (track && track.d !== null && r.t > track.seen) {
        if (kind === 'other') track.left = true;
        track.seen = r.t;
      }
      continue;
    }
    const apply = order === 2 ? applyPosition : applyEvent;
    if (track?.left) {
      if (r.t <= track.seen) continue;
      const restarted = fresh(r.plate, r.t, track.seen);
      restarted.duty = r.duty ?? null;
      apply(restarted, route, r, boardIdx);
      if (restarted.d === null) track.seen = r.t;
      else tracks.set(r.plate, restarted);
      continue;
    }
    if (!track) {
      track = fresh(r.plate, r.t, null);
      pending.set(r.plate, track);
    }
    if (r.t >= track.seen) track.duty = r.duty ?? track.duty;
    track.seen = Math.max(track.seen, r.t);
    apply(track, route, r, boardIdx);
    if (track.d !== null) tracks.set(r.plate, track);
  }
  return tracks;
}

/** d 是圖示位置，from、to 是淡色範圍。limitD 為 null 時，直線路線以最後一站、循環路線以線的終點為限。 */
export function estimate(track, route, now, limitD) {
  const end = route.loop ? lineLength(route) : route.stops[route.stops.length - 1].d;
  let limit = limitD ?? end;
  // 循環路線上，限制點在車後方表示要繞過終點才到
  if (route.loop && limit < track.d) limit = end;
  const age = Math.max(now - track.t, 0) / 1000;

  let d = track.d;
  const waiting = track.evt?.type === 'arrive' && track.evt.t >= track.t;
  if (!waiting) {
    d += (track.speed ?? SPEED.defaultKmh / 3.6) * age;
    const ahead = route.loop && track.d < route.stops[0].d ? 0 : currentStop(track, route) + 1;
    const next = route.stops[ahead];
    d = Math.max(Math.min(d, next ? next.d - T.stopGapM : end), track.d);
  }
  d = Math.min(d, limit);
  const to = Math.min(track.d + farSpeed(route) * age, limit);
  return { d, from: Math.min(track.d, limit), to: Math.max(to, d) };
}

/** 以遠距速度推算，從最後位置起能否已前進 gap 公尺。 */
export const mayReach = (track, route, now, gap) => farSpeed(route) * Math.max(now - track.t, 0) / 1000 >= gap;
