'use strict';
/* TCM — radio theatre archive player.
   The audio stays on the rig (TCM Live.exe) and streams from its folder through Tailscale Funnel.
   Playlists, resume positions and settings live only in this browser (localStorage). */

const $ = (s, r = document) => r.querySelector(s);

// On the rig itself (its Funnel link or localhost) the API is same-origin; on bootybay.quest it's the rig.
const RIG = /\.ts\.net$|^localhost$|^127\.0\.0\.1$/.test(location.hostname)
  ? '' : 'https://therig.tailc43328.ts.net:10000';
const PAGE = 150;

const audio = $('#audio');
const playBtn = $('#play');
const statusEl = $('#status');
const seekEl = $('#seek');
const listEl = $('#list');
const moreEl = $('#more');
const rigEl = $('#rig');
const sheet = $('#sheet');

/* ---------- storage (this device only) ---------- */
const store = {
  get(key, fallback) {
    try { const v = localStorage.getItem('tcm.' + key); return v == null ? fallback : JSON.parse(v); }
    catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem('tcm.' + key, JSON.stringify(value)); } catch { /* private mode / full */ }
  },
};

let tracks = [];                 // [{id, a, t, y, s, f, key}] everything on the rig
let archive = [];                // top-level recordings only (no folder)
const byId = new Map();
let playlists = store.get('playlists', []);   // [{id, name, items: [trackId], created}]
let positions = store.get('pos', {});         // trackId -> [seconds, duration]
let view = 'lib';
let openPl = null;               // playlist id shown in detail
let query = '';
let sortBy = store.get('sort', 'author');
let shown = [];                  // current filtered+sorted library list
let limit = PAGE;
let selecting = false;
const selected = new Set();
let queue = [];                  // ids
let qi = -1;
let queueLabel = '';
let current = null;              // track
let wantPlay = false;
let pendingSeek = 0;
let sheetIds = [];

/* ---------- helpers ---------- */
const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const uid = () => Math.random().toString(36).slice(2, 10);
const fmt = (sec) => {
  if (!isFinite(sec) || sec < 0) sec = 0;
  sec = Math.floor(sec);
  const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
};
const mb = (b) => (b / 1048576).toFixed(0) + ' MB';
// Folder a recording sits in ("" = top level). The collection's own top folder is dropped when there is a deeper one.
const where = (t) => { const p = (t.f || '').split(' › ').filter(Boolean); return p.slice(p.length > 1 ? 1 : 0).join(' › '); };
const who = (t) => [t.a, where(t)].filter(Boolean).join(' · ');
const label = (t) => (t.a ? t.a + ' · ' : '') + (where(t) ? where(t) + ' · ' : '') + (t.y || 'year unknown');
let toastTimer = 0;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}
function setStatus(text, cls = '') {
  statusEl.textContent = text;
  statusEl.className = 'status' + (cls ? ' ' + cls : '');
}
function savePlaylists() { store.set('playlists', playlists); $('#n-pl').textContent = playlists.length; }

/* ---------- logo (same file as the bay card) ---------- */
fetch('icons/tcm.svg').then((r) => r.text()).then((svg) => {
  $('#logo-well').innerHTML = svg.replace(/__UID__/g, 'hd');
}).catch(() => {});

/* ---------- library from the rig ---------- */
async function loadLibrary() {
  rigEl.className = 'rig';
  rigEl.textContent = 'Reaching the rig…';
  try {
    const res = await fetch(RIG + '/api/library', { cache: 'no-cache' });
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    tracks = data.items.map((t) => ({ ...t, key: fold(t.a + ' ' + t.t + ' ' + t.y + ' ' + (t.f || '')) }));
    byId.clear();
    tracks.forEach((t) => byId.set(t.id, t));
    rigEl.className = 'rig ok';
    archive = tracks.filter((t) => !t.f);   // the Archive is the top-level radio theatre; subfolders live in Collections
    rigEl.textContent = archive.length + ' stories on the rig';
    $('#n-lib').textContent = archive.length;
    buildCollections();
    renderLibrary(true);
    if (view === 'pl') renderPlaylists();
    if (view === 'col') renderCollections();
    restoreLast();
  } catch {
    rigEl.className = 'rig off';
    rigEl.innerHTML = 'The rig is offline right now. <button class="chip" type="button">Try again</button>'
      + (RIG ? '<br><small>On a device in the rig’s Tailscale network? Allow “local network access” when asked, or <a href="'
        + RIG + '/">open the rig’s own link</a>.</small>' : '');
    rigEl.querySelector('button').onclick = loadLibrary;
    listEl.innerHTML = '';
    if (view === 'pl') renderPlaylists();
    if (view === 'col') renderCollections();
  }
}

