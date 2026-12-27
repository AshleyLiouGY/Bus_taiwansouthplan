// 把定位放到路線上：位移、候選位置、合不合理。距離是沿線公尺。
import { T, SPEED } from '../config.js';
import { makeLine, projectAll } from '../geo/line.js';

const lines = new WeakMap();
function lineOf(route) {
  if (!lines.has(route)) lines.set(route, makeLine(route.line));
  return lines.get(route);
}

export const lineLength = (route) => lineOf(route).len;

/** 環上的站數。頭尾同一站時，最後一個 index 等於 0。 */
export function ringSize({ stops }) {
  const n = stops.length;
  return n > 1 && stops[0].uid === stops[n - 1].uid ? n - 1 : n;
}

export const mod = (a, n) => ((a % n) + n) % n;

/** 兩個站序是不是同一站（循環路線的頭尾算同一站）。 */
export const sameStop = (route, a, b) => (route.loop ? mod(a - b, ringSize(route)) === 0 : a === b);

/** 從 from 到 to 的位移。循環路線繞著算，結果落在 [low, low + 線長)。 */
export const delta = (route, from, to, low) => (route.loop ? mod(to - from - low, lineLength(route)) + low : to - from);
/** 較短那一邊的位移，往前為正。 */
export const shortest = (route, from, to) => delta(route, from, to, -lineLength(route) / 2);

/** 定位在線上可能的位置。 */
export function candidates(route, pos) {
  // 站間直線與實際道路差得遠
  const maxOff = route.shape === 'stops' ? T.offRouteStopsM : T.offRouteM;
  return projectAll(lineOf(route), pos, maxOff, route.loop);
}

// 國道客運比推估用的速度快，接受定位時要放寬
const maxAhead = (route, sec) => ((route.src === 'InterCity' ? SPEED.maxInterCityKmh : SPEED.farInterCityKmh) / 3.6)
  * sec + T.jumpM;

/** 從 from 走到 to 合理時回傳前進量（倒退為負），否則 null。lead 是 from 落後最遠處多少。 */
export function advance(route, from, to, sec, lead = 0) {
  const low = lead - T.backM;
  const adv = delta(route, from, to, low);
  return adv >= low && adv <= maxAhead(route, sec) ? adv : null;
}

// 偏離比最好的那個明顯大的先不考慮
function nearLine(list) {
  const best = Math.min(...list.map((x) => x.off));
  return list.filter((x) => x.off <= best + T.legNoiseM);
}

const smallestMove = (list) => list.reduce((a, b) => (!a || Math.abs(b.adv) < Math.abs(a.adv) ? b : a), null);

/**
 * 在合理的候選裡挑一個：偏離相近的之中前進量最小的。回傳 {d, adv, others}，
 * others 是同樣說得通的其他位置與前進量 {d, adv}；沒有合理的回傳 null。
 */
export function closestMove(cands, move) {
  const list = nearLine(cands.map((c) => ({ d: c.d, off: c.off, adv: move(c.d) })).filter((c) => c.adv !== null));
  const pick = smallestMove(list);
  return pick && { d: pick.d, adv: pick.adv, others: list.filter((c) => c !== pick) };
}

/**
 * 兩筆定位的候選兩兩配對。回傳值同 closestMove，另有 settled：是否看得出車往哪走。
 * d 是目前位置；null 表示還分不出車在哪一段。
 */
export function bestPair(route, before, after, d) {
  const sec = (after.pos.t - before.pos.t) / 1000;
  const list = nearLine(before.cands.flatMap((a) => after.cands.map((b) => (
    { d: b.d, adv: advance(route, a.d, b.d, sec), off: a.off + b.off })))
    .filter((pair) => pair.adv !== null));
  const forward = list.filter((pair) => pair.adv >= T.backM);
  // 分不出哪一段時，只要有「幾乎沒動」的說法，車就可能只是停著
  const still = d === null && list.some((pair) => Math.abs(pair.adv) < T.backM);
  const settled = forward.length > 0 && !still;
  let pick = smallestMove(settled ? forward : list);
  if (!settled && d !== null) {
    const gap = (pair) => Math.abs(shortest(route, d, pair.d));
    pick = list.reduce((a, b) => (!a || gap(b) < gap(a) ? b : a), null);
  }
  return pick && { d: pick.d, adv: pick.adv, settled, others: list.filter((pair) => pair.d !== pick.d) };
}
