// 決定每輛車要顯示什麼狀態（設計 4.3、4.6）。now 由呼叫端傳入。
import { T, SPEED } from '../config.js';
import { currentStop, stopsLeft, estimate, mayReach } from './tracks.js';
import { ringSize, lineLength, mod } from './place.js';

const NO_BUS = { 1: 'notYet', 2: 'skipped', 3: 'ended', 4: 'closed' };
const ageSec = (t, now) => Math.max(now - t, 0) / 1000;

/** 預估秒數從資料時間起倒數，最低 0；沒有預估時為 null。 */
export function etaNow(est, now) {
  if (!est || est.sec === null) return null;
  return Math.max(Math.round(est.sec - ageSec(est.t, now)), 0);
}

// 循環路線：要比遠距速度還快才做得到的預估，是上一圈留下的
function leftover(track, est) {
  if (track.toBoard <= 0 || est.sec === null) return false;
  const sec = (est.t + est.sec * 1000 - track.t) / 1000;
  return track.toBoard > Math.max(sec, 0) * (SPEED.farInterCityKmh / 3.6);
}

export function trackStatus({ route, boardIdx, track, est, now }) {
  const result = (code, fields) => ({ code, agoSec: null, stopsLeft: null, etaSec: null, atStop: null,
    maybeNear: false, ...fields });

  // 這輛車自己的預估還很久：指的是下一趟
  const nextTrip = Boolean(est?.plate) && est.plate === track?.plate && etaNow(est, now) >= T.loopNextTripSec;

  if (!track || (track.left && nextTrip)) {
    const code = NO_BUS[est?.stopStatus];
    if (code) return result(code);
    const etaSec = est?.stopStatus === 0 ? etaNow(est, now) : null;
    return etaSec === null ? result('unknown') : result('moving', { etaSec });
  }

  const cur = currentStop(track, route);
  const atStop = cur < 0 ? null : cur;
  // 只有另一個方向的紀錄：follower 照樣當它走了（code 不變），但沒有離站證據，字和圖不能這樣說（turned）
  if (track.left && !track.gone) return result('departed', { atStop, turned: true });

  let bus = track;
  if (track.gone) {
    if (!(route.loop && nextTrip)) {
      const { at } = track.gone;
      return result('departed', { agoSec: at === null ? null : Math.round(ageSec(at, now)), atStop });
    }
    // 下一圈：離本站還有多一整圈
    bus = { ...track, toBoard: track.toBoard + lineLength(route), arrivedAt: null, passed: 0 };
  }

  // 別輛車的預估不能拿來說這輛車
  const mine = est && (!est.plate || est.plate === bus.plate) ? est : null;
  const unsure = bus.unsure;
  const left = unsure ? null : Math.max(stopsLeft(bus, route, boardIdx), 0);
  const stale = !unsure && route.loop && mine !== null && leftover(bus, mine);
  let etaSec = stale ? null : etaNow(mine, now);
  // 分不出車在哪時，不能用預估說它快到了
  if ((unsure || bus.doubt) && etaSec !== null && etaSec <= T.approachSec) etaSec = null;
  const coming = (code, fields) => result(code, { stopsLeft: left, etaSec, atStop, ...fields });

  const silent = ageSec(bus.seen, now);
  const age = ageSec(bus.t, now);
  const quiet = () => {
    if (silent > T.lostSec) return coming('lost', { agoSec: Math.round(silent) });
    if (silent > T.noSignalSec) {
      const maybeNear = !unsure && mayReach(bus, route, now, bus.toBoard);
      return coming('noSignal', { agoSec: Math.round(silent), maybeNear });
    }
    return null;
  };
  if (unsure) return quiet() ?? coming('moving');

  if (bus.arrivedAt !== null) {
    const since = ageSec(bus.arrivedAt, now);
    const agoSec = Math.round(since);
    const after = bus.pos !== null && bus.pos.t > bus.arrivedAt;
    if (after && bus.passed === 1) return coming('maybeGone', { agoSec });
    if (since <= T.dwellSec) return coming('dwelling', { agoSec });
    // 之後的定位仍在站邊（例如在起點站等發車），不能說它可能走了
    const stillThere = after && ageSec(bus.pos.t, now) <= T.staleNearSec && Math.abs(bus.toBoard) <= T.passedM;
    return coming(since <= T.maybeGoneSec || stillThere ? 'arrived' : 'maybeGone', { agoSec });
  }

  if (bus.toBoard < -T.crossedM) return coming('maybeGone');
  const lost = quiet();
  if (lost) return lost;
  if (bus.doubt) return coming('moving', { stopsLeft: null });

  if (left <= 1 && age <= T.staleNearSec) {
    const moved = estimate(bus, route, now, null).d - bus.d;
    if (bus.toBoard - moved <= T.approachM || (etaSec !== null && etaSec <= T.approachSec)) {
      return coming('approaching');
    }
  }

  if (age > (left <= T.nearStops ? T.staleNearSec : T.staleSec)) {
    return coming('stale', { agoSec: Math.round(age), maybeNear: mayReach(bus, route, now, bus.toBoard) });
  }
  return coming('moving');
}

export function routeStatus({ route, track, now }) {
  if (!track) return { code: 'finished', agoSec: null, atStop: null, nextStop: null };
  const cur = currentStop(track, route);
  const count = route.stops.length;
  let nextStop = cur + 1 < count ? cur + 1 : null;
  // 循環路線繞回開頭
  if (route.loop) nextStop = (mod(cur, ringSize(route)) + 1) % count;
  const result = (code, agoSec = null, atStop = null) => ({ code, agoSec, atStop, nextStop });

  const silent = ageSec(track.seen, now);
  if (track.duty === 2 || track.left || silent > T.finishedSec) return result('finished');
  if (silent > T.lostSec) return result('lost', Math.round(silent));
  if (silent > T.noSignalSec) return result('noSignal', Math.round(silent));
  const age = ageSec(track.t, now);
  if (age > T.staleSec) return result('stale', Math.round(age));
  if (track.evt?.type === 'arrive' && ageSec(track.evt.t, now) <= T.dwellSec) {
    return result('dwelling', Math.round(ageSec(track.evt.t, now)), track.evtIdx);
  }
  return result('moving');
}
