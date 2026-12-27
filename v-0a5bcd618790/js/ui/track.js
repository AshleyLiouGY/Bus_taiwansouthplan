// 「追蹤一班車」畫面：讀路線檔、定時查詢，把 follower 的結果交給文字、地圖和站序條。
// 跟哪一輛、什麼狀態都由 follower 決定，這裡沒有公車的規則
import { T, POLL, WALK, MAP } from '../config.js';
import { makeLine, dist } from '../geo/line.js';
import { browserTimer } from '../timer.js';
import { createFollower } from '../engine/follower.js';
import { arriveAt } from '../engine/arrive.js';
import { createPoller } from '../live/poller.js';
import { replaySource, replayVisibility, playLater } from '../live/source.js';
import { createKept, recall } from '../live/kept.js';
import { keyRefused } from '../live/refused.js';
import { bySubRoutes, byStopsAndSubRoutes } from '../tdx/client.js';
import { createRouteFiles } from './route-files.js';
import { el, header, setText } from './dom.js';
import { clockTime, withWait, walkText } from './format.js';
import { parseHash, trackHash } from './router.js';
import { stopPoint } from './map-lines.js';
import { createBanner } from './banner.js';
import { createMapArea, createAim } from './map-area.js';
import { createStrip, stopBefore } from './strip.js';
import { createMotion } from './motion.js';
import { createTrackView } from './track-view.js';
import { trackWords, restWords, shownSec } from './track-text.js';
import { busesFor, frozen } from './buses.js';
import { createRecording } from './recording.js';
import { nextLegBlock } from './next-leg.js';

const FIELD = { A1: 'pos', A2: 'evts', N1: 'ests' };

function targetsOf({ src, subUid }, stop) {
  const [subs, stops] = [[subUid], [stop.uid]];
  return [
    { kind: 'A2', src, subs, stops: null, filter: bySubRoutes(subs) },
    { kind: 'A1', src, subs, stops: null, filter: bySubRoutes(subs) },
    { kind: 'N1', src, subs, stops, filter: byStopsAndSubRoutes(stops, subs) },
  ];
}

// 上車站後面還有站，下車站在它之後（循環線可以繞過頭尾）
function validStops(count, loop, { fromIdx, toIdx }) {
  const to = toIdx ?? count - 1;
  return fromIdx < count && to < count && (loop ? to !== fromIdx : to > fromIdx);
}

// 從「我的位置」的列表來的，才標出人在哪裡。回傳我的位置是哪一端：'from'、'to'，沒有是 null
function myEnd(back) {
  const at = back ? parseHash(back.href) : null;
  if (at?.screen !== 'go') return null;
  return ['from', 'to'].find((end) => at.params[end].kind === 'me') ?? null;
}

// 地圖上的「你」和走到上車站還要多久。只用手上 5 分鐘內的位置：沒有就什麼都不做，不另外問，也不寫到別處
function followMe(where, stop, area, status, starting) {
  const known = where.last();
  if (!known || where.refused()) return null;
  let shown = false;
  let here = false; // 到站邊了：要走遠一點才再寫，字才不會一下有一下沒有
  let at = null; // 畫面上的位置
  let busSec = null; // 畫面上說車幾秒後到上車站；沒說是 null
  // 位置太不準，或離得太遠不像是走過去的，不寫走幾分
  function walkLine({ lat, lon, accuracyM }) {
    if (accuracyM > WALK.vagueM) return '';
    const m = dist([lat, lon], stop);
    if (m < WALK.hereM) here = true;
    else if (m > WALK.leftM) here = false;
    if (here || m > MAP.meM) return '';
    // 和列表的「走過去趕不上這班」用同一個比法。目的地是我的位置時，列表是從選的起點算的，這裡不說
    const late = starting && arriveAt({ now: 0, busInSec: busSec, walkFrom: m, walkTo: 0, rideSec: null }).missed;
    return `${walkText(m)}到這一站${late ? '，趕不上這班' : ''}`;
  }
  const write = () => status.walk(at ? walkLine(at) : '');
  function show(spot) {
    at = spot;
    shown = spot !== null;
    area.setMe(spot);
    write();
  }
  show(known);
  // 被拒絕了：馬上拿掉
  const unfollow = where.follow((spot, usable) => { if (usable) show(spot); }, (state) => { if (state?.refused) show(null); });
  return {
    bus(sec) {
      busSec = sec;
      write();
    },
    // 很久沒有新的位置：人可能早就走開了
    expire() { if (shown && !where.last()) show(null); },
    stop: unfollow,
  };
}

