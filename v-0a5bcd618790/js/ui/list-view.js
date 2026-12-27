// 畫出「可以搭的車」。同一列重複使用同一個節點，焦點和手指下的東西不會跳掉
import { el, setText } from './dom.js';
import { trackHash } from './router.js';
import { icon } from './icons.js';
import { rideLine, alightLine, arriveText, tripBoardLine, tripRideLine } from './format.js';

// onOpen(row)：點一列時收到那一列現在的內容。trip：目的地搜尋的列，多寫幾點到達和走路。
// change：轉車的列，多寫再搭哪些車和第二段的時間
function createRow(onOpen, trip, change) {
  const parts = { name: el('span', { class: 'badge' }), icon: el('span', { class: 'icon' }),
    main: el('span', { class: 'main' }), sub: el('span', { class: 'sub' }), board: el('span', { class: 'board' }),
    ride: el('span', { class: 'ride' }), alight: el('span', { class: 'alight' }) };
  const line = el('span', { class: 'line' }, parts.icon, parts.main);
  const body = el('span', { class: 'body' }, line, parts.sub, parts.board, parts.ride, parts.alight);
  if (trip) {
    // 趕不上的字緊接在大字下面，和紅色的上車側分得開
    Object.assign(parts, { arrive: el('span', { class: 'arrive' }), missed: el('span'),
      warn: el('span', { class: 'missed' }, icon('warning')) });
    parts.warn.append(parts.missed);
    line.classList.add('wraps'); // 不用 :has()，舊的手機瀏覽器不認得
    line.append(parts.arrive);
    line.after(parts.warn);
  }
  if (change) {
    Object.assign(parts, { then: el('span', { class: 'then' }), onward: el('span', { class: 'onward' }) });
    body.append(parts.then, parts.onward);
  }
  // 牌子上只有第一班車的號碼：上面先寫轉車，報讀也先唸到。只寫「轉車」會看成換這個號碼的車
  const tag = change && el('span', { class: 'change-tag' }, '轉車', el('span', { class: 'sr-only' }, '，'), '先搭');
  const lead = change ? el('span', { class: 'lead' }, tag, parts.name) : parts.name;
  const node = el('a', { class: 'row' }, lead, body);
  const made = { node, parts, row: null };
  node.addEventListener('click', () => onOpen(made.row));
  return made;
}

function fillRow(made, row) {
  const { node, parts } = made;
  made.row = row;
  node.setAttribute('href', trackHash(row.routeId, row.fromIdx, row.toIdx));
  node.dataset.icon = row.icon;
  setText(parts.name, row.name);
  if (parts.icon.firstChild?.dataset.icon !== row.icon) parts.icon.replaceChildren(icon(row.icon));
  setText(parts.main, row.main);
  setText(parts.sub, row.sub);
  if (!parts.arrive) {
    setText(parts.board, row.board);
    setText(parts.ride, rideLine(row));
    setText(parts.alight, alightLine(row));
    return;
  }
  setText(parts.arrive, row.arriveAt === null ? '' : arriveText(row.arriveAt));
  setText(parts.board, tripBoardLine(row));
  setText(parts.ride, parts.then ? row.changeText : tripRideLine(row));
  setText(parts.alight, '');
  if (parts.then) {
    setText(parts.then, row.thenText);
    setText(parts.onward, row.noteText);
  }
  setText(parts.missed, row.missedText);
  parts.warn.hidden = !row.missedText;
}

// 順序一樣就不搬，搬動有焦點的節點會讓焦點消失
export function place(parent, nodes) {
  nodes.forEach((node, i) => {
    if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] ?? null);
  });
  while (parent.children.length > nodes.length) parent.lastChild.remove();
}

// most：先列幾列，其餘收在一個按鈕後面。收合的列不算，轉車的也不算：直達車露出來的和沒有轉車時一樣。all：已經按過了；onAll：按下時
export function createListView({ onOpen = () => {}, trip = false, most = Infinity, all = false, onAll = () => {} } = {}) {
  const open = el('div', { class: 'rows' });
  const folded = el('div', { class: 'rows' });
  const summary = el('summary');
  const fold = el('details', { class: 'fold', hidden: true }, summary, folded);
  const made = new Map(); // key → 節點
  let showAll = all;
  let listed = []; // 沒收合的列 {row, node}
  // 從第幾列起收在按鈕後面
  function cut() {
    let directs = 0;
    const i = listed.findIndex(({ row }) => !row.change && (directs += 1) > most);
    return i === -1 ? listed.length : i;
  }
  const more = most === Infinity ? null : el('button', { type: 'button', class: 'more-ways', hidden: true, onclick: () => {
    const first = cut();
    showAll = true;
    onAll();
    draw();
    // 按鈕不見了，焦點移到第一個新出現的列
    listed[first]?.node.focus();
  } });
  const root = el('div', {}, open, ...(more ? [more] : []), fold);

  function draw() {
    const shown = showAll ? listed : listed.slice(0, cut());
    place(open, shown.map((n) => n.node));
    if (more) setText(more, listed.length > shown.length ? `還有 ${listed.length - shown.length} 種` : '');
  }

  function render(rows) {
    const nodes = rows.map((row) => {
      if (!made.has(row.key)) made.set(row.key, createRow(onOpen, trip, Boolean(row.change)));
      fillRow(made.get(row.key), row);
      return { row, node: made.get(row.key).node };
    });
    listed = nodes.filter((n) => !n.row.fold);
    draw();
    const gone = nodes.filter((n) => n.row.fold).map((n) => n.node);
    place(folded, gone);
    fold.hidden = !gone.length;
    setText(summary, `今天已經沒有車的路線（${gone.length}）`);
  }

  return { root, render };
}