/* ---------- library view ---------- */
const natural = new Intl.Collator('ro', { numeric: true, sensitivity: 'base' });
const byTitle = (x, y) => natural.compare(x.t, y.t) || natural.compare(x.f || '', y.f || '');
const sorters = {
  author: null, // server order: author, then folder, then title
  title: (x, y) => byTitle(x, y),
  old: (x, y) => (x.y || '9999').localeCompare(y.y || '9999') || byTitle(x, y),
  new: (x, y) => (y.y || '0').localeCompare(x.y || '0') || byTitle(x, y),
};

function filtered() {
  const words = fold(query).split(/\s+/).filter(Boolean);
  let out = words.length ? archive.filter((t) => words.every((w) => t.key.includes(w))) : archive.slice();
  if (sorters[sortBy]) out.sort(sorters[sortBy]);
  return out;
}

function progressOf(id) {
  const p = positions[id];
  return p && p[1] ? Math.min(1, p[0] / p[1]) : 0;
}

function trackRow(t, opts = {}) {
  const li = document.createElement('li');
  li.className = 'row';
  li.dataset.id = t.id;
  if (current && current.id === t.id) li.classList.add('playing');
  if (selected.has(t.id) && !opts.inPlaylist) li.classList.add('sel');

  if (!opts.inPlaylist && !opts.inCol) {
    const check = document.createElement('span');
    check.className = 'check';
    li.appendChild(check);
  }
  const text = document.createElement('div');
  text.className = 'text';
  const title = document.createElement('div');
  title.className = 'title';
  title.textContent = t.t;
  const meta = document.createElement('div');
  meta.className = 'meta';
  meta.textContent = opts.inCol
    ? [t.a, (t.f || '').split(SEP).filter((x) => DISC.test(x.trim())).pop(), mb(t.s)].filter(Boolean).join(' · ')
    : (who(t) || 'Unknown author') + ' · ' + mb(t.s);
  if (t.f) meta.title = t.f;
  const prog = progressOf(t.id);
  if (prog >= 0.95) {
    const h = document.createElement('span');
    h.className = 'heard';
    h.textContent = '✓ heard';
    meta.appendChild(h);
  }
  text.append(title, meta);
  if (prog > 0.01 && prog < 0.95) {
    const bar = document.createElement('div');
    bar.className = 'bar';
    bar.innerHTML = '<i style="width:' + (prog * 100).toFixed(1) + '%"></i>';
    text.appendChild(bar);
  }
  const year = document.createElement('span');
  year.className = 'year';
  year.textContent = t.y || '—';
  li.append(text, year);

  if (opts.inPlaylist) {
    const up = iconBtn('↑', 'Move up', 'up');
    const down = iconBtn('↓', 'Move down', 'down');
    const del = iconBtn('✕', 'Remove from playlist', 'remove');
    up.disabled = opts.index === 0;
    down.disabled = opts.index === opts.count - 1;
    li.append(up, down, del);
  } else {
    li.append(iconBtn('+', 'Add to a playlist', 'add'));
  }
  return li;
}

function iconBtn(text, aria, act) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'icon-btn';
  b.textContent = text;
  b.dataset.act = act;
  b.setAttribute('aria-label', aria);
  b.title = aria;
  return b;
}

function renderLibrary(reset) {
  if (reset) { shown = filtered(); limit = PAGE; }
  listEl.textContent = '';
  const frag = document.createDocumentFragment();
  shown.slice(0, limit).forEach((t) => frag.appendChild(trackRow(t)));
  listEl.appendChild(frag);
  $('#lib-title').textContent = query
    ? shown.length + (shown.length === 1 ? ' match' : ' matches')
    : 'All stories';
  moreEl.hidden = shown.length <= limit;
  moreEl.textContent = 'Show more (' + (shown.length - limit) + ' left)';
  if (!shown.length && tracks.length) {
    listEl.innerHTML = '<li class="empty">Nothing matches “' + query.replace(/[<>&]/g, '') + '”.</li>';
  }
}

