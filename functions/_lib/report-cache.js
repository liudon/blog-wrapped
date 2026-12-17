/**
 * Shared 24-hour persistent report, batch & opt-in recent showcase cache helpers (zero Node.js dependencies).
 * Works uniformly with:
 *  - Cloudflare KV (`env.WRAPPED_CACHE`) on Cloudflare Workers / Pages
 *  - Local disk JSON store on Node.js (`scripts/dev-server.mjs` / self-hosted VPS)
 */

import { canonicalBlogCacheKey, DEFAULT_ANALYZE_LIMITS, normalizeBlogUrl } from './blog-analyzer-core.js';
import { canonicalizeBatchItems } from './batch-token.js';

export const REPORT_CACHE_VERSION = 'v6';
export const REPORT_FRESH_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours fresh
export const REFRESH_COOLDOWN_MS = 60 * 1000; // 60s anti-spam cooldown for forced refresh=1
export const REPORT_STALE_TTL_SECONDS = 30 * 24 * 60 * 60; // Keep 30 days to match showcase wall retention
export const RECENT_TTL_MS = 30 * 24 * 60 * 60 * 1000; // Rolling 30-day retention for opted-in recent showcase
export const MAX_SHOWCASE_CARDS = 9;
export const MAX_RECENT_STORED = 80;
export const MAX_SHOWCASE_AVATAR_CHARS = 96 * 1024; // Cap embedded showcase avatar (~72KB raw) so 1 giant icon can't bloat /api/config
export const OPENED_TTL_SECONDS = 365 * 24 * 60 * 60; // Keep 1 year so opened-blog count never drops
export const OPENED_SYNC_INTERVAL_MS = 15 * 60 * 1000; // Sync KV key list at most once per 15 min
export const CONFIG_EDGE_CACHE_PATH = '/_cache/config/v3';

/**
 * Strip non-target-year posts from a wrappedFeed before embedding into `/api/config`
 * while preserving `earliestYear` so blog-age Easter eggs stay 100% identical.
 */
export function slimFeedForYear(feed, year = 2026) {
  if (!feed || !Array.isArray(feed.posts)) return feed;
  const prefix = `${year}-`;
  let earliest = Number.isInteger(feed.earliestYear) ? feed.earliestYear : null;
  const targetPosts = [];
  for (const p of feed.posts) {
    const y = Number(String(p?.date || '').slice(0, 4));
    if (Number.isInteger(y) && y >= 1990 && y <= year) {
      if (earliest == null || y < earliest) earliest = y;
    }
    if (String(p?.date || '').startsWith(prefix)) {
      targetPosts.push(p);
    }
  }
  return {
    ...feed,
    ...(earliest != null ? { earliestYear: earliest } : {}),
    posts: targetPosts,
  };
}

export function normalizeSiteDomain(raw) {
  return String(raw || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}

export function hasPhase1BlockedArticles(report) {
  const wf = report?.wrappedFeed;
  if (!wf) return false;
  if (wf.pending) {
    return (wf.pending.phase1BlockedBackfill || 0) > 0 || (wf.pending.phase1BlockedHydrate || 0) > 0;
  }
  return (wf.completeness?.failedBackfill || 0) > 0 || (wf.completeness?.failedHydrate || 0) > 0;
}

export function reportStoreKey(canonicalBlogKey, year) {
  return `report:${REPORT_CACHE_VERSION}:${year}:${canonicalBlogKey}`;
}

export async function readPersistentReport(store, canonicalBlogKey, year, now = Date.now()) {
  if (!store || typeof store.get !== 'function') return null;
  try {
    const raw = await store.get(reportStoreKey(canonicalBlogKey, year));
    if (!raw) return null;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!parsed || !parsed.report?.wrappedFeed) return null;
    const savedAt = Number(parsed.savedAt || 0);
    return {
      report: parsed.report,
      savedAt,
      stale: !savedAt || now - savedAt >= REPORT_FRESH_TTL_MS,
      withinCooldown: Boolean(savedAt && now - savedAt < REFRESH_COOLDOWN_MS),
    };
  } catch {
    return null;
  }
}

