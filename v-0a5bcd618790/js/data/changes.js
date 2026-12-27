// 轉一次車的走法。只用 index.json：不讀路線檔，也不查 TDX。
// 做法：所有路線的站接成一長串陣列。往後掃一遍得到「走到站＋第一段搭到每一站」，
// 往前掃一遍得到「從每一站搭第二段＋走到目的地」，最後在 CHANGE.walkM 內的站把兩邊接起來。
import { CHANGE, SPEED, TIMETABLE, WALK } from '../config.js';
import { driveSec, walkSec } from '../engine/arrive.js';
import { dist } from '../geo/line.js';
import { needsBooking, routeName } from '../ui/format.js';

const SERVICE_HOURS = 16; // 平日一天的班次分在幾個小時裡
const HALF_HOUR_SEC = 1800; // 一小時 F 班時，平均等半個班距：1800 / F 秒
const CELL_DEG = 0.002; // 找鄰近站用的格子；一格的兩邊都超過 CELL_M 公尺
const CELL_M = 200;

const position = ({ lat, lon }) => [lat, lon];

// 每條路線依 keyOf 給一個從 0 起的編號，之後只比數字
function numbered(routes, keyOf) {
  const ids = new Map();
  const of = Int32Array.from(routes, (route) => {
    const key = keyOf(route);
    if (!ids.has(key)) ids.set(key, ids.size);
    return ids.get(key);
  });
  return { of, count: ids.size };
}

// 每個站組 walkM 內的站組（自己排第一個）和走過去要幾秒。第 i 組的在 list 的 start[i] 到 start[i + 1]
function nearbyGroups(groups) {
  const cells = new Map();
  const cellOf = (g, dy = 0, dx = 0) => (Math.floor(g.lat / CELL_DEG) + dy) * 100000 + Math.floor(g.lon / CELL_DEG) + dx;
  groups.forEach((g, i) => {
    const cell = cellOf(g);
    if (!cells.has(cell)) cells.set(cell, []);
    cells.get(cell).push(i);
  });
  const reach = Math.ceil(CHANGE.walkM / CELL_M);
  const start = new Int32Array(groups.length + 1);
  const list = [];
  const sec = [];
  groups.forEach((g, i) => {
    list.push(i);
    sec.push(0);
    for (let dy = -reach; dy <= reach; dy += 1) {
      for (let dx = -reach; dx <= reach; dx += 1) {
        for (const j of cells.get(cellOf(g, dy, dx)) ?? []) {
          const m = j === i ? Infinity : dist(position(g), position(groups[j]));
          if (m > CHANGE.walkM) continue;
          list.push(j);
          sec.push(walkSec(m) + CHANGE.otherStopSec); // 換一個站還要找站牌
        }
      }
    }
    start[i + 1] = list.length;
  });
  return { start, list: Int32Array.from(list), sec: Float32Array.from(sec) };
}

// 相鄰兩站之間的路程。市區公車在很長沒有站的路段開得快：折成照平常車速開一樣久的公尺數。
// 這裡只知道站組的位置，分不出是快速道路還是山路，一律照 farCityKmh；只拿來比快慢
function roadM(a, b, src) {
  const m = dist(position(a), position(b)) * CHANGE.road;
  return src !== 'InterCity' && m > TIMETABLE.openGapM ? m * (SPEED.defaultKmh / SPEED.farCityKmh) : m;
}

