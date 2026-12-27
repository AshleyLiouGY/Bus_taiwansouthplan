// 地名搜尋。資料來自 places/（tools/build_places.py），一個縣市一個檔。
import { PLACES, T } from '../config.js';
import { dist } from '../geo/line.js';
import { matchKey, otherForms, search } from './catalog.js';

// 地名檔裡沒有縣市名，由檔名決定
const COUNTIES = { taichung: '臺中市', changhua: '彰化縣', yunlin: '雲林縣', 'chiayi-city': '嘉義市',
  chiayi: '嘉義縣', tainan: '臺南市' };

// load(name) 讀 places/<name>.json；name 是 'list' 或縣市檔名
export function createPlaces({ load, catalog }) {
  let list = null;
  // 縣市檔名 → { items: 搜尋項目, leads: 要排在同名站牌前面的地點, hidden: 站組 → 它旁邊地點的別名 }
  const loaded = new Map();
  let all = catalog.stopItems;
  let pending = null;
  let state = 'idle';

  // 站名的比對字 → 站組和位置，用來略掉站牌旁的同名地點
  const stopsAt = new Map();
  for (const { keys: [key], value } of catalog.stopItems) {
    const { lat, lon } = catalog.stopEnd(value.group);
    if (!stopsAt.has(key)) stopsAt.set(key, []);
    stopsAt.get(key).push({ group: value.group, at: [lat, lon] });
  }

  // 每個縣市只在讀到時整理一次，打字時只做比對
  function prepare(county, { towns, places }) {
    const items = [];
    const leads = [];
    const counts = new Map();
    const hidden = new Map();
    for (const [name, latE5, lonE5, town, aliases = []] of places) {
      const [lat, lon] = [latE5 / 1e5, lonE5 / 1e5];
      const key = matchKey(name);
      const known = aliases.map((alias) => ({ alias, key: matchKey(alias) }));
      const namesakes = stopsAt.get(key) ?? [];
      const within = (m) => namesakes.filter((stop) => dist(stop.at, [lat, lon]) <= m);
      const beside = within(T.samePlaceM);
      let before = null; // 要排在哪些站組前面
      if (beside.length) {
        // 站牌不知道這些別名，不交給它們的話，用別名就什麼都找不到
        for (const { group } of beside) hidden.set(group, [...(hidden.get(group) ?? []), ...known]);
        const near = within(PLACES.splitM);
        if (near.length < 2) continue;
        before = new Set(near.map((stop) => stop.group));
      }
      const where = `${county}${towns[town] ?? ''}`;
      const same = JSON.stringify([name, where]);
      counts.set(same, (counts.get(same) ?? 0) + 1);
      // 「站」結尾的地名多半是加油站、充電站，不能當成火車站，所以只有「車站」才找另一種叫法
      // 排在站牌前面的那些，另一種叫法和站牌一樣多，查得到站牌時也查得到它
      const forms = before || key.includes('車站') ? otherForms(key) : [];
      const item = { keys: [key], others: [...forms, ...known.map((a) => a.key)],
        value: { name, lat, lon, where, same, own: [key, ...forms], known } };
      if (before) leads.push({ item, before });
      else items.push({ ...item, kind: 1 });
    }
    for (const { value } of [...items, ...leads.map((l) => l.item)]) value.shared = counts.get(value.same) > 1;
    return { items, leads, hidden };
  }

  // 認得別名的站牌另做一份，catalog 的站名清單不動。每次都從原本的清單做起，重讀也不會重複加
  function merge(counties) {
    const extra = new Map();
    for (const { hidden } of counties) {
      for (const [group, known] of hidden) extra.set(group, [...(extra.get(group) ?? []), ...known]);
    }
    const stops = catalog.stopItems.map((item) => {
      const known = extra.get(item.value.group);
      if (!known?.length) return item;
      const own = [...item.keys, ...(item.others ?? [])];
      return { ...item, others: [...(item.others ?? []), ...known.map((a) => a.key)],
        value: { ...item.value, own, known } };
    });
    // 插在那些站裡的第一個前面；同一類裡沒有 kind 的照清單的順序
    let waiting = counties.flatMap((c) => c.leads);
    const ordered = stops.flatMap((item) => {
      const first = waiting.filter((lead) => lead.before.has(item.value.group));
      if (!first.length) return [item];
      waiting = waiting.filter((lead) => !first.includes(lead));
      return [...first.map((lead) => lead.item), item];
    });
    return ordered.concat(...counties.map((c) => c.items));
  }

  async function loadAll() {
    if (!list) {
      const names = await load('list');
      // 內容不對就不留著，下次重讀
      if (!Array.isArray(names)) throw new Error('地名清單讀不懂');
      list = names;
    }
    const results = await Promise.allSettled(list.filter((name) => !loaded.has(name)).map(async (name) => {
      loaded.set(name, prepare(COUNTIES[name] ?? '', await load(name)));
      // 照清單的順序排，不照讀好的先後
      all = merge(list.map((n) => loaded.get(n)).filter(Boolean));
    }));
    if (results.some((r) => r.status === 'rejected')) throw new Error('有地名檔讀不到');
  }

  function start() {
    if (state === 'ready') return Promise.resolve();
    if (!pending) {
      state = 'loading';
      pending = loadAll().then(() => { state = 'ready'; }, () => { state = 'failed'; })
        .finally(() => { pending = null; });
    }
    return pending;
  }

  // 自己的名字（含車站的另一種叫法）找不到時，是靠哪一個別名找到的：相同的先，再來開頭相同的
  function foundBy({ own, known }, query) {
    if (own.some((key) => key.includes(query))) return undefined;
    const match = (test) => known.find(({ key }) => test(key));
    return (match((key) => key === query) ?? match((key) => key.startsWith(query)) ?? match((key) => key.includes(query)))?.alias;
  }

  // 附近最近的站名要掃過所有站組，所以只替列出來的結果算
  function result(value, query) {
    const alias = value.known && foundBy(value, query);
    if (value.group !== undefined) return { type: 'stop', ...catalog.stopEnd(value.group), ...(alias && { alias }) };
    const { name, lat, lon, where, shared } = value;
    const near = shared ? catalog.nearest({ lat, lon }) : null;
    const detail = near ? `${where}，近${catalog.stopEnd(near.group).name}` : where;
    return { type: 'place', name, label: `${name}（${detail}）`, lat, lon, group: null, ...(alias && { alias }) };
  }

  return {
    start,
    search(text, max = PLACES.most) {
      const query = matchKey(text);
      return search(all, text, max).map((value) => result(value, query));
    },
    state: () => state,
  };
}
