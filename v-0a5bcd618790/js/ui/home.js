// 首頁：去哪裡、查路線、最近去過
import { el, setText, osmCredit } from './dom.js';
import { routeName } from './format.js';
import { addRecent, loadRecent, saveRecent, resolveRecent, routeRows } from './recent.js';
import { goHash } from './router.js';
import { matchKey } from '../data/catalog.js';

const ME = '我的位置';
const KIND = { stop: '站牌', place: '地點' };

// 打字欄位。注音組字中的符號還不是使用者要的字：組完才搜尋。ended：每次組完都叫
function textField(attrs, changed, ended = () => {}) {
  let composing = false;
  let discard = false; // 組字中欄位被換掉了：組字的結果不要
  let last = null;
  const commit = () => {
    // 組完的事件和 input 事件先後不一定，字沒變就不做第二次
    if (input.value === last) return;
    last = input.value;
    changed(input.value);
  };
  const input = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', ...attrs,
    oncompositionstart: () => { composing = true; discard = false; },
    oncompositionend: () => {
      composing = false;
      if (discard) input.value = last;
      discard = false;
      commit();
      ended();
    },
    oninput: (event) => { if (!composing && !event.isComposing) commit(); } });
  // 程式自己改欄位（選清單、對調）也要記下
  const set = (text) => {
    discard = composing;
    composing = false;
    last = text;
    input.value = text;
  };
  return { input, set, composing: () => composing };
}

export function mount(root, params, ctx) {
  const form = ctx.form;
  delete ctx.leftGo; // 從首頁重新找可以再問位置
  ctx.picks.clear();
  ctx.wayBack.clear();
  const panel = el('div');
  const tab = (id, text) => el('button', { type: 'button', class: 'tab', 'data-tab': id,
    onclick: () => { form.tab = id; show(); } }, text);
  const tabs = el('div', { class: 'tabs' }, tab('trip', '去哪裡'), tab('route', '查路線'));
  const recent = el('section', { class: 'recent' });
  root.append(el('header', { class: 'top' }, el('h1', {}, '公車'),
    el('a', { class: 'button', href: '#/settings' }, '設定')), tabs, panel, recent);
  let closed = false;
  const gone = () => closed;

  function show() {
    for (const button of tabs.children) button.setAttribute('aria-pressed', String(button.dataset.tab === form.tab));
    panel.replaceChildren(...(form.tab === 'trip' ? tripForm(ctx, gone) : routeForm(ctx)));
  }

  const list = resolveRecent(loadRecent(ctx.storage), ctx.index);
  if (list.length) {
    recent.append(el('h2', {}, '最近去過'),
      el('ul', {}, ...list.map((r) => el('li', {}, el('a', { class: 'item', href: r.href }, r.text)))));
  }
  show();
  // 資料來源的聲明，全文在設定頁
  root.append(osmCredit('credit'),
    el('p', { class: 'credit' }, '公車資料：', el('a', { href: '#/settings' }, '資料介接「交通部TDX平臺」')));
  return () => { closed = true; };
}

// 一端在 ctx.form 裡：{text, group}，選了地點的多 point，目的地是我的位置的多 me。「從」空白就是我的位置
const blank = () => ({ text: '', group: null });
const mine = () => ({ text: ME, group: null, me: true });
const chosen = (side) => side.me || side.group !== null || side.point !== undefined;

// 網址裡的一端（router.js）
function endOf(side) {
  if (side.group !== null) return { kind: 'group', group: side.group };
  return side.point ? { kind: 'point', ...side.point } : { kind: 'me' };
}

const picked = (found) => (found.type === 'stop' ? { text: found.label, group: found.group }
  : { text: found.label, group: null, point: { name: found.name, lat: found.lat, lon: found.lon } });

