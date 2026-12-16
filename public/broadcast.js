// The broadcast renderer: draws the TV-style programme on a canvas, frame by frame, from story
// data. Nothing here is generative video. It is motion graphics computed in the viewer's
// browser from the same edition every other format uses, timed to the narration, which makes
// it free to produce and exportable as a real video file (see watch.js).
//
// Two layouts share every drawing routine: "landscape" (16:9, the Watch broadcast) and
// "portrait" (9:16, Scroll's short clips).
import { landDots, project, onMap, MAP_ASPECT } from './worldmap.js';
import { scaleSeries, formatValue, seriesChange } from './visuals.js';

export const STATUS_COLORS = { confirmed: '#3ecf8e', official: '#5aa9ff', developing: '#ffc857', analysis: '#b79cff', data: '#2dd4bf', none: '#ffffff' };
const ACCENT = '#ff5a3c';
const SERIF = 'ui-serif, "New York", "Iowan Old Style", Georgia, "Times New Roman", serif';
const SANS = 'system-ui, -apple-system, "Segoe UI", "Helvetica Neue", Arial, sans-serif';
const SIZES = { landscape: [1280, 720], portrait: [720, 1280] };

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const ease = (x) => 1 - Math.pow(1 - clamp01(x), 3);
const rgba = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };

function roundRect(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

/** Word-wrap `text` to at most `maxLines` lines of `maxWidth`, ending with an ellipsis if cut. */
export function wrapLines(c, text, maxWidth, maxLines = 3) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (let i = 0; i < words.length; i++) {
    const next = line ? line + ' ' + words[i] : words[i];
    if (c.measureText(next).width <= maxWidth || !line) { line = next; continue; }
    lines.push(line);
    line = words[i];
    if (lines.length === maxLines) break;
  }
  if (lines.length < maxLines && line) lines.push(line);
  else if (lines.length === maxLines && (line || words.length)) {
    const joined = lines.join(' ').split(/\s+/).length;
    if (joined < words.length) {
      let last = lines[maxLines - 1];
      while (last && c.measureText(last + '…').width > maxWidth) last = last.replace(/\s*\S+$/, '');
      lines[maxLines - 1] = (last || lines[maxLines - 1]).replace(/[,;:\s]+$/, '') + '…';
    }
  }
  return lines;
}

function fitText(c, text, maxWidth) {
  let s = String(text || '');
  if (c.measureText(s).width <= maxWidth) return s;
  while (s.length > 1 && c.measureText(s + '…').width > maxWidth) s = s.slice(0, -1);
  return s.replace(/\s+$/, '') + '…';
}

const STILL = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;

