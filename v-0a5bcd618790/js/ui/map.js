// 用 Leaflet 畫一條路線和上面的車。距離都是沿線公尺
import { MAP, TILES } from '../config.js';
import { makeLine, pointAt, dist } from '../geo/line.js';
import { el } from './dom.js';
import { icon } from './icons.js';
import { groupMarks } from './map-groups.js';
import { stretch, comingFrom, labelSides, stopPoint } from './map-lines.js';

const ON_TOP = 1000; // 車畫在站牌的上面

// 圓形圖示裡放得下的字；放不下就畫公車。中文字比數字寬
const fits = (label) => [...label].reduce((sum, c) => sum + (c > '\u2E80' ? 1.7 : 1), 0) <= 5;

// 大小由樣式決定，錨點在正中間
const pinIcon = (L, html, className) => L.divIcon({ html, className: `map-pin ${className}`, iconSize: [0, 0] });

/** onBus(plate)：有給的時候，車的圖示可以點。 */
export function createMap(box, { L = window.L, onTiles = () => {}, onBus = null } = {}) {
  const map = L.map(box, { zoomControl: false, maxZoom: MAP.maxZoom });
  L.control.zoom({ zoomInTitle: '放大', zoomOutTitle: '縮小' }).addTo(map);
  map.attributionControl.setPrefix('Leaflet');
  // 由下往上：路線、車的範圍和要走的路、站的圓點（Leaflet 的線預設在 400）
  map.createPane('road').style.zIndex = 380;
  // 「你」：誤差圈和點都在站的圓點、車和站牌的下面
  map.createPane('near').style.zIndex = 385;
  map.createPane('me').style.zIndex = 395;
  map.createPane('ahead').style.zIndex = 390;
  const fixed = L.layerGroup().addTo(map); // 路線和站牌
  const marks = new Map(); // 車牌 → 一個圖示，疊在一起的車共用一個
  let groups = []; // 現在哪些車合併在一起
  let shown = null; // {route, line, boardIdx, toIdx, heading, side}
  let pad = MAP.pad; // 四邊要留的像素
  let buses = [];
  let me = null; // 使用者的位置 {lat, lon, accuracyM}
  let meDot = null;
  let meNode = null;
  let meRing = null;
  let seen = null; // 上次跟車時連人一起看的話，只看車和站可以放到幾級
  let following = null; // 跟著的車牌
  let placed = false; // 已經帶到那輛車
  let focused = null; // 正在放大到哪一站
  let own = false; // 正在由程式移動
  let onMove = () => {};

  map.on('movestart zoomstart', () => {
    if (own) return;
    // 使用者自己在看：不再跟車，也不再放大，等到再叫一次 follow 或 focusStop
    following = null;
    focused = null;
    onMove();
  });
  map.on('zoomend', () => {
    box.classList.toggle('map-close', map.getZoom() >= MAP.poleZoom);
    // 畫面上的距離變了：重新決定哪些車合併
    groups = [];
    if (shown) drawBuses();
  });

  const padStart = () => L.point(pad.left, pad.top);
  const padEnd = () => L.point(pad.right, pad.bottom);
  // 這些點都看得到的最大層級
  const bestZoom = (points, most = MAP.stopZoom) => Math.min(map.getBoundsZoom(L.latLngBounds(points), false, padStart().add(padEnd())), most);
  // 程式移動都不用動畫，才分得出是不是使用者在動
  function fit(points, most = MAP.stopZoom) {
    own = true;
    map.fitBounds(L.latLngBounds(points), { paddingTopLeft: padStart(), paddingBottomRight: padEnd(), maxZoom: most, animate: false });
    own = false;
  }

  // ---- 圖磚：這一輪一張都沒拿到，才算沒有載入 ----
  const tiles = L.tileLayer(TILES.url, { attribution: TILES.attribution, maxZoom: MAP.maxZoom });
  let got = 0;
  let missed = 0;
  tiles.on('loading', () => { got = missed = 0; });
  tiles.on('tileload', () => { if (!got) onTiles(true); got += 1; });
  tiles.on('tileerror', () => { missed += 1; });
  tiles.on('load', () => { if (missed && !got) onTiles(false); });

  // ---- 路線 ----
  const polyline = (points, className, weight, pane = 'road') => L.polyline(points, { className, weight, pane, interactive: false });
  const pin = (at, html, className, zIndexOffset, interactive = false) => L.marker(at,
    { icon: pinIcon(L, html, className), interactive, keyboard: false, zIndexOffset });
  const pole = (text, side) => el('span', { class: 'map-pole', 'data-side': side }, el('span', { class: 'map-dot' }),
    el('span', { class: 'map-label' }, text));

  function drawRoute(oppositeStop) {
    const { route, line, boardIdx, toIdx, heading, side } = shown;
    fixed.clearLayers();
    polyline(line.pts, 'map-road', 5).addTo(fixed);
    const last = route.stops.length - 1;
    if (boardIdx !== null) {
      polyline(stretch(route, line, route.stops[boardIdx].d, route.stops[toIdx ?? last].d), 'map-ride', 6).addTo(fixed);
    }
    for (const stop of route.stops) {
      L.circleMarker(stopPoint(stop, line), { radius: 4, className: 'map-stop', interactive: false }).addTo(fixed);
    }
    if (boardIdx === null) return;
    const { across } = route.stops[boardIdx];
    const board = stopPoint(route.stops[boardIdx], line);
    // 位置可疑的站牌，或和上車站牌幾乎同一點的，不能說哪一支在對面
    if (oppositeStop && !across && !oppositeStop.across && dist(board, stopPoint(oppositeStop, line)) > MAP.samePoleM) {
      pin(stopPoint(oppositeStop, line), pole('對面往反方向', side.opposite), 'map-opposite', -200).addTo(fixed);
    }
    const end = route.stops[toIdx ?? last];
    if (end !== route.stops[boardIdx]) {
      pin(stopPoint(end, line), pole(`${toIdx === null ? '終點站' : '下車'} ${end.name}`, side.to), 'map-to', 100).addTo(fixed);
    }
    if (heading !== null) {
      const arrow = el('span', { class: 'map-arrow' });
      arrow.style.transform = `rotate(${heading}deg)`;
      pin(board, arrow, 'map-coming', 150).addTo(fixed);
    }
    pin(board, pole(across ? '站牌（可能在對面）' : '在這一側上車', side.board), 'map-board', 200).addTo(fixed);
  }

  // ---- 車 ----
  const point = (d) => {
    const { lat, lon } = pointAt(shown.line, d);
    return L.latLng(lat, lon);
  };

  function makeMark(bus) {
    const nub = el('span', { class: 'map-nub' });
    const face = el('span', { class: 'map-face' });
    // 圖示比手指小，外面多一圈透明的
    const node = el('span', { class: 'map-bus' }, nub, face, onBus && el('span', { class: 'map-tap' }));
    const marker = pin(point(bus.d), node, 'map-bus-pin', ON_TOP, Boolean(onBus)).addTo(map);
    if (onBus) marker.on('click', () => onBus(bus.plate));
    return { node, nub, face, label: null, chosen: false, lines: '', marker,
      band: polyline([], 'map-band', 26, 'ahead').addTo(map), wait: polyline([], 'map-wait', 6, 'ahead').addTo(map) };
  }

  // 合併、分開時字會變；選的那輛畫在最上面
  function dress(mark, { label, chosen = false }) {
    if (mark.label !== label) mark.face.replaceChildren(fits(label) ? label : icon('moving'));
    mark.label = label;
    if (mark.chosen === chosen) return;
    mark.chosen = chosen;
    mark.node.classList.toggle('map-chosen', chosen);
    mark.marker.setZIndexOffset(chosen ? 2 * ON_TOP : ON_TOP);
  }

  // 線不必每一格重畫，走了一段再畫。group 是一個圖示裡的車
  function drawLines(mark, group) {
    const { route, line, boardIdx } = shown;
    const round = (d) => Math.round(d / MAP.redrawM);
    // 合併的車各有各的範圍，中間可能是整條路線
    const wide = group.buses.filter(({ look, from, to }) => (look === 'vague' || look === 'lost') && to > from);
    const key = [group.look, round(group.d), ...wide.map(({ from, to }) => `${round(from)}-${round(to)}`)].join('|');
    if (key === mark.lines) return;
    mark.lines = key;
    mark.band.setLatLngs(wide.flatMap(({ from, to }) => stretch(route, line, from, to)));
    mark.wait.setLatLngs(boardIdx === null || group.look === 'gone' ? [] : stretch(route, line, group.d, route.stops[boardIdx].d));
  }

  function removeMark(plate) {
    const { marker, band, wait } = marks.get(plate);
    [marker, band, wait].forEach((layer) => layer.remove());
    marks.delete(plate);
  }

  function drawBuses() {
    groups = groupMarks(buses, (bus) => map.project(point(bus.d)), groups);
    for (const plate of [...marks.keys()]) if (!groups.some((group) => group.plate === plate)) removeMark(plate);
    for (const group of groups) {
      if (!marks.has(group.plate)) marks.set(group.plate, makeMark(group));
      const mark = marks.get(group.plate);
      mark.marker.setLatLng(point(group.d));
      mark.node.dataset.look = group.look;
      dress(mark, group);
      const { heading } = pointAt(shown.line, group.d);
      mark.nub.hidden = heading === null;
      mark.nub.style.transform = `rotate(${heading}deg)`;
      drawLines(mark, group);
    }
  }

  // ---- 看哪裡 ----
  const poleAt = (idx) => stopPoint(shown.route.stops[idx], shown.line);
  const boardPoint = () => (shown.boardIdx === null ? [] : [poleAt(shown.boardIdx)]);

  // ---- 我的位置 ----
  function drawMe() {
    if (!me) {
      meDot?.remove();
      meRing?.remove();
      meDot = meRing = null;
      return;
    }
    const at = [me.lat, me.lon];
    if (meDot) meDot.setLatLng(at);
    else {
      meNode = el('span', { class: 'map-me', role: 'img', 'aria-label': '你的位置' },
        el('span', { class: 'map-dot' }), el('span', { class: 'map-label' }, '你'));
      meDot = L.marker(at, { icon: pinIcon(L, meNode, 'map-me-pin'), pane: 'me', interactive: false, keyboard: false }).addTo(map);
    }
    // 字放在離上車站遠的那一邊，才不會被站牌的字蓋住
    meNode.dataset.side = shown && shown.boardIdx !== null && me.lat < poleAt(shown.boardIdx)[0] ? 'down' : 'up';
    // 很準的時候圈比點還小，不畫
    if (me.accuracyM <= MAP.meRingM) {
      meRing?.remove();
      meRing = null;
    } else if (meRing) {
      meRing.setLatLng(at);
      meRing.setRadius(me.accuracyM);
    } else meRing = L.circle(at, { radius: me.accuracyM, className: 'map-me-ring', pane: 'near', interactive: false }).addTo(map);
  }
  // 自動看的範圍裡要一起放進來的「你」，用最新的位置。離上車站太遠就不放，不然地圖會縮得看不清楚車
  function withMe() {
    const near = me && shown.boardIdx !== null && dist([me.lat, me.lon], poleAt(shown.boardIdx)) <= MAP.meM;
    return near ? [[me.lat, me.lon]] : [];
  }

  // 上車站到下車站；沒有上車站時是整條路線
  function showRide() {
    const { route, line, boardIdx, toIdx } = shown;
    if (boardIdx === null) return fit(line.pts);
    const ride = stretch(route, line, route.stops[boardIdx].d, route.stops[toIdx ?? route.stops.length - 1].d).flat();
    return fit([...boardPoint(), ...ride, ...withMe()]);
  }

  // 車和上車站都要看得到；車開近了就放大
  function keepInView() {
    const bus = buses.find((b) => b.plate === following);
    if (!bus) return;
    const points = [point(bus.d), ...boardPoint()];
    const most = shown.boardIdx === null ? MAP.busZoom : MAP.stopZoom;
    const at = map.latLngToContainerPoint(points[0]);
    const { x, y } = map.getSize();
    const visible = at.x > pad.left * MAP.edge && at.y > pad.top * MAP.edge
      && at.x < x - pad.right * MAP.edge && at.y < y - pad.bottom * MAP.edge;
    // 重新看只由車決定：人走動不會移動地圖。連人一起看時地圖比較小，所以和上次只看車和站的層級比
    const reach = bestZoom(points, most);
    if (placed && visible && reach <= (seen ?? map.getZoom())) return;
    placed = true;
    const mine = withMe();
    seen = mine.length ? reach : null;
    fit([...points, ...mine], most);
  }

  // 放大到站牌。放到最大會看不到車的話，先放到兩個都看得到，車開近了再放大；放到最大之後就不再動
  function closeIn(now) {
    const points = [poleAt(focused), ...buses.slice(0, 1).map((b) => point(b.d))];
    const zoom = bestZoom(points);
    if (now || zoom > map.getZoom()) fit(points);
    if (zoom >= MAP.stopZoom) focused = null;
  }

  return {
    setRoute(route, { boardIdx = null, toIdx = null, oppositeStop = null } = {}) {
      const first = !shown;
      const line = makeLine(route.line);
      const heading = boardIdx === null ? null : comingFrom(route, line, boardIdx);
      const side = labelSides(heading);
      shown = { route, line, boardIdx, toIdx, heading, side };
      const room = route.stops[boardIdx]?.across ? MAP.acrossRoom : MAP;
      if (boardIdx === null) pad = MAP.routePad;
      else pad = room.side[side.board] ? { ...room.pad, [side.board]: room.side[side.board] } : room.pad;
      if (me) drawMe();
      if (first) {
        showRide();
        tiles.addTo(map);
      }
      drawRoute(oppositeStop);
      marks.forEach((mark) => { mark.lines = ''; });
      groups = [];
      drawBuses();
    },
    setBuses(list) {
      buses = list;
      if (!shown) return;
      drawBuses();
      if (focused !== null) closeIn(false);
      else if (following !== null) keepInView();
    },
    // 只移動點和圈，不移動地圖
    setMe(spot) {
      me = spot;
      drawMe();
    },
    focusStop(idx) {
      following = null;
      focused = idx;
      closeIn(true);
    },
    follow(plate) {
      following = plate;
      focused = null;
      placed = false;
      if (buses.some((b) => b.plate === plate)) keepInView();
      else showRide();
    },
    onUserMove(fn) { onMove = fn; },
    reloadTiles: () => tiles.redraw(),
    destroy: () => map.remove(),
  };
}