listEl.addEventListener('click', (e) => {
  const li = e.target.closest('.row');
  if (!li) return;
  const id = li.dataset.id;
  const act = e.target.closest('button')?.dataset.act;
  if (act === 'add') { openSheet([id]); return; }
  if (selecting) { toggleSel(id, li); return; }
  const ids = shown.map((t) => t.id);
  startQueue(ids, ids.indexOf(id), query ? 'Search results' : 'Archive');
});

moreEl.onclick = () => { limit += PAGE * 2; renderLibrary(false); };

let searchTimer = 0;
$('#q').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    query = e.target.value.trim();
    if (view !== 'lib') switchView('lib');
    renderLibrary(true);
  }, 120);
});
const sortEl = $('#sort');
sortEl.value = sortBy;
sortEl.onchange = () => { sortBy = sortEl.value; store.set('sort', sortBy); renderLibrary(true); };

/* ---------- multi-select ---------- */
function setSelecting(on) {
  selecting = on;
  if (!on) selected.clear();
  document.body.classList.toggle('selecting', on);
  $('#view-lib').classList.toggle('selecting', on);
  $('#select-mode').setAttribute('aria-pressed', String(on));
  $('#select-mode').textContent = on ? 'Done' : 'Select';
  updateSelbar();
  renderLibrary(false);
}
function toggleSel(id, li) {
  if (selected.has(id)) selected.delete(id); else selected.add(id);
  li.classList.toggle('sel', selected.has(id));
  updateSelbar();
}
function updateSelbar() {
  $('#selbar').hidden = !selecting;
  $('#sel-count').textContent = selected.size + ' selected';
  $('#sel-add').disabled = !selected.size;
}
$('#select-mode').onclick = () => setSelecting(!selecting);
$('#sel-clear').onclick = () => { selected.clear(); updateSelbar(); renderLibrary(false); };
$('#sel-all').onclick = () => { shown.forEach((t) => selected.add(t.id)); updateSelbar(); renderLibrary(false); };
$('#sel-add').onclick = () => { if (selected.size) openSheet([...selected]); };