// 只和路線資料有關、建一次就好的部分，加上每次搜尋重複使用的陣列。
// 秒數用 Float32Array：同一段路上換哪一站常常一樣快，只差在小數誤差；存成單精度後就是真的一樣，固定取先找到的
// entry 是「某路線的第幾站」，第 r 條路線的是 start[r] 到 start[r + 1]
function layOut({ groups, routes }, perDay) {
  const start = new Int32Array(routes.length + 1);
  routes.forEach((route, r) => { start[r + 1] = start[r] + route.g.length; });
  const size = start[routes.length];
  const group = new Int32Array(size);
  const flag = new Int8Array(size);
  const along = new Float64Array(size); // 沿路線幾公尺（照 roadM 折算）
  const routeOf = new Int32Array(size);
  routes.forEach((route, r) => {
    let last = -1;
    let m = 0;
    route.g.forEach((g, i) => {
      const e = start[r] + i;
      // 沒有分組的站（-1）沒有座標：里程照前後有座標的站算
      if (g !== -1) {
        if (last !== -1) m += roadM(groups[last], groups[g], route.src);
        last = g;
      }
      group[e] = g;
      flag[e] = route.b[i];
      routeOf[e] = r;
      along[e] = m;
    });
  });
  const at = groups.map(() => []); // 每個站組有哪些 entry
  for (let e = 0; e < size; e += 1) if (group[e] !== -1) at[group[e]].push(e);
  const counts = routes.map((route) => perDay(route) ?? null);
  // row：畫面上算同一種車的（來源＋號碼＋方向）；line：兩個方向和支線都算同一條路線
  const row = numbered(routes, (route) => `${route.src}|${routeName(route)}|${route.dir}`);
  const line = numbered(routes, (route) => `${route.src}|${route.name}`);
  return { groups, routes, start, size, group, flag, along, routeOf, row, line, at,
    booked: routes.map(needsBooking),
    known: counts.map((n) => n !== null),
    perHour: counts.map((n) => (n === null ? CHANGE.perHour : n / SERVICE_HOURS)),
    nearby: nearbyGroups(groups),
    walkFrom: new Float32Array(groups.length), walkTo: new Float32Array(groups.length),
    first: new Float32Array(size), boardAt: new Int32Array(size), // 走到站＋第一段搭到這站幾秒、在哪裡上車
    second: new Float32Array(size), alightAt: new Int32Array(size), // 從這站搭到目的地幾秒、在哪裡下車
    directRow: new Uint8Array(row.count),
    head: new Int32Array(groups.length), next: new Int32Array(size) }; // 每個站組可以上第二段的 entry 串起來
}

// 兩端 radius 公尺內的站要走幾秒，其他是 Infinity。兩圈都在裡面的只歸比較近的那一端（和直達車一樣）
function markEnds({ groups, walkFrom, walkTo }, from, to, radius) {
  walkFrom.fill(Infinity);
  walkTo.fill(Infinity);
  const [a, b] = [position(from), position(to)];
  const margin = radius / 90000; // 先用經緯度差濾掉遠的，這個度數比 radius 寬
  const inBox = (g, [lat, lon]) => Math.abs(g.lat - lat) <= margin && Math.abs(g.lon - lon) <= margin;
  groups.forEach((g, i) => {
    if (!inBox(g, a) && !inBox(g, b)) return;
    const toStart = dist(a, position(g));
    const toEnd = dist(b, position(g));
    if (toStart <= radius && toStart < toEnd) walkFrom[i] = walkSec(toStart);
    if (toEnd <= radius && toEnd < toStart) walkTo[i] = walkSec(toEnd);
  });
}

// 挑上下車站時比的車速；國道客運一律用市區那一段的
const pickKmh = (src) => (src === 'InterCity' ? SPEED.interCityRide.nearKmh : SPEED.defaultKmh);

// 第一段：每一站之前最划算的上車站（走路少、又不用多坐）。順便回答這條路線能不能直達。
// 搭車只照站序往後，不接回起點。loop 的路線繞得到目的地，所以兩端都搭得到就算直達（和 catalog 一樣）
function sweepForward(net, r) {
  const { start, group, flag, along, walkFrom, walkTo, first, boardAt } = net;
  const { src, loop } = net.routes[r];
  const kmh = pickKmh(src);
  let boards = false; // 起點附近能上車、目的地附近能下車
  let alights = false;
  let best = Infinity;
  let board = -1;
  let direct = false;
  for (let e = start[r]; e < start[r + 1]; e += 1) {
    const g = group[e];
    first[e] = Infinity;
    if (g === -1) continue;
    if (loop) {
      boards ||= flag[e] !== -1 && walkFrom[g] < Infinity;
      alights ||= flag[e] !== 1 && walkTo[g] < Infinity;
    }
    if (board !== -1 && flag[e] !== 1) {
      first[e] = walkFrom[group[board]] + driveSec(along[e] - along[board], src);
      boardAt[e] = board;
      if (walkTo[g] < Infinity) direct = true;
    }
    if (flag[e] !== -1 && walkFrom[g] - along[e] / (kmh / 3.6) < best) {
      best = walkFrom[g] - along[e] / (kmh / 3.6);
      board = e;
    }
  }
  return direct || (boards && alights);
}

