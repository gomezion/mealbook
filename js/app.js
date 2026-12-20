import { db, requestPersistence, compressImage, blobToDataUrl, dataUrlToBlob } from './db.js';
import {
  parseIngredient, scaleLine, normalizeName, ingredientKey, isAlwaysHave, pantryMatches, guessAisle, AISLES,
  findTimers, formatDuration, recipeFromHtml, stripLeadingDescriptors, recipeFromText, parseClaudeImport, CATEGORIES, formatQty, unitLabel,
} from './parse.js';

// ====================================================================================
// State
// ====================================================================================
const STORES = ['Aldi', 'Food Lion', 'Harris Teeter'];
const SLOTS = ['breakfast', 'lunch', 'dinner'];
const SLOT_LABEL = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner' };
const LEFTOVER_CATEGORIES = new Set(['Main', 'Soup/Stew', 'Curry', 'Mexican', 'Asian', 'Pasta', 'Salad']);
const DEFAULT_SETTINGS = {
  household: 2,
  maxLeftoverMeals: 2,
  leftoverSlot: 'lunch',
  budget: 30,
  zip: '27278',
  weekStartsOn: 1, // Monday
  itemStores: {}, // ingredient key -> store
  seededVersion: 0,
};

const state = {
  recipes: new Map(),
  plan: {}, // 'YYYY-MM-DD' -> [{id, slot, recipeId?, title?, servings?, leftoverOf?, cooked?}]
  pantry: [], // [{id, name, key, aisle, have, staple}]
  grocery: [], // [{id, name, key, qtyText, aisle, store, checked, from: 'plan'|'manual'|'staple'|'claude', sources: []}]
  settings: { ...DEFAULT_SETTINGS },
  progress: {}, // recipeId -> {crossed: [], checked: [], servings}
  timers: [],
  ui: { recipeFilter: 'All', recipeSort: 'az', recipeQuery: '', quick: '', weekOffset: 0, groceryView: 'aisle', pantryView: 'all', pendingImport: null },
};

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

async function save(key) {
  if (key === 'plan') await db.set('plan', state.plan);
  else if (key === 'pantry') await db.set('pantry', state.pantry);
  else if (key === 'grocery') await db.set('grocery', state.grocery);
  else if (key === 'settings') await db.set('settings', state.settings);
  else if (key === 'progress') await db.set('progress', state.progress);
}
async function saveRecipe(r) {
  r.updated = Date.now();
  state.recipes.set(r.id, r);
  await db.putRecipe(r);
}

function toast(msg, ms = 2400) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), ms);
}

// ====================================================================================
// Dates
// ====================================================================================
const pad2 = (n) => String(n).padStart(2, '0');
const isoDate = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const fromIso = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
function weekStart(offset = 0) {
  const d = new Date(); d.setHours(0, 0, 0, 0);
  const diff = (d.getDay() - state.settings.weekStartsOn + 7) % 7;
  return addDays(d, -diff + offset * 7);
}
const weekDays = (offset) => { const s = weekStart(offset); return [...Array(7)].map((_, i) => addDays(s, i)); };
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const fmtShort = (d) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const fmtLong = (iso) => fromIso(iso).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

// ====================================================================================
// Pantry & coverage
// ====================================================================================
function pantryHas(key) {
  if (isAlwaysHave(key)) return true;
  return state.pantry.some((p) => p.have && pantryMatches(p.key, key));
}

function recipeCoverage(r) {
  let have = 0, total = 0;
  for (const line of r.ingredients || []) {
    if (line.startsWith('## ')) continue;
    const key = ingredientKey(line);
    if (isAlwaysHave(key)) continue;
    total++;
    if (pantryHas(key)) have++;
  }
  return { have, total, pct: total ? have / total : 0 };
}

// ====================================================================================
// Recipes helpers
// ====================================================================================
function avgRating(r) {
  const rs = (r.log || []).map((l) => l.rating).filter(Boolean);
  return rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : 0;
}
function lastCooked(r) {
  const ds = (r.log || []).map((l) => l.date).filter(Boolean).sort();
  return ds.length ? ds[ds.length - 1] : '';
}
const starText = (n) => '★'.repeat(Math.round(n)) + '☆'.repeat(5 - Math.round(n));
const CAT_COLORS = { Breakfast: '#d79b2b', 'Soup/Stew': '#b5532f', Main: '#8c4a2f', Curry: '#c8781e', Mexican: '#4f7a4a', Asian: '#a33b3b', Pasta: '#c49a2c', Salad: '#5d8a4f', Sides: '#7d6b58', Dessert: '#b0577b', Drinks: '#4a6f8c' };

const photoUrlCache = new Map();
async function photoUrl(id) {
  if (!id) return '';
  if (photoUrlCache.has(id)) return photoUrlCache.get(id);
  const rec = await db.getPhoto(id);
  if (!rec) return '';
  const url = URL.createObjectURL(rec.blob);
  photoUrlCache.set(id, url);
  return url;
}
function coverPhotoId(r) {
  if (r.photo) return r.photo;
  for (let i = (r.log || []).length - 1; i >= 0; i--) if (r.log[i].photos?.length) return r.log[i].photos[0];
  return '';
}
// Fill <img data-photo="id"> after render.
async function hydratePhotos(root = document) {
  for (const img of $$('img[data-photo]', root)) {
    const url = await photoUrl(img.dataset.photo);
    if (url) img.src = url; else img.remove();
  }
}

function thumbHtml(r) {
  const pid = coverPhotoId(r);
  if (pid) return `<img class="thumb" data-photo="${esc(pid)}" alt="">`;
  if (r.image) return `<img class="thumb" src="${esc(r.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'thumb',textContent:'🍽',style:'background:#c9b8a6'}))">`;
  const letter = (r.title || '?').trim()[0].toUpperCase();
  return `<div class="thumb" style="background:${CAT_COLORS[r.category] || '#9b8a7a'}">${esc(letter)}</div>`;
}

// ====================================================================================
// Router
// ====================================================================================
const routes = [];
function route(pattern, fn) { routes.push([new RegExp('^' + pattern.replace(/:(\w+)/g, '([^/]+)') + '$'), fn]); }

let currentCleanup = null;
async function render() {
  const hash = location.hash.replace(/^#/, '') || '/recipes';
  if (currentCleanup) { currentCleanup(); currentCleanup = null; }
  closeSheet();
  const path = hash.split('?')[0];
  for (const [re, fn] of routes) {
    const m = path.match(re);
    if (m) {
      const tab = path.split('/')[1];
      $$('.tabbar a').forEach((a) => a.classList.toggle('active', a.dataset.tab === (tab === 'recipe' || tab === 'new' || tab === 'import' ? (tab === 'import' ? 'more' : 'recipes') : tab)));
      $('#topbar-actions').innerHTML = '';
      $('.back-btn').hidden = !/^\/(recipe\/|new|import)/.test(hash);
      document.body.classList.remove('cook-mode');
      await fn(...m.slice(1).map(decodeURIComponent));
      return;
    }
  }
  location.hash = '#/recipes';
}
function setTitle(t) { $('#page-title').textContent = t; document.title = t === 'Mealbook' ? t : `${t} · Mealbook`; }
function view() { return $('#view'); }

// ====================================================================================
// Recipes list
// ====================================================================================
route('/recipes', () => {
  setTitle('Recipes');
  $('#topbar-actions').innerHTML = `
    <button class="icon-btn" data-action="go" data-href="#/import" aria-label="Import recipe"><svg viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg></button>
    <button class="icon-btn" data-action="go" data-href="#/new" aria-label="New recipe"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button>`;
  const cats = ['All', ...CATEGORIES.filter((c) => [...state.recipes.values()].some((r) => r.category === c))];
  const u = state.ui;
  view().innerHTML = `
    <div class="search">
      <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>
      <input type="search" id="recipe-search" placeholder="Search recipes, ingredients, tags…" value="${esc(u.recipeQuery)}">
    </div>
    <div class="chips" id="quick-chips">
      ${[['', 'Everything'], ['make', 'What can I make?'], ['fav', 'Favorites'], ['quick', 'Quick'], ['notlately', 'Not made lately'], ['claude', 'Claude ideas']]
        .map(([k, l]) => `<button class="chip ${u.quick === k ? 'on' : ''}" data-action="quick" data-k="${k}">${l}</button>`).join('')}
    </div>
    <div class="chips" id="cat-chips">
      ${cats.map((c) => `<button class="chip ${u.recipeFilter === c ? 'on' : ''}" data-action="cat" data-c="${esc(c)}">${esc(c)}</button>`).join('')}
    </div>
    <div class="row small muted" style="margin-bottom:8px">
      <span id="recipe-count"></span><span class="spacer"></span>
      <label>Sort <select id="recipe-sort" style="width:auto;padding:4px 8px">
        ${[['az', 'A–Z'], ['have', 'Most on hand'], ['rating', 'Top rated'], ['recent', 'Recently cooked'], ['new', 'Newest']]
          .map(([k, l]) => `<option value="${k}" ${u.recipeSort === k ? 'selected' : ''}>${l}</option>`).join('')}
      </select></label>
    </div>
    <div class="recipe-list" id="recipe-list"></div>`;
  const draw = () => {
    const q = u.recipeQuery.trim().toLowerCase();
    let list = [...state.recipes.values()].map((r) => ({ r, cov: recipeCoverage(r), rating: avgRating(r), last: lastCooked(r) }));
    if (u.recipeFilter !== 'All') list = list.filter((x) => x.r.category === u.recipeFilter);
    if (q) {
      const terms = q.split(/\s+/);
      list = list.filter(({ r }) => {
        const hay = [r.title, r.category, r.source, ...(r.tags || []), ...(r.ingredients || []), r.notes].join(' ').toLowerCase();
        return terms.every((t) => hay.includes(t));
      });
    }
    const monthAgo = isoDate(addDays(new Date(), -45));
    if (u.quick === 'make') list = list.filter((x) => x.cov.total && x.cov.pct >= 0.6);
    if (u.quick === 'fav') list = list.filter((x) => x.rating >= 4 || (x.r.tags || []).includes('favorite'));
    if (u.quick === 'quick') list = list.filter((x) => (x.r.tags || []).some((t) => /quick|easy/.test(t)));
    if (u.quick === 'notlately') list = list.filter((x) => !x.last || x.last < monthAgo);
    if (u.quick === 'claude') list = list.filter((x) => x.r.origin === 'claude' || (x.r.tags || []).includes('claude idea'));
    const sorters = {
      az: (a, b) => a.r.title.localeCompare(b.r.title),
      have: (a, b) => b.cov.pct - a.cov.pct || b.cov.have - a.cov.have,
      rating: (a, b) => b.rating - a.rating || a.r.title.localeCompare(b.r.title),
      recent: (a, b) => (b.last || '').localeCompare(a.last || ''),
      new: (a, b) => (b.r.created || 0) - (a.r.created || 0),
    };
    list.sort(sorters[u.quick === 'make' && u.recipeSort === 'az' ? 'have' : u.recipeSort]);
    $('#recipe-count').textContent = `${list.length} recipe${list.length === 1 ? '' : 's'}`;
    $('#recipe-list').innerHTML = list.length ? list.map(({ r, cov, rating, last }) => `
      <a class="recipe-card" href="#/recipe/${encodeURIComponent(r.id)}">
        ${thumbHtml(r)}
        <div class="info">
          <div class="title">${esc(r.title)}</div>
          <div class="meta">
            <span>${esc(r.category || '')}</span>
            ${cov.total ? `<span class="cover" title="Ingredients on hand"><span class="bar"><i style="width:${Math.round(cov.pct * 100)}%"></i></span>${cov.have}/${cov.total} on hand</span>` : ''}
            ${rating ? `<span class="stars">${starText(rating)}</span>` : ''}
            ${last ? `<span>Made ${esc(fromIso(last).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }))}</span>` : ''}
          </div>
        </div>
      </a>`).join('') : `<div class="empty">No recipes match.${u.quick === 'make' ? '<br><br>Add what you have on the <a href="#/pantry">Pantry</a> tab and this list fills in.' : ''}</div>`;
    hydratePhotos($('#recipe-list'));
  };
  draw();
  $('#recipe-search').addEventListener('input', (e) => { u.recipeQuery = e.target.value; draw(); });
  $('#recipe-sort').addEventListener('change', (e) => { u.recipeSort = e.target.value; draw(); });
  view().onclick = (e) => {
    const b = e.target.closest('[data-action]');
    if (!b) return;
    if (b.dataset.action === 'quick') { u.quick = b.dataset.k; $$('#quick-chips .chip').forEach((c) => c.classList.toggle('on', c === b)); draw(); }
    if (b.dataset.action === 'cat') { u.recipeFilter = b.dataset.c; $$('#cat-chips .chip').forEach((c) => c.classList.toggle('on', c === b)); draw(); }
  };
});

