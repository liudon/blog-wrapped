/**
 * Cloudflare Pages Function & Workers handler:
 *   GET /api/config
 *
 * Exposes public runtime UI configuration (`EXAMPLE_BLOGS`) and embeds any cached
 * 24-hour example feeds directly from persistent KV (`env.WRAPPED_CACHE`) or Edge Cache
 * (`caches.default`) so homepage share cards render immediately in 1 round-trip.
 * Stale entries (>= 24h) still return immediately while refreshing quietly in the background.
 */

import { analyzeBlogCore, canonicalBlogCacheKey, DEFAULT_ANALYZE_LIMITS, normalizeBlogUrl } from '../_lib/blog-analyzer-core.js';
import { hasValidSigningSecret, signPendingBatches } from '../_lib/batch-token.js';
import {
  hasPhase1BlockedArticles,
  normalizeSiteDomain,
  readPersistentReport,
  writePersistentReport,
} from '../_lib/report-cache.js';
import { buildPublicConfig } from '../_lib/site-config.js';

const REPORT_YEAR = 2026;

async function prepareEmbeddedFeed(feed, { siteDomain, signingSecret }) {
  if (!feed) return null;
  const withDomain = siteDomain ? { ...feed, serviceDomain: siteDomain } : feed;
  if (!withDomain.pending) return withDomain;
  if (!hasValidSigningSecret(signingSecret)) return null;
  const signedPending = await signPendingBatches(withDomain.pending, { secret: signingSecret });
  return { ...withDomain, pending: signedPending };
}

export async function onRequestGet(context) {
  const { request, env, waitUntil } = context || {};
  const base = buildPublicConfig(env);
  const siteDomain = normalizeSiteDomain(env?.SITE_DOMAIN || '');
  const signingSecret = env?.BATCH_SIGNING_SECRET;
  const kvStore = env?.WRAPPED_CACHE || null;
  const edgeCache = typeof caches !== 'undefined' && caches.default ? caches.default : null;
  const origin = request?.url ? new URL(request.url).origin : 'https://localhost';

  let scheduledRefresh = false;
  let allEmbedded = base.examples.length > 0;
  let hasSignedPending = false;

  const examples = await Promise.all(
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

      // 1. Persistent global KV cache (preferred: shared across all edge PoPs)
      if (kvStore) {
        const hit = await readPersistentReport(kvStore, canonicalKey, REPORT_YEAR);
        if (hit?.report?.wrappedFeed) {
          cachedFeed = await prepareEmbeddedFeed(hit.report.wrappedFeed, { siteDomain, signingSecret });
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

      // 2. Fallback to per-PoP Edge Cache when KV is unbound or cold
      if (!cachedFeed && edgeCache) {
        try {
          const cacheKeyUrl = new URL('/api/report', origin);
          cacheKeyUrl.searchParams.set('url', canonicalKey);
          const matched = await edgeCache.match(new Request(cacheKeyUrl.href, { method: 'GET' }));
          if (matched) {
            const data = await matched.json();
            if (data?.report?.wrappedFeed) {
              cachedFeed = await prepareEmbeddedFeed(data.report.wrappedFeed, { siteDomain, signingSecret });
            }
          }
        } catch {}
      }

      if (!cachedFeed) allEmbedded = false;
      if (cachedFeed?.pending) hasSignedPending = true;
      return cachedFeed ? { ...item, feed: cachedFeed } : item;
    }),
  );

  return new Response(JSON.stringify({ examples }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      // Cache at browser/edge for 60s when all example snapshots are already warm and contain no short-lived batch tokens
      'Cache-Control':
        examples.length === 0 || (allEmbedded && !hasSignedPending) ? 'public, max-age=60, s-maxage=60' : 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
