// 沿折線的距離與位置。距離算法與 tools/build_data.py 相同（等距圓柱近似）。
import { T } from '../config.js';

const RAD = Math.PI / 180;
const DEG_M = RAD * 6371008.8;

// a 到 b 的 [往東, 往北] 公尺數；點是 [lat, lon]
function offset(a, b) {
  const k = Math.cos(((a[0] + b[0]) / 2) * RAD);
  return [(b[1] - a[1]) * DEG_M * k, (b[0] - a[0]) * DEG_M];
}

/** 兩點相距幾公尺；點是 [lat, lon]。 */
export const dist = (a, b) => Math.hypot(...offset(a, b));

const between = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

export function makeLine(points) {
  const pts = points.map(([lat, lon]) => [lat, lon]);
  const cum = [];
  let len = 0;
  pts.forEach((p, i) => {
    if (i > 0) len += dist(pts[i - 1], p);
    cum.push(len);
  });
  return { pts, cum, len };
}

// cum 中第一個讓 test 成立的位置
function firstIndex(cum, test) {
  let low = 0;
  let high = cum.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (test(cum[mid])) high = mid;
    else low = mid + 1;
  }
  return low;
}

const clamp = (line, d) => Math.min(Math.max(d, 0), line.len);

/** 沿線 d 公尺處；heading 是自北順時針的角度，線沒有長度時為 null。空的線回傳 null。 */
export function pointAt(line, d) {
  const { pts, cum, len } = line;
  if (!pts.length) return null;
  const at = clamp(line, d);
  // 取往前的那一段（長度必大於 0）；在終點則取最後一段有長度的
  let end = firstIndex(cum, (c) => c > at);
  if (end === cum.length) end = firstIndex(cum, (c) => c >= len);
  if (end === 0) return { lat: pts[0][0], lon: pts[0][1], heading: null };
  const a = pts[end - 1];
  const b = pts[end];
  const [lat, lon] = between(a, b, (at - cum[end - 1]) / (cum[end] - cum[end - 1]));
  const [east, north] = offset(a, b);
  const heading = (Math.atan2(east, north) / RAD + 360) % 360;
  return { lat, lon, heading };
}

/** d1 到 d2 之間的折線點，兩端內插。 */
export function slice(line, d1, d2) {
  const from = clamp(line, d1);
  const to = clamp(line, d2);
  if (!line.pts.length || !(from < to)) return [];
  const end = (d) => { const { lat, lon } = pointAt(line, d); return [lat, lon]; };
  const inner = line.pts.filter((_, i) => line.cum[i] > from && line.cum[i] < to);
  return [end(from), ...inner.map(([lat, lon]) => [lat, lon]), end(to)];
}

// 線段 ab 上離 p 最近的位置，t 是 0 到 1
function nearest(p, a, b) {
  const [ax, ay] = offset(p, a);
  const [bx, by] = offset(p, b);
  const dx = bx - ax;
  const dy = by - ay;
  const square = dx * dx + dy * dy;
  const t = square ? Math.min(Math.max(-(ax * dx + ay * dy) / square, 0), 1) : 0;
  return { t, off: dist(p, between(a, b, t)) };
}

// 線上每一段連續在 maxOff 內的路線，各取最近的一點
function candidates(line, p, maxOff) {
  const { pts, cum } = line;
  const found = [];
  let best = null;
  const close = () => {
    if (best) found.push(best);
    best = null;
  };
  // 只有一個點時當成長度 0 的線段
  for (let i = 0; i < Math.max(pts.length - 1, Math.min(pts.length, 1)); i += 1) {
    const j = Math.min(i + 1, pts.length - 1);
    const { t, off } = nearest(p, pts[i], pts[j]);
    if (off <= maxOff && (!best || off < best.off)) best = { d: cum[i] + t * (cum[j] - cum[i]), off };
    // 這段的終點已超出範圍，連續路線到此為止
    if (off > maxOff || dist(p, pts[j]) > maxOff) close();
  }
  close();
  return found;
}

/**
 * 把一個位置投影到線上。有 hint（上次的沿線距離）時，只接受倒退不超過 T.jumpM 的候選並取最接近 hint 的；
 * 沒有 hint 時取偏離最小的。沒有合適的位置回傳 null。
 */
export function project(line, { lat, lon }, { hint = null, maxOff = T.offRouteM } = {}) {
  let found = candidates(line, [lat, lon], maxOff);
  let score = (c) => c.off;
  if (hint !== null) {
    found = found.filter((c) => c.d >= hint - T.jumpM);
    score = (c) => Math.abs(c.d - hint);
  }
  return found.reduce((a, b) => (!a || score(b) < score(a) ? b : a), null);
}

/**
 * 位置到線上距離的每一個區域極小值（只算 maxOff 內的），依沿線距離排序。
 * 沿線相距不到 T.sameLegM 的算同一處，留最近的那個。closed 表示頭尾相接（循環路線）。
 */
export function projectAll(line, { lat, lon }, maxOff, closed = false) {
  const { pts, cum } = line;
  const p = [lat, lon];
  if (!pts.length) return [];
  const legs = [];
  for (let i = 1; i < pts.length; i += 1) {
    if (cum[i] > cum[i - 1]) legs.push({ ...nearest(p, pts[i - 1], pts[i]), start: cum[i - 1], end: cum[i] });
  }
  if (!legs.length) legs.push({ t: 0, off: dist(p, pts[0]), start: 0, end: 0 });
  const last = legs.length - 1;
  const minima = legs.filter((leg, i) => {
    // 最近點落在線段端點時，要隔壁那段沒有更近的點才算
    const fromBefore = leg.t > 0 || (i > 0 ? legs[i - 1].t === 1 : !closed || legs[last].t === 1);
    const toAfter = leg.t < 1 || (i < last ? legs[i + 1].t === 0 : !closed || legs[0].t === 0);
    return leg.off <= maxOff && fromBefore && toAfter;
  }).map(({ t, off, start, end }) => ({ d: start + t * (end - start), off }));
  const apart = (a, b) => {
    const gap = Math.abs(a.d - b.d);
    return closed ? Math.min(gap, line.len - gap) : gap;
  };
  const kept = [];
  for (const c of minima.sort((a, b) => a.off - b.off || a.d - b.d)) {
    if (!kept.some((k) => apart(k, c) < T.sameLegM)) kept.push(c);
  }
  return kept.sort((a, b) => a.d - b.d);
}
