// 很長沒有站的路段（快速道路、省道、山路），車開得比市區快。不碰畫面。公尺數都從起點那一站算起
import { TIMETABLE } from '../config.js';
import { dist } from '../geo/line.js';

const position = ({ lat, lon }) => [lat, lon];

// value 在 low 到 high 之間的哪裡：low 以下 0，high 以上 1，中間照比例。
// 不然只差一點，時間就差一大截
const between = (value, low, high) => Math.min(Math.max((value - low) / (high - low), 0), 1);

// 越直越像快速道路或省道，越彎越像山路。站牌沒有位置的當成山路，寧可慢一點
function usualKmh(from, to, m) {
  const { openWinding, openStraight, openWindingKmh, openStraightKmh } = TIMETABLE;
  const straight = dist(position(from), position(to)) / m || 0;
  return openWindingKmh + between(straight, openWinding, openStraight) * (openStraightKmh - openWindingKmh);
}

/** 路線檔的 stops 裡，相鄰兩站沿路線相距超過 openFromM 公尺的路段，依先後：
 * [{from, to: 離起點幾公尺, kmh: 那裡平常的時速, share: 照那個時速算的比例，其餘照一般車速}]。 */
export function openStretches(stops) {
  const { openFromM, openFullM } = TIMETABLE;
  return stops.slice(1).flatMap((stop, i) => {
    const before = stops[i];
    const m = stop.d - before.d;
    if (!(m > openFromM)) return [];
    return [{ from: before.d - stops[0].d, to: stop.d - stops[0].d, kmh: usualKmh(before, stop, m), share: between(m, openFromM, openFullM) }];
  });
}

/** 離起點 a 到 b 公尺之間的這些路段：{openM: 超過 openGapM 公尺的加起來幾公尺，車可能開得特別快；
 * savedSec: 平常比全程照一般車速 cityKmh 少開幾秒}。 */
export function openBetween(open, a, b, cityKmh) {
  let [openM, savedSec] = [0, 0];
  for (const { from, to, kmh, share } of open) {
    const m = Math.max(Math.min(to, b) - Math.max(from, a), 0);
    if (to - from > TIMETABLE.openGapM) openM += m;
    savedSec += share * (m / (cityKmh / 3.6) - m / (kmh / 3.6));
  }
  return { openM, savedSec };
}
