// 最近收到的回答：各個畫面共用，換畫面時不必從頭等。只看問了什麼、什麼時候收到，不管公車的規則。
// 問題：{kind, src, subs: 子路線[], stops: 站牌[]}，stops 是 null 表示所有的站（只有 N1 會限定站牌）
import { T } from '../config.js';

const has = (whole, part) => part.every((x) => whole.includes(x));
const sameSource = (a, b) => a.kind === b.kind && a.src === b.src;
const covers = (a, b) => sameSource(a, b) && has(a.subs, b.subs) && (!a.stops || Boolean(b.stops && has(a.stops, b.stops)));
// 這筆紀錄是不是在這個問題的範圍裡
const asked = ({ subs, stops }, record) => subs.includes(record.subUid) && (!stops || stops.includes(record.stopUid));
const old = (answer, now) => now - answer.at > T.giveUpSec * 1000;

// 後來別的畫面查過其中一部分時，換掉那一部分
function patched(base, later) {
  let { records } = base;
  for (const part of later) {
    records = [...records.filter((r) => !asked(part, r)), ...part.records.filter((r) => asked(part, r))];
  }
  return records;
}

// 每輛車用最後一次有它的那個回答。新的回答漏掉一輛車不代表它沒事了：它最後的紀錄可能就是離站的證明
function lastOfEach(answers) {
  const known = new Set();
  return [...answers].reverse().flatMap((answer) => {
    const news = answer.records.filter((r) => r.plate && !known.has(r.plate));
    news.forEach((r) => known.add(r.plate));
    return news;
  });
}

export function createKept() {
  let answers = []; // 問題加上 {records, at}，依收到的先後

  return {
    add({ kind, src, subs, stops, records, at }) {
      answers = answers.filter((a) => !old(a, at));
      answers.push({ kind, src, subs, stops, records, at });
      answers.sort((a, b) => a.at - b.at);
    },

    /** 能回答整個問題的 {records, at}，沒有是 null。at 是最近一次問到全部的時間。 */
    find(question, now) {
      const recent = answers.filter((a) => sameSource(a, question) && !old(a, now));
      const base = recent.findLast((a) => covers(a, question));
      if (!base) return null;
      const mine = recent.map((a) => ({ ...a, records: a.records.filter((r) => asked(question, r)) }));
      const at = recent.indexOf(base);
      // 預估裡沒有一輛車，就是現在沒有它的預估
      const records = question.kind === 'N1' ? patched(mine[at], mine.slice(at + 1)) : lastOfEach(mine);
      return { records, at: base.at };
    },
  };
}

/** 打開畫面時：這些問題留著的回答 {target, records, at}，依收到的先後。 */
export const recall = (kept, targets, now) => targets.map((target) => ({ target, ...kept.find(target, now) }))
  .filter(({ records }) => records).sort((a, b) => a.at - b.at);
