/**
 * Cloudflare Pages Function & Workers handler:
 *   GET /api/config
 *
 * Exposes public runtime UI configuration (`EXAMPLE_BLOGS` pinned first + opted-in recent
 * blogs from `env.WRAPPED_CACHE` KV filling up to 6 cards), caches the composed response
 * in Cloudflare Edge Cache (`caches.default`, 60s) for ~5ms TTFB, merges cached follow-up
 * batches server-side, and strips non-2026 posts to keep payload compact.
 */

import { analyzeBlogCore, canonicalBlogCacheKey, DEFAULT_ANALYZE_LIMITS, normalizeBlogUrl } from '../_lib/blog-analyzer-core.js';
import { hasValidSigningSecret, signPendingBatches } from '../_lib/batch-token.js';
import {
  CONFIG_EDGE_CACHE_PATH,
  hasPhase1BlockedArticles,
  hydrateFeedFromPersistentBatches,
  MAX_SHOWCASE_CARDS,
  normalizeSiteDomain,
  readPersistentReport,
  readRecentBlogs,
  slimFeedForYear,
  writePersistentReport,
} from '../_lib/report-cache.js';
import { buildPublicConfig, isBlockedBlog, parseBlockedBlogs } from '../_lib/site-config.js';

const REPORT_YEAR = 2026;

