import axios from 'axios';
import * as cheerio from 'cheerio';

const SOURCE_URL = 'https://conferenceparties.com/next26/';

function slugify(str) {
  return str.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function stripUtmParams(url) {
  if (!url) return url;
  try {
    const u = new URL(url);
    [...u.searchParams.keys()].filter(k => k.startsWith('utm_')).forEach(k => u.searchParams.delete(k));
    return u.searchParams.size === 0 ? (u.origin + u.pathname + u.hash) : u.toString();
  } catch { return url; }
}

// Parse "3/11" → "2026-03-11" (months Oct–Dec assumed 2025, else 2026)
function parseListedDate(str) {
  if (!str) return null;
  const m = str.match(/^(\d{1,2})\/(\d{1,2})$/);
  if (!m) return null;
  const month = parseInt(m[1], 10);
  const day   = parseInt(m[2], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const year = month >= 10 ? 2025 : 2026;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export async function scrapeParties() {
  let res;
  try {
    res = await axios.get(SOURCE_URL, {
      timeout: 20000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        'Cache-Control': 'no-cache',
      },
      maxRedirects: 5,
      decompress: true,
    });
  } catch (err) {
    console.error('[scraper] Fetch failed:', err.message);
    return [];
  }

  const html = typeof res.data === 'string' ? res.data : String(res.data);
  console.log(`[scraper] HTTP ${res.status}, body ${html.length} chars`);

  const $ = cheerio.load(html);

  const table = $('table').first();
  if (!table.length) {
    console.warn('[scraper] No table found in HTML');
    return [];
  }

  const parties = [];
  let currentDate = null;

  table.find('tr').each((_i, row) => {
    const cells = $(row).find('td');

    // ── Date-header rows: single cell (colspan=5) containing an h2 with a date ──
    if (cells.length === 1) {
      const h2text = $(cells[0]).find('h2').text().trim();
      const m = h2text.match(/[-\u2013]\s+([A-Z][a-z]+ \d{1,2},\s*\d{4})/);
      if (m) {
        const d = new Date(m[1].trim());
        if (!isNaN(d.getTime())) {
          currentDate = d.toISOString().split('T')[0];
          console.log(`[scraper] Date section: ${currentDate}`);
        }
      }
      return; // skip regardless — single-cell rows are never party rows
    }

    if (cells.length < 4) return;

    // ── Column-header rows: first cell text is "Time" ─────────────────────────
    const firstText = $(cells[0]).text().trim().toLowerCase();
    if (firstText === 'time') return;

    // ── Party row ─────────────────────────────────────────────────────────────
    const time = $(cells[0]).text().trim();
    const host = $(cells[1]).text().trim();

    const linkEl = $(cells[2]).find('a').first();
    if (!linkEl.length) return; // no RSVP link → not a real party row

    // Strip tooltip spans from title text
    const linkClone = linkEl.clone();
    linkClone.find('.tooltipsall, .tooltip, [class*="tooltip"]').remove();
    const title = linkClone.text().replace(/\s+/g, ' ').trim();
    const rsvpUrl = linkEl.attr('href') || null;

    const locationEl = $(cells[3]).clone();
    locationEl.find('br').replaceWith(', ');
    const location = locationEl.text().replace(/,\s*,/g, ',').replace(/\s+/g, ' ').trim();
    const listedDate = cells.length >= 5 ? $(cells[4]).text().trim() : '';

    if (!title) return;

    const uniqueUrl = (rsvpUrl && (rsvpUrl.startsWith('http://') || rsvpUrl.startsWith('https://')))
      ? stripUtmParams(rsvpUrl)
      : `local://${slugify(title)}-${currentDate || 'tbd'}`;

    parties.push({
      title,
      date: currentDate,
      time: time || null,
      location: location || null,
      url: uniqueUrl,
      host: host || null,
      listed_date: parseListedDate(listedDate),
    });
  });

  console.log(`[scraper] Found ${parties.length} parties`);
  return parties;
}
