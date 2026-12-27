// 轉車的第二段在追蹤畫面上怎麼寫：在哪裡下車、換哪些車。點列時記下來，追蹤畫面只照著寫，不重算也不查詢
import { el } from './dom.js';
import { clockTime, nextLegText, moreText } from './format.js';
import { goHash } from './router.js';

/**
 * 點的那一列（arrangeChanges 寫好的）→ 追蹤畫面要的。to 是目的地，我的位置只有代號。
 * other：要走到另一站或另一支站牌上車時的 {name, m}，否則 null；
 * names：在那支站牌可以搭的車；more：另有幾種在別支站牌上車；
 * note：第二段幾點會到或可能趕不上，不知道要等多久時是空的；at：什麼時候算的
 */
export function nextLegOf(row, to, now) {
  const { change, other, names, more, laterText } = row;
  return { other, names, more, note: laterText, at: now,
    href: goHash({ kind: 'group', group: change.toGroup }, to) };
}

// 追蹤畫面的一塊。stop：下車站在這條路線上的名稱，和站序條上標的一樣。onOpen：點了連結
export function nextLegBlock({ other, names, more, note, at, href }, { stop, onOpen }) {
  const [where, ...buses] = nextLegText({ stop, other, names });
  return el('section', { class: 'next-leg', 'aria-label': '換車' },
    el('p', { class: 'next-to' }, where, ...buses.map((bus) => el('span', { class: 'next-bus' }, bus))),
    more ? el('p', { class: 'next-more' }, moreText(more)) : null,
    note ? el('p', { class: 'next-note' }, note) : null,
    el('div', { class: 'next-line' }, note ? el('span', { class: 'next-at' }, `${clockTime(at)} 算的`) : null,
      el('a', { class: 'button', href, onclick: onOpen }, '看下一段的車')));
}
