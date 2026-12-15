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

export const pct = (x) => Math.round((x || 0) * 100);
export const clock = (sec) => { sec = Math.max(0, Math.round(sec)); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; };
export const minutes = (sec) => { const m = Math.max(1, Math.round(sec / 60)); return `about ${m} min`; };

export function ago(ts) {
  const m = Math.max(1, Math.round((Date.now() - ts) / 60000));
  if (m < 60) return `${m}m ago`;
  const hrs = Math.round(m / 60);
  return hrs < 24 ? `${hrs}h ago` : `${Math.round(hrs / 24)}d ago`;
}

export async function api(path) {
  const res = await fetch(path);
  if (res.status === 401) { location.href = '/login'; throw new Error('sign in required'); }
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

// Icons are fixed strings from this file only (never story text).
const ICONS = {
  play: '<path d="M8 5v14l11-7z"/>',
  pause: '<path d="M6 5h4v14H6zM14 5h4v14h-4z"/>',
  prev: '<path d="M6 5h2v14H6zM20 5v14L9 12z"/>',
  next: '<path d="M16 5h2v14h-2zM4 5l11 7-11 7z"/>',
  save: '<path d="M6 3h12v18l-6-4-6 4z" fill="none" stroke="currentColor" stroke-width="2"/>',
  saved: '<path d="M6 3h12v18l-6-4-6 4z"/>',
  sound: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 8a5 5 0 010 8" fill="none" stroke="currentColor" stroke-width="2"/>',
  muted: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9l5 6M21 9l-5 6" fill="none" stroke="currentColor" stroke-width="2"/>',
  full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none" stroke="currentColor" stroke-width="2"/>',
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

/** The one-line verification status, identical in every format. Returns { text, kind }. */
export function statusOf(s) {
  if (s.status === 'confirmed') return { kind: 'confirmed', short: 'Confirmed', text: `✓ Confirmed · ${s.independentSources} sources` };
  if (s.status === 'official') return { kind: 'official', short: 'Direct from source', text: `Direct from source · ${s.leadSource}` };
  return { kind: 'developing', short: 'Not yet verified', text: s.independentSources === 1 ? 'Developing · single source' : `Developing · ${s.independentSources} sources, not verified` };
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

/** Which sentence of the narration is being spoken at this point (drives captions). */
export function captionAt(text, fraction) {
  const parts = text.split(/(?<=[.!?…]["”']?)\s+(?=[A-Z0-9"“(])/);
  const target = fraction * text.length;
  let run = 0;
  for (const p of parts) { run += p.length + 1; if (target < run) return p; }
  return parts.at(-1) || '';
}
