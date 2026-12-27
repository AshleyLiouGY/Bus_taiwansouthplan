// 轉車的每一列寫什麼（設計 3.2、4.3）；挑哪幾種列出來在 change-choice.js。不碰畫面。
// 第一段是 listRows 的一般列（arriveAt 是幾點到轉乘站），這裡改寫成轉車的列。兩次呼叫之間什麼都不記
import { onwardOf } from '../engine/onward.js';
import { MIN_MS } from '../engine/timetable.js';
import { PENDING } from './rows.js';
import { poleOf, namesAt, boardsWith, writesWalk } from './change-poles.js';
import { changeText, thenText, onwardText, unknownWaitText, walkMin, TIGHT_CHANGE, NO_ONWARD } from './format.js';

// sortAt 用：不知道幾點到的排在所有知道的後面，連幾點到轉乘站都不知道的再後面。兩個數都比任何時間大
const AFTER_KNOWN = 1e14;
const AFTER_ESTIMATED = 2e14;

// 整列寫著讀取中
export const loading = (row) => row.icon === 'loading';

// 第一班車沒有時間時，最早幾點到得了轉乘站：現在就走到站、馬上有車。不含換車的走路和第二段
const soonestOff = ({ moveSec, change }, now) => now + (moveSec - change.walkSec - change.onSec) * 1000;

// 第二段的答案。路線檔還沒讀到（lines 是 null）就不算。不知道幾點到轉乘站時只回答一件事：最早到的時候就已經沒車了
function onward(row, now, lines) {
  if (!lines) return { lines, answer: null };
  if (row.arriveAt !== null) return { lines, answer: onwardOf(row.arriveAt, lines, (l, line) => boardsWith(line, row)(l)) };
  const soonest = row.moveSec === null ? null : onwardOf(soonestOff(row, now), lines);
  return { lines, answer: soonest?.code === 'gone' ? soonest : null };
}

// 換車那一句寫的兩站。說的是 line 的站牌；split：還有車停在別支站牌。
// 換到另一站的寫站名就夠了，車分在幾支站牌時才寫出是哪一支
function placesOf(line, split, row) {
  const { stop, other } = row.change;
  const { from, to, m } = line.walks[row.routeId];
  if (!writesWalk(line, row)) return { stop, other };
  if (other && (!split || from === null || to === null)) return { stop, other: { name: other.name, m } };
  return { stop: from, other: { name: to, m } };
}

/**
 * 在哪一支站牌換、那裡有哪些車：寫了幾點會到的那班的站牌，不知道時是平均最快的那支。
 * names：要寫出來的號碼，知道趕得上哪一班時它和下一班排在前面，可能趕不上時是還可能有車的；more：另有幾種在別支站牌；
 * moveSec：搭車加走路幾秒，走到那支站牌、搭那裡最快的車。路線檔讀到之前不知道有幾支，全部都寫
 */
function boardingOf(row, { lines, answer }) {
  const { change, moveSec } = row;
  const { stop, other, names } = change;
  if (!lines) return { stop, other, names, more: 0, moveSec };
  const pole = poleOf(lines, answer, row);
  const split = pole.here.length < lines.length;
  const noted = answer?.code === 'known' ? [answer.line, ...(answer.next && !answer.next.away ? [answer.next.line] : [])]
    : (answer?.maybe ?? []).filter((i) => pole.here.includes(lines[i]));
  const told = [...new Set([...noted.map((i) => lines[i].name), ...(split ? namesAt(pole.here, names) : names)])];
  return { ...placesOf(pole.line, split, row), names: told, more: names.filter((name) => !told.includes(name)).length,
    moveSec: moveSec === null ? null : moveSec - change.walkSec - change.onSec + pole.moveSec };
}

const minuteOf = (t) => Math.floor(t / MIN_MS);