export class Broadcast {
  /** @param {HTMLCanvasElement} canvas */
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{brand?: string, layout?: 'landscape'|'portrait', height?: number, scale?: number}} opts
   *   height: portrait only, 900..1280 design pixels, so a clip can fill whatever shape its card has.
   *   scale: backing-store multiplier (1.5 = 1920x1080 for the landscape broadcast).
   */
  constructor(canvas, { brand = 'AINA', layout = 'landscape', height = 0, scale = 1 } = {}) {
    this.canvas = canvas;
    this.c = canvas.getContext('2d');
    this.brand = brand;
    this.scene = null;
    this.sceneAt = 0;
    this.images = new Map(); // url -> HTMLImageElement | null (loading) | 'failed'
    this.tickerX = 0;
    this.lastNow = 0;
    this.setSize(layout, height, scale);
  }

  setSize(layout = this.layout, height = 0, scale = this.scale || 1) {
    this.layout = SIZES[layout] ? layout : 'landscape';
    this.scale = Math.max(0.5, Math.min(2, scale));
    const [w, h] = SIZES[this.layout];
    this.W = w;
    this.H = this.layout === 'portrait' && height ? Math.max(900, Math.min(1280, Math.round(height))) : h;
    const cw = Math.round(this.W * this.scale), ch = Math.round(this.H * this.scale);
    if (this.canvas.width !== cw) this.canvas.width = cw;
    if (this.canvas.height !== ch) this.canvas.height = ch;
  }

  /** Show a new scene. `now` is the clock used for animation (seconds). */
  setScene(scene, now = performance.now() / 1000) {
    this.scene = scene;
    this.sceneAt = now;
    const v = scene?.visual;
    if (v?.type === 'photo' && v.url && !this.images.has(v.url)) {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => this.images.set(v.url, img);
      img.onerror = () => this.images.set(v.url, 'failed');
      this.images.set(v.url, null);
      img.src = v.url;
    }
  }

  // ---- frame ---------------------------------------------------------------------
  /** Draw one frame. frame = { caption, progress (0..1 through this segment), overall (0..1), paused } */
  draw(now = performance.now() / 1000, frame = {}) {
    const c = this.c, { W, H } = this;
    const s = this.scene;
    // Reduced motion: every scene is drawn settled. Captions and progress still follow the narration.
    if (STILL?.matches) now = this.sceneAt + 30;
    const t = Math.max(0, now - this.sceneAt);
    const dt = Math.min(0.1, Math.max(0, now - this.lastNow));
    this.lastNow = now;
    const color = STATUS_COLORS[s?.status?.kind] || STATUS_COLORS.none;
    frame = { ...frame, now };
    c.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    c.globalAlpha = 1;
    c.textAlign = 'left';

    this.#background(now, color);
    if (!s) return;
    this.#topBar(s);
    if (s.kind === 'story') this.#story(s, t, frame, color);
    else this.#title(s, t, frame);
    if (this.layout === 'landscape') { this.#lowerThird(s, t, frame, color); this.#ticker(s, dt, frame); }
    else this.#portraitFoot(s, frame, color);
    // Scene change: a quick colour wipe so cuts feel like a broadcast, not a slideshow.
    if (t < 0.45) {
      const p = ease(t / 0.45);
      c.fillStyle = rgba(color === '#ffffff' ? ACCENT : color, 0.9 * (1 - p));
      c.fillRect(W * p - W * 0.18, 0, W * 0.18, H);
    }
  }

  #background(now, color) {
    const c = this.c, { W, H } = this;
    const g = c.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#070b18'); g.addColorStop(0.55, '#0d1428'); g.addColorStop(1, '#131a33');
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);
    // Two slow glows give the set some depth without drawing attention.
    for (const [i, hue] of [[0, color === '#ffffff' ? '#3b5bff' : color], [1, '#3b5bff']]) {
      const x = W * (0.25 + 0.5 * i) + Math.sin(now * 0.13 + i * 2.1) * W * 0.12;
      const y = H * (0.3 + 0.4 * i) + Math.cos(now * 0.11 + i) * H * 0.1;
      const r = Math.max(W, H) * 0.55;
      const rg = c.createRadialGradient(x, y, 0, x, y, r);
      rg.addColorStop(0, rgba(hue, 0.13)); rg.addColorStop(1, rgba(hue, 0));
      c.fillStyle = rg;
      c.fillRect(0, 0, W, H);
    }
    // Faint grid.
    c.strokeStyle = 'rgba(255,255,255,0.035)';
    c.lineWidth = 1;
    c.beginPath();
    const step = 80, off = (now * 6) % step;
    for (let x = -step + off; x < W; x += step) { c.moveTo(x, 0); c.lineTo(x, H); }
    for (let y = 0; y < H; y += step) { c.moveTo(0, y); c.lineTo(W, y); }
    c.stroke();
  }

  #topBar(s) {
    const c = this.c, { W } = this;
    const P = this.layout === 'portrait' ? 40 : 48;
    const y = this.layout === 'portrait' ? 58 : 46;
    c.textBaseline = 'middle';
    c.fillStyle = ACCENT;
    c.fillRect(P, y - 9, 18, 18);
    c.fillStyle = '#fff';
    c.font = `800 24px ${SANS}`;
    c.textAlign = 'left';
    const name = this.brand.toUpperCase();
    c.fillText(name, P + 30, y + 1);
    const nw = c.measureText(name).width;
    c.fillStyle = 'rgba(255,255,255,0.6)';
    c.font = `500 15px ${SANS}`;
    c.fillText('DAILY', P + 30 + nw + 10, y + 2);
    c.textAlign = 'right';
    c.fillStyle = 'rgba(255,255,255,0.72)';
    c.font = `500 15px ${SANS}`;
    c.fillText((s.date || '').toUpperCase(), W - P, y + 1);
    if (this.layout === 'landscape') {
      const dw = c.measureText((s.date || '').toUpperCase()).width;
      c.font = `700 11px ${SANS}`;
      const tag = 'AI-NARRATED · GRAPHICS GENERATED FROM STORY DATA';
      const tw = c.measureText(tag).width + 20;
      c.fillStyle = 'rgba(255,255,255,0.1)';
      roundRect(c, W - P - dw - 24 - tw, y - 12, tw, 24, 12); c.fill();
      c.fillStyle = 'rgba(255,255,255,0.75)';
      c.fillText(tag, W - P - dw - 34, y + 1);
    }
    c.textAlign = 'left';
  }

  // ---- title cards (intro, section bridges, sign-off) -------------------------------
  #title(s, t, frame) {
    const c = this.c, { W, H } = this;
    const portrait = this.layout === 'portrait';
    const cy = portrait ? H * 0.42 : H * 0.44;
    // The world, faintly, behind the title.
    const mw = W * (portrait ? 1.5 : 0.92), mh = mw / MAP_ASPECT;
    c.globalAlpha = 0.5 * ease(t / 1.2);
    this.#land({ x: (W - mw) / 2, y: cy - mh / 2, w: mw, h: mh }, 'rgba(255,255,255,0.10)', portrait ? 4 : 3.2);
    c.globalAlpha = 1;

    c.textAlign = 'center';
    c.textBaseline = 'alphabetic';
    const a1 = ease((t - 0.1) / 0.6);
    if (s.kicker) {
      c.globalAlpha = a1;
      c.fillStyle = ACCENT;
      c.font = `700 ${portrait ? 20 : 17}px ${SANS}`;
      c.fillText(s.kicker.toUpperCase().split('').join(' '), W / 2, cy - (portrait ? 96 : 84) + (1 - a1) * 12);
    }
    const a2 = ease((t - 0.2) / 0.7);
    c.globalAlpha = a2;
    c.fillStyle = '#fff';
    let size = portrait ? 76 : 92;
    c.font = `700 ${size}px ${SERIF}`;
    while (size > 40 && c.measureText(s.headline || '').width > W * 0.84) { size -= 4; c.font = `700 ${size}px ${SERIF}`; }
    c.fillText(s.headline || this.brand, W / 2, cy + (1 - a2) * 18);
    // Rule.
    const rw = (portrait ? 220 : 300) * ease((t - 0.35) / 0.8);
    c.globalAlpha = 1;
    c.fillStyle = ACCENT;
    c.fillRect(W / 2 - rw / 2, cy + 28, rw, 4);
    const a3 = ease((t - 0.5) / 0.7);
    c.globalAlpha = a3;
    c.fillStyle = 'rgba(255,255,255,0.82)';
    c.font = `400 ${portrait ? 28 : 26}px ${SANS}`;
    if (s.sub) c.fillText(fitText(c, s.sub, W * 0.86), W / 2, cy + 82);
    // Spoken line, as a caption.
    if (frame.caption && s.showCaption !== false) {
      c.font = `400 ${portrait ? 26 : 23}px ${SANS}`;
      c.fillStyle = 'rgba(255,255,255,0.66)';
      const lines = wrapLines(c, frame.caption, W * (portrait ? 0.84 : 0.66), 3);
      lines.forEach((l, i) => c.fillText(l, W / 2, cy + 150 + i * (portrait ? 36 : 32)));
    }
    c.globalAlpha = 1;
    c.textAlign = 'left';
  }

  // ---- story scenes -----------------------------------------------------------------
  #story(s, t, frame, color) {
    const c = this.c, { W, H } = this;
    const portrait = this.layout === 'portrait';
    const P = portrait ? 40 : 48;
    const panel = portrait ? { x: P, y: 104, w: W - 2 * P, h: Math.round(H * 0.336) } : { x: 760, y: 100, w: W - 760 - P, h: 452 };
    const text = portrait ? { x: P, y: panel.y + panel.h + 44, w: W - 2 * P, bottom: H - 190 } : { x: P, y: 118, w: 760 - P - 44, bottom: 560 };

    // Kicker.
    c.textBaseline = 'alphabetic';
    const ak = ease(t / 0.5);
    c.globalAlpha = ak;
    c.fillStyle = color;
    c.font = `700 ${portrait ? 19 : 16}px ${SANS}`;
    c.fillText((s.kicker || 'News').toUpperCase().split('').join(' '), text.x, text.y + 14);
    c.globalAlpha = 1;

    // Headline and caption share the text area: the headline is as large as it can be while
    // still leaving room for at least two caption lines (so nothing ever runs into the footer).
    const capSize = portrait ? 29 : 26;
    const capLh = capSize * 1.4;
    const area = text.bottom - (text.y + 30);
    const maxLines = portrait ? (H >= 1180 ? 5 : 4) : 4;
    let size = portrait ? 50 : 54, lines = [], lh = 0;
    for (; size >= 26; size -= 4) {
      c.font = `700 ${size}px ${SERIF}`;
      lines = wrapLines(c, s.headline, text.w, maxLines);
      lh = Math.round(size * 1.14);
      const cut = lines.at(-1)?.endsWith('…');
      const fits = lines.length * lh + 34 + 2 * capLh <= area;
      if (fits && !cut && lines.length <= (portrait ? maxLines : size > 44 ? 3 : 4)) break;
      if (size <= 30 && fits) break; // small enough: accept an ellipsis rather than shrink further
    }
    let y = text.y + 30 + size;
    c.fillStyle = '#fff';
    lines.forEach((l, i) => {
      const a = ease((t - 0.08 - i * 0.07) / 0.55);
      c.globalAlpha = a;
      c.fillText(l, text.x, y + (1 - a) * 22);
      y += lh;
    });
    c.globalAlpha = 1;

    // Caption: the sentence being spoken.
    const capTop = y - lh + 34;
    c.font = `400 ${capSize}px ${SANS}`;
    const maxCap = Math.min(portrait ? 6 : 5, Math.floor((text.bottom - capTop) / capLh));
    if (maxCap >= 1) {
      const capLines = wrapLines(c, frame.caption || s.sub || '', text.w - 22, maxCap);
      const ac = ease((t - 0.45) / 0.5);
      c.globalAlpha = ac;
      c.fillStyle = color;
      c.fillRect(text.x, capTop + 4, 4, capLines.length * capLh - 8);
      c.fillStyle = 'rgba(255,255,255,0.9)';
      capLines.forEach((l, i) => c.fillText(l, text.x + 22, capTop + capSize + i * capLh));
      c.globalAlpha = 1;
    }

    // Visual panel.
    const ap = ease((t - 0.15) / 0.6);
    c.globalAlpha = ap;
    c.save();
    c.translate((1 - ap) * (portrait ? 0 : 40), (1 - ap) * (portrait ? 30 : 0));
    this.#panel(s, t, panel, color);
    c.restore();
    c.globalAlpha = 1;
  }

  #panel(s, t, r, color) {
    const c = this.c;
    c.fillStyle = 'rgba(255,255,255,0.055)';
    roundRect(c, r.x, r.y, r.w, r.h, 18); c.fill();
    c.strokeStyle = 'rgba(255,255,255,0.12)';
    c.lineWidth = 1;
    roundRect(c, r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1, 18); c.stroke();

    const v = s.visual || { type: 'headline' };
    const img = v.type === 'photo' ? this.images.get(v.url) : null;
    const hasVisual = v.type === 'chart' || v.type === 'map' || v.type === 'numbers' || (v.type === 'photo' && img && img !== 'failed');
    const stripH = hasVisual ? 104 : 0;
    const body = { x: r.x, y: r.y, w: r.w, h: r.h - stripH };
    if (v.type === 'chart') this.#chart(v, t, body);
    else if (v.type === 'map') this.#map(v, t, body, color);
    else if (v.type === 'numbers') this.#numbers(v, t, body, color);
    else if (hasVisual) this.#photo(v, img, t, body);
    else return this.#verifyCard(s, t, r, color);
    this.#verifyStrip(s, { x: r.x, y: r.y + r.h - stripH, w: r.w, h: stripH }, color);
  }

  #verifyStrip(s, r, color) {
    const c = this.c;
    c.fillStyle = 'rgba(0,0,0,0.28)';
    c.save(); roundRect(c, r.x, r.y - 20, r.w, r.h + 20, 18); c.clip(); c.fillRect(r.x, r.y, r.w, r.h); c.restore();
    c.textBaseline = 'alphabetic';
    c.fillStyle = color;
    c.font = `800 15px ${SANS}`;
    c.fillText(fitText(c, (s.status?.short || '').toUpperCase(), r.w - 48), r.x + 24, r.y + 40);
    c.fillStyle = 'rgba(255,255,255,0.8)';
    c.font = `500 18px ${SANS}`;
    c.fillText(fitText(c, (s.sources || []).slice(0, 3).join(' · '), r.w - 48), r.x + 24, r.y + 72);
  }

  #verifyCard(s, t, r, color) {
    const c = this.c;
    const x = r.x + 34;
    let y = r.y + 64;
    c.textBaseline = 'alphabetic';
    c.fillStyle = 'rgba(255,255,255,0.55)';
    c.font = `700 14px ${SANS}`;
    c.fillText('HOW WE CHECKED IT', x, y);
    y += 56;
    c.fillStyle = color;
    c.font = `700 ${r.w > 500 ? 44 : 38}px ${SERIF}`;
    c.fillText(fitText(c, s.status?.short || '', r.w - 68), x, y);
    y += 40;
    c.fillStyle = 'rgba(255,255,255,0.85)';
    c.font = `400 21px ${SANS}`;
    for (const l of wrapLines(c, s.status?.detail || '', r.w - 68, 2)) { c.fillText(l, x, y); y += 30; }
    y += 18;
    c.fillStyle = 'rgba(255,255,255,0.14)';
    c.fillRect(x, y, r.w - 68, 1);
    y += 42;
    c.font = `500 22px ${SANS}`;
    (s.sources || []).slice(0, 4).forEach((name, i) => {
      const a = ease((t - 0.7 - i * 0.22) / 0.4);
      if (a <= 0 || y > r.y + r.h - (s.warning ? 96 : 30)) return;
      c.globalAlpha *= a;
      c.fillStyle = color;
      c.beginPath(); c.arc(x + 7, y - 7, 5, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#fff';
      c.fillText(fitText(c, name, r.w - 100), x + 26 + (1 - a) * 14, y);
      c.globalAlpha /= a;
      y += 40;
    });
    if (s.warning) {
      c.font = `400 17px ${SANS}`;
      const lines = wrapLines(c, s.warning, r.w - 88, 2);
      const by = r.y + r.h - 28 - lines.length * 24;
      c.fillStyle = rgba(STATUS_COLORS.developing, 0.14);
      roundRect(c, x - 10, by - 26, r.w - 48, lines.length * 24 + 26, 10); c.fill();
      c.fillStyle = STATUS_COLORS.developing;
      lines.forEach((l, i) => c.fillText(l, x + 4, by + i * 24));
    }
  }

  #chart(v, t, r) {
    const c = this.c;
    const series = (v.series || []).filter((x) => x.points?.length >= 2).slice(0, 2);
    const rowH = (r.h - 30) / Math.max(1, series.length);
    series.forEach((sr, i) => {
      const top = r.y + 22 + i * rowH;
      const fmt = { unit: sr.unit, decimals: sr.decimals ?? 2 };
      const ch = seriesChange(sr.points);
      const up = ch.dir === 'up', flat = ch.dir === 'flat';
      const lineColor = STATUS_COLORS.data;
      c.textBaseline = 'alphabetic';
      c.fillStyle = 'rgba(255,255,255,0.62)';
      c.font = `700 13px ${SANS}`;
      c.fillText(sr.label.toUpperCase(), r.x + 26, top + 18);
      c.fillStyle = '#fff';
      c.font = `700 ${series.length > 1 ? 40 : 54}px ${SERIF}`;
      const val = formatValue(sr.points.at(-1)[1], fmt);
      c.fillText(val, r.x + 26, top + (series.length > 1 ? 62 : 78));
      const vw = c.measureText(val).width;
      c.font = `600 16px ${SANS}`;
      c.fillStyle = flat ? 'rgba(255,255,255,0.6)' : up ? '#3ecf8e' : '#ff7b72';
      const abs = Math.abs(ch.delta);
      c.fillText(flat ? 'unchanged' : `${up ? '▲' : '▼'} ${sr.unit === '%' ? Math.round(abs * 100) + ' bp' : Math.abs(ch.pct).toFixed(1) + '%'} over the period`, r.x + 26 + vw + 14, top + (series.length > 1 ? 58 : 72));
      // Line, drawn on.
      const box = { x: r.x + 26, y: top + (series.length > 1 ? 76 : 100), w: r.w - 60, h: rowH - (series.length > 1 ? 96 : 130) };
      if (box.h < 20) return;
      const { xy } = scaleSeries(sr.points, box, 0.1);
      const reveal = ease((t - 0.5 - i * 0.35) / 1.5);
      const n = Math.max(2, Math.round(xy.length * reveal));
      if (reveal <= 0) return;
      const g = c.createLinearGradient(0, box.y, 0, box.y + box.h);
      g.addColorStop(0, rgba(lineColor, 0.28)); g.addColorStop(1, rgba(lineColor, 0));
      c.beginPath();
      xy.slice(0, n).forEach(([x, y], k) => (k ? c.lineTo(x, y) : c.moveTo(x, y)));
      c.lineTo(xy[n - 1][0], box.y + box.h); c.lineTo(xy[0][0], box.y + box.h); c.closePath();
      c.fillStyle = g; c.fill();
      c.beginPath();
      xy.slice(0, n).forEach(([x, y], k) => (k ? c.lineTo(x, y) : c.moveTo(x, y)));
      c.strokeStyle = lineColor; c.lineWidth = 3; c.lineJoin = 'round'; c.stroke();
      const [ex, ey] = xy[n - 1];
      c.fillStyle = '#fff'; c.beginPath(); c.arc(ex, ey, 5, 0, Math.PI * 2); c.fill();
      c.strokeStyle = rgba(lineColor, 0.5 * (0.5 + 0.5 * Math.sin(t * 3))); c.lineWidth = 2; c.beginPath(); c.arc(ex, ey, 11, 0, Math.PI * 2); c.stroke();
    });
  }

  #land(box, fill, step = 3.2) {
    const c = this.c;
    c.fillStyle = fill;
    const r = Math.max(1.2, (box.w / 350) * (step / 4) * 1.5);
    c.beginPath();
    for (const [lon, lat] of landDots(step)) { const [x, y] = project(lon, lat, box); c.moveTo(x + r, y); c.arc(x, y, r, 0, Math.PI * 2); }
    c.fill();
  }

  #map(v, t, r, color) {
    const c = this.c;
    c.textBaseline = 'alphabetic';
    c.fillStyle = 'rgba(255,255,255,0.62)';
    c.font = `700 13px ${SANS}`;
    c.fillText((v.title || 'Map').toUpperCase(), r.x + 26, r.y + 40);
    const pad = 20;
    let w = r.w - 2 * pad, h = w / MAP_ASPECT;
    if (h > r.h - 96) { h = r.h - 96; w = h * MAP_ASPECT; }
    const box = { x: r.x + (r.w - w) / 2, y: r.y + 58 + (r.h - 96 - h) / 2, w, h };
    this.#land(box, 'rgba(255,255,255,0.2)', 3.6);
    const pts = (v.points || []).filter((p) => onMap(p.lon, p.lat)).sort((a, b) => a.t - b.t);
    const shown = Math.ceil(pts.length * ease((t - 0.4) / 2.2));
    for (let i = 0; i < shown; i++) {
      const p = pts[i];
      const [x, y] = project(p.lon, p.lat, box);
      const rad = Math.max(2, (p.mag - 3.8) * (w / 260));
      c.fillStyle = rgba(p.key ? ACCENT : color, p.key ? 0.95 : 0.55);
      c.beginPath(); c.arc(x, y, rad, 0, Math.PI * 2); c.fill();
    }
    if (v.focus && t > 1.2) {
      if (onMap(v.focus.lon, v.focus.lat)) {
        const [x, y] = project(v.focus.lon, v.focus.lat, box);
        const pulse = (t * 0.8) % 1;
        c.strokeStyle = rgba(ACCENT, 1 - pulse); c.lineWidth = 2;
        c.beginPath(); c.arc(x, y, 8 + pulse * 26, 0, Math.PI * 2); c.stroke();
      }
      c.font = `600 16px ${SANS}`;
      const label = fitText(c, v.focus.label || '', r.w - 60);
      c.fillStyle = '#fff';
      c.fillText(label, r.x + 26, r.y + r.h - 16);
    }
  }

  #numbers(v, t, r, color) {
    const c = this.c;
    const items = (v.items || []).slice(0, 3);
    c.textBaseline = 'alphabetic';
    c.fillStyle = 'rgba(255,255,255,0.62)';
    c.font = `700 13px ${SANS}`;
    c.fillText('BY THE NUMBERS', r.x + 26, r.y + 40);
    const rowH = (r.h - 64) / Math.max(1, items.length);
    items.forEach((it, i) => {
      const a = ease((t - 0.5 - i * 0.3) / 0.5);
      const y = r.y + 64 + i * rowH + rowH / 2;
      c.globalAlpha *= a || 0.0001;
      c.fillStyle = '#fff';
      let size = items.length > 2 ? 46 : 60;
      c.font = `700 ${size}px ${SERIF}`;
      while (size > 26 && c.measureText(it.value).width > r.w - 60) { size -= 4; c.font = `700 ${size}px ${SERIF}`; }
      c.fillText(it.value, r.x + 26 + (1 - a) * 20, y + 4);
      c.fillStyle = color;
      c.font = `500 18px ${SANS}`;
      if (it.label) c.fillText(fitText(c, it.label, r.w - 60), r.x + 28, y + 32);
      c.globalAlpha /= a || 0.0001;
      if (i < items.length - 1) { c.fillStyle = 'rgba(255,255,255,0.1)'; c.fillRect(r.x + 26, r.y + 64 + (i + 1) * rowH, r.w - 52, 1); }
    });
  }

  #photo(v, img, t, r) {
    const c = this.c;
    c.save();
    roundRect(c, r.x, r.y, r.w, r.h + 20, 18);
    c.clip();
    c.beginPath(); c.rect(r.x, r.y, r.w, r.h); c.clip();
    const zoom = 1 + 0.07 * clamp01(t / 24); // slow push-in
    const scale = Math.max(r.w / img.naturalWidth, r.h / img.naturalHeight) * zoom;
    const w = img.naturalWidth * scale, h = img.naturalHeight * scale;
    c.drawImage(img, r.x + (r.w - w) / 2, r.y + (r.h - h) / 2, w, h);
    const g = c.createLinearGradient(0, r.y + r.h - 70, 0, r.y + r.h);
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,0.7)');
    c.fillStyle = g; c.fillRect(r.x, r.y + r.h - 70, r.w, 70);
    c.fillStyle = 'rgba(255,255,255,0.85)';
    c.font = `500 13px ${SANS}`;
    c.textBaseline = 'alphabetic';
    c.fillText(fitText(c, `Image: ${v.credit || 'source'}${v.license ? ' · ' + v.license : ''}`, r.w - 40), r.x + 20, r.y + r.h - 14);
    c.restore();
  }

  /** A small moving level meter: shows that a voice is speaking (it is not a real audio analysis). */
  #voiceBars(x, y, frame, color) {
    const c = this.c;
    c.fillStyle = color;
    for (let i = 0; i < 5; i++) {
      const lvl = frame.paused ? 0.18 : 0.25 + 0.75 * Math.abs(Math.sin(frame.now * (5.1 + i * 1.7) + i * 1.3) * Math.cos(frame.now * 2.3 + i));
      const bh = 4 + lvl * 16;
      roundRect(c, x + i * 7, y - bh / 2, 4, bh, 2); c.fill();
    }
  }

  // ---- lower third, ticker, portrait footer ---------------------------------------------
  #lowerThird(s, t, frame, color) {
    const c = this.c, { W } = this;
    const y = 584, h = 58, x = 48, w = W - 96;
    c.fillStyle = 'rgba(8,11,22,0.78)';
    roundRect(c, x, y, w, h, 10); c.fill();
    c.fillStyle = color;
    roundRect(c, x, y, 8, h, 4); c.fill();
    c.textBaseline = 'middle';
    c.font = `800 14px ${SANS}`;
    const label = (s.status?.text || s.lower || 'Today').toUpperCase();
    c.fillText(label, x + 28, y + h / 2 + 1);
    const lw = c.measureText(label).width;
    c.fillStyle = 'rgba(255,255,255,0.25)';
    c.fillRect(x + 28 + lw + 16, y + 18, 1, h - 36);
    c.fillStyle = '#fff';
    c.font = `600 20px ${SANS}`;
    c.fillText(fitText(c, s.lowerText || s.headline || '', w - lw - 230), x + 28 + lw + 34, y + h / 2 + 1);
    if (s.count) {
      c.textAlign = 'right';
      c.fillStyle = 'rgba(255,255,255,0.6)';
      c.font = `600 14px ${SANS}`;
      c.fillText(`${s.index} / ${s.count}`, x + w - 20, y + h / 2 + 1);
      c.textAlign = 'left';
    }
    this.#voiceBars(x + w - (s.count ? 116 : 58), y + h / 2, frame, color);
    // Segment progress.
    c.fillStyle = 'rgba(255,255,255,0.12)';
    c.fillRect(x + 8, y + h - 3, w - 16, 3);
    c.fillStyle = color;
    c.fillRect(x + 8, y + h - 3, (w - 16) * clamp01(frame.progress || 0), 3);
  }

  #ticker(s, dt, frame) {
    const c = this.c, { W, H } = this;
    const y = 664, h = H - y;
    c.fillStyle = 'rgba(0,0,0,0.42)';
    c.fillRect(0, y, W, h);
    const items = s.ticker || [];
    c.textBaseline = 'middle';
    c.font = `500 18px ${SANS}`;
    if (items.length) {
      const text = items.join('      •      ') + '      •      ';
      const tw = c.measureText(text).width;
      if (!frame.paused) this.tickerX = (this.tickerX + dt * 70) % tw;
      c.fillStyle = 'rgba(255,255,255,0.82)';
      c.save();
      c.beginPath(); c.rect(150, y, W - 150, h); c.clip();
      for (let x = 170 - this.tickerX; x < W; x += tw) c.fillText(text, x, y + h / 2 + 1);
      c.restore();
    }
    c.fillStyle = ACCENT;
    c.fillRect(0, y, 150, h);
    c.fillStyle = '#fff';
    c.font = `800 15px ${SANS}`;
    c.fillText('TODAY', 48, y + h / 2 + 1);
  }

  #portraitFoot(s, frame, color) {
    const c = this.c, { W, H } = this;
    const P = 40, y = H - 150;
    c.textBaseline = 'alphabetic';
    c.fillStyle = color;
    c.font = `800 17px ${SANS}`;
    c.fillText(fitText(c, (s.status?.text || '').toUpperCase(), W - 2 * P - 60), P, y);
    this.#voiceBars(W - P - 34, y - 6, frame, color);
    c.fillStyle = 'rgba(255,255,255,0.6)';
    c.font = `500 17px ${SANS}`;
    c.fillText(fitText(c, s.kind === 'story' ? 'Sources: ' + (s.sources || []).slice(0, 3).join(', ') : '', W - 2 * P), P, y + 30);
    c.fillStyle = 'rgba(255,255,255,0.14)';
    roundRect(c, P, y + 56, W - 2 * P, 6, 3); c.fill();
    c.fillStyle = color;
    roundRect(c, P, y + 56, Math.max(6, (W - 2 * P) * clamp01(frame.progress || 0)), 6, 3); c.fill();
  }
}

