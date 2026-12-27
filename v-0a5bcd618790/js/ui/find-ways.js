// 兩個地方之間有哪些走法：直達車和轉一次的。只看索引，不查詢。目的地畫面和站到站的按鈕共用，兩邊的答案才會一樣
import { WALK } from '../config.js';
import { dist } from '../geo/line.js';

// 要走的路沒比直接走過去少多少的車不列
export const worthRiding = (way, apart) => way.walkFrom + way.walkTo < WALK.mostShare * apart;

/**
 * from、to 是 catalog 的一端。回傳 {direct, changes, tooFar: 有直達車因為要走太多路而不列, wide: 直達車放寬後才找到}。
 * 有直達車時，轉車的第一段只用直達車也在用的來源。轉車和直達車一定用同樣的範圍找：範圍不同的話，直達車會被拆成兩段當成轉車
 */
export function findWays(ctx, from, to) {
  const apart = dist([from.lat, from.lon], [to.lat, to.lon]);
  const changesIn = (placeM) => ctx.changes().find(from, to, { placeM });
  // 第一段多一個來源就多兩個查詢，一分鐘的次數會用完，直達車反而更慢出現
  const noExtra = (direct, changes) => {
    const sources = new Map(ctx.index.routes.map((r) => [r.id, r.src]));
    const used = new Set(direct.map((way) => sources.get(way.routeId)));
    return changes.filter((way) => used.has(sources.get(way.first.routeId)));
  };
  let tooFar = false;
  for (const placeM of [WALK.placeM, WALK.wideM]) {
    const all = ctx.catalog.directBetween(from, to, { placeM });
    const direct = all.filter((way) => worthRiding(way, apart));
    tooFar ||= direct.length < all.length;
    if (direct.length) return { direct, changes: noExtra(direct, changesIn(placeM)), tooFar, wide: placeM === WALK.wideM };
  }
  // 有直達車、只是用走的差不多：轉車更不划算，不找
  if (tooFar) return { direct: [], changes: [], tooFar, wide: false };
  const near = changesIn(WALK.placeM);
  return { direct: [], changes: near.length ? near : changesIn(WALK.wideM), tooFar, wide: false };
}