// ====================================================================================
// Recipe detail + cook mode
// ====================================================================================
let wakeLock = null;
async function setWakeLock(on) {
  try {
    if (on && 'wakeLock' in navigator) {
      wakeLock = await navigator.wakeLock.request('screen');
    } else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch (e) { /* not supported or denied */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && document.body.classList.contains('cook-mode')) setWakeLock(true);
});

function getProgress(id) {
  if (!state.progress[id]) state.progress[id] = { crossed: [], checked: [], servings: null };
  return state.progress[id];
}

function stepHtml(text) {
  const timers = findTimers(text);
  let out = '', last = 0;
  for (const t of timers) {
    out += esc(text.slice(last, t.index));
    out += `<a class="timer-chip" data-action="timer" data-secs="${t.seconds}" data-label="${esc(t.label)}">⏱ ${esc(text.substr(t.index, t.length))}</a>`;
    last = t.index + t.length;
  }
  return out + esc(text.slice(last));
}

route('/recipe/:id', async (id) => renderRecipe(id, false));
route('/recipe/:id/cook', async (id) => renderRecipe(id, true));

async function renderRecipe(id, cook) {
  const r = state.recipes.get(id);
  if (!r) { view().innerHTML = '<div class="empty">That recipe is gone.</div>'; setTitle('Recipe'); return; }
  setTitle(cook ? 'Cooking' : r.title);
  const prog = getProgress(id);
  const servings = prog.servings || r.servings || 4;
  const factor = r.servings ? servings / r.servings : 1;
  if (cook) { document.body.classList.add('cook-mode'); setWakeLock(true); currentCleanup = () => { setWakeLock(false); }; }
  $('#topbar-actions').innerHTML = cook
    ? `<button class="btn small" data-action="exit-cook">Done</button>`
    : `<button class="icon-btn" data-action="edit" aria-label="Edit"><svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg></button>`;
  const cov = recipeCoverage(r);
  const pid = coverPhotoId(r);
  let stepNo = 0;
  const firstUnchecked = r.steps.findIndex((s, i) => !s.startsWith('## ') && !prog.checked.includes(i));
  view().innerHTML = `
    ${!cook && pid ? `<img class="hero" data-photo="${esc(pid)}" alt="">` : !cook && r.image ? `<img class="hero" src="${esc(r.image)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}
    <div class="recipe-head">
      ${cook ? `<div class="cook-banner"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>Screen stays on while cooking. Tap ingredients and steps as you go.</div>` : ''}
      <h2>${esc(r.title)}</h2>
      <div class="small muted hide-in-cook">
        ${esc(r.category || '')}${r.source ? ` · ${r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.source)}</a>` : esc(r.source)}` : (r.url ? ` · <a href="${esc(r.url)}" target="_blank" rel="noopener">Source</a>` : '')}
        ${r.time ? ` · ${esc(r.time)}` : ''}
        ${avgRating(r) ? ` · <span class="stars">${starText(avgRating(r))}</span>` : ''}
        ${lastCooked(r) ? ` · Last made ${esc(fmtLong(lastCooked(r)))}` : ''}
      </div>
      <div class="hide-in-cook" style="margin-top:4px">${(r.tags || []).map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</div>
      <div class="recipe-actions hide-in-cook">
        <a class="btn primary" href="#/recipe/${encodeURIComponent(id)}/cook"><svg viewBox="0 0 24 24"><path d="M6 13h12l-1 7H7z"/><path d="M9 13V9a3 3 0 0 1 6 0v4"/></svg>Cook mode</a>
        <button class="btn" data-action="plan-add"><svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16"/></svg>Add to plan</button>
        <button class="btn" data-action="log"><svg viewBox="0 0 24 24"><path d="M4 7h3l2-3h6l2 3h3v12H4z"/><circle cx="12" cy="13" r="3.5"/></svg>Log a cook</button>
        <button class="btn" data-action="to-grocery"><svg viewBox="0 0 24 24"><path d="M4 5h2l2 11h10l2-8H7"/></svg>Shop missing</button>
      </div>
    </div>

    <div class="card">
      <div class="row">
        <h3 style="margin:0">Ingredients</h3><span class="spacer"></span>
        <div class="scaler" title="Servings">
          <button data-action="serv" data-d="-1" aria-label="Fewer servings">−</button>
          <strong>${servings}</strong>
          <button data-action="serv" data-d="1" aria-label="More servings">+</button>
          <span class="small muted">servings</span>
        </div>
      </div>
      ${factor !== 1 ? `<div class="small muted" style="margin-top:4px">Scaled ×${formatQty(factor)} from ${r.servings}. <a href="#" data-action="serv-reset">Reset</a></div>` : ''}
      <div class="small muted hide-in-cook" style="margin-top:4px">${cov.total ? `<span class="tag green">${cov.have} of ${cov.total} on hand</span> Green dot = in your pantry.` : ''}</div>
      <ul class="ing-list">
        ${r.ingredients.map((line, i) => line.startsWith('## ')
          ? `<li class="section">${esc(line.slice(3))}</li>`
          : `<li data-action="cross" data-i="${i}" class="${prog.crossed.includes(i) ? 'done' : ''}"><span class="dot ${pantryHas(ingredientKey(line)) ? 'have' : ''}"></span><span>${esc(scaleLine(line, factor))}</span></li>`).join('')}
      </ul>
    </div>

    <div class="card">
      <div class="row"><h3 style="margin:0">Steps</h3><span class="spacer"></span>
        ${(prog.checked.length || prog.crossed.length) ? `<button class="btn small" data-action="reset-progress">Reset checks</button>` : ''}
      </div>
      <ol class="step-list">
        ${r.steps.map((s, i) => s.startsWith('## ')
          ? `<li class="section">${esc(s.slice(3))}</li>`
          : `<li data-action="check" data-i="${i}" class="${prog.checked.includes(i) ? 'done' : ''} ${cook && i === firstUnchecked ? 'current' : ''}"><span class="num">${++stepNo}</span><span class="step-text">${stepHtml(s)}</span></li>`).join('')}
      </ol>
      ${cook ? `<div class="btn-row" style="margin-top:14px"><button class="btn green block" data-action="log">I made it! Log this cook</button></div>` : ''}
    </div>

    ${r.notes ? `<div class="card"><h3 style="margin-top:0">Notes</h3><div class="notes">${esc(r.notes)}</div></div>` : ''}

    <div class="card hide-in-cook">
      <div class="row"><h3 style="margin:0">Cook log</h3><span class="spacer"></span><button class="btn small" data-action="log">+ Add</button></div>
      ${(r.log || []).length ? [...r.log].sort((a, b) => (b.date || '').localeCompare(a.date || '')).map((l) => `
        <div class="log-entry">
          <div class="row"><strong>${esc(l.date ? fmtLong(l.date) : 'Undated')}</strong>${l.rating ? `<span class="stars">${starText(l.rating)}</span>` : ''}<span class="spacer"></span>
            <button class="x-btn" data-action="log-edit" data-id="${l.id}" aria-label="Edit entry">✎</button></div>
          ${l.notes ? `<div style="white-space:pre-wrap">${esc(l.notes)}</div>` : ''}
          ${(l.photos || []).length ? `<div class="log-photos">${l.photos.map((p) => `<img data-photo="${esc(p)}" data-action="lightbox" alt="">`).join('')}</div>` : ''}
        </div>`).join('') : '<p class="muted small">Each time you cook this, log the date, a rating, notes and photos here.</p>'}
    </div>`;
  hydratePhotos(view());

  view().onclick = async (e) => {
    const b = e.target.closest('[data-action]');
    if (!b) return;
    const a = b.dataset.action;
    if (a === 'timer') { e.stopPropagation(); e.preventDefault(); startTimer(+b.dataset.secs, `${r.title}: ${b.dataset.label}`); return; }
    if (a === 'cross' || a === 'check') {
      const i = +b.dataset.i;
      const arr = a === 'cross' ? prog.crossed : prog.checked;
      const k = arr.indexOf(i);
      if (k >= 0) arr.splice(k, 1); else arr.push(i);
      b.classList.toggle('done');
      if (a === 'check' && cook) {
        $$('.step-list li', view()).forEach((li) => li.classList.remove('current'));
        const next = r.steps.findIndex((s, j) => !s.startsWith('## ') && !prog.checked.includes(j));
        const li = $(`.step-list li[data-i="${next}"]`, view());
        if (li) { li.classList.add('current'); if (k < 0) li.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      }
      save('progress');
      return;
    }
    if (a === 'serv') { prog.servings = Math.max(1, servings + +b.dataset.d); save('progress'); renderRecipe(id, cook); return; }
    if (a === 'serv-reset') { e.preventDefault(); prog.servings = null; save('progress'); renderRecipe(id, cook); return; }
    if (a === 'reset-progress') { prog.crossed = []; prog.checked = []; save('progress'); renderRecipe(id, cook); return; }
    if (a === 'plan-add') { openAddToPlan(r); return; }
    if (a === 'log') { openLogSheet(r); return; }
    if (a === 'log-edit') { openLogSheet(r, r.log.find((l) => l.id === b.dataset.id)); return; }
    if (a === 'lightbox') { openLightbox(b.src); return; }
    if (a === 'to-grocery') {
      const added = addRecipeToGrocery(r, factor, true);
      toast(added ? `Added ${added} item${added === 1 ? '' : 's'} to your grocery list` : 'You have everything on hand');
    }
  };
}

$('#topbar-actions').addEventListener('click', (e) => {
  const b = e.target.closest('[data-action]');
  if (!b) return;
  const m = location.hash.match(/^#\/recipe\/([^/]+)/);
  if (b.dataset.action === 'edit' && m) location.hash = `#/recipe/${m[1]}/edit`;
  if (b.dataset.action === 'exit-cook' && m) location.hash = `#/recipe/${m[1]}`;
});

function openLightbox(src) {
  const d = document.createElement('div');
  d.className = 'lightbox';
  d.innerHTML = `<img src="${esc(src)}" alt="">`;
  d.onclick = () => d.remove();
  document.body.appendChild(d);
}

// ---------- Cook log sheet ----------
function openLogSheet(r, entry) {
  const isNew = !entry;
  entry = entry ? { ...entry, photos: [...(entry.photos || [])] } : { id: uid(), date: isoDate(new Date()), rating: 0, notes: '', photos: [] };
  const newPhotos = []; // {id, blob, url}
  const sheet = openSheet(`
    <h2>${isNew ? 'Log a cook' : 'Edit cook log'}</h2>
    <label class="field"><span>Date</span><input type="date" id="log-date" value="${esc(entry.date)}"></label>
    <div class="field"><span style="font-weight:600;font-size:.9rem">Rating</span>
      <div class="rating-input" id="log-rating">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-n="${n}" class="${entry.rating >= n ? 'on' : ''}" aria-label="${n} stars">★</button>`).join('')}</div></div>
    <label class="field"><span>Notes</span><textarea id="log-notes" placeholder="What did you change? How was it? Next time…">${esc(entry.notes)}</textarea></label>
    <label class="field"><span>Photos</span><input type="file" id="log-photos" accept="image/*" multiple></label>
    <div class="photo-grid" id="log-photo-grid"></div>
    <div class="sheet-actions" style="margin-top:14px">
      <button class="btn primary" id="log-save">Save</button>
      ${!isNew ? '<button class="btn danger" id="log-delete">Delete entry</button>' : ''}
      <button class="btn" data-close>Cancel</button>
    </div>`);
  const grid = $('#log-photo-grid', sheet);
  const drawPhotos = async () => {
    const existing = await Promise.all(entry.photos.map(async (p) => `<img src="${await photoUrl(p)}" data-pid="${p}" alt="" title="Tap to remove">`));
    grid.innerHTML = existing.join('') + newPhotos.map((p) => `<img src="${p.url}" data-new="${p.id}" alt="" title="Tap to remove">`).join('');
  };
  drawPhotos();
  grid.onclick = (e) => {
    const img = e.target.closest('img');
    if (!img || !confirm('Remove this photo?')) return;
    if (img.dataset.pid) entry.photos = entry.photos.filter((p) => p !== img.dataset.pid);
    else newPhotos.splice(newPhotos.findIndex((p) => p.id === img.dataset.new), 1);
    drawPhotos();
  };
  $('#log-rating', sheet).onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    entry.rating = entry.rating === +b.dataset.n ? 0 : +b.dataset.n;
    $$('#log-rating button', sheet).forEach((x) => x.classList.toggle('on', +x.dataset.n <= entry.rating));
  };
  $('#log-photos', sheet).onchange = async (e) => {
    for (const f of e.target.files) {
      const blob = await compressImage(f);
      newPhotos.push({ id: uid(), blob, url: URL.createObjectURL(blob) });
    }
    e.target.value = '';
    drawPhotos();
  };
  $('#log-save', sheet).onclick = async () => {
    entry.date = $('#log-date', sheet).value;
    entry.notes = $('#log-notes', sheet).value.trim();
    for (const p of newPhotos) { await db.putPhoto(p.id, p.blob); entry.photos.push(p.id); }
    r.log = r.log || [];
    const i = r.log.findIndex((l) => l.id === entry.id);
    if (i >= 0) r.log[i] = entry; else r.log.push(entry);
    await saveRecipe(r);
    // Mark planned meal for that day as cooked
    const day = state.plan[entry.date];
    if (day) { day.filter((m) => m.recipeId === r.id && !m.leftoverOf).forEach((m) => { m.cooked = true; }); save('plan'); }
    if (isNew) { state.progress[r.id] = { crossed: [], checked: [], servings: state.progress[r.id]?.servings || null }; save('progress'); }
    closeSheet();
    toast('Saved to the cook log');
    if (location.hash.endsWith('/cook')) location.hash = `#/recipe/${encodeURIComponent(r.id)}`; else render();
  };
  const del = $('#log-delete', sheet);
  if (del) del.onclick = async () => {
    if (!confirm('Delete this cook log entry and its photos?')) return;
    const old = r.log.find((l) => l.id === entry.id);
    for (const p of old?.photos || []) await db.deletePhoto(p);
    r.log = r.log.filter((l) => l.id !== entry.id);
    await saveRecipe(r);
    closeSheet();
    render();
  };
}