/** Build the scene for one rundown segment. Shared by Watch and by Scroll's clips. */
export function sceneFor(seg, story, { labels = {}, statusOf, date = '', ticker = [], index = 0, count = 0, brand = 'AINA' } = {}) {
  if (story) {
    const st = statusOf(story);
    const names = [...new Set(story.citations.map((c) => c.source))];
    return {
      kind: 'story', kicker: story.status === 'data' ? 'By the numbers' : labels[story.topics?.[0]] || 'News', headline: story.headline,
      status: { kind: st.kind, short: st.short, text: st.text.replace(/^✓\s*/, ''), detail: st.detail },
      sources: names, warning: story.warnings?.[0] || null, visual: story.media?.visual || { type: 'headline' },
      date, ticker, index, count, sub: story.summary,
    };
  }
  return {
    kind: 'title', kicker: seg.kind === 'intro' ? 'Your daily briefing' : seg.kind === 'outro' ? 'That’s the briefing' : 'Next',
    headline: seg.title || brand, sub: seg.subtitle || '', showCaption: seg.kind !== 'bridge' || !seg.subtitle,
    status: { kind: 'none', text: seg.kind === 'bridge' ? 'Up next' : 'Today' }, lowerText: seg.kind === 'bridge' ? seg.title : date, date, ticker, index: 0, count: 0,
  };
}