function toClientConfigResponse(body, cacheable) {
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      // Use `no-cache` for browsers so Cloudflare's default 4h Browser Cache TTL never
      // overrides a short max-age; L1 Edge Cache (`caches.default`, 60s) still accelerates TTFB.
      'Cache-Control': cacheable ? 'no-cache' : 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

async function prepareEmbeddedFeed(rawFeed, { siteDomain, signingSecret, kvStore }) {
  if (!rawFeed) return { feed: null, mergedNow: false };
  const hadPending = Boolean(rawFeed.pending);
  const hydrated = await hydrateFeedFromPersistentBatches(rawFeed, kvStore);
  const mergedNow = hadPending && !hydrated.pending;
  const slimmed = slimFeedForYear(hydrated, REPORT_YEAR);
  const withDomain = siteDomain ? { ...slimmed, serviceDomain: siteDomain } : slimmed;
  if (!withDomain.pending) return { feed: withDomain, mergedNow, fullMerged: hydrated };
  if (!hasValidSigningSecret(signingSecret)) return { feed: null, mergedNow: false };
  const signedPending = await signPendingBatches(withDomain.pending, { secret: signingSecret });
  return { feed: { ...withDomain, pending: signedPending }, mergedNow: false };
}

export async function onRequestGet(context) {
  const { request, env, waitUntil } = context || {};
  const edgeCache = typeof caches !== 'undefined' && caches.default ? caches.default : null;
  const origin = request?.url ? new URL(request.url).origin : 'https://localhost';
  const configCacheKey = new Request(new URL(CONFIG_EDGE_CACHE_PATH, origin).href, { method: 'GET' });

  // Fast L1 Edge Cache hit (~2-5ms TTFB without sequential KV round-trips)
  if (edgeCache) {
    try {
      const edgeHit = await edgeCache.match(configCacheKey);
      if (edgeHit) return toClientConfigResponse(edgeHit.body, true);
    } catch {}
  }

  const base = buildPublicConfig(env);
  const blocked = parseBlockedBlogs(env?.BLOCKED_BLOGS);
  const siteDomain = normalizeSiteDomain(env?.SITE_DOMAIN || '');
  const signingSecret = env?.BATCH_SIGNING_SECRET;
  const kvStore = env?.WRAPPED_CACHE || null;

  let scheduledRefresh = false;
  let allEmbedded = base.examples.length > 0;
  let hasSignedPending = false;

  const pinnedKeys = new Set(base.examples.map((it) => it.blog.toLowerCase()));

  // 1. Hydrate pinned EXAMPLE_BLOGS first
  const pinnedExamples = await Promise.all(
    base.examples.map(async (item) => {
      let normalizedUrl = '';
      let canonicalKey = '';
      try {
        normalizedUrl = normalizeBlogUrl(item.blog);
        canonicalKey = canonicalBlogCacheKey(normalizedUrl);
      } catch {
        allEmbedded = false;
        return item;
      }

      let cachedFeed = null;

      if (kvStore) {
        const hit = await readPersistentReport(kvStore, canonicalKey, REPORT_YEAR);
        if (hit?.report?.wrappedFeed) {
          const prepared = await prepareEmbeddedFeed(hit.report.wrappedFeed, { siteDomain, signingSecret, kvStore });
          cachedFeed = prepared.feed;
          // Persist newly merged multi-batch feed back into KV (preserving original savedAt TTL)
          // so subsequent KV reads finish in 1 single read without re-merging batches
          if (prepared.mergedNow && prepared.fullMerged) {
            const writeMerged = writePersistentReport(
              kvStore,
              canonicalKey,
              REPORT_YEAR,
              { ...hit.report, wrappedFeed: prepared.fullMerged },
              hit.savedAt || Date.now(),
            );
            if (waitUntil) waitUntil(writeMerged);
            else await writeMerged;
          }
          if (hit.stale && !scheduledRefresh && waitUntil) {
            scheduledRefresh = true;
            waitUntil(
              analyzeBlogCore(normalizedUrl, { year: REPORT_YEAR, ...DEFAULT_ANALYZE_LIMITS })
                .then((fresh) => {
                  if (!hasPhase1BlockedArticles(fresh)) {
                    return writePersistentReport(kvStore, canonicalKey, REPORT_YEAR, fresh);
                  }
                })
                .catch(() => {}),
            );
          }
        }
      }

      if (!cachedFeed && edgeCache) {
        try {
          const cacheKeyUrl = new URL('/api/report', origin);
          cacheKeyUrl.searchParams.set('url', canonicalKey);
          const matched = await edgeCache.match(new Request(cacheKeyUrl.href, { method: 'GET' }));
          if (matched) {
            const data = await matched.json();
            if (data?.report?.wrappedFeed) {
              const prepared = await prepareEmbeddedFeed(data.report.wrappedFeed, { siteDomain, signingSecret, kvStore });
              cachedFeed = prepared.feed;
            }
          }
        } catch {}
      }

      if (!cachedFeed) allEmbedded = false;
      if (cachedFeed?.pending) hasSignedPending = true;
      return cachedFeed ? { ...item, pinned: true, feed: cachedFeed } : { ...item, pinned: true };
    }),
  );

  // 2. Append opted-in recent blogs from KV to fill up to MAX_SHOWCASE_CARDS (only warm KV entries!)
  const recentExamples = [];
  const slotsRemaining = Math.max(0, MAX_SHOWCASE_CARDS - pinnedExamples.length);
  if (kvStore && slotsRemaining > 0) {
    const recentList = await readRecentBlogs(kvStore, REPORT_YEAR);
    const candidates = recentList.filter(
      (r) => !pinnedKeys.has(r.blog.toLowerCase()) && !isBlockedBlog(r.blog, blocked),
    );
    for (const entry of candidates) {
      if (recentExamples.length >= slotsRemaining) break;
      try {
        const normalizedUrl = normalizeBlogUrl(entry.blog);
        const canonicalKey = canonicalBlogCacheKey(normalizedUrl);
        const hit = await readPersistentReport(kvStore, canonicalKey, REPORT_YEAR);
        if (!hit?.report?.wrappedFeed) continue;
        const prepared = await prepareEmbeddedFeed(hit.report.wrappedFeed, { siteDomain, signingSecret, kvStore });
        const feed = prepared.feed;
        if (!feed) continue;
        if (prepared.mergedNow && prepared.fullMerged) {
          const writeMerged = writePersistentReport(
            kvStore,
            canonicalKey,
            REPORT_YEAR,
            { ...hit.report, wrappedFeed: prepared.fullMerged },
            hit.savedAt || Date.now(),
          );
          if (waitUntil) waitUntil(writeMerged);
          else await writeMerged;
        }
        if (hit.stale && !scheduledRefresh && waitUntil) {
          scheduledRefresh = true;
          waitUntil(
            analyzeBlogCore(normalizedUrl, { year: REPORT_YEAR, ...DEFAULT_ANALYZE_LIMITS })
              .then((fresh) => {
                if (!hasPhase1BlockedArticles(fresh)) {
                  return writePersistentReport(kvStore, canonicalKey, REPORT_YEAR, fresh);
                }
              })
              .catch(() => {}),
          );
        }
        if (feed.pending) hasSignedPending = true;
        recentExamples.push({
          blog: entry.blog,
          host: entry.host || new URL(normalizedUrl).host.toLowerCase(),
          label: '',
          recent: true,
          feed,
        });
      } catch {}
    }
  }

  const examples = [...pinnedExamples, ...recentExamples];
  if (examples.length === 0) allEmbedded = true;
  const cacheable = examples.length === 0 || (allEmbedded && !hasSignedPending);

  const jsonBody = JSON.stringify({ examples });
  if (cacheable && edgeCache) {
    const edgeResponse = new Response(jsonBody, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, s-maxage=60',
        'X-Content-Type-Options': 'nosniff',
      },
    });
    const putTask = edgeCache.put(configCacheKey, edgeResponse).catch(() => {});
    if (waitUntil) waitUntil(putTask);
    else await putTask;
  }

  return toClientConfigResponse(jsonBody, cacheable);
}
