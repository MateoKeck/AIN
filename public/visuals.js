// The pictures of a story, drawn in the page: chart, map, key figures or a licensed photo.
// Every format uses these same components, from the same `story.media.visual` data, so a chart
// in Read is the chart in Scroll (Watch draws the same data on its canvas, see broadcast.js).
import { h } from './dom.js';
import { landDots, project, onMap, MAP_ASPECT } from './worldmap.js';

const NS = 'http://www.w3.org/2000/svg';
export function svg(tag, attrs = {}, ...children) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) el.setAttribute(k, v);
  for (const c of children.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(c));
  return el;
}

export function formatValue(v, { unit = '', decimals = 2 } = {}) {
  const n = Number(v).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return unit === '%' ? `${n}%` : unit ? `${unit}${n}` : n;
}
const shortDate = (t) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** Change across a series: { delta, pct, dir } from the first to the last point. */
export function seriesChange(points) {
  const first = points[0][1], last = points.at(-1)[1];
  const delta = last - first;
  return { delta, pct: first ? (delta / first) * 100 : 0, dir: Math.abs(delta) < 1e-9 ? 'flat' : delta > 0 ? 'up' : 'down' };
}

/** Scale a series into a box. Returns { xy: [[x, y], ...], min, max }. */
export function scaleSeries(points, box, pad = 0.12) {
  const vs = points.map((p) => p[1]);
  let min = Math.min(...vs), max = Math.max(...vs);
  if (max - min < 1e-9) { min -= 1; max += 1; }
  const span = max - min;
  min -= span * pad; max += span * pad;
  const t0 = points[0][0], t1 = points.at(-1)[0] || t0 + 1;
  const xy = points.map(([t, v]) => [box.x + ((t - t0) / Math.max(1, t1 - t0)) * box.w, box.y + (1 - (v - min) / (max - min)) * box.h]);
  return { xy, min, max };
}

function sparkTile(series, { wide = false } = {}) {
  const W = 320, H = wide ? 120 : 90;
  const pts = series.points;
  const { xy } = scaleSeries(pts, { x: 2, y: 8, w: W - 14, h: H - 16 });
  const line = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  const area = `${line} L${xy.at(-1)[0].toFixed(1)} ${H} L${xy[0][0].toFixed(1)} ${H} Z`;
  const ch = seriesChange(pts);
  const fmt = { unit: series.unit, decimals: series.decimals ?? 2 };
  const abs = Math.abs(ch.delta);
  const changeText = ch.dir === 'flat' ? 'Unchanged' : `${ch.dir === 'up' ? '▲' : '▼'} ${series.unit === '%' ? `${Math.round(abs * 100)} bp` : `${Math.abs(ch.pct).toFixed(1)}%`}`;
  return h('div', { class: 'spark' },
    h('div', { class: 'spark-head' },
      h('span', { class: 'spark-label' }, series.label),
      h('strong', { class: 'spark-value' }, formatValue(pts.at(-1)[1], fmt)),
      h('span', { class: 'spark-change ' + ch.dir }, changeText, h('small', {}, ` since ${shortDate(pts[0][0])}`))),
    svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'spark-svg', role: 'img', preserveAspectRatio: 'none', 'aria-label': `${series.label}: ${formatValue(pts[0][1], fmt)} on ${shortDate(pts[0][0])}, ${formatValue(pts.at(-1)[1], fmt)} on ${shortDate(pts.at(-1)[0])}` },
      svg('path', { d: area, class: 'spark-area' }),
      svg('path', { d: line, class: 'spark-line', 'vector-effect': 'non-scaling-stroke' }),
      svg('circle', { cx: xy.at(-1)[0].toFixed(1), cy: xy.at(-1)[1].toFixed(1), r: 3.5, class: 'spark-dot' })));
}

function chartEl(visual, { max = 3 } = {}) {
  const series = (visual.series || []).filter((s) => s.points?.length >= 2).slice(0, max);
  if (!series.length) return null;
  return h('figure', { class: 'visual chart' },
    h('div', { class: 'sparks' }, series.map((s, i) => sparkTile(s, { wide: series.length === 1 && i === 0 }))),
    visual.note ? h('figcaption', {}, visual.note) : null);
}

const magRadius = (mag) => Math.max(2.2, (mag - 3.6) * 2.6);

function mapEl(visual) {
  const W = 700, H = Math.round(W / MAP_ASPECT);
  const box = { x: 0, y: 0, w: W, h: H };
  const land = landDots(3).map(([lon, lat]) => { const [x, y] = project(lon, lat, box); return svg('circle', { cx: x.toFixed(1), cy: y.toFixed(1), r: 2 }); });
  const plotted = (visual.points || []).filter((p) => onMap(p.lon, p.lat));
  const pts = [...plotted].sort((a, b) => a.mag - b.mag).map((p) => {
    const [x, y] = project(p.lon, p.lat, box);
    return svg('circle', { cx: x.toFixed(1), cy: y.toFixed(1), r: magRadius(p.mag).toFixed(1), class: 'map-pt' + (p.key ? ' key' : '') }, svg('title', {}, `M ${p.mag.toFixed(1)} · ${p.label}`));
  });
  let focus = null;
  if (visual.focus && onMap(visual.focus.lon, visual.focus.lat)) {
    const [x, y] = project(visual.focus.lon, visual.focus.lat, box);
    focus = svg('g', { class: 'map-focus' }, svg('circle', { cx: x.toFixed(1), cy: y.toFixed(1), r: 16 }), svg('circle', { cx: x.toFixed(1), cy: y.toFixed(1), r: 26, class: 'outer' }));
  }
  return h('figure', { class: 'visual map' },
    svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'map-svg', role: 'img', 'aria-label': `${visual.title}. ${plotted.length} locations plotted on a world map.` },
      svg('g', { class: 'map-land' }, land), svg('g', {}, pts), focus),
    h('figcaption', {}, visual.focus ? h('strong', {}, visual.focus.label) : null, visual.focus && visual.legend ? ' · ' : '', visual.legend || ''));
}

function numbersEl(visual) {
  const items = (visual.items || []).slice(0, 3);
  if (!items.length) return null;
  return h('div', { class: 'visual figures' }, items.map((f) => h('div', { class: 'figure' }, h('strong', {}, f.value), f.label ? h('span', {}, f.label) : null)));
}

function photoEl(visual, { eager = false } = {}) {
  if (!/^\/api\/image\/[a-f0-9]{24}$/.test(visual.url || '')) return null;
  const fig = h('figure', { class: 'visual photo' },
    h('img', { src: visual.url, alt: visual.alt || '', loading: eager ? 'eager' : 'lazy', decoding: 'async' }),
    h('figcaption', {}, visual.credit ? `Image: ${visual.credit}` : 'Image', visual.license ? ` · ${visual.license}` : ''));
  fig.querySelector('img').addEventListener('error', () => fig.remove(), { once: true }); // a picture that fails must never break the story
  return fig;
}

/** The DOM picture for a story's visual, or null when there is nothing worth drawing. */
export function visualEl(visual, opts = {}) {
  if (!visual) return null;
  if (visual.type === 'chart') return chartEl(visual, opts);
  if (visual.type === 'map') return mapEl(visual);
  if (visual.type === 'numbers') return opts.numbers === false ? null : numbersEl(visual);
  if (visual.type === 'photo') return photoEl(visual, opts);
  return null;
}
