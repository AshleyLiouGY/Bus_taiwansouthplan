// 站名與路線的搜尋、直達判斷、路線資料載入。資料來自 index.json（tools/build_data.py）。
import { T, WALK } from '../config.js';
import { dist } from '../geo/line.js';

// 與 Python 端的 norm_name 相同；「月台」不是地名
// 不用回顧比對（lookbehind）：iOS 16.4 以前的 Safari 整個檔案會讀不進去
const normalize = (text) => text.normalize('NFKC').replace(/月台|台/g, (m) => (m === '月台' ? m : '臺')).trim();
// 打字常打成另一個寫法（高美濕地的站牌寫「溼」）。只用在比對，顯示的名稱照原樣
const VARIANTS = new Map([...'溼濕舘館峯峰裏裡塩鹽双雙啓啟恒恆敎教煙菸岩巖邨村'.matchAll(/(.)(.)/g)].map(([, from, to]) => [from, to]));
const VARIANT = new RegExp(`[${[...VARIANTS.keys()].join('')}]`, 'g');
// 比對用：再忽略大小寫、空格和異體字
export const matchKey = (text) => normalize(text).toLowerCase().replace(/\s+/g, '').replace(VARIANT, (c) => VARIANTS.get(c));

const collator = new Intl.Collator('zh-Hant', { numeric: true });

const EXACT = 0;
const PREFIX = 1;
const CONTAINS = 2;
const NONE = 3;

function rank(key, query) {
  if (key === query) return EXACT;
  if (key.startsWith(query)) return PREFIX;
  return key.includes(query) ? CONTAINS : NONE;
}

// 資料裡有些火車站叫「X車站」（例如臺中車站），有些叫「X火車站」：另一種叫法也要找得到
// 「車站」「站」前面要有字：「車站前」是在車站前面的站牌，不是火車站
export function otherForms(key) {
  const forms = [];
  if (key.includes('火車站')) forms.push(key.replaceAll('火車站', '車站'));
  else if (/.車站/.test(key)) forms.push(key[0] + key.slice(1).replaceAll('車站', '火車站'));
  // 也有只叫「X站」的（例如新營站）。高鐵站和捷運站不是火車站
  if (/.站$/.test(key) && !key.endsWith('車站') && !/高鐵|捷運/.test(key)) forms.push(`${key.slice(0, -1)}火車站`);
  return forms;
}

// items 事先排好同一類裡的順序；每一項有一或多個比對用的 keys，others 是另一種叫法
// kind 是 1 的（地名）在同一類裡排在沒有 kind 的（站牌）後面
export function search(items, text, max) {
  const query = matchKey(text);
  if (!query) return [];
  // 依序是：相符的程度、站牌或地名、自己的名字或另一種叫法
  const found = Array.from({ length: NONE * 4 }, () => []);
  for (const item of items) {
    let best = NONE * 2;
    for (const key of item.keys) best = Math.min(best, rank(key, query) * 2);
    for (const key of item.others ?? []) best = Math.min(best, rank(key, query) * 2 + 1);
    if (best < NONE * 2) found[(best >> 1) * 4 + (item.kind ?? 0) * 2 + (best & 1)].push(item.value);
  }
  return found.flat().slice(0, max);
}

function countBy(list, keyOf) {
  const counts = new Map();
  for (const item of list) counts.set(keyOf(item), (counts.get(keyOf(item)) ?? 0) + 1);
  return counts;
}

// 同名的站附縣市鄉鎮；連縣市鄉鎮都相同的，再附最多兩個經過的路線名
function makeLabels(groups, routes) {
  const place = (g) => `${g.county ?? ''}${g.town ?? ''}`;
  const full = (g) => JSON.stringify([g.name, g.county, g.town]);
  const names = countBy(groups, (g) => g.name);
  const places = countBy(groups, full);
  const serving = new Map();
  groups.forEach((g, i) => {
    if (places.get(full(g)) > 1) serving.set(i, new Set());
  });
  for (const route of routes) {
    for (const i of route.g) serving.get(i)?.add(route.name);
  }
  return groups.map((g, i) => {
    if (names.get(g.name) === 1) return g.name;
    const some = [...(serving.get(i) ?? [])].sort(collator.compare).slice(0, 2);
    const detail = [place(g), some.join('、')].filter(Boolean).join('，');
    return detail ? `${g.name}（${detail}）` : g.name;
  });
}

const position = ({ lat, lon }) => [lat, lon];

