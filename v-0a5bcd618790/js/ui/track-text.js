// 追蹤畫面的狀態文字。不碰畫面。原則：不論有沒有車、有沒有資料，都要說得出現在的情況
import { etaNow } from '../engine/status.js';
import { planOf, lineAt } from '../engine/timetable.js';
import { statusText, planText, lastLine, nextText, minutes, ago, clockTime } from './format.js';

const STANDING = { dwelling: '正在停靠', approaching: '即將進站', arrived: '已到站' };
// 這些狀態的第二行寫的是下一班
const TELLS_NEXT = ['departed', 'maybeGone', 'lost'];
// 這些狀態每秒換字
const COUNTING = ['departed', 'arrived'];

const standing = ({ plate, code }) => `${plate} ${STANDING[code]}`;

function othersLine(others) {
  if (!others.length) return '';
  return others.length === 1 ? `另一輛 ${standing(others[0])}` : `另外 ${others.length} 輛：${others.map(standing).join('、')}`;
}

const notFound = (plate) => `查不到車牌 ${plate} 的位置和預估時間，會繼續查`;

// 沒有任何狀態可寫時的原因。answer：'waiting' 還在等第一次的預估、'blocked' 什麼都查不到、
// 'noEst' 只有預估查不到、'ok' 已有預估。plan 是 undefined 表示不看時刻表
function unknownWords({ plate, next }, answer, plan) {
  if (answer === 'waiting') return { main: '讀取中', sub: '', icon: 'loading' };
  if (answer === 'blocked') return { main: '沒有資料', sub: '還沒收到公車資料，不知道車在哪裡', icon: 'unknown' };
  if (answer === 'noEst') return { main: '沒有資料', sub: '查不到預估時間，不知道下一班是哪一輛', icon: 'unknown' };
  if (!plate && plan !== undefined) return planText(plan);
  const what = plate ? notFound(plate) : '現在查不到這條路線的車，也沒有預估時間，會繼續查';
  return { main: '狀態不明', sub: next ? nextText(next) : what, icon: 'unknown' };
}

// 車牌、位置是多久以前的；地圖上沒有車時寫原因
function placeLine({ status: { code }, track, plate, next }, bus, now, answer) {
  if (!bus) {
    // 第二行寫了下一班，這輛車查不到就寫在這裡
    if (code === 'unknown' && answer === 'ok' && plate && next) return notFound(plate);
    if (code !== 'moving') return '';
    return plate ? `還沒收到車牌 ${plate} 的位置，收到後才會畫在地圖上` : '預估沒有寫是哪一輛車，所以地圖上沒有車';
  }
  const parts = [`車牌 ${bus.plate}`];
  if (track.unsure) return [...parts, '還分不清在哪一段路上，位置只是大概'].join('，');
  // 定位變舊時，狀態那一行已經寫了秒數
  if (code !== 'stale') parts.push(`位置 ${ago(Math.max(now - track.t, 0) / 1000)}更新`);
  if ((bus.look === 'vague' || bus.look === 'lost') && bus.to > bus.from) parts.push('淡色是它可能在的範圍');
  return parts.join('，');
}

// 這一站沒有任何預估紀錄時的時刻表答案；看到過的車各扣掉一班
function planAt({ noRecord, seen, boardIdx }, route, now) {
  return noRecord ? planOf([lineAt(route, boardIdx, seen)], now) : undefined;
}

// 尚未發車卻附著秒數（臺南）：寫還要多久，沒有發車時間時才寫
function arriving({ status: { code }, est }, now) {
  if (code !== 'notYet' || !est || est.sec === null || est.nextAt > now) return null;
  return `${minutes(etaNow(est, now))}到站`;
}

const AT_STOP = ['dwelling', 'approaching', 'arrived'];

// 這班車幾秒後到上車站：畫面寫著分鐘就是那些分鐘。即將進站可能還要一分鐘、停在站上可能還沒要開，
// 有預估就照預估，沒有才算 0；沒寫時間、車走了是 null
export function shownSec(view, now) {
  const { status: { code, etaSec }, est } = view;
  if (AT_STOP.includes(code)) return etaSec ?? 0;
  if (code === 'moving' || code === 'stale') return etaSec;
  return arriving(view, now) ? etaNow(est, now) : null;
}

// topic 變了才要再朗讀一次
export function trackWords(view, { route, bus, now, answer }) {
  const { status, others, last } = view;
  // 預估的秒數是資料當時的，要從那時起倒數
  const next = view.next && { ...view.next, sec: etaNow(view.next, now) };
  const plan = planAt(view, route, now);
  const words = status.code === 'unknown' ? unknownWords({ ...view, next }, answer, plan) : statusText(status, { route, next, est: next, plan });
  // 下一班就是站上那一輛：寫成一句，不要看起來像兩輛
  const here = next?.plate && TELLS_NEXT.includes(status.code) ? others.find((o) => o.plate === next.plate) : null;
  return { icon: words.icon, main: words.main, topic: COUNTING.includes(words.icon) ? `${words.icon} ${view.plate}` : words.main,
    sub: here ? `下一班 ${standing(here)}` : arriving(view, now) ?? words.sub,
    place: placeLine(view, bus, now, answer), others: othersLine(others.filter((o) => o !== here)), last: lastLine(last) };
}

/**
 * 剛回到畫面、還沒有新的回答時的文字。words 是離開時的，at 是那時的時間，last 是那時的上一班。
 * old：畫面太舊，那時的狀態不能當成現在的。
 */
export function restWords(words, { at, old, last }) {
  if (!old) return { ...words, place: `更新中，這是 ${clockTime(at)} 的畫面` };
  const main = '更新中';
  return { icon: 'loading', main, topic: main,
    sub: words.icon === 'loading' ? '' : `${clockTime(at)} 時：${words.main}`,
    // 寫了幾點離站的才不會看錯
    place: '', others: '', last: last?.kind === 'departed' && last.at !== null ? words.last : '' };
}
