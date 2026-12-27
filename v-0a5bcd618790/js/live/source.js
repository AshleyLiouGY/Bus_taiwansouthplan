// 資料從哪裡來：即時查詢、重播、錄製。查詢回傳 TDX 原始紀錄。
import { NORMALIZE } from './poller.js';

export function liveSource(client) {
  return { get: (kind, src, filter, priority, wanted) => (wanted
    ? client.get(kind, src, filter, priority, { wanted }) : client.get(kind, src, filter, priority)) };
}

const KINDS = ['A2', 'A1', 'N1'];

// 重播時間從建立時的第一格開始，照正常速度走。也可以當時鐘用。
// 畫面上錄的檔（有 shown）從按下錄製的時間開始，answers 是照先後的每一份回答：
// 要照錄下的時間交出去，照間隔去查會晚很多，狀態和當時的不一樣
export function replaySource(replay, { now = () => Date.now() } = {}) {
  const started = now();
  const origin = replay.shown?.[0]?.t ?? replay.frames[0]?.t ?? 0;
  const time = () => origin + (now() - started);
  // known 是按下時畫面上已經有、卻沒有原始回答的
  const answers = replay.shown && [
    ...(replay.known ?? []).map(({ kind, records, at }) => ({ target: { kind }, records, at })),
    ...replay.frames.flatMap((f) => KINDS.filter((kind) => f[kind])
      .map((kind) => ({ target: { kind }, records: NORMALIZE[kind](f[kind]).filter(Boolean), at: f.t }))),
  ].sort((a, b) => a.at - b.at);
  return {
    answers,
    now: time,
    observe() {},
    async get(kind) {
      const t = time();
      return replay.frames.findLast((f) => f.t <= t && f[kind])?.[kind] ?? [];
    },
  };
}

// 照每一份回答自己的時間交給 give。回傳停止的函式
export function playLater(answers, { now, timer, give }) {
  let waiting = null;
  function next(i) {
    if (i >= answers.length) return;
    waiting = timer.set(() => {
      give(answers[i]);
      next(i + 1);
    }, answers[i].at - now());
  }
  next(0);
  return () => timer.clear(waiting);
}

// 重播時的畫面：當時隱藏的時段照樣算隱藏，網頁本身隱藏時也是
export function replayVisibility(spans, page, { now, timer }) {
  const then = () => spans.some(({ from, to }) => now() >= from && now() < to);
  return {
    hidden: () => page.hidden() || then(),
    onChange(fn) {
      let waiting = null;
      // 每一段的開頭和結尾叫一次
      function next() {
        const at = spans.flatMap(({ from, to }) => [from, to]).filter((t) => t > now()).sort((a, b) => a - b)[0];
        if (at !== undefined) waiting = timer.set(() => { fn(); next(); }, at - now());
      }
      next();
      const stop = page.onChange(fn);
      return () => {
        timer.clear(waiting);
        stop?.();
      };
    },
  };
}

// 只收公開的公車資料，拿不到金鑰或憑證。路線一起存，因為 web/data 每月重建
export function recorder({ route, boardIdx, toIdx }) {
  const frames = [];
  return {
    add(kind, raw, t) {
      if (!KINDS.includes(kind)) return;
      let frame = frames.findLast((f) => f.t === t);
      if (!frame) {
        frame = { t };
        frames.push(frame);
      }
      frame[kind] = structuredClone(raw);
    },
    result: () => ({ routeId: route.id, boardStopUid: route.stops[boardIdx].uid, boardIdx, toIdx, route,
      frames: structuredClone(frames).sort((a, b) => a.t - b.t) }),
  };
}