// ====================================================================================
// Recipe editor
// ====================================================================================
route('/new', () => renderEditor(null));
route('/recipe/:id/edit', (id) => renderEditor(state.recipes.get(id)));

function renderEditor(r, draft) {
  const isNew = !r;
  const src = draft || r || { title: '', category: 'Main', tags: [], servings: 4, time: '', source: '', url: '', ingredients: [], steps: [], notes: '', image: '' };
  setTitle(isNew ? 'New recipe' : 'Edit recipe');
  view().innerHTML = `
    <div class="card">
      ${draft ? `<p class="small muted" style="margin-top:0">Check the import below, fix anything that looks off, then save.</p>` : ''}
      <label class="field"><span>Title</span><input type="text" id="e-title" value="${esc(src.title)}" required></label>
      <div class="row">
        <label class="field" style="flex:1"><span>Category</span><select id="e-cat">${CATEGORIES.map((c) => `<option ${c === src.category ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
        <label class="field" style="width:96px"><span>Servings</span><input type="number" id="e-serv" min="1" value="${esc(src.servings || 4)}"></label>
      </div>
      <label class="field"><span>Tags</span><input type="text" id="e-tags" value="${esc((src.tags || []).join(', '))}" placeholder="chicken, quick, favorite"><div class="hint">Separate with commas. Tags like "quick" or "favorite" power the filters.</div></label>
      <div class="row">
        <label class="field" style="flex:1"><span>Source</span><input type="text" id="e-src" value="${esc(src.source)}" placeholder="Mom, delish…"></label>
        <label class="field" style="flex:1"><span>Total time</span><input type="text" id="e-time" value="${esc(src.time)}" placeholder="45 min"></label>
      </div>
      <label class="field"><span>Link</span><input type="url" id="e-url" value="${esc(src.url)}" placeholder="https://…"></label>
      <label class="field"><span>Ingredients</span><textarea id="e-ing" rows="10">${esc((src.ingredients || []).join('\n'))}</textarea>
        <div class="hint">One per line. Start a line with ## for a heading, like "## Sauce".</div></label>
      <label class="field"><span>Steps</span><textarea id="e-steps" rows="10">${esc((src.steps || []).join('\n'))}</textarea>
        <div class="hint">One step per line. Times like "20 min" become tap-to-start timers.</div></label>
      <label class="field"><span>Notes</span><textarea id="e-notes" rows="4">${esc(src.notes)}</textarea></label>
      <label class="field"><span>Cover photo</span><input type="file" id="e-photo" accept="image/*">
        <div class="hint">Optional. Otherwise the latest cook-log photo is used.</div></label>
      <div class="btn-row">
        <button class="btn primary" id="e-save">Save recipe</button>
        <button class="btn" data-action="back">Cancel</button>
        ${!isNew ? '<span class="spacer"></span><button class="btn danger" id="e-del">Delete</button>' : ''}
      </div>
    </div>`;
  let photoBlob = null;
  $('#e-photo').onchange = async (e) => { if (e.target.files[0]) photoBlob = await compressImage(e.target.files[0]); };
  $('#e-save').onclick = async () => {
    const title = $('#e-title').value.trim();
    if (!title) { toast('Give it a title first'); $('#e-title').focus(); return; }
    const lines = (v) => v.split('\n').map((s) => s.trim()).filter(Boolean);
    const rec = r || { id: 'r-' + uid(), log: [], created: Date.now(), origin: src.origin || 'manual' };
    Object.assign(rec, {
      title,
      category: $('#e-cat').value,
      servings: Math.max(1, parseInt($('#e-serv').value, 10) || 4),
      tags: $('#e-tags').value.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean),
      source: $('#e-src').value.trim(),
      time: $('#e-time').value.trim(),
      url: $('#e-url').value.trim(),
      ingredients: lines($('#e-ing').value),
      steps: lines($('#e-steps').value).map((s) => s.replace(/^\d+[.)]\s+/, '')),
      notes: $('#e-notes').value.trim(),
    });
    if (src.image && !rec.image) rec.image = src.image;
    if (photoBlob) { const pid = uid(); await db.putPhoto(pid, photoBlob); rec.photo = pid; }
    await saveRecipe(rec);
    toast('Recipe saved');
    location.replace(`#/recipe/${encodeURIComponent(rec.id)}`);
    // After an import, also offer any extra groceries Claude listed
    if (draft?.toBuy?.length) {
      addLinesToGrocery(draft.toBuy, 'claude', rec.title);
      toast(`Saved. Added ${draft.toBuy.length} items to buy for it.`);
    }
  };
  const del = $('#e-del');
  if (del) del.onclick = async () => {
    if (!confirm(`Delete "${r.title}"? This also deletes its cook log.`)) return;
    for (const l of r.log || []) for (const p of l.photos || []) await db.deletePhoto(p);
    state.recipes.delete(r.id);
    await db.deleteRecipe(r.id);
    for (const day of Object.keys(state.plan)) state.plan[day] = state.plan[day].filter((m) => m.recipeId !== r.id);
    save('plan');
    toast('Deleted');
    location.replace('#/recipes');
  };
}

// ====================================================================================
// Meal plan
// ====================================================================================
function leftoverMealsFor(recipe, servings) {
  if (!LEFTOVER_CATEGORIES.has(recipe.category)) return 0;
  const meals = Math.floor(servings / state.settings.household);
  return Math.max(0, Math.min(state.settings.maxLeftoverMeals, meals - 1));
}

function addMealToPlan(dateIso, slot, recipe, servings, withLeftovers) {
  const meal = { id: uid(), slot, recipeId: recipe.id, servings };
  (state.plan[dateIso] = state.plan[dateIso] || []).push(meal);
  if (withLeftovers) {
    const n = leftoverMealsFor(recipe, servings);
    let d = fromIso(dateIso);
    for (let i = 0; i < n; i++) {
      d = addDays(d, 1);
      const iso = isoDate(d);
      (state.plan[iso] = state.plan[iso] || []).push({ id: uid(), slot: state.settings.leftoverSlot, recipeId: recipe.id, leftoverOf: meal.id });
    }
  }
  save('plan');
}

