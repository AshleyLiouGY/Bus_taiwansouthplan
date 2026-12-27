// 查詢排隊：任何 windowMs 的滑動視窗內最多開始 limit 次
// history（可省略）：load() 取回、save(starts) 保存開始時間。重新載入頁面後限制仍有效，
// 同時開著的分頁也共用：每次開始前重讀一次
export function createQueue({ limit, windowMs, now = Date.now, setTimer = (fn, ms) => setTimeout(fn, ms), history }) {
  const pending = [];
  // 最近幾次的開始時間，舊的在前
  let starts = [];
  let pausedUntil = 0;
  let waiting = false;

  // 可以開始的時間只會往後延，所以同時掛一個計時器就夠了
  function wait(ms) {
    if (waiting) return;
    waiting = true;
    setTimer(() => { waiting = false; pump(); }, ms);
  }

  const tally = (list) => list.reduce((map, t) => map.set(t, (map.get(t) ?? 0) + 1), new Map());

  // 把存著的併進自己的。同一毫秒的照次數多的那一邊算，兩邊都有的才不會算兩次；
  // 存著的裡面，損壞或未來的不採用。讀不到時只算自己的
  function join(t) {
    let saved = null;
    try {
      saved = history?.load();
    } catch { /* 只算自己的 */ }
    const mine = tally(starts);
    const theirs = tally((Array.isArray(saved) ? saved : []).filter((u) => Number.isFinite(u) && u <= t));
    starts = [...new Set([...mine.keys(), ...theirs.keys()])].filter((u) => u > t - windowMs).sort((a, b) => a - b)
      .flatMap((u) => Array(Math.max(mine.get(u) ?? 0, theirs.get(u) ?? 0)).fill(u));
  }

  function pump() {
    while (pending.length) {
      // 沒人要的丟掉，不占名額
      if (!pending[0].wanted()) {
        pending.shift().drop();
        continue;
      }
      const t = now();
      join(t);
      if (t < pausedUntil) return wait(pausedUntil - t);
      // 別的分頁可能已經讓次數超過上限：等到剩不到 limit 次
      if (starts.length >= limit) return wait(starts[starts.length - limit] + windowMs - t);
      starts.push(t);
      try {
        history?.save([...starts]);
      } catch { /* 存不進去時只有別的分頁看不到 */ }
      pending.shift().start();
    }
  }

  return {
    // wanted：輪到時回傳 false 就不執行，promise 以 code 'dropped' 失敗
    // label：這次查詢要的是什麼，給 waitMs 認
    add(fn, priority, wanted = () => true, label = null) {
      return new Promise((resolve, reject) => {
        const start = () => new Promise((done) => done(fn())).then(resolve, reject);
        // priority 小的排前面，相同的照加入順序
        const index = pending.findIndex((item) => item.priority > priority);
        const drop = () => reject(Object.assign(new Error('已經不需要這次查詢'), { code: 'dropped' }));
        pending.splice(index < 0 ? pending.length : index, 0, { priority, start, wanted, drop, label });
        pump();
      });
    },
    pauseFor(ms) {
      pausedUntil = Math.max(pausedUntil, now() + ms);
    },
    size: () => pending.length,
    // 這些查詢（labels）裡還在排的，到最後一個開始還要等多久；都不在排就是 0
    waitMs(labels) {
      const t = now();
      join(t);
      const times = [...starts];
      let last = t;
      for (const item of pending) {
        if (!item.wanted()) continue;
        const at = Math.max(t, pausedUntil, times.length >= limit ? times[times.length - limit] + windowMs : 0);
        times.push(at);
        if (labels.includes(item.label)) last = at;
      }
      return last - t;
    },
  };
}
