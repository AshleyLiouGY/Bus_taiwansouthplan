// 跟著一輛車（以車牌區分）：選車、一直跟、有新資料為憑才換下一班，理由留在 last。時間一律是毫秒。
// 規則編號 R1–R35 分段對應。原則：只憑新資料換車，不換成「沒有」；顯示的內容一定是在說這輛車。
import { T } from '../config.js';
import { updateTracks } from './tracks.js';
import { trackStatus, etaNow } from './status.js';
import { lineLength } from './place.js';

const records = (list) => (Array.isArray(list) ? list.filter((r) => Number.isFinite(r?.t)) : []);
const noDir = (dir) => dir === null || dir === 255;
const over = (since, sec, now) => now - since > sec * 1000;
// 預估倒數到 0 的時間；沒有秒數時為 null
const zeroTime = (est) => (est && est.sec !== null ? est.t + est.sec * 1000 : null);
// 歸零太久的預估
const usedUp = (zeroAt, now) => zeroAt !== null && over(zeroAt, T.maybeGoneSec, now);
const nearBoard = (track) => Math.abs(track.toBoard) <= T.passedM;
const posSinceArrival = (track) => track.arrivedAt !== null && track.pos !== null && track.pos.t > track.arrivedAt;

// 最後確知這輛車在本站的時間：進站，或之後還在站邊的定位
function seenAtStop(track) {
  if (!track || track.arrivedAt === null) return null;
  return posSinceArrival(track) && nearBoard(track) ? track.pos.t : track.arrivedAt;
}

