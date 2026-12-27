// 手機時鐘校正：用 TDX 的更新時間估計手機快或慢了多少
import { T } from '../config.js';

export function createClock({ now = Date.now } = {}) {
  let smallest = null; // 「手機時間減最新更新時間」看過的最小值
  const offByMs = () => (smallest !== null && Math.abs(smallest) > T.clockSkewSec * 1000 ? smallest : 0);
  return {
    observe(updateTimes) {
      const valid = updateTimes.filter(Number.isFinite);
      if (!valid.length) return;
      const diff = now() - valid.reduce((a, b) => Math.max(a, b));
      if (smallest === null || diff < smallest) smallest = diff;
    },
    now: () => now() - offByMs(),
    offByMs,
  };
}