export function mount(root, params, ctx) {
  const { routeId, fromIdx, toIdx, replay } = params;
  const goHome = () => { ctx.redirect('#/'); return () => {}; };
  const entry = ctx.index.routes.find((r) => r.id === routeId);
  // 重播的路線在重播檔裡，讀到才知道對不對
  if (!replay && !(entry && validStops(entry.g.length, entry.loop, params))) return goHome();

  // 點的那一列寫的車和換車的說明；從別的畫面回來也一樣。重新整理就沒有了，跟下一班
  const address = trackHash(routeId, fromIdx, toIdx);
  const picked = ctx.picks.get(address);
  const plate = picked?.plate ?? null;
  const mine = myEnd(picked?.back);
  const change = picked?.change ?? null;
  // 去看下一段的車：回來時跟現在這輛，那邊的左上角也回得來
  const leaveFor = (list, following) => {
    ctx.picks.set(address, { ...picked, plate: following });
    ctx.wayBack.set(list, { href: address, text: '回第一段的車' });
  };

  const top = header('公車', picked?.back);
  const body = el('div');
  root.append(top, body);
  let close = null;

  function follow(file) {
    const route = replay ? file.route : file;
    if (replay && !(route.id === routeId && validStops(route.stops.length, route.loop, params))) {
      goHome();
      return;
    }
    const [board, to] = [route.stops[fromIdx].name, route.stops[toIdx ?? route.stops.length - 1].name];
    setText(top.querySelector('h1'), replay ? `重播：${file.name}` : toIdx === null ? `${board} 往 ${route.to}` : `${board} 到 ${to}`);
    const source = replay ? replaySource(file, { now: ctx.clock.now }) : null;
    body.replaceChildren();
    // 重播的回答自己留著，不和真的混在一起；跟哪一輛照檔案寫的
    close = watch(body, { route, boardIdx: fromIdx, toIdx, plate: source ? file.plate ?? plate : plate, mine, change, leaveFor }, source
      ? { ...ctx, source, clock: source, client: null, kept: createKept(),
        visibility: replayVisibility(file.hidden ?? [], ctx.visibility, { now: source.now, timer: ctx.timer ?? browserTimer }) } : ctx);
  }

  const files = createRouteFiles({ count: 1,
    load: () => (replay ? ctx.loadReplay(replay) : ctx.catalog.route(routeId)),
    onChange: () => (files.failed(0) ? showFailed() : follow(files.get(0))) });
  const showReading = () => body.replaceChildren(el('p', { class: 'message' }, '讀取中'));
  const showFailed = () => body.replaceChildren(el('p', { class: 'message' }, '路線資料載入失敗'),
    el('button', { type: 'button', class: 'primary', onclick: () => { showReading(); files.retry(); } }, '重新載入'));
  showReading();
  files.start();

  return () => {
    files.close();
    close?.();
  };
}

