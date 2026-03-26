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

db.cleanupUtmUrls().catch(err => console.error('[startup] UTM cleanup failed:', err.message));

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
