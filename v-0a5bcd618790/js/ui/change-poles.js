// 轉車的第二段在哪一支站牌上車。同一個站名的站牌可能隔好幾分鐘，畫面上只說一支，也只寫停在那一支的車。
// lines 是 change-trips.js 的 lines()；row 是第一段的那一列。不碰畫面
import { CHANGE } from '../config.js';
import { dist } from '../geo/line.js';
import { walkSec } from '../engine/arrive.js';
import { oneKind, firstToCome } from '../data/changes.js';

// 走 m 公尺要不要寫出來：照畫面上寫的分鐘數
const tellsWalk = (m) => Math.round(walkSec(m) / 60) >= CHANGE.tellWalkMin;

// 兩筆的上車站牌算不算同一支
const samePole = (a, b) => !tellsWalk(dist(a.place, b.place));

/** 走到 line 的站牌上車寫不寫走路：換到另一站一定寫；同一站的要知道是哪兩支站牌，也走得夠久。 */
export function writesWalk(line, { routeId, change }) {
  const { from, to, m } = line.walks[routeId];
  return Boolean(change.other) || (from !== null && to !== null && tellsWalk(m));
}

/**
 * 說的是 line 的站牌時，哪幾筆也搭得到。寫了走路，人會走到那支站牌，從它量；
 * 沒寫的話人還在下車的站牌，從那裡量。line 自己一定算
 */
export const boardsWith = (line, row) => (writesWalk(line, row) ? (l) => samePole(line, l)
  : (l) => l === line || !tellsWalk(l.walks[row.routeId].m));

// 下車以後走到 line 的站牌幾秒，換到另一站還要找站牌
const footSec = (line, { routeId, change }) => walkSec(line.walks[routeId].m) + (change.other ? CHANGE.otherStopSec : 0);

// 這幾筆是哪幾種車，快的在前。平日沒車的不算
const kindsOf = (lines) => [...new Set(lines.map((l) => l.second))]
  .map((second) => oneKind(lines.filter((l) => l.second === second)))
  .filter((kind) => kind.rate > 0).sort((a, b) => a.sec - b.sec);

// lines 裡走過去、等車、搭車平均要多久最短的那一筆；一樣就取走路少的，再一樣取前面的。只差不到一秒算一樣。
// all：和它同一支站牌的從這些裡面找
function easiest(lines, all, row) {
  const tried = new Set(); // 很多種車停同一支，算一次就好
  let best = null;
  for (const line of lines) {
    const place = line.place.join();
    if (tried.has(place)) continue;
    tried.add(place);
    const foot = footSec(line, row);
    const onward = firstToCome(kindsOf(all.filter((l) => samePole(line, l))));
    const total = onward ? Math.round(foot + onward.sec) : Infinity;
    if (!best || total < best.total || (total === best.total && foot < best.foot)) best = { line, total, foot };
  }
  return best.line;
}

/**
 * answer 是 onwardOf 的答案：寫了幾點會到的那班，說它的站牌；可能趕不上的，只在還可能有車的裡面挑。
 * 讀不到路線檔的不知道停哪一支，有讀得到的就不拿它的來說。
 * 回傳 {line: 說的是哪一筆的站牌, here: 停在那裡的, moveSec: 走過去加搭那裡最快的車幾秒}
 */
export function poleOf(lines, answer, row) {
  const known = (l) => l.walks[row.routeId].to !== null;
  const some = answer?.code === 'tight' ? answer.maybe.map((i) => lines[i]) : lines;
  const read = some.filter(known);
  const from = read.length ? read : some;
  // 只有一支站牌時照走法原本的先後，說最快的那種車的
  const only = from.every((l) => samePole(from[0], l));
  const line = answer?.code === 'known' ? lines[answer.line] : only ? from[0] : easiest(from, some, row);
  const boards = boardsWith(line, row);
  // 讀不到的支線：同一種車讀得到的在別支站牌，它多半也是
  const elsewhere = (l) => l !== line && !known(l) && lines.some((o) => o.second === l.second && known(o) && !boards(o));
  const here = lines.filter((l) => boards(l) && !elsewhere(l));
  const ride = kindsOf(here)[0]?.sec ?? Math.min(...here.map((l) => l.onSec));
  return { line, here, moveSec: footSec(line, row) + ride };
}

// 停在那支站牌的各種車怎麼叫，照走法原本的先後。names 是每一種平常寫的號碼：有那條支線就寫它
export const namesAt = (here, names) => [...new Set([...new Set(here.map((l) => l.second))].map((second) => {
  const same = here.filter((l) => l.second === second);
  return (same.find((l) => names.includes(l.name)) ?? same[0]).name;
}))];
