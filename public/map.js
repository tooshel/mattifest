// ── Helpers ───────────────────────────────────────────────────────────────────
const LS_KEY   = 'partyStates';
const ALL_STATES = ['new', 'interested', 'registered', 'confirmed', 'waitlisted', 'denied', 'skip'];

const STATE_COLORS = {
  new:        '#4285F4',
  interested: '#FBBC05',
  registered: '#34A853',
  confirmed:  '#00BCD4',
  waitlisted: '#FF9800',
  denied:     '#78909C',
  skip:       '#EA4335',
};

const DIM_STATES = new Set(['denied', 'skip']);

function stripUtmParams(url) {
  if (!url) return url;
  try {
    const u = new URL(url);
    [...u.searchParams.keys()].filter(k => k.startsWith('utm_')).forEach(k => u.searchParams.delete(k));
    return u.searchParams.size === 0 ? (u.origin + u.pathname + u.hash) : u.toString();
  } catch { return url; }
}

function getStates() {
  try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}'); } catch { return {}; }
}
function saveStates(s) { localStorage.setItem(LS_KEY, JSON.stringify(s)); }

function esc(str) {
  return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function formatDate(dateStr) {
  if (!dateStr) return '';
  const d = new Date(String(dateStr).slice(0, 10) + 'T12:00:00');
  if (isNaN(d)) return '';
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

// ── Theme ─────────────────────────────────────────────────────────────────────
function setupThemeToggle() {
  const btn = document.getElementById('themeToggle');
  if (!btn) return;
  function update() {
    btn.textContent = document.documentElement.dataset.theme === 'light' ? 'Dark' : 'Light';
  }
  update();
  btn.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('theme', next);
    update();
    updateTileLayer();
  });
}

// ── Map ───────────────────────────────────────────────────────────────────────
let map, tileLayer, markersGroup;
let allParties    = [];
let activeFilters = new Set(ALL_STATES);
let activeDayFilter = null; // null = all days
let initialFit    = false;

function tileUrl() {
  const dark = document.documentElement.dataset.theme !== 'light';
  return dark
    ? 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png'
    : 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png';
}

function initMap() {
  map = L.map('map', { zoomControl: true, preferCanvas: true });
  tileLayer = L.tileLayer(tileUrl(), {
    attribution: '&copy; <a href="https://carto.com/">CARTO</a> &copy; <a href="https://www.openstreetmap.org/copyright">OSM</a>',
    maxZoom: 19,
  }).addTo(map);
  markersGroup = L.layerGroup().addTo(map);
  // Default center in case no geocoded parties yet (Las Vegas strip)
  map.setView([36.105, -115.172], 14);
}

function updateTileLayer() {
  if (tileLayer) {
    tileLayer.setUrl(tileUrl());
  }
}

function markerStyle(state) {
  const dim = DIM_STATES.has(state);
  return {
    radius:      10,
    fillColor:   STATE_COLORS[state] || STATE_COLORS.new,
    color:       '#ffffff',
    weight:      2,
    opacity:     dim ? 0.5 : 0.9,
    fillOpacity: dim ? 0.35 : 0.75,
  };
}

function buildPopupHtml(p, state) {
  const dateLine = [formatDate(p.date), p.time].filter(Boolean).join(' · ');
  const options  = ALL_STATES.map(s =>
    `<option value="${s}"${s === state ? ' selected' : ''}>${s.charAt(0).toUpperCase() + s.slice(1)}</option>`
  ).join('');
  const rsvp = p.url
    ? `<a href="${esc(p.url)}" target="_blank" rel="noopener" class="map-popup-rsvp">RSVP →</a>`
    : '';
  return `<div class="map-popup">
    <div class="map-popup-title">${esc(p.title)}</div>
    ${dateLine ? `<div class="map-popup-meta">📅 ${esc(dateLine)}</div>` : ''}
    ${p.location ? `<div class="map-popup-meta">📍 ${esc(p.location)}</div>` : ''}
    ${p.host     ? `<div class="map-popup-meta">👤 ${esc(p.host)}</div>`     : ''}
    <div class="map-popup-actions">
      <select class="map-state-select" data-url="${esc(p.url)}">${options}</select>
      ${rsvp}
    </div>
  </div>`;
}

