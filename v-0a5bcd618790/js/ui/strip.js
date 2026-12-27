// 站序條：從車的位置列到下車站，車的標記畫在兩站之間
import { T } from '../config.js';
import { ringSize, lineLength, mod } from '../engine/place.js';
import { el } from './dom.js';
import { icon } from './icons.js';

const ROLES = { board: ['board', '上車'], to: ['alight', '下車'], end: ['alight', '終點站'] };

/**
 * 要列的站。fromIdx 是車最後經過的站，toIdx 為 null 表示到終點。
 * 站：{kind: 'stop', idx, name, role, d, step}，step 是上車後第幾站（上車前是負的）；循環線的 d 一直往前加。
 * 收合的一段：{kind: 'fold', text, stops, d, endD}
 */
export function stripItems(route, { fromIdx, boardIdx, toIdx }) {
  const { stops, loop } = route;
  const end = toIdx ?? stops.length - 1;
  const ring = loop ? ringSize(route) : stops.length;
  const before = loop ? mod(boardIdx - fromIdx, ring) : Math.max(boardIdx - fromIdx, 0);
  const ride = loop && end <= boardIdx ? end - boardIdx + ring : end - boardIdx;
  const items = [];
  for (let step = -before; step <= ride; step += 1) {
    const idx = mod(boardIdx + step, ring);
    const prev = items.at(-1);
    const gap = prev && stops[idx].d - stops[prev.idx].d;
    const d = prev ? prev.d + (loop ? mod(gap, lineLength(route)) : gap) : stops[idx].d;
    const role = step === 0 ? 'board' : step < ride ? null : toIdx === null ? 'end' : 'to';
    items.push({ kind: 'stop', idx, name: stops[idx].name, role, d, step });
  }
  const between = items.slice(before + 1, -1);
  if (between.length > T.foldStops) {
    items.splice(before + 1, between.length, { kind: 'fold', text: `中間 ${between.length} 站`, stops: between,
      d: between[0].d, endD: between.at(-1).d });
  }
  return items;
}

/** 沿線 d 公尺在第幾列，兩站之間按比例（1.5 是第 1 列和第 2 列的正中間）。lap 是循環線一圈的長度。 */
export function stripPlace(items, d, lap = 0) {
  // 收合時整段都在同一列；打開時那一列只是按鈕，不算位置
  const marks = items.flatMap((item, row) => {
    if (item.kind === 'stop') return [{ row, d: item.d }];
    return item.open ? [] : [{ row, d: item.d }, { row, d: item.endD }];
  });
  const [first] = marks;
  let at = d;
  if (lap) {
    const ahead = mod(d - first.d, lap);
    // 圖示慢慢跟上時，會比開頭那一站稍微後面
    at = ahead > lap - T.jumpM ? first.d : first.d + ahead;
  }
  if (at <= first.d) return first.row;
  const next = marks.findIndex((mark) => mark.d >= at);
  if (next < 0) return marks.at(-1).row + 0.5; // 過了最後一站
  const [a, b] = [marks[next - 1], marks[next]];
  return a.row + (b.row - a.row) * ((at - a.d) / (b.d - a.d));
}

/** 沿線 d 公尺處後方（含）最後一站；還沒到第一站時，循環線是最後一站。 */
export function stopBefore({ stops, loop }, d) {
  const idx = stops.findLastIndex((s) => s.d <= d + T.atStopM);
  return idx < 0 ? (loop ? stops.length - 1 : 0) : idx;
}

function stopRow(item, onStop) {
  const body = [el('span', { class: 'name' }, item.name)];
  if (item.role) {
    const [name, text] = ROLES[item.role];
    body.push(el('span', { class: 'role' }, icon(name), text));
  }
  return el('li', { class: 'stop' }, el('span', { class: 'rail' }), onStop
    ? el('button', { type: 'button', class: 'stop-body', onclick: () => onStop(item.idx) }, ...body)
    : el('div', { class: 'stop-body' }, ...body));
}