// 第二段的那一句。other、moveSec 是 boardingOf 的。noteText 寫在列上；
// laterText 給追蹤畫面，那裡可能過很久才看，不寫等多久。不知道要等多久時 laterText 是空的
function notesOf(row, { lines, answer }, { other, moveSec }) {
  const both = (text) => ({ noteText: text, laterText: text });
  // 還在讀：等一下就知道的事，先不說不知道
  if (loading(row) || (row.arriveAt !== null && !lines)) return both('');
  if (answer?.code === 'tight') return both(TIGHT_CHANGE);
  if (answer?.code === 'gone') return both(NO_ONWARD);
  if (answer?.code !== 'known') return { noteText: unknownWaitText(moveSec), laterText: '' };
  const { line, passAt, earliestAt, next, holiday } = answer;
  const told = { name: lines[line].name, passAt, earliestAt, holiday,
    next: next && { name: lines[next.line].name, passAt: next.passAt, away: next.away } };
  // 照同一列寫的幾點幾分和走幾分減，乘客自己減才會一樣
  const waitMin = minuteOf(passAt) - minuteOf(row.arriveAt) - (other ? walkMin(other.m) : 0);
  return { noteText: onwardText({ ...told, waitMin }), laterText: onwardText({ ...told, waitMin: null }) };
}

/** 改寫一列。hurried：第二段還沒讀完也先用讀到的寫 */
function changeRow(first, now, hurried) {
  const { arriveAt: offAt, change } = first;
  const all = change.lines();
  const second = onward(first, now, all ?? (hurried ? change.lines(true) : null));
  const known = second.answer?.code === 'known';
  const guess = offAt === null ? null : offAt + (change.walkSec + change.waitSec + change.onSec) * 1000;
  const time = known ? second.answer.arriveAt : guess;
  const sortAt = known ? time : time === null ? AFTER_ESTIMATED + change.totalSec : AFTER_KNOWN + time;
  const boarding = boardingOf(first, second);
  const { stop, other, names, more } = boarding;
  const over = second.answer?.code === 'gone'; // 今天沒車了就不寫再搭哪些車
  return { ...first, changeText: changeText({ rideStops: first.rideStops, stop, other, offAt }), other, names, more,
    thenText: over ? '' : thenText(names), ...notesOf(first, second, boarding), arriveAt: known ? time : null,
    sortAt, known, time, gone: over && !first.fold, unread: all === null, reading: change.reading() };
}

/** 還沒決定列哪些時，寫得和第一班車還在讀取中的一樣：等一下可能換成別的車，已經知道的時間和站牌先不寫。 */
export function asLoading(row) {
  const { stop, other, names } = row.change;
  return { ...row, main: PENDING.waiting, sub: '', icon: 'loading', plate: null, stopName: '', arriveAt: null, missed: false, missedText: '',
    changeText: changeText({ rideStops: row.rideStops, stop, other, offAt: null }), other, names, more: 0, thenText: thenText(names),
    noteText: '', laterText: '' };
}

/**
 * rows 是 listRows 的列，轉車第一段的帶著 change。hurried(row)：這一列第二段的路線檔不再等了，先用讀到的寫。
 * 回傳同樣順序的列：直達的原封不動；轉車的多 changeText、thenText、noteText、laterText、
 * other（要走過去上車的 {name, m}）、names（停在那支站牌的車）、more（另有幾種在別支站牌），arriveAt 只有知道時才有。
 * 給 decide 看的：sortAt（和直達車混排用）；known：知道幾點到；time：比快慢用的時間（知道就是幾點到，否則是大概幾點），
 * 連幾點到轉乘站都不知道是 null；gone：第二段確定今天沒車了；unread：第二段還沒讀完；reading：正在讀
 */
export const arrangeChanges = (rows, now, hurried = () => false) => rows.map((r) => (r.change ? changeRow(r, now, hurried(r)) : r));

/** 直達車排在哪裡，和轉車的 sortAt 比。沒有到達時間的：知道幾點到轉乘站的轉車在它前面，連這個都不知道的在後面。 */
export const placeOf = (direct) => (direct.fold ? Infinity : direct.arriveAt ?? AFTER_ESTIMATED);