function openAddToPlan(recipe, presetDate, presetSlot) {
  const days = [...Array(14)].map((_, i) => addDays(new Date(), i));
  let servings = recipe.servings || 4;
  const maxNeeded = state.settings.household * (1 + state.settings.maxLeftoverMeals);
  const suggest = LEFTOVER_CATEGORIES.has(recipe.category) && servings > maxNeeded ? maxNeeded : null;
  const sheet = openSheet(`
    <h2>Add to plan</h2>
    <p style="margin-top:-6px"><strong>${esc(recipe.title)}</strong></p>
    <label class="field"><span>Day</span><select id="p-day">${days.map((d) => `<option value="${isoDate(d)}" ${presetDate === isoDate(d) ? 'selected' : ''}>${d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}</option>`).join('')}</select></label>
    <label class="field"><span>Meal</span><select id="p-slot">${SLOTS.map((s) => `<option value="${s}" ${(presetSlot || (recipe.category === 'Breakfast' ? 'breakfast' : 'dinner')) === s ? 'selected' : ''}>${SLOT_LABEL[s]}</option>`).join('')}</select></label>
    <div class="field"><span style="font-weight:600;font-size:.9rem">Servings to make</span>
      <div class="scaler" style="margin-top:4px"><button data-d="-1">−</button><strong id="p-serv">${servings}</strong><button data-d="1">+</button>
      ${suggest ? `<button class="btn small" id="p-suggest" style="width:auto;border-radius:999px">Scale to ${suggest}</button>` : ''}</div>
      <div class="hint" id="p-hint"></div>
    </div>
    <label class="row" style="margin-bottom:14px"><input type="checkbox" id="p-left" ${LEFTOVER_CATEGORIES.has(recipe.category) ? 'checked' : ''}> Add leftovers to the next day(s)</label>
    <div class="sheet-actions"><button class="btn primary" id="p-add">Add to plan</button><button class="btn" data-close>Cancel</button></div>`);
  const hint = () => {
    const meals = servings / state.settings.household;
    const left = leftoverMealsFor(recipe, servings);
    $('#p-serv', sheet).textContent = servings;
    $('#p-hint', sheet).textContent = `Makes about ${formatQty(meals)} meal${meals === 1 ? '' : 's'} for ${state.settings.household}.` +
      (LEFTOVER_CATEGORIES.has(recipe.category) ? ` ${left ? `${left} leftover ${state.settings.leftoverSlot}${left > 1 ? 's' : ''} will be added.` : 'No leftovers.'}` : '') +
      (meals - 1 > state.settings.maxLeftoverMeals && LEFTOVER_CATEGORIES.has(recipe.category) ? ` That's more than your ${state.settings.maxLeftoverMeals}-meal leftover limit.` : '');
  };
  hint();
  sheet.addEventListener('click', (e) => {
    const b = e.target.closest('[data-d]');
    if (b) { servings = Math.max(1, servings + +b.dataset.d); hint(); }
    if (e.target.id === 'p-suggest') { servings = suggest; hint(); }
  });
  $('#p-add', sheet).onclick = () => {
    const date = $('#p-day', sheet).value;
    addMealToPlan(date, $('#p-slot', sheet).value, recipe, servings, $('#p-left', sheet).checked);
    if (servings !== recipe.servings) { getProgress(recipe.id).servings = servings; save('progress'); }
    closeSheet();
    toast(`Added to ${fromIso(date).toLocaleDateString(undefined, { weekday: 'long' })}`);
    if (location.hash.startsWith('#/plan')) render();
  };
}

function mealTitle(m) {
  if (m.recipeId) return state.recipes.get(m.recipeId)?.title || '(deleted recipe)';
  return m.title || 'Meal';
}

route('/plan', () => {
  setTitle('Meal plan');
  const off = state.ui.weekOffset;
  const days = weekDays(off);
  const today = isoDate(new Date());
  $('#topbar-actions').innerHTML = `<button class="btn small" data-action="go" data-href="#/grocery?build=1">Build list</button>`;
  view().innerHTML = `
    <div class="week-nav">
      <button class="icon-btn" data-action="week" data-d="-1" aria-label="Previous week"><svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></button>
      <strong>${off === 0 ? 'This week' : off === 1 ? 'Next week' : off === -1 ? 'Last week' : ''} <span class="muted small">${fmtShort(days[0])} – ${fmtShort(days[6])}</span></strong>
      <button class="icon-btn" data-action="week" data-d="1" aria-label="Next week"><svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg></button>
    </div>
    ${days.map((d) => {
      const iso = isoDate(d);
      const meals = state.plan[iso] || [];
      return `<section class="day ${iso === today ? 'today' : ''}" data-date="${iso}">
        <div class="day-head"><span class="d-name">${DAY_NAMES[d.getDay()]}</span><span class="d-date">${fmtShort(d)}</span><span class="spacer"></span>
          <button class="add-meal" data-action="add" data-date="${iso}">+ Add</button></div>
        ${SLOTS.map((s) => {
          const ms = meals.filter((m) => m.slot === s);
          if (!ms.length && s === 'breakfast') return `<div class="slot" data-date="${iso}" data-slot="${s}" style="min-height:0;padding:0"></div>`;
          return `<div class="slot" data-date="${iso}" data-slot="${s}"><div class="slot-label">${SLOT_LABEL[s]}</div><div class="slot-meals">
            ${ms.map((m) => `<div class="meal ${m.leftoverOf ? 'leftover' : ''} ${m.cooked ? 'cooked' : ''} ${!m.recipeId ? 'custom' : ''}" draggable="true" data-action="meal" data-id="${m.id}" data-date="${iso}">
              ${m.leftoverOf ? 'Leftovers: ' : ''}${esc(mealTitle(m))}${m.cooked ? ' ✓' : ''}</div>`).join('') || '<span class="muted small" style="padding-top:6px">—</span>'}
          </div></div>`;
        }).join('')}
      </section>`;
    }).join('')}
    <div class="btn-row" style="margin-top:8px">
      <a class="btn primary" href="#/grocery?build=1">Build grocery list for this week</a>
      <button class="btn" data-action="clear-week">Clear week</button>
    </div>
    <p class="small muted">Tap a meal to open, move or remove it. On a computer you can also drag meals between days.</p>`;

  view().onclick = (e) => {
    const b = e.target.closest('[data-action]');
    if (!b) return;
    const a = b.dataset.action;
    if (a === 'week') { state.ui.weekOffset += +b.dataset.d; render(); }
    if (a === 'add') openPlanPicker(b.dataset.date);
    if (a === 'meal') openMealSheet(b.dataset.date, b.dataset.id);
    if (a === 'clear-week') {
      if (!confirm('Remove every meal from this week?')) return;
      days.forEach((d) => { delete state.plan[isoDate(d)]; });
      save('plan'); render();
    }
  };
  // Drag and drop (desktop)
  let dragging = null;
  view().addEventListener('dragstart', (e) => { const m = e.target.closest('.meal'); if (m) { dragging = { id: m.dataset.id, date: m.dataset.date }; e.dataTransfer.effectAllowed = 'move'; } });
  view().addEventListener('dragover', (e) => { const s = e.target.closest('.slot'); if (s && dragging) { e.preventDefault(); $$('.slot.drop-over').forEach((x) => x.classList.remove('drop-over')); s.classList.add('drop-over'); } });
  view().addEventListener('drop', (e) => {
    const s = e.target.closest('.slot');
    if (!s || !dragging) return;
    e.preventDefault();
    moveMeal(dragging.date, dragging.id, s.dataset.date, s.dataset.slot);
    dragging = null;
    render();
  });
  view().addEventListener('dragend', () => { dragging = null; $$('.slot.drop-over').forEach((x) => x.classList.remove('drop-over')); });
});

function moveMeal(fromDate, id, toDate, toSlot) {
  const list = state.plan[fromDate] || [];
  const i = list.findIndex((m) => m.id === id);
  if (i < 0) return;
  const [m] = list.splice(i, 1);
  m.slot = toSlot;
  (state.plan[toDate] = state.plan[toDate] || []).push(m);
  if (!list.length) delete state.plan[fromDate];
  save('plan');
}

function openPlanPicker(dateIso) {
  let q = '';
  let slot = 'dinner';
  const sheet = openSheet(`
    <h2>${fromIso(dateIso).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}</h2>
    <div class="segmented" id="pk-slot">${SLOTS.map((s) => `<button data-s="${s}" class="${s === slot ? 'on' : ''}">${SLOT_LABEL[s]}</button>`).join('')}</div>
    <div class="search"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg><input type="search" id="pk-q" placeholder="Search your recipes"></div>
    <div class="pick-list" id="pk-list"></div>
    <h3>Or something else</h3>
    <div class="add-row"><input type="text" id="pk-custom" placeholder="Eating out, frozen pizza, leftovers…"><button class="btn" id="pk-add-custom">Add</button></div>
    <button class="btn block" data-close>Close</button>`);
  const draw = () => {
    const ql = q.toLowerCase();
    const list = [...state.recipes.values()]
      .filter((r) => !ql || (r.title + ' ' + (r.tags || []).join(' ') + ' ' + r.category).toLowerCase().includes(ql))
      .map((r) => ({ r, cov: recipeCoverage(r) }))
      .sort((a, b) => (ql ? a.r.title.localeCompare(b.r.title) : b.cov.pct - a.cov.pct || a.r.title.localeCompare(b.r.title)))
      .slice(0, 60);
    $('#pk-list', sheet).innerHTML = list.map(({ r, cov }) => `<button data-id="${esc(r.id)}">${esc(r.title)}<br><small>${esc(r.category)} · serves ${r.servings}${cov.total ? ` · ${cov.have}/${cov.total} on hand` : ''}</small></button>`).join('') || '<div class="empty">No matches</div>';
  };
  draw();
  $('#pk-q', sheet).oninput = (e) => { q = e.target.value; draw(); };
  $('#pk-slot', sheet).onclick = (e) => { const b = e.target.closest('button'); if (!b) return; slot = b.dataset.s; $$('#pk-slot button', sheet).forEach((x) => x.classList.toggle('on', x === b)); };
  $('#pk-list', sheet).onclick = (e) => {
    const b = e.target.closest('button[data-id]'); if (!b) return;
    const r = state.recipes.get(b.dataset.id);
    closeSheet();
    openAddToPlan(r, dateIso, slot);
  };
  $('#pk-add-custom', sheet).onclick = () => {
    const t = $('#pk-custom', sheet).value.trim(); if (!t) return;
    (state.plan[dateIso] = state.plan[dateIso] || []).push({ id: uid(), slot, title: t });
    save('plan'); closeSheet(); render();
  };
}

