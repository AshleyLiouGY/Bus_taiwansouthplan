// 畫面上的文字。只做文字，現在時間由呼叫端傳入
import { LIMIT, CHANGE } from '../config.js';
import { walkSec } from '../engine/arrive.js';

const MAYBE_NEAR = '可能快到了，請先別離開';
const BEARINGS = { N: '北', NE: '東北', E: '東', SE: '東南', S: '南', SW: '西南', W: '西', NW: '西北' };
const FIXED = { dwelling: '正在停靠', approaching: '即將進站', maybeGone: '可能已離站', lost: '這班車失去訊號',
  notYet: '尚未發車', skipped: '交管不停靠', ended: '末班車已過', closed: '今日未營運', unknown: '狀態不明' };
const LAST = { maybeGone: '上一班可能已離站', ended: '上一班車已收班', lost: '上一班車失去訊號',
  unlisted: '上一班車已從預估資料消失', resumed: '剛才暫停更新，已改追最近的車' };

const taipei = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit',
  hourCycle: 'h23' });

// 路線怎麼叫：子路線名稱是路線名加短的尾巴（例如 0968 的 0968A）才用它。
// 尾巴有空白或箭頭的是起訖說明（臺南的資料），太長，支線也會各佔一列
export const routeName = ({ name, subName }) => (
  subName?.startsWith(name) && !/[\s→]/.test(subName.slice(name.length)) ? subName : name);

// 要先打電話預約才會開的支線，只有子路線名稱看得出來
export const needsBooking = ({ subName }) => Boolean(subName?.includes('預約'));

