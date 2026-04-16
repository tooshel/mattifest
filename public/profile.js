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
const VALID_STATES = ['new', 'interested', 'registered', 'confirmed', 'waitlisted', 'denied', 'skip'];

function getStates() {
  try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}'); } catch { return {}; }
}

function showMessage(msg, type = 'success') {
  const el = document.getElementById('message');
  el.textContent = msg;
  el.className = `message ${type}`;
  el.style.display = '';
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.style.display = 'none'; }, 4000);
}

// ── Export Events ─────────────────────────────────────────────────────────────
async function exportEvents() {
  const btn = document.getElementById('exportEventsBtn');
  btn.disabled = true;
  btn.textContent = 'Fetching…';
  try {
    const res = await fetch('/api/parties');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const parties = await res.json();
    const payload = { exported_at: new Date().toISOString(), count: parties.length, parties };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href     = url;
    a.download = `mattifest-events-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  } catch (err) {
    showMessage(`Export failed: ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Export Events';
  }
}

// ── Export ────────────────────────────────────────────────────────────────────
function exportData() {
  const payload = {
    exported_at: new Date().toISOString(),
    version: 1,
    states: getStates(),
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href     = url;
  a.download = `mattparties-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// ── Import ────────────────────────────────────────────────────────────────────
function importData(file) {
  const reader = new FileReader();
  reader.onload = e => {
    try {
      const parsed = JSON.parse(e.target.result);
      // Support both bare object and wrapped { version, states } format
      const raw = (parsed && typeof parsed.states === 'object') ? parsed.states : parsed;
      if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Expected an object');
      const states = {};
      for (const [url, v] of Object.entries(raw)) {
        if (!VALID_STATES.includes(v)) throw new Error(`Unknown state "${v}"`);
        states[stripUtmParams(url)] = v;
      }
      localStorage.setItem(LS_KEY, JSON.stringify(states));
      showMessage(`Imported ${Object.keys(states).length} states successfully.`, 'success');
      loadStats();
    } catch (err) {
      showMessage(`Import failed: ${err.message}`, 'error');
    }
  };
  reader.readAsText(file);
}

// ── Reset ─────────────────────────────────────────────────────────────────────
function resetData() {
  if (!confirm('Reset ALL party states? This cannot be undone.')) return;
  localStorage.removeItem(LS_KEY);
  showMessage('All states have been reset.', 'success');
  loadStats();
}

// ── Stats ─────────────────────────────────────────────────────────────────────
async function loadStats() {
  let total = 0;
  try {
    const res = await fetch('/api/parties');
    total = (await res.json()).length;
  } catch { /* server may not be up */ }

  const states = getStates();
  const counts = { interested: 0, registered: 0, confirmed: 0, waitlisted: 0, denied: 0, skip: 0 };
  for (const v of Object.values(states)) {
    if (counts[v] !== undefined) counts[v]++;
  }
  const newCount = total - counts.interested - counts.registered - counts.confirmed - counts.waitlisted - counts.denied - counts.skip;

  document.getElementById('stat-total').textContent      = total;
  document.getElementById('stat-new').textContent        = Math.max(0, newCount);
  document.getElementById('stat-interested').textContent = counts.interested;
  document.getElementById('stat-registered').textContent = counts.registered;
  document.getElementById('stat-confirmed').textContent  = counts.confirmed;
  document.getElementById('stat-waitlisted').textContent = counts.waitlisted;
  document.getElementById('stat-denied').textContent     = counts.denied;
  document.getElementById('stat-skip').textContent       = counts.skip;
}

// ── Push Notifications ────────────────────────────────────────────────────────
function urlBase64ToUint8Array(b64) {
  const pad = '='.repeat((4 - b64.length % 4) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
}

function updatePushUI(enabled) {
  const btn    = document.getElementById('pushToggle');
  const status = document.getElementById('pushStatus');
  if (enabled) {
    btn.textContent  = 'Disable Push Notifications';
    btn.className    = 'btn btn-danger';
    status.textContent = '● Enabled';
    status.className = 'push-status enabled';
  } else {
    btn.textContent  = 'Enable Push Notifications';
    btn.className    = 'btn btn-primary';
    status.textContent = '○ Disabled';
    status.className = 'push-status disabled';
  }
}

async function setupPushSection() {
  const section = document.getElementById('pushSection');
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    section.innerHTML = '<p style="color:var(--text3);font-size:.875rem">Push notifications are not supported in this browser.</p>';
    return;
  }

  let reg;
  try { reg = await navigator.serviceWorker.register('/sw.js'); }
  catch { section.innerHTML = '<p style="color:var(--text3);font-size:.875rem">Could not register service worker.</p>'; return; }

  const existing = await reg.pushManager.getSubscription();
  updatePushUI(!!existing);

  document.getElementById('pushToggle').addEventListener('click', async () => {
    const r   = await navigator.serviceWorker.ready;
    const sub = await r.pushManager.getSubscription();

    if (sub) {
      await sub.unsubscribe();
      await fetch('/api/push/subscribe', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: sub.endpoint }),
      });
      updatePushUI(false);
      showMessage('Push notifications disabled.', 'success');
    } else {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { showMessage('Notification permission denied.', 'error'); return; }
      try {
        const { publicKey } = await (await fetch('/api/push/vapid-public-key')).json();
        const newSub = await r.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        });
        await fetch('/api/push/subscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(newSub),
        });
        updatePushUI(true);
        showMessage('Push notifications enabled!', 'success');
      } catch (err) {
        showMessage(`Could not subscribe: ${err.message}`, 'error');
      }
    }
  });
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

// ── Init ──────────────────────────────────────────────────────────────────────
setupThemeToggle();
document.getElementById('exportEventsBtn').addEventListener('click', exportEvents);
document.getElementById('exportBtn').addEventListener('click', exportData);
document.getElementById('importBtn').addEventListener('click', () => document.getElementById('importFile').click());
document.getElementById('importFile').addEventListener('change', e => {
  if (e.target.files[0]) { importData(e.target.files[0]); e.target.value = ''; }
});
document.getElementById('resetBtn').addEventListener('click', resetData);

loadStats();
setupPushSection();
