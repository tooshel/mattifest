// ── URL normalization ─────────────────────────────────────────────────────────
function stripUtmParams(url) {
  if (!url) return url;
  try {
    const u = new URL(url);
    [...u.searchParams.keys()].filter(k => k.startsWith('utm_')).forEach(k => u.searchParams.delete(k));
    return u.searchParams.size === 0 ? (u.origin + u.pathname + u.hash) : u.toString();
  } catch { return url; }
}

// ── State Management ──────────────────────────────────────────────────────────
const STATES = ['new', 'interested', 'registered', 'confirmed', 'waitlisted', 'denied', 'skip'];
const LS_KEY = 'partyStates';

function getStates() {
  try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}'); } catch { return {}; }
}
function getState(url) {
  return getStates()[stripUtmParams(url)] ?? 'new';
}
function setState(url, state) {
  const s = getStates();
  const key = stripUtmParams(url);
  if (state === 'new') { delete s[key]; } else { s[key] = state; }
  localStorage.setItem(LS_KEY, JSON.stringify(s));
}

// ── Globals ───────────────────────────────────────────────────────────────────
let allParties = [];
let currentFilter = 'all';

// ── Helpers ───────────────────────────────────────────────────────────────────
function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function formatDate(dateStr) {
  if (!dateStr) return '';
  const d = new Date(String(dateStr).slice(0, 10) + 'T12:00:00'); // noon avoids DST; slice handles pg ISO timestamps
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

function formatFirstSeen(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yestStart  = new Date(+todayStart - 86400000);
  if (d >= todayStart) return 'Today ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (d >= yestStart)  return 'Yesterday';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function isExternalUrl(url) {
  return url && (url.startsWith('http://') || url.startsWith('https://'));
}

// Migrate any existing localStorage states that used UTM-laden URLs
function migrateStateKeys() {
  const states = getStates();
  const migrated = {};
  let changed = false;
  for (const [url, state] of Object.entries(states)) {
    const clean = stripUtmParams(url);
    if (clean !== url) changed = true;
    migrated[clean] = state;
  }
  if (changed) localStorage.setItem(LS_KEY, JSON.stringify(migrated));
}

// ── Theme Toggle ──────────────────────────────────────────────────────────────
function setupThemeToggle() {
  const btn = document.getElementById('themeToggle');
  if (!btn) return;
  function update() {
    const light = document.documentElement.dataset.theme === 'light';
    btn.textContent = light ? 'Dark' : 'Light';
  }
  update();
  btn.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('theme', next);
    update();
  });
}

// ── Counts & Badge ─────────────────────────────────────────────────────────────
function updateCounts() {
  const states = getStates();
  const counts = { all: allParties.length, new: 0, interested: 0, registered: 0, confirmed: 0, waitlisted: 0, denied: 0, skip: 0 };
  for (const p of allParties) {
    const s = states[p.url] ?? 'new';
    counts[s] = (counts[s] || 0) + 1;
  }
  document.getElementById('count-all').textContent        = counts.all;
  document.getElementById('count-new').textContent        = counts.new;
  document.getElementById('count-interested').textContent = counts.interested;
  document.getElementById('count-registered').textContent = counts.registered;
  document.getElementById('count-confirmed').textContent  = counts.confirmed;
  document.getElementById('count-waitlisted').textContent = counts.waitlisted;
  document.getElementById('count-denied').textContent     = counts.denied;
  document.getElementById('count-skip').textContent       = counts.skip;
  document.title = counts.new > 0 ? `(${counts.new}) Mattifest` : 'Mattifest';
}

// ── Filter / Sort ─────────────────────────────────────────────────────────────
function getFiltered() {
  const states = getStates();
  const search = (document.getElementById('searchInput').value || '').toLowerCase();
  const sort   = document.getElementById('sortSelect').value;

  let list = allParties.filter(p => {
    const s = states[p.url] ?? 'new';
    const matchFilter = currentFilter === 'all' || s === currentFilter;
    const matchSearch = !search ||
      p.title.toLowerCase().includes(search) ||
      (p.host || '').toLowerCase().includes(search) ||
      (p.location || '').toLowerCase().includes(search);
    return matchFilter && matchSearch;
  });

  list.sort((a, b) => {
    if (sort === 'listed_desc') {
      if (!a.listed_date && !b.listed_date) return 0;
      if (!a.listed_date) return 1; if (!b.listed_date) return -1;
      return b.listed_date.localeCompare(a.listed_date); // ISO strings sort correctly
    } else if (sort === 'first_seen') {
      return new Date(b.first_seen_at) - new Date(a.first_seen_at);
    } else if (sort === 'date_asc') {
      if (!a.date && !b.date) return 0;
      if (!a.date) return 1; if (!b.date) return -1;
      return a.date.localeCompare(b.date);
    } else {
      if (!a.date && !b.date) return 0;
      if (!a.date) return 1; if (!b.date) return -1;
      return b.date.localeCompare(a.date);
    }
  });

  return list;
}

