// 查路線的地圖下面：現在有幾輛車，和選的那一輛。只放節點和文字
import { el, setText } from './dom.js';
import { icon } from './icons.js';

export function createRouteCard({ onClose }) {
  const parts = { icon: el('span', { class: 'icon' }), main: el('span', { class: 'route-summary' }), hint: el('p', { class: 'route-hint', hidden: true }),
    plate: el('span', { class: 'chosen-plate' }), bus: el('span', { class: 'chosen-main' }), sub: el('span', { class: 'chosen-sub' }) };
  const chosen = el('div', { class: 'route-chosen', hidden: true },
    el('p', { class: 'chosen-words' }, parts.plate, parts.bus, parts.sub),
    el('button', { type: 'button', onclick: onClose }, '看整條路線'));
  const root = el('section', { class: 'route-card' },
    el('p', { class: 'line' }, parts.icon, parts.main),
    // 高度固定，選了車下面的列表才不會往下跳
    el('div', { class: 'route-detail' }, parts.hint, chosen));

  return {
    root,
    /** 來自 cardWords。選了車的時候，sub 的地方換成那輛車。 */
    render({ icon: name, main, sub, bus }) {
      if (parts.icon.firstChild?.dataset.icon !== name) parts.icon.replaceChildren(icon(name));
      setText(parts.main, main);
      setText(parts.hint, bus ? '' : sub);
      chosen.hidden = !bus;
      if (!bus) return;
      setText(parts.plate, bus.plate);
      setText(parts.bus, bus.main);
      setText(parts.sub, bus.sub);
    },
  };
}
