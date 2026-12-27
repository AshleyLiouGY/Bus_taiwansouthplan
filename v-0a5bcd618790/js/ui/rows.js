// 「可以搭的車」每一列要寫什麼（設計 3.2）。不碰畫面。
// 原則：一列記住它寫著哪一輛車，那輛車不見時一定寫出來，不會悄悄換成別輛
import { T, POLL, TIMETABLE, WALK } from '../config.js';
import { etaNow } from '../engine/status.js';
import { ringSize, mod } from '../engine/place.js';
import { planOf } from '../engine/timetable.js';
import { openStretches, openBetween } from '../engine/open.js';
import { walkSec, rideSec, arriveAt } from '../engine/arrive.js';
import { dist } from '../geo/line.js';
import { statusText, planText, boardLine, routeName, needsBooking, clockTime, minutes } from './format.js';

const collator = new Intl.Collator('zh-Hant', { numeric: true });
const sec = (s) => s * 1000;

// ---- 查詢 ----

export function listPlan(sources) {
  const every = Math.max(POLL.listMinSec, sources * POLL.listPerSourceSec);
  return { A2: every, N1: every };
}

// near：不在選的站上下車時的 {name, from: 選的站的位置, m}。讀到站牌後寫站牌的名稱和直線距離
const measure = (near, stop) => near && { ...near, name: stop.name,
  m: Math.max(Math.round(dist(near.from, [stop.lat, stop.lon]) / T.nearRoundM) * T.nearRoundM, T.nearRoundM) };

// 路線檔讀到後，補上查詢和顯示要用的上車站資料
export function tripOf(trip, route) {
  const stop = route.stops[trip.fromIdx];
  const ride = rideSec(route, trip.fromIdx, trip.toIdx);
  return { ...trip, boardNear: measure(trip.boardNear, stop), alightNear: measure(trip.alightNear, route.stops[trip.toIdx]),
    state: 'ready', src: route.src, name: routeName(route), subName: route.subName, dir: route.dir,
    subUid: route.subUid, to: route.to, stopUid: stop.uid, stopName: stop.name, seq: stop.seq,
    seqs: route.stops.filter((s) => s.uid === stop.uid).map((s) => s.seq), bearing: stop.bearing, ...(stop.across && { across: true }),
    loop: Boolean(route.loop), ...(ride !== null && { rideSec: ride }),
    // 目的地搜尋要認得出兩條支線是不是在同一個地方上車
    ...(trip.walkFrom !== undefined && Number.isFinite(stop.lat) && { stopAt: [stop.lat, stop.lon] }),
    ...(route.timetable && { timetable: route.timetable, d: stop.d - route.stops[0].d, open: openStretches(route.stops) }),
    // 有時刻表的才要每一站離起點幾公尺
    stops: route.stops.map((s) => ({ uid: s.uid, seq: s.seq, ...(route.timetable && { d: s.d - route.stops[0].d }) })) };
}

// ---- 資料對到哪一條 ----

const noDir = (dir) => dir === null || dir === 255;
// 沒寫是哪條子路線或哪個方向的紀錄
export const unclear = (record) => record.subUid === null || noDir(record.dir);

export const sameRoute = (record, trip) => record.subUid === trip.subUid
  && (noDir(trip.dir) ? noDir(record.dir) : record.dir === trip.dir);

// 與 follower.js 相同的比對
const fits = (record, trip) => record.stopUid === trip.stopUid && sameRoute(record, trip)
  && (trip.seqs.length < 2 || !trip.seqs.includes(record.seq) || record.seq === trip.seq);

const tripFor = (record, trips) => trips.find((trip) => fits(record, trip)) ?? null;

// 紀錄在上車站（where 是 'at'）、已經過了（'behind'）還是還沒到（'before'）。
// pos 是沿路線的位置，上車站是 0（環上從上車站往後數）。分不出是哪一站時回傳 null
function placeOf(record, trip) {
  if (!sameRoute(record, trip)) return null;
  let hits = trip.stops.flatMap((s, i) => (s.uid === record.stopUid ? [i] : []));
  if (hits.length > 1) hits = hits.filter((i) => trip.stops[i].seq === record.seq);
  if (hits.length !== 1) return null;
  let off = hits[0] - trip.fromIdx;
  let pos = off;
  if (trip.loop) {
    // 環上只把上車站之後的半圈當成過站，再遠的是正在過來
    const ring = ringSize(trip);
    off = mod(off, ring);
    pos = off;
    if (off > ring / 2) off -= ring;
  }
  if (off === 0) return { where: 'at', pos, idx: hits[0] };
  return { where: off > 0 ? 'behind' : 'before', pos, idx: hits[0] };
}