// 第二段：從尾巴往前掃，每一站之後最划算的下車站
function sweepBackward(net, r) {
  const { start, group, flag, along, walkTo, second, alightAt } = net;
  const { src } = net.routes[r];
  const kmh = pickKmh(src);
  let best = Infinity;
  let alight = -1;
  for (let e = start[r + 1] - 1; e >= start[r]; e -= 1) {
    const g = group[e];
    second[e] = Infinity;
    if (g === -1) continue;
    if (alight !== -1 && flag[e] !== -1) {
      second[e] = walkTo[group[alight]] + driveSec(along[alight] - along[e], src);
      alightAt[e] = alight;
    }
    if (flag[e] !== 1 && walkTo[g] + along[e] / (kmh / 3.6) < best) {
      best = walkTo[g] + along[e] / (kmh / 3.6);
      alight = e;
    }
  }
}

// 能當任何一段的路線。本來就能直達的那一種車不算，不然會把直達車拆成兩段來列
const usable = (net, r) => !net.booked[r] && net.perHour[r] > 0 && !net.directRow[net.row.of[r]];

function linkSeconds(net) {
  const { group, routeOf, second, head, next } = net;
  head.fill(-1);
  for (let e = 0; e < net.size; e += 1) {
    if (second[e] === Infinity || !usable(net, routeOf[e])) continue;
    next[e] = head[group[e]];
    head[group[e]] = e;
  }
}

// 站組 x 可以搭的第二段，一條路線的一個方向一筆。下車後要走的路到 walkLeft 秒的不算。
// 班次把知道的支線加在一起，寫出來、拿來算時間的是其中最快的那條：不知道班次的支線就算比較快也不用，
// 免得寫的是一條、等車時間卻是另一條的。全都不知道班次時，支線再多也只當一次 perHour
function optionsAt(net, x, without, walkLeft) {
  const { group, routeOf, second, alightAt, walkTo, head, next, line, routes, known, perHour } = net;
  const options = new Map();
  for (let e = head[x]; e !== -1; e = next[e]) {
    const r = routeOf[e];
    if (line.of[r] === without || walkTo[group[alightAt[e]]] >= walkLeft) continue;
    const key = line.of[r] * 256 + routes[r].dir;
    const option = options.get(key);
    if (!option || (known[r] && !option.known)) {
      options.set(key, { e, sec: second[e], line: line.of[r], known: known[r], rate: perHour[r], counted: new Set([r]) });
      continue;
    }
    if (known[r] !== option.known) continue;
    if (known[r] && !option.counted.has(r)) option.rate += perHour[r];
    option.counted.add(r);
    if (second[e] < option.sec) {
      option.e = e;
      option.sec = second[e];
    }
  }
  return [...options.values()].sort((a, b) => a.sec - b.sec);
}

// 同一種車的幾條支線合起來，算法和 optionsAt 一樣。給找到走法以後，只看停在某一支站牌的車時用。
// branches：每筆 {perHour: 一小時幾班，不知道是 null, onSec}；rate 是 0 就是平日沒車
export function oneKind(branches) {
  const running = branches.filter((b) => b.perHour !== 0);
  const known = running.filter((b) => b.perHour !== null);
  const counted = known.length ? known : running;
  const rate = known.length ? known.reduce((sum, b) => sum + b.perHour, 0) : running.length && CHANGE.perHour;
  return { rate, sec: Math.min(...counted.map((b) => b.onSec)) };
}

// 「哪一種先來就搭哪一種」平均要多久（等車＋搭車＋走路）。options 每筆 {rate, sec}，快的在前。
// 由快到慢加進來，比目前的期望值還慢的就不等它了。一種都沒有是 null
export function firstToCome(options) {
  let rates = 0;
  let weighted = 0;
  let best = null;
  const picked = [];
  for (const option of options) {
    if (best && option.sec >= best.sec) break;
    picked.push(option);
    rates += option.rate;
    weighted += option.rate * option.sec;
    const waitSec = HALF_HOUR_SEC / rates;
    best = { sec: waitSec + weighted / rates, waitSec, picked };
  }
  return best;
}