export const clockTime = (t) => taipei.format(t);
const stamp = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const stampParts = (t) => Object.fromEntries(stamp.formatToParts(t).map((p) => [p.type, p.value]));
export const clockSec = (t) => { const p = stampParts(t); return `${p.hour}:${p.minute}:${p.second}`; };
export const dateTime = (t) => { const p = stampParts(t); return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`; };
export const minutes = (sec) => `約 ${Math.max(Math.round(sec / 60), 1)} 分鐘`;
export const arriveText = (t) => `約 ${clockTime(t)} 到達`;
// 直線 m 公尺走幾分；不用走是 0，也不寫
export const walkMin = (m) => (m ? Math.max(Math.round(walkSec(m) / 60), 1) : 0);
export const walkText = (m) => (m ? `走 ${walkMin(m)} 分` : '');

export function ago(sec) {
  if (sec < 60) return `${Math.round(sec)} 秒前`;
  return sec < 3600 ? `${Math.floor(sec / 60)} 分鐘前` : `${Math.floor(sec / 3600)} 小時前`;
}

// 查詢次數用完、還要等 ms 毫秒才能查時的說明；很快就輪到時是空的
export const waitText = (ms) => (ms < LIMIT.tellMs ? ''
  : `TDX 一分鐘只能查 ${LIMIT.calls} 次，約 ${Math.ceil(ms / 1000)} 秒後繼續`);
/** 還在讀取、沒有別的說明時，寫出是在等查詢次數。words 是 {main, sub, icon}；
 * needs 是在等哪些資料，像 'A2|Tainan'；重播時沒有 client。 */
export const withWait = (words, client, needs) => (words.icon === 'loading' && !words.sub
  ? { ...words, sub: waitText(client?.waitMs?.(needs) ?? 0) } : words);

export const dataTime = (at) => `畫面是 ${clockTime(at)} 的資料`;

// ---- 沒有預估時照時刻表寫（設計 4.7）。只知道起點幾點發車 ----

const byTimetable = ({ holiday }) => (holiday ? '依時刻表，國定假日可能不同' : '依時刻表');
const leaves = (t) => `${clockTime(t)} 從起點發車`;

// 發車時間過了的班次：main 寫哪幾班，rest 寫還查不到、接下來呢
function dueText({ dep, until, next, last }) {
  const many = until !== null;
  const then = next !== null ? `下一班 ${clockTime(next)}`
    : !many && (last === null || dep >= last) ? '這是末班' : '之後沒有班次';
  return { main: many ? `${clockTime(dep)} 到 ${clockTime(until)} 的班次應已從起點發車` : `${clockTime(dep)} 應已從起點發車`,
    rest: `還查不到${many ? '這些車' : '這班車'}，${then}` };
}

// plan 來自 planOf；沒有時刻表是 null
export function planText(plan) {
  if (!plan) return { main: '沒有預估', sub: '可能末班已過，或下一班還沒發車', icon: 'unknown' };
  const { code, dep, last } = plan;
  const by = byTimetable(plan);
  if (code === 'next') return { main: `下一班 ${leaves(dep)}`, sub: by, icon: 'notYet' };
  if (code === 'due') {
    const { main, rest } = dueText(plan);
    return { main, sub: `${rest}，${by}`, icon: 'notYet' };
  }
  if (code === 'closed') return { main: FIXED.closed, sub: by, icon: 'closed' };
  return { main: code === 'ended' ? FIXED.ended : '末班車可能已過', sub: `末班 ${leaves(last)}，${by}`, icon: 'ended' };
}

// 只有一行的地方。發車時間過了的也要寫還查不到和下一班
export function planLine(plan) {
  const { main } = planText(plan);
  return `${plan.code === 'due' ? `${main}，${dueText(plan).rest}` : main}（${byTimetable(plan)}）`;
}

// next：{sec, nextAt, booked} 或 null。plan：這一站沒有任何預估紀錄時的時刻表答案，booked 同上
export function nextText(next, plan = null) {
  const mark = next?.booked ? '（需預約）' : '';
  if (next && next.sec !== null && next.sec !== undefined) return `下一班${minutes(next.sec)}${mark}`;
  if (next?.nextAt) return `下一班預計 ${clockTime(next.nextAt)}${mark}`;
  if (plan?.code !== 'next') return '下一班時間不明';
  return `下一班 ${leaves(plan.dep)}${plan.booked ? '（需預約）' : ''}（${byTimetable(plan)}）`;
}

function mainText({ code, agoSec, stopsLeft, etaSec, atStop, turned }, route) {
  if (turned) return '回報另一個方向';
  if (code === 'departed') return agoSec === null ? '已離站' : `${ago(agoSec)}離站`;
  if (code === 'arrived') return `${ago(agoSec ?? 0)}到站，可能要開了`;
  if (code === 'noSignal') {
    const name = atStop === null ? null : route?.stops?.[atStop]?.name;
    return name ? `訊號中斷，最後在${name}` : '訊號中斷';
  }
  if (code === 'moving' || code === 'stale') {
    if (etaSec !== null) return minutes(etaSec);
    return stopsLeft >= 1 ? `還有 ${stopsLeft} 站` : '行駛中';
  }
  return FIXED[code] ?? FIXED.unknown;
}

function subText({ code, agoSec, stopsLeft, etaSec, maybeNear }, { next, est, plan }) {
  if (code === 'departed' || code === 'maybeGone' || code === 'lost') return nextText(next, plan);
  if (code === 'noSignal') return maybeNear ? MAYBE_NEAR : '';
  if (code === 'stale') {
    const old = `位置是 ${Math.round(agoSec)} 秒前的`;
    return maybeNear ? `${old}，${MAYBE_NEAR}` : old;
  }
  if (code === 'moving') return etaSec !== null && stopsLeft >= 1 ? `還有 ${stopsLeft} 站` : '';
  if (code === 'notYet') return est?.nextAt ? `預計 ${clockTime(est.nextAt)}` : '';
  return '';
}

// icon 是狀態代號，ui/icons.js 畫成圖
export function statusText(status, { route = null, next = null, est = null, plan = null } = {}) {
  return { main: mainText(status, route), sub: subText(status, { next, est, plan }),
    icon: status.turned ? 'unknown' : status.code in FIXED || ['departed', 'arrived', 'noSignal', 'moving', 'stale'].includes(status.code)
      ? status.code : 'unknown' };
}

export function lastLine(last) {
  if (!last) return '';
  if (last.kind !== 'departed') return LAST[last.kind] ?? '';
  if (last.turned) return '上一班改報另一個方向，不確定有沒有離站';
  return last.at === null ? '上一班已離站' : `上一班 ${clockTime(last.at)} 離站`;
}

// across：資料裡的站牌可能畫在馬路對面（build_data.py 做的記號）。方向照行車方向，仍然確定
export function boardLine(stop, route) {
  const doubt = stop.across ? '（地圖上的站牌可能標在對面）' : '';
  const towards = `開往${route.to}${needsBooking(route) ? '（需預約）' : ''}${doubt}`;
  return BEARINGS[stop.bearing] ? `往${BEARINGS[stop.bearing]}行這一側，${towards}` : towards;
}

const away = (near, from) => (near.m === null ? '' : `離${from}約 ${near.m} 公尺`);

// 搭車的那幾行。boardNear、alightNear：不在選的站上下車時的 {name, m}，路線檔讀到之前 m 是 null
export function rideLine({ stopName, rideStops, boardNear }) {
  const ride = `搭 ${rideStops} 站`;
  const name = stopName || boardNear?.name;
  if (!name) return ride;
  const off = boardNear ? away(boardNear, '你選的站') : '';
  return `在「${name}」上車${off && `（${off}）`}，${ride}`;
}

export function alightLine({ alightNear }) {
  if (!alightNear) return '';
  const off = away(alightNear, '你要去的站');
  return `在「${alightNear.name}」下車${off && `，${off}`}`;
}

// 目的地搜尋的列：走到哪一站、哪一側。路線檔讀到之前沒有站名
export function tripBoardLine({ walkFrom, stopName, board }) {
  if (!stopName) return '';
  const walk = walkText(walkFrom);
  return `${walk ? `${walk}到「${stopName}」` : `在「${stopName}」上車`}，${board}`;
}

export function tripRideLine({ rideStops, alightNear, walkTo }) {
  const walk = walkText(walkTo);
  return `搭 ${rideStops} 站，在「${alightNear.name}」下車${walk && `，${walk}`}`;
}

// ---- 轉一次車的列（設計 3.2） ----

// 從 stop 走到 other 上車。同名的是同一站的另一支站牌
const walkOver = (stop, { name, m }) => `${walkText(m)}到${name === stop ? `另一個「${name}」站牌` : `「${name}」`}`;

// offAt：幾點到轉乘站，不知道是 null。other：要走到另一站或另一支站牌上車時的 {name, m}，不用走是 null
export function changeText({ rideStops, stop, other, offAt }) {
  const there = offAt === null ? `在「${stop}」` : `約 ${clockTime(offAt)} 到「${stop}」`;
  if (!other) return `搭 ${rideStops} 站，${there}換車`;
  return `搭 ${rideStops} 站，${there}${offAt === null ? '下車' : ''}，${walkOver(stop, other)}換車`;
}

// 只有數字的號碼單獨寫在句子裡像數量（「20 約 10:49 會到」），加上「路」
const spoken = (name) => (/^\d+$/.test(name) ? `${name} 路` : name);

// names：第二段各種車的號碼，先寫的在前。太多種只寫前兩種
export function thenText(given) {
  const names = given.map(spoken);
  if (names.length === 1) return `再搭 ${names[0]}`;
  const which = names.length > 3 ? `${names.slice(0, 2).join('、')} 等 ${names.length} 種` : names.join('、');
  return `再搭 ${which}，先到的先搭`;
}

// 追蹤畫面：第一段在 stop 下車之後。這裡比列上多寫幾種車。other 和 changeText 的一樣。
// 回傳一段一段的字：第一段是在哪裡換，之後一種車一段，最後是怎麼選
export function nextLegText({ stop, other, names }) {
  const where = `在「${stop}」下車，${other ? walkOver(stop, other) : ''}換 `;
  if (names.length === 1) return [where, spoken(names[0])];
  const told = names.slice(0, CHANGE.namesMost).map(spoken);
  const last = `${told.pop()}${names.length > CHANGE.namesMost ? ` 等 ${names.length} 種` : ''}，`;
  return [where, ...told.map((name) => `${name}、`), last, '先到的先搭'];
}

// 追蹤畫面：n 種車停在同一站的別支站牌
export const moreText = (n) => (n ? `另有 ${n} 種在別的站牌上車` : '');

// 等多久，最少寫 1 分
function longText(given) {
  const all = Math.max(given, 1);
  const [hours, min] = [Math.floor(all / 60), all % 60];
  return `${hours ? `${hours} 小時` : ''}${hours && min ? ' ' : ''}${min ? `${min} 分` : ''}`;
}

// 第二段趕得上哪一班：平常幾點到換車站（passAt）。只知道起點的發車時間，車可能早很多過站（earliestAt），
// 每次都寫出來，等的人才不會走開。waitMin：走到站牌後等幾分鐘，null 就不寫；next 是沒趕上時的 {name, passAt, away: 在別支站牌} 或 null
export function onwardText({ name, passAt, earliestAt, waitMin, next, holiday }) {
  const wait = waitMin === null ? '' : `，約等 ${longText(waitMin)}`;
  const after = !next ? '後面可能沒有車了'
    : `下一班${next.name === name ? '' : `是 ${spoken(next.name)} `}約 ${clockTime(next.passAt)}${next.away ? '，在別的站牌' : ''}`;
  return `${spoken(name)} 約 ${clockTime(passAt)} 會到（${byTimetable({ holiday })}，最早 ${clockTime(earliestAt)}）${wait}，${after}`;
}

// 很接近一定是今天沒有確定趕得上的車了
export const TIGHT_CHANGE = '換車時間很接近，可能趕不上，後面可能沒有車了';
export const NO_ONWARD = '再搭的車今天沒車了（依時刻表，國定假日可能不同）';
// 一種都列不出來時。只說找到的走法：找的時候沒有列出每一種車。byTimetable：照時刻表才知道沒車的
export const noChangeText = (byTimetable) => `找到的轉車走法今天都接不上了${byTimetable ? '（依時刻表，國定假日可能不同）' : ''}`;

// moveSec：搭車加走路幾秒，不含等車；不知道是 null
export const unknownWaitText = (moveSec) => (moveSec === null ? '轉車要等多久不知道'
  : `轉車要等多久不知道，搭車加走路約 ${Math.max(Math.round(moveSec / 60), 1)} 分`);

// at：畫面上資料的時間，還沒拿到任何資料時是 null。note 是另一行的資料時間
// auto：這個畫面會自己再查
export function errorText(error, at = null, auto = true) {
  const again = auto ? '，會自動再試' : '';
  if (error.code === 'nokey') return { text: '還沒設定 TDX 金鑰', link: '#/settings' };
  if (error.code === 'badkey' && error.worked) {
    return { text: 'TDX 現在不接受這組金鑰。可能是 TDX 暫時有問題，也可能金鑰已失效。', link: '#/settings',
      linkText: '重新輸入金鑰', retry: true, ...(at !== null && { note: dataTime(at) }) };
  }
  if (error.code === 'badkey') return { text: 'TDX 不接受這組金鑰', link: '#/settings' };
  if (error.code === 'offline') {
    return { text: `${at === null ? '連不上 TDX' : `連不上 TDX，${dataTime(at)}`}${again}`, link: null };
  }
  const text = error.code === 'limit' ? '超過查詢次數限制，稍後會自動再查' : `TDX 回應異常${again}`;
  return at === null ? { text, link: null } : { text, link: null, note: dataTime(at) };
}