// ---- 每一列的記憶 ----

// passes：車牌 → 這一趟經過上車站的情形（查詢結果換掉了也記著，不刪，同一趟才不會又算一次）
// {t: 最新紀錄的時間, pos: 它沿路線的位置, arrivedAt: 在上車站進站, leftAt: 第一次證明已離站的時間, next: 已認定在跑下一趟,
// seen: 這一趟記進 slot.seen 了}
// seen：時刻表要扣掉的車 {subUid, t, d}，一輛車一趟一筆。車開始下一趟也不拿掉
function remember(slot, trips, evts) {
  for (const evt of [...evts].sort((a, b) => a.t - b.t)) {
    if (!evt.plate) continue;
    let place = null;
    const trip = trips.find((t) => (place = placeOf(evt, t)));
    if (!trip) continue;
    const { where, pos, idx } = place;
    const pass = slot.passes.get(evt.plate) ?? { t: -Infinity, pos: 0, arrivedAt: null, leftAt: null, next: false, seen: false };
    if (evt.t < pass.t) continue;
    const proven = pass.leftAt !== null;
    // 回到上車站或之前，或離站之後又出現在比上次早的站（或又在上車站）：新的一趟。
    // 同一時間的紀錄分不出先後，不算
    if (evt.t > pass.t && (where === 'before' || (proven && (pos < pass.pos || where === 'at')))) {
      // 上一趟停在 0 的時間不算在這一趟
      if (proven) slot.zeros.delete(evt.plate);
      Object.assign(pass, { arrivedAt: null, leftAt: null, next: false, seen: false });
    }
    if (where === 'behind' || (where === 'at' && evt.type === 'depart')) pass.leftAt ??= evt.t;
    else if (where === 'at' && pass.leftAt === null) pass.arrivedAt = evt.t;
    // 到過上車站（起站的到站是在等發車，不算）、離站、或在後面的站。循環線繞回開頭的站離起點反而近，不能拿來算
    const came = where === 'at' && (evt.type === 'depart' || trip.fromIdx > 0);
    if (!pass.seen && trip.timetable && (came || (where === 'behind' && trip.stops[idx].d > trip.d))) {
      slot.seen.push({ subUid: trip.subUid, t: evt.t, d: came ? trip.d : trip.stops[idx].d });
      pass.seen = true;
    }
    Object.assign(pass, { t: evt.t, pos, trip });
    slot.passes.set(evt.plate, pass);
  }
}

// 很久沒有新紀錄的不再拿來判斷
function passOf(slot, plate, now) {
  const pass = plate ? slot.passes.get(plate) : null;
  return pass && now - pass.t <= sec(T.finishedSec) ? pass : null;
}

const leftAt = (pass) => pass?.leftAt ?? -Infinity;
const atBoard = (pass) => (pass && pass.leftAt === null ? pass.arrivedAt : null);

// ---- 一直停在 0 的預估 ----

// zeros：車牌（沒有車牌是 ''）→ {at: 歸零的時間, seen}。和 follower.js 一樣從第一次歸零算起，又有剩餘時間就重算
const zeroKey = (est) => est.plate ?? '';
const zeroTime = (est) => est.t + est.sec * 1000;

function rememberZeros(slot, matched, now) {
  const soonest = new Map();
  for (const { est } of matched) {
    if (est.sec === null) continue;
    const key = zeroKey(est);
    soonest.set(key, Math.min(soonest.get(key) ?? Infinity, zeroTime(est)));
  }
  for (const [key, zero] of soonest) {
    let before = slot.zeros.get(key);
    if (before && now - before.seen > sec(T.finishedSec)) before = null;
    slot.zeros.set(key, { at: zero > now ? zero : Math.min(before?.at ?? zero, zero), seen: now });
  }
}

const usedUp = (slot, est, now) => zeroTime(est) <= now
  && now - Math.min(slot.zeros.get(zeroKey(est))?.at ?? Infinity, zeroTime(est)) > sec(T.maybeGoneSec);

// ---- 可以列的車 ----

/**
 * 過了站的車，它的預估算不算下一趟（和 follower.js 的 R28、R30 同一個想法；查路線也用）。
 * 認定過就一直算，可以倒數到 0：呼叫端把它記在 pass.next。
 * unseen：第一次看到車時它已經過站，leftAt 只是最晚的離站時間，所以看預估的到站時間比它晚多少
 */