export function createStrip(root) {
  const list = el('ol', { class: 'stops' });
  const strip = el('div', { class: 'strip' }, list);
  root.append(strip);
  const button = el('button', { type: 'button', onclick: toggle });
  const foldRow = el('li', { class: 'fold-row' }, el('span', { class: 'rail' }), button);
  const marks = new Map(); // 車牌 → {node, band}
  let made = new Map(); // step → 站的節點
  let shape = ''; // 路線和上下車站，換了就重做節點
  let given = null; // {route, items}
  let rows = [];
  let middles = []; // 每一列的中線
  let buses = [];
  let open = false;
  let onStop = null;

  function toggle() {
    open = !open;
    render();
  }

  function render() {
    if (!given) return;
    rows = given.items.flatMap((item) => (item.kind === 'fold' && open ? [{ ...item, open }, ...item.stops] : [item]));
    const nodes = rows.map((item) => {
      if (item.kind === 'fold') {
        button.textContent = open ? `收起${item.text}` : item.text;
        button.setAttribute('aria-expanded', String(open));
        return foldRow;
      }
      if (!made.has(item.step)) made.set(item.step, stopRow(item, onStop));
      const node = made.get(item.step);
      // 上車站到下車站的線是藍色
      node.dataset.part = item.role ?? (item.step > 0 ? 'ride' : 'before');
      return node;
    });
    // 順序一樣就不搬，搬動有焦點的節點會讓焦點消失
    nodes.forEach((node, i) => { if (list.children[i] !== node) list.insertBefore(node, list.children[i] ?? null); });
    while (list.children.length > nodes.length) list.lastChild.remove();
    measure();
  }

  // 站名長短不同，每一列高度不一定相同
  function measure() {
    middles = [...list.children].map((node) => node.offsetTop + node.offsetHeight / 2);
    draw();
  }

  function yAt(d) {
    const place = stripPlace(rows, d, given.route.loop ? lineLength(given.route) : 0);
    const row = Math.min(Math.floor(place), middles.length - 1);
    // 過了最後一站：畫在它下面一點
    const next = middles[row + 1] ?? middles[row] + list.children[row].offsetHeight;
    return middles[row] + (next - middles[row]) * (place - row);
  }

  function draw() {
    if (!given) return;
    for (const [plate, mark] of marks) {
      if (buses.some((b) => b.plate === plate)) continue;
      mark.node.remove();
      mark.band.remove();
      marks.delete(plate);
    }
    for (const bus of buses) {
      if (!marks.has(bus.plate)) {
        marks.set(bus.plate, { band: el('span', { class: 'strip-band' }), node: el('span', { class: 'strip-bus', 'aria-hidden': 'true' }) });
      }
      const { node, band } = marks.get(bus.plate);
      if (node.textContent !== bus.label) node.textContent = bus.label;
      node.dataset.look = bus.look;
      node.style.top = `${yAt(bus.d)}px`;
      if (!node.isConnected) strip.append(node);
      const wide = (bus.look === 'vague' || bus.look === 'lost') && bus.to > bus.from;
      if (wide) {
        const top = yAt(bus.from);
        band.style.top = `${top}px`;
        band.style.height = `${yAt(bus.to) - top}px`;
        if (!band.isConnected) node.before(band);
      } else band.remove();
    }
  }

  new ResizeObserver(measure).observe(list);

  return {
    set(route, opts) {
      const key = [route.id, route.subUid, route.dir, opts.boardIdx, opts.toIdx].join('|');
      if (key !== shape) {
        made = new Map();
        open = false;
      }
      shape = key;
      given = { route, items: stripItems(route, opts) };
      render();
    },
    setBuses(next) {
      buses = next;
      draw();
    },
    onStop(fn) {
      onStop = fn;
      made = new Map();
      render();
    },
  };
}
