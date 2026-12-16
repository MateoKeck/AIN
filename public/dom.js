// Small shared UI helpers used by all four formats, so stories look and behave the same everywhere.
import { seen, saved } from './store.js';

export const $ = (id) => document.getElementById(id);

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v; // CSSOM, so it works under our strict CSP
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(c));
  return el;
}

/** Replace an element's children, ignoring null/false (unlike replaceChildren, which prints "null"). */
export function fill(el, ...children) {
  el.replaceChildren(...children.flat(2).filter((c) => c != null && c !== false));
  return el;
}

export const pct = (x) => Math.round((x || 0) * 100);
export const clock = (sec) => { sec = Math.max(0, Math.round(sec)); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; };
export const minutes = (sec) => { const m = Math.max(1, Math.round(sec / 60)); return `about ${m} min`; };

export function ago(ts) {
  const m = Math.max(1, Math.round((Date.now() - ts) / 60000));
  if (m < 60) return `${m}m ago`;
  const hrs = Math.round(m / 60);
  return hrs < 24 ? `${hrs}h ago` : `${Math.round(hrs / 24)}d ago`;
}

export async function api(path, opts) {
  const res = await fetch(path, opts);
  if (res.status === 401) { location.href = '/login'; throw new Error('sign in required'); }
  if (!res.ok) throw new Error(String(res.status));
  const data = await res.json();
  // The offline worker answered from the copy kept on this device (see sw.js). Marked without
  // becoming part of the data itself.
  if (res.headers.get('x-aina-saved') && data && typeof data === 'object') Object.defineProperty(data, 'savedCopy', { value: true });
  return data;
}

// Icons are fixed strings from this file only (never story text).
const ICONS = {
  play: '<path d="M8 5v14l11-7z"/>',
  pause: '<path d="M6 5h4v14H6zM14 5h4v14h-4z"/>',
  prev: '<path d="M6 5h2v14H6zM20 5v14L9 12z"/>',
  next: '<path d="M16 5h2v14h-2zM4 5l11 7-11 7z"/>',
  save: '<path d="M6 3h12v18l-6-4-6 4z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
  saved: '<path d="M6 3h12v18l-6-4-6 4z"/>',
  sound: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 8a5 5 0 010 8" fill="none" stroke="currentColor" stroke-width="2"/>',
  muted: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9l5 6M21 9l-5 6" fill="none" stroke="currentColor" stroke-width="2"/>',
  full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none" stroke="currentColor" stroke-width="2"/>',
  read: '<path d="M4 5h7a2 2 0 012 2v12a2 2 0 00-2-2H4zM20 5h-5a2 2 0 00-2 2v12a2 2 0 012-2h5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  listen: '<path d="M4 14v-2a8 8 0 0116 0v2" fill="none" stroke="currentColor" stroke-width="1.8"/><rect x="3" y="13" width="4.5" height="7" rx="1.5"/><rect x="16.5" y="13" width="4.5" height="7" rx="1.5"/>',
  watch: '<rect x="3" y="5" width="18" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M10 8.5v5l4.5-2.5zM8 20h8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  scroll: '<rect x="6" y="3" width="12" height="18" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M9.5 9l2.5-2.5L14.5 9M9.5 15l2.5 2.5 2.5-2.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  settings: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="16" cy="7" r="2.2" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="8" cy="17" r="2.2" fill="none" stroke="currentColor" stroke-width="1.8"/>',
  back: '<path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  close: '<path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  download: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  record: '<circle cx="12" cy="12" r="6"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>',
  rotate: '<rect x="8" y="3" width="8" height="14" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M4 14a8 8 0 008 7M20 14a8 8 0 01-3 5.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  external: '<path d="M14 5h5v5M19 5l-8 8M11 7H6v11h11v-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  search: '<circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" stroke-width="2"/><path d="M15 15l5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  share: '<path d="M12 15V4M8 7.5L12 3.5l4 4M6 11H5v9h14v-9h-1" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
  info: '<circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 11v5.5M12 7.6v.4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
};
export function icon(name) {
  const s = h('span', { class: 'icon', 'aria-hidden': 'true' });
  s.innerHTML = `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="currentColor">${ICONS[name]}</svg>`;
  return s;
}
export function setIcon(btn, name, label) {
  btn.replaceChildren(icon(name));
  btn.setAttribute('aria-label', label);
  btn.title = label;
}

/**
 * The verification status of a story, identical in every format.
 * Returns { kind, short, text, detail }: kind is the CSS class and colour, short is a badge,
 * text is the one-line label, detail is the plain-language sentence explaining it.
 */