function renderMarkers() {
  markersGroup.clearLayers();
  const states   = getStates();
  const geocoded = allParties.filter(p => p.lat != null && p.lng != null);
  const visible  = geocoded.filter(p => {
    const st = states[stripUtmParams(p.url)] || 'new';
    const matchDay = activeDayFilter === null || String(p.date).slice(0, 10) === activeDayFilter;
    return activeFilters.has(st) && matchDay;
  });

  const bounds = [];
  for (const p of visible) {
    const key   = stripUtmParams(p.url);
    const state = states[key] || 'new';
    const marker = L.circleMarker([+p.lat, +p.lng], markerStyle(state));

    marker.bindPopup(buildPopupHtml(p, state), { maxWidth: 280 });
    marker.bindTooltip(p.title, { direction: 'top', offset: [0, -8] });

    // Wire state select after popup opens
    marker.on('popupopen', () => {
      const sel = marker.getPopup().getElement().querySelector('.map-state-select');
      if (sel) {
        sel.addEventListener('change', () => {
          const newState = sel.value;
          const s = getStates();
          if (newState === 'new') delete s[key]; else s[key] = newState;
          saveStates(s);
          marker.setStyle(markerStyle(newState));
          marker.setPopupContent(buildPopupHtml(p, newState));
          updateFilterBar(); // refresh counts
        });
      }
    });

    marker.addTo(markersGroup);
    bounds.push([+p.lat, +p.lng]);
  }

  if (bounds.length > 0 && !initialFit) {
    map.fitBounds(bounds, { padding: [50, 50], maxZoom: 16 });
    initialFit = true;
  }

  updateStatus(geocoded.length, allParties.length);
}

function updateStatus(geocoded, total) {
  const el = document.getElementById('mapStatus');
  if (!el) return;
  const missing = total - geocoded;
  el.textContent = missing > 0
    ? `${geocoded}/${total} geocoded — ${missing} missing`
    : `${geocoded} locations mapped`;
}

// ── Day filter bar ────────────────────────────────────────────────────────────
function updateDayFilter() {
  const container = document.getElementById('mapDayFilters');
  if (!container) return;

  const dates = [...new Set(
    allParties.filter(p => p.lat != null && p.lng != null && p.date).map(p => String(p.date).slice(0, 10))
  )].sort();

  if (dates.length === 0) { container.innerHTML = ''; return; }

  const allActive = activeDayFilter === null ? ' active' : '';
  const btns = [`<button class="cal-filter-btn${allActive}" data-mapday="all">All Days</button>`];
  for (const d of dates) {
    const label = new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
    const active = activeDayFilter === d ? ' active' : '';
    btns.push(`<button class="cal-filter-btn${active}" data-mapday="${d}">${label}</button>`);
  }
  container.innerHTML = btns.join('');

  container.querySelectorAll('[data-mapday]').forEach(btn => {
    btn.addEventListener('click', () => {
      activeDayFilter = btn.dataset.mapday === 'all' ? null : btn.dataset.mapday;
      renderMarkers();
      updateFilterBar();
      updateDayFilter();
    });
  });
}

// ── State filter bar ──────────────────────────────────────────────────────────
function updateFilterBar() {
  const states  = getStates();
  const counts  = Object.fromEntries(ALL_STATES.map(s => [s, 0]));
  // Count only geocoded events matching the active day filter
  const geocoded = allParties.filter(p => p.lat != null && p.lng != null);
  const pool = activeDayFilter ? geocoded.filter(p => String(p.date).slice(0, 10) === activeDayFilter) : geocoded;
  for (const p of pool) {
    const s = states[stripUtmParams(p.url)] || 'new';
    counts[s] = (counts[s] || 0) + 1;
  }

  const container = document.getElementById('mapFilters');
  if (!container) return;
  container.innerHTML = ALL_STATES.map(f => {
    const active = activeFilters.has(f) ? ' active' : '';
    const label  = f.charAt(0).toUpperCase() + f.slice(1);
    return `<button class="cal-filter-btn${active}" data-mapfilter="${f}">${label} <span class="cal-fbadge">${counts[f]}</span></button>`;
  }).join('');

  container.querySelectorAll('.cal-filter-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const f = btn.dataset.mapfilter;
      if (activeFilters.has(f)) activeFilters.delete(f); else activeFilters.add(f);
      if (activeFilters.size === 0) ALL_STATES.forEach(s => activeFilters.add(s));
      renderMarkers();
      updateFilterBar();
    });
  });
}

// ── Geocode button ────────────────────────────────────────────────────────────
function setupGeocodeBtn() {
  const btn = document.getElementById('geocodeBtn');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = 'Geocoding…';
    try {
      const res = await fetch('/api/geocode', { method: 'POST' });
      const data = await res.json();
      if (res.status === 429) {
        btn.textContent = data.error;
        setTimeout(() => { btn.textContent = 'Geocode Missing'; btn.disabled = false; }, 3000);
        return;
      }
      btn.textContent = data.queued > 0 ? `Running (${data.queued} parties)…` : 'Up to date!';
      // Reload parties after a delay to pick up new coords
      setTimeout(async () => {
        await loadParties();
        btn.textContent = 'Geocode Missing';
        btn.disabled = false;
      }, data.queued * 1200 + 2000); // rough wait for geocoding to finish
    } catch {
      btn.textContent = 'Error';
      setTimeout(() => { btn.textContent = 'Geocode Missing'; btn.disabled = false; }, 2000);
    }
  });
}

// ── Init ──────────────────────────────────────────────────────────────────────
async function loadParties() {
  try {
    const res = await fetch('/api/parties');
    if (res.ok) allParties = await res.json();
  } catch {}
  updateDayFilter();
  renderMarkers();
  updateFilterBar();
}

async function init() {
  setupThemeToggle();
  initMap();
  setupGeocodeBtn();
  await loadParties();
}

init();