export function nextTrip(pass, est) {
  if (pass.unseen) return pass.next || (est.sec > 0 && zeroTime(est) - pass.leftAt >= sec(T.loopNextTripSec));
  if (est.t < pass.leftAt) return false;
  // 列著很久以後才到，或離站夠久之後還有剩餘時間（停在 0 的是舊預估）
  return pass.next || est.sec >= T.loopNextTripSec || (est.sec > 0 && est.t - pass.leftAt >= sec(T.loopNextTripSec));
}

// 到站很久了：到站之後的預估還列著它，才知道它還在
const stale = (pass, est, now) => atBoard(pass) !== null && now - atBoard(pass) > sec(T.giveUpSec)
  && est.t <= atBoard(pass) && est.sec < T.loopNextTripSec;

// 預估裡還能當「這一列的車」的，依到站時間排
function liveBuses(matched, slot, now) {
  const found = [];
  for (const { est, trip } of matched) {
    if (est.sec === null || usedUp(slot, est, now)) continue;
    const pass = passOf(slot, est.plate, now);
    if (leftAt(pass) > -Infinity) {
      if (!nextTrip(pass, est)) continue;
      pass.next = true;
    } else if (stale(pass, est, now)) continue;
    found.push({ plate: est.plate, trip, est, due: zeroTime(est), sec: etaNow(est, now) });
  }
  return found.sort((a, b) => a.due - b.due);
}

// ---- 一列的車 ----

const take = (slot, bus, now) => ({ plate: bus.plate, trip: bus.trip, due: bus.due, listedAt: now,
  known: leftAt(passOf(slot, bus.plate, now)), arrival: false });

// 已經停在站上、預估卻沒列的車
function standingBus(slot, live, now) {
  for (const [plate, pass] of slot.passes) {
    if (atBoard(pass) === null || now - atBoard(pass) > sec(T.maybeGoneSec)) continue;
    return live.find((b) => b.plate === plate) ?? { plate, trip: pass.trip, due: now, est: null };
  }
  return null;
}

// 到站之後才有的、不久後的時間，是它在站上等的發車時間
const waitingToGo = (own, at) => Boolean(own?.est) && own.est.t > at && own.est.sec < T.loopNextTripSec && own.sec > 0;

// 到站了還沒有離站紀錄。own 是這輛車現在的預估
function arrivedStatus(pass, own, now) {
  const at = atBoard(pass);
  if (at === null || now - at > sec(T.giveUpSec)) return null;
  const agoSec = Math.round(Math.max(now - at, 0) / 1000);
  if (agoSec <= T.dwellSec) return { code: 'dwelling', agoSec };
  if (agoSec <= T.maybeGoneSec) return { code: 'arrived', agoSec };
  // 在起站等發車：到站後的預估說這一趟還沒走，就寫預估
  return waitingToGo(own, at) ? null : { code: 'maybeGone', agoSec };
}

// 快到的車：原本那一班是不是不在預估裡了（忽然變成很久以後也算）
const aboutToArrive = (shown, now) => shown.due - now <= sec(T.approachSec);
// 到過站、還沒有離站紀錄的車（atStop），不管原本還剩多久都算
const jumped = (shown, bus, now, atStop) => (atStop || aboutToArrive(shown, now))
  && bus.due - shown.due >= sec(T.loopNextTripSec);

// 原本那一輛現在的預估。忽然跳到很久以後的是下一趟，不算
function ownBus(shown, live, atStop, now) {
  if (shown.plate) {
    const own = live.find((b) => b.plate === shown.plate);
    return own && !jumped(shown, own, now, atStop) ? own : null;
  }
  // 沒有車牌時分不出是哪一輛，只看還有沒有差不多時間的車
  return live.find((b) => !jumped(shown, b, now)) ?? null;
}

