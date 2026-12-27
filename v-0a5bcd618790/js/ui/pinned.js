// 固定在畫面上面的一塊。佔掉太多視窗時不固定，跟著捲走，下面的內容才看得到
import { MAP } from '../config.js';
import { el } from './dom.js';

/** head 固定時有 class「pinned」；owner 上的 --head 是它固定時擋住多高。回傳結束的函式。 */
export function pinHead(head, owner, { Observer = ResizeObserver } = {}) {
  const view = head.ownerDocument.defaultView;
  const ruler = el('span', { class: 'ruler', 'aria-hidden': 'true' }, '字'); // 量一行字多高
  head.append(ruler);
  let pinned = false;
  let size = null; // 決定的時候視窗多寬、一行字多高；還沒決定是 null

  // 字放大、說明變長、視窗變了都要重量
  function measure() {
    const { height } = head.getBoundingClientRect();
    const line = ruler.getBoundingClientRect().height;
    const now = `${view.innerWidth} ${line}`;
    // 要超過得明顯才換：說明多一兩行、捲動時網址列收起來，地圖都不會跟著一下有一下沒有。
    // 第一次也照固定著的算，不然同樣的說明會因為哪一個先到而不同
    const slack = MAP.headSlackLines * line;
    const most = view.innerHeight * MAP.headShare + (pinned || now !== size ? slack : -slack);
    pinned = height <= Math.min(most, view.innerHeight * MAP.headMost);
    // 路線檔還沒讀到、整塊藏著的時候只是先決定：看得到之後高度可能沒變，不會再通知
    size = view.getComputedStyle(head).visibility === 'hidden' ? null : now;
    head.classList.toggle('pinned', pinned);
    owner.style.setProperty('--head', `${pinned ? height : 0}px`);
  }
  const sizes = new Observer(measure);
  sizes.observe(head);
  view.addEventListener('resize', measure);
  return () => {
    sizes.disconnect();
    view.removeEventListener('resize', measure);
  };
}
