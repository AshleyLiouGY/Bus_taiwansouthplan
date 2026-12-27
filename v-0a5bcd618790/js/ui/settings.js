// 設定頁：TDX 金鑰和本月查詢次數。金鑰只交給 client 存起來，不顯示、不記錄
import { TDX, TILES, QUOTA } from '../config.js';
import { byStops } from '../tdx/client.js';
import { el, header, osmCredit } from './dom.js';
import { errorText } from './format.js';
import { saveRecent } from './recent.js';

// 一次很小的查詢：只問一個站牌
const TEST_STOP = 'CYI0';
const LICENSE = 'https://data.gov.tw/license';

// 清除去過的地方：按了再問一次。只清紀錄，金鑰不動
function forgetPlaces(storage) {
  const said = el('p', { class: 'status cleared', role: 'status' });
  const start = el('button', { type: 'button', onclick: () => {
    said.textContent = '';
    start.hidden = true;
    confirm.hidden = false;
    cancel.focus();
  } }, '清除去過的地方');
  const close = () => {
    confirm.hidden = true;
    start.hidden = false;
    start.focus();
  };
  const cancel = el('button', { type: 'button', onclick: close }, '取消');
  const confirm = el('div', { class: 'confirm', hidden: true }, el('p', {}, '確定清除？'),
    el('div', { class: 'actions' }, el('button', { type: 'button', onclick: () => {
      saveRecent(storage, []);
      said.textContent = '已清除';
      close();
    } }, '清除'), cancel));
  return el('section', { class: 'history' }, el('h2', {}, '去過的地方'),
    el('p', { class: 'hint' }, '包括看過的路線，只存在這支手機的瀏覽器。'), start, confirm, said);
}

// 授權要求的聲明：沒有寫等於沒有取得授權。built 是資料建置日期
function sources(built) {
  const year = built ? `${built.slice(0, 4)} ` : '';
  return [el('h2', {}, '資料來源'),
    el('p', {}, `交通部TDX平臺 ${year}公車路線、站牌、站序、線型、即時動態與預估到站資料`),
    // 界線檔的版本是民國 114 年 3 月 18 日，不跟著公車資料的年份變；換檔案時一起改
    el('p', {}, '內政部國土測繪中心 2025 鄉鎮市區界線(TWD97經緯度) 1140318 版'),
    el('p', {}, '此開放資料依政府資料開放授權條款 (Open Government Data License) 進行公眾釋出，'
      + '使用者於遵守本條款各項規定之前提下，得利用之。'),
    el('p', {}, el('a', { href: LICENSE, target: '_blank', rel: 'noopener' }, `政府資料開放授權條款：${LICENSE}`)),
    el('p', {}, `地圖${TILES.attribution}`)];
}

export function mount(root, params, ctx) {
  const { client } = ctx;
  let closed = false;
  // 刻意不用 form，避免金鑰被當成網址參數送出
  const id = el('input', { type: 'text', id: 'key-id', autocomplete: 'off', spellcheck: 'false' });
  const secret = el('input', { type: 'password', id: 'key-secret', autocomplete: 'new-password' });
  const state = el('p', { class: 'key-state' });
  const usage = el('p', { class: 'usage' });
  const status = el('p', { class: 'status', role: 'status' });

  // 用過的金鑰被拒絕時的兩個按鈕
  const refusedBox = el('div', { class: 'actions refused', hidden: true },
    el('button', { type: 'button', onclick: () => save.click() }, '再試一次'),
    el('button', { type: 'button', onclick: () => id.focus() }, '重新輸入金鑰'));

  function show() {
    state.textContent = client.hasKey() ? '金鑰已儲存在這支手機' : '還沒儲存金鑰';
    const month = (QUOTA.points * QUOTA.callsPerPoint).toLocaleString('en-US');
    usage.textContent = `這支手機本月查過 ${client.usage().calls} 次。免費方案每月約 ${month} 次，下載站牌資料也會用掉一部分。`;
  }

  const save = el('button', { type: 'button', class: 'primary', onclick: async () => {
    const typed = [id.value.trim(), secret.value.trim()];
    if (typed.some(Boolean) && !typed.every(Boolean)) {
      status.textContent = '金鑰的兩個欄位都要填';
      return;
    }
    if (typed[0]) {
      client.setKey(...typed);
      id.value = '';
      secret.value = '';
    } else if (!client.hasKey()) {
      status.textContent = errorText({ code: 'nokey' }).text;
      return;
    }
    save.disabled = true;
    refusedBox.hidden = true;
    status.textContent = '測試中';
    show();
    try {
      await client.get('A2', 'Chiayi', byStops([TEST_STOP]), 1);
      status.textContent = '金鑰可以用';
    } catch (error) {
      // 填錯的可能是登入密碼，不留在瀏覽器裡
      const refused = error.code === 'badkey' && error.stage === 'token' && !error.worked;
      if (refused) client.clearKey();
      refusedBox.hidden = !error.worked;
      // 這裡不會自己再查，要使用者再按一次
      if (error.code === 'limit') status.textContent = '超過查詢次數限制，請 1 分鐘後再按一次。';
      else {
        status.textContent = error.code ? `${errorText(error, null, false).text}${refused ? '，已從這支手機清除' : ''}`
          : '測試失敗';
      }
    }
    save.disabled = false;
    if (!closed) show();
  } }, '儲存並測試');

  const clear = el('button', { type: 'button', onclick: () => {
    client.clearKey();
    id.value = '';
    secret.value = '';
    refusedBox.hidden = true;
    status.textContent = '金鑰已清除';
    show();
  } }, '清除金鑰');

  // 站牌資料可能還沒讀到（直接打開設定頁），讀到了再補年份
  const about = el('section', { class: 'sources' }, ...sources(ctx.index?.built));
  ctx.dataReady?.then((index) => { if (!closed) about.replaceChildren(...sources(index.built)); });
  root.append(header('設定'),
    el('p', { class: 'notice' }, el('strong', {}, '這裡要填的不是 TDX 的登入帳號和密碼。'),
      '請填會員中心金鑰頁面的 Client Id 和 Client Secret。'),
    el('a', { class: 'button', href: TDX.keyPage, target: '_blank', rel: 'noopener' }, '打開 TDX 金鑰頁面'),
    el('div', { class: 'field' }, el('label', { for: 'key-id' }, 'Client Id'), id),
    el('div', { class: 'field' }, el('label', { for: 'key-secret' }, 'Client Secret'), secret),
    state, el('div', { class: 'actions' }, save, clear), status, refusedBox, usage,
    forgetPlaces(ctx.storage), about, osmCredit('sources'));
  show();
  return () => { closed = true; };
}
