// 轉車的第二段：走到上車站之後，確定趕得上哪一班、幾點到目的地。不碰畫面，時間由呼叫端傳入。
// 時刻表只有起點的發車時間，車什麼時候到上車站要用車速估；不確定的就不寫成確定
import { TIMETABLE } from '../config.js';
import { walkSec } from './arrive.js';
import { dayStart, departuresOn, fastest, holidayDiffers, taipeiDay, travel, usually, DAY_ENDS_MS, MIN_MS } from './timetable.js';

// 又早發車、又開得快的車幾點過站：人在這之前到，就確定趕得上。openM：d 裡面很長一段沒有站的公尺數，那裡開得更快
const earliest = (dep, d, openM) => dep + fastest(d, openM) - TIMETABLE.earlyMin * MIN_MS;
// 開得慢、又晚發車的話還沒過站
const mayCatch = (dep, d, ready) => dep + travel(d, TIMETABLE.slowKmh) + TIMETABLE.lateMin * MIN_MS >= ready;

// 少了哪一樣都算不出幾點到，當作不知道
const timed = ({ timetable, d, rideSec }) => Boolean(timetable?.length) && Number.isFinite(d) && Number.isFinite(rideSec);

// 在 ready 走到站牌的人等得到的班次：下一個凌晨 3 點以前發的（快半夜時包括過了 12 點的），
// 也包括前一天很晚發、可能還沒到上車站的
function departuresNear(timetable, ready) {
  const end = dayStart(taipeiDay(ready - DAY_ENDS_MS) + 1) + DAY_ENDS_MS;
  const today = taipeiDay(ready);
  return [today - 1, today, today + 1].flatMap((day) => departuresOn(timetable, day)).filter(({ dep }) => dep < end);
}

// 選中的沒趕上，接著來的是哪一班：照平常車速在它之後經過上車站的裡面最早的。
// 各支線起點到上車站的距離不同，晚發車的可能先到，所以不能看發車時間。
// 人在 chosen 的站牌等：先看也停在那裡的（here），都沒有才看別支站牌的
function nextAfter(sure, chosen, here) {
  const later = sure.filter((x) => x.passAt > chosen.passAt);
  if (!later.length) return null;
  const near = later.filter(here);
  const { line, dep, passAt } = (near.length ? near : later).reduce((a, b) => (b.passAt < a.passAt ? b : a));
  return { line, dep, passAt, ...(!near.length && { away: true }) };
}

/**
 * ready：到第二段下車站牌的時間。lines：每條支線一筆
 * {timetable, d: 起點到上車站幾公尺, rideSec: 搭車幾秒, walkTo: 下車後走幾公尺,
 * changeSec: 從下車的站牌走到它的上車站牌幾秒, openM: d 裡面超過 openGapM 公尺沒有站的路段幾公尺, savedSec: 平常比全程照時速 usualKmh 少開幾秒}。
 * 回傳 {code: 'known', line: 第幾筆, dep, passAt: 照平常車速幾點到上車站（不會早於走到站牌的時間，
 * 因為確定趕得上是照更快的車速再扣掉早發車算的）, earliestAt: 照那個更快的車速最早幾點到上車站, arriveAt,
 * next: 下一班確定趕得上的 {line, dep, passAt, away: 只有別支站牌還有} 或 null, holiday: 選中那一條今天的班次和國定假日的不同}；
 * {code: 'tight', maybe: [第幾筆]}：只有可能趕得上的，是哪幾筆；{code: 'gone'}：確定沒車了；null：不知道。
 * samePole(a, b)：兩筆 lines 是不是在同一支站牌上車，只影響 next
 */
export function onwardOf(ready, lines, samePole = () => true) {
  const sure = [];
  const maybe = new Set();
  let unknown = false;
  lines.forEach((entry, line) => {
    if (!timed(entry)) {
      unknown = true;
      return;
    }
    const { timetable, d, rideSec, walkTo, changeSec = 0, openM = 0, savedSec = 0 } = entry;
    const there = ready + changeSec * 1000; // 走到這一條的站牌
    const toBoard = usually(d, savedSec);
    const after = toBoard + (rideSec + walkSec(walkTo)) * 1000;
    for (const { dep } of departuresNear(timetable, there)) {
      const earliestAt = earliest(dep, d, openM);
      if (earliestAt >= there) {
        sure.push({ line, dep, passAt: Math.round(dep + toBoard), earliestAt, arriveAt: Math.round(dep + after) });
      }
      else if (mayCatch(dep, d, there)) maybe.add(line);
    }
  });
  if (sure.length) {
    // 最早到的；一樣早取發車早的
    const best = sure.reduce((a, b) => (b.arriveAt - a.arriveAt || b.dep - a.dep) < 0 ? b : a);
    const { line, dep, passAt, earliestAt, arriveAt } = best;
    return { code: 'known', line, dep, passAt, earliestAt, arriveAt, next: nextAfter(sure, best, (x) => samePole(lines[x.line], lines[line])),
      holiday: holidayDiffers(lines[line].timetable, taipeiDay(dep)) };
  }
  if (maybe.size) return { code: 'tight', maybe: [...maybe] };
  return lines.length && !unknown ? { code: 'gone' } : null;
}
