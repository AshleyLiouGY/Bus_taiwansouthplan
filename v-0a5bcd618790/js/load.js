// 讀站牌和路線檔（自己網站上的 JSON）：讀不到就再試幾次，停住的到時間放棄。
// 只要還有資料進來就繼續等：站牌資料壓縮後約 0.4 MB，很慢的手機網路要超過 30 秒
import { LOAD, LIMIT } from './config.js';
import { browserTimer } from './timer.js';

// why：offline 連不上、status 網站回應錯誤、stalled 停住（got 是停住前讀到幾個位元組）、broken 內容不完整（包含讀到一半斷線）
const problem = (why, url, fields) => Object.assign(new Error(`讀不到 ${url}（${why}）`), { why, ...fields });

// 整份文字。每來一段就呼叫 heard(幾個位元組)；不能一段一段讀的瀏覽器就整個讀完
async function textOf(response, heard) {
  const reader = response.body?.getReader?.();
  if (!reader) return response.text();
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    heard(value.length);
    text += decoder.decode(value, { stream: true });
  }
}

async function once(url, fetch, timer) {
  const abort = new AbortController();
  let id = null;
  let got = 0;
  let giveUp;
  const stalled = new Promise((_, reject) => { giveUp = reject; });
  // 從最後一次有資料進來算起
  const watch = () => {
    if (id !== null) timer.clear(id);
    id = timer.set(() => {
      giveUp(problem('stalled', url, { got }));
      abort.abort();
    }, LIMIT.timeoutMs);
  };
  const read = async () => {
    let text;
    let answered = false;
    try {
      const response = await fetch(url, { signal: abort.signal });
      if (!response.ok) throw problem('status', url, { status: response.status });
      answered = true;
      watch();
      text = await textOf(response, (bytes) => { got += bytes; watch(); });
    } catch (error) {
      throw error.why ? error : problem(answered ? 'broken' : 'offline', url);
    }
    try {
      return JSON.parse(text);
    } catch {
      throw problem('broken', url);
    }
  };
  watch();
  try {
    return await Promise.race([read(), stalled]);
  } finally {
    timer.clear(id);
  }
}

// 失敗時丟出的錯誤帶 why，有回應的話還有 status。404 是沒有這個檔案，不再試
export async function loadJson(url, { fetch = (u, init) => globalThis.fetch(u, init), timer = browserTimer } = {}) {
  for (let tries = 0; ; tries += 1) {
    try {
      return await once(url, fetch, timer);
    } catch (error) {
      if (error.status === 404 || tries >= LOAD.retryMs.length) throw error;
      await new Promise((resolve) => timer.set(resolve, LOAD.retryMs[tries]));
    }
  }
}