// 開始追蹤，回傳結束的函式。ctx.client 為 null 時（重播）不需要金鑰
function watch(root, { route, boardIdx, toIdx, plate, mine, change, leaveFor }, ctx) {
  const { client, clock, visibility, timer = browserTimer } = ctx;
  const follower = createFollower({ route, boardIdx, plate });
  const answers = new Map(); // 查詢種類 → 收到的時間
  const errors = new Map(); // 查詢種類 → 最近一次的錯誤
  let halted = client !== null && !client.hasKey();
  if (halted) errors.set('key', { code: 'nokey' });
  let view = null;
  let wantedEst = false;
  let resting = false; // 剛回到畫面，等下一次回答再決定
  let seenAt = null; // 畫面上的狀態是什麼時候的
  let words = null; // 那時候的文字
  let drawn = []; // 畫面上的車
  let firstStop = null; // 站序條從哪一站列起
  let ticking = null;

  // 「再試一次」：從停下的地方重新開始查
  const banner = createBanner({ retry: () => {
    halted = false;
    errors.clear();
    poller?.start({ far: POLL.far, near: POLL.near }, targets);
    update({});
  } });
  const area = createMapArea(ctx.map);
  const status = createTrackView(route, boardIdx);
  const nextLeg = change && nextLegBlock(change, { stop: route.stops[toIdx].name, onOpen: () => leaveFor(change.href, view.plate) });
  const stripBox = el('div');
  // 重播不能再錄
  const recording = client && createRecording({ route, boardIdx, toIdx, asked: plate, clock, timer, visibility, save: ctx.saveFile });
  root.append(banner.root, area.root, status.root, ...(nextLeg ? [nextLeg] : []), stripBox, status.updated,
    ...(recording ? [recording.root] : []), status.live);
  const strip = createStrip(stripBox);
  const aim = createAim(area, boardIdx);
  const me = mine ? followMe(ctx.where, stopPoint(route.stops[boardIdx], makeLine(route.line)), area, status, mine === 'from') : null;

  const showRoute = (oppositeStop) => area.setRoute(route, { boardIdx, toIdx, oppositeStop });
  showRoute(null);
  // 對面的站牌只是幫忙認方向，讀不到就不畫
  let closed = false;
  ctx.catalog.oppositeStop(route.id, boardIdx).then((stop) => { if (stop && !closed) showRoute(stop); }, () => {});

  // 地圖和站序條用同一份資料
  function draw(buses) {
    drawn = buses;
    area.setBuses(buses);
    // 從車最後經過的站列起；沒有車、或車已經離站時從上車站列起
    const [bus] = buses;
    const first = bus && bus.look !== 'gone' ? stopBefore(route, Math.min(bus.d, bus.from)) : boardIdx;
    if (first !== firstStop) strip.set(route, { fromIdx: first, boardIdx, toIdx });
    firstStop = first;
    strip.setBuses(buses);
  }
  const motion = createMotion({ targets: () => busesFor(view, route, clock.now()), draw, frames: ctx.frames });

  // 位置和進離站的資料時間；還沒有時用預估的
  function dataAt() {
    const times = ['A2', 'A1'].filter((kind) => answers.has(kind)).map((kind) => answers.get(kind));
    return times.length ? Math.min(...times) : answers.get('N1') ?? null;
  }
  function answerState() {
    if (answers.has('N1')) return 'ok';
    if (!halted && !errors.has('N1')) return 'waiting';
    return answers.size ? 'noEst' : 'blocked';
  }

  function update(answer, now = clock.now()) {
    view = follower.update({ ...answer, now });
    // 先查預估再換模式，換模式時才不會把它排到後面
    if (view.wantsEst && !wantedEst) poller?.requestNow('N1');
    wantedEst = view.wantsEst;
    poller?.setMode(view.mode);
    // 這個模式不查預估：之前查不到的說明不必一直掛著
    if (!POLL[view.mode].N1) errors.delete('N1');
    seenAt = now;
    const [bus = null] = busesFor(view, route, now);
    words = withWait(trackWords(view, { route, bus, now, answer: answerState() }), client, [`N1|${route.src}`]);
    status.render(words);
    me?.bus(shownSec(view, now));
    recording?.note(words, view.plate);
    banner.show([...errors.values()], dataAt());
    setText(status.updated, answers.size ? `更新於 ${clockTime(dataAt())}` : '');
    motion.refresh();
    aim(view);
  }

  // 剛回到畫面、還沒有新的回答：不能把那時候的狀態當成現在的，也不讓車不見
  function rest() {
    if (!answers.size) return; // 還在等第一次回答
    const old = clock.now() - seenAt > T.staleSec * 1000;
    const held = restWords(words, { at: seenAt, old, last: view.last });
    status.render(held);
    recording?.note(held, view.plate);
    if (old) {
      draw(frozen(drawn));
      me?.bus(null);
    }
  }

  function onData({ kind, target, records, raw, now }) {
    resting = false;
    recording?.answer(kind, raw);
    answers.set(kind, now);
    ctx.kept.add({ ...target, records, at: now });
    errors.delete(kind);
    update({ [FIELD[kind]]: records }, now);
  }
  function onError({ kind, error }) {
    resting = false;
    errors.set(kind, error);
    if (keyRefused(error, client)) halted = true;
    update({});
  }

  function tick() {
    ticking = timer.set(tick, POLL.tickSec * 1000);
    if (visibility.hidden()) return;
    me?.expire();
    if (resting) rest();
    else update({});
  }

  const unwatch = visibility.onChange(() => {
    if (visibility.hidden()) {
      motion.stop();
      // 不會再有回答時，回來就直接照時間更新
      resting = !halted;
    } else if (resting) {
      // 到站紀錄還在查詢間隔內：不會有查詢，直接照時間接著走
      if (answers.has('A2') && clock.now() - answers.get('A2') < POLL[view.mode].A2 * 1000) {
        resting = false;
        update({});
      } else rest();
    }
  });

  const targets = targetsOf(route, route.stops[boardIdx]);
  // 重播錄下的檔：那時已經收到的和之後才收到的
  const taped = ctx.source.answers;
  const known = taped?.filter((a) => a.at <= clock.now());
  // 剛才在列表或這裡查到的先用上：依收到的先後，各用自己的時間。查詢照常從頭開始
  for (const { target: { kind }, records, at } of known ?? recall(ctx.kept, targets, clock.now())) {
    answers.set(kind, at);
    recording?.recall(kind, records, at);
    follower.update({ [FIELD[kind]]: records, now: at });
  }

  let poller = null;
  let stopTape = null;
  update({});
  ticking = timer.set(tick, POLL.tickSec * 1000);
  if (taped) {
    // 錄下的回答到了它的時間才交出去，不另外查
    stopTape = playLater(taped.slice(known.length), { now: clock.now, timer, give: ({ target: { kind }, records, at }) => (
      onData({ kind, target: targets.find((t) => t.kind === kind), records, now: at })) });
  } else if (!halted) {
    poller = createPoller({ source: ctx.source, clock, visibility, timer: ctx.timer, onData, onError });
    poller.start({ far: POLL.far, near: POLL.near }, targets);
  }

  return () => {
    closed = true;
    unwatch?.();
    timer.clear(ticking);
    stopTape?.();
    me?.stop();
    recording?.stop();
    poller?.stop();
    motion.stop();
    area.destroy();
  };
}