// 記著的車現在怎麼了。依序看：有離站證明、剛到站、到站一陣子、還列不列在預估裡。
// {held} 要寫在這一列（'unseen' 是到過站、沒有離站證明、現在也沒有它的預估），{bus} 照常列出，null 表示可以換下一班
function follow(slot, live, listedPlates, now) {
  const { shown } = slot;
  if (!shown) return null;
  const pass = passOf(slot, shown.plate, now);
  // 有紀錄證明離站
  if (leftAt(pass) > shown.known) {
    return now - pass.leftAt <= sec(T.departedKeepSec) ? { held: 'departed' } : null;
  }
  const listed = shown.plate ? live.find((b) => b.plate === shown.plate) : null;
  const status = arrivedStatus(pass, listed, now);
  const arrived = atBoard(pass) !== null;
  // 剛到站的紀錄一定寫出來；「可能已離站」要這一列已經寫過它到站，或它還列著
  if (status && (status.code !== 'maybeGone' || shown.arrival || listed)) {
    // 剛到站時預估改成發車時間是正常的；之後才跳走的是下一趟，不跟著改
    if (listed && (status.code !== 'maybeGone' || !jumped(shown, listed, now, true))) {
      Object.assign(shown, { due: listed.due, listedAt: now });
    }
    return { held: 'arrived', status };
  }
  // 已經說過到站、可能離站的：預估還掛著它卻不能算了（到站前的舊預估、停在 0 太久）就換下一班。
  // 整個從預估消失的可能是開走了，照下面的規則留一會兒，等離站紀錄
  if (shown.arrival && arrived && !listed && listedPlates.has(shown.plate)) return null;
  // 沒有車牌又停在 0 太久的，不能拿別的時間當它
  const stuck = !shown.plate && shown.atZero && slot.stuck;
  // 站上等發車的時間就算和之前差很多也是它的
  const departs = arrived && waitingToGo(listed, atBoard(pass));
  const own = stuck ? null : departs ? listed : ownBus(shown, live, arrived, now);
  // 快到的車只要還列著就是這一列的車；還遠的話列最早到的
  if (own) return { bus: shown.plate && aboutToArrive(own, now) ? own : live[0] };
  if (now - shown.listedAt > sec(T.giveUpSec)) return null;
  return { held: arrived ? 'unseen' : 'missing' };
}

// ---- 一列 ----

// 搭車加走路要幾秒，不含任何等車，轉車的第二段也算進來；路線檔還沒讀到是 null
function moveSec({ walkFrom = 0, walkTo = 0, rideSec: ride, change }) {
  if (ride === undefined) return null;
  return walkSec(walkFrom) + ride + walkSec(walkTo) + (change ? change.walkSec + change.onSec : 0);
}

const base = (name, trip) => ({ name, board: trip.stopUid
  ? boardLine({ bearing: trip.bearing, across: trip.across }, { to: trip.to, subName: trip.subName }) : '', stopName: trip.stopName ?? '',
  rideStops: trip.rideStops, boardNear: trip.boardNear, alightNear: trip.alightNear,
  routeId: trip.routeId, fromIdx: trip.fromIdx, toIdx: trip.toIdx, plate: null,
  walkFrom: trip.walkFrom ?? 0, walkTo: trip.walkTo ?? 0, arriveAt: null, missed: false, missedText: '',
  moveSec: moveSec(trip),
  // 轉車的第一段：arrangeChanges 用它寫第二段
  ...(trip.change && { change: trip.change }) });

// 沒有車可指時，一列裡先用不必預約的支線，免得人白等
const preferred = (trips) => trips.find((t) => !needsBooking(t)) ?? trips[0];

export const PENDING = { waiting: '讀取中', failed: '路線資料載入失敗', blocked: '沒有資料' };

// 下一班是最早的那班；同時的取不必預約的。trip：它的支線。booked：它要預約、而這一列寫的支線不用
function nextOf(candidates, matched, shownTrip, now) {
  const booked = (trips) => needsBooking(preferred(trips)) && !needsBooking(shownTrip);
  if (candidates.length) {
    const [first] = candidates;
    const trips = candidates.filter((b) => b.due === first.due).map((b) => b.trip);
    return { sec: first.sec, nextAt: null, trip: preferred(trips), booked: booked(trips) };
  }
  const later = matched.filter((m) => m.est.nextAt > now);
  if (!later.length) return null;
  const nextAt = Math.min(...later.map((m) => m.est.nextAt));
  const trips = later.filter((m) => m.est.nextAt === nextAt).map((m) => m.trip);
  return { sec: null, nextAt, trip: preferred(trips), booked: booked(trips) };
}

// ---- 幾點到達（設計：目的地搜尋） ----

const reach = (trip, busInSec, now) => arriveAt({ now, busInSec, walkFrom: trip.walkFrom ?? 0,
  walkTo: trip.walkTo ?? 0, rideSec: trip.rideSec ?? null });