export async function writePersistentReport(store, canonicalBlogKey, year, report, now = Date.now()) {
  if (!store || typeof store.put !== 'function' || !report?.wrappedFeed) return false;
  try {
    const payload = JSON.stringify({ savedAt: now, report });
    await store.put(reportStoreKey(canonicalBlogKey, year), payload, {
      expirationTtl: REPORT_STALE_TTL_SECONDS,
    });
    return true;
  } catch {
    return false;
  }
}

export async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(String(text));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function computeBatchCacheHash({ mode, year, siteOrigin, items }) {
  const normalizedSite = normalizeBlogUrl(String(siteOrigin || '').trim());
  const canonicalItems = canonicalizeBatchItems(mode, items, DEFAULT_ANALYZE_LIMITS.batchSize);
  const keySeed = JSON.stringify({
    mode,
    year: Number(year),
    site: canonicalBlogCacheKey(normalizedSite),
    items: canonicalItems,
  });
  return sha256Hex(keySeed);
}

export function batchStoreKey(hash) {
  return `batch:${REPORT_CACHE_VERSION}:${hash}`;
}

export async function readPersistentBatch(store, hash, now = Date.now()) {
  if (!store || typeof store.get !== 'function' || !hash) return null;
  try {
    const raw = await store.get(batchStoreKey(hash));
    if (!raw) return null;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!parsed || !parsed.result || !parsed.result.complete) return null;
    const savedAt = Number(parsed.savedAt || 0);
    if (!savedAt || now - savedAt >= REPORT_FRESH_TTL_MS) return null;
    return parsed.result;
  } catch {
    return null;
  }
}

export async function writePersistentBatch(store, hash, result, now = Date.now()) {
  if (!store || typeof store.put !== 'function' || !hash || !result?.complete) return false;
  try {
    const payload = JSON.stringify({ savedAt: now, result });
    await store.put(batchStoreKey(hash), payload, {
      expirationTtl: Math.floor(REPORT_FRESH_TTL_MS / 1000),
    });
    return true;
  } catch {
    return false;
  }
}

function postHrefKey(raw) {
  if (!raw) return '';
  try {
    const u = new URL(raw);
    const h = /^#(?:\/|!\/?)/.test(u.hash || '') ? u.hash.replace(/\/+$/, '').toLowerCase() : '';
    return `${u.origin}${u.pathname.replace(/\/+$/, '') || '/'}${u.search}${h}`.toLowerCase();
  } catch {
    return String(raw).trim().replace(/\/+$/, '').toLowerCase();
  }
}

function postTitleKey(date, title) {
  return `${date}|${String(title || '').trim().toLowerCase().replace(/\s+/g, ' ')}`;
}

function applyCachedBatchToFeed(feed, batch) {
  if (!feed || !Array.isArray(feed.posts) || !batch) return;
  if (batch.mode === 'backfill' && Array.isArray(batch.posts) && batch.posts.length) {
    const seenHref = new Set();
    const seenTitle = new Set();
    for (const p of feed.posts) {
      if (p.href) seenHref.add(postHrefKey(p.href));
      seenTitle.add(postTitleKey(p.date, p.title));
    }
    let added = 0;
    for (const p of batch.posts) {
      if (!p || !p.date || !p.title) continue;
      const hk = p.href ? postHrefKey(p.href) : '';
      const tk = postTitleKey(p.date, p.title);
      if ((hk && seenHref.has(hk)) || seenTitle.has(tk)) continue;
      if (hk) seenHref.add(hk);
      seenTitle.add(tk);
      feed.posts.push({
        date: p.date,
        ...(Number.isInteger(p.hour) ? { hour: p.hour } : {}),
        title: p.title,
        href: p.href || '',
        words: p.words || 0,
        summary: Boolean(p.summary),
        tags: Array.isArray(p.tags) ? p.tags.slice(0, 20) : [],
      });
      added += 1;
    }
    if (added > 0) {
      feed.posts.sort(
        (a, b) =>
          a.date.localeCompare(b.date) || (a.hour ?? -1) - (b.hour ?? -1) || a.title.localeCompare(b.title),
      );
    }
  } else if (batch.mode === 'hydrate' && Array.isArray(batch.updates) && batch.updates.length) {
    const byHref = new Map();
    for (const p of feed.posts) {
      if (p.href) byHref.set(postHrefKey(p.href), p);
    }
    for (const upd of batch.updates) {
      if (!upd) continue;
      const post =
        (upd.href && byHref.get(postHrefKey(upd.href))) ||
        (upd.finalUrl && byHref.get(postHrefKey(upd.finalUrl)));
      if (!post) continue;
      if ((upd.words || 0) > (post.words || 0)) post.words = upd.words;
      if (!upd.summary && (upd.words || 0) > 0) post.summary = false;
      if ((!post.tags || !post.tags.length) && Array.isArray(upd.tags) && upd.tags.length) {
        post.tags = upd.tags.slice(0, 20);
      }
    }
  }
}