function tripForm(ctx, gone) {
  const { form } = ctx;
  const fields = {};
  const where = el('p', { class: 'status where-state', role: 'status' });
  let typed = 0; // 兩個欄位打了幾次字（組字中也算），看晚到的位置還能不能動畫面
  let presses = 0; // 按了幾次「我的位置」：只有最後一次的回答算數
  let searching = null; // 正在幫哪一欄找位置
  // 收掉位置那行字。還在找的時候動「到」，「正在找你的位置」留著
  const hush = (name) => { if (!searching || name !== 'to') setText(where, ''); };

  // 地名在第一次點欄位時才讀；讀完把開著的清單重畫
  function loadPlaces() {
    const done = ctx.places.start();
    redraw();
    done.then(() => { if (!gone()) redraw(); });
  }
  const redraw = () => Object.values(fields).forEach((f) => f.redraw());

  function go() {
    const [from, to] = [endOf(form.from), endOf(form.to)];
    ctx.navigate(from.kind === 'group' && to.kind === 'group' ? `#/from/${from.group}/to/${to.group}` : goHash(from, to));
  }

  // 位置剛才拿不到、手上也沒有新的：按「我的位置」之前不能用它
  const noPosition = () => Boolean(ctx.where?.trouble()) && !ctx.where.last();
  const lost = (what) => `${ctx.where.trouble() === 'denied' ? '沒有拿到' : '找不到'}你的位置，請自己輸入${what}`;
  // 要用我的位置卻拿不到：寫原因、焦點到那一欄，不走
  function blocked() {
    const name = form.to.me ? 'to' : !form.from.text.trim() && 'from';
    if (!name || !noPosition()) return false;
    setText(where, lost(name === 'to' ? '目的地' : '起點'));
    fields[name].input.focus();
    return true;
  }
  const leave = () => { if (!blocked()) go(); };
  // 「從」空白不算選好：要按「找公車」才走
  const ready = () => chosen(form.to) && chosen(form.from);

  function field(name, label) {
    const list = el('ul', { class: 'suggest' });
    let note = ''; // 送出時要跟使用者說的話
    let stale = false; // 組字中地名讀完了，組完再畫
    const { input, set, composing } = textField({ id: `stop-${name}`, enterkeyhint: 'search' }, (text) => {
      note = '';
      hush(name);
      form[name] = { text, group: null };
      placeholders();
      suggest();
    }, () => { if (stale) redraw(); });
    set(form[name].text);
    for (const type of ['input', 'compositionstart']) input.addEventListener(type, () => { typed += 1; });
    let selected = false; // 剛因為點到欄位而全選
    input.addEventListener('focus', () => {
      if (ctx.places.state() === 'idle') loadPlaces();
      // 打字直接換掉選好的地點、站牌或「我的位置」
      selected = chosen(form[name]);
      if (selected) input.select();
    });
    // 手指或滑鼠放開時瀏覽器會把游標放到點的地方，選取就沒了
    input.addEventListener('mouseup', (event) => {
      if (selected) event.preventDefault();
      selected = false;
    });

    function write(value) {
      note = '';
      form[name] = value;
      set(value.text);
      list.replaceChildren();
    }

    // 不讓按下去搶走焦點：注音組字會因此結束，清單在點到之前就換掉了
    const item = (props, ...children) => el('button',
      { type: 'button', onmousedown: (event) => event.preventDefault(), ...props }, ...children);
    const empty = (...children) => el('li', { class: 'empty' }, ...children);

    function option(found) {
      return el('li', {}, item({ class: 'item', onclick: () => {
        const inside = list.contains(document.activeElement);
        hush(name);
        write(picked(found));
        placeholders();
        // 目的地選好、起點就是我的位置：焦點到「找公車」（手機鍵盤收起來）
        if (name === 'to' && !form.from.text) {
          if (!blocked()) send.focus();
          return;
        }
        if (inside) input.focus();
        if (ready()) leave();
      } }, el('span', { class: 'kind' }, KIND[found.type]),
      el('span', {}, found.alias ? `${found.label}　也叫${found.alias}` : found.label)));
    }

    function placesState() {
      const state = ctx.places.state();
      if (state === 'loading') return [empty('地名讀取中')];
      if (state !== 'failed') return [];
      return [empty('地名暫時查不到，站名照樣能查', item({ class: 'retry', onclick: () => {
        if (list.contains(document.activeElement)) input.focus();
        loadPlaces();
      } }, '再試一次'))];
    }

    function suggest() {
      stale = false;
      const text = form[name].text.trim();
      const rows = note ? [empty(note)] : [];
      if (text && !chosen(form[name])) {
        const found = ctx.places.search(text);
        const state = ctx.places.state();
        rows.push(...placesState(), ...found.map(option));
        if (!found.length && state !== 'loading') rows.push(empty(state === 'failed' ? '找不到這個站名' : '找不到這個站名或地名'));
      }
      list.replaceChildren(...rows);
    }

    fields[name] = {
      input,
      write,
      redraw() {
        if (composing()) {
          stale = true;
          return;
        }
        // 焦點在清單上時，重畫後停在同一個建議
        const held = list.contains(document.activeElement) ? document.activeElement.textContent : null;
        suggest();
        if (held === null) return;
        ([...list.querySelectorAll('button')].find((b) => b.textContent === held) ?? input).focus();
      },
      ask(words) {
        note = words;
        input.focus();
        suggest();
      },
      // 打了字沒點清單：剛好只有一個同名（或別名相同）的就用它。地名還沒讀完時不知道有沒有別的
      take() {
        const side = form[name];
        const query = matchKey(side.text);
        if (chosen(side) || !query) return true;
        if (ctx.places.state() === 'idle') loadPlaces();
        const same = ctx.places.state() === 'loading' ? [] : ctx.places.search(side.text)
          .filter((r) => matchKey(r.name) === query || (r.alias && matchKey(r.alias) === query));
        if (same.length === 1) {
          write(picked(same[0]));
          return true;
        }
        this.ask(ctx.places.search(side.text).length ? '請從清單選一個' : '');
        return false;
      },
    };
    return { list, label: el('label', { for: `stop-${name}` }, label), input, suggest };
  }

  const to = field('to', '到');
  const from = field('from', '從');
  const placeholders = () => {
    from.input.placeholder = form.to.me || noPosition() ? '地名或站名' : ME;
    to.input.placeholder = '地名或站名';
  };

  function submit() {
    if (!form.to.text.trim()) {
      fields.to.ask('請輸入要去哪裡');
      return;
    }
    if (!fields.to.take() || !fields.from.take()) return;
    // 打的全是空白也算沒填
    if (form.to.me && !chosen(form.from)) {
      fields.from.ask('請輸入要從哪裡出發');
      return;
    }
    placeholders();
    leave();
  }

  // 按了才問位置；不同意在這裡就看得到，不用等到結果畫面
  function useMe() {
    // 目的地是我的位置、起點也選好了，只是剛才沒拿到：欄位不動，再找一次
    const again = form.to.me && chosen(form.from) && (noPosition() || searching === 'to');
    if (!again) {
      if (form.to.me) fields.to.write(blank());
      fields.from.write(blank());
    }
    searching = again ? 'to' : 'from';
    const press = presses += 1;
    setText(where, '正在找你的位置');
    const asked = form.from;
    const before = typed;
    // 晚到的回答：畫面已經換掉就什麼都不做；人在忙別的（在「到」、打過字）只寫字
    function answered(words, act) {
      if (press !== presses) return;
      searching = null;
      if (gone() || !element.parentNode) return;
      const busy = typed !== before || toBox.contains(document.activeElement);
      // 按了之後用 ⇅ 換過
      if (!busy && form.from !== asked) return;
      placeholders();
      setText(where, words);
      if (!busy) act();
    }
    const request = ctx.where.ask();
    // 問了之後 trouble() 是空的，提示改回「我的位置」
    placeholders();
    // 這中間起點自己選好了：找到沒找到都不用說
    function unneeded() {
      if (again || !chosen(form.from)) return false;
      if (press === presses) searching = null;
      return true;
    }
    request.then(() => {
      if (!unneeded()) answered('找到你的位置了', () => { if (chosen(form.to)) go(); });
    }, () => {
      if (unneeded()) return;
      const [name, what] = again ? ['to', '目的地'] : ['from', '起點'];
      answered(lost(what), () => fields[name].input.focus());
    });
  }

  const swap = el('button', { type: 'button', class: 'swap', 'aria-label': '對調起點和目的地', onclick: () => {
    const [a, b] = [form.from, form.to];
    const fromMe = !a.text;
    // 兩邊都是我的位置，沒有東西可換
    if (fromMe && (b.me || !b.text)) return;
    setText(where, '');
    fields.from.write(b.me ? blank() : b);
    fields.to.write(fromMe ? mine() : a);
    placeholders();
    if (ready()) leave();
  } }, '⇅');

  placeholders();
  where.hidden = true;
  to.suggest();
  from.suggest();
  // 地名還在讀（剛才離開過首頁）：讀完一樣重畫
  if (ctx.places?.state() === 'loading') loadPlaces();

  const toBox = el('div', { class: 'field' }, to.label, to.input, to.list);
  const send = el('button', { type: 'submit', class: 'primary submit' }, '找公車');
  const element = el('form', { onsubmit: (event) => { event.preventDefault(); submit(); } },
    toBox,
    el('div', { class: 'field' }, from.label,
      el('div', { class: 'from-line' }, from.input,
        el('button', { type: 'button', class: 'me', onclick: useMe }, ME), swap),
      where, from.list),
    send);
  return [element];
}