const MISSED = '走過去趕不上這班';

// bus 是 {sec, nextAt, trip}：幾秒後到上車站
const busIn = (bus, now) => bus.sec ?? (bus.nextAt - now) / 1000;

// 班次時間和寫著那班（after）隔得夠開才算另一班，太近的可能就是它
const another = (nextAt, after) => nextAt >= after + sec(T.otherBusSec);

// 在同一個地方上車。有些地方兩條支線各用各的站牌編號：同名又近在眼前的算同一個
const sameBoard = (a, b) => a.stopUid === b.stopUid || Boolean(a.stopAt && b.stopAt)
  && a.stopName === b.stopName && dist(a.stopAt, b.stopAt) <= T.stopGapM;

// 不停靠、收班、停駛的紀錄，班次時間不拿來算
const off = (est) => Boolean(FOLDED[est.stopStatus]);
// 有預估秒數的：收班（3）的是還在路上的末班車，照算；不停靠、停駛的不算
const offBus = (est) => off(est) && est.stopStatus !== 3;

// 寫著那班之後知道的班次，先到的在前：還沒開到的車（candidates）和班次時間。
// 班次時間和 live 裡同一站的哪一輛車差不多，就是那輛車，不多算一班
function laterBuses(candidates, matched, after, now, live) {
  const taken = ({ est, trip }) => live.some((b) => sameBoard(b.trip, trip)
    && Math.abs(est.nextAt - b.due) < sec(T.otherBusSec));
  const times = matched.filter((m) => !off(m.est) && m.est.nextAt > now && another(m.est.nextAt, after) && !taken(m))
    .map(({ est, trip }) => ({ sec: null, nextAt: est.nextAt, trip }));
  const buses = candidates.filter((b) => !walks(b.trip) || !offBus(b.est))
    .map((b) => ({ sec: b.sec, nextAt: null, trip: b.trip }));
  return [...buses, ...times]
    .sort((a, b) => busIn(a, now) - busIn(b, now) || needsBooking(a.trip) - needsBooking(b.trip));
}

function thatBus(bus, shownTrip, now) {
  const when = bus.sec === null ? `預計 ${clockTime(bus.nextAt)} ` : minutes(bus.sec);
  return `${when}的那班${mark(bus, shownTrip)}`;
}

// 目的地搜尋才有走路的公尺數；下面多做的判斷只給它，站到站照舊
const walks = (trip) => trip.walkFrom !== undefined;

const mark = (bus, shownTrip) => (needsBooking(bus.trip) && !needsBooking(shownTrip) ? '（需預約）' : '');

// 之後第一班在列上寫的站牌上車、又走得到的；at 是搭它幾點到
function firstCaught(trip, known, now) {
  const bus = known.find((b) => sameBoard(b.trip, trip) && !reach(b.trip, busIn(b, now), now).missed);
  return { bus, at: bus ? reach(bus.trip, busIn(bus, now), now).at : null };
}

/**
 * 寫著的車還沒開走：here 是它幾秒後到上車站，trip 是它的支線，known 是 laterBuses 的答案。
 * 走不到時用之後第一班走得到的算
 */
function arrival(trip, here, known, now) {
  const own = reach(trip, here, now);
  if (!own.missed) return { arriveAt: own.at };
  const { bus, at } = firstCaught(trip, known, now);
  return { arriveAt: at, missed: true, missedText: bus ? `${MISSED}，${thatBus(bus, trip, now)}趕得上` : MISSED };
}

/**
 * 寫著的車開走後 sub 寫的下一班：{trip, missed, at}，沒有是 null。
 * then：沒有預估紀錄時的時刻表答案
 */
function namedBus(shownTrip, { next, then, others, matched }, now) {
  const here = (trip) => sameBoard(trip, shownTrip);
  if (!next) {
    if (then?.code !== 'next') return null;
    return { trip: then.trip, missed: here(then.trip) && planGone(then, shownTrip, now), at: null };
  }
  const from = next.sec !== null ? others.filter((b) => b.sec === next.sec && !offBus(b.est))
    : matched.filter((m) => m.est.nextAt === next.nextAt && !off(m.est));
  if (!from.length) return null;
  // 同時到的裡面有在這一站上車的，就是它
  const trip = from.find((b) => here(b.trip))?.trip ?? preferred(from.map((b) => b.trip));
  return { trip, ...reach(trip, busIn(next, now), now) };
}

