// 網址 → 哪個畫面。看不懂的回傳 null

const number = (text) => (/^\d+$/.test(text) ? Number(text) : null);

function decode(text) {
  try {
    return decodeURIComponent(text) || null;
  } catch {
    return null;
  }
}

// 最後面可以接 ?replay=重播檔名
const REPLAY = /^(.*?)(?:\?replay=([^?]+))?$/;
// 檔名只有文字、數字和 -（錄下的檔名有路線的中文），不能帶路徑
const FILE = /^[\p{L}\p{N}-]+$/u;

// [前面的部分, 重播檔名]；檔名不能用時是 null
function replayOf(text) {
  const [, head, name] = REPLAY.exec(text);
  const replay = name === undefined ? undefined : decode(name);
  return replay === null || (replay && !FILE.test(replay)) ? null : [head, replay];
}

// 目的地網址的一端：me、g站組、p緯度,經度,名稱
function endOf(text) {
  if (text === 'me') return { kind: 'me' };
  if (text.startsWith('g')) {
    const group = number(text.slice(1));
    return group === null ? null : { kind: 'group', group };
  }
  const [, lat, lon, encoded] = /^p(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(.+)$/.exec(text) ?? [];
  const name = encoded === undefined ? null : decode(encoded);
  return name && Math.abs(Number(lat)) <= 90 && Math.abs(Number(lon)) <= 180
    ? { kind: 'point', lat: Number(lat), lon: Number(lon), name } : null;
}

const endText = (end) => {
  if (end.kind === 'me') return 'me';
  return end.kind === 'group' ? `g${end.group}`
    : `p${end.lat.toFixed(5)},${end.lon.toFixed(5)},${encodeURIComponent(end.name)}`;
};

export const goHash = (from, to) => `#/go/${endText(from)}/${endText(to)}`;
/** 追蹤畫面的網址。toIdx 是 null：沒選下車站 */
export const trackHash = (routeId, fromIdx, toIdx) => `#/track/${encodeURIComponent(routeId)}/${fromIdx}/${toIdx ?? 'end'}`;

export function parseHash(hash) {
  if (hash === '' || hash === '#' || hash === '#/') return { screen: 'home', params: {} };
  if (!hash.startsWith('#/')) return null;
  const parts = hash.slice(2).split('/');
  const [head, a, b, c] = parts;
  if (head === 'settings' && parts.length === 1) return { screen: 'settings', params: {} };
  if (head === 'from' && parts.length === 4 && b === 'to') {
    const from = number(a);
    const to = number(c);
    return from === null || to === null ? null : { screen: 'results', params: { from, to } };
  }
  if (head === 'go' && parts.length === 3) {
    const from = endOf(a);
    const to = endOf(b);
    if (!from || !to || (from.kind === 'me' && to.kind === 'me')) return null;
    return { screen: 'go', params: { from, to } };
  }
  if (head === 'track' && parts.length === 4) {
    const routeId = decode(a);
    const fromIdx = number(b);
    const [to, replay] = replayOf(c) ?? [];
    const toIdx = to === 'end' ? null : number(to);
    if (!routeId || fromIdx === null || (toIdx === null && to !== 'end')) return null;
    return { screen: 'track', params: { routeId, fromIdx, toIdx, ...(replay && { replay }) } };
  }
  if (head === 'route' && parts.length === 2) {
    const [id = '', replay] = replayOf(a) ?? [];
    const routeId = decode(id);
    return routeId && !id.includes('?') ? { screen: 'route', params: { routeId, ...(replay && { replay }) } } : null;
  }
  return null;
}