function routeForm(ctx) {
  const { form, catalog } = ctx;
  const list = el('ul', { class: 'routes' });
  const { input, set } = textField({ id: 'route-name', placeholder: '路線號碼或名稱' }, (text) => {
    form.route = text;
    search();
  });
  set(form.route);

  const pick = (id) => () => saveRecent(ctx.storage, addRecent(loadRecent(ctx.storage), { type: 'route', id }));

  function search() {
    if (!form.route.trim()) {
      list.replaceChildren();
      return;
    }
    // 兩個方向併成一列，先多找一些
    const found = routeRows(catalog.searchRoutes(form.route, 120), catalog.counterpart).slice(0, 30);
    list.replaceChildren(...(found.length ? found.map((r) => el('li', {}, el('a',
      { class: 'item route', href: `#/route/${encodeURIComponent(r.id)}`, onclick: pick(r.id) },
      el('span', { class: 'badge' }, routeName(r)),
      el('span', { class: 'body' },
        el('span', {}, r.subName && r.subName !== routeName(r) ? `${r.county}　${r.subName}` : r.county),
        el('span', { class: 'sub' }, `${r.from} ↔ ${r.to}`))))) : [el('li', { class: 'empty' }, '找不到這條路線')]));
  }

  search();
  return [el('div', { class: 'field' }, el('label', { for: 'route-name' }, '查路線'), input), list];
}
