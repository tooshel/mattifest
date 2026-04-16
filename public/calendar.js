// ── Helpers ───────────────────────────────────────────────────────────────────
const LS_KEY = 'partyStates';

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

function esc(str) {
  return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ── Theme Toggle ──────────────────────────────────────────────────────────────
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
  });
}

// ── Time Parsing ──────────────────────────────────────────────────────────────
function parseTimeRange(str) {
  if (!str) return null;
  const s = str.replace(/[\u2013\u2014\u2212]/g, '-').trim();
  const m = s.match(/^(\d{1,2}(?::\d{2})?)\s*(am|pm)?\s*-\s*(\d{1,2}(?::\d{2})?)\s*(am|pm)/i);
  if (!m) return null;
  const endMer   = m[4].toLowerCase();
  const startMer = m[2] ? m[2].toLowerCase() : endMer;
  function toH(t, mer) {
    const p = t.match(/^(\d{1,2})(?::(\d{2}))?/);
    if (!p) return null;
    let h = +p[1], min = p[2] ? +p[2] : 0;
    if (mer === 'pm' && h !== 12) h += 12;
    if (mer === 'am' && h === 12) h = 0;
    return h + min / 60;
  }
  const start = toH(m[1], startMer);
  let   end   = toH(m[3], endMer);
  if (start === null || end === null) return null;
  if (end < start) end += 24;
  return { start, end };
}

// ── Calendar ──────────────────────────────────────────────────────────────────
let allParties    = [];
const ALL_STATES  = ['new', 'interested', 'registered', 'confirmed', 'waitlisted', 'denied', 'skip'];
let activeFilters = new Set(ALL_STATES);

function renderCalendar() {
  const container = document.getElementById('calendarContainer');
  if (!container) return;

  const PX = 60; // pixels per hour — more generous on a wide page

  const states = getStates();

  const allEvs = allParties.map(p => {
    const r = parseTimeRange(p.time);
    if (!p.date || !r) return null;
    const key = stripUtmParams(p.url);
    return { party: p, start: r.start, end: r.end, state: states[key] || 'new' };
  }).filter(Boolean);

  // Count per state for filter badges
  const counts = { all: allEvs.length, new: 0, interested: 0, registered: 0, confirmed: 0, waitlisted: 0, denied: 0, skip: 0 };
  for (const e of allEvs) counts[e.state] = (counts[e.state] || 0) + 1;

  // Filter bar — each button independently toggleable
  let filterHtml = `<div class="cal-filters">`;
  for (const f of ALL_STATES) {
    const active = activeFilters.has(f) ? ' active' : '';
    const label  = f.charAt(0).toUpperCase() + f.slice(1);
    filterHtml += `<button class="cal-filter-btn${active}" data-calfilter="${f}">${label} <span class="cal-fbadge">${counts[f] ?? 0}</span></button>`;
  }
  filterHtml += `</div>`;

  // Apply filter
  const evs = allEvs.filter(e => activeFilters.has(e.state));

  if (!evs.length) {
    container.innerHTML = filterHtml + `<p style="color:var(--text3);font-size:.9rem;margin-top:1rem">No events match the selected filters.</p>`;
    wireFilters(container);
    return;
  }

  // Group by date
  const byDay = {};
  for (const e of evs) {
    const d = String(e.party.date).slice(0, 10);
    (byDay[d] || (byDay[d] = [])).push(e);
  }
  const days = Object.keys(byDay).sort();

  // Time bounds from filtered events
  let minH = 23, maxH = 1;
  for (const e of evs) {
    minH = Math.min(minH, Math.floor(e.start));
    maxH = Math.max(maxH, Math.ceil(e.end));
  }
  maxH = Math.min(maxH, 26);

  // Assign overlap columns (greedy)
  for (const day of days) {
    const list = byDay[day].sort((a, b) => a.start - b.start);
    const cols = [];
    for (const e of list) {
      let placed = false;
      for (let c = 0; c < cols.length; c++) {
        if (cols[c].end <= e.start) { cols[c] = e; e._col = c; placed = true; break; }
      }
      if (!placed) { e._col = cols.length; cols.push(e); }
    }
    const n = Math.max(cols.length, 1);
    for (const e of list) e._ncols = n;
  }

  const gridH = (maxH - minH) * PX;

  function hLabel(h) {
    const hh = ((h % 24) + 24) % 24;
    if (hh === 0)  return '12AM';
    if (hh < 12)   return `${hh}AM`;
    if (hh === 12) return '12PM';
    return `${hh - 12}PM`;
  }

  let html = `<div class="cal-scroll"><div class="cal-wrap">`;

  // Header row
  html += `<div class="cal-row"><div class="cal-gutter-hdr"></div>`;
  for (const day of days) {
    const d = new Date(day + 'T12:00:00');
    html += `<div class="cal-day-hdr">${d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}</div>`;
  }
  html += `</div>`;

  // Body row
  html += `<div class="cal-row">`;
  html += `<div class="cal-gutter" style="height:${gridH}px">`;
  for (let h = minH; h <= maxH; h++) {
    html += `<div class="cal-hlabel" style="top:${(h - minH) * PX}px">${hLabel(h)}</div>`;
  }
  html += `</div>`;

  for (const day of days) {
    html += `<div class="cal-day-col" style="height:${gridH}px">`;
    for (let h = minH; h <= maxH; h++) {
      html += `<div class="cal-hline" style="top:${(h - minH) * PX}px"></div>`;
    }
    for (const e of byDay[day]) {
      const top    = (e.start - minH) * PX;
      const height = Math.max((e.end - e.start) * PX - 2, 22);
      const left   = `${(e._col / e._ncols) * 100}%`;
      const width  = `calc(${100 / e._ncols}% - 3px)`;
      const tip    = [e.party.title, e.party.time, e.party.location ? '📍 ' + e.party.location : ''].filter(Boolean).join(' · ');
      html += `<div class="cal-event state-${e.state}" title="${esc(tip)}"
        style="top:${top}px;height:${height}px;left:${left};width:${width}">
        <div class="cal-evt-title">${esc(e.party.title)}</div>
        <div class="cal-evt-time">${esc(e.party.time || '')}</div>
        ${e.party.location ? `<div class="cal-evt-loc">📍 ${esc(e.party.location)}</div>` : ''}
      </div>`;
    }
    html += `</div>`;
  }

  html += `</div></div></div>`;

  html += `<div class="cal-legend">
    <span class="cal-legend-item ln-new">New</span>
    <span class="cal-legend-item ln-interested">Interested</span>
    <span class="cal-legend-item ln-registered">Registered</span>
    <span class="cal-legend-item ln-confirmed">Confirmed</span>
    <span class="cal-legend-item ln-waitlisted">Waitlisted</span>
    <span class="cal-legend-item ln-denied">Denied</span>
    <span class="cal-legend-item ln-skip">Skip</span>
  </div>`;

  container.innerHTML = filterHtml + html;
  wireFilters(container);
}

function wireFilters(container) {
  container.querySelectorAll('.cal-filter-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const f = btn.dataset.calfilter;
      if (activeFilters.has(f)) {
        activeFilters.delete(f);
      } else {
        activeFilters.add(f);
      }
      // If everything deselected, reset to all
      if (activeFilters.size === 0) ALL_STATES.forEach(s => activeFilters.add(s));
      renderCalendar();
    });
  });
}

// ── Init ──────────────────────────────────────────────────────────────────────
async function init() {
  setupThemeToggle();
  try {
    const res = await fetch('/api/parties');
    if (res.ok) allParties = await res.json();
  } catch {}
  renderCalendar();
}

init();