// ── Card ──────────────────────────────────────────────────────────────────────
function createCard(party) {
  const state = getState(party.url);
  const div = document.createElement('div');
  div.className = `party-card state-${state}`;
  div.dataset.url = party.url;

  const external = isExternalUrl(party.url);
  const rsvpHtml = state !== 'new' ? '' : external
    ? `<a href="${esc(party.url)}" target="_blank" rel="noopener noreferrer" class="rsvp-btn">RSVP ↗</a>`
    : `<span class="rsvp-btn no-link">No RSVP link</span>`;

  const metaParts = [];
  if (party.host)     metaParts.push(`<span class="meta-host">${esc(party.host)}</span>`);
  if (party.date)     metaParts.push(`<span class="meta-date">${formatDate(party.date)}</span>`);
  if (party.time)     metaParts.push(`<span class="meta-time">${esc(party.time)}</span>`);

  const listedHtml  = party.listed_date
    ? `<span class="date-listed">Listed ${formatDate(party.listed_date)}</span>` : '';
  const foundHtml   = party.first_seen_at
    ? `<span class="date-found">Found ${formatFirstSeen(party.first_seen_at)}</span>` : '';

  div.innerHTML = `
    <div class="card-top">
      <div class="card-main">
        <h2 class="party-title">${esc(party.title)}</h2>
        ${metaParts.length ? `<div class="party-meta">${metaParts.join('')}</div>` : ''}
        ${party.location ? `<div class="party-location">📍 ${esc(party.location)}</div>` : ''}
      </div>
      <div class="card-state-badge state-badge-${state}">${state.toUpperCase()}</div>
    </div>
    <div class="card-bottom">
      <div class="card-dates">${listedHtml}${listedHtml && foundHtml ? '<span class="date-sep">·</span>' : ''}${foundHtml}</div>
      <div class="card-actions">
        ${rsvpHtml}
        <select class="state-select" aria-label="Party status">
          ${STATES.map(s => `<option value="${s}"${s === state ? ' selected' : ''}>${capitalize(s)}</option>`).join('')}
        </select>
      </div>
    </div>`;

  div.querySelector('.state-select').addEventListener('change', function () {
    const newState = this.value;
    setState(party.url, newState);
    div.className = `party-card state-${newState}`;
    div.querySelector('[class^="card-state-badge"], [class*=" card-state-badge"]').className =
      `card-state-badge state-badge-${newState}`;
    div.querySelector('[class^="card-state-badge"], [class*=" card-state-badge"]').textContent =
      newState.toUpperCase();
    const rsvpEl = div.querySelector('.rsvp-btn');
    if (rsvpEl) rsvpEl.style.display = newState === 'new' ? '' : 'none';
    updateCounts();
  });

  return div;
}

function capitalize(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

// ── Render ────────────────────────────────────────────────────────────────────
function render() {
  const list  = document.getElementById('partyList');
  const empty = document.getElementById('emptyState');
  const parties = getFiltered();

  list.querySelectorAll('.party-card').forEach(c => c.remove());

  if (parties.length === 0) {
    empty.style.display = '';
    return;
  }
  empty.style.display = 'none';

  const frag = document.createDocumentFragment();
  for (const p of parties) frag.appendChild(createCard(p));
  list.appendChild(frag);
}

// ── Filters / Controls ────────────────────────────────────────────────────────
function setupControls() {
  document.querySelectorAll('.filter-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentFilter = btn.dataset.filter;
      render();
    });
  });
  document.getElementById('searchInput').addEventListener('input', render);
  document.getElementById('sortSelect').addEventListener('change', render);
}

// ── Dev: Manual Scrape Button ─────────────────────────────────────────────────
async function triggerScrape() {
  const btn = document.getElementById('scrapeNowBtn');
  if (!btn) return;
  btn.disabled = true;
  btn.textContent = 'Scraping…';
  try {
    const res = await fetch('/api/scrape', { method: 'POST' });
    const data = await res.json();
    btn.textContent = `Done! +${data.added} new`;
    if (data.added > 0) {
      const fresh = await fetch('/api/parties');
      allParties = await fresh.json();
      updateCounts();
      render();
    }
  } catch (e) {
    btn.textContent = 'Error — check console';
  }
  setTimeout(() => { if (btn) { btn.disabled = false; btn.textContent = 'Scrape Now'; } }, 3000);
}

// ── Push Notifications ────────────────────────────────────────────────────────
function urlBase64ToUint8Array(b64) {
  const pad = '='.repeat((4 - b64.length % 4) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
}

async function setupPush() {
  const btn = document.getElementById('bellBtn');
  if (!btn) return;
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    btn.style.display = 'none';
    return;
  }

  let reg;
  try {
    reg = await navigator.serviceWorker.register('/sw.js');
  } catch {
    btn.style.display = 'none';
    return;
  }

  const existing = await reg.pushManager.getSubscription();
  if (existing) {
    btn.classList.add('bell-active');
    btn.title = 'Notifications on (click to disable)';
  } else {
    btn.title = 'Enable push notifications';
  }

  btn.addEventListener('click', async () => {
    const reg2 = await navigator.serviceWorker.ready;
    const sub  = await reg2.pushManager.getSubscription();

    if (sub) {
      await sub.unsubscribe();
      await fetch('/api/push/subscribe', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: sub.endpoint }),
      });
      btn.classList.remove('bell-active');
      btn.title = 'Enable push notifications';
    } else {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { alert('Please allow notifications to enable this feature.'); return; }
      const { publicKey } = await (await fetch('/api/push/vapid-public-key')).json();
      const newSub = await reg2.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });
      await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newSub),
      });
      btn.classList.add('bell-active');
      btn.title = 'Notifications on (click to disable)';
    }
  });
}

// ── Init ──────────────────────────────────────────────────────────────────────
async function init() {
  migrateStateKeys();
  setupThemeToggle();
  setupControls();

  // Wire dev scrape button if present
  const scrapeBtn = document.getElementById('scrapeNowBtn');
  if (scrapeBtn) scrapeBtn.addEventListener('click', triggerScrape);

  try {
    const res = await fetch('/api/parties');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    allParties = await res.json();
  } catch (err) {
    console.error('Failed to load parties:', err);
    const empty = document.getElementById('emptyState');
    empty.style.display = '';
    empty.innerHTML = '<p>Could not load parties.</p><p class="muted">Make sure the server is running.</p>';
    return;
  }

  updateCounts();
  render();
  setupPush();
}

init();
