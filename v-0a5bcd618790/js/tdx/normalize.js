// 把 TDX 的欄位整理成共用型別。缺少可用時間或位置的紀錄回傳 null（toEsts 回傳 []）

export function parseTime(value) {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

// 沒有車時，各縣市給 ""、"-1" 或不給
const toPlate = (value) => (value && value !== '-1' ? value : null);
const toSec = (value) => (Number.isFinite(value) && value >= 0 ? value : null);
const toCount = (value) => (Number.isInteger(value) && value >= 0 ? value : null);

export function toPos(raw) {
  const t = parseTime(raw?.GPSTime);
  const lat = raw?.BusPosition?.PositionLat;
  const lon = raw?.BusPosition?.PositionLon;
  if (t === null || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return { plate: toPlate(raw.PlateNumb), subUid: raw.SubRouteUID ?? null, dir: raw.Direction ?? null,
    lat, lon, t, duty: raw.DutyStatus ?? null };
}

export function toEvt(raw) {
  const t = parseTime(raw?.GPSTime);
  const type = { 0: 'depart', 1: 'arrive' }[raw?.A2EventType];
  if (t === null || !type) return null;
  return { plate: toPlate(raw.PlateNumb), subUid: raw.SubRouteUID ?? null, dir: raw.Direction ?? null,
    stopUid: raw.StopUID ?? null, seq: raw.StopSequence ?? null, type, t, duty: raw.DutyStatus ?? null };
}

export function toEsts(raw) {
  const t = parseTime(raw?.DataTime) ?? parseTime(raw?.SrcUpdateTime)
    ?? parseTime(raw?.SrcTransTime) ?? parseTime(raw?.UpdateTime);
  if (t === null) return [];
  const buses = raw.Estimates?.length ? raw.Estimates : [raw];
  // 外層的 StopCountDown 說的是外層那輛車；只有一輛時就是它
  const outer = (bus) => (buses.length === 1 || bus.PlateNumb === raw.PlateNumb ? raw.StopCountDown : null);
  return buses.map((bus) => ({
    plate: toPlate(bus.PlateNumb), subUid: raw.SubRouteUID ?? null, dir: raw.Direction ?? null,
    stopUid: raw.StopUID ?? null, seq: raw.StopSequence ?? null, sec: toSec(bus.EstimateTime),
    left: toCount(bus.StopCountDown ?? outer(bus)),
    stopStatus: raw.StopStatus ?? 0, nextAt: parseTime(raw.NextBusTime), t,
  }));
}
