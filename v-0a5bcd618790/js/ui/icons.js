// 狀態的小圖（和文字一起出現，不只靠顏色）
const NS = 'http://www.w3.org/2000/svg';
const BUS = 'M4 4h12v10H4zM4 9h12M6 14v2M14 14v2';
const CLOCK = 'M10 3a7 7 0 1 0 0.1 0M10 6v4l3 2';
const PATHS = {
  moving: BUS,
  stale: CLOCK,
  approaching: 'M3 10h11M10 5l5 5-5 5M17 4v12',
  dwelling: 'M6 4v12M14 4v12',
  arrived: 'M10 3v9M6 8l4 4 4-4M4 16h12',
  maybeGone: 'M3 10h9M9 6l4 4-4 4M16 7v1M16 12v1',
  departed: 'M5 10h12M13 5l5 5-5 5M3 4v12',
  noSignal: 'M3 8a10 10 0 0 1 14 0M6 11a6 6 0 0 1 8 0M10 15h.1M4 3l12 14',
  lost: 'M3 8a10 10 0 0 1 14 0M6 11a6 6 0 0 1 8 0M10 15h.1M4 3l12 14',
  notYet: CLOCK,
  skipped: 'M10 3a7 7 0 1 0 0.1 0M5 5l10 10',
  ended: 'M13 3a7 7 0 1 0 4 10a6 6 0 0 1-4-10',
  closed: 'M5 5l10 10M15 5L5 15',
  unknown: 'M7 7a3 3 0 1 1 4 3c-1 .5-1 1-1 2M10 16h.1',
  loading: 'M4 10h.1M10 10h.1M16 10h.1',
  board: 'M10 18s6-5.5 6-10a6 6 0 0 0-12 0c0 4.5 6 10 6 10M10 8h.1',
  alight: 'M5 18V3h10l-3 4 3 4H5',
  warning: 'M10 3l8 14H2zM10 8v4M10 14.5h.1',
};

export function icon(name) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('aria-hidden', 'true');
  svg.dataset.icon = name;
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', PATHS[name] ?? PATHS.unknown);
  svg.append(path);
  return svg;
}
