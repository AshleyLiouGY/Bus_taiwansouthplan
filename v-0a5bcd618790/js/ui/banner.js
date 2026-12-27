// 查詢出錯時畫面上方的說明
import { el } from './dom.js';
import { errorText } from './format.js';

/** retry：使用者按「再試一次」時呼叫。 */
export function createBanner({ retry = null } = {}) {
  const root = el('div', { class: 'banner', role: 'alert', hidden: true });

  // errors：目前每種查詢最近的錯誤；at：畫面上資料的時間，沒有資料時是 null
  function show(errors, at) {
    const error = errors.find((e) => e.code === 'nokey' || e.code === 'badkey') ?? errors[0];
    root.hidden = !error;
    if (!error) {
      root.replaceChildren();
      return;
    }
    const { text, link, note, linkText = '去設定', retry: offer } = errorText(error, at);
    const line = `${text}|${note ?? ''}`;
    if (root.dataset.line === line && root.childElementCount) return;
    root.dataset.line = line;
    root.replaceChildren(el('p', {}, text), ...(note ? [el('p', {}, note)] : []),
      ...(offer && retry ? [el('button', { type: 'button', onclick: retry }, '再試一次')] : []),
      ...(link ? [el('a', { class: 'button', href: link }, linkText)] : []));
  }

  return { root, show };
}