/* ---------- add-to-playlist sheet ---------- */
function openSheet(ids) {
  sheetIds = ids;
  $('#sheet-title').textContent = ids.length === 1
    ? 'Add “' + (byId.get(ids[0])?.t || 'story') + '”'
    : 'Add ' + ids.length + ' stories';
  const ul = $('#sheet-list');
  ul.textContent = '';
  playlists.forEach((p) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = p.name;
    const small = document.createElement('small');
    small.textContent = p.items.length + ' stories';
    b.appendChild(small);
    b.onclick = () => { addTo(p, sheetIds); sheet.close(); };
    li.appendChild(b);
    ul.appendChild(li);
  });
  $('#sheet-name').value = '';
  if (typeof sheet.showModal === 'function') sheet.showModal(); else sheet.setAttribute('open', '');
  if (!playlists.length) $('#sheet-name').focus();
}
function createPlaylist(name) {
  const p = { id: uid(), name: name.slice(0, 60), items: [], created: Date.now() };
  playlists.push(p);
  savePlaylists();
  return p;
}
function addTo(p, ids) {
  const have = new Set(p.items);
  const fresh = ids.filter((id) => !have.has(id));
  p.items.push(...fresh);
  savePlaylists();
  toast(fresh.length
    ? 'Added ' + fresh.length + (fresh.length === 1 ? ' story' : ' stories') + ' to “' + p.name + '”'
    : 'Already in “' + p.name + '”');
  if (selecting) setSelecting(false);
  if (view === 'pl') renderPlaylists();
}
function sheetCreate() {
  const name = $('#sheet-name').value.trim();
  if (!name) { $('#sheet-name').focus(); return; }
  addTo(createPlaylist(name), sheetIds);
  sheet.close();
}
$('#sheet-create').onclick = sheetCreate;
$('#sheet-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); sheetCreate(); } });

/* ---------- views ---------- */
const VIEWS = ['lib', 'col', 'pl'];
function switchView(v) {
  view = v;
  VIEWS.forEach((k) => {
    const on = k === v;
    $('#tab-' + k).classList.toggle('on', on);
    $('#tab-' + k).setAttribute('aria-selected', String(on));
    $('#view-' + k).hidden = !on;
  });
  if (v !== 'lib' && selecting) setSelecting(false);
  if (v === 'pl') renderPlaylists();
  if (v === 'col') renderCollections();
}
VIEWS.forEach((k) => { $('#tab-' + k).onclick = () => switchView(k); });

/* ---------- collections: every subfolder on the rig is a ready-made playlist ----------
   Folders like "CD 03" are merged into the book above them, and a folder of one-file books
   (one subfolder per book, e.g. The Witcher) becomes one collection. Order is natural by folder, then file. */
const DISC = /^(cd|disc|disk|part|partea|vol(ume)?)[\s._-]*\d+$/i;
let collections = [];            // [{key, series, name, items: [id], bytes}]
let openCol = null;              // key of the collection shown in detail
const SEP = ' › ';
const fileName = (t) => (t.a ? t.a + ' - ' : '') + t.t;
const tidySeries = (s) => s
  .replace(/[\s_-]*(audiobooks?|filelist)\s*$/i, '')
  .replace(/\s*\(full collection\)\s*$/i, '')
  .replace(/(?<=\S)-(?=The\b)/g, ' — ')
  .trim();
const tidyName = (s) => s.replace(/^\d+\s*-\s*/, '').replace(/_ /g, ': ').trim();

function buildCollections() {
  const groups = new Map();      // folder path -> tracks
  const put = (k, list) => { if (!groups.has(k)) groups.set(k, []); groups.get(k).push(...list); };
  for (const t of tracks) {
    if (!t.f) continue;          // top-level recordings stay in the archive only
    const parts = t.f.split(SEP);
    while (parts.length > 1 && DISC.test(parts[parts.length - 1].trim())) parts.pop();
    put(parts.join(SEP), [t]);
  }
  const singles = new Map();     // parent -> one-file child folders
  for (const [k, list] of groups) {
    if (list.length !== 1 || !k.includes(SEP)) continue;
    const parent = k.slice(0, k.lastIndexOf(SEP));
    if (!singles.has(parent)) singles.set(parent, []);
    singles.get(parent).push(k);
  }
  for (const [parent, keys] of singles) {
    if (keys.length < 2) continue;
    keys.forEach((k) => { put(parent, groups.get(k)); groups.delete(k); });
  }
  collections = [...groups].map(([key, list]) => {
    list.sort((x, y) => natural.compare(x.f, y.f) || natural.compare(fileName(x), fileName(y)));
    const parts = key.split(SEP);
    return {
      key,
      series: tidySeries(parts[0]),
      // A lone file loose in a series folder (a bonus interview, say) is named after itself, not the series.
      name: parts.length > 1 ? tidyName(parts.slice(1).join(SEP)) : list.length === 1 ? list[0].t : tidySeries(parts[0]),
      items: list.map((t) => t.id),
      bytes: list.reduce((n, t) => n + t.s, 0),
    };
  }).sort((x, y) => natural.compare(x.key.split(SEP)[0], y.key.split(SEP)[0]) || natural.compare(x.key, y.key));
  $('#n-col').textContent = collections.length;
}

// Where to pick a collection up: the first part not yet heard (or the start, once all are heard).
function resumeIndex(c) {
  const i = c.items.findIndex((id) => progressOf(id) < 0.95);
  return i < 0 ? 0 : i;
}
function colProgress(c) {
  const heard = c.items.filter((id) => progressOf(id) >= 0.95).length;
  const started = heard || c.items.some((id) => progressOf(id) > 0.01);
  return { heard, started };
}

function renderCollections() {
  const c = collections.find((x) => x.key === openCol);
  $('#col-index').hidden = !!c;
  $('#col-detail').hidden = !c;
  if (c) { renderColDetail(c); return; }
  const root = $('#col-groups');
  root.textContent = '';
  $('#col-empty').hidden = collections.length > 0;
  $('#col-empty').textContent = tracks.length ? 'No subfolders on the rig yet.' : 'Waiting for the rig…';
  let ul = null;
  let series = null;
  collections.forEach((col) => {
    if (col.series !== series) {
      series = col.series;
      const count = collections.filter((x) => x.series === series).length;
      const h = document.createElement('h3');
      h.className = 'series';
      h.textContent = series;
      const n = document.createElement('small');
      n.textContent = count + (count === 1 ? ' collection' : ' collections');
      h.appendChild(n);
      ul = document.createElement('ul');
      ul.className = 'list';
      root.append(h, ul);
    }
    const li = document.createElement('li');
    li.className = 'row pl-card';
    li.dataset.col = col.key;
    li.innerHTML = '<div class="text"><div class="title"></div><div class="meta"></div></div>';
    li.querySelector('.title').textContent = col.name;
    const { heard, started } = colProgress(col);
    li.querySelector('.meta').textContent = col.items.length + (col.items.length === 1 ? ' part' : ' parts')
      + ' · ' + mb(col.bytes) + (started ? ' · ' + heard + ' of ' + col.items.length + ' heard' : '');
    li.appendChild(iconBtn('▶', (started ? 'Continue ' : 'Play ') + col.name, 'play'));
    ul.appendChild(li);
  });
}
$('#col-groups').addEventListener('click', (e) => {
  const li = e.target.closest('[data-col]');
  if (!li) return;
  const c = collections.find((x) => x.key === li.dataset.col);
  if (!c) return;
  if (e.target.closest('button')?.dataset.act === 'play') { startQueue(c.items, resumeIndex(c), c.name); return; }
  openCol = c.key;
  renderCollections();
  window.scrollTo({ top: 0 });
});

function renderColDetail(c) {
  $('#col-name').textContent = c.name;
  $('#col-series').textContent = c.series === c.name ? '' : c.series;
  const { started } = colProgress(c);
  $('#col-play').textContent = started ? '▶ Continue' : '▶ Play all';
  const ul = $('#col-tracks');
  ul.textContent = '';
  const frag = document.createDocumentFragment();
  c.items.forEach((id) => frag.appendChild(trackRow(byId.get(id), { inCol: true })));
  ul.appendChild(frag);
}
const currentCol = () => collections.find((x) => x.key === openCol);
$('#col-tracks').addEventListener('click', (e) => {
  const c = currentCol();
  const li = e.target.closest('.row');
  if (!c || !li) return;
  if (e.target.closest('button')?.dataset.act === 'add') { openSheet([li.dataset.id]); return; }
  startQueue(c.items, c.items.indexOf(li.dataset.id), c.name);
});
$('#col-back').onclick = () => { openCol = null; renderCollections(); };
$('#col-play').onclick = () => { const c = currentCol(); if (c) startQueue(c.items, resumeIndex(c), c.name); };
$('#col-restart').onclick = () => { const c = currentCol(); if (c) startQueue(c.items, 0, c.name); };
$('#col-shuffle').onclick = () => {
  const c = currentCol();
  if (!c) return;
  const ids = c.items.slice();
  for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
  startQueue(ids, 0, c.name);
};
$('#col-save').onclick = () => {
  const c = currentCol();
  if (!c) return;
  const p = createPlaylist(c.name);
  p.items = c.items.slice();
  savePlaylists();
  toast('Saved “' + p.name + '” to Mine');
};

/* ---------- playlists view ---------- */

function renderPlaylists() {
  const pl = playlists.find((p) => p.id === openPl);
  $('#pl-index').hidden = !!pl;
  $('#pl-detail').hidden = !pl;
  if (pl) { renderDetail(pl); return; }
  const ul = $('#pl-list');
  ul.textContent = '';
  $('#pl-empty').hidden = playlists.length > 0;
  playlists.forEach((p) => {
    const li = document.createElement('li');
    li.className = 'row pl-card';
    li.dataset.pl = p.id;
    const bytes = p.items.reduce((n, id) => n + (byId.get(id)?.s || 0), 0);
    li.innerHTML = '<div class="text"><div class="title"></div><div class="meta"></div></div>';
    li.querySelector('.title').textContent = p.name;
    li.querySelector('.meta').textContent = p.items.length + (p.items.length === 1 ? ' story' : ' stories')
      + (bytes ? ' · ' + mb(bytes) : '');
    const play = iconBtn('▶', 'Play this playlist', 'play');
    play.disabled = !p.items.length;
    li.appendChild(play);
    ul.appendChild(li);
  });
}
$('#pl-list').addEventListener('click', (e) => {
  const li = e.target.closest('[data-pl]');
  if (!li) return;
  const p = playlists.find((x) => x.id === li.dataset.pl);
  if (!p) return;
  if (e.target.closest('button')?.dataset.act === 'play') { playPlaylist(p, false); return; }
  openPl = p.id;
  renderPlaylists();
});

function renderDetail(p) {
  $('#pl-name').textContent = p.name;
  const ul = $('#pl-tracks');
  ul.textContent = '';
  $('#pl-tracks-empty').hidden = p.items.length > 0;
  p.items.forEach((id, i) => {
    const t = byId.get(id) || { id, t: tracks.length ? 'No longer on the rig' : 'Waiting for the rig…', a: '', y: '', s: 0 };
    ul.appendChild(trackRow(t, { inPlaylist: true, index: i, count: p.items.length }));
  });
}
$('#pl-tracks').addEventListener('click', (e) => {
  const p = playlists.find((x) => x.id === openPl);
  const li = e.target.closest('.row');
  if (!p || !li) return;
  const i = [...li.parentNode.children].indexOf(li);
  const act = e.target.closest('button')?.dataset.act;
  if (act === 'up' && i > 0) [p.items[i - 1], p.items[i]] = [p.items[i], p.items[i - 1]];
  else if (act === 'down' && i < p.items.length - 1) [p.items[i + 1], p.items[i]] = [p.items[i], p.items[i + 1]];
  else if (act === 'remove') p.items.splice(i, 1);
  else if (!act) { startQueue(p.items.filter((id) => byId.has(id)), Math.max(0, p.items.filter((id) => byId.has(id)).indexOf(li.dataset.id)), p.name); return; }
  else return;
  savePlaylists();
  renderDetail(p);
});

function playPlaylist(p, shuffle) {
  const ids = p.items.filter((id) => byId.has(id));
  if (!ids.length) { toast(tracks.length ? 'Nothing playable in this playlist' : 'The rig is offline'); return; }
  if (shuffle) for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
  startQueue(ids, 0, p.name);
}
const currentPl = () => playlists.find((x) => x.id === openPl);
$('#pl-back').onclick = () => { openPl = null; renderPlaylists(); };
$('#pl-play').onclick = () => currentPl() && playPlaylist(currentPl(), false);
$('#pl-shuffle').onclick = () => currentPl() && playPlaylist(currentPl(), true);
$('#pl-rename').onclick = () => {
  const p = currentPl();
  if (!p) return;
  const name = prompt('Rename playlist', p.name);
  if (name && name.trim()) { p.name = name.trim().slice(0, 60); savePlaylists(); renderDetail(p); }
};
$('#pl-delete').onclick = () => {
  const p = currentPl();
  if (!p || !confirm('Delete “' + p.name + '” from this device? The stories stay in the archive.')) return;
  playlists = playlists.filter((x) => x !== p);
  openPl = null;
  savePlaylists();
  renderPlaylists();
};
$('#pl-new').onclick = () => {
  const name = prompt('New playlist name');
  if (name && name.trim()) { openPl = createPlaylist(name.trim()).id; renderPlaylists(); }
};
// Export / import: move a playlist to another device as a small .json file.
$('#pl-export').onclick = () => {
  const p = currentPl();
  if (!p) return;
  const blob = new Blob([JSON.stringify({ tcm: 1, name: p.name, items: p.items }, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'TCM - ' + p.name.replace(/[\\/:*?"<>|]/g, '_') + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};
$('#pl-import').onclick = () => $('#pl-file').click();
$('#pl-file').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data || !Array.isArray(data.items)) throw new Error();
    const p = createPlaylist(String(data.name || file.name.replace(/\.json$/i, '')).trim() || 'Imported');
    p.items = [...new Set(data.items.filter((x) => typeof x === 'string' && /^[0-9a-f]{12}$/.test(x)))];
    savePlaylists();
    renderPlaylists();
    toast('Imported “' + p.name + '” (' + p.items.length + ' stories)');
  } catch {
    toast('That file is not a TCM playlist');
  }
};

/* ---------- playback ---------- */
function startQueue(ids, index, lbl) {
  if (!ids.length) return;
  queue = ids;
  queueLabel = lbl;
  qi = Math.max(0, index);
  load(byId.get(queue[qi]), true);
}

function load(t, autoplay) {
  if (!t) return;
  savePosition();
  current = t;
  store.set('last', { id: t.id, queue, qi, label: queueLabel });
  $('#np-title').textContent = t.t;
  $('#np-meta').textContent = label(t) + (queueLabel && !label(t).includes(queueLabel) ? ' · ' + queueLabel : '');
  document.title = t.t + ' // TCM';
  const saved = positions[t.id];
  pendingSeek = saved && saved[0] > 10 && (!saved[1] || saved[0] < saved[1] - 20) ? saved[0] : 0;
  audio.src = RIG + '/audio/' + t.id;
  seekEl.value = 0;
  seekEl.disabled = true;
  $('#t-cur').textContent = fmt(pendingSeek);
  $('#t-dur').textContent = '…';
  markPlaying();
  updateButtons();
  mediaSession(t);
  if (autoplay) play(); else { playBtn.dataset.state = 'paused'; setStatus(pendingSeek ? 'Resume at ' + fmt(pendingSeek) : 'Ready'); }
}

function play() {
  if (!current) {
    if (shown.length) startQueue(shown.map((t) => t.id), 0, 'Archive');
    return;
  }
  wantPlay = true;
  playBtn.dataset.state = 'loading';
  setStatus('Tuning in…');
  audio.play().catch((err) => {
    if (err && err.name === 'NotAllowedError') { wantPlay = false; playBtn.dataset.state = 'paused'; setStatus('Tap play'); }
  });
}
function pause() { wantPlay = false; audio.pause(); }

function step(d) {
  if (!queue.length) return;
  const n = qi + d;
  if (n < 0 || n >= queue.length) return;
  qi = n;
  load(byId.get(queue[qi]), true);
}
function updateButtons() {
  $('#prev').disabled = qi <= 0;
  $('#next').disabled = qi < 0 || qi >= queue.length - 1;
}
function markPlaying() {
  document.querySelectorAll('.row.playing').forEach((el) => el.classList.remove('playing'));
  if (current) document.querySelectorAll('.row[data-id="' + current.id + '"]').forEach((el) => el.classList.add('playing'));
}

playBtn.onclick = () => (audio.paused ? play() : pause());
$('#prev').onclick = () => (audio.currentTime > 5 ? (audio.currentTime = 0) : step(-1));
$('#next').onclick = () => step(1);
$('#back').onclick = () => { if (current) audio.currentTime = Math.max(0, audio.currentTime - 15); };
$('#fwd').onclick = () => { if (current && isFinite(audio.duration)) audio.currentTime = Math.min(audio.duration - 1, audio.currentTime + 30); };

const RATES = [1, 1.25, 1.5, 0.75];
let rate = store.get('rate', 1);
const rateBtn = $('#rate');
function applyRate() { audio.playbackRate = rate; audio.defaultPlaybackRate = rate; rateBtn.textContent = rate + '×'; }
rateBtn.onclick = () => { rate = RATES[(RATES.indexOf(rate) + 1) % RATES.length]; store.set('rate', rate); applyRate(); };
applyRate();

const volEl = $('#vol');
volEl.value = store.get('vol', 1);
audio.volume = +volEl.value;
volEl.oninput = () => { audio.volume = +volEl.value; store.set('vol', +volEl.value); };

let seeking = false;
seekEl.addEventListener('input', () => {
  seeking = true;
  if (isFinite(audio.duration)) $('#t-cur').textContent = fmt(seekEl.value / 1000 * audio.duration);
});
seekEl.addEventListener('change', () => {
  if (isFinite(audio.duration)) audio.currentTime = seekEl.value / 1000 * audio.duration;
  seeking = false;
});

audio.addEventListener('loadedmetadata', () => {
  applyRate();
  $('#t-dur').textContent = fmt(audio.duration);
  seekEl.disabled = !isFinite(audio.duration);
  if (pendingSeek && isFinite(audio.duration)) {
    audio.currentTime = pendingSeek;
    toast('Resumed at ' + fmt(pendingSeek));
    pendingSeek = 0;
  }
});
audio.addEventListener('timeupdate', () => {
  if (!isFinite(audio.duration) || seeking) return;
  $('#t-cur').textContent = fmt(audio.currentTime);
  seekEl.value = Math.round(audio.currentTime / audio.duration * 1000);
  if ('setPositionState' in (navigator.mediaSession || {})) {
    try { navigator.mediaSession.setPositionState({ duration: audio.duration, position: audio.currentTime, playbackRate: audio.playbackRate }); } catch { /* ignore */ }
  }
});
audio.addEventListener('playing', () => {
  playBtn.dataset.state = 'playing';
  setStatus('Playing', 'live');
  document.body.classList.add('playing');
});
audio.addEventListener('waiting', () => { if (wantPlay) { playBtn.dataset.state = 'loading'; setStatus('Buffering…'); } });
audio.addEventListener('pause', () => {
  document.body.classList.remove('playing');
  if (!wantPlay || audio.ended) { playBtn.dataset.state = 'paused'; setStatus('Paused'); }
  savePosition();
});
audio.addEventListener('ended', () => {
  if (current) { positions[current.id] = [audio.duration, audio.duration]; store.set('pos', positions); }
  if (qi < queue.length - 1) step(1);
  else { wantPlay = false; playBtn.dataset.state = 'paused'; setStatus('End of ' + (queueLabel || 'queue')); refreshRows(); }
});
audio.addEventListener('error', () => {
  if (!current || !audio.getAttribute('src')) return;
  wantPlay = false;
  playBtn.dataset.state = 'error';
  document.body.classList.remove('playing');
  setStatus(navigator.onLine ? 'Couldn’t reach this story on the rig. Try again in a moment.' : 'You are offline.', 'err');
});

// Remember where each story was left, every few seconds and when leaving the page.
let lastSave = 0;
function savePosition() {
  if (!current || !isFinite(audio.duration) || audio.currentTime < 1) return;
  positions[current.id] = [Math.floor(audio.currentTime), Math.floor(audio.duration)];
  const keys = Object.keys(positions);
  if (keys.length > 400) keys.slice(0, keys.length - 400).forEach((k) => delete positions[k]);
  store.set('pos', positions);
}
audio.addEventListener('timeupdate', () => {
  const now = Date.now();
  if (now - lastSave > 5000) { lastSave = now; savePosition(); }
});
addEventListener('pagehide', savePosition);
document.addEventListener('visibilitychange', () => { if (document.hidden) savePosition(); });

function refreshRows() {
  if (view === 'lib') renderLibrary(false);
  else if (view === 'col') renderCollections();
  else renderPlaylists();
}

function restoreLast() {
  if (current) return;
  const last = store.get('last', null);
  if (!last || !byId.has(last.id)) return;
  queue = (last.queue || [last.id]).filter((id) => byId.has(id));
  qi = Math.max(0, queue.indexOf(last.id));
  queueLabel = last.label || '';
  load(byId.get(last.id), false);
}

function mediaSession(t) {
  if (!('mediaSession' in navigator)) return;
  const icon = new URL('icons/icon-512.png', location.href).href;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: t.t, artist: t.a || where(t) || 'Teatru radiofonic', album: where(t) || ('TCM' + (t.y ? ' · ' + t.y : '')),
    artwork: [{ src: icon, sizes: '512x512', type: 'image/png' }],
  });
  const ms = navigator.mediaSession;
  const set = (a, f) => { try { ms.setActionHandler(a, f); } catch { /* unsupported */ } };
  set('play', play);
  set('pause', pause);
  set('previoustrack', () => step(-1));
  set('nexttrack', () => step(1));
  set('seekbackward', () => $('#back').click());
  set('seekforward', () => $('#fwd').click());
  set('seekto', (d) => { if (d.seekTime != null) audio.currentTime = d.seekTime; });
}

document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, select, textarea, dialog')) return;
  if (e.code === 'Space') { e.preventDefault(); playBtn.click(); }
  else if (e.key === 'ArrowLeft') $('#back').click();
  else if (e.key === 'ArrowRight') $('#fwd').click();
  else if (e.key === '/') { e.preventDefault(); $('#q').focus(); }
});

/* ---------- start ---------- */
$('#n-pl').textContent = playlists.length;
updateButtons();
loadLibrary();
