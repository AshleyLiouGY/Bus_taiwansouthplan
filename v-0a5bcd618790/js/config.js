export const T = { dwellSec: 30, maybeGoneSec: 90, giveUpSec: 180, staleSec: 60, staleNearSec: 120,
  noSignalSec: 180, lostSec: 600, finishedSec: 1800, departedKeepSec: 120, answerFreshSec: 150, loopNextTripSec: 300,
  approachM: 300, approachSec: 60, passedM: 100, jumpM: 200, stopGapM: 15, offRouteM: 80, offRouteStopsM: 300, nearStops: 2,
  nearGroupM: 200, // 站到站列表：選的站多近以內的其他站也一起查（目的地畫面用 WALK.placeM）
  nearLeastM: 1, // 和選的站位置完全相同的別組站：至少算這麼遠，選的站才會優先
  samePlaceM: 300, // 同名的地點離站牌這麼近，搜尋結果只列站牌
  nearRoundM: 10, // 寫在畫面上的「約幾公尺」取到幾公尺，再近也算這麼多
  mergeM: 80, // 沿路線近到這個距離的車，地圖放到多大都是一個圖示
  sameStopsShare: 0.5, // 名稱和起訖都對不上的兩條路線，共同的站佔這麼多才算是同一條的兩個方向
  atStopM: 0.5, // 畫車的時候：離站差不到這麼多就算已經到那一站
  foldStops: 4, // 上車後要經過的站超過這麼多，站序條就把中間收合
  otherBusSec: 120, // 班次時間比寫著的車晚這麼多，才確定不是同一班
  clockSkewSec: 120, minSpeedSec: 10,
  crossedM: 30, backM: 50, sameLegM: 60, legNoiseM: 20 };
export const SPEED = { defaultKmh: 20, farCityKmh: 40, farInterCityKmh: 80, maxInterCityKmh: 120,
  // 估搭國道客運多久：前 nearM 公尺多半在市區，之後上高速公路
  interCityRide: { nearM: 20000, nearKmh: 30, farKmh: 60 } };
export const POLL = { far: { A2: 30, A1: 30, N1: 120 }, near: { A2: 16, A1: 60, N1: 0 },
  route: { A2: 30, A1: 30, N1: 120 }, listPerSourceSec: 30, listMinSec: 60,
  retrySec: [12, 24], // 連不上或回應異常時，隔這些秒數再試；之後照原來的間隔
  tickSec: 1 }; // tickSec：兩次查詢之間，畫面上的倒數多久更新一次
// 畫面上的車往推算的位置靠近：easeMs 越大越慢，剩 restM 公尺就算到了
// frameMs：移動中隔多久重畫一次（約每秒 10 次），省電
export const MOTION = { easeMs: 800, restM: 0.1, frameMs: 95 };
export const LIMIT = { calls: 5, windowMs: 60000, timeoutMs: 30000, tellMs: 3000,
  filterChars: 6000 }; // tellMs：要等這麼久才能查時，寫出還要等多久；filterChars：查詢條件編碼後最長幾個字元（伺服器不收太長的網址）
// 站牌和路線檔：讀不到時再試的等待；站牌資料讀了 slowMs 還沒好，就說網路比較慢；
// 每次收到回答，轉車的路線檔最多等 slowMs，之後用讀到的決定列哪些
export const LOAD = { retryMs: [500, 1500], slowMs: 8000 };
export const TDX = { keyPage: 'https://tdx.transportdata.tw/user/dataservice/key',
  base: 'https://tdx.transportdata.tw/api/basic/v2/Bus/',
  token: 'https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token',
  endpoints: { A1: 'RealTimeByFrequency', A2: 'RealTimeNearStop', N1: 'EstimatedTimeOfArrival', Station: 'Station' } };
// 免費方案每月的點數，和一點可以查幾次
export const QUOTA = { points: 3, callsPerPoint: 1500 };
// 檢查頁「量回報間隔」
export const CHECK = { samples: 10, everySec: 13, minSightings: 5, source: 'Taichung', route: '23',
  timeoutMs: 120000 };