// 在 x 站上第二段平均要多久。一條路線只列一次（不會兩個方向都叫人搭）
function bestOnward(net, x, without, walkLeft) {
  const taken = new Set();
  return firstToCome(optionsAt(net, x, without, walkLeft).filter(({ line }) => !taken.has(line) && taken.add(line)));
}

// 同樣的站組、排除的路線、走得到的下車站，一次搜尋裡只算一遍
function onwardMemo(net) {
  const { group, routeOf, alightAt, walkTo, head, next, line } = net;
  const stops = new Map(); // 站組 → 在那裡能上第二段的路線，和它們下車後各要走幾秒（小到大）
  const at = (x) => {
    if (!stops.has(x)) {
      const lines = new Set();
      const walks = new Set();
      for (let e = head[x]; e !== -1; e = next[e]) {
        lines.add(line.of[routeOf[e]]);
        walks.add(walkTo[group[alightAt[e]]]);
      }
      stops.set(x, { lines, walks: [...walks].sort((a, b) => a - b) });
    }
    return stops.get(x);
  };
  const known = new Map();
  return (x, firstLine, walkLeft) => {
    const { lines, walks } = at(x);
    // 兩段不能是同一條路線；第一段的路線沒經過這裡時，答案和不排除一樣
    const without = lines.has(firstLine) ? firstLine : -1;
    // 還能走多遠只影響「哪幾個下車站可以」，可以的一樣多，答案就一樣
    let within = 0;
    while (within < walks.length && walks[within] < walkLeft) within += 1;
    if (within === 0) return null;
    const key = (x * (line.count + 1) + without + 1) * 4096 + within;
    if (!known.has(key)) known.set(key, bestOnward(net, x, without, walkLeft));
    return known.get(key);
  };
}

// 每種第一段（路線和方向）最好的轉乘站。走路的限制在挑站時就看：不合的換次好的站。
// mostWalkSec：上下車要走的路加起來要比它少；footSec：全程走路要幾秒
function bestByFirstLeg(net, mostWalkSec, footSec) {
  const { routes, start, group, walkFrom, first, boardAt, head, nearby, line } = net;
  const onward = onwardMemo(net);
  const found = new Map();
  for (let r = 0; r < routes.length; r += 1) {
    if (!usable(net, r)) continue;
    const key = line.of[r] * 256 + routes[r].dir;
    for (let e = start[r]; e < start[r + 1]; e += 1) {
      if (first[e] === Infinity) continue;
      const y = group[e];
      const walkLeft = mostWalkSec - walkFrom[group[boardAt[e]]];
      for (let n = nearby.start[y]; n < nearby.start[y + 1]; n += 1) {
        const x = nearby.list[n];
        if (head[x] === -1) continue;
        const rest = onward(x, line.of[r], walkLeft);
        if (!rest) continue;
        const totalSec = first[e] + nearby.sec[n] + rest.sec;
        // 就算不用等車也不比走路快的，不列
        if (totalSec - rest.waitSec >= footSec) continue;
        if (!found.has(key) || totalSec < found.get(key).totalSec) found.set(key, { totalSec, e, x, rest, walkLeft });
      }
    }
  }
  return [...found.values()];
}

// 一段車：哪條路線的第幾站到第幾站
function legOf({ routes, routeOf, start, group }, board, alight) {
  const r = routeOf[board];
  return { routeId: routes[r].id, fromIdx: board - start[r], toIdx: alight - start[r],
    fromGroup: group[board], toGroup: group[alight] };
}

