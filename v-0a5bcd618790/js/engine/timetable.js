// 沒有預估時看時刻表（設計 4.7）。不碰畫面，現在時間由呼叫端傳入。
// 時刻表只有起點的發車時間。原則：寧可晚一點，也不說錯「末班車已過」
import { TIMETABLE } from '../config.js';
import { openStretches, openBetween } from './open.js';

const DAY_MS = 86400000;
const ZONE_MS = 8 * 3600000; // 臺北固定快 8 小時，沒有日光節約
export const MIN_MS = 60000;
/** 轉車的第二段：半夜過後到這個時間以前發的車，算前一天的。 */
export const DAY_ENDS_MS = TIMETABLE.dayEndsHour * 60 * MIN_MS;
// planOf 的界線晚一點：凌晨 3 點整發的那班，前一天下午就要說是下一班
const PLAN_ENDS_MS = TIMETABLE.planEndsHour * 60 * MIN_MS;

// 時速 kmh 開 d 公尺要幾毫秒
export const travel = (d, kmh) => d * 3600 / kmh;
/** 開得最快的車從起點開 d 公尺要幾毫秒。openM：其中很長沒有站的路段幾公尺 */
export const fastest = (d, openM) => travel(d - openM, TIMETABLE.fastKmh) + travel(openM, TIMETABLE.openKmh);
/** 平常要幾毫秒。savedSec：那些路段比時速 usualKmh 少開幾秒 */
export const usually = (d, savedSec) => travel(d, TIMETABLE.usualKmh) - savedSec * 1000;
// 1970-01-01 是星期四；星期日是 0，和時刻表的 days 一樣
export const weekday = (day) => (day + 4) % 7;

const timesWhen = (timetable, wanted) => new Set(timetable.filter(wanted).flatMap((entry) => entry.at));
const runsOn = (timetable, day) => timesWhen(timetable, (entry) => entry.days[weekday(day)] === '1');
const differ = (a, b) => a.size !== b.size || [...a].some((x) => !b.has(x));

/** 時間（毫秒）是臺北的第幾天，給 departuresOn 用。 */
export const taipeiDay = (time) => Math.floor((time + ZONE_MS) / DAY_MS);
/** 臺北的第 day 天 00:00 是什麼時間（毫秒）。 */
export const dayStart = (day) => day * DAY_MS - ZONE_MS;

// '05:30' 是那一天的第幾毫秒
function sinceMidnight(time) {
  const [hour, minute] = time.split(':').map(Number);
  return (hour * 60 + minute) * MIN_MS;
}

/** 第 day 天起點發車的班次 [{dep: 毫秒}]，同一個時間只算一次。 */
export const departuresOn = (timetable, day) => [...runsOn(timetable, day)]
  .map((time) => ({ dep: dayStart(day) + sinceMidnight(time) }));

/** 第 day 天的班次和國定假日的班次是不是不同：那天如果是國定假日，實際的車可能和時刻表寫的不一樣。
 * before：只看那一天幾毫秒以前發的 */
export function holidayDiffers(timetable, day, before = Infinity) {
  const early = (times) => new Set([...times].filter((time) => sinceMidnight(time) < before));
  return differ(early(runsOn(timetable, day)), early(timesWhen(timetable, (entry) => entry.holiday === 1)));
}

/** 路線檔裡第 idx 站的那一條，給 planOf 用。 */
export const lineAt = (route, idx, seen = []) => ({ timetable: route.timetable, d: route.stops[idx].d - route.stops[0].d, seen,
  open: openStretches(route.stops) });

// 看到的車走了哪一班：發車時間對得上的（照快車、慢車的速度，t 時開得到 d 公尺）裡面，照一般車速也到得了的最新一班；
// 沒有的話取最早的。它和更早的班次都不再等：沒有預估紀錄，就沒有車正往這一站開。每一輛各自判斷
function markSeen(departures, { t, d }, open) {
  const { openM, savedSec } = openBetween(open, 0, d, TIMETABLE.usualKmh);
  const earliest = t - travel(d, TIMETABLE.slowKmh) - TIMETABLE.lateMin * MIN_MS;
  const latest = t - fastest(d, openM) + TIMETABLE.earlyMin * MIN_MS;
  const fit = departures.filter(({ dep }) => dep >= earliest && dep <= latest);
  if (!fit.length) return;
  const pick = fit.findLast(({ dep }) => dep <= t - usually(d, savedSec)) ?? fit[0];
  for (const departure of departures) if (departure.dep <= pick.dep) departure.gone = true;
}

