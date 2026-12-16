/**
 * Cloudflare Pages Function & Workers handler:
 *   GET /api/config
 *
 * Exposes public runtime UI configuration (`EXAMPLE_BLOGS` pinned first + opted-in recent
 * blogs from `env.WRAPPED_CACHE` KV filling up to 6 cards), merges any cached follow-up
 * batches server-side, and embeds complete feeds so homepage share cards render immediately
 * in 1 round-trip. Stale entries (>= 24h) return immediately while refreshing quietly via waitUntil.
 */

import { analyzeBlogCore, canonicalBlogCacheKey, DEFAULT_ANALYZE_LIMITS, normalizeBlogUrl } from '../_lib/blog-analyzer-core.js';
import { hasValidSigningSecret, signPendingBatches } from '../_lib/batch-token.js';
import {
  hasPhase1BlockedArticles,
  hydrateFeedFromPersistentBatches,
  MAX_SHOWCASE_CARDS,
  normalizeSiteDomain,
  readPersistentReport,
  readRecentBlogs,
  writePersistentReport,
} from '../_lib/report-cache.js';
import { buildPublicConfig, isBlockedBlog, parseBlockedBlogs } from '../_lib/site-config.js';

const REPORT_YEAR = 2026;

async function prepareEmbeddedFeed(rawFeed, { siteDomain, signingSecret, kvStore }) {
  if (!rawFeed) return null;
  const hydrated = await hydrateFeedFromPersistentBatches(rawFeed, kvStore);
  const withDomain = siteDomain ? { ...hydrated, serviceDomain: siteDomain } : hydrated;
  if (!withDomain.pending) return withDomain;
  if (!hasValidSigningSecret(signingSecret)) return null;
  const signedPending = await signPendingBatches(withDomain.pending, { secret: signingSecret });
  return { ...withDomain, pending: signedPending };
}

export async function onRequestGet(context) {
  const { request, env, waitUntil } = context || {};
  const base = buildPublicConfig(env);
  const blocked = parseBlockedBlogs(env?.BLOCKED_BLOGS);
  const siteDomain = normalizeSiteDomain(env?.SITE_DOMAIN || '');
  const signingSecret = env?.BATCH_SIGNING_SECRET;
  const kvStore = env?.WRAPPED_CACHE || null;
  const edgeCache = typeof caches !== 'undefined' && caches.default ? caches.default : null;
  const origin = request?.url ? new URL(request.url).origin : 'https://localhost';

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
          cachedFeed = await prepareEmbeddedFeed(hit.report.wrappedFeed, { siteDomain, signingSecret, kvStore });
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
              cachedFeed = await prepareEmbeddedFeed(data.report.wrappedFeed, { siteDomain, signingSecret, kvStore });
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
        const feed = await prepareEmbeddedFeed(hit.report.wrappedFeed, { siteDomain, signingSecret, kvStore });
        if (!feed) continue;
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

  return new Response(JSON.stringify({ examples }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      // Cache at browser/edge for 60s when all example snapshots are complete and contain no short-lived batch tokens
      'Cache-Control':
        examples.length === 0 || (allEmbedded && !hasSignedPending) ? 'public, max-age=60, s-maxage=60' : 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
