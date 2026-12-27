// 地圖區：地圖載入前先記著要畫什麼，載不到時寫出來，使用者動過地圖就不自動移動
import { el, setText } from './dom.js';
import { loadLeaflet } from './leaflet.js';
import { createMap } from './map.js';

const wayBack = (hasBus) => (hasBus ? '回到公車' : '回到上車站');

/** onBus(plate)：點了哪一輛車，不給就不能點。backText(hasBus)：使用者動過地圖後，按鈕寫會回到哪裡。 */
export function createMapArea({ load = loadLeaflet, create = createMap, onBus = null, backText = wayBack } = {}) {
  const box = el('div', { class: 'map', role: 'region', 'aria-label': '地圖' });
  const text = el('p');
  const again = el('button', { type: 'button', onclick: () => (map ? map.reloadTiles() : start()) }, '重新載入地圖');
  const note = el('div', { class: 'map-note' }, text, again);
  const caption = el('p', { class: 'map-caption', hidden: true }, '路線為示意');
  const back = el('button', { type: 'button', class: 'map-back', hidden: true, onclick: giveBack });
  const root = el('div', { class: 'map-area' }, box, caption, note, back);
  let map = null;
  let closed = false;
  let route = null; // setRoute 的參數
  let buses = [];
  let me = null; // 使用者的位置
  let aim = null; // 最近一次要看的地方
  let taken = false; // 使用者正在自己看地圖

  function say(message, failed = false) {
    setText(text, message);
    again.hidden = !failed;
    note.hidden = !message;
  }

  async function start() {
    say('地圖讀取中');
    try {
      const L = await load();
      if (closed) return;
      map = create(box, { L, onBus, onTiles: (ok) => say(ok ? '' : '地圖沒有載入', !ok) });
    } catch {
      if (!closed) say('地圖沒有載入', true);
      return;
    }
    say('');
    map.onUserMove(() => {
      taken = true;
      showBack();
    });
    // 位置要在路線之前：第一次看的範圍會用到
    if (me) map.setMe(me);
    if (route) map.setRoute(...route);
    map.setBuses(buses);
    aim?.();
  }

  // asked：使用者自己點的，動過地圖也照做
  function look(move, asked = false) {
    aim = move;
    if (asked) taken = false;
    showBack();
    if (map && !taken) aim();
  }

  function showBack() {
    setText(back, backText(buses.length > 0));
    back.hidden = !taken;
  }

  function giveBack() {
    taken = false;
    showBack();
    aim?.();
  }

  start();

  return {
    root,
    setRoute(...args) {
      route = args;
      caption.hidden = args[0].shape !== 'stops';
      map?.setRoute(...args);
    },
    setMe(spot) {
      me = spot;
      map?.setMe(spot);
    },
    setBuses(list) {
      buses = list;
      map?.setBuses(list);
      if (taken) showBack();
    },
    follow: (plate, { asked = false } = {}) => look(() => map.follow(plate), asked),
    focusStop: (idx) => look(() => map.focusStop(idx)),
    destroy() {
      closed = true;
      map?.destroy();
    },
  };
}

// 快到站時才看站牌；到了之後、訊號斷了也留在站牌
const AT_STOP = ['approaching', 'dwelling', 'arrived', 'maybeGone', 'stale', 'noSignal'];

/** 決定地圖看哪裡：平常跟著車，即將進站時放大到上車站，每輛車（每一圈）只放大一次。 */
export function createAim(area, boardIdx) {
  let plate; // 還沒看過任何狀態時是 undefined
  let zoomed = false;
  let atStop = false;
  return (view) => {
    const { code } = view.status;
    if (view.plate !== plate) {
      plate = view.plate;
      zoomed = false;
      atStop = false;
      area.follow(plate);
    }
    // 只是改報另一個方向（turned）：不知道走了沒有，地圖不動
    const { turned } = view.status;
    if (code === 'departed' && !turned) zoomed = false;
    if (code === 'approaching' && !zoomed) {
      zoomed = true;
      atStop = true;
      area.focusStop(boardIdx);
    } else if (atStop && !turned && !AT_STOP.includes(code)) {
      atStop = false;
      area.follow(plate);
    }
  };
}