/**
 * lines 是每條支線的 {timetable, d: 從起點到上車站幾公尺, seen, open}。seen 是這條支線到過或過了上車站的車
 * [{t: 時間, d: 那時離起點幾公尺}]，一輛車一趟一筆；open 是 openStretches 的答案，沒有很長沒有站的路段可以不給。
 * 都沒有時刻表回傳 null。否則 {code: 'next'、'due'、'maybeEnded'、'ended' 或 'closed',
 * latestBy: next、due 時，dep 到 until 的班次照慢車算最晚幾點過上車站（各照自己支線的 d），支線 → 時間,
 * nextLines: next 那個時間發車的是哪幾條,
 * dep: 這一班的發車時間, until: due 時好幾班都可能過來，其中最晚的那班, next: due 時還沒到發車時間的下一班, last: 今天的末班, holiday: 國定假日可能不同, line: 答案出自第幾條}
 * 凌晨 4 點以後，今天的車到明天凌晨 4 點以前發的為止；半夜到 4 點之間照日期算，剛過 12 點的和早上的都看得到
 */
export function planOf(lines, now) {
  const today = taipeiDay(now);
  const shift = now - dayStart(today) < PLAN_ENDS_MS ? 0 : PLAN_ENDS_MS;
  const [opens, closes] = [dayStart(today) + shift, dayStart(today + 1) + shift];
  const departures = [];
  let holiday = false;
  let timed = null; // 第一條有時刻表的
  lines.forEach(({ timetable, d, seen = [], open = [] }, line) => {
    if (!timetable) return;
    timed ??= line;
    holiday ||= holidayDiffers(timetable, today) || holidayDiffers(timetable, today + 1, shift);
    const mine = [];
    // 昨天很晚發的車可能還在路上；明天的只看今晚過了 12 點就發的
    for (const day of [today - 1, today, today + 1]) {
      for (const { dep } of departuresOn(timetable, day).filter((x) => x.dep < closes)) {
        // passBy：照慢車算最晚幾點過上車站
        const passBy = dep + travel(d, TIMETABLE.slowKmh) + TIMETABLE.lateMin * MIN_MS;
        mine.push({ dep, line, today: dep >= opens, gone: false, passBy, inTime: now < passBy });
      }
    }
    mine.sort((a, b) => a.dep - b.dep);
    for (const sighting of seen) markSeen(mine, sighting, open);
    departures.push(...mine);
  });
  if (timed === null) return null;
  departures.sort((a, b) => a.dep - b.dep);
  const todays = departures.filter((x) => x.today);
  const last = todays.at(-1) ?? null;
  const answer = (code, line, fields) => ({ code, dep: null, until: null, next: null, last: last?.dep ?? null, holiday, line, latestBy: null, nextLines: [], ...fields });

  const coming = departures.filter((x) => x.inTime && !x.gone);
  const [first] = coming;
  if (first) {
    const latestBy = new Map();
    for (const x of coming.filter((x) => x.dep <= Math.max(now, first.dep))) {
      latestBy.set(x.line, Math.max(x.passBy, latestBy.get(x.line) ?? x.passBy));
    }
    if (first.dep > now) return answer('next', first.line, { dep: first.dep, latestBy });
    const until = coming.findLast((x) => x.dep <= now).dep;
    const next = coming.find((x) => x.dep > now)?.dep ?? null;
    return answer('due', first.line, { dep: first.dep, until: until === first.dep ? null : until, next, latestBy,
      nextLines: coming.filter((x) => x.dep === next).map((x) => x.line) });
  }
  if (!last) return answer('closed', timed);
  return answer(todays.some((x) => x.inTime) ? 'maybeEnded' : 'ended', last.line);
}
