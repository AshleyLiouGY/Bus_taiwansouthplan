// 「一條路線上的所有公車」畫面上的字。不碰畫面，現在時間由呼叫端傳入
import { T } from '../config.js';
import { planOf } from '../engine/timetable.js';
import { ago, clockTime, minutes, needsBooking, planLine, planText, routeName } from './format.js';

const NOT_FOUND = '現在查不到行駛中的車';

// 最後經過第 after 站
const lastAt = (stops, after) => `最後在 ${after < 0 ? `${stops[0].name} 之前` : stops[after].name}`;

/** 一輛車的字：main 是在哪裡，sub 是資料多舊。 */
export function busWords({ stops }, { code, after, nextStop, unsure, age }) {
  const silent = code === 'noSignal';
  const old = age > T.staleSec;
  const sub = silent || code === 'dwelling' ? '' : old ? `位置是 ${Math.round(age)} 秒前的` : `${ago(age)}更新`;
  if (unsure) return { main: `${silent ? '訊號中斷，' : ''}還分不清在哪一段路上`, sub };
  if (silent) return { main: `訊號中斷，${lastAt(stops, after)}`, sub };
  if (code === 'dwelling') return { main: `正在停靠 ${stops[after].name}`, sub };
  if (nextStop === null) return { main: '已到終點站', sub: old ? sub : '' };
  if (code === 'arrived') return { main: `已到 ${stops[after].name}`, sub };
  return { main: `往${stops[nextStop].name}`, sub };
}

/** 「行駛中 2 輛，另有 1 輛失去訊號，1 輛不在路線上」。一輛都沒有時是空的。 */
export function summaryLine({ list, lostCount, offCount }) {
  const others = [lostCount && `${lostCount} 輛失去訊號`, offCount && `${offCount} 輛不在路線上`].filter(Boolean);
  if (!list.length && !others.length) return '';
  return `行駛中 ${list.length} 輛${others.length ? `，另有 ${others.join('，')}` : ''}`;
}

/**
 * 地圖下面那一行 {main, sub, icon}。view 來自 routeView；A2、A1、N1 各是 'ok'、'waiting'（還沒回答）或 'failed'。
 * 位置還沒回答或查不到時，不能說沒有車。
 */
export function summaryWords(view, { A2, A1, N1 }) {
  const line = summaryLine(view);
  // 位置查不到時，畫不出車不代表沒有車，也不代表失去訊號
  const noPlace = A1 === 'failed' && !view.list.length;
  if (line && !noPlace) return { main: line, sub: view.list.length ? '點一輛車，地圖會跟著它' : '', icon: view.icon };
  if (A2 === 'waiting' || A1 === 'waiting') return { main: '讀取中', sub: '', icon: 'loading' };
  if (noPlace) return { main: '沒有資料', sub: A2 === 'ok' || N1 === 'ok' ? '查不到公車的位置' : '還沒收到公車資料，不知道車在哪裡', icon: 'unknown' };
  if (N1 !== 'ok') return { main: N1 === 'waiting' ? `${NOT_FOUND}，預估讀取中` : NOT_FOUND, sub: '', icon: 'unknown' };
  return { main: view.note, sub: '', icon: view.icon };
}

/** 選的那輛車的字 {main, sub}。where 來自 whereIs；elsewhere 是另一個方向的名稱。沒有證據就不說它收班了。 */
export function chosenWords({ state, bus, age, at, elsewhere: away, after }, { route, elsewhere }) {
  // 列表上省略的資料時間，這裡都寫
  if (state === 'here') return { main: bus.words.main, sub: bus.words.sub || `${ago(bus.age)}更新` };
  if (state === 'silent') return { main: `超過 ${T.finishedSec / 60} 分鐘沒有資料`, sub: `最後更新 ${clockTime(at)}` };
  const fresh = `${ago(age)}更新`;
  if (state === 'finished') return { main: '已收班', sub: fresh };
  const where = away ? '在另一個方向，' : after === null ? '' : `${lastAt(route.stops, after)}，`;
  if (state === 'lost') return { main: '失去訊號', sub: `${where}${fresh}` };
  if (state === 'elsewhere') return { main: elsewhere ? `現在${elsewhere}` : '現在不在這個方向', sub: `${where}${fresh}` };
  return { main: '不在路線上', sub: fresh };
}

// 一輛車還要多久到那一站
const etaWords = ({ sec, arrived }) => (arrived ? '已到站' : minutes(sec));

const restLine = (at) => `更新中，這是 ${clockTime(at)} 的畫面`;

