import "dotenv/config";
import express from "express";
import cron from "node-cron";
import webpush from "web-push";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import * as db from "./db.js";
import { scrapeParties } from "./scraper.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();

// VAPID setup
webpush.setVapidDetails(
  process.env.VAPID_EMAIL || "mailto:admin@localhost",
  process.env.VAPID_PUBLIC_KEY || "",
  process.env.VAPID_PRIVATE_KEY || "",
);

app.use(express.json());
app.use(express.static(join(__dirname, "public"), {
  etag: false,
  setHeaders: process.env.NODE_ENV !== 'production'
    ? (res) => res.set('Cache-Control', 'no-cache, no-store, must-revalidate')
    : undefined,
}));

// ── API Routes ────────────────────────────────────────────────────────────────

app.get("/api/parties", async (_req, res) => {
  try {
    const parties = await db.getAllParties();
    res.json(parties);
  } catch (err) {
    console.error("[api] GET /api/parties failed:", err.message);
    res.status(500).json({ error: "Database error" });
  }
});

app.get("/api/push/vapid-public-key", (_req, res) => {
  res.json({ publicKey: process.env.VAPID_PUBLIC_KEY || "" });
});

app.post("/api/push/subscribe", async (req, res) => {
  const { endpoint, keys } = req.body;
  if (!endpoint || !keys?.p256dh || !keys?.auth) {
    return res.status(400).json({ error: "Invalid subscription payload" });
  }
  try {
    const count = await db.countSubscriptions();
    if (count >= 20) {
      return res.status(429).json({ error: "Subscription limit reached" });
    }
    await db.upsertSubscription({
      endpoint,
      p256dh: keys.p256dh,
      auth: keys.auth,
    });
    res.status(201).json({ ok: true });
  } catch (err) {
    console.error("[api] Subscribe failed:", err.message);
    res.status(500).json({ error: "Could not save subscription" });
  }
});

app.delete("/api/push/subscribe", async (req, res) => {
  const { endpoint } = req.body;
  if (!endpoint) return res.status(400).json({ error: "Missing endpoint" });
  try {
    await db.deleteSubscription(endpoint);
    res.json({ ok: true });
  } catch (err) {
    console.error("[api] Unsubscribe failed:", err.message);
    res.status(500).json({ error: "Could not remove subscription" });
  }
});

// ── Geocoding (Nominatim/OpenStreetMap, no API key required) ─────────────────

// Append city context so Nominatim can find venue-only names like "Skyfall Lounge"
const GEO_CONTEXT = process.env.GEOCODE_CONTEXT || 'Las Vegas, NV, USA';

// Known Las Vegas hotels/landmarks — sorted longest-first to avoid "Wynn" matching before "Wynn Las Vegas"
const LV_HOTELS = [
  'Mandalay Bay', 'MGM Grand', 'Aria Resort & Casino', 'Aria Resort', 'Aria',
  'Bellagio', 'Park MGM', 'Vdara', 'New York-New York', 'Excalibur', 'Luxor',
  'Tropicana', 'Caesars Palace', "Harrah's Las Vegas", "Harrah's", "Bally's",
  'Horseshoe Las Vegas', 'Horseshoe', 'Flamingo', 'The Cromwell', 'Cromwell',
  'The Cosmopolitan of Las Vegas', 'Cosmopolitan', 'The LINQ Hotel', 'LINQ Hotel', 'LINQ',
  'The Venetian Resort', 'Venetian', 'The Palazzo', 'Palazzo',
  'Wynn Las Vegas', 'Wynn Hotel', 'Wynn', 'Encore at Wynn', 'Encore',
  'Treasure Island', 'Resorts World Las Vegas', 'Resorts World',
  'The Mirage', 'Mirage', 'Sahara Las Vegas', 'Sahara',
  'Rio All-Suite', 'Rio', 'Virgin Hotels Las Vegas', 'Virgin Hotels',
  'Westgate Las Vegas', 'Westgate', 'Golden Nugget', 'Fremont Hotel',
  'Paris Las Vegas', 'Paris Hotel', 'W Las Vegas', 'W Hotel',
  'Allegiant Stadium', 'T-Mobile Arena', 'Las Vegas Convention Center',
].sort((a, b) => b.length - a.length);

function extractHotelFallback(location) {
  for (const hotel of LV_HOTELS) {
    if (location.toLowerCase().includes(hotel.toLowerCase())) return hotel;
  }
  return null;
}

// Extract a street address from a concatenated location string
// e.g. "Dream Racing LV7000 N Las Vegas Blvd" → "7000 N Las Vegas Blvd"
function extractStreetAddress(location) {
  const m = location.match(/\d+\s+(?:[NSEWnsew]\s+)?[A-Za-z][A-Za-z0-9\s]+(?:Blvd|Ave|St|Rd|Ln|Dr|Way|Pkwy|Cir|Ct|Pl)\.?(?:\s|$)/i);
  return m ? m[0].trim() : null;
}

