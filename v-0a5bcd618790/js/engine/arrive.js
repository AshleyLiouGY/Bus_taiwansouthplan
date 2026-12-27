// 大約幾點到達、走到上車站趕不趕得上。不碰畫面，現在時間由呼叫端傳入
import { WALK, SPEED } from '../config.js';
import { lineLength } from './place.js';
import { openStretches, openBetween } from './open.js';

/** 直線 m 公尺要走幾秒。實際的路比直線長。 */
export const walkSec = (m) => (m * WALK.detour) / (WALK.kmh / 3.6);

// 沿路線 m 公尺要開幾秒。國道客運過了市區那一段開得快；其他的車在很長沒有站的路段開得快，少開 savedSec 秒
export function driveSec(m, src, savedSec = 0) {
  const at = (d, kmh) => d / (kmh / 3.6);
  if (src !== 'InterCity') return at(m, SPEED.defaultKmh) - savedSec;
  const { nearM, nearKmh, farKmh } = SPEED.interCityRide;
  return at(Math.min(m, nearM), nearKmh) + at(Math.max(m - nearM, 0), farKmh);
}

/** 從第 fromIdx 站搭到第 toIdx 站幾秒；路線檔沒有每站的公尺數時是 null。 */
export function rideSec(route, fromIdx, toIdx) {
  const { stops } = route;
  const m = stops[toIdx]?.d - stops[fromIdx]?.d;
  if (!Number.isFinite(m)) return null;
  const open = openStretches(stops);
  const saved = (a, b) => openBetween(open, a - stops[0].d, b - stops[0].d, SPEED.defaultKmh).savedSec;
  if (!route.loop || m >= 0) return driveSec(m, route.src, saved(stops[fromIdx].d, stops[toIdx].d));
  // 循環線下車站在前面：開到底再從頭開過去
  return driveSec(m + lineLength(route), route.src, saved(stops[fromIdx].d, Infinity) + saved(stops[0].d, stops[toIdx].d));
}

/**
 * busInSec：車幾秒後到上車站；rideSec：搭車幾秒；不知道的給 null。
 * 走到上車站比車晚超過 WALK.graceSec 就是 missed。趕不上或算不出來時 at 是 null；
 * 晚得不多的，從走到的時間算。
 */
export function arriveAt({ now, busInSec, walkFrom, walkTo, rideSec: ride }) {
  const walk = walkSec(walkFrom);
  const missed = busInSec !== null && walk > busInSec + WALK.graceSec;
  if (missed || busInSec === null || ride === null) return { at: null, missed };
  return { at: Math.round(now + (Math.max(busInSec, walk) + ride + walkSec(walkTo)) * 1000), missed };
}