// 兩端可以用的站組 → 離那一端幾公尺：選的站（地名沒有）和 radius 公尺內的站。
// 兩圈都在裡面的站只歸比較近的那一端（一樣近就都不算），免得叫人到目的地旁邊上車
function nearEnds(groups, from, to, radius) {
  const [start, end] = [position(from), position(to)];
  const chosen = ({ group }) => new Map(group === null ? [] : [[group, 0]]);
  const board = chosen(from);
  const alight = chosen(to);
  groups.forEach((group, i) => {
    if (i === from.group || i === to.group) return;
    const toStart = dist(start, position(group));
    const toEnd = dist(end, position(group));
    if (toStart <= radius && toStart < toEnd) board.set(i, Math.max(toStart, T.nearLeastM));
    if (toEnd <= radius && toEnd < toStart) alight.set(i, Math.max(toEnd, T.nearLeastM));
  });
  return { board, alight };
}

// 一條路線裡兩端離選的站最近的一段，一樣近時取站數最少的
function bestRide({ g, b, loop }, { board, alight }) {
  // 循環線首末同站時，繞一圈的站數要少算一個
  const ring = g.length > 1 && g[0] !== -1 && g[0] === g[g.length - 1] ? g.length - 1 : g.length;
  let best = null;
  for (let fromIdx = 0; fromIdx < g.length; fromIdx += 1) {
    if (!board.has(g[fromIdx]) || b[fromIdx] === -1) continue;
    for (let toIdx = 0; toIdx < g.length; toIdx += 1) {
      if (!alight.has(g[toIdx]) || b[toIdx] === 1 || (!loop && toIdx < fromIdx)) continue;
      const off = board.get(g[fromIdx]) + alight.get(g[toIdx]);
      const rideStops = toIdx > fromIdx ? toIdx - fromIdx : toIdx - fromIdx + ring;
      // 站數相同時（循環線總站首末兩筆），取不必繞過終點的那一段
      const better = !best || off < best.off || (off === best.off && (rideStops < best.rideStops
        || (rideStops === best.rideStops && toIdx > fromIdx && best.toIdx < best.fromIdx)));
      if (better) best = { fromIdx, toIdx, rideStops, fromGroup: g[fromIdx], toGroup: g[toIdx], off };
    }
  }
  return best;
}

// 起訖相反：站組對調，或名稱對調。-1 是沒有分組的站
const sameGroup = (a, b) => a === b && a !== -1;
const mirrored = (a, b) => (sameGroup(a.g[0], b.g.at(-1)) && sameGroup(a.g.at(-1), b.g[0])) || (a.from === b.to && a.to === b.from);

// 兩條路線合起來的站裡，共同的佔多少
function sharedPart(a, b) {
  const [one, other] = [a, b].map(({ g }) => new Set(g.filter((group) => group !== -1)));
  const common = [...one].filter((group) => other.has(group)).length;
  return common / Math.max(one.size + other.size - common, 1);
}

