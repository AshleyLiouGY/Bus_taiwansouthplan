// 追蹤畫面的狀態區：路線號碼、狀態、上車在哪一側。只放節點和文字
import { el, setText } from './dom.js';
import { icon } from './icons.js';
import { boardLine, routeName } from './format.js';

export function createTrackView(route, boardIdx) {
  const name = routeName(route);
  const line = (className) => el('p', { class: className, hidden: true });
  const parts = { icon: el('span', { class: 'icon' }), main: el('span', { class: 'main' }), sub: el('span', { class: 'sub' }),
    place: line('place'), others: line('others'), last: line('last') };
  const walk = line('walk'); // 人走到上車站要多久，和公車的狀態分開
  const root = el('section', { class: 'track-status' },
    el('div', { class: 'track-line' }, el('span', { class: 'badge' }, name),
      el('span', { class: 'body' }, el('span', { class: 'line' }, parts.icon, parts.main), parts.sub)),
    parts.others, el('p', { class: 'board' }, boardLine(route.stops[boardIdx], route)), walk, parts.place, parts.last);
  const updated = el('p', { class: 'updated', hidden: true });
  const live = el('p', { class: 'sr-only', 'aria-live': 'polite' });
  let spoken = null;

  function render(words) {
    root.dataset.icon = words.icon;
    if (parts.icon.firstChild?.dataset.icon !== words.icon) parts.icon.replaceChildren(icon(words.icon));
    for (const key of ['main', 'sub', 'place', 'others', 'last']) setText(parts[key], words[key]);
    if (words.topic === spoken) return;
    spoken = words.topic;
    setText(live, `${name} ${words.main}`);
  }

  return { root, updated, live, render, walk: (text) => setText(walk, text) };
}
