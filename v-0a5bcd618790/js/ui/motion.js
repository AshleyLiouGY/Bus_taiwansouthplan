// 兩次更新之間讓車平順移動。只管畫面上的位置，不知道狀態
import { T, MOTION } from '../config.js';

/** 從 currentD 往 targetD 走 dtMs 毫秒。不倒退：目標在後方就停著等，差太多才直接移過去。 */
export function animateTo(currentD, targetD, dtMs) {
  const gap = targetD - currentD;
  if (Math.abs(gap) > T.jumpM) return targetD;
  if (gap <= 0) return currentD;
  const left = gap * Math.exp(-dtMs / MOTION.easeMs);
  return left < MOTION.restM ? targetD : targetD - left;
}

const browserFrames = { request: (fn) => requestAnimationFrame(fn), cancel: (id) => cancelAnimationFrame(id) };
/** 使用者要減少動態效果 */
export const prefersCalm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// targets() 回傳現在該在哪裡的 Bus[]，draw 收到的是畫面上的位置
export function createMotion({ targets, draw, calm = prefersCalm, frames = browserFrames }) {
  const shown = new Map(); // 車牌 → 畫面上的位置
  let waiting = null; // 排好的動畫格
  let last = null; // 上一格的時間

  // 回傳還有沒有車在路上
  function step(dtMs) {
    const buses = targets();
    for (const plate of [...shown.keys()]) if (!buses.some((b) => b.plate === plate)) shown.delete(plate);
    for (const { plate, d } of buses) shown.set(plate, animateTo(shown.get(plate) ?? d, d, dtMs));
    draw(buses.map((b) => ({ ...b, d: shown.get(b.plate) })));
    return buses.some((b) => shown.get(b.plate) < b.d);
  }

  function frame(time) {
    waiting = null;
    last ??= time;
    // 還不到重畫的時候就等下一格，時間留著一起算
    if (time - last < MOTION.frameMs) {
      waiting = frames.request(frame);
      return;
    }
    const moving = step(time - last);
    last = time;
    if (moving) waiting = frames.request(frame);
  }

  return {
    // 有新狀態時、每秒一次呼叫：樣子馬上換，位置由動畫格慢慢走
    refresh() {
      const moving = step(calm() ? Infinity : 0);
      if (!moving || waiting !== null) return;
      last = null;
      waiting = frames.request(frame);
    },
    stop() {
      if (waiting !== null) frames.cancel(waiting);
      waiting = null;
    },
  };
}