export function createCatalog(index, loadRoute) {
  const { groups } = index;
  const byId = new Map();
  for (const route of index.routes) {
    if (!byId.has(route.id)) byId.set(route.id, route);
  }
  const routes = [...byId.values()];

  // 名稱只在建立時整理一次，每次打字只做比對
  const labels = makeLabels(groups, routes);
  // 經過每個站的不同路線（來源加號碼，兩個方向和支線算一條）。-1 是沒有分組的站
  const through = groups.map(() => new Set());
  for (const route of routes) {
    for (const i of route.g) through[i]?.add(`${route.src}|${route.name}`);
  }
  // 路線多的站多半才是要找的那個
  const stopItems = groups
    .map((g, group) => ({
      served: through[group].size,
      size: g.stops.length,
      keys: [matchKey(g.name)],
      others: otherForms(matchKey(g.name)),
      value: { group, name: g.name, county: g.county, town: g.town, label: labels[group] },
    }))
    .sort((a, b) => b.served - a.served || b.size - a.size);
  const routeItems = [...routes]
    .sort((a, b) => collator.compare(a.name, b.name) || a.dir - b.dir)
    .map((route) => ({ keys: [matchKey(route.name), matchKey(route.subName)], value: route }));

  const loading = new Map();

  function route(id) {
    if (!byId.has(id)) return Promise.reject(new Error(`找不到路線：${id}`));
    if (!loading.has(id)) {
      const promise = new Promise((resolve) => resolve(loadRoute(id))).then((file) => {
        // 網站更新到一半時，路線檔和站牌資料可能不是同一版，站的編號就對不上
        if (file?.stops?.length !== byId.get(id).g.length) throw new Error(`路線檔的站數和站牌資料不同：${id}`);
        return file;
      });
      loading.set(id, promise);
      promise.catch(() => loading.delete(id)); // 失敗的不快取，下次再試
    }
    return loading.get(id);
  }

  // 同一條路線反方向的那些
  function otherWay(entry) {
    if (!entry || (entry.dir !== 0 && entry.dir !== 1)) return [];
    return routes.filter((r) => r.src === entry.src && r.routeUid === entry.routeUid && r.dir === 1 - entry.dir);
  }

  function opposite(routeId) {
    const entry = byId.get(routeId);
    let found = otherWay(entry);
    // 依序用子路線名、起訖對調縮小範圍，沒有符合的就不縮
    for (const match of [(r) => r.subName === entry.subName,
      (r) => r.from === entry.to && r.to === entry.from]) {
      const narrowed = found.filter(match);
      if (narrowed.length) found = narrowed;
    }
    return found[0]?.id ?? null;
  }

  function counterpart(routeId) {
    const entry = byId.get(routeId);
    const [best] = otherWay(entry)
      .map((r) => ({ id: r.id, score: [Number(r.subName === entry.subName), Number(mirrored(entry, r)), sharedPart(entry, r)] }))
      .filter(({ score: [named, turned, part] }) => named || turned || part >= T.sameStopsShare)
      .sort((a, b) => b.score[0] - a.score[0] || b.score[1] - a.score[1] || b.score[2] - a.score[2]);
    return best?.id ?? null;
  }

  // 一端：{ name, label, lat, lon, group }
  function stopEnd(group) {
    const found = Number.isInteger(group) ? groups[group] : undefined;
    return found ? { name: found.name, label: labels[group], lat: found.lat, lon: found.lon, group } : null;
  }

  // 每條路線取兩端走路加起來最短的一段。走路少的在前，再來站數少的
  function ridesBetween(from, to, radius) {
    const ends = nearEnds(groups, from, to, radius);
    const found = [];
    for (const route of routes) {
      const ride = bestRide(route, ends);
      if (ride) found.push({ routeId: route.id, ...ride });
    }
    // 選的站在前：一列的支線都沒有車時，先寫在選的站上車的
    return found.sort((a, b) => a.off - b.off || a.rideStops - b.rideStops).map(({ off, ...ride }) => ride);
  }

  return {
    stopItems, // 地名搜尋要和站名排在一起

    searchStops: (text, max = 12) => search(stopItems, text, max),

    searchRoutes: (text, max = 30) => search(routeItems, text, max),

    direct(fromGroup, toGroup) {
      // -1 是沒有分組的站，不能拿來配對
      if (fromGroup === toGroup || fromGroup === -1 || toGroup === -1) return [];
      return ridesBetween(stopEnd(fromGroup), stopEnd(toGroup), T.nearGroupM);
    },

    stopEnd,

    // 兩端是地名、站名或我的位置；walkFrom、walkTo 是上下車站離那一端的直線公尺
    directBetween(from, to, { placeM = WALK.placeM } = {}) {
      if (from.group !== null && from.group === to.group) return [];
      // 選的站那一端也找 placeM：只找 200 公尺的話，三分之一以上的起訖反而找不到直達車
      return ridesBetween(from, to, placeM).map((ride) => ({ ...ride,
        walkFrom: dist(position(from), position(groups[ride.fromGroup])),
        walkTo: dist(position(to), position(groups[ride.toGroup])) }));
    },

    // 直線距離最近的站組
    nearest(end) {
      const from = position(end);
      let best = null;
      groups.forEach((group, i) => {
        const m = dist(from, position(group));
        if (!best || m < best.m) best = { group: i, m };
      });
      return best;
    },

    route,

    opposite,

    // 查路線的畫面上，另一個方向是哪一條。寧可沒有，也不配不像的
    counterpart,

    // 對面反方向的站牌：同一站組裡離得最近的。沒有，或兩個方向共用一支時是 null
    async oppositeStop(routeId, idx) {
      const other = byId.get(opposite(routeId));
      const group = byId.get(routeId)?.g[idx] ?? -1;
      if (!other || group === -1 || !other.g.includes(group)) return null;
      const [own, across] = await Promise.all([route(routeId), route(other.id)]);
      const { uid, lat, lon } = own.stops[idx];
      const away = (stop) => dist([lat, lon], [stop.lat, stop.lon]);
      return across.stops.filter((stop, i) => other.g[i] === group && stop.uid !== uid && away(stop) > 0)
        .sort((a, b) => away(a) - away(b))[0] ?? null;
    },
  };
}