export function statusOf(s) {
  const n = s.independentSources || 1;
  if (s.status === 'confirmed') return { kind: 'confirmed', short: 'Confirmed', text: `✓ Confirmed · ${n} sources`, detail: `${n} independent newsrooms reported this.` };
  if (s.status === 'data') return { kind: 'data', short: 'Official data', text: `Official data · ${sourceNames(s, 2)}`, detail: 'Figures taken directly from official open data. No one’s interpretation is added.' };
  if (s.status === 'analysis') {
    const outlets = new Set((s.citations || []).filter((c) => c.kind !== 'official').map((c) => c.source)).size || 1;
    return outlets > 1
      ? { kind: 'analysis', short: 'Analysis', text: `Analysis · ${s.leadSource} + ${outlets - 1} more`, detail: `Features or explainers from ${outlets} newsrooms. Analysis does not confirm analysis: this is not a verified news report.` }
      : { kind: 'analysis', short: 'Analysis', text: `Analysis · ${s.leadSource}`, detail: 'A feature or explainer from one newsroom, not a breaking news report.' };
  }
  if (s.status === 'official') {
    if (s.disclosure) return { kind: 'official', short: 'Public release', text: `Public release · ${s.leadSource}`, detail: s.disclosure };
    return { kind: 'official', short: 'Direct from source', text: `Direct from source · ${s.leadSource}`, detail: 'Published by the organization itself. Not independently reported.' };
  }
  return { kind: 'developing', short: 'Not yet verified', text: n === 1 ? 'Developing · single source' : `Developing · ${n} sources, not verified`, detail: n === 1 ? 'Only one newsroom has reported this so far.' : 'Reported by several newsrooms, but it has not passed our checks yet.' };
}
export const statusEl = (s) => { const st = statusOf(s); return h('span', { class: st.kind }, st.text); };

/** "Global Voices, European Commission +1" */
export function sourceNames(s, max = 2) {
  const names = [...new Set(s.citations.map((c) => c.source))];
  return names.slice(0, max).join(', ') + (names.length > max ? ` +${names.length - max}` : '');
}

/** Save toggle that stays in sync wherever the same story is shown. */
export function saveButton(story, { text = false } = {}) {
  const btn = h('button', { type: 'button', class: 'save-btn', 'data-save': story.id });
  const paint = () => {
    const on = saved.has(story.id);
    btn.replaceChildren(...[icon(on ? 'saved' : 'save'), text && h('span', {}, on ? 'Saved' : 'Save')].filter(Boolean));
    btn.setAttribute('aria-pressed', String(on));
    btn.setAttribute('aria-label', on ? 'Remove from saved stories' : 'Save story');
    btn.title = on ? 'Saved' : 'Save story';
  };
  btn.addEventListener('click', (e) => { e.stopPropagation(); saved.toggle(story); });
  btn._paint = paint;
  paint();
  return btn;
}
window.addEventListener('de:saved', (e) => document.querySelectorAll(`[data-save="${CSS.escape(e.detail.id)}"]`).forEach((b) => b._paint?.()));

/** "You read this" tag for a story already covered in another format (kept live). */
export function seenTag(id, current) {
  const el = h('span', { class: 'seen-tag', 'data-seen': id, 'data-current': current });
  const label = seen.label(id, current);
  el.textContent = label ? `✓ ${label}` : '';
  el.hidden = !label;
  return el;
}
window.addEventListener('de:seen', (e) => document.querySelectorAll(`[data-seen="${CSS.escape(e.detail.id)}"]`).forEach((el) => {
  const label = seen.label(e.detail.id, el.dataset.current);
  el.textContent = label ? `✓ ${label}` : '';
  el.hidden = !label;
}));

// Same rules as the server's splitter (src/text.js): never break inside "U.S.", "Dr." or "4.25".
const ABBREV = /(?:\b(?:Mr|Mrs|Ms|Dr|Prof|Sen|Rep|Gov|Gen|St|Mt|No|vs|etc|Inc|Ltd|Co|Corp|Jr|Sr|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.|\b(?:e\.g|i\.e|a\.m|p\.m)\.|(?:^|[\s(“"])[A-Z]\.|(?:\b[A-Z]\.){2,})$/;
export function sentencesOf(text = '') {
  const parts = String(text).split(/(?<=[.!?…]["”’')\]]?)\s+(?=["“‘(\[]?[A-Z0-9])/);
  const out = [];
  for (const p of parts) {
    if (out.length && ABBREV.test(out[out.length - 1])) out[out.length - 1] += ' ' + p;
    else out.push(p);
  }
  return out;
}

/** Which sentence of the narration is being spoken at this point (drives captions). */
export function captionAt(text, fraction) {
  const parts = sentencesOf(text);
  const target = fraction * text.length;
  let run = 0;
  for (const p of parts) { run += p.length + 1; if (target < run) return p; }
  return parts.at(-1) || '';
}

/** A safe external link: only http(s), always opens in a new tab without a referrer. */
export function extLink(url, ...children) {
  return h('a', { href: /^https?:\/\//i.test(url || '') ? url : '#', target: '_blank', rel: 'noopener noreferrer' }, ...children);
}

/** A button with an icon and, optionally, a visible label. */
export function iconButton(name, label, { cls = 'icon-btn', text = false, onclick } = {}) {
  const b = h('button', { type: 'button', class: cls, 'aria-label': label, title: label, onclick }, icon(name), text ? h('span', {}, label) : null);
  return b;
}

/**
 * While a full-screen layer (the reader, the welcome) is open, what lies behind it is out of
 * reach of the keyboard and of screen readers, the same as it is out of sight.
 */
export function holdBehind(on, extra = []) {
  for (const sel of ['.appbar', '.tabs', '#banner', '#main', ...extra]) {
    const el = document.querySelector(sel);
    if (el) el.inert = on;
  }
}