export function createFollower({ route, boardIdx, plate = null }) {
  const stop = route.stops[boardIdx];
  // 本站站牌在這條路線上每一次出現的站序
  const seqs = route.stops.filter((s) => s.uid === stop.uid).map((s) => s.seq);

  let tracks = new Map();
  let ests = null; // 本站最新一批預估；null 表示還沒收到
  let batch = 0;
  const answeredAt = { pos: -Infinity, evts: -Infinity, ests: -Infinity };
  const givenUp = new Map(); // 車牌 → {records, kind, batch}
  const trips = new Map(); // 在下一圈或下一趟的車牌 → {at: 憑哪個時刻的預估}（R28）
  const heard = new Map(); // 車牌 → 收過的不同紀錄和定位
  const seen = []; // 到過或過了本站的車 {t, d: 離第一站幾公尺}，一輛一趟一筆，給時刻表扣班次用
  const noted = new Set(); // 這一趟記過的車牌
  let bus = null;
  let last = null;
  let mode = 'far';
  let wantsEst = false;
  let newly = false; // 這次呼叫換了車
  let movedAt = -Infinity; // 上一次定位或進離站的回應
  let gap = false; // 中間很久沒回應，下一次定位回應時重新判斷（R21）

  const fresh = (kind, now) => now - answeredAt[kind] <= T.answerFreshSec * 1000;

  // ---- 資料 ----

  const atStop = (e) => e.stopUid === stop.uid && e.subUid === route.subUid
    && (noDir(route.dir) ? noDir(e.dir) : e.dir === route.dir)
    && (seqs.length < 2 || !seqs.includes(e.seq) || e.seq === stop.seq);

  // 每次查詢都會重複送舊紀錄，內容沒看過的才算新的
  function note(list) {
    for (const r of list) {
      if (!heard.has(r.plate)) heard.set(r.plate, new Set());
      heard.get(r.plate).add(`${r.t} ${r.type ?? ''} ${r.stopUid ?? ''}`);
    }
  }
  const recordCount = (p) => heard.get(p)?.size ?? 0;

  function receive({ pos, evts, ests: list }, now) {
    for (const [kind, data] of Object.entries({ pos, evts, ests: list })) {
      if (Array.isArray(data)) answeredAt[kind] = now;
    }
    if (Array.isArray(pos) || Array.isArray(evts)) {
      if (Number.isFinite(movedAt) && now - movedAt > T.lostSec * 1000) gap = true;
      movedAt = now;
    }
    const newPos = records(pos);
    const newEvts = records(evts);
    note(newPos);
    note(newEvts);
    if (newPos.length || newEvts.length) {
      tracks = updateTracks(tracks, { route, pos: newPos, evts: newEvts, boardIdx });
      noteSeen();
    }
    if (Array.isArray(list)) {
      ests = records(list).filter(atStop);
      batch += 1;
      wantsEst = false;
    }
    markTrips(now);
  }

  // 第一次看出車到過或過了本站時記下來。放掉的車也記
  function noteSeen() {
    for (const [p, track] of tracks) {
      if (track.unsure || track.left) continue;
      // 起站的到站是在等發車
      const arrived = boardIdx > 0 ? track.arrivedAt : null;
      const past = Boolean(track.gone) || track.toBoard < -T.passedM;
      if (arrived === null && !past) {
        if (track.toBoard > T.passedM) noted.delete(p); // 回到本站之前：下一趟
        continue;
      }
      if (noted.has(p)) continue;
      const at = arrived ?? track.gone?.at ?? null;
      // 沒有本站的紀錄時，用看到它在後面的那一筆
      if (at === null && !(track.d > stop.d)) continue;
      seen.push({ t: at ?? track.t, d: (at === null ? track.d : stop.d) - route.stops[0].d });
      noted.add(p);
    }
  }

  // ---- 下一圈或下一趟（R16、R28、R30、R31、R34、R35） ----

  // 「已離站」和「在下一圈或下一趟」只在這裡分辨，其他地方一律問 nextTrip。
  // 已離站（或在別的方向）的車，離站後的預估還列著 300 秒以上，就是在下一圈或下一趟。之後倒數剩多少、
  // 當初為什麼放掉它都不影響，直到定位不再是離站，或又有更晚的離站。
  // 比的是資料時間和列出時的秒數，所以預估和離站誰先收到都一樣；離站時間不明時，最新一批都算，
  // 但那批要夠新：很久以前（例如鎖住手機之前）收到的，說的是上一趟（R35）。這只管能不能認定，已認定的不會因為那批變舊而取消
  const goneBefore = (track, t) => Boolean(track?.gone || track?.left) && t > (track.gone?.at ?? -Infinity);
  const longWait = (est) => est !== null && est.sec >= T.loopNextTripSec;

  function markTrips(now) {
    for (const [p, trip] of trips) if (!goneBefore(tracks.get(p), trip.at)) trips.delete(p);
    for (const est of ests ?? []) {
      const track = tracks.get(est.plate);
      const dated = Number.isFinite(track?.gone?.at);
      if (!trips.has(est.plate) && longWait(est) && goneBefore(track, est.t) && (dated || fresh('ests', now))) {
        trips.set(est.plate, { at: est.t });
      }
    }
  }
  const nextTrip = (p) => trips.get(p) ?? null;

  // 只靠預估：沒有定位；或在下一趟（later），而定位還停在上一趟（循環線的下一圈仍看定位）
  const estimateOnly = (track, later) => !track || (later && (track.left || !route.loop));

  // 沿路線到本站還有多遠：已過站的要再繞一整圈（R27）
  const ahead = (track) => track.toBoard + (track.gone ? lineLength(route) : 0);

  function tripStatus(track, est, now) {
    const coming = estimateOnly(track, true) ? null
      : { ...track, gone: null, arrivedAt: null, passed: 0, toBoard: ahead(track) };
    return statusWith(coming, est, now);
  }

  const sorted = (now) => {
    const sec = (e) => etaNow(e, now) ?? Infinity;
    return [...(ests ?? [])].sort((a, b) => sec(a) - sec(b) || 0);
  };
  const ownEst = (p, now) => sorted(now).find((e) => e.plate === p) ?? null;
  const unplated = (now) => sorted(now).find((e) => !e.plate && !usedUp(zeroTime(e), now)) ?? null;
  const statusWith = (track, est, now) => trackStatus({ route, boardIdx, track, est, now });
  // 任何一輛車的狀態都從這裡算，跟著的和其他的一樣。已離站又不是下一趟的不看預估，
  // 舊預估或下一趟的預估才不會蓋掉離站
  function carStatus(track, est, later, now) {
    if (later) return tripStatus(track, est, now);
    return statusWith(track, track?.gone || track?.left ? null : est, now);
  }
  const statusOf = (p, now, est = ownEst(p, now)) => carStatus(tracks.get(p) ?? null, est, Boolean(nextTrip(p)), now);

  // ---- 跟著的車自己的狀態（R1–R3） ----

  // trip：選上時它已在下一圈或下一趟，之前的到站不算（R17）。離站前就跟著的車，保留期間仍是離站（R3）
  const follow = (p, now) => {
    const trip = nextTrip(p);
    return { plate: p, trip, tripFrom: trip ? now : -Infinity, listed: false, listedAt: null, zeroAt: null,
      wasZero: false, departedAt: null, maybeGoneAt: null, atStopAt: trip ? null : seenAtStop(tracks.get(p)) };
  };
  const onTrip = () => bus.trip !== null && nextTrip(bus.plate) === bus.trip;

  // 自己的預估；從沒列過它的車牌時才借用沒車牌的
  function busEstimate(track, now) {
    const own = ownEst(bus.plate, now);
    if (own) {
      bus.listed = true;
      bus.listedAt = answeredAt.ests;
    }
    bus.listedAt ??= ests ? answeredAt.ests : null;
    // zeroAt 是預估歸零的時間（可能還沒到）。已經歸零後，之後的批次仍是 0 也從第一次歸零算起
    const zero = zeroTime(own);
    if (zero !== null) {
      bus.zeroAt = zero > now ? zero : Math.min(bus.zeroAt ?? zero, zero);
      bus.wasZero = zero <= now;
    }
    if (own) return estimateOnly(track, onTrip()) && usedUp(bus.zeroAt, now) ? null : own;
    return bus.listed ? null : unplated(now);
  }

  function look(now) {
    const track = tracks.get(bus.plate) ?? null;
    const own = ownEst(bus.plate, now);
    const est = busEstimate(track, now);
    const status = carStatus(track, est, onTrip(), now);
    rememberAtStop(track, status);
    return { track, own, est: status.code === 'departed' ? null : est, status };
  }

  function rememberAtStop(track, { code }) {
    if (!track || track.arrivedAt === null || track.arrivedAt < bus.tripFrom) return;
    const there = (code === 'dwelling' || code === 'arrived') && posSinceArrival(track) && nearBoard(track);
    bus.atStopAt = Math.max(bus.atStopAt ?? 0, there ? track.pos.t : track.arrivedAt);
  }

  // ---- 選車（R5–R7） ----

  // 放棄過的車：下一趟（不論當初為什麼放掉，R33）、列著很久以後才到、失去消息後又列出剩下的時間，
  // 或有新資料顯示它還沒走（含停在站上）
  function allowedAgain(p, now) {
    const gave = givenUp.get(p);
    if (!gave || nextTrip(p)) return true;
    const est = ownEst(p, now);
    if (longWait(est)) return true;
    if ((gave.kind === 'lost' || gave.kind === 'unlisted') && batch > gave.batch && etaNow(est, now) > 0) return true;
    return tracks.has(p) && recordCount(p) > gave.records
      && !['departed', 'maybeGone', 'lost'].includes(statusOf(p, now).code);
  }

  function eligible(p, now) {
    const track = tracks.get(p);
    if (track?.duty === 2 || !allowedAgain(p, now)) return false;
    if (!track) return !usedUp(zeroTime(ownEst(p, now)), now);
    if (over(track.seen, T.finishedSec, now)) return false;
    // 下一圈或下一趟：上一趟的離站和到站不算
    if (nextTrip(p)) return !(estimateOnly(track, true) && usedUp(zeroTime(ownEst(p, now)), now));
    const { code } = statusOf(p, now);
    if (code === 'departed') return false;
    const there = seenAtStop(track);
    return !(code === 'maybeGone' && there !== null && over(there, T.giveUpSec, now));
  }

  // 依離本站的距離排序
  const byDistance = (list) => list.sort((a, b) => a.toBoard - b.toBoard).map((t) => t.plate);

  // R7a：已經在站上或快到的車
  function allStanding(now, skip) {
    if (!fresh('pos', now)) return [];
    return byDistance([...tracks.values()].filter((t) => !skip.has(t.plate) && eligible(t.plate, now)
      && ['approaching', 'dwelling', 'arrived'].includes(statusOf(t.plate, now).code)));
  }
  const standing = (now, skip) => allStanding(now, skip)[0] ?? null;

  // R7b：本站預估裡最早的車
  function listed(now, skip) {
    if (!fresh('ests', now)) return null;
    return sorted(now).find((e) => e.plate && !skip.has(e.plate) && eligible(e.plate, now))?.plate ?? null;
  }

  // R7c：上游最近的車
  function upstream(now, skip) {
    if (!fresh('pos', now)) return null;
    // 已離站的不合資格，剩下的只要排除下一圈或下一趟的
    return byDistance([...tracks.values()].filter((t) => !skip.has(t.plate) && t.toBoard >= 0 && !nextTrip(t.plate)
      && !t.unsure && now - t.seen <= T.lostSec * 1000 && eligible(t.plate, now)))[0] ?? null;
  }

  function choose(now, skip) {
    if (!ests) return null;
    return standing(now, skip) ?? listed(now, skip) ?? upstream(now, skip);
  }

  function take(p, now) {
    bus = p ? follow(p, now) : null;
    if (p) {
      givenUp.delete(p);
      newly = true;
    }
  }

  // ---- 放手（R8、R9、R19、R21–R24） ----

  // 跟著的這輛以外、站上或快到的車（R7a）
  const otherStanding = (now) => allStanding(now, new Set(bus ? [bus.plate] : []));

  // 離站、可能已離站、失去訊號：這輛車會留下的 last、時間到了沒（due）、
  // 能不能因為站上來了別輛就提早放手（early）。其他狀態回傳 null
  function leaving({ track, status }, now) {
    if (status.code === 'departed') {
      if (bus.departedAt === null) {
        bus.departedAt = now;
        wantsEst = true;
      }
      const at = track?.gone?.at ?? null;
      const due = now - Math.min(at ?? bus.departedAt, bus.departedAt) >= T.departedKeepSec * 1000;
      // 只是改報另一個方向的，上一班那行不能說它離站
      const turned = status.turned ? { turned: true, plate: bus.plate } : null;
      return { last: { kind: 'departed', at, ...turned }, due, early: true };
    }
    if (status.code === 'maybeGone') {
      bus.maybeGoneAt ??= now;
      const since = bus.atStopAt ?? bus.maybeGoneAt;
      // 到過站的車，要有夠晚的定位回應：那時本該看得到更新的位置
      const due = fresh('pos', now) && over(since, T.giveUpSec, now)
        && (bus.atStopAt === null || answeredAt.pos - since > T.staleNearSec * 1000);
      // 提早放手要等變成可能已離站之後的定位回應（R29）
      return { last: { kind: 'maybeGone', at: since }, due, early: answeredAt.pos >= bus.maybeGoneAt };
    }
    return status.code === 'lost' ? { last: { kind: 'lost', at: track.seen }, due: false, early: true } : null;
  }

  // 只靠預估跟的車：歸零太久，或從預估消失
  function estimateReason({ track, own }, now) {
    if (!estimateOnly(track, onTrip()) || !fresh('ests', now)) return null;
    if (bus.zeroAt !== null && over(bus.zeroAt, T.giveUpSec, now)) return { kind: 'lost', at: bus.zeroAt };
    if (own || !over(bus.listedAt, T.giveUpSec, now)) return null;
    return { kind: bus.wasZero ? 'lost' : 'unlisted', at: bus.listedAt };
  }

  // 很久沒看之後：別輛明顯較近就換，不宣稱原來那輛離站了（R21，只有循環線）。
  // 已知離站的由保留期決定（R32）
  function passedBy({ track, status }, now) {
    if (!track || ['approaching', 'dwelling', 'arrived', 'departed'].includes(status.code)) return null;
    const other = tracks.get(choose(now, new Set([bus.plate])));
    return other && ahead(other) < ahead(track) ? { kind: 'resumed', at: null } : null;
  }

  function reasonToLeave(view, now, rejudge) {
    const { track, status: { code } } = view;
    if (code !== 'departed') {
      bus.departedAt = null;
      if (track?.duty === 2) return { kind: 'ended', at: now };
      if (fresh('pos', now) && track && !track.left && over(track.seen, T.finishedSec, now)) {
        return { kind: 'lost', at: track.seen };
      }
    }
    if (code !== 'maybeGone') bus.maybeGoneAt = null;
    const way = leaving(view, now);
    // 時間到了，或站上已經來了別輛
    if (way && (way.due || (way.early && otherStanding(now).length))) return way.last;
    return estimateReason(view, now) ?? (rejudge ? passedBy(view, now) : null);
  }

  // 放手並換車。R9：沒有別輛可換、預估又不新時先留著（收班除外），回傳 false
  function letGo(reason, now, dropped) {
    const { plate: old } = bus;
    const before = givenUp.get(old);
    givenUp.set(old, { records: recordCount(old), kind: reason.kind, batch });
    // 因為別輛較近而放手的，這次不能又選回它
    if (reason.kind === 'resumed') dropped.add(old);
    const other = choose(now, dropped);
    wantsEst = true;
    if (!other && reason.kind !== 'ended' && !fresh('ests', now)) {
      if (before) givenUp.set(old, before);
      else givenUp.delete(old);
      return false;
    }
    last = reason;
    // 離站的車若已在下一圈或下一趟，同一次就能再選
    if (reason.kind !== 'departed') dropped.add(old);
    take(other, now);
    return true;
  }

  // ---- 其餘欄位（R10–R12） ----

  function nextBus(view, used, now) {
    const list = sorted(now);
    const kept = view?.status.code === 'departed';
    const coming = (e) => {
      if (!e.plate) return true;
      // 剛離站的車只有下一圈或下一趟能當下一班
      if (e.plate === bus?.plate) return kept && view.track?.duty !== 2 && nextTrip(e.plate) !== null;
      return eligible(e.plate, now) && statusOf(e.plate, now, e).code !== 'maybeGone';
    };
    const found = list.find((e) => e !== used && e.sec !== null && !usedUp(zeroTime(e), now) && coming(e));
    if (found) return found;
    // 只拿班次時間：紀錄裡的車和秒數可能是不能選的車
    const timetable = list.find((e) => e.nextAt > now);
    return timetable ? { ...timetable, plate: null, sec: null } : null;
  }

  function setMode(status) {
    if (!bus || newly || wantsEst || ['departed', 'maybeGone', 'lost'].includes(status.code)) mode = 'far';
    else if (status.stopsLeft !== null && status.code !== 'noSignal') {
      mode = status.stopsLeft <= T.nearStops ? 'near' : 'far';
    }
  }

  return {
    update({ pos, evts, ests: list, now }) {
      newly = false;
      receive({ pos, evts, ests: list }, now);
      // 指定的車牌一開始就跟；其他要等到第一批預估
      if (plate) {
        take(plate, now);
        plate = null;
      }
      if (!bus) take(choose(now, new Set()), now);

      let view = null;
      const dropped = new Set();
      // 只判斷一次：缺口後第一個有定位回應的呼叫
      let rejudge = gap && Array.isArray(pos) && route.loop && !newly;
      if (Array.isArray(pos)) gap = false;
      while (bus) {
        view = look(now);
        const reason = reasonToLeave(view, now, rejudge);
        rejudge = false;
        if (!reason || !letGo(reason, now, dropped)) break;
        view = null;
      }

      // 改報另一個方向的車又回到這個方向：上一班那句話不再成立
      if (last?.turned) {
        const back = tracks.get(last.plate);
        if (back && !back.left) last = back.gone ? { kind: 'departed', at: back.gone.at } : null;
      }

      const est = view ? view.est : unplated(now);
      const status = view ? view.status : statusWith(null, est, now);
      setMode(status);
      // 站上的其他車全部寫出來，不論跟著的車是什麼狀態（R18、R25）
      const others = otherStanding(now).map((p) => ({ plate: p, code: statusOf(p, now).code }));
      // est 是 status 用的那筆預估；noRecord 是查到了預估、這一站卻沒有任何紀錄
      return { status, boardIdx, track: view?.track ?? null, plate: bus?.plate ?? null, est, next: nextBus(view, est, now),
        others, last, mode, wantsEst, noRecord: ests !== null && !ests.length, seen };
    },
  };
}