// 寫著的車開走或不見了。只有在列上寫的站牌上車的班次能算幾點到
function goneArrival(trip, known, named, now) {
  const { bus, at } = firstCaught(trip, known, now);
  if (!walks(trip) || !named) return { arriveAt: at };
  if (!sameBoard(named.trip, trip)) {
    const when = bus && (bus.sec === null ? `預計 ${clockTime(bus.nextAt)} ` : `${minutes(bus.sec)}後`);
    const also = bus ? `，這一站${when}有一班${mark(bus, trip)}` : '';
    return { arriveAt: at, missedText: `下一班要到「${named.trip.stopName}」搭${also}` };
  }
  // sub 寫的那班走得到，幾點到就是它的
  if (!named.missed) return { arriveAt: named.at };
  return { arriveAt: at,
    missedText: bus ? `走過去趕不上下一班，${thatBus(bus, trip, now)}趕得上` : '走過去也趕不上下一班' };
}

// 停在上車站的車幾秒後開：在等發車的照它的預估，否則現在就在站上
function standingSec(slot, live, now) {
  const { plate } = slot.shown;
  const own = live.find((b) => b.plate === plate);
  return waitingToGo(own, atBoard(passOf(slot, plate, now))) ? own.sec : 0;
}

// 時刻表的班次（latest 之前一定過站）走到時是不是都過去了
const planGone = (plan, trip, now) => walkSec(trip.walkFrom ?? 0) > (plan.latest - now) / 1000 + WALK.graceSec;

// 平常從起點開到上車站幾秒
function toBoardSec({ d, open = [] }) {
  return d / (TIMETABLE.usualKmh / 3.6) - openBetween(open, 0, d, TIMETABLE.usualKmh).savedSec;
}

// 時刻表只知道起點幾點發車。照平常車速算到上車站的時間；最慢的情形也走不到才說趕不上。
// 發車時間過了的不知道車在哪，不算幾點到
function timetableArrival(plan, now) {
  if (plan?.code !== 'next' && plan?.code !== 'due') return {};
  const { trip, code, dep, following } = plan;
  // 照平常車速，t 發車的那班幾點讓人到
  const usual = (bus, t) => reach(bus, (t - now) / 1000 + toBoardSec(bus), now);
  if (planGone(plan, trip, now)) {
    const later = following && usual(following, plan.next);
    if (!later || later.missed) return { missed: true, missedText: MISSED };
    return { arriveAt: later.at, missed: true, missedText: `${MISSED}，下一班${mark({ trip: following }, trip)}趕得上` };
  }
  if (code === 'due') return {};
  return { arriveAt: usual(trip, dep).at };
}

const FOLDED = { 2: 'skipped', 3: 'ended', 4: 'closed' };

// 沒有車可列時，照站牌狀態。from：給出這個狀態或時間的那些
function noBus(matched, now) {
  const waiting = matched.filter(({ est: e }) => !FOLDED[e.stopStatus] && (e.stopStatus === 1 || e.nextAt > now));
  if (waiting.length) {
    const times = waiting.map((m) => m.est.nextAt).filter((t) => t > now);
    const nextAt = times.length ? Math.min(...times) : null;
    const from = nextAt === null ? waiting : waiting.filter((m) => m.est.nextAt === nextAt);
    return { code: 'notYet', est: { nextAt }, group: 'notYet', order: nextAt ?? Infinity, from };
  }
  const open = matched.filter((m) => !FOLDED[m.est.stopStatus]);
  if (open.length) return { code: 'unknown', est: null, group: 'rest', order: 0, from: open };
  const least = Math.min(...matched.map((m) => m.est.stopStatus));
  return { code: FOLDED[least], est: null, group: 'rest', order: 0,
    from: matched.filter((m) => m.est.stopStatus === least) };
}

// ---- 沒有任何預估紀錄時看時刻表 ----

// planOf 的答案，加上 trip：出自哪一條支線。沒有根據時是 null
function planFor(trips, slot, now) {
  // 預約制的支線沒有時刻表是常態，不因為它就不敢說
  const counted = trips.filter((t) => t.timetable || !needsBooking(t));
  const plan = planOf(counted.map((t) => ({ timetable: t.timetable, d: t.d, open: t.open, seen: slot.seen.filter((s) => s.subUid === t.subUid) })), now);
  if (!plan) return null;
  // 有支線沒有時刻表：不知道它還有沒有車，不能說末班過了或未營運
  if (!['next', 'due'].includes(plan.code) && counted.some((t) => !t.timetable)) return null;
  const trip = counted[plan.line];
  // 只看在同一個站牌上車的支線
  const latest = Math.max(...[...plan.latestBy ?? []].filter(([line]) => sameBoard(counted[line], trip))
    .map(([, t]) => t));
  // 下一個發車時間裡，也在這一站上車的支線
  const following = preferred(plan.nextLines.map((line) => counted[line]).filter((t) => sameBoard(t, trip)));
  return { ...plan, trip, latest, following };
}