async function nominatimFetch(query) {
  const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=json&limit=1`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mattifest/1.0 (personal conference party tracker)' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) { console.warn(`[geo] HTTP ${res.status}: ${query}`); return null; }
  const data = await res.json();
  return data.length ? data[0] : null;
}

async function geocodeLocation(location) {
  const withCtx = (s) => s.toLowerCase().includes('las vegas') ? s : `${s}, ${GEO_CONTEXT}`;
  const seen = new Set();
  const candidates = [];

  const push = (s) => { if (s && !seen.has(s)) { seen.add(s); candidates.push(s); } };

  // 1. Full string + context
  push(withCtx(location));

  // 2. Comma-separated hotel part (e.g. "Border Grill, Mandalay Bay" → "Mandalay Bay")
  const commaIdx = location.indexOf(',');
  if (commaIdx > 0) push(withCtx(location.slice(commaIdx + 1).trim()));

  // 3. Street address extracted from concatenated string (e.g. "Dream Racing LV7000 N Las Vegas Blvd")
  const addr = extractStreetAddress(location);
  if (addr) push(withCtx(addr));

  // 4. Known hotel/landmark name extracted from concatenated string (e.g. "Border GrillMandalay Bay")
  const hotel = extractHotelFallback(location);
  if (hotel) push(withCtx(hotel));

  for (let i = 0; i < candidates.length; i++) {
    if (i > 0) await new Promise(r => setTimeout(r, 1100)); // Nominatim rate limit between retries
    const hit = await nominatimFetch(candidates[i]);
    if (hit) {
      console.log(`[geo] ✓ ${location} → ${hit.lat}, ${hit.lon} (${hit.display_name.split(',')[0]})`);
      return { lat: parseFloat(hit.lat), lng: parseFloat(hit.lon) };
    }
  }

  console.warn(`[geo] No result: ${location}`);
  return null;
}

let geocodeRunning = false;

async function geocodeNewParties() {
  if (geocodeRunning) return;
  geocodeRunning = true;
  try {
    const rows = await db.getUngeocoded();
    if (!rows.length) return;
    console.log(`[geo] Geocoding ${rows.length} parties…`);
    let ok = 0;
    for (const { id, location } of rows) {
      const coords = await geocodeLocation(location);
      if (coords) {
        await db.updateLatLng(id, coords.lat, coords.lng);
        ok++;
      }
      await new Promise(r => setTimeout(r, 1100)); // Nominatim: max 1 req/sec
    }
    console.log(`[geo] Done: ${ok}/${rows.length} geocoded`);
  } catch (err) {
    console.error('[geo] Error:', err.message);
  } finally {
    geocodeRunning = false;
  }
}

let lastGeocode = 0;
app.post('/api/geocode', async (_req, res) => {
  const now = Date.now();
  if (geocodeRunning) return res.status(429).json({ error: 'Already running' });
  if (now - lastGeocode < 60_000) return res.status(429).json({ error: 'Rate limited — wait a minute' });
  lastGeocode = now;
  const rows = await db.getUngeocoded();
  res.json({ queued: rows.length });
  geocodeNewParties(); // run in background
});

// Manual scrape trigger — rate-limited to once per 5 minutes
let lastManualScrape = 0;
if (process.env.NODE_ENV !== "production") {
  app.post("/api/scrape", async (_req, res) => {
    const now = Date.now();
    if (now - lastManualScrape < 5 * 60 * 1000) {
      return res.status(429).json({ error: "Rate limited — wait a few minutes" });
    }
    lastManualScrape = now;
    try {
      const result = await runScrapeJob();
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
}

// ── Scrape Job ────────────────────────────────────────────────────────────────

let scrapeRunning = false;

async function runScrapeJob() {
  const parties = await scrapeParties();

  if (parties.length === 0) {
    console.warn(
      "[scraper] WARNING: 0 parties found — site structure may have changed, skipping upsert",
    );
    return { added: 0, updated: 0, total: 0 };
  }

  const newParties = [];
  let updated = 0;

  for (const party of parties) {
    const row = await db.upsertParty(party);
    if (row.was_inserted) {
      newParties.push(party);
    } else {
      updated++;
    }
  }

  console.log(
    `[scraper] Done: ${newParties.length} new, ${updated} updated, ${parties.length} total`,
  );

  if (newParties.length > 0) {
    await sendPushNotifications(newParties);
  }

  // Geocode any new parties that have a location but no coordinates (background)
  geocodeNewParties();

  return { added: newParties.length, updated, total: parties.length };
}

async function sendPushNotifications(newParties) {
  if (!process.env.VAPID_PUBLIC_KEY) return;

  const subscriptions = await db.getAllSubscriptions();
  if (subscriptions.length === 0) return;

  const count = newParties.length;
  const payload = JSON.stringify({
    title: `${count} new ${count === 1 ? "party" : "parties"} listed!`,
    body: newParties
      .slice(0, 3)
      .map((p) => p.title)
      .join(" • "),
    url: "/",
  });

  await Promise.allSettled(
    subscriptions.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          payload,
        );
      } catch (err) {
        if (err.statusCode === 410) {
          await db.deleteSubscription(sub.endpoint);
          console.log("[push] Removed expired subscription");
        } else {
          console.error("[push] Send failed:", err.message);
        }
      }
    }),
  );
}

// ── Cron (every hour, on the hour) ───────────────────────────────────────────

cron.schedule("0 * * * *", async () => {
  if (scrapeRunning) {
    console.log("[cron] Skipping — previous scrape still running");
    return;
  }
  scrapeRunning = true;
  console.log("[cron] Starting hourly scrape...");
  try {
    await runScrapeJob();
  } catch (err) {
    console.error("[cron] Scrape failed:", err.message);
  } finally {
    scrapeRunning = false;
  }
});

// ── Start ─────────────────────────────────────────────────────────────────────

const PORT = process.env.PORT || 3000;

(async () => {
  await db.runMigrations().catch(err => console.error('[startup] Migration failed:', err.message));
  db.cleanupUtmUrls().catch(err => console.error('[startup] UTM cleanup failed:', err.message));
  geocodeNewParties(); // geocode any existing parties missing coords
})();

app.listen(PORT, "0.0.0.0", () => {
  console.log(`\nMattifest running → http://localhost:${PORT}`);
  console.log("[cron] Hourly scrape scheduled (runs at :00 each hour)");
  if (process.env.NODE_ENV !== "production") {
    console.log(
      "[dev]  POST http://localhost:" +
        PORT +
        "/api/scrape  to trigger manually\n",
    );
  }
});
