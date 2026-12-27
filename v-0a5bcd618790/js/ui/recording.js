// 追蹤畫面的「錄下這班車」：收原始回答和畫面上的字，停止時存成可以重播的 JSON 檔。
// 檔案只放這裡列出的欄位，拿不到金鑰、查詢網址或錯誤訊息
import { RECORD } from '../config.js';
import { browserTimer } from '../timer.js';
import { recorder } from '../live/source.js';
import { el, setText } from './dom.js';
import { routeName, clockSec, dateTime } from './format.js';

const START = '錄下這班車';
const STOP = '停止並存檔';
const HINT = '檔案裡有路線、站牌和時間，沒有金鑰';
const FAILED = '存檔失敗';
const LOST = `${FAILED}，這次錄的沒有存下來。請確認瀏覽器允許下載檔案，再重新錄一次`;

// 網址晚一點才收回：有些手機按下去之後才去讀內容
export function download(name, text, timer = browserTimer) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  el('a', { href: url, download: name }).click();
  timer.set(() => URL.revokeObjectURL(url), RECORD.revokeMs);
}

// 追蹤畫面已經關掉，話寫在整頁最上面，換畫面也還在
function notice(text) {
  const box = el('div', { class: 'banner save-failed', role: 'alert' }, el('p', {}, text),
    el('button', { type: 'button', onclick: () => box.remove() }, '知道了'));
  document.body.prepend(box);
}

