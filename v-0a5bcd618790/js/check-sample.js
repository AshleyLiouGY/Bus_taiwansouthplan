// 「量回報間隔」的查詢迴圈（不碰畫面，方便測試）
import { toPos, toEvt } from './tdx/normalize.js';

// get() 送出一次查詢；run.race() 在使用者停止時回傳 undefined；isFatal(error) 為 true 時不再重試
export async function sampleLoop({ kind, samples, everySec, get, run, result, sleep, now = Date.now,
  onStart, onRaw, onFailure, isFatal }) {
  const toRecord = kind === 'A1' ? toPos : toEvt;
  for (let i = 1; i <= samples && !run.stopped; i++) {
    onStart(i);
    try {
      const raw = await run.race(get());
      if (raw === undefined) return;
      const at = now();
      onRaw(raw);
      result.ok++;
      for (const record of raw.map(toRecord)) {
        if (record) {
          const { plate, t, stopUid, type } = record;
          result.samples.push({ poll: result.ok, plate, t, stopUid, type, at });
        }
      }
    } catch (error) {
      if (isFatal(error)) throw error;
      result.failed++;
      onFailure(i, error);
    }
    if (kind === 'A2' && i === samples) return;
    // 從收到回應後起算：送出的時間可能因排隊而延後，這樣兩次送出一定相隔 everySec 以上
    await run.race(sleep(everySec * 1000));
  }
}