/**
 * If a cached feed has `pending` batches AND every batch is already persisted in `store`,
 * merge them server-side so `/api/config` can deliver a 100% complete feed in 1 round-trip
 * with zero client-side `/api/articles` follow-up calls.
 */
export async function hydrateFeedFromPersistentBatches(rawFeed, store, now = Date.now()) {
  if (!rawFeed || !rawFeed.pending || !store) return rawFeed;
  const pending = rawFeed.pending;
  const chunkSize = Math.max(
    1,
    Math.min(DEFAULT_ANALYZE_LIMITS.batchSize, Number(pending.batchSize) || DEFAULT_ANALYZE_LIMITS.batchSize),
  );
  const rawBackfill = Array.isArray(pending.backfill) ? pending.backfill : [];
  const normalBackfill = rawBackfill.filter((it) => !(typeof it === 'object' && it && it.timestamp == null));
  const spikeBackfill = rawBackfill.filter((it) => typeof it === 'object' && it && it.timestamp == null);

  const jobs = [];
  for (const [mode, list] of [
    ['backfill', normalBackfill],
    ['backfill', spikeBackfill],
    ['hydrate', Array.isArray(pending.hydrate) ? pending.hydrate : []],
  ]) {
    for (let i = 0; i < list.length; i += chunkSize) {
      const items = canonicalizeBatchItems(mode, list.slice(i, i + chunkSize), chunkSize);
      if (items.length) jobs.push({ mode, items });
    }
  }
  if (!jobs.length) {
    const cleaned = { ...rawFeed };
    delete cleaned.pending;
    return cleaned;
  }

  const cachedBatches = [];
  for (const job of jobs) {
    try {
      const hash = await computeBatchCacheHash({
        mode: job.mode,
        year: pending.year,
        siteOrigin: pending.origin,
        items: job.items,
      });
      const hit = await readPersistentBatch(store, hash, now);
      if (!hit) return rawFeed; // At least one batch not cached yet; fall back to normal signed pending flow
      cachedBatches.push(hit);
    } catch {
      return rawFeed;
    }
  }

  const merged = {
    ...rawFeed,
    posts: Array.isArray(rawFeed.posts) ? rawFeed.posts.map((p) => ({ ...p })) : [],
  };
  delete merged.pending;
  for (const b of cachedBatches) applyCachedBatchToFeed(merged, b);
  const truncated = Boolean(pending.truncated);
  const baseIncomplete = Boolean(pending.baseIncomplete);
  const failedBackfill = Number(pending.phase1BlockedBackfill) || 0;
  const failedHydrate = Number(pending.phase1BlockedHydrate) || 0;
  const isComplete = !truncated && !baseIncomplete && failedBackfill === 0 && failedHydrate === 0;
  merged.incomplete = !isComplete;
  merged.completeness = {
    complete: isComplete,
    truncated,
    rssUnbackfilled: baseIncomplete,
    failedBackfill,
    failedHydrate,
    failedBatches: 0,
  };
  return merged;
}

export function recentStoreKey(year) {
  return `recent:${REPORT_CACHE_VERSION}:${year}`;
}

export async function readRecentBlogs(store, year, now = Date.now()) {
  if (!store || typeof store.get !== 'function') return [];
  try {
    const raw = await store.get(recentStoreKey(year));
    if (!raw) return [];
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((it) => it && typeof it.blog === 'string' && it.blog.trim() && now - Number(it.addedAt || 0) < RECENT_TTL_MS)
      .slice(0, MAX_RECENT_STORED);
  } catch {
    return [];
  }
}

