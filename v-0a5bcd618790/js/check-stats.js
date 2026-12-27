// 「量回報間隔」的統計

export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// samples：依收到順序的 {poll /* 第幾次成功查詢，從 1 起 */, plate, t /* 定位時間 */, at /* 收到時間 */,
// stopUid, type /* 只有 A2 有 */}，時間是毫秒；回傳值以秒為單位。
// 延遲只量「新資訊多晚到」：每筆紀錄只算第一次看到的那次，第一次查詢回來的（量測前就存在）不算。
// 回報間隔不列收到時已超過 maxAgeSec 的舊紀錄（多半已收班），另外回報筆數
export function reportStats(samples, { maxAgeSec, minSightings }) {
  const seen = new Set();
  const byPlate = new Map();
  const delays = [];
  let skipped = 0;
  for (const { poll, plate, t, at, stopUid, type } of samples) {
    if (!plate) continue;
    const key = JSON.stringify([plate, t, stopUid, type]);
    const first = !seen.has(key) && poll > 1;
    seen.add(key);
    const delay = (at - t) / 1000;
    if (first) delays.push(delay);
    if (!first && at - t > maxAgeSec * 1000) {
      skipped++;
      continue;
    }
    if (!byPlate.has(plate)) byPlate.set(plate, { times: new Set(), delays: [] });
    const bus = byPlate.get(plate);
    bus.times.add(t);
    if (first) bus.delays.push(delay);
  }
  const enough = delays.length >= minSightings;
  const intervals = [];
  const buses = [...byPlate].map(([plate, bus]) => {
    const times = [...bus.times].sort((a, b) => a - b);
    const gaps = times.slice(1).map((t, i) => (t - times[i]) / 1000);
    intervals.push(...gaps);
    return { plate, interval: median(gaps), delay: enough ? median(bus.delays) : null };
  });
  return { buses, interval: median(intervals), delay: enough ? median(delays) : null,
    sightings: delays.length, skipped };
}

export const delayText = ({ delay }) => (delay === null ? '資料太少，無法判斷' : `${Math.round(delay)} 秒`);
