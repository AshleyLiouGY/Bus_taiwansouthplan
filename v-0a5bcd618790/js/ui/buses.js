// 地圖和站序條要畫的車。兩邊都用這裡的結果，所以不會不一致。狀態由 follower 決定，位置由 estimate 推算
import { T } from '../config.js';
import { estimate } from '../engine/tracks.js';
import { lineLength, mod } from '../engine/place.js';
import { routeName } from './format.js';

function lookOf({ code, turned }, track, now) {
  if (turned) return 'vague';
  if (code === 'departed') return 'gone';
  if (code === 'noSignal' || code === 'lost') return 'lost';
  // 可能已離站：車其實可能已經過站，畫在站上只是還沒有證據
  const vague = code === 'maybeGone' || track.unsure || track.doubt || now - track.t > T.staleSec * 1000;
  return vague ? 'vague' : 'live';
}

/** view 是 follower 的 View。d、from、to 是沿線公尺：圖示位置和淡色範圍。沒有位置可畫時是空陣列。 */
export function busesFor(view, route, now) {
  const { status, track, plate } = view;
  if (!track) return [];
  const departed = status.code === 'departed' && !status.turned;
  // 在跑下一趟，位置卻還停在上一趟（循環線的下一圈是同一段路，照常畫）。
  // 剛改報另一個方向的不能就這樣不見，留在最後的位置
  if (!departed && !status.turned && (track.left || (track.gone && !route.loop))) return [];

  const ahead = track.d + track.toBoard;
  const board = route.loop ? mod(ahead, lineLength(route)) : ahead;
  // 沒有離站證據，不畫過上車站
  // 循環線繞著算時，停在站上也可能剩 2e-13，不能只和 0 比
  const atStop = !track.gone && track.toBoard <= T.atStopM;
  const place = atStop && !departed ? { d: board, from: board, to: board }
    : estimate(track, route, now, departed ? null : board);
  return [{ plate, label: routeName(route), d: place.d, from: place.from, to: place.to, look: lookOf(status, track, now) }];
}

/** 畫面舊了、還沒有新的回答：車留在原地，畫成失去訊號的樣子。已經離站的仍是灰的，那是有紀錄的事。 */
export const frozen = (buses) => buses.map((bus) => (bus.look === 'gone' ? bus : { ...bus, look: 'lost' }));