// 第一段那一種車（來源＋號碼＋方向）裡，從 board 那一站也搭得到 y 站的支線，各取坐最少站的上下車。
// 平日沒車的支線假日可能有，也算
function firstBranches({ at, routes, routeOf, start, group, flag, row, booked }, board, y) {
  const kind = row.of[routeOf[board]];
  const best = new Map(); // 路線 → [上車, 下車]
  for (const i of at[group[board]]) {
    const r = routeOf[i];
    if (row.of[r] !== kind || booked[r] || flag[i] === -1) continue;
    let j = i + 1;
    while (j < start[r + 1] && (group[j] !== y || flag[j] === 1)) j += 1;
    if (j === start[r + 1]) continue;
    const pair = best.get(r);
    if (!pair || j - i < pair[1] - pair[0]) best.set(r, [i, j]);
  }
  return [...best].map(([r, [i, j]]) => ({ routeId: routes[r].id, fromIdx: i - start[r], toIdx: j - start[r] }));
}

// 第二段 board 那一筆的同一條路線、同方向裡，在同一站上得了車、下車走得到的支線，快的在前。
// 不知道班次的、平日沒車的都算：要看有沒有車趕得上，少列一條就可能把有車說成沒車。
// onSec：搭車加下車後走路幾秒；perHour：一小時幾班，不知道是 null
function secondBranches(net, to, board, walkLeft) {
  const { groups, routes, at, group, routeOf, second, alightAt, walkTo, line, row, booked, directRow, known, perHour } = net;
  const named = routeOf[board];
  const best = new Map(); // 路線 → 上車的 entry
  for (const e of at[group[board]]) {
    const r = routeOf[e];
    if (line.of[r] !== line.of[named] || routes[r].dir !== routes[named].dir) continue;
    if (booked[r] || directRow[row.of[r]] || second[e] === Infinity || walkTo[group[alightAt[e]]] >= walkLeft) continue;
    // 一樣快時取後面的，和 optionsAt 挑到的同一個
    if (!best.has(r) || second[e] <= second[best.get(r)]) best.set(r, e);
  }
  return [...best.values()].sort((a, b) => second[a] - second[b]).map((e) => {
    const { routeId, fromIdx, toIdx, toGroup } = legOf(net, e, alightAt[e]);
    return { routeId, fromIdx, toIdx, walkTo: dist(position(to), position(groups[toGroup])), onSec: second[e],
      perHour: known[routeOf[e]] ? perHour[routeOf[e]] : null };
  });
}

function toWay(net, from, to, { totalSec, e, x, rest, walkLeft }) {
  const { groups, group, along, first, boardAt, alightAt, routeOf } = net;
  const away = (end, g) => dist(position(end), position(groups[g]));
  const y = group[e];
  const firstLeg = legOf(net, boardAt[e], e);
  return {
    first: { ...firstLeg, walkFrom: away(from, firstLeg.fromGroup), branches: firstBranches(net, boardAt[e], y) },
    change: { fromGroup: y, toGroup: x, walkM: dist(position(groups[y]), position(groups[x])) },
    seconds: rest.picked.map(({ e: board }) => {
      const alight = alightAt[board];
      return { ...legOf(net, board, alight), walkTo: away(to, group[alight]),
        rideSec: driveSec(along[alight] - along[board], net.routes[routeOf[board]].src),
        branches: secondBranches(net, to, board, walkLeft) };
    }),
    firstSec: first[e],
    waitSec: rest.waitSec,
    totalSec,
  };
}

// perDay(route)：那條路線平日一天幾班，不知道是 null，沒有車是 0
export function createChanges(index, { perDay = () => null } = {}) {
  let net = null; // 第一次搜尋才建，不拖慢開啟
  return {
    // 從 from 到 to（{lat, lon}）轉一次的走法，每種第一段一個，快的在前
    find(from, to, { placeM = WALK.placeM, most = CHANGE.candidates } = {}) {
      net ??= layOut(index, perDay);
      markEnds(net, from, to, placeM);
      net.directRow.fill(0);
      for (let r = 0; r < net.routes.length; r += 1) {
        if (sweepForward(net, r)) net.directRow[net.row.of[r]] = 1;
        sweepBackward(net, r);
      }
      linkSeconds(net);
      const apart = dist(position(from), position(to));
      // 要走的路快到直線距離的 mostShare 時，搭車省不了多少
      return bestByFirstLeg(net, walkSec(WALK.mostShare * apart), walkSec(apart))
        .sort((a, b) => a.totalSec - b.totalSec)
        .slice(0, most)
        .map((found) => toWay(net, from, to, found));
    },
  };
}
