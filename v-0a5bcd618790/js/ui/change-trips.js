// 轉車的走法變成列表用的第一段，和第二段的路線檔。不碰畫面
import { CHANGE, TIMETABLE } from '../config.js';
import { dist } from '../geo/line.js';
import { walkSec, rideSec } from '../engine/arrive.js';
import { openStretches, openBetween } from '../engine/open.js';
import { routeName } from './format.js';
import { createRouteFiles } from './route-files.js';

const position = ({ lat, lon }) => [lat, lon];

/**
 * 一種走法的路線檔：第二段每條支線的時刻表，和兩段實際的站牌。說要讀才讀。
 * lines(partial)：全部讀完（或讀不到）才有，之前是 null；partial 是不等了，沒讀到的先當成讀不到，還沒開始讀的仍是 null。
 * 每筆的 walks：第一段的支線 → 從它下車的站牌走到上車站牌 {from, to, m}。名稱是路線檔裡的；
 * 讀不到的名稱是 null，位置用站組的。
 * second：是第幾種車；place：上車站牌的位置；onSec：搭車加下車後走路幾秒；perHour：一小時幾班，不知道是 null。
 * reading()：說了要讀、還沒讀完。read(onRead)：onRead 在讀完時、之後重讀又多讀到時呼叫
 */
function secondLeg({ first, change, seconds }, { groups, nameOf, load }) {
  const offs = first.branches;
  const ons = seconds.flatMap(({ branches }, second) => branches.map((on) => ({ ...on, second })));
  const all = [...offs, ...ons];
  const findSec = change.fromGroup === change.toGroup ? 0 : CHANGE.otherStopSec;
  let files = null;
  let lines = null;
  let used = -1; // 上次算的時候讀到了幾個
  let told = -1; // 上次說讀完了的時候讀到了幾個

  function lineOf(on, route, poles) {
    const pole = route?.stops[on.fromIdx] ?? null;
    const board = position(pole ?? groups[change.toGroup]);
    const metres = poles.map((off) => dist(position(off ?? groups[change.fromGroup]), board));
    const walks = Object.fromEntries(offs.map(({ routeId }, i) => [routeId, { from: poles[i]?.name ?? null, to: pole?.name ?? null, m: metres[i] }]));
    // 第一段的支線停不同站牌時照最遠的算，寧可多算走路。同一個站組的站牌也可能分得很開
    const line = { name: nameOf(on.routeId), walkTo: on.walkTo, changeSec: walkSec(Math.max(...metres)) + findSec, walks,
      second: on.second, place: board, onSec: on.onSec, perHour: on.perHour };
    // 讀不到的當成沒有時刻表
    if (!route) return { ...line, timetable: undefined, d: null, openM: 0, savedSec: 0, rideSec: null };
    const ride = rideSec(route, on.fromIdx, on.toIdx);
    const d = route.stops[on.fromIdx].d - route.stops[0].d;
    return { ...line, timetable: route.timetable, d, ...openBetween(openStretches(route.stops), 0, d, TIMETABLE.usualKmh), rideSec: ride, ...(ride !== null && { onSec: ride + walkSec(on.walkTo) }) };
  }

  function measure() {
    const poles = offs.map((off, i) => files.get(i)?.stops[off.toIdx] ?? null);
    return ons.map((on, i) => lineOf(on, files.get(offs.length + i), poles));
  }

  // 重讀讀不到的時候仍算讀完了
  const reading = () => files !== null && all.some((_, i) => files.get(i) === null && !files.failed(i));
  const got = () => all.filter((_, i) => files.get(i) !== null).length;

  return {
    // 要用的時候才看讀到了哪些：同一個檔案有兩種走法在等時，兩邊同時算讀到
    lines(partial = false) {
      if (!files || (reading() && !partial)) return null;
      if (got() !== used) lines = measure();
      used = got();
      return lines;
    },
    reading,
    read(onRead) {
      if (files) return;
      files = createRouteFiles({ count: all.length, load: (i) => load(all[i].routeId), onChange() {
        if (reading() || got() === told) return;
        told = got();
        onRead();
      } });
      files.start();
    },
    retry: () => files?.retry(),
    close: () => files?.close(),
  };
}

/**
 * changes.find 的每種走法 → 第一段的 trip，每條支線一筆（給 watch），共用同一個 change。
 * walkTo 是 0：那一列算出來的到達時間就是幾點到轉乘站。
 * 站的編號只看 branches：first 自己的 fromIdx 可能是同一站組的另一支站牌
 */
export function changeTrips(ways, { index, catalog }) {
  const { groups } = index;
  const entries = new Map(index.routes.map((r) => [r.id, r]));
  const nameOf = (routeId) => routeName(entries.get(routeId));
  return ways.map((way) => {
    const { first, seconds, firstSec, waitSec, totalSec } = way;
    const { fromGroup, toGroup, walkM } = way.change;
    const other = fromGroup === toGroup ? null : { name: groups[toGroup].name, m: walkM };
    const onFoot = other ? walkSec(walkM) + CHANGE.otherStopSec : 0;
    const change = { stop: groups[fromGroup].name, other, toGroup, walkSec: onFoot, waitSec, onSec: totalSec - firstSec - onFoot - waitSec,
      totalSec, names: [...new Set(seconds.map((second) => nameOf(second.routeId)))],
      ...secondLeg(way, { groups, nameOf, load: (routeId) => catalog.route(routeId) }) };
    return first.branches.map(({ routeId, fromIdx, toIdx }) => ({ routeId, fromIdx, toIdx, rideStops: toIdx - fromIdx,
      fromGroup: first.fromGroup, toGroup: first.toGroup, walkFrom: first.walkFrom, walkTo: 0, change }));
  });
}