function openMealSheet(dateIso, id) {
  const m = (state.plan[dateIso] || []).find((x) => x.id === id);
  if (!m) return;
  const r = m.recipeId && state.recipes.get(m.recipeId);
  const days = [...Array(21)].map((_, i) => addDays(weekStart(state.ui.weekOffset), i - 7));
  const sheet = openSheet(`
    <h2>${m.leftoverOf ? 'Leftovers: ' : ''}${esc(mealTitle(m))}</h2>
    <p class="muted small" style="margin-top:-6px">${esc(fmtLong(dateIso))} · ${SLOT_LABEL[m.slot]}${m.servings ? ` · ${m.servings} servings` : ''}</p>
    <div class="sheet-actions">
      ${r ? `<a class="btn primary" href="#/recipe/${encodeURIComponent(r.id)}">Open recipe</a>` : ''}
      ${r && !m.leftoverOf ? `<a class="btn" href="#/recipe/${encodeURIComponent(r.id)}/cook">Start cooking</a>` : ''}
      ${r && !m.leftoverOf && !m.cooked ? `<button class="btn green" id="ms-cooked">Mark as cooked &amp; log it</button>` : ''}
    </div>
    <h3>Move to</h3>
    <div class="row">
      <select id="ms-day">${days.map((d) => `<option value="${isoDate(d)}" ${isoDate(d) === dateIso ? 'selected' : ''}>${d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</option>`).join('')}</select>
      <select id="ms-slot" style="width:auto">${SLOTS.map((s) => `<option value="${s}" ${s === m.slot ? 'selected' : ''}>${SLOT_LABEL[s]}</option>`).join('')}</select>
      <button class="btn" id="ms-move">Move</button>
    </div>
    <div class="sheet-actions" style="margin-top:14px">
      <button class="btn danger" id="ms-remove">${m.leftoverOf ? 'Remove these leftovers' : 'Remove from plan'}</button>
      <button class="btn" data-close>Close</button>
    </div>`);
  $('#ms-move', sheet).onclick = () => { moveMeal(dateIso, id, $('#ms-day', sheet).value, $('#ms-slot', sheet).value); closeSheet(); render(); };
  $('#ms-remove', sheet).onclick = () => {
    for (const d of Object.keys(state.plan)) {
      state.plan[d] = state.plan[d].filter((x) => x.id !== id && x.leftoverOf !== id);
      if (!state.plan[d].length) delete state.plan[d];
    }
    save('plan'); closeSheet(); render();
  };
  const cooked = $('#ms-cooked', sheet);
  if (cooked) cooked.onclick = () => { m.cooked = true; save('plan'); closeSheet(); openLogSheet(r, null); setTimeout(() => { const di = $('#log-date'); if (di) di.value = dateIso; }, 0); };
}

// ====================================================================================
// Grocery list
// ====================================================================================
function storeFor(key) { return state.settings.itemStores[key] || ''; }

function displayName(p) {
  let n = p.name.replace(/\(.*?\)/g, '').split(/,(?![^(]*\))/)[0].trim();
  n = n.replace(/^(of)\s+/i, '').replace(/\s+(for|to)\s+(serving|topping|garnish|taste|dusting|frying).*$/i, '').trim();
  n = stripLeadingDescriptors(n) || p.raw;
  return n.charAt(0).toUpperCase() + n.slice(1);
}

function qtyText(parts) {
  // parts: [{qty, unit}] grouped by unit
  const byUnit = {};
  let countless = false;
  for (const p of parts) {
    if (p.qty == null) { countless = true; continue; }
    byUnit[p.unit] = (byUnit[p.unit] || 0) + p.qty;
  }
  const txt = Object.entries(byUnit).map(([u, q]) => `${formatQty(q)}${u ? ' ' + unitLabel(u, q) : ''}`).join(' + ');
  return txt + (countless && txt ? ' + some' : '');
}

/** Combine ingredient lines into grocery items keyed by normalized name. */
function combineLines(entries) {
  // entries: [{line, factor, source}]
  const map = new Map();
  for (const { line, factor, source } of entries) {
    if (!line || line.startsWith('## ')) continue;
    const p = parseIngredient(line);
    const key = normalizeName(p.name) || line.toLowerCase();
    if (!map.has(key)) map.set(key, { key, name: displayName(p), raw: p.name, parts: [], sources: new Set() });
    const it = map.get(key);
    it.parts.push({ qty: p.qty != null ? p.qty * (factor || 1) : null, unit: p.unit });
    if (source) it.sources.add(source);
  }
  return [...map.values()];
}

function buildGroceryFromWeek(offset) {
  const days = weekDays(offset).map(isoDate);
  const entries = [];
  for (const d of days) for (const m of state.plan[d] || []) {
    if (m.leftoverOf || !m.recipeId) continue;
    const r = state.recipes.get(m.recipeId);
    if (!r) continue;
    const factor = m.servings && r.servings ? m.servings / r.servings : 1;
    r.ingredients.forEach((line) => entries.push({ line, factor, source: r.title }));
  }
  const combined = combineLines(entries);
  // keep manual / staple / claude items and anything already checked; replace previous plan items
  const kept = state.grocery.filter((g) => g.from !== 'plan');
  const skipped = [];
  const items = [];
  for (const c of combined) {
    if (isAlwaysHave(c.key)) continue;
    const have = pantryHas(c.key);
    const item = { id: uid(), name: c.name, key: c.key, qtyText: qtyText(c.parts), aisle: guessAisle(c.raw), store: storeFor(c.key), checked: false, from: 'plan', sources: [...c.sources], inPantry: have };
    if (have) skipped.push(item); else items.push(item);
  }
  state.grocery = [...kept.filter((k) => !items.some((i) => i.key === k.key)), ...items, ...skipped.map((s) => ({ ...s, checked: true, skippedPantry: true }))];
  save('grocery');
  return { added: items.length, skipped: skipped.length, meals: entries.length ? new Set(entries.map((e) => e.source)).size : 0 };
}

function addLinesToGrocery(lines, from, source) {
  let n = 0;
  for (const c of combineLines(lines.map((line) => ({ line, factor: 1, source })))) {
    const existing = state.grocery.find((g) => g.key === c.key && !g.checked);
    if (existing) { if (source && !existing.sources.includes(source)) existing.sources.push(source); continue; }
    state.grocery.push({ id: uid(), name: c.name, key: c.key, qtyText: qtyText(c.parts), aisle: guessAisle(c.raw), store: storeFor(c.key), checked: false, from, sources: [...c.sources] });
    n++;
  }
  save('grocery');
  return n;
}

function addRecipeToGrocery(r, factor, onlyMissing) {
  const lines = r.ingredients.filter((l) => !l.startsWith('## ')).filter((l) => {
    const k = ingredientKey(l);
    return !isAlwaysHave(k) && (!onlyMissing || !pantryHas(k));
  }).map((l) => scaleLine(l, factor));
  return addLinesToGrocery(lines, 'manual', r.title);
}

route('/grocery', () => {
  setTitle('Groceries');
  if (/build=1/.test(location.hash)) {
    const res = buildGroceryFromWeek(state.ui.weekOffset);
    history.replaceState(null, '', '#/grocery');
    toast(res.meals ? `Built from ${res.meals} recipe${res.meals === 1 ? '' : 's'}: ${res.added} to buy, ${res.skipped} already in pantry` : 'No recipes planned that week yet', 3600);
  }
  drawGrocery();
});

function drawGrocery() {
  const v = state.ui.groceryView;
  const items = state.grocery;
  const toBuy = items.filter((g) => !g.checked).length;
  const staplesMissing = state.pantry.filter((p) => p.staple && !p.have && !items.some((g) => g.key === p.key && !g.checked));
  $('#topbar-actions').innerHTML = items.length ? `<button class="btn small" data-action="g-menu">Options</button>` : '';
  const groups = new Map();
  const order = v === 'store' ? [...STORES, ''] : AISLES;
  const visible = items.filter((g) => !g.skippedPantry);
  for (const g of visible) {
    const k = v === 'store' ? g.store || '' : g.aisle;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(g);
  }
  const keys = [...groups.keys()].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const skipped = items.filter((g) => g.skippedPantry);
  const storeClass = (s) => 's-' + s.toLowerCase().replace(/\s+/g, '-');
  const itemHtml = (g) => `
    <div class="item ${g.checked ? 'checked' : ''}" data-id="${g.id}">
      <button class="check" data-action="g-check" aria-label="Check off"><svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10"/></svg></button>
      <div class="i-main" data-action="g-edit">
        <div class="i-name">${esc(g.name)}${g.qtyText ? ` <span class="muted small">· ${esc(g.qtyText)}</span>` : ''}</div>
        ${g.sources?.length ? `<div class="i-sub">${esc(g.sources.join(', '))}</div>` : g.from === 'staple' ? '<div class="i-sub">Staple</div>' : ''}
      </div>
      <button class="store-pill ${g.store ? storeClass(g.store) : ''}" data-action="g-store">${esc(g.store || 'Any store')}</button>
    </div>`;
  view().innerHTML = `
    <div class="add-row"><input type="text" id="g-new" placeholder="Add an item (e.g. 2 lb chicken thighs)"><button class="btn primary" id="g-add">Add</button></div>
    <div class="segmented" id="g-view">
      <button data-v="aisle" class="${v === 'aisle' ? 'on' : ''}">By aisle</button>
      <button data-v="store" class="${v === 'store' ? 'on' : ''}">By store</button>
    </div>
    ${staplesMissing.length ? `<div class="card row" style="padding:10px 12px"><span class="small">${staplesMissing.length} staple${staplesMissing.length === 1 ? ' is' : 's are'} out: ${esc(staplesMissing.slice(0, 4).map((s) => s.name).join(', '))}${staplesMissing.length > 4 ? '…' : ''}</span><span class="spacer"></span><button class="btn small" data-action="g-staples">Add</button></div>` : ''}
    ${visible.length ? `<div class="small muted">${toBuy} to buy · tap the store tag to assign Aldi, Food Lion or Harris Teeter</div>` : ''}
    ${keys.map((k) => `<div class="list-group"><h3>${esc(k || 'Any store')} <span class="muted">${groups.get(k).filter((g) => !g.checked).length}</span></h3>
      <div class="items">${groups.get(k).sort((a, b) => a.checked - b.checked || a.name.localeCompare(b.name)).map(itemHtml).join('')}</div></div>`).join('')}
    ${!visible.length ? `<div class="empty">Your list is empty.<br><br><a class="btn primary" href="#/grocery?build=1">Build from this week's plan</a></div>` : ''}
    ${skipped.length ? `<details style="margin-top:18px"><summary class="muted">${skipped.length} skipped because they're in your pantry</summary>
      <p class="small muted">Tap one to put it back on the list.</p>
      <div class="items" style="border-radius:var(--radius);overflow:hidden">${skipped.map((g) => `<div class="item" data-id="${g.id}"><div class="i-main" data-action="g-unskip"><div class="i-name">${esc(g.name)}${g.qtyText ? ` <span class="muted small">· ${esc(g.qtyText)}</span>` : ''}</div><div class="i-sub">${esc((g.sources || []).join(', '))}</div></div></div>`).join('')}</div></details>` : ''}`;

  const addNew = () => {
    const val = $('#g-new').value.trim();
    if (!val) return;
    addLinesToGrocery(val.split(/\s*,\s*(?![^(]*\))/), 'manual');
    $('#g-new').value = '';
    drawGrocery();
    $('#g-new').focus();
  };
  $('#g-add').onclick = addNew;
  $('#g-new').onkeydown = (e) => { if (e.key === 'Enter') addNew(); };
  $('#g-view').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; state.ui.groceryView = b.dataset.v; drawGrocery(); };
  view().onclick = (e) => {
    const b = e.target.closest('[data-action]');
    if (!b) return;
    const row = b.closest('.item');
    const g = row && state.grocery.find((x) => x.id === row.dataset.id);
    const a = b.dataset.action;
    if (a === 'g-check' && g) {
      g.checked = !g.checked;
      if (g.checked) {
        // Bought it: mark as on hand in the pantry if we track it
        const p = state.pantry.find((x) => pantryMatches(x.key, g.key) || x.key === g.key);
        if (p) { p.have = true; save('pantry'); }
      }
      save('grocery'); drawGrocery();
    }
    if (a === 'g-store' && g) {
      const i = STORES.indexOf(g.store);
      g.store = i === STORES.length - 1 ? '' : STORES[i + 1];
      state.settings.itemStores[g.key] = g.store;
      if (!g.store) delete state.settings.itemStores[g.key];
      save('grocery'); save('settings'); drawGrocery();
    }
    if (a === 'g-edit' && g) openGroceryItemSheet(g);
    if (a === 'g-unskip' && g) { g.skippedPantry = false; g.checked = false; save('grocery'); drawGrocery(); }
    if (a === 'g-staples') {
      for (const p of staplesMissing) state.grocery.push({ id: uid(), name: p.name, key: p.key, qtyText: '', aisle: p.aisle, store: storeFor(p.key), checked: false, from: 'staple', sources: [] });
      save('grocery'); drawGrocery();
    }
  };
}

function openGroceryItemSheet(g) {
  const sheet = openSheet(`
    <h2>${esc(g.name)}</h2>
    <label class="field"><span>Name</span><input type="text" id="gi-name" value="${esc(g.name)}"></label>
    <label class="field"><span>Amount</span><input type="text" id="gi-qty" value="${esc(g.qtyText)}"></label>
    <label class="field"><span>Aisle</span><select id="gi-aisle">${AISLES.map((a) => `<option ${a === g.aisle ? 'selected' : ''}>${a}</option>`).join('')}</select></label>
    <label class="field"><span>Store</span><select id="gi-store"><option value="">Any store</option>${STORES.map((s) => `<option ${s === g.store ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
    ${g.sources?.length ? `<p class="small muted">For: ${esc(g.sources.join(', '))}</p>` : ''}
    <div class="sheet-actions">
      <button class="btn primary" id="gi-save">Save</button>
      <button class="btn" id="gi-pantry">I already have this</button>
      <button class="btn danger" id="gi-del">Remove</button>
    </div>`);
  $('#gi-save', sheet).onclick = () => {
    g.name = $('#gi-name', sheet).value.trim() || g.name;
    g.qtyText = $('#gi-qty', sheet).value.trim();
    g.aisle = $('#gi-aisle', sheet).value;
    g.store = $('#gi-store', sheet).value;
    if (g.store) state.settings.itemStores[g.key] = g.store; else delete state.settings.itemStores[g.key];
    save('grocery'); save('settings'); closeSheet(); drawGrocery();
  };
  $('#gi-pantry', sheet).onclick = () => {
    addPantryItems([g.name]);
    g.skippedPantry = true; g.checked = true;
    save('grocery'); closeSheet(); drawGrocery();
    toast('Added to pantry');
  };
  $('#gi-del', sheet).onclick = () => { state.grocery = state.grocery.filter((x) => x.id !== g.id); save('grocery'); closeSheet(); drawGrocery(); };
}

$('#topbar-actions').addEventListener('click', (e) => {
  const b = e.target.closest('[data-action="g-menu"]');
  if (!b) return;
  const sheet = openSheet(`
    <h2>Grocery list</h2>
    <div class="sheet-actions">
      <button class="btn" id="gm-build">Rebuild from this week's plan</button>
      <button class="btn" id="gm-build-next">Build from next week's plan</button>
      <button class="btn" id="gm-copy">Copy list as text</button>
      <button class="btn" id="gm-clear-checked">Clear checked items</button>
      <button class="btn danger" id="gm-clear">Clear the whole list</button>
      <button class="btn" data-close>Close</button>
    </div>`);
  $('#gm-build', sheet).onclick = () => { state.ui.weekOffset = 0; closeSheet(); location.hash = '#/grocery?build=1'; };
  $('#gm-build-next', sheet).onclick = () => { state.ui.weekOffset = 1; closeSheet(); location.hash = '#/grocery?build=1'; };
  $('#gm-copy', sheet).onclick = async () => {
    const by = new Map();
    for (const g of state.grocery.filter((x) => !x.checked)) { const k = g.store || 'Any store'; if (!by.has(k)) by.set(k, []); by.get(k).push(g); }
    const text = [...by.entries()].map(([k, list]) => `${k}\n${list.map((g) => `- ${g.name}${g.qtyText ? ` (${g.qtyText})` : ''}`).join('\n')}`).join('\n\n');
    await copyText(text); closeSheet(); toast('Copied');
  };
  $('#gm-clear-checked', sheet).onclick = () => { state.grocery = state.grocery.filter((g) => !g.checked); save('grocery'); closeSheet(); drawGrocery(); };
  $('#gm-clear', sheet).onclick = () => { if (!confirm('Clear the whole grocery list?')) return; state.grocery = []; save('grocery'); closeSheet(); drawGrocery(); };
});

// ====================================================================================
// Pantry
// ====================================================================================
function addPantryItems(names, { have = true, staple = false } = {}) {
  let n = 0;
  for (const raw of names) {
    const name = raw.trim();
    if (!name) continue;
    const key = normalizeName(name) || name.toLowerCase();
    const ex = state.pantry.find((p) => p.key === key);
    if (ex) { ex.have = have || ex.have; ex.staple = staple || ex.staple; continue; }
    state.pantry.push({ id: uid(), name: name.replace(/^\w/, (c) => c.toUpperCase()), key, aisle: guessAisle(name), have, staple });
    n++;
  }
  save('pantry');
  return n;
}

route('/pantry', () => {
  setTitle('Pantry');
  drawPantry();
});

function drawPantry() {
  const v = state.ui.pantryView;
  let items = state.pantry;
  if (v === 'have') items = items.filter((p) => p.have);
  if (v === 'out') items = items.filter((p) => !p.have);
  if (v === 'staples') items = items.filter((p) => p.staple);
  const groups = new Map();
  for (const p of items) { if (!groups.has(p.aisle)) groups.set(p.aisle, []); groups.get(p.aisle).push(p); }
  const keys = [...groups.keys()].sort((a, b) => AISLES.indexOf(a) - AISLES.indexOf(b));
  const haveCount = state.pantry.filter((p) => p.have).length;
  view().innerHTML = `
    <div class="add-row"><input type="text" id="p-new" placeholder="Add items: eggs, rice, chicken thighs"><button class="btn primary" id="p-add">Add</button></div>
    <div class="segmented" id="p-view">
      ${[['all', 'All'], ['have', 'On hand'], ['out', 'Out'], ['staples', 'Staples']].map(([k, l]) => `<button data-v="${k}" class="${v === k ? 'on' : ''}">${l}</button>`).join('')}
    </div>
    <div class="row small muted" style="margin-bottom:4px"><span>${haveCount} on hand · ✓ = have it · ★ = staple you always want stocked</span></div>
    <div class="btn-row" style="margin:8px 0">
      <a class="btn small" href="#/recipes" data-action="what-can-i-make">What can I make?</a>
      <a class="btn small" href="#/more#claude">Ask Claude for ideas</a>
    </div>
    ${keys.map((k) => `<div class="list-group"><h3>${esc(k)}</h3><div class="items">${groups.get(k).sort((a, b) => a.name.localeCompare(b.name)).map((p) => `
      <div class="item ${p.have ? 'checked' : ''}" data-id="${p.id}" style="${p.have ? '' : 'opacity:.75'}">
        <button class="check" data-action="p-have" aria-label="Have it"><svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10"/></svg></button>
        <div class="i-main" data-action="p-have"><div class="i-name" style="text-decoration:none;color:inherit">${esc(p.name)}</div>${!p.have ? '<div class="i-sub">Out</div>' : ''}</div>
        <button class="star-btn ${p.staple ? 'on' : ''}" data-action="p-staple" aria-label="Staple">★</button>
        <button class="x-btn" data-action="p-del" aria-label="Remove">✕</button>
      </div>`).join('')}</div></div>`).join('')}
    ${!state.pantry.length ? `<div class="empty">Add what's in your fridge, freezer and cupboards.<br>Recipes then show how many ingredients you already have,<br>and the grocery list skips them.<br><br><button class="btn" id="p-starter">Add common basics</button></div>` : ''}`;

  const addNew = () => {
    const val = $('#p-new').value;
    if (!val.trim()) return;
    addPantryItems(val.split(/,|\n/));
    $('#p-new').value = '';
    drawPantry();
    $('#p-new').focus();
  };
  $('#p-add').onclick = addNew;
  $('#p-new').onkeydown = (e) => { if (e.key === 'Enter') addNew(); };
  $('#p-view').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; state.ui.pantryView = b.dataset.v; drawPantry(); };
  const starter = $('#p-starter');
  if (starter) starter.onclick = () => {
    addPantryItems(['Olive oil', 'Vegetable oil', 'Butter', 'Eggs', 'Milk', 'Flour', 'Sugar', 'Brown sugar', 'Rice', 'Garlic', 'Onion', 'Garlic powder', 'Onion powder', 'Paprika', 'Smoked paprika', 'Cumin', 'Chili powder', 'Dried oregano', 'Dried thyme', 'Red pepper flakes', 'Cinnamon', 'Soy sauce', 'Fish sauce', 'Chicken broth', 'Honey', 'Baking powder', 'Baking soda', 'Vanilla extract', 'Parmesan', 'Sriracha', 'Dijon mustard', 'Mayo']);
    state.pantry.forEach((p) => { if (['eggs', 'milk', 'butter', 'onion', 'garlic'].includes(p.key)) p.staple = true; });
    save('pantry'); drawPantry();
    toast('Added basics. Remove anything you don’t have.');
  };
  view().onclick = (e) => {
    const b = e.target.closest('[data-action]');
    if (!b) return;
    if (b.dataset.action === 'what-can-i-make') { state.ui.quick = 'make'; state.ui.recipeFilter = 'All'; return; }
    const row = b.closest('.item');
    const p = row && state.pantry.find((x) => x.id === row.dataset.id);
    if (!p) return;
    if (b.dataset.action === 'p-have') p.have = !p.have;
    if (b.dataset.action === 'p-staple') p.staple = !p.staple;
    if (b.dataset.action === 'p-del') state.pantry = state.pantry.filter((x) => x.id !== p.id);
    save('pantry'); drawPantry();
  };
}

// ====================================================================================
// Import (URL, text, Claude)
// ====================================================================================
const PROXIES = [
  (u) => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}`,
  (u) => `https://corsproxy.io/?url=${encodeURIComponent(u)}`,
  (u) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(u)}`,
];
async function fetchPage(url) {
  // Try directly first (works for some sites), then public CORS proxies.
  const attempts = [() => fetch(url, { mode: 'cors' }), ...PROXIES.map((p) => () => fetch(p(url)))];
  let lastErr;
  for (const attempt of attempts) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 15000);
      const res = await attempt();
      clearTimeout(t);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const html = await res.text();
      if (html.length > 500) return html;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('Could not load the page');
}

route('/import', () => {
  setTitle('Add recipes');
  const pending = state.ui.pendingImport;
  state.ui.pendingImport = null;
  view().innerHTML = `
    <div class="card">
      <h3 style="margin-top:0">From a website</h3>
      <p class="small muted" style="margin-top:0">Paste a link to a recipe page. Most recipe sites work. On Android you can also use Share → Mealbook from Chrome once the app is installed.</p>
      <div class="add-row"><input type="url" id="i-url" placeholder="https://www.example.com/recipe" value="${esc(pending?.url || '')}"><button class="btn primary" id="i-url-go">Import</button></div>
      <div id="i-url-status" class="small muted"></div>
    </div>

    <div class="card" id="claude">
      <h3 style="margin-top:0">From Claude</h3>
      <p class="small muted" style="margin-top:0">Paste the code block Claude wrote for you (meal ideas, a recipe, or a pantry list). <a href="#/more#claude">Get the prompt to send Claude</a>.</p>
      <textarea id="i-claude" placeholder='{"recipes": [ … ]}' rows="6"></textarea>
      <div class="btn-row" style="margin-top:8px"><button class="btn primary" id="i-claude-go">Preview</button></div>
      <div id="i-claude-preview" class="import-preview"></div>
    </div>

    <div class="card">
      <h3 style="margin-top:0">Paste recipe text</h3>
      <p class="small muted" style="margin-top:0">For recipes from a PDF, a note, or a site that won't import. Put the title on the first line. You'll check the result before saving.</p>
      <textarea id="i-text" rows="6" placeholder="Title&#10;Ingredients&#10;1 lb chicken&#10;…&#10;Instructions&#10;1. …">${esc(pending?.text || '')}</textarea>
      <div class="btn-row" style="margin-top:8px"><button class="btn" id="i-text-go">Continue</button></div>
    </div>`;

  const urlGo = async () => {
    let url = $('#i-url').value.trim();
    if (!url) return;
    if (!/^https?:\/\//.test(url)) url = 'https://' + url;
    const status = $('#i-url-status');
    status.textContent = 'Loading the page…';
    $('#i-url-go').disabled = true;
    try {
      const html = await fetchPage(url);
      const rec = recipeFromHtml(html, url);
      if (!rec || !rec.ingredients.length) throw new Error('no-recipe');
      renderEditor(null, rec);
    } catch (e) {
      status.innerHTML = e.message === 'no-recipe'
        ? `I loaded the page but couldn't find a recipe on it. Copy the recipe text into "Paste recipe text" below, or ask Claude to convert the link (see <a href="#/more#claude">More → Claude</a>).`
        : `I couldn't load that page (${esc(e.message)}). Some sites block apps like this. Copy the recipe text into "Paste recipe text" below instead.`;
      $('#i-url-go').disabled = false;
    }
  };
  $('#i-url-go').onclick = urlGo;
  $('#i-url').onkeydown = (e) => { if (e.key === 'Enter') urlGo(); };
  if (pending?.url) urlGo();

  $('#i-text-go').onclick = () => {
    const t = $('#i-text').value.trim();
    if (!t) return;
    renderEditor(null, recipeFromText(t));
  };

  $('#i-claude-go').onclick = () => {
    const box = $('#i-claude-preview');
    let data;
    try { data = parseClaudeImport($('#i-claude').value); } catch (e) { box.innerHTML = `<p style="color:var(--danger)">${esc(e.message)}</p>`; return; }
    box.innerHTML = `
      ${data.summary ? `<p class="small">${esc(data.summary)}</p>` : ''}
      ${data.recipes.map((r, i) => `<div class="card"><label class="row"><input type="checkbox" data-r="${i}" checked><strong>${esc(r.title)}</strong></label>
        <div class="small muted">${esc(r.category)} · serves ${r.servings}${r.time ? ' · ' + esc(r.time) : ''} · ${r.ingredients.filter((l) => !l.startsWith('## ')).length} ingredients</div>
        ${r.toBuy.length ? `<div class="small">To buy: ${esc(r.toBuy.join(', '))}</div>` : ''}
        ${r.notes ? `<div class="small muted" style="white-space:pre-wrap">${esc(r.notes)}</div>` : ''}</div>`).join('')}
      ${data.groceries.length ? `<label class="row card"><input type="checkbox" id="ic-groc" checked><span>Add ${data.groceries.length} grocery item${data.groceries.length === 1 ? '' : 's'} to my list${data.budget ? ` (about $${esc(data.budget)})` : ''}</span></label>` : ''}
      ${data.pantry.length ? `<label class="row card"><input type="checkbox" id="ic-pantry" checked><span>Update my pantry with ${data.pantry.length} item${data.pantry.length === 1 ? '' : 's'} Claude saw</span></label>` : ''}
      <button class="btn primary block" id="ic-save">Add to Mealbook</button>`;
    $('#ic-save').onclick = async () => {
      let saved = 0;
      for (const cb of $$('input[data-r]', box)) {
        if (!cb.checked) continue;
        const r = data.recipes[+cb.dataset.r];
        const rec = { ...r, id: 'r-' + uid(), log: [], created: Date.now() };
        if (rec.toBuy.length && !data.groceries.length) addLinesToGrocery(rec.toBuy, 'claude', rec.title);
        delete rec.toBuy;
        await saveRecipe(rec);
        saved++;
      }
      if ($('#ic-groc')?.checked) {
        for (const g of data.groceries) {
          const n = addLinesToGrocery([g.qty ? `${g.qty} ${g.name}` : g.name], 'claude', g.forRecipe);
          if (n && g.store && STORES.includes(g.store)) state.grocery[state.grocery.length - 1].store = g.store;
        }
        save('grocery');
      }
      let pantryN = 0;
      if ($('#ic-pantry')?.checked) pantryN = addPantryItems(data.pantry);
      toast(`Added ${saved} recipe${saved === 1 ? '' : 's'}${pantryN ? `, ${pantryN} pantry items` : ''}`, 3000);
      state.ui.quick = 'claude';
      location.hash = '#/recipes';
    };
  };
});

