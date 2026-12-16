/**
 * Shared 24-hour persistent report cache helpers (zero Node.js dependencies).
 * Works uniformly with:
 *  - Cloudflare KV (`env.WRAPPED_CACHE`) on Cloudflare Workers / Pages
 *  - Local disk JSON store on Node.js (`scripts/dev-server.mjs` / self-hosted VPS)
 */

export const REPORT_CACHE_VERSION = 'v6';
export const REPORT_FRESH_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours fresh
export const REFRESH_COOLDOWN_MS = 60 * 1000; // 60s anti-spam cooldown for forced refresh=1
export const REPORT_STALE_TTL_SECONDS = 7 * 24 * 60 * 60; // Keep 7 days for stale-while-revalidate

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