function timetableRow(key, name, plan, trips, now) {
  const soon = plan?.code === 'next' || plan?.code === 'due';
  const row = { key, ...base(name, soon ? plan.trip : preferred(trips)), group: soon ? 'notYet' : 'rest',
    // 假日班次不同的不收合：今天如果是國定假日，可能還有車
    fold: (plan?.code === 'ended' || plan?.code === 'closed') && !plan.holiday, order: soon ? plan.dep : 0, byTimetable: Boolean(plan) };
  return words({ ...row, ...timetableArrival(plan, now) }, planText(plan));
}

const status = (code, fields) => ({ code, agoSec: null, stopsLeft: null, etaSec: null, atStop: null,
  maybeNear: false, ...fields });

function words(row, text) {
  return { ...row, main: text.main, sub: text.sub, icon: text.icon };
}

function rowFor(key, trips, { ests, evts, memory, now }) {
  const ready = trips.filter((t) => t.state === 'ready');
  const { name } = trips[0];
  if (!ready.length) {
    // 寫哪一種狀態看讀到路線檔的那條，和寫哪一條支線分開
    const { state } = trips.find((t) => t.stopUid) ?? trips[0];
    const trip = preferred([...trips.filter((t) => t.stopUid), ...trips]);
    const group = state === 'waiting' ? 'eta' : 'rest';
    return { key, ...base(name, trip), group, fold: false, order: Infinity, main: PENDING[state],
      sub: '', icon: state === 'waiting' ? 'loading' : 'unknown' };
  }
  if (!memory.has(key)) memory.set(key, { passes: new Map(), seen: [], zeros: new Map(), stuck: false, shown: null, ranAt: now });
  const slot = memory.get(key);
  // 很久沒更新（離開畫面、手機鎖住）：之前寫著的車不再算數，經過的紀錄留著
  if (now - slot.ranAt > sec(T.giveUpSec)) slot.shown = null;
  slot.ranAt = now;
  remember(slot, ready, evts);
  const matched = ests.map((est) => ({ est, trip: tripFor(est, ready) })).filter((m) => m.trip);
  rememberZeros(slot, matched, now);
  slot.stuck = matched.some(({ est }) => !est.plate && est.sec !== null && usedUp(slot, est, now));
  const live = liveBuses(matched, slot, now);
  // undefined：這一站有預估紀錄，不看時刻表
  const plan = matched.length ? undefined : planFor(ready, slot, now);

  // 記著的車指著當時的 trip：換回這次的，走路時間才是現在的
  if (slot.shown) slot.shown.trip = ready.find((t) => t.routeId === slot.shown.trip.routeId) ?? slot.shown.trip;
  let found = follow(slot, live, new Set(matched.map((m) => m.est.plate)), now);
  if (!found) slot.shown = null;
  // 站上有別輛車時改列它（正在寫剛離站或狀態不明的列，等寫完）
  if (!found?.held) {
    const bus = standingBus(slot, live, now) ?? found?.bus ?? live[0] ?? null;
    found = null;
    if (bus) {
      if (slot.shown && slot.shown.plate === bus.plate) {
        Object.assign(slot.shown, { due: bus.due, listedAt: now, trip: bus.trip });
      } else slot.shown = take(slot, bus, now);
      const arrived = arrivedStatus(passOf(slot, bus.plate, now), bus, now);
      Object.assign(slot.shown, { arrival: Boolean(arrived), atZero: bus.due <= now });
      found = arrived ? { held: 'arrived', status: arrived } : { bus };
    }
  }

  if (found?.held) {
    const { shown } = slot;
    // live 裡有原本那輛的話，是它的下一趟
    const there = found.held === 'arrived' || found.held === 'unseen';
    const others = there ? live.filter((b) => !b.plate || b.plate !== shown.plate) : live;
    const next = nextOf(others, matched, shown.trip, now);
    const then = plan ? { ...plan, booked: needsBooking(plan.trip) && !needsBooking(shown.trip) } : null;
    const say = (code, fields) => statusText(status(code, fields), { next, plan: then });
    const standing = found.held === 'arrived' && found.status.code !== 'maybeGone';
    const walking = walks(shown.trip);
    // 有紀錄證明離站了，班次時間不會是寫著的那班
    const after = walking && found.held === 'departed' ? -Infinity : shown.due;
    const known = laterBuses(others, matched, after, now, walking ? live : []);
    const times = standing ? arrival(shown.trip, standingSec(slot, live, now), known, now)
      : goneArrival(shown.trip, known, namedBus(shown.trip, { next, then, others, matched }, now), now);
    const row = { key, ...base(name, shown.trip), group: 'eta', fold: false, order: shown.due,
      plate: shown.plate, ...times };
    if (found.held === 'arrived') {
      shown.arrival = true;
      return words(row, say(found.status.code, found.status));
    }
    if (found.held === 'unseen') return words(row, say('maybeGone'));
    const gone = say('departed');
    return words(row, found.held === 'departed' ? { main: '剛離站', sub: gone.sub, icon: 'departed' }
      : { main: '狀態不明，點開查看', sub: gone.sub, icon: 'unknown' });
  }

  if (found) {
    const { bus } = found;
    const after = live.filter((b) => b !== bus && b.due >= bus.due && (!bus.plate || b.plate !== bus.plate));
    const times = walks(bus.trip) && offBus(bus.est) ? {}
      : arrival(bus.trip, bus.sec, laterBuses(after, matched, bus.due, now, walks(bus.trip) ? live : []), now);
    const row = { key, ...base(name, bus.trip), group: 'eta', fold: false, order: bus.due, plate: bus.plate, ...times };
    return words(row, statusText(status('moving', { etaSec: bus.sec, stopsLeft: bus.est.left })));
  }

  // 讀到的支線沒有車可列，但還有支線讀不到：不能說這一列沒有車
  const unread = preferred(trips.filter((t) => t.state === 'failed'));
  if (unread) {
    return { key, ...base(name, unread), group: 'rest', fold: false, order: Infinity, main: PENDING.failed,
      sub: '', icon: 'unknown' };
  }

  if (plan !== undefined) return timetableRow(key, name, plan, ready, now);

  const none = noBus(matched, now);
  // 上車側和是否需預約要跟著給出這個狀態的支線；沒有任何回答時才在全部裡挑
  const shownTrip = preferred(none.from.length ? none.from.map((m) => m.trip) : ready);
  // skipped：交管不停靠，隨時會恢復，不算今天沒車了
  const row = { key, ...base(name, shownTrip), group: none.group, fold: none.code in { skipped: 1, ended: 1, closed: 1 },
    order: none.order, ...(none.code === 'skipped' && { skipped: true }) };
  const nextAt = none.est?.nextAt;
  // 尚未發車但有班次時間的，也是還沒到的一班
  const times = nextAt ? arrival(shownTrip, (nextAt - now) / 1000,
    laterBuses([], matched, nextAt, now, walks(shownTrip) ? live : []), now) : {};
  return words({ ...row, ...times }, statusText(status(none.code), { est: none.est }));
}