/**
 * 地圖下面那一塊 {main, sub, icon, bus}。words 來自 summaryWords；bus 是選的那輛車 {plate, main, sub} 或 null。
 * rest：剛回到畫面、還沒有新的回答時是 {at: 畫面的時間, old: 太舊，那時的狀態不能當成現在的}，平常是 null。
 */
export function cardWords(words, bus, rest) {
  if (!rest) return { ...words, bus };
  const note = restLine(rest.at);
  if (!rest.old) return { ...words, sub: note, bus: bus && { ...bus, sub: note } };
  return { main: note, sub: '', icon: 'loading', bus: bus && { plate: bus.plate, main: `${clockTime(rest.at)} 時：${bus.main}`, sub: '' } };
}

/** 列表的 {list, etas: 每站右邊的字}。rest 同上：寫著的秒數會變舊，不寫；太舊時預估也不寫。 */
export function listWords({ list, stopEta, arrived }, rest) {
  const etas = stopEta.map((sec, i) => (rest?.old || sec === null ? '' : etaWords({ sec, arrived: arrived[i] })));
  if (!rest) return { list, etas };
  if (!rest.old) return { etas, list: list.map((bus) => ({ ...bus, words: { main: bus.words.main, sub: '' } })) };
  return { etas, list: list.map((bus) => ({ ...bus, code: 'stale', look: 'lost',
    words: { main: `${clockTime(rest.at)} 時：${bus.words.main}`, sub: '' } })) };
}

/** 一輛車都沒有的原因 {text, icon}。byStop 是各站的預估紀錄，依站序；soon 是還有沒有車會來；line 是最後一站的時刻表資料。 */
export function emptyNote(byStop, now, soon, line) {
  const all = byStop.flat();
  // 完全沒有預估紀錄時看時刻表，用最遠那一站的距離才不會提早說末班過了
  const plan = all.length ? null : planOf([line], now);
  if (plan) return { icon: planText(plan).icon, text: planLine(plan) };
  const has = (status) => all.some((est) => est.stopStatus === status);
  if (has(1)) {
    // 分不出是不是今天的第一班，所以寫下一班
    const times = byStop.map((ests) => ests.filter((est) => est.stopStatus === 1 && est.nextAt > now).map((est) => est.nextAt)).find((some) => some.length);
    return { icon: 'notYet', text: times ? `尚未發車，下一班 ${clockTime(Math.min(...times))}` : '尚未發車' };
  }
  if (has(3)) return { icon: 'ended', text: '末班車已過' };
  if (has(4)) return { icon: 'closed', text: '今日未營運' };
  return { icon: 'unknown', text: soon ? `${NOT_FOUND}，預估仍有車會來` : NOT_FOUND };
}

const STATUS = { 2: '交管不停靠', 3: '末班車已過', 4: '今日未營運' };
const SHOWN = 3; // 點一站時最多寫幾班

const busLine = (bus) => `${etaWords(bus)}${bus.label ? `（${bus.label}）` : ''}`;

/** 點一站時寫的幾行：接下來的車，或那一站的狀態。N1 同 summaryWords；沒有預估時只知道哪些車已經到站。 */
export function stopLines({ buses, ests, now, line }, N1 = 'ok') {
  const lines = buses.slice(0, SHOWN).map(busLine);
  if (N1 !== 'ok' && buses.every((bus) => bus.arrived)) return [...lines, N1 === 'waiting' ? '讀取中' : '查不到預估時間'];
  if (lines.length) return lines;
  const waiting = ests.filter((est) => est.stopStatus === 1);
  if (waiting.length) {
    const times = waiting.map((est) => est.nextAt).filter((t) => t > now);
    return [times.length ? `尚未發車，預計 ${clockTime(Math.min(...times))}` : '尚未發車'];
  }
  const plan = ests.length ? null : planOf([line], now);
  if (plan) return [planLine(plan)];
  return [ests.map((est) => STATUS[est.stopStatus]).find(Boolean) ?? '沒有預估'];
}

/** 兩個方向的按鈕。終點同名時要分得出來。 */
export function directionNames(pair) {
  const same = (key) => pair.length > 1 && pair[0][key] === pair[1][key];
  return pair.map(({ to, dir, subName }) => {
    if (!same('to')) return `往 ${to}`;
    return `往 ${to}（${same('subName') ? ['去程', '返程'][dir] : subName}）`;
  });
}

/** 標題下面那一行：子路線名說得比較多時才寫，和首頁一樣。 */
export function subTitle(entry) {
  const mark = needsBooking(entry) ? '（需預約）' : '';
  return entry.subName && entry.subName !== routeName(entry) ? `${entry.subName}${mark}` : mark;
}
