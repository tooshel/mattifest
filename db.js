import pg from 'pg';

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

pool.on('error', (err) => {
  console.error('[db] Unexpected pool error:', err.message);
});

export async function upsertParty(party) {
  const { title, date, time, location, url, host, listed_date } = party;
  const result = await pool.query(
    `INSERT INTO parties (title, date, time, location, url, host, listed_date, first_seen_at, last_updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW())
     ON CONFLICT (url) DO UPDATE SET
       title           = EXCLUDED.title,
       date            = EXCLUDED.date,
       time            = EXCLUDED.time,
       location        = EXCLUDED.location,
       host            = EXCLUDED.host,
       listed_date     = EXCLUDED.listed_date,
       last_updated_at = NOW()
     RETURNING id, title, (xmax = 0) AS was_inserted`,
    [title, date || null, time || null, location || null, url, host || null, listed_date || null]
  );
  return result.rows[0];
}

export async function getAllParties() {
  const result = await pool.query('SELECT * FROM parties ORDER BY listed_date DESC NULLS LAST, first_seen_at DESC');
  return result.rows;
}

export async function upsertSubscription({ endpoint, p256dh, auth }) {
  await pool.query(
    `INSERT INTO push_subscriptions (endpoint, p256dh, auth)
     VALUES ($1, $2, $3)
     ON CONFLICT (endpoint) DO UPDATE SET
       p256dh = EXCLUDED.p256dh,
       auth   = EXCLUDED.auth`,
    [endpoint, p256dh, auth]
  );
}

export async function deleteSubscription(endpoint) {
  await pool.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [endpoint]);
}

export async function getAllSubscriptions() {
  const result = await pool.query('SELECT * FROM push_subscriptions');
  return result.rows;
}

export async function countSubscriptions() {
  const { rows } = await pool.query('SELECT COUNT(*) FROM push_subscriptions');
  return parseInt(rows[0].count, 10);
}

// Run on startup to add any new columns that didn't exist yet
export async function runMigrations() {
  await pool.query(`ALTER TABLE parties ADD COLUMN IF NOT EXISTS lat NUMERIC(9,6)`);
  await pool.query(`ALTER TABLE parties ADD COLUMN IF NOT EXISTS lng NUMERIC(9,6)`);
}

export async function getUngeocoded() {
  const { rows } = await pool.query(
    `SELECT id, location FROM parties WHERE lat IS NULL AND location IS NOT NULL AND location != ''`
  );
  return rows;
}

export async function updateLatLng(id, lat, lng) {
  await pool.query('UPDATE parties SET lat = $1, lng = $2 WHERE id = $3', [lat, lng, id]);
}

export async function cleanupUtmUrls() {
  const { rows } = await pool.query(`SELECT id, url FROM parties WHERE url LIKE '%utm_%'`);
  let cleaned = 0;
  for (const { id, url } of rows) {
    try {
      const u = new URL(url);
      const utmKeys = [...u.searchParams.keys()].filter(k => k.startsWith('utm_'));
      if (!utmKeys.length) continue;
      utmKeys.forEach(k => u.searchParams.delete(k));
      const cleanUrl = u.searchParams.size === 0 ? (u.origin + u.pathname + u.hash) : u.toString();
      try {
        await pool.query('UPDATE parties SET url = $1 WHERE id = $2', [cleanUrl, id]);
      } catch (e) {
        if (e.code === '23505') { // clean URL already exists — remove the UTM duplicate
          await pool.query('DELETE FROM parties WHERE id = $1', [id]);
        } else throw e;
      }
      cleaned++;
    } catch (e) {
      console.error('[db] cleanupUtmUrls:', e.message);
    }
  }
  if (cleaned > 0) console.log(`[db] Cleaned up ${cleaned} UTM URL(s)`);
}