// ====================================================================================
// More: Claude prompt, settings, backup
// ====================================================================================
function claudePrompt(kind) {
  const s = state.settings;
  const have = state.pantry.filter((p) => p.have).map((p) => p.name);
  const loved = [...state.recipes.values()].filter((r) => avgRating(r) >= 4 || (r.tags || []).includes('favorite')).map((r) => r.title).slice(0, 25);
  const format = `{
  "summary": "one or two sentences about this batch of ideas",
  "pantry": ["items you can see in my photos, if I sent any"],
  "recipes": [
    {
      "title": "Recipe name",
      "category": "Main",
      "tags": ["chicken", "quick"],
      "servings": 4,
      "time": "35 min",
      "ingredients": ["1 lb chicken thighs", "2 cloves garlic, minced", "## Sauce", "2 tbsp soy sauce"],
      "steps": ["Step one, with times like 10 min written out.", "Step two."],
      "notes": "Why this fits what I have",
      "toBuy": ["1 bunch cilantro", "1 lime"],
      "estCost": 6
    }
  ],
  "groceries": [
    { "name": "cilantro", "qty": "1 bunch", "store": "Aldi", "price": 0.99, "forRecipe": "Recipe name" }
  ],
  "budget": 18
}`;
  const intro = kind === 'convert'
    ? `Please turn this recipe into JSON for my recipe app. Use this exact format and reply with only one JSON code block:`
    : `I'm planning meals for ${s.household} adults (no dietary restrictions). We like leftovers, but no more than ${s.maxLeftoverMeals} extra meal${s.maxLeftoverMeals === 1 ? '' : 's'} per recipe. I shop at Aldi, Food Lion and Harris Teeter near ${s.zip}.

${have.length ? `Here's what's in my pantry right now: ${have.join(', ')}.` : 'I am attaching photos of my pantry, fridge and kitchen.'}
${have.length ? 'I may also attach photos of my pantry, fridge and kitchen; include anything new you see.' : ''}
${loved.length ? `Recipes we love, for a sense of our taste: ${loved.join('; ')}.` : ''}

Please suggest 5 dinner ideas that mostly use what I already have, plus up to $${s.budget} of extra groceries in total. Mix it up beyond the recipes I already have. Keep each to about ${s.household * (1 + Math.min(1, s.maxLeftoverMeals))}-${s.household * (1 + s.maxLeftoverMeals)} servings.

Reply with only one JSON code block in this exact format so I can paste it into my app:`;
  return `${intro}

\`\`\`json
${format}
\`\`\`

Rules: ingredients are plain strings with amounts first ("1 ½ cup rice"); "## Heading" strings start a section; category is one of ${CATEGORIES.join(', ')}; "toBuy" lists only things I don't have; "groceries" totals all extra items across recipes with rough prices; "store" is Aldi, Food Lion or Harris Teeter.`;
}