export function createRecording({ route, boardIdx, toIdx, asked, clock, timer, visibility, save = download }) {
  // 錄的時候一律記手機自己的時間，存檔時才扣掉那時知道的誤差：
  // 時鐘是收到回答才校正的，邊錄邊扣會前後不一
  const off = () => clock.offByMs?.() ?? 0;
  const phone = () => clock.now() + off();
  const latest = new Map(); // 查詢種類 → 最後一次的原始回答和時間
  const recalled = new Map(); // 查詢種類 → 打開畫面時從別處拿到的紀錄和時間
  let seen = { words: null, plate: null }; // 畫面上現在的字
  let run = null; // 一次錄製
  let toggledAt = -Infinity;

  const toggle = el('button', { type: 'button', onclick: press }, START);
  const time = el('span', { class: 'record-time', hidden: true });
  const marks = el('div', { class: 'actions record-marks', hidden: true },
    el('button', { type: 'button', onclick: () => mark('arrive', '到站') }, '車到站了'),
    el('button', { type: 'button', onclick: () => mark('depart', '離站') }, '車離站了'));
  const said = el('p', { class: 'record-said', 'aria-live': 'polite' });
  const hint = el('p', { class: 'hint' }, HINT);
  const root = el('section', { class: 'record' }, el('div', { class: 'record-row' }, toggle, time), marks, said, hint);

  const over = () => phone() - run.startedAt >= RECORD.maxMin * 60_000;
  const timeUp = `錄滿 ${RECORD.maxMin} 分鐘，`;

  function paint() {
    setText(toggle, run ? STOP : START);
    setText(time, run ? `錄製中，已 ${Math.max(Math.floor((phone() - run.startedAt) / 60_000), 0)} 分鐘` : '');
    marks.hidden = !run;
    setText(hint, run ? `${HINT}。離開這個畫面前，請先按「${STOP}」` : HINT);
  }

  // 狀態、車牌或上一班變了才記
  function show() {
    const { words, plate } = seen;
    const key = JSON.stringify([words.topic, plate, words.last]);
    if (key === run.key) return;
    run.key = key;
    run.shown.push({ t: phone(), plate, main: words.main, sub: words.sub, last: words.last });
  }

  // 畫面隱藏的時段
  function hiding() {
    // 這一次通知裡可能剛存完檔
    if (!run) return;
    const open = run.hidden.at(-1);
    if (!visibility.hidden()) {
      if (open?.to === null) open.to = phone();
    } else if (!open || open.to !== null) run.hidden.push({ from: phone(), to: null });
  }

  function start() {
    run = { tape: recorder({ route, boardIdx, toIdx }), startedAt: phone(), plate: seen.plate ?? asked,
      // 還沒有原始回答的種類，畫面上用的是別處查到的
      known: [...recalled].filter(([kind]) => !latest.has(kind)).map(([kind, answer]) => ({ kind, ...answer })),
      shown: [], marks: [], hidden: [], answered: latest.size > 0, failed: false, told: false, key: null };
    for (const [kind, { raw, t }] of latest) run.tape.add(kind, raw, t);
    run.timer = timer.set(expire, RECORD.maxMin * 60_000);
    run.unwatch = visibility.onChange(hiding);
    said.textContent = '';
    show();
    paint();
  }

  function end() {
    timer.clear(run.timer);
    run.unwatch?.();
    run = null;
    paint();
  }

  function write() {
    const fix = off();
    const real = (item) => ({ ...item, t: item.t - fix });
    const tape = run.tape.result();
    const startedAt = run.startedAt - fix;
    const at = dateTime(startedAt);
    const slug = routeName(route).replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
    const file = `bus-${slug}-${at.slice(0, 10).replaceAll('-', '')}-${clockSec(startedAt).replaceAll(':', '')}.json`;
    save(file, JSON.stringify({ name: `${routeName(route)} ${route.stops[boardIdx].name} ${at}`, synthetic: false,
      plate: run.plate, ...tape, frames: tape.frames.map(real),
      known: run.known.map((answer) => ({ ...answer, at: answer.at - fix })),
      shown: run.shown.map(real), marks: run.marks.map(real),
      // 結束時還隱藏著的，收在現在
      hidden: run.hidden.map(({ from, to }) => ({ from: from - fix, to: (to ?? phone()) - fix })) }));
    return file;
  }

  // 存好回傳 true。存不了時錄的東西留著
  function finish(why = '') {
    if (!run.answered && !run.known.length) {
      said.textContent = `${why}沒有收到任何資料，沒有存檔`;
      end();
      return true;
    }
    try {
      said.textContent = `${why}存檔：${write()}（請到下載的資料夾確認）`;
    } catch {
      run.failed = true;
      run.told = over();
      said.textContent = `${why}${FAILED}。請確認瀏覽器允許下載檔案，再按一次「${STOP}」`;
      return false;
    }
    end();
    return true;
  }

  // 滿了時間。畫面隱藏時下載可能被擋掉，回到畫面再存。
  // 按鈕存失敗過的不自己再存，只說一次要怎麼做
  function expire() {
    if (!run || visibility.hidden()) return;
    if (!run.failed) finish(`${timeUp}已停止。`);
    else if (!run.told) tellTimeUp();
  }

  function tellTimeUp() {
    run.told = true;
    said.textContent = `${timeUp}不再記錄。請按「${STOP}」`;
  }

  function press() {
    // 連按兩下不能變成停了又開始
    const since = phone() - toggledAt;
    if (since >= 0 && since < RECORD.againMs) return;
    toggledAt = phone();
    if (run) finish();
    else start();
  }

  function mark(what, word) {
    if (!run) return;
    if (over()) {
      tellTimeUp();
      return;
    }
    run.marks.push({ t: phone(), what });
    said.textContent = `${clockSec(clock.now())} ${word}，已記下`;
  }

  return {
    root,
    // at 是畫面的時鐘
    recall(kind, records, at) {
      recalled.set(kind, { records, at: at + off() });
    },
    answer(kind, raw) {
      const t = phone();
      latest.set(kind, { raw, t });
      if (!run || over()) return;
      run.answered = true;
      run.tape.add(kind, raw, t);
    },
    note(words, plate) {
      seen = { words, plate };
      if (!run) return;
      if (over()) expire();
      else {
        show();
        paint();
      }
    },
    // 離開畫面。不管存不存得了，都不能讓離開做到一半
    stop() {
      if (!run || finish()) return;
      end();
      notice(LOST);
    },
  };
}
