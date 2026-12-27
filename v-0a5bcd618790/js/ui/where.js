// 使用者的位置。只放在記憶體：不寫進網址、儲存和訊息
import { WALK } from '../config.js';
import { browserTimer } from '../timer.js';

// 瀏覽器的錯誤代號；其他的都算查不到
const WHY = { 1: 'denied', 3: 'timeout' };
const fail = (why) => Object.assign(new Error('定位失敗'), { why });
const page = { hidden: () => document.hidden,
  onChange(fn) {
    document.addEventListener('visibilitychange', fn);
    return () => document.removeEventListener('visibilitychange', fn);
  } };

export function createWhere({ geolocation = navigator.geolocation, now = Date.now, timer = browserTimer,
  visibility = page, permissions = navigator.permissions } = {}) {
  let found = null; // {spot, at}
  let pending = null;
  let refused = false; // 跟著走或更新位置時被拒絕：不再自己開，免得又跳出詢問
  let asleep = false; // 藏了很久又不確定還同意：等使用者按了才問
  let trouble = null; // 最後一次怎麼失敗的；問到了才清掉

  const newest = () => (found ? { ...found.spot } : null);
  // 放太久的位置人可能早就走遠了
  const last = () => (found && now() - found.at <= WALK.keepMs ? newest() : null);

  // 回傳有沒有用它：又不準、又比手上還不舊的那個差，就不用
  function keep({ coords }) {
    const spot = { lat: coords.latitude, lon: coords.longitude, accuracyM: coords.accuracy };
    if (last() && spot.accuracyM > WALK.vagueM && spot.accuracyM > found.spot.accuracyM) return { spot, used: false };
    found = { spot, at: now() };
    return { spot, used: true };
  }

  function locate() {
    return new Promise((done, reject) => {
      const lose = (why, error = fail(why)) => {
        trouble = why;
        reject(error);
      };
      if (!geolocation?.getCurrentPosition) {
        lose('unavailable');
        return;
      }
      // 自己也計時：詢問視窗還開著時，瀏覽器的 timeout 不會開始算
      let waited = false;
      let answer = null; // 逾時之後才到的回答，交給還想知道的人（error.later）
      const late = timer.set(() => {
        waited = true;
        const error = fail('timeout');
        error.later = new Promise((give, refuse) => { answer = { give, refuse }; });
        error.later.catch(() => {}); // 沒有人要聽也不算出錯
        lose('timeout', error);
      }, WALK.locateMs);
      geolocation.getCurrentPosition((position) => {
        timer.clear(late);
        // 逾時之後才到的也記著，再試一次就能用
        keep(position);
        refused = false;
        trouble = null;
        asleep = false;
        done(newest());
        answer?.give(newest());
      }, (error) => {
        timer.clear(late);
        // 等太久之後才按不同意，也算拒絕
        if (error?.code === 1) refused = true;
        if (!waited || error?.code === 1) lose(WHY[error?.code] ?? 'unavailable');
        if (error?.code === 1) answer?.refuse(fail('denied'));
      }, { enableHighAccuracy: true, timeout: WALK.locateMs });
    });
  }

  // 同時問的共用一次，免得跳出兩次詢問
  const request = () => {
    pending ??= locate().finally(() => { pending = null; });
    return pending;
  };

  function ask() {
    const known = last();
    return known ? Promise.resolve(known) : request();
  }

  // 查不到或不支援查詢，都當作沒同意
  const granted = () => Promise.resolve().then(() => permissions.query({ name: 'geolocation' }))
    .then((status) => status.state === 'granted', () => false);

  /**
   * 人在走：畫面看得到時跟著位置。問到過才跟，免得自己跳出詢問。回傳停止的函式。
   * onMove(位置, used)：used 是這個位置準不準得能用。
   * onStale({at, ageMs, update})：停下來了或太久沒有新的，位置是 at 那時（ageMs 前）的，使用者按了才呼叫 update()；
   * onStale(null)：又跟上了；onStale({refused: true})：被拒絕，不會再跟
   */
  function follow(onMove, onStale = () => {}) {
    if (!found || refused || !geolocation?.watchPosition) return () => {};
    let watching = null;
    let hiddenAt = null;
    let over = false;
    let unwatch = null;
    let renewing = null;
    let expiring = null;
    let old = false; // 手上的位置放太久了，說過了還沒收回

    // 手上的位置還能不能當成現在的
    const say = () => {
      old = !last();
      onStale(old ? { at: found.at, ageMs: now() - found.at, update } : null);
    };
    // 持續定位開著卻一直沒有新的：過期的那一刻要說
    const expire = () => {
      timer.clear(expiring);
      if (last()) expiring = timer.set(say, found.at + WALK.keepMs + 1 - now());
    };
    const pause = () => {
      timer.clear(renewing);
      timer.clear(expiring);
      if (watching !== null) geolocation.clearWatch(watching);
      watching = null;
    };
    const stop = () => {
      over = true;
      unwatch?.();
      pause();
    };
    const giveUp = () => {
      refused = true;
      trouble = 'denied';
      if (!over) onStale({ refused: true });
      stop();
    };
    // 站著不動時瀏覽器常常不再給位置。太久沒有就重開一次：新開的會給現在的位置，同意過了不會再問
    const wait = () => {
      timer.clear(renewing);
      renewing = timer.set(() => {
        geolocation.clearWatch(watching);
        watching = open();
      }, WALK.renewMs);
    };
    // 中途查不到不用說，下一個位置來了再算；被拒絕就不再開
    const open = () => {
      wait();
      return geolocation.watchPosition((position) => {
        if (over) return;
        const { spot, used } = keep(position);
        // 只有拿來用的位置才重新計時，不然不準的位置會讓好的那個先過期；藏起來之後才到的也不計時
        if (used && watching !== null) {
          wait();
          expire();
        }
        if (used && old) say();
        trouble = null;
        onMove(spot, used);
      }, (error) => { if (error?.code === 1) giveUp(); }, { enableHighAccuracy: true });
    };
    const watch = () => {
      if (watching !== null) return;
      say(); // 又跟上了（可能是別處問到的）；手上的位置太舊就照實說
      expire();
      watching = open();
    };
    let presses = 0; // 按了幾次「更新位置」：晚到的回答只算最後一次的
    const updated = (spot) => {
      if (over) return;
      say();
      if (!visibility.hidden()) watch();
      // 持續定位本來就開著時 watch() 不做事：之後一直沒有新的，還是要再說位置多舊
      if (watching !== null) expire();
      onMove(spot, true);
    };
    const failed = (error) => { if (!over && error.why === 'denied') giveUp(); };
    // 使用者按了「更新位置」
    const update = () => {
      const press = presses += 1;
      return request().then(updated, (error) => {
        failed(error);
        // 超過等待時間才回答的，和準時的一樣
        const latest = () => press === presses;
        error.later?.then((spot) => { if (latest()) updated(spot); }, (late) => { if (latest()) failed(late); });
        throw error;
      });
    };
    async function wake() {
      const agreed = await granted();
      if (over || visibility.hidden()) return;
      if (!agreed) {
        onStale({ at: found.at, ageMs: now() - found.at, update });
        return;
      }
      asleep = false;
      watch();
    }
    function sync() {
      if (visibility.hidden()) {
        hiddenAt ??= now();
        pause();
        return;
      }
      if (hiddenAt !== null && now() - hiddenAt > WALK.keepMs) asleep = true;
      hiddenAt = null;
      if (asleep) wake();
      else watch();
    }

    unwatch = visibility.onChange(sync);
    sync();
    return stop;
  }

  return { ask, last, newest, refused: () => refused, trouble: () => (pending ? null : trouble), follow };
}
