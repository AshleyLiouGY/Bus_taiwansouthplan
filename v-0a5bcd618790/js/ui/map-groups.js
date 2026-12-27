// 地圖上疊在一起的車合併成一個圖示。不碰地圖，車在畫面上的位置由呼叫端算
import { T, MAP } from '../config.js';

const LOOKS = ['live', 'vague', 'lost']; // 越後面越不確定
// 有一輛是確定的，整個圖示就不能像失去訊號；選了車時看的是那一輛
const lookOf = (group) => (group[0].chosen ? group[0].look : LOOKS[Math.min(...group.map((b) => LOOKS.indexOf(b.look)))]);

/**
 * buses 是沒有合併的車 {plate, label, d, look, chosen, …}；at(bus) 是它在畫面上的 {x, y}（像素）。
 * before 是上一次的結果：已經合併的要離得明顯遠了才分開，車慢慢走時才不會一直合併又分開。
 * 圖示是最前面那輛的，選的那輛在裡面時是它的；另有 plates 和 buses：裡面的每一輛。
 */
export function groupMarks(buses, at, before = []) {
  const places = new Map(buses.map((bus) => [bus, at(bus)]));
  const group = new Map(before.flatMap((mark) => mark.plates.map((plate) => [plate, mark])));
  const together = (a, b) => group.has(a.plate) && group.get(a.plate) === group.get(b.plate);
  function near(front, bus) {
    const most = together(front, bus) ? MAP.partRatio : 1;
    const [p, q] = [places.get(front), places.get(bus)];
    // 路線可能繞回旁邊，所以看畫面上的距離；沿線很近的，放到多大都不分開
    return Math.hypot(p.x - q.x, p.y - q.y) <= MAP.mergePx * most || Math.abs(front.d - bus.d) <= T.mergeM * most;
  }
  // 選的那輛排第一：它的圖示一定在它的位置，別的圖示不會疊上來
  const order = [...buses].sort((a, b) => Boolean(b.chosen) - Boolean(a.chosen) || b.d - a.d);
  const groups = [];
  for (const bus of order) {
    const found = groups.find(([front]) => near(front, bus));
    if (found) found.push(bus);
    else groups.push([bus]);
  }
  return groups.map((all) => ({ ...all[0], plates: all.map((b) => b.plate), buses: all,
    ...(all.length > 1 && { label: `${all.length} 輛`, look: lookOf(all) }) }));
}
