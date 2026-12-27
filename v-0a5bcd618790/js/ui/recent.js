// 最近查過的紀錄和查路線的列表（設計 3.1、3.5）。不碰畫面
import { WALK } from '../config.js';
import { dist } from '../geo/line.js';
import { routeName, needsBooking } from './format.js';
import { goHash } from './router.js';

const KEY = 'bus.recent';
const MAX = 5;

// 目的地的一端：'me'、站牌編號，或地點 {name, lat, lon}
const degree = (value, most) => Number.isFinite(value) && Math.abs(value) <= most;
const validEnd = (end) => (typeof end === 'string' ? end !== ''
  : typeof end?.name === 'string' && end.name !== '' && degree(end.lat, 90) && degree(end.lon, 180));
const valid = (e) => (e?.type === 'trip' && Boolean(e.from && e.to)) || (e?.type === 'route' && Boolean(e.id))
  || (e?.type === 'go' && validEnd(e.from) && validEnd(e.to) && !(e.from === 'me' && e.to === 'me'));
// 地點是物件，比內容
const key = (e) => JSON.stringify([e.type, e.id, e.from, e.to]);
const same = (a, b) => key(a) === key(b);

// 站到站（trip）和目的地（go）記法不同：兩端是一樣的地方就是同一趟。同一種的照上面比
function samePlaces(a, b, groups) {
  if (a.type === b.type || ![a, b].every((e) => e.type === 'trip' || e.type === 'go')) return false;
  // 存的是站牌編號就找它的站組；我的位置找不到任何一組，不和別的併
  const placeOf = (end) => (typeof end === 'string' ? groups.find((g) => g.stops.includes(end)) : end);
  return ['from', 'to'].every((side) => {
    const [p, q] = [placeOf(a[side]), placeOf(b[side])];
    return Boolean(p && q) && p.name === q.name && dist([p.lat, p.lon], [q.lat, q.lon]) <= WALK.sameM;
  });
}

export const addRecent = (list, entry, groups = []) => [entry,
  ...list.filter((e) => !same(e, entry) && !samePlaces(e, entry, groups))].slice(0, MAX);

export function loadRecent(storage) {
  try {
    const saved = JSON.parse(storage.getItem(KEY));
    return Array.isArray(saved) ? saved.filter(valid).slice(0, MAX) : [];
  } catch {
    return [];
  }
}

export function saveRecent(storage, list) {
  try {
    storage.setItem(KEY, JSON.stringify(list));
  } catch { /* 存不進去只是下次看不到 */ }
}

// 站組編號每次重建資料都會變，所以存每組裡的一個站牌編號
export const tripEntry = (groups, from, to) => ({ type: 'trip', from: groups[from].stops[0], to: groups[to].stops[0] });

// ends 是網址裡的兩端（router.js）。我的位置只記代號
export function goEntry(groups, from, to) {
  const saved = (end) => {
    if (end.kind === 'me') return 'me';
    return end.kind === 'group' ? groups[end.group].stops[0] : { name: end.name, lat: end.lat, lon: end.lon };
  };
  return { type: 'go', from: saved(from), to: saved(to) };
}

// 換成現在資料裡的網址和文字；找不到的不列
export function resolveRecent(list, index) {
  const groupOf = (uid) => index.groups.findIndex((g) => g.stops.includes(uid));
  const lines = list.flatMap((entry) => {
    if (entry.type === 'route') {
      const route = index.routes.find((r) => r.id === entry.id);
      if (!route) return [];
      return [{ entry, href: `#/route/${encodeURIComponent(route.id)}`,
        text: `${routeName(route)}　${route.from} ↔ ${route.to}${needsBooking(route) ? '（需預約）' : ''}` }];
    }
    if (entry.type === 'go') {
      const end = (saved) => {
        if (saved === 'me') return { kind: 'me', name: '我的位置' };
        if (typeof saved !== 'string') return { kind: 'point', ...saved };
        const group = groupOf(saved);
        return group < 0 ? null : { kind: 'group', group, name: index.groups[group].name };
      };
      const [start, stop] = [end(entry.from), end(entry.to)];
      return start && stop ? [{ entry, href: goHash(start, stop), text: `${start.name} 到 ${stop.name}` }] : [];
    }
    const from = groupOf(entry.from);
    const to = groupOf(entry.to);
    if (from < 0 || to < 0) return [];
    return [{ entry, href: `#/from/${from}/to/${to}`, text: `${index.groups[from].name} 到 ${index.groups[to].name}` }];
  });
  // 以前存成兩筆的只列新的那筆
  return lines.filter((line, i) => !lines.slice(0, i).some((newer) => samePlaces(newer.entry, line.entry, index.groups)));
}

/** 查路線的列表：另一個方向已經有一列的就不再列，其他的都不併。counterpart(id) 是另一個方向的 id。 */
export function routeRows(routes, counterpart) {
  const others = new Set();
  return routes.filter(({ id }) => {
    if (others.has(id)) return false;
    others.add(counterpart(id));
    return true;
  });
}