export const LEAFLET = {
  css: { url: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css', integrity: 'sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=' },
  js: { url: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js', integrity: 'sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=' } };
// 地圖：stopZoom 是放大到站牌的層級；busZoom 是沒有上車站時跟著一輛車的層級，前後幾站都看得到；poleZoom 以上才分得出對面的站牌；
// arrowM 是看上車站前多長一段路來決定車開來的方向；redrawM 是車走多遠才重畫一次線；
// pad 是車和站牌離地圖邊緣幾像素，左邊要放得下放大縮小的按鈕和半個「在這一側上車」；
// routePad 是沒有上車站時的，只避開按鈕；
// side 是這幾個字寫在站牌左邊或右邊時，那一邊改留幾像素；跟著的車超出這個範圍的 edge 倍就移動地圖
export const MAP = { headShare: 0.6, // 查路線時，地圖和說明最多佔視窗高度的多少才固定在上面
  headSlackLines: 2, // 要超過 headShare 幾行字才不固定；不固定之後，要比它少幾行字才又固定
  headMost: 0.65, // 字放大時兩行就很高：固定著的最多佔這麼多，再寬的餘地也不超過
  stopZoom: 17, busZoom: 15, maxZoom: 19, poleZoom: 16, arrowM: 60, redrawM: 5,
  mergePx: 44, partRatio: 1.25, // 畫面上兩個車的圖示近到 mergePx 就合併；離到它的 partRatio 倍才再分開
  pad: { left: 110, top: 44, right: 50, bottom: 50 }, routePad: { left: 64, top: 32, right: 26, bottom: 36 }, side: { left: 165, right: 110 }, edge: 0.7,
  // 可能畫在對面的站牌，字寫「站牌（可能在對面）」，比較長
  acrossRoom: { pad: { left: 128, top: 44, right: 70, bottom: 50 }, side: { left: 210, right: 155 } },
  samePoleM: 5, // 對面的站牌和上車站牌近到這樣，就是同一點
  // 我的位置：離上車站 meM 以內，自動縮放才把人也放進畫面；誤差超過 meRingM 才畫誤差圈
  meM: 1500, meRingM: 30 };
export const TILES = { url: 'https://wmts.nlsc.gov.tw/wmts/EMAP/default/GoogleMapsCompatible/{z}/{y}/{x}',
  attribution: '圖資：內政部國土測繪中心' };
// 「錄下這班車」：最長錄幾分鐘；againMs 內再按一次不算；下載的網址過多久收回
export const RECORD = { maxMin: 60, againMs: 1000, revokeMs: 10000 };
// 時刻表（沒有預估時）：車最慢、最快、平常的時速；發車最多晚幾分鐘、早幾分鐘
// 兩站沿路線相距超過 openGapM 公尺的路段，最快按 openKmh 算。
// 平常：直線距離佔路程 openStraight 以上的（快速道路、省道）時速 openStraightKmh，openWinding 以下的（山路）openWindingKmh，中間照比例；
// 兩站相距 openFullM 以上才全照這個時速，openFromM 以下照一般車速，中間也照比例。坐在車上也照這個算
// 轉車的第二段，一天到凌晨 dayEndsHour 點為止，之後才發的是明天的車；
// 列表、追蹤和查路線到 planEndsHour 點為止，凌晨 3 點整發的（往機場的 111）前一天就看得到
export const TIMETABLE = { slowKmh: 12, fastKmh: 40, usualKmh: 30, lateMin: 10, earlyMin: 3,
  openGapM: 5000, openKmh: 80, openStraight: 0.65, openStraightKmh: 60, openWinding: 0.5, openWindingKmh: 35,
  openFromM: 4000, openFullM: 6000, dayEndsHour: 3, planEndsHour: 4 };
// 走路：目的地畫面的兩端（地名、我的位置、選的站）先找直線 placeM 公尺內的站，找不到放寬到 wideM。走路時間用直線距離乘 detour、時速 kmh 估
// 走路比車晚不到 graceSec 秒不說趕不上
// sameM：兩端直線這麼近算同一個地方
// mostShare：上下車要走的路加起來到兩地直線距離的這個比例，搭車省不了多少，不列
// footOnlyM：兩地直線這麼近就寫走路要幾分；vagueM：定位誤差超過這麼多就說位置不太準；locateMs：定位最多等多久
export const WALK = { placeM: 800, wideM: 1000, detour: 1.3, kmh: 4.5, footOnlyM: 1500, vagueM: 200, locateMs: 15000, graceSec: 30,
  sameM: 50, mostShare: 0.7, keepMs: 300000, // keepMs：問到的位置多久內直接用，不再問
  stepM: 30, awayM: 300, hereM: 30, leftM: 50, renewMs: 240000 }; // stepM：走這麼遠才重算走幾分；awayM：離找車時的位置這麼遠就問要不要重找；hereM、leftM：等車時離上車站不到 hereM 就不寫走幾分，超過 leftM 才再寫
// renewMs：跟著走時這麼久沒有新位置，就重開一次持續定位；要比 keepMs 短
// most：搜尋最多列幾筆；showWays：走法最多先列幾種
// mostWays：最多查幾種走法；farM：最近的站這麼遠就說附近還沒有公車資料
// splitM：地點這麼近以內有兩組以上同名的站時，看站名分不出要搭到哪一個，地點也要列出來
export const PLACES = { most: 12, showWays: 8, mostWays: 40, farM: 20000, splitM: 1000 };
// 轉一次車：下車和上車的站相距 walkM 公尺內才算能轉，換到另一個站多算 otherStopSec 秒找站。
// road：路程是站間直線距離的幾倍；perHour：不知道班次的路線當作每小時幾班；candidates：先挑幾種。
// show：列幾種；worseMin：比最好的慢這麼多分鐘不列；gainMin、blindGainMin：有直達車時要快幾分鐘才列
// （blindGainMin 用在不知道轉車要等多久時）
// tellWalkMin：同一個站名的兩支站牌要走幾分鐘以上才寫；namesMost：追蹤畫面最多寫幾種車的號碼
// nightHour：晚上這個時間以後，站牌說第一段的末班車已過就算今天沒車了，不用再問
export const CHANGE = { walkM: 200, otherStopSec: 120, road: 1.12, perHour: 0.7, candidates: 8, show: 3,
  worseMin: 20, gainMin: 10, blindGainMin: 20,
  tellWalkMin: 2, namesMost: 12, nightHour: 20 };
