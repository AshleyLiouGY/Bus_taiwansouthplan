// 列表什麼時候決定列哪幾種轉車、列哪些（設計 3.2、4.3）。不碰畫面、計時和路線檔：進來狀態和現在的列，出去決定。
// 一次回答只決定一次：等到這次可能要列的都讀完了，或等太久了。之後晚到的路線檔只改自己那一列的字，
// 手指下的列不會換成別的車。直達車不歸這裡管，和沒有轉車時一樣
import { CHANGE, TIMETABLE } from '../config.js';
import { dayStart, taipeiDay, MIN_MS } from '../engine/timetable.js';
import { loading } from './change-rows.js';

/**
 * listed：決定要列的 [{key, place: 決定時排在哪裡}]，由上到下；還沒決定過是 null。
 * guessed：還沒決定過時寫著讀取中的，也是由上到下，挑好就不換；
 * due：有一次回答還沒拿來決定；late：這次等太久了；gaveUp：等過了還沒讀到的，後面的回答不再為它們等
 */
export const UNDECIDED = { listed: null, guessed: [], due: false, late: false, gaveUp: new Set() };

/** 收到回答（確定查不到也算）：要再決定一次，從現在起最多等 LOAD.slowMs。 */
export const answered = (state) => ({ ...state, due: true, late: false });
/** 等了 LOAD.slowMs。 */
export const tooLong = (state) => ({ ...state, late: true });
/** 之前的回答不算了，要等新的：列著的先留著。 */
export const startOver = ({ listed, guessed }) => ({ ...UNDECIDED, listed, guessed });

// 等的是第一段（路線檔或回答），還是第二段的路線檔
const waitOf = (row) => `${row.key}|${loading(row) ? 1 : 2}`;
/** 不再等這一列了：第二段先用讀到的寫。 */
export const gaveUpOn = ({ gaveUp }, row) => gaveUp.has(waitOf(row));

// ---- 挑哪幾種 ----

// 有直達車時，轉車要快得夠多才值得列。不知道幾點到的只能比搭車加走路
function worthIt({ known, time, moveSec }, directs) {
  if (!directs.length) return true;
  if (known) return time <= Math.min(...directs.map((d) => d.arriveAt)) - CHANGE.gainMin * MIN_MS;
  const fastest = Math.min(...directs.map((d) => d.moveSec ?? Infinity));
  return moveSec !== null && moveSec <= fastest - CHANGE.blindGainMin * 60;
}

// 照順序取幾種，一個轉乘站一種
function take(ranked, tooLate = () => false) {
  const taken = [];
  for (const row of ranked) {
    const { toGroup } = row.change;
    if (taken.length < CHANGE.show && !tooLate(row) && !taken.some((r) => r.change.toGroup === toGroup)) taken.push(row);
  }
  return taken;
}

// 確定趕得上的在前（早到的先），再來是大概的，不知道幾點到轉乘站的最後：猜的不能蓋掉確定的
function best(rows) {
  const ranked = [...rows].sort((a, b) => a.sortAt - b.sortAt);
  return take(ranked, ({ time }) => time !== null && time - ranked[0].time > CHANGE.worseMin * MIN_MS);
}

// 只照找走法時估的快慢
const guess = (rows) => take([...rows].sort((a, b) => a.change.totalSec - b.change.totalSec)).map(({ key }, place) => ({ key, place }));

/**
 * state：上面那幾個函式和上一次 decide 給的；rows：arrangeChanges 寫好的全部的列。回傳
 * {state, chosen: 是不是這一次決定的, shown: 現在要列的轉車 [{key, place}],
 * asLoading: 列的只是猜的，整列寫讀取中, start: 現在要開始讀第二段路線檔的列}。
 * 收合的是第一段今天沒車
 */
export function decide(state, rows) {
  const running = rows.filter((r) => r.change && !r.fold && !r.gone);
  const alone = !rows.some((r) => !r.change); // 沒有直達車
  const { listed, due, late } = state;
  const gaveUp = late ? new Set([...state.gaveUp, ...rows.filter((r) => r.reading || (due && loading(r))).map(waitOf)]) : state.gaveUp;
  const open = (r) => (loading(r) || r.unread) && !gaveUp.has(waitOf(r)); // 還有什麼要等它讀到的

  // 有直達車時，讀取中的轉車不列：等一下可能又要拿掉
  const directs = rows.filter((r) => !r.change && !r.fold && r.arriveAt !== null);
  const picked = best(running.filter((r) => (alone || !loading(r)) && worthIt(r, directs)));
  // 讀了才知道該不該列的：大概幾點到是估的，讀了也許早得多。有直達車時，大概不比最早的直達車晚的才算
  const soonest = Math.min(...directs.map((d) => d.arriveAt));
  const maybe = running.filter((r) => r.time !== null && (alone || r.time <= soonest));

  const settled = ![...rows.filter(loading), ...picked, ...maybe].some(open);
  const chosen = due && (late || settled);
  const asLoading = !chosen && listed === null && alone;
  const guessed = !asLoading ? [] : state.guessed.length ? state.guessed : guess(running);
  const next = chosen ? { ...UNDECIDED, listed: picked.map(({ key, sortAt }) => ({ key, place: sortAt })), gaveUp } : { ...state, guessed, late: false, gaveUp };
  // 沒有直達車、或有轉車要列時，其他的也先讀好：後來的回答讓別種快起來時馬上就能決定，不會過幾秒才換掉手指下的列
  const wanted = !due ? rows.filter((r) => guessed.some(({ key }) => key === r.key)) : alone || picked.length ? running : maybe;
  return { state: next, chosen, asLoading, shown: next.listed ?? guessed,
    start: wanted.filter((r) => r.unread && !r.reading) };
}

/**
 * 直達車照自己的順序 [{key, place, fold}]，轉車（decide 的 shown）照決定時的時間插進去；一樣的直達車在前。
 * 回傳 key → {at: 第幾列, fold}
 */
export function placed(directs, shown) {
  const rest = [...shown];
  const all = [];
  for (const direct of directs) {
    while (rest.length && rest[0].place < direct.place) all.push(rest.shift());
    all.push(direct);
  }
  return new Map([...all, ...rest].map(({ key, fold = false }, at) => [key, { at, fold }]));
}

// ---- 不用再問 ----

// 站牌說的末班車已過，早上可能還是昨天的，白天也可能是一時的
function atNight(now) {
  const hour = (now - dayStart(taipeiDay(now))) / (60 * MIN_MS);
  return hour >= CHANGE.nightHour || hour < TIMETABLE.dayEndsHour;
}

/** 只有轉車、每一種今天都沒車了：再問也不會有。時刻表說的什麼時候都算，站牌說的到晚上才算。 */
export const allOver = (rows, now) => rows.length > 0 && rows.every((r) => r.change
  && (r.gone || (r.fold && !r.skipped && (Boolean(r.byTimetable) || atNight(now)))));
