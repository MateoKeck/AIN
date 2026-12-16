// The editor console: corrections, removals, publishers, invites and costs, from a browser.
// It only calls the admin API. The admin token is exchanged once for a short-lived HttpOnly
// session and is never kept by this page.
import { h, fill } from './dom.js';

const $ = (id) => document.getElementById(id);
const TABS = ['stories', 'removed', 'publishers', 'invites', 'costs'];
const state = { tab: 'stories', filter: '', library: null, publishers: null, invites: null, costs: null, newCode: null, loading: 0 };

const when = (t) => (t ? new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'never');
const day = (t) => (t ? new Date(t).toLocaleDateString([], { dateStyle: 'medium' }) : 'never');
const money = (n) => (n == null ? 'not enough data' : n < 0.01 && n > 0 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`);
const count = (n, one, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;

class Locked extends Error {}

/**
 * `current`: for a page load, says whether that load still owns the page. A load that has been
 * superseded must not send the editor to sign in or reopen the token gate: by the time its
 * answer arrives they may have signed in again and a newer load may have succeeded.
 */
async function call(path, { body, method, current } = {}) {
  let res;
  try {
    res = await fetch(path, { method: method || (body ? 'POST' : 'GET'), headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  } catch { throw new Error('Could not reach the server. Check your connection.'); }
  if (current && !current() && (res.status === 401 || res.status === 403)) throw new Locked('superseded');
  if (res.status === 401) { location.href = '/login'; throw new Locked('Sign in to the app first.'); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 403 && path !== '/api/admin/session') { showGate('signin', 'Your editor session has ended. Enter the admin token again.'); throw new Locked('locked'); }
  if (!res.ok) throw Object.assign(new Error(data.error || `That did not work (${res.status}).`), { status: res.status });
  return data;
}

// ---- status line ---------------------------------------------------------------------
let statusTimer = null;
function say(text, kind = 'ok') {
  const el = $('edStatus');
  clearTimeout(statusTimer);
  el.textContent = text;
  el.className = 'ed-status ' + kind;
  el.hidden = !text;
  if (text && kind === 'ok') statusTimer = setTimeout(() => { el.hidden = true; }, 6000);
}
/** Run one editor action: report what happened, and never leave a rejected promise behind. */
async function act(fn, done) {
  try {
    const out = await fn();
    if (done) say(typeof done === 'function' ? done(out) : done);
    return out;
  } catch (e) {
    if (!(e instanceof Locked)) say(e.message, 'bad');
    return null;
  }
}

// ---- confirm dialog ------------------------------------------------------------------
function confirmAction(title, text, label) {
  const dlg = $('edConfirm');
  $('edConfirmTitle').textContent = title;
  $('edConfirmText').textContent = text;
  $('edConfirmOk').textContent = label;
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true });
    dlg.returnValue = 'cancel'; // Escape closes without a button, and must not reuse the last answer
    dlg.showModal();
  });
}

// ---- sign-in gate --------------------------------------------------------------------
function showGate(mode, text) {
  $('edConsole').hidden = true;
  $('edSignOut').hidden = true;
  $('edGate').hidden = false;
  $('edGateText').textContent = text;
  $('edTokenForm').hidden = mode !== 'signin';
  if (mode === 'signin') { $('edToken').value = ''; $('edToken').focus(); }
}

$('edTokenForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const error = $('edTokenError');
  const button = e.target.querySelector('button');
  error.hidden = true;
  button.disabled = true;
  try {
    await call('/api/admin/session', { body: { token: $('edToken').value } });
    $('edToken').value = '';
    await openConsole();
  } catch (err) {
    if (!(err instanceof Locked)) { error.textContent = err.message; error.hidden = false; }
  }
  button.disabled = false;
});

$('edSignOut').addEventListener('click', async () => {
  // Only once the server has ended the session: if the request failed, the browser still holds a
  // valid session, and saying "locked" would be untrue. The error stays on screen instead.
  if (!(await act(() => call('/api/admin/session', { method: 'DELETE' })))) return;
  for (const k of ['library', 'publishers', 'invites', 'costs', 'newCode']) state[k] = null;
  fill($('edPanel'));
  showGate('signin', 'The console is locked on this browser. Enter the admin token to open it again.');
});

// ---- loading -------------------------------------------------------------------------
// Each loader returns what it fetched; `load` puts it into the shared state only if it is still the newest request.
const LOADERS = {
  stories: async (current) => { const [library, publishers] = await Promise.all([call('/api/admin/library', { current }), call('/api/admin/publishers', { current }).then((r) => r.publishers)]); return { library, publishers }; },
  removed: async (current) => ({ library: await call('/api/admin/library', { current }) }),
  publishers: async (current) => ({ publishers: (await call('/api/admin/publishers', { current })).publishers }),
  invites: async (current) => ({ invites: await call('/api/admin/invites', { current }) }),
  costs: async (current) => ({ costs: await call('/api/admin/costs?days=30', { current }) }),
};
async function load(tab = state.tab) {
  const mine = ++state.loading;
  let got;
  // Only the newest load speaks: a superseded one must not put its error above another tab's panel.
  try { got = await LOADERS[tab](() => mine === state.loading); } catch (e) { if (mine === state.loading && !(e instanceof Locked)) say(e.message, 'bad'); return; }
  // A newer load has the page now. An older answer must not replace what that one fetched, or a
  // story an editor has just removed could be listed again.
  if (mine !== state.loading) return;
  Object.assign(state, got);
  if (tab === state.tab) render();
}

function selectTab(tab, { focus = false } = {}) {
  state.tab = TABS.includes(tab) ? tab : 'stories';
  for (const b of document.querySelectorAll('.ed-tabs [role=tab]')) {
    const on = b.dataset.tab === state.tab;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
    if (on && focus) b.focus();
  }
  $('edPanel').setAttribute('aria-labelledby', 'edTab-' + state.tab);
  history.replaceState(null, '', '#' + state.tab);
  render();
  load();
}
document.querySelector('.ed-tabs').addEventListener('click', (e) => { const b = e.target.closest('[role=tab]'); if (b) selectTab(b.dataset.tab); });
document.querySelector('.ed-tabs').addEventListener('keydown', (e) => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (!step) return;
  e.preventDefault();
  selectTab(TABS[(TABS.indexOf(state.tab) + step + TABS.length) % TABS.length], { focus: true });
});

// ---- panels --------------------------------------------------------------------------
const loadingNote = () => h('p', { class: 'muted' }, 'Loading…');
const badge = (text, kind = '') => h('span', { class: 'ed-badge ' + kind }, text);

function storiesPanel() {
  if (!state.library) return loadingNote();
  const { stats, stories } = state.library;
  const q = state.filter.trim().toLowerCase();
  const shown = q ? stories.filter((s) => `${s.headline} ${s.id} ${(s.groups || []).map((g) => `${g} ${publisherName(g)}`).join(' ')}`.toLowerCase().includes(q)) : stories;
  const list = h('ul', { class: 'ed-list' }, shown.map((s) => h('li', {},
    h('div', { class: 'ed-item' },
      h('strong', {}, s.headline),
      h('span', { class: 'ed-meta' },
        s.corrected ? badge('Corrected', 'warn') : null,
        s.version > 1 ? badge(`Version ${s.version}`) : null,
        h('span', {}, (s.groups || []).map(publisherName).join(', ') || 'no publisher on record'),
        h('span', {}, count(s.impressions || 0, 'view')),
        h('span', {}, `seen ${when(s.lastSeenAt)}`),
        h('code', {}, s.id))),
    h('div', { class: 'ed-actions' },
      h('button', { type: 'button', class: 'pill-btn', onclick: () => openCorrect(s.id) }, s.corrected ? 'Edit correction' : 'Correct'),
      s.corrected ? h('button', { type: 'button', class: 'pill-btn', onclick: () => liftCorrection(s) }, 'Lift correction') : null,
      h('button', { type: 'button', class: 'pill-btn danger', onclick: () => removeStory(s) }, 'Remove')))));
  const search = h('input', { type: 'search', class: 'ed-search', placeholder: 'Find a story by headline, publisher or id', 'aria-label': 'Find a story', value: state.filter,
    oninput: (e) => { state.filter = e.target.value; const at = e.target.selectionStart; render(); const again = document.querySelector('.ed-search'); again.focus(); again.setSelectionRange(at, at); } });
  return [
    h('div', { class: 'ed-figures' },
      figure(stats.written, 'stories written'), figure(stats.aiWritten, 'written by AI'), figure(stats.corrected, 'corrected'),
      figure(stats.removedStories, 'removed'), figure(stats.impressions, 'views in all')),
    search,
    stories.length === 200 ? h('p', { class: 'muted' }, 'Showing the 200 most recent stories.') : null,
    shown.length ? list : h('p', { class: 'empty' }, q ? 'No story matches that.' : 'The library is empty. Stories appear here after the first refresh.'),
  ];
}
const publisherName = (group) => state.publishers?.find((p) => p.group === group)?.name || group;
const figure = (n, label) => h('div', { class: 'ed-figure' }, h('strong', {}, typeof n === 'number' ? n.toLocaleString() : n), h('span', {}, label));

function removedPanel() {
  if (!state.library) return loadingNote();
  const removed = [...state.library.removed].sort((a, b) => b.at - a.at);
  if (!removed.length) return h('p', { class: 'empty' }, 'No story has been removed.');
  return [
    h('p', { class: 'muted' }, 'A removed story stays out of every format, along with any later report on it, until it is restored or the retention period ends.'),
    h('ul', { class: 'ed-list' }, removed.map((r) => h('li', {},
      h('div', { class: 'ed-item' },
        h('strong', {}, r.title || 'Story ' + r.id),
        h('span', { class: 'ed-meta' }, h('span', {}, `removed ${when(r.at)}`), h('span', {}, count(r.reports, 'report') + ' held back'), r.until ? h('span', {}, `returns ${when(r.until)}`) : null, h('code', {}, r.id))),
      h('div', { class: 'ed-actions' }, h('button', { type: 'button', class: 'pill-btn', onclick: () => restoreStory(r) }, 'Restore'))))),
  ];
}

function publishersPanel() {
  if (!state.publishers) return loadingNote();
  return [
    h('p', { class: 'muted' }, 'Removing a publisher deletes everything that came only from it, rewrites stories it contributed to, deletes its pictures and audio, and stops it being fetched again.'),
    h('ul', { class: 'ed-list' }, state.publishers.map((p) => h('li', {},
      h('div', { class: 'ed-item' },
        h('strong', {}, p.name),
        h('span', { class: 'ed-meta' },
          p.blocked ? badge('Blocked', 'bad') : null,
          h('span', {}, p.kind === 'data' ? 'data source' : p.kind === 'unlisted' ? 'not in the source list' : count(p.feeds, 'feed')),
          h('span', {}, count(p.stories, 'story', 'stories') + ' in the library'),
          h('code', {}, p.group))),
      h('div', { class: 'ed-actions' },
        p.blocked
          ? h('button', { type: 'button', class: 'pill-btn', onclick: () => unblockPublisher(p) }, 'Unblock')
          : h('button', { type: 'button', class: 'pill-btn danger', onclick: () => removePublisher(p) }, 'Remove and block'))))),
  ];
}

function invitesPanel() {
  if (!state.invites) return loadingNote();
  const { invites, signInRequired } = state.invites;
  const name = h('input', { type: 'text', id: 'edInviteName', maxlength: '60', required: true, placeholder: 'Their name', autocomplete: 'off' });
  const form = h('form', { class: 'ed-invite-form', onsubmit: (e) => { e.preventDefault(); createInvite(name.value, e.target.querySelector('button')); } },
    h('label', { for: 'edInviteName' }, 'Invite someone'), name, h('button', { type: 'submit', class: 'primary' }, 'Make a code'));
  const fresh = state.newCode && h('div', { class: 'ed-code', role: 'group', 'aria-label': 'New invite code' },
    h('p', {}, `Code for ${state.newCode.name}. It is shown only this once, so send it to them now.`),
    h('div', { class: 'ed-code-row' },
      h('code', { id: 'edNewCode' }, state.newCode.code),
      h('button', { type: 'button', class: 'pill-btn', onclick: copyCode }, 'Copy'),
      h('button', { type: 'button', class: 'text-btn', onclick: () => { state.newCode = null; render(); } }, 'Done')));
  return [
    signInRequired ? null : h('p', { class: 'warn-note' }, 'No ACCESS_CODE is set, so the app answers on this computer only and asks nobody to sign in. Invite codes start to matter once ACCESS_CODE is set.'),
    form, fresh,
    invites.length
      ? h('ul', { class: 'ed-list' }, invites.map((i) => h('li', { class: i.revokedAt ? 'ed-off' : '' },
        h('div', { class: 'ed-item' },
          h('strong', {}, i.name),
          h('span', { class: 'ed-meta' },
            i.revokedAt ? badge('Revoked', 'bad') : i.lastOpenedAt ? badge('Active', 'ok') : badge('Not opened yet'),
            h('span', {}, `invited ${day(i.createdAt)}`),
            h('span', {}, i.lastOpenedAt ? `last opened ${when(i.lastOpenedAt)}` : 'has not opened an edition'),
            i.daysOpened ? h('span', {}, `opened on ${count(i.daysOpened, 'day')}`) : null,
            i.revokedAt ? h('span', {}, `revoked ${day(i.revokedAt)}`) : null)),
        h('div', { class: 'ed-actions' }, i.revokedAt ? null : h('button', { type: 'button', class: 'pill-btn danger', onclick: () => revokeInvite(i) }, 'Revoke')))))
      : h('p', { class: 'empty' }, 'Nobody has been invited yet.'),
    h('p', { class: 'muted' }, 'This shows that someone opened their edition and on which days. What they read is never recorded.'),
  ];
}

function costsPanel() {
  if (!state.costs) return loadingNote();
  const c = state.costs;
  const perUser = c.unit.estMonthlyCostPerActiveUser;
  const target = c.targets.freeUserMonthly;
  const rows = [['Writing (AI text)', c.cost.text], ['Voice', c.cost.audio], ['Video', c.cost.video], ['Storage', c.cost.storage], ['Bandwidth', c.cost.bandwidth]];
  const hit = Object.entries(c.cacheHitRatePct).filter(([, v]) => v != null);
  return [
    h('p', { class: 'muted' }, c.window.days ? `The last ${count(c.window.days, 'day')} with recorded use (${c.window.from} to ${c.window.to}). Prices are provisional list prices: check them against your invoices.` : 'No use has been recorded yet.'),
    h('div', { class: 'ed-figures' },
      figure(money(c.cost.total), 'spent in this period'),
      figure(money(perUser), 'per active reader, per month'),
      figure(`$${target.toFixed(2)} / $${c.targets.premiumUserMonthly.toFixed(2)}`, 'targets: free / premium'),
      figure(c.unit.activeUserDays, 'reader-days'),
      figure(c.reuse.uniqueStoriesGenerated, 'stories written'),
      figure(c.reuse.impressionsPerGeneratedStory ?? 'none yet', 'views per story written')),
    perUser != null ? h('p', { class: perUser <= target ? 'ed-verdict ok' : 'ed-verdict warn' }, perUser <= target ? 'Within the free-tier target.' : perUser <= c.targets.premiumUserMonthly ? 'Above the free-tier target, within the premium target.' : 'Above both targets at this audience size.') : null,
    h('h2', {}, 'Where it goes'),
    h('table', { class: 'ed-table' }, h('tbody', {}, rows.map(([label, v]) => h('tr', {}, h('th', { scope: 'row' }, label), h('td', {}, money(v)))))),
    c.projection ? [h('h2', {}, 'Per reader, per month, as the audience grows'),
      h('table', { class: 'ed-table' }, h('tbody', {}, [['100 readers', c.projection.users100], ['1,000 readers', c.projection.users1k], ['10,000 readers', c.projection.users10k], ['100,000 readers', c.projection.users100k]].map(([label, v]) => h('tr', {}, h('th', { scope: 'row' }, label), h('td', {}, money(v))))))] : null,
    hit.length ? [h('h2', {}, 'Reuse'), h('table', { class: 'ed-table' }, h('tbody', {}, hit.map(([k, v]) => h('tr', {}, h('th', { scope: 'row' }, `${k[0].toUpperCase()}${k.slice(1)} served from cache`), h('td', {}, `${v}%`)))))] : null,
    h('h2', {}, 'Ways to spend less'),
    h('ul', { class: 'ed-notes' }, c.opportunities.map((o) => h('li', {}, o))),
  ];
}

const PANELS = { stories: storiesPanel, removed: removedPanel, publishers: publishersPanel, invites: invitesPanel, costs: costsPanel };
function render() { fill($('edPanel'), PANELS[state.tab]()); }

// ---- actions -------------------------------------------------------------------------
async function removeStory(s) {
  if (!(await confirmAction('Remove this story?', `“${s.headline}” will leave Read, Listen, Watch and Scroll for every reader, and later reports on it will be held back too. You can restore it from the Removed tab.`, 'Remove story'))) return;
  await act(() => call('/api/admin/remove-story', { body: { id: s.id } }), 'Story removed.');
  load();
}
async function restoreStory(r) {
  await act(() => call('/api/admin/restore-story', { body: { id: r.id } }), 'Story restored. It is back in the edition if its reports are still in the feeds.');
  load();
}
async function liftCorrection(s) {
  if (!(await confirmAction('Lift the correction?', `Readers will see the newsroom’s own text for “${s.headline}” again, without the correction note.`, 'Lift correction'))) return;
  await act(() => call('/api/admin/correct', { body: { id: s.id, clear: true } }), 'Correction lifted.');
  load();
}
async function removePublisher(p) {
  if (!(await confirmAction(`Remove ${p.name}?`, `Everything that came only from ${p.name} is deleted now, stories it contributed to are rewritten without it, and it will not be fetched again until you unblock it.`, 'Remove and block'))) return;
  await act(() => call('/api/admin/remove-publisher', { body: { group: p.group } }), (out) => `${p.name} removed: ${count(out.storiesRemoved, 'story', 'stories')} deleted, ${count(out.storiesToRewrite, 'story', 'stories')} to rewrite.`);
  load();
}
async function unblockPublisher(p) {
  await act(() => call('/api/admin/unblock-publisher', { body: { group: p.group } }), `${p.name} unblocked. Its reports return with the next refresh.`);
  load();
}
async function createInvite(name, button) {
  button.disabled = true;
  const out = await act(() => call('/api/admin/invite', { body: { name } }));
  button.disabled = false;
  if (!out) return;
  state.newCode = { name: out.invite.name, code: out.code };
  say('');
  render(); // the code is shown now: it exists only here, and a failed refresh of the list must not hide it
  await load();
}
async function copyCode() {
  try { await navigator.clipboard.writeText(state.newCode.code); say('Code copied.'); }
  catch { say('Could not copy. Select the code and copy it by hand.', 'bad'); }
}
async function revokeInvite(i) {
  if (!(await confirmAction(`Revoke ${i.name}’s code?`, `${i.name} is signed out on their next request and the code stops working. An edition already saved on their device for offline reading stays there. This cannot be undone; you can invite them again with a new code.`, 'Revoke code'))) return;
  await act(() => call('/api/admin/revoke-invite', { body: { id: i.id } }), `${i.name}’s code is revoked.`);
  load();
}

// ---- correction dialog ---------------------------------------------------------------
let correcting = null;
async function openCorrect(id) {
  const story = await act(() => call('/api/admin/story?id=' + encodeURIComponent(id)));
  if (!story) return;
  correcting = story;
  $('edCorrectError').hidden = true;
  fill($('edCorrectNow'),
    h('div', { class: 'kicker' }, story.correction ? 'What readers see now (corrected)' : 'What readers see now'),
    h('h3', { class: 'ed-now-head' }, story.headline),
    h('p', {}, story.summary),
    story.correction ? h('p', { class: 'muted' }, `Newsroom text: ${story.newsroom.summary}`) : null);
  $('edNote').value = story.correction?.note || '';
  $('edHeadline').value = story.correction?.fields.includes('headline') ? story.headline : '';
  $('edSummary').value = story.correction?.fields.includes('summary') ? story.summary : '';
  $('edCorrect').showModal();
  $('edNote').focus();
}
$('edCorrectForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const note = $('edNote').value.trim();
  const error = $('edCorrectError');
  if (!note) { error.textContent = 'Say what was wrong: readers see this note.'; error.hidden = false; return; }
  const button = e.target.querySelector('button[type=submit]');
  button.disabled = true;
  try {
    await call('/api/admin/correct', { body: { id: correcting.id, note, headline: $('edHeadline').value, summary: $('edSummary').value } });
    $('edCorrect').close();
    say('Correction published. Readers see it on their next request.');
    load();
  } catch (err) {
    if (err instanceof Locked) $('edCorrect').close();
    else { error.textContent = err.message; error.hidden = false; }
  }
  button.disabled = false;
});
document.querySelectorAll('dialog [data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));

// ---- start ---------------------------------------------------------------------------
async function openConsole() {
  $('edGate').hidden = true;
  $('edConsole').hidden = false;
  $('edSignOut').hidden = false;
  selectTab(location.hash.slice(1));
}

async function main() {
  try {
    const brand = (await (await fetch('/api/config')).json()).brand;
    if (brand?.name) { document.querySelectorAll('[data-brand=name]').forEach((el) => { el.textContent = brand.name; }); document.title = `${brand.name}: Editor`; }
  } catch { /* the name in the page is fine */ }
  try {
    const { signedIn } = await call('/api/admin/session');
    if (signedIn) return openConsole();
    showGate('signin', 'Corrections, removals, publishers, invites and costs. Enter the admin token to open it. This browser is then trusted for eight hours.');
  } catch (e) {
    if (e instanceof Locked) return;
    showGate('off', e.status === 404
      ? 'Editorial controls are switched off. Set ADMIN_TOKEN (12 or more characters) in .env and restart the server to use this page.'
      : e.message);
  }
}
main();