export async function addRecentBlog(store, year, { blog, host }, now = Date.now()) {
  if (!store || typeof store.put !== 'function' || !blog) return [];
  const current = await readRecentBlogs(store, year, now);
  const key = blog.trim().toLowerCase();
  const next = [
    { blog: blog.trim(), host: String(host || blog).trim().toLowerCase(), addedAt: now },
    ...current.filter((it) => it.blog.toLowerCase() !== key),
  ].slice(0, MAX_RECENT_STORED);
  await store.put(recentStoreKey(year), JSON.stringify(next), {
    expirationTtl: Math.floor(RECENT_TTL_MS / 1000),
  });
  return next;
}

export async function removeRecentBlog(store, year, blog, now = Date.now()) {
  if (!store || typeof store.put !== 'function' || !blog) return [];
  const current = await readRecentBlogs(store, year, now);
  const key = blog.trim().toLowerCase();
  const next = current.filter((it) => it.blog.toLowerCase() !== key);
  await store.put(recentStoreKey(year), JSON.stringify(next), {
    expirationTtl: Math.floor(RECENT_TTL_MS / 1000),
  });
  return next;
}

export function openedStoreKey(year) {
  return `opened:${REPORT_CACHE_VERSION}:${year}`;
}

async function listReportBlogKeys(store, year, maxPages = 10) {
  if (!store || typeof store.list !== 'function') return [];
  const prefix = `report:${REPORT_CACHE_VERSION}:${year}:`;
  const found = [];
  let cursor;
  for (let page = 0; page < maxPages; page += 1) {
    const res = await store.list(cursor ? { prefix, cursor } : { prefix });
    const keys = Array.isArray(res?.keys) ? res.keys : [];
    for (const entry of keys) {
      const name = typeof entry === 'string' ? entry : entry?.name;
      if (typeof name === 'string' && name.startsWith(prefix)) {
        const slug = name.slice(prefix.length).trim().toLowerCase();
        if (slug) found.push(slug);
      }
    }
    if (!res || res.list_complete || !res.cursor) break;
    cursor = res.cursor;
  }
  return found;
}

/**
 * Maintains a monotonic, deduplicated set of unique blogs that opened their annual report in `year`.
 * Uses periodic `store.list()` union against `report:<ver>:<year>:*` (at most once per 15 min)
 * so:
 *  - `/api/report` pays ZERO extra KV writes
 *  - historical blogs from before deployment are automatically backfilled on first read
 *  - revisiting the same blog after report cache expiration NEVER double-counts it
 */
export async function readOpenedBlogsCount(store, year, { waitUntil = null, now = Date.now() } = {}) {
  if (!store || typeof store.get !== 'function') return null;

  let existing = null;
  try {
    const raw = await store.get(openedStoreKey(year));
    if (raw) {
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (parsed && Array.isArray(parsed.blogs)) {
        existing = {
          syncedAt: Number(parsed.syncedAt || 0),
          blogs: parsed.blogs.filter((b) => typeof b === 'string' && b.trim()),
        };
      }
    }
  } catch {
    existing = null;
  }

  const needsSync = !existing || now - existing.syncedAt >= OPENED_SYNC_INTERVAL_MS;

  const runSync = async () => {
    if (typeof store.list !== 'function' || typeof store.put !== 'function') {
      return existing ? existing.blogs.length : null;
    }
    try {
      const discovered = await listReportBlogKeys(store, year);
      const merged = new Set((existing?.blogs || []).map((b) => b.toLowerCase()));
      for (const b of discovered) merged.add(b);
      const blogs = [...merged];
      await store.put(openedStoreKey(year), JSON.stringify({ syncedAt: now, blogs }), {
        expirationTtl: OPENED_TTL_SECONDS,
      });
      return blogs.length;
    } catch {
      return existing ? existing.blogs.length : null;
    }
  };

  if (!needsSync) {
    return existing.blogs.length;
  }

  // First-ever read: await backfill immediately so the very first response shows the true count.
  if (!existing) {
    return runSync();
  }

  // Subsequent 15-min refresh: run in background when `waitUntil` is available for 0ms added TTFB.
  if (waitUntil) {
    waitUntil(runSync());
    return existing.blogs.length;
  }
  return runSync();
}
