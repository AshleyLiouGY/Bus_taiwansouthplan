// 連線檢查頁的「數一數車」：資料裡有幾輛車。用來對照查路線的畫面，
// 所以只看回答本身，不用那個畫面的任何程式
import { toPos, toEvt } from './tdx/normalize.js';

const DIRECTIONS = { 0: '去程', 1: '返程', 2: '迴圈' };
const ORDER = ['去程', '返程', '迴圈', '不明'];

/**
 * raw 是 {A1, A2} 的原始回答。每個車牌只算一次，照兩種回答裡最新的那一筆。
 * 回傳每個子路線和方向一列 {name, dir, total, finished 已收班, silent 太久沒回報, expected 應該看到的}。
 */
export function countBuses({ A1, A2 }, { now, finishedSec }) {
  const newest = new Map();
  for (const [list, read] of [[A1, toPos], [A2, toEvt]]) {
    for (const raw of list) {
      const record = read(raw);
      if (!record?.plate || newest.get(record.plate)?.record.t >= record.t) continue;
      newest.set(record.plate, { record, name: raw.SubRouteName?.Zh_tw });
    }
  }
  const rows = new Map();
  for (const { record: { subUid, dir, duty, t }, name } of newest.values()) {
    const way = DIRECTIONS[dir] ?? '不明';
    const key = JSON.stringify([subUid, way]);
    if (!rows.has(key)) rows.set(key, { name: name ?? subUid, dir: way, total: 0, finished: 0, silent: 0, expected: 0 });
    const row = rows.get(key);
    row.total += 1;
    if (duty === 2) row.finished += 1;
    else if (now - t > finishedSec * 1000) row.silent += 1;
    else row.expected += 1;
  }
  return [...rows.values()].sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-Hant', { numeric: true })
    || ORDER.indexOf(a.dir) - ORDER.indexOf(b.dir));
}
