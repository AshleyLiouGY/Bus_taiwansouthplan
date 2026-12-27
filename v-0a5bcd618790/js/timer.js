// 瀏覽器的計時器。測試換成自己撥的
export const browserTimer = { set: (fn, ms) => setTimeout(fn, ms), clear: (id) => clearTimeout(id) };
