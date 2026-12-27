// 建立畫面節點。資料裡的名稱一律用 textContent，不用 innerHTML

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node && typeof value !== 'string') node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== ''));
  return node;
}

// 只在文字變了才寫，避免每秒打斷朗讀和選取
export function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
  node.hidden = !text;
}

// 地名來自 OpenStreetMap，授權要求標示來源
export const osmCredit = (cls) => el('p', { class: cls }, '地名：', el('a',
  { href: 'https://www.openstreetmap.org/copyright', target: '_blank', rel: 'noopener' }, '© OpenStreetMap 貢獻者'));

// back：左上角的連結去哪裡
export const header = (title, back = { href: '#/', text: '首頁' }) => el('header', { class: 'top' },
  el('a', { class: 'back', href: back.href }, `‹ ${back.text}`), el('h1', {}, title));
