// 列表用到的路線檔：各讀各的，讀不到的記著，之後再讀。不碰畫面

// load(i) 回傳第 i 個的 promise；每讀完一個（成功或失敗）呼叫 onChange(i)
export function createRouteFiles({ count, load, onChange }) {
  const files = Array.from({ length: count }, () => ({ value: null, failed: false, loading: false }));
  let closed = false;

  function read(i) {
    const file = files[i];
    if (closed || file.loading || file.value !== null) return;
    file.loading = true;
    new Promise((resolve) => resolve(load(i))).then(
      (value) => Object.assign(file, { value, failed: false }),
      () => { file.failed = true; },
    ).then(() => {
      file.loading = false;
      if (!closed) onChange(i);
    });
  }

  return {
    start: () => files.forEach((_, i) => read(i)),
    // 重讀的時候仍算失敗，畫面照舊寫載入失敗
    retry: () => files.forEach((file, i) => { if (file.failed) read(i); }),
    get: (i) => files[i].value,
    failed: (i) => files[i].failed,
    close: () => { closed = true; },
  };
}