const rank = (row) => ({ eta: 0, notYet: 1, rest: row.fold ? 3 : 2 })[row.group];
const byOrder = (a, b) => (a === b ? 0 : a < b ? -1 : 1);
// 目的地搜尋：有到達時間的在前、早到的在前，收合的仍在最下面
const byArrival = (a, b) => a.fold - b.fold || (a.arriveAt === null) - (b.arriveAt === null)
  || byOrder(a.arriveAt, b.arriveAt);

/**
 * 每個（來源、路線名、方向）一列，依顯示順序。memory 由呼叫端保存，這裡更新。
 * trips 的 state：'ready' 或還不能查的 'waiting'、'failed'、'blocked'。
 */
export function listRows({ trips, ests, evts, memory, now }) {
  const groups = new Map();
  for (const trip of trips) {
    const key = `${trip.src}|${trip.name}|${trip.dir}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(trip);
  }
  // 有走路的公尺數就是目的地搜尋；站到站的順序不變
  const walking = trips.some((t) => t.walkFrom !== undefined);
  return [...groups]
    .map(([key, list]) => rowFor(key, list, { ests, evts, memory, now }))
    .sort((a, b) => (walking && byArrival(a, b))
      || rank(a) - rank(b) || byOrder(a.order, b.order) || collator.compare(a.name, b.name));
}
