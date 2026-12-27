// 什麼時候查哪一個目標。不知道公車的事。
import { T, POLL } from '../config.js';
import { toPos, toEvt, toEsts, parseTime } from '../tdx/normalize.js';

const ORDER = ['A2', 'A1', 'N1'];
// 查詢排隊的優先順序，小的先
const PRIORITY = { A2: 1, A1: 3, N1: 4 };
const URGENT_N1 = 2;
const STOP_CODES = ['nokey', 'badkey'];
// 這兩種多半很快就好，提早再查
const SOON_CODES = ['offline', 'server'];

export const NORMALIZE = {
  A1: (raw) => raw.map(toPos),
  A2: (raw) => raw.map(toEvt),
  N1: (raw) => raw.flatMap(toEsts),
};

const browserTimer = {
  now: () => Date.now(),
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (id) => clearTimeout(id),
};

// 裝置自己說的有沒有網路。說沒有的時候很準，說有的時候不一定通
const browserNetwork = {
  online: () => navigator.onLine !== false,
  onOnline(fn) {
    window.addEventListener('online', fn);
    return () => window.removeEventListener('online', fn);
  },
};

export function createPoller({ source, clock, visibility, onData, onError, timer = browserTimer, network = browserNetwork }) {
  let run = null; // 一次 start 到 stop：{plan, mode, entries, hidden, hiddenAt, epoch, halted, unsubscribe, unwatch}

  const intervalMs = (entry) => ((run.plan[run.mode] ?? run.plan)[entry.target.kind] || 0) * 1000;
  const paused = () => run.halted || visibility.hidden();

  function unschedule(entry) {
    if (entry.timer !== null) timer.clear(entry.timer);
    entry.timer = null;
  }

  const after = (entry, ms) => { entry.timer = timer.set(() => { entry.timer = null; ask(entry); }, ms); };

  // 下一次是上次查的時間加間隔；查不到的另有再試的時間（不定時的也要再試）。已經到了就是現在
  function nextAt(entry) {
    if (entry.retryAt !== null) return entry.retryAt;
    const every = intervalMs(entry);
    if (!every) return null;
    return entry.asked === null ? 0 : entry.asked + every;
  }

  function schedule(entry) {
    unschedule(entry);
    const at = nextAt(entry);
    if (at === null) return;
    const wait = at - timer.now();
    if (wait <= 0) ask(entry);
    else after(entry, wait);
  }

  // 裝置沒有網路：不送出、不占次數，但要讓畫面知道。連上的事件沒來時，過一會兒自己再看
  function hold(entry) {
    unschedule(entry);
    entry.missed = true;
    after(entry, POLL.retrySec[0] * 1000);
    if (entry.told) return;
    entry.told = true;
    const own = run;
    // 不在呼叫端的更新途中回報
    queueMicrotask(() => {
      if (run === own && !paused() && entry.missed) {
        onError({ kind: entry.target.kind, target: entry.target, error: { code: 'offline' } });
      }
    });
  }

  // 同一個目標不同時開兩個要求：還沒回來就記下，回來立刻補查
  function ask(entry, priority = PRIORITY[entry.target.kind]) {
    if (!run || paused()) return;
    if (!network.online()) {
      hold(entry);
      return;
    }
    if (entry.open) {
      entry.due = true;
      return;
    }
    unschedule(entry);
    entry.owed = entry.missed = entry.told = false;
    entry.retryAt = null;
    entry.open = true;
    entry.asked = timer.now();
    const own = run;
    const { epoch } = run;
    const every = intervalMs(entry);
    if (every) after(entry, every);
    const { kind, src, filter } = entry.target;
    // 停止了、送出後畫面曾經隱藏，或排隊時網路斷了：這次查詢不要送
    const wanted = () => run === own && own.epoch === epoch && network.online();
    new Promise((resolve) => resolve(source.get(kind, src, filter, priority, wanted))).then(
      (raw) => settle(own, epoch, entry, () => deliver(entry, raw)),
      (error) => {
        // 被丟掉的沒有查到，畫面顯示時要補查
        if (error?.code === 'dropped') entry.owed = entry.due = true;
        settle(own, epoch, entry, () => fail(entry, error));
      },
    );
  }

  function settle(own, epoch, entry, report) {
    if (run !== own) return;
    entry.open = false;
    // 隱藏前送出的答案一律丟掉，等於沒查過
    const seen = epoch === run.epoch && !visibility.hidden();
    if (!seen) {
      entry.asked = null;
      entry.owed = true;
      entry.due = !visibility.hidden();
    }
    try {
      if (seen) report();
    } finally {
      if (run === own && entry.due && !entry.open) {
        entry.due = false;
        ask(entry);
      }
    }
  }

  function deliver(entry, raw) {
    const { kind } = entry.target;
    clock.observe(raw.map((r) => parseTime(r?.UpdateTime)));
    const records = NORMALIZE[kind](raw).filter(Boolean);
    const recovered = entry.fails > 0;
    entry.fails = 0;
    entry.failed = entry.probing = false;
    onData({ kind, target: entry.target, records, raw, now: clock.now() });
    if (!recovered || !run) return;
    // 剛才查不到的通了：其他查不到的不必再等
    // 預估先查：幾種一起補查時次數常常不夠，它排最後要等快一分鐘
    const rank = (e) => (e.target.kind === 'N1' ? 0 : 1);
    for (const other of [...run.entries].sort((a, b) => rank(a) - rank(b))) {
      if (!other.failed || other.open) continue;
      other.failed = false;
      ask(other, other.target.kind === 'N1' ? URGENT_N1 : PRIORITY[other.target.kind]);
    }
  }

  // 同時查不到好幾種時只讓一種提早再試，免得把每分鐘的次數用在不通的時候
  function retryLater(entry) {
    entry.due = false;
    entry.failed = true;
    const wait = POLL.retrySec[entry.fails];
    entry.fails += 1;
    entry.probing = wait !== undefined && !run.entries.some((e) => e !== entry && e.probing);
    const every = intervalMs(entry);
    if (entry.probing) entry.retryAt = timer.now() + wait * 1000;
    else entry.retryAt = every ? Math.max(entry.asked + every, timer.now() + POLL.retrySec[0] * 1000) : null;
    schedule(entry);
  }

  function fail(entry, error) {
    // 沒送出就丟掉的不是查不到；settle 會再排
    if (error?.code === 'dropped') return;
    if (SOON_CODES.includes(error?.code)) retryLater(entry);
    if (STOP_CODES.includes(error?.code)) {
      run.halted = true;
      run.entries.forEach((e) => { unschedule(e); e.due = false; });
    }
    onError({ kind: entry.target.kind, target: entry.target, error });
  }

  function askAll() {
    for (const entry of run.entries) if (intervalMs(entry) || entry.owed) ask(entry);
  }

  // 離開這麼久，畫面上的回答不能用了（和列表、追蹤畫面的界線一樣，留一秒的餘地）
  // 用和畫面一樣的時鐘量
  const longAway = () => run.hiddenAt !== null && clock.now() - run.hiddenAt >= (T.giveUpSec - POLL.tickSec) * 1000;

  // 回到畫面：只查超過間隔的和查不到的，每次解鎖都全部查會把每分鐘的次數用完
  function catchUp() {
    const long = longAway();
    for (const entry of run.entries) {
      entry.told = false;
      if (entry.owed || entry.failed || (long && intervalMs(entry))) ask(entry);
      else schedule(entry);
    }
    run.hiddenAt = null;
  }

  function reconnected() {
    if (!run || paused()) return;
    for (const entry of run.entries) {
      if (entry.missed || entry.failed || entry.owed) ask(entry);
      else schedule(entry);
    }
  }

  function visibilityChanged() {
    const hidden = visibility.hidden();
    if (hidden === run.hidden) return;
    run.hidden = hidden;
    if (hidden) {
      run.hiddenAt = clock.now();
      run.epoch += 1;
      run.entries.forEach((e) => { unschedule(e); e.due = false; });
    } else catchUp();
  }

  function stop() {
    if (!run) return;
    run.entries.forEach(unschedule);
    run.unsubscribe();
    run.unwatch();
    run = null;
  }

  return {
    start(plan, targets) {
      stop();
      const entries = targets
        .map((target) => ({ target, asked: null, open: false, due: false, timer: null,
          fails: 0, failed: false, probing: false, retryAt: null, missed: false, told: false, owed: false }))
        .sort((a, b) => ORDER.indexOf(a.target.kind) - ORDER.indexOf(b.target.kind));
      const hidden = visibility.hidden();
      run = { plan, mode: 'far', entries, hidden, hiddenAt: hidden ? clock.now() : null, epoch: 0, halted: false };
      run.unsubscribe = visibility.onChange(visibilityChanged);
      run.unwatch = network.onOnline(reconnected);
      askAll();
    },
    setMode(mode) {
      if (!run || mode === run.mode) return;
      run.mode = mode;
      if (paused()) return;
      for (const entry of run.entries) {
        // 換模式後重新判斷到期沒
        entry.due = false;
        schedule(entry);
      }
    },
    requestNow(kind) {
      if (!run) return;
      for (const entry of run.entries) {
        // 還沒回來的那次答案就夠新
        if (entry.target.kind === kind && !entry.open) ask(entry, kind === 'N1' ? URGENT_N1 : PRIORITY[kind]);
      }
    },
    stop,
  };
}