async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch (e) {
    const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); return true;
  }
}

route('/more', () => {
  setTitle('More');
  const s = state.settings;
  view().innerHTML = `
    <div class="card" id="claude">
      <h3 style="margin-top:0">Meal ideas from Claude</h3>
      <ol class="small" style="padding-left:18px;margin:0 0 10px">
        <li>Tap <strong>Copy prompt</strong>. It includes your pantry, favorites, stores and budget.</li>
        <li>Open Claude, paste it, and attach photos of your pantry and fridge if you like.</li>
        <li>Copy Claude's whole reply, then come back and tap <strong>Paste Claude's reply</strong>.</li>
      </ol>
      <div class="btn-row">
        <button class="btn primary" id="m-copy-ideas">Copy prompt</button>
        <a class="btn" href="#/import" id="m-paste">Paste Claude's reply</a>
      </div>
      <details style="margin-top:10px"><summary class="small">Converting a recipe or PDF page instead?</summary>
        <p class="small muted">Copy this prompt, paste it into Claude along with the recipe text, link, or a photo of the page, then paste Claude's reply on the Import screen.</p>
        <button class="btn small" id="m-copy-convert">Copy conversion prompt</button></details>
    </div>

    <div class="card">
      <h3 style="margin-top:0">Household</h3>
      <div class="row">
        <label class="field" style="flex:1"><span>People</span><input type="number" min="1" id="s-house" value="${s.household}"></label>
        <label class="field" style="flex:1"><span>Max leftover meals</span><input type="number" min="0" max="7" id="s-left" value="${s.maxLeftoverMeals}"></label>
      </div>
      <div class="row">
        <label class="field" style="flex:1"><span>Leftovers go to</span><select id="s-slot">${SLOTS.map((x) => `<option value="${x}" ${x === s.leftoverSlot ? 'selected' : ''}>${SLOT_LABEL[x]}</option>`).join('')}</select></label>
        <label class="field" style="flex:1"><span>Claude budget ($)</span><input type="number" min="0" id="s-budget" value="${s.budget}"></label>
      </div>
      <label class="field"><span>Week starts on</span><select id="s-week"><option value="1" ${s.weekStartsOn === 1 ? 'selected' : ''}>Monday</option><option value="0" ${s.weekStartsOn === 0 ? 'selected' : ''}>Sunday</option><option value="6" ${s.weekStartsOn === 6 ? 'selected' : ''}>Saturday</option></select></label>
    </div>

    <div class="card">
      <h3 style="margin-top:0">Backup</h3>
      <p class="small muted" style="margin-top:0">Your recipes, photos, plan and lists are saved on this phone only. Download a backup now and then (it includes photos), and keep it in Google Drive or email it to yourself.</p>
      <div class="btn-row">
        <button class="btn" id="m-export">Download backup</button>
        <label class="btn">Restore backup<input type="file" id="m-import" accept="application/json,.json" hidden></label>
      </div>
      <p class="small muted" id="m-storage"></p>
    </div>

    <div class="card">
      <h3 style="margin-top:0">Your PDF recipes</h3>
      <p class="small muted" style="margin-top:0">The ${countSeed()} recipes from your PDF came pre-loaded. If you delete one by accident, this puts back any that are missing (it won't overwrite edits).</p>
      <button class="btn" id="m-reseed">Restore missing PDF recipes</button>
    </div>

    <div class="card">
      <h3 style="margin-top:0">Install on your phone</h3>
      <p class="small muted" style="margin:0">In Chrome on Android, open the ⋮ menu and choose <strong>Add to Home screen</strong> or <strong>Install app</strong>. It then opens full screen and works offline.</p>
    </div>`;

  $('#m-copy-ideas').onclick = async () => { await copyText(claudePrompt('ideas')); toast('Prompt copied. Paste it into Claude.'); };
  $('#m-copy-convert').onclick = async () => { await copyText(claudePrompt('convert')); toast('Conversion prompt copied'); };
  const bindNum = (sel, key, min = 0) => { $(sel).onchange = (e) => { s[key] = Math.max(min, parseInt(e.target.value, 10) || min); save('settings'); }; };
  bindNum('#s-house', 'household', 1); bindNum('#s-left', 'maxLeftoverMeals', 0); bindNum('#s-budget', 'budget', 0);
  $('#s-slot').onchange = (e) => { s.leftoverSlot = e.target.value; save('settings'); };
  $('#s-week').onchange = (e) => { s.weekStartsOn = +e.target.value; save('settings'); };
  $('#m-export').onclick = exportBackup;
  $('#m-import').onchange = (e) => { if (e.target.files[0]) importBackup(e.target.files[0]); };
  $('#m-reseed').onclick = async () => { const n = await seedRecipes(true); toast(n ? `Restored ${n} recipe${n === 1 ? '' : 's'}` : 'Nothing was missing'); };
  if (navigator.storage?.estimate) navigator.storage.estimate().then((est) => { $('#m-storage').textContent = `Using ${(est.usage / 1048576).toFixed(1)} MB on this device.`; });
  if (location.hash.includes('#claude') || location.href.includes('#/more#claude')) $('#claude').scrollIntoView();
});

