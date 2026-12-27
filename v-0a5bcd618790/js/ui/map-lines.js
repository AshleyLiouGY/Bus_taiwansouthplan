// 地圖上的線段和方向。只算座標，不碰地圖
import { MAP } from '../config.js';
import { makeLine, slice, pointAt } from '../geo/line.js';

/** 沿路線從 d1 往前到 d2 的折線（可能分成幾段）。循環路線可以繞過頭尾。 */
export function stretch(route, line, d1, d2) {
  const parts = route.loop && d2 < d1 ? [[d1, line.len], [0, d2]] : [[d1, d2]];
  return parts.map(([from, to]) => slice(line, from, to)).filter((part) => part.length);
}

const position = ({ lat, lon }) => [lat, lon];

/** 車到這一站之前往哪個方向開：自北順時針的角度。第一站沒有，回傳 null。 */
export function comingFrom({ stops }, line, idx) {
  if (idx === 0) return null;
  const { d } = stops[idx];
  const from = Math.max(d - MAP.arrowM, stops[idx - 1].d);
  return pointAt(makeLine([position(pointAt(line, from)), position(pointAt(line, d))]), 0).heading;
}

// 臺灣靠右走：站牌在行車方向的右邊。這一站的字寫在那一側，對面的站牌寫在另一側，才不會疊在一起，也不會蓋住箭頭
const SIDES = ['up', 'right', 'down', 'left'];
const FACING = { up: 'down', right: 'left', down: 'up', left: 'right' };
export function labelSides(heading) {
  const board = heading === null ? 'down' : SIDES[Math.round((heading + 90) / 90) % 4];
  return { board, opposite: FACING[board], to: board === 'up' ? 'down' : 'up' };
}

/** 站牌的位置；沒有座標時用它在路線上的位置。 */
export const stopPoint = (stop, line) => (Number.isFinite(stop.lat) ? [stop.lat, stop.lon] : position(pointAt(line, stop.d)));
