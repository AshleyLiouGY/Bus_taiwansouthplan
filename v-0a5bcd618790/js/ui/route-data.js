// 查路線收到的資料：每種查詢最後的回答、每輛車最新的紀錄，和兩個方向各自的車。不碰畫面
import { updateTracks } from '../engine/tracks.js';
import { newestOf, estsByStop } from './route-view.js';
import { remember, markNext } from './passes.js';

// 和 updateTracks 套用的先後一樣
const inOrder = (records) => [...records].sort((a, b) => a.t - b.t || (a.type === 'depart') - (b.type === 'depart'));

/** pair 是去程和返程，下面的 i 都是其中第幾個。fileOf(i) 是讀到的路線檔，還沒讀到是 null。 */
export function createRouteData(pair, fileOf) {
  let answers = []; // {kind, subs, records, at}，依收到的先後
  let newest = [];
  const tracks = pair.map(() => new Map());
  const passes = pair.map(() => new Map());

  function feed(i, { kind, records }) {
    const route = fileOf(i);
    if (!route) return;
    // 一筆一筆來，才知道是哪一筆證明車離開了一站
    if (kind !== 'N1') {
      for (const record of inOrder(records)) {
        tracks[i] = updateTracks(tracks[i], { route, boardIdx: null, pos: kind === 'A1' ? [record] : [], evts: kind === 'A2' ? [record] : [] });
        remember(passes[i], route, record, tracks[i].get(record.plate));
      }
    }
    markNext(passes[i], estsByStop(route, ests()));
  }
  const ests = () => answers.filter((a) => a.kind === 'N1').flatMap((a) => a.records);
  const heard = (kind, i) => answers.findLast((a) => a.kind === kind && a.subs.includes(pair[i].subUid));

  return {
    /** 收到一個回答 {kind, subs, records, at}。一次問兩個方向，所以兩邊都用。 */
    hear(answer) {
      answers = [...answers.filter((a) => a.kind !== answer.kind || !a.subs.every((s) => answer.subs.includes(s))), answer];
      if (answer.kind !== 'N1') newest = newestOf([...newest, ...answer.records]);
      pair.forEach((_, i) => feed(i, answer));
    },
    /** 路線檔比回答晚到：最後的回答照先後補上；只在更早的回答裡出現過的車也不能漏掉。 */
    catchUp(i) {
      const listed = new Set(answers.filter((a) => a.kind !== 'N1').flatMap((a) => a.records.map((r) => r.plate)));
      const missed = newest.filter((r) => !listed.has(r.plate));
      feed(i, { kind: 'A1', records: missed.filter((r) => !r.type) });
      feed(i, { kind: 'A2', records: missed.filter((r) => r.type) });
      answers.forEach((answer) => feed(i, answer));
    },
    /** 收到過回答；比 since 早的不算。 */
    has: (kind, i, since) => heard(kind, i)?.at >= since,
    /** 畫面上是什麼時候的資料：位置和進離站的，還沒有時用預估的。都沒有是 null。 */
    dataAt(i) {
      const times = ['A2', 'A1'].map((kind) => heard(kind, i)).filter(Boolean).map((a) => a.at);
      return times.length ? Math.min(...times) : heard('N1', i)?.at ?? null;
    },
    /** routeView 要的 {route, tracks, passes, pos, ests}。 */
    inputs: (i) => ({ route: fileOf(i), tracks: tracks[i], passes: passes[i], pos: newest, ests: ests() }),
  };
}