let seedCache = null;
async function loadSeed() {
  if (!seedCache) seedCache = await fetch('data/seed-recipes.json').then((r) => r.json());
  return seedCache;
}
function countSeed() { return seedCache ? seedCache.recipes.length : 88; }

async function seedRecipes(onlyMissing) {
  const seed = await loadSeed();
  const deleted = new Set((await db.get('deletedSeeds')) || []);
  const now = Date.now();
  const add = seed.recipes.filter((r) => !state.recipes.has(r.id) && (onlyMissing || !deleted.has(r.id)))
    .map((r, i) => ({ ...r, created: now - i, log: [] }));
  for (const r of add) state.recipes.set(r.id, r);
  await db.putRecipes(add);
  return add.length;
}

async function exportBackup() {
  toast('Preparing backup…');
  const photos = await db.allPhotos();
  const data = {
    app: 'mealbook', version: 1, exported: new Date().toISOString(),
    recipes: [...state.recipes.values()], plan: state.plan, pantry: state.pantry, grocery: state.grocery, settings: state.settings, progress: state.progress,
    photos: await Promise.all(photos.map(async (p) => ({ id: p.id, data: await blobToDataUrl(p.blob) }))),
  };
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `mealbook-backup-${isoDate(new Date())}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function importBackup(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch (e) { toast('That file is not a Mealbook backup'); return; }
  if (data.app !== 'mealbook') { toast('That file is not a Mealbook backup'); return; }
  if (!confirm(`Restore this backup from ${data.exported?.slice(0, 10) || 'unknown date'}? It replaces everything currently in the app.`)) return;
  await db.clearAll();
  for (const p of data.photos || []) await db.putPhoto(p.id, await dataUrlToBlob(p.data));
  await db.putRecipes(data.recipes || []);
  for (const k of ['plan', 'pantry', 'grocery', 'settings', 'progress']) if (data[k]) await db.set(k, data[k]);
  await db.set('seeded', true);
  location.reload();
}

// ====================================================================================
// Timers
// ====================================================================================
let audioCtx = null;
function beep() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const now = audioCtx.currentTime;
    for (let i = 0; i < 3; i++) {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.frequency.value = 880; o.connect(g); g.connect(audioCtx.destination);
      g.gain.setValueAtTime(0.0001, now + i * 0.35);
      g.gain.exponentialRampToValueAtTime(0.3, now + i * 0.35 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.35 + 0.25);
      o.start(now + i * 0.35); o.stop(now + i * 0.35 + 0.3);
    }
  } catch (e) { /* ignore */ }
}
function saveTimers() { localStorage.setItem('mealbook-timers', JSON.stringify(state.timers)); }
function startTimer(seconds, label) {
  // Unlock audio on this user gesture so the alarm can play later
  try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume(); } catch (e) { /* ignore */ }
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
  state.timers.push({ id: uid(), label, end: Date.now() + seconds * 1000, total: seconds, fired: false });
  saveTimers();
  drawTimers();
  toast(`Timer started: ${formatDuration(seconds)}`);
}
function drawTimers() {
  const bar = $('#timer-bar');
  bar.hidden = !state.timers.length;
  bar.innerHTML = state.timers.map((t) => {
    const left = Math.max(0, (t.end - Date.now()) / 1000);
    return `<div class="timer ${left <= 0 ? 'done' : ''}" data-id="${t.id}">
      <div><div class="t-label">${esc(t.label)}</div><div class="t-time">${left <= 0 ? 'Done!' : formatDuration(left)}</div></div>
      ${left > 0 ? '<button data-t="add">+1m</button>' : ''}<button data-t="stop">${left <= 0 ? 'OK' : '✕'}</button></div>`;
  }).join('');
}
$('#timer-bar').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const id = b.closest('.timer').dataset.id;
  const t = state.timers.find((x) => x.id === id);
  if (b.dataset.t === 'stop') state.timers = state.timers.filter((x) => x.id !== id);
  if (b.dataset.t === 'add' && t) t.end += 60000;
  saveTimers(); drawTimers();
});
setInterval(() => {
  if (!state.timers.length) return;
  for (const t of state.timers) {
    if (!t.fired && Date.now() >= t.end) {
      t.fired = true; saveTimers();
      beep();
      if (navigator.vibrate) navigator.vibrate([400, 200, 400, 200, 400]);
      if ('Notification' in window && Notification.permission === 'granted') {
        navigator.serviceWorker?.getRegistration().then((reg) => {
          if (reg) reg.showNotification('Timer done', { body: t.label, tag: t.id, vibrate: [400, 200, 400] });
          else new Notification('Timer done', { body: t.label });
        });
      }
    }
  }
  // Keep beeping every 10s for unacknowledged timers
  if (state.timers.some((t) => t.fired && Math.floor((Date.now() - t.end) / 1000) % 10 === 0 && Date.now() - t.end < 120000)) beep();
  drawTimers();
}, 1000);

// ====================================================================================
// Sheets
// ====================================================================================
function openSheet(html) {
  const root = $('#sheet-root');
  root.innerHTML = `<div class="sheet-backdrop"><div class="sheet" role="dialog" aria-modal="true">${html}</div></div>`;
  const backdrop = root.firstElementChild;
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop || e.target.closest('[data-close]')) closeSheet(); });
  return $('.sheet', root);
}
function closeSheet() { $('#sheet-root').innerHTML = ''; }

// ====================================================================================
// Global handlers & startup
// ====================================================================================
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-action="back"], [data-action="go"]');
  if (!b) return;
  if (b.dataset.action === 'go') { location.hash = b.dataset.href; return; }
  if (history.length > 1) history.back(); else location.hash = '#/recipes';
});
window.addEventListener('hashchange', () => { window.scrollTo(0, 0); render(); });

async function init() {
  const [recipes, plan, pantry, grocery, settings, progress, seeded] = await Promise.all([
    db.allRecipes(), db.get('plan'), db.get('pantry'), db.get('grocery'), db.get('settings'), db.get('progress'), db.get('seeded'),
  ]);
  recipes.forEach((r) => state.recipes.set(r.id, r));
  state.plan = plan || {};
  state.pantry = pantry || [];
  state.grocery = grocery || [];
  state.settings = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  state.progress = progress || {};
  try { state.timers = JSON.parse(localStorage.getItem('mealbook-timers') || '[]').filter((t) => Date.now() - t.end < 3600000); } catch (e) { state.timers = []; }
  if (!seeded) {
    await seedRecipes(false);
    await db.set('seeded', true);
    requestPersistence();
  }
  loadSeed().catch(() => {});
  drawTimers();

  // Android share target: ?url=…&text=…
  const params = new URLSearchParams(location.search);
  const sharedUrl = params.get('url') || (params.get('text') || '').match(/https?:\/\/\S+/)?.[0];
  if (sharedUrl || params.get('text')) {
    state.ui.pendingImport = { url: sharedUrl || '', text: sharedUrl ? '' : params.get('text') || '' };
    history.replaceState(null, '', location.pathname + '#/import');
  }
  render();
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}

// Remember deleted PDF recipes so a reload doesn't bring them back.
const origDelete = db.deleteRecipe;
db.deleteRecipe = async (id) => {
  if (id.startsWith('pdf-')) { const d = new Set((await db.get('deletedSeeds')) || []); d.add(id); await db.set('deletedSeeds', [...d]); }
  return origDelete(id);
};

init();
