// 查路線的站序列表：每一站一列，車的那一列在它最後經過的站之後。點車、點站都只往外通知。
// 節點重複使用，手指下的東西不會跳掉
import { el, setText } from './dom.js';
import { icon } from './icons.js';
import { place } from './list-view.js';
import { prefersCalm } from './motion.js';

const rail = () => el('span', { class: 'rail' });

/** viewTop() 是列表看得到的地方從畫面上面幾像素開始（上面有固定的地圖）。 */
export function createRouteList({ onBus, onStop, onBoard, viewTop = () => 0, calm = prefersCalm }) {
  const root = el('ol', { class: 'route-stops' });
  const buses = new Map(); // 車牌 → 那一列
  let stops = [];
  let held = null; // 剛點的那一站：畫的時候留在原地
  let unfinished = null; // 打開時內容還在讀取的那一站。內容到了會變長，讀者還沒捲過就再捲一次

  // 打開的那一站下面的內容，只有一份
  const lines = el('div', { class: 'coming' });
  const board = el('a', { class: 'button primary', onclick: () => onBoard(Number(more.dataset.idx)) }, '從這站上車');
  const more = el('li', { class: 'stop-more' }, rail(), el('div', { class: 'more-body' }, lines, board));

  function stopRow({ name }, idx) {
    const eta = el('span', { class: 'eta', hidden: true });
    const button = el('button', { type: 'button', class: 'stop-body', 'aria-expanded': 'false',
      onclick: () => { held = node; onStop(idx); } }, el('span', { class: 'name' }, name), eta);
    const node = el('li', { class: 'stop' }, rail(), button);
    return { node, button, eta };
  }

  function busRow(plate) {
    const parts = { icon: el('span', { class: 'icon' }), label: el('span', {}), main: el('span', {}), comma: el('span', { class: 'sr-only' }, '，'), sub: el('span', { class: 'age' }) };
    const button = el('button', { type: 'button', class: 'bus-body', onclick: () => onBus(plate) },
      el('span', { class: 'bus-tag' }, parts.icon, parts.label), el('span', { class: 'bus-words' }, parts.main, parts.comma, parts.sub));
    return { node: el('li', { class: 'bus-row' }, rail(), button), button, parts };
  }

  function fillBus({ button, parts }, bus, chosen) {
    if (parts.icon.firstChild?.dataset.icon !== bus.code) parts.icon.replaceChildren(icon(bus.code));
    setText(parts.label, bus.label);
    setText(parts.main, bus.words.main);
    setText(parts.comma, bus.words.sub && '，'); // 分成兩行時只給朗讀用
    setText(parts.sub, bus.words.sub);
    button.dataset.look = bus.look;
    button.setAttribute('aria-pressed', String(chosen));
  }

  function fillMore({ idx, lines: texts, href }) {
    more.dataset.idx = idx;
    while (lines.children.length > texts.length) lines.lastChild.remove();
    while (lines.children.length < texts.length) lines.append(el('p'));
    texts.forEach((text, i) => setText(lines.children[i], text));
    board.hidden = !href;
    if (href) board.setAttribute('href', href);
  }

  // 捲到列表中間時，拿看得到的第一站當標準；第一站還看得到就不必
  function firstSeen() {
    const top = viewTop();
    const seen = stops.find(({ node }) => node.getBoundingClientRect().top >= top);
    return seen && seen !== stops[0] ? seen.node : null;
  }

  // 上面多了或少了一列時，跟著捲一樣多，正在看的那幾站才不會跳走
  function change(draw) {
    const anchor = held ?? (root.isConnected ? firstSeen() : null);
    held = null;
    const before = anchor?.getBoundingClientRect().top;
    const focused = root.contains(document.activeElement) ? document.activeElement : null;
    draw();
    // 搬動有焦點的節點會讓焦點消失
    if (focused?.isConnected && document.activeElement !== focused) focused.focus({ preventScroll: true });
    const moved = anchor ? anchor.getBoundingClientRect().top - before : 0;
    if (Math.abs(moved) >= 1) root.ownerDocument.defaultView.scrollBy(0, moved);
  }

  // 剛打開的部分要整個看得到，點的那一列也還在。--head 是上面固定的地圖擋住多高
  function reveal(node) {
    more.style.scrollMarginTop = `calc(var(--head, 0px) + ${node.getBoundingClientRect().height}px)`;
    more.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: calm() ? 'auto' : 'smooth' });
  }

  const READER = ['wheel', 'touchmove', 'keydown'];
  const watchReader = (how) => READER.forEach((type) => root.ownerDocument.defaultView?.[how](type, forget, { passive: true }));
  function forget() {
    unfinished = null;
    watchReader('removeEventListener');
  }

  const inView = (node) => {
    const { top, bottom } = node.getBoundingClientRect();
    return bottom > viewTop() && top < root.ownerDocument.defaultView.innerHeight;
  };

  // 剛打開的、或剛變長的那一站捲到看得到。用捲軸捲走的不會通知，看那一列還在不在畫面上
  function keepInView({ idx, loading }, tapped) {
    const { node } = stops[idx];
    if (node === tapped || (node === unfinished && !loading)) {
      forget();
      if (node === tapped || inView(node)) reveal(node);
      if (!loading) return;
      unfinished = node;
      watchReader('addEventListener');
    } else if (node !== unfinished) forget();
  }

  return {
    root,
    close: forget,
    setRoute(route) {
      buses.clear();
      stops = route.stops.map(stopRow);
      root.replaceChildren(...stops.map(({ node }) => node));
    },
    /**
     * list、etas（每站右邊的字）來自 listWords；chosen 是選的車牌；
     * open 是打開的那一站 {idx, lines, loading: 還在讀取, href} 或 null，href 是 null 時不能上車。
     */
    render({ list, etas, chosen, open }) {
      const tapped = held;
      change(() => {
        for (const [plate, { node }] of buses) {
          if (list.some((bus) => bus.plate === plate)) continue;
          node.remove();
          buses.delete(plate);
        }
        for (const bus of list) {
          if (!buses.has(bus.plate)) buses.set(bus.plate, busRow(bus.plate));
          fillBus(buses.get(bus.plate), bus, bus.plate === chosen);
        }
        stops.forEach(({ button, eta }, i) => {
          setText(eta, etas[i]);
          button.setAttribute('aria-expanded', String(open?.idx === i));
        });
        if (open) fillMore(open);
        else more.remove();
        const after = (i) => list.filter((bus) => bus.after === i).map((bus) => buses.get(bus.plate).node);
        place(root, [...after(-1), ...stops.flatMap(({ node }, i) => [node, ...(open?.idx === i ? [more] : []), ...after(i)])]);
      });
      if (open) keepInView(open, tapped);
      else forget();
    },
  };
}
