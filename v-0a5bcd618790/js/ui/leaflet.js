// 需要地圖時才從網路載入 Leaflet。載不到時畫面其他部分照常，之後可以再試
import { LEAFLET, LIMIT } from '../config.js';
import { browserTimer } from '../timer.js';
import { el } from './dom.js';

export function createLoader({ head = document.head, read = () => window.L, timer = browserTimer } = {}) {
  const files = new Map(); // 載入中或載好的檔案；失敗的拿掉，下次重載

  function file(name, make) {
    if (!files.has(name)) {
      files.set(name, new Promise((resolve, reject) => {
        // data-optional：載不到時不要整頁重新載入（見 index.html）
        const node = make({ integrity: LEAFLET[name].integrity, crossorigin: '', 'data-optional': '' });
        const fail = () => {
          timer.clear(late);
          node.remove();
          files.delete(name);
          reject(new Error(`載不到 ${LEAFLET[name].url}`));
        };
        const late = timer.set(fail, LIMIT.timeoutMs);
        node.addEventListener('load', () => { timer.clear(late); resolve(); });
        node.addEventListener('error', fail);
        head.append(node);
      }));
    }
    return files.get(name);
  }

  return () => Promise.all([
    file('css', (props) => el('link', { rel: 'stylesheet', ...props, href: LEAFLET.css.url })),
    file('js', (props) => el('script', { ...props, src: LEAFLET.js.url })),
  ]).then(read);
}

export const loadLeaflet = createLoader();
