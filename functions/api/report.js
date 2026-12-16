/**
 * Cloudflare Pages Function & Workers handler:
 *   GET /api/report?url=<blogUrl>[&stream=1][&refresh=1]
 *
 * Caching hierarchy:
 *  - L1: Cloudflare Edge Cache (`caches.default`, 24h per PoP)
 *  - L2: Optional Cloudflare KV (`env.WRAPPED_CACHE`, global 24h fresh + 7d stale-while-revalidate)
 */

import { analyzeBlogCore, canonicalBlogCacheKey, DEFAULT_ANALYZE_LIMITS, normalizeBlogUrl } from '../_lib/blog-analyzer-core.js';
import { hasValidSigningSecret, signPendingBatches } from '../_lib/batch-token.js';
import {
  hasPhase1BlockedArticles,
  normalizeSiteDomain,
  readPersistentReport,
  writePersistentReport,
} from '../_lib/report-cache.js';

const CACHE_TTL_SECONDS = 86400; // 24h per normalized blog URL

function jsonResponse(status, payload, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}

function encodeSse(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

async function attachSignedPending(report, secret, siteDomain = '') {
  if (!report?.wrappedFeed) return report;
  const withDomain = siteDomain
    ? { ...report.wrappedFeed, serviceDomain: siteDomain }
    : report.wrappedFeed;
  if (!withDomain.pending) {
    return siteDomain ? { ...report, wrappedFeed: withDomain } : report;
  }
  if (!hasValidSigningSecret(secret)) {
    const pending = withDomain.pending;
    console.error('[api/report] Missing BATCH_SIGNING_SECRET env var; follow-up article batches disabled.');
    const nextFeed = {
      ...withDomain,
      incomplete: true,
      completeness: {
        complete: false,
        truncated: Boolean(pending.truncated),
        rssUnbackfilled: Boolean(pending.baseIncomplete),
        failedBackfill: (pending.phase1BlockedBackfill || 0) + (pending.backfill?.length || 0),
        failedHydrate: (pending.phase1BlockedHydrate || 0) + (pending.hydrate?.length || 0),
        failedBatches: 0,
        configError: 'BATCH_SIGNING_SECRET_MISSING',
      },
    };
    delete nextFeed.pending;
    return {
      ...report,
      coverage: {
        ...report.coverage,
        pendingConfigError: '服务端未配置 BATCH_SIGNING_SECRET，已暂停后续分批补全',
      },
      wrappedFeed: nextFeed,
    };
  }
  const signedPending = await signPendingBatches(withDomain.pending, { secret });
  return {
    ...report,
    wrappedFeed: {
      ...withDomain,
      pending: signedPending,
    },
  };
}

async function persistReportCaches({ report, canonicalKey, targetYear, kvStore, edgeCache, cacheKey, waitUntil }) {
  if (hasPhase1BlockedArticles(report)) return;
  const tasks = [];
  if (edgeCache) {
    const cacheable = jsonResponse(
      200,
      { report, cached: false },
      { 'Cache-Control': `public, max-age=300, s-maxage=${CACHE_TTL_SECONDS}` },
    );
    tasks.push(edgeCache.put(cacheKey, cacheable).catch(() => {}));
  }
  if (kvStore) {
    tasks.push(writePersistentReport(kvStore, canonicalKey, targetYear, report));
  }
  if (!tasks.length) return;
  const combined = Promise.all(tasks);
  if (waitUntil) waitUntil(combined);
  else await combined;
}

function respondCachedReport(signedReport, wantStream) {
  if (!wantStream) {
    return jsonResponse(
      200,
      { report: signedReport, cached: true },
      { 'Cache-Control': 'no-store' },
    );
  }
  const hasPending = Boolean(signedReport?.wrappedFeed?.pending?.batches?.length);
  const body =
    encodeSse('progress', {
      stage: 'cache',
      percent: hasPending ? 62 : 95,
      message: hasPending ? '正在收齐这一年的文章…' : '正在为你翻开年度报告…',
    }) +
    encodeSse('complete', { report: signedReport, cached: true });
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export async function onRequestGet(context) {
  const { request } = context;
  const signingSecret = context.env?.BATCH_SIGNING_SECRET;
  const siteDomain = normalizeSiteDomain(context.env?.SITE_DOMAIN || '');
  const kvStore = context.env?.WRAPPED_CACHE || null;
  const incomingUrl = new URL(request.url);
  const rawTarget = (incomingUrl.searchParams.get('url') || '').trim();
  const wantStream = incomingUrl.searchParams.get('stream') === '1';
  const forceRefresh = incomingUrl.searchParams.get('refresh') === '1';
  const rawYear = Number(incomingUrl.searchParams.get('year'));
  const targetYear = Number.isInteger(rawYear) && rawYear >= 1990 && rawYear <= 2030 ? rawYear : 2026;

  if (!rawTarget) {
    return jsonResponse(400, { error: '请提供有效的博客网址 (?url=...)' }, { 'Cache-Control': 'no-store' });
  }

  let normalizedUrl;
  try {
    normalizedUrl = normalizeBlogUrl(rawTarget);
  } catch (err) {
    return jsonResponse(400, { error: err.message }, { 'Cache-Control': 'no-store' });
  }

  const canonicalKey = canonicalBlogCacheKey(normalizedUrl);
  const cacheKeyUrl = new URL('/api/report', incomingUrl.origin);
  cacheKeyUrl.searchParams.set('url', canonicalKey);
  if (targetYear !== 2026) cacheKeyUrl.searchParams.set('year', String(targetYear));
  const cacheKey = new Request(cacheKeyUrl.href, { method: 'GET' });
  const edgeCache = typeof caches !== 'undefined' && caches.default ? caches.default : null;

  // Unified 45-subrequest budget stays safely below Cloudflare Free Plan's 50-subrequest limit
  const analyzeOpts = {
    year: targetYear,
    ...DEFAULT_ANALYZE_LIMITS,
  };

  if (!forceRefresh) {
    // L1: per-PoP Edge Cache
    if (edgeCache) {
      const cached = await edgeCache.match(cacheKey);
      if (cached) {
        const data = await cached.json();
        const signedReport = await attachSignedPending(data.report, signingSecret, siteDomain);
        return respondCachedReport(signedReport, wantStream);
      }
    }

    // L2: Global persistent KV cache (strict 24h TTL: hit within 24h, re-crawl once expired)
    if (kvStore) {
      const hit = await readPersistentReport(kvStore, canonicalKey, targetYear);
      if (hit?.report && !hit.stale) {
        if (edgeCache && context.waitUntil) {
          const cacheable = jsonResponse(
            200,
            { report: hit.report, cached: true },
            { 'Cache-Control': `public, max-age=300, s-maxage=${CACHE_TTL_SECONDS}` },
          );
          context.waitUntil(edgeCache.put(cacheKey, cacheable).catch(() => {}));
        }
        const signedReport = await attachSignedPending(hit.report, signingSecret, siteDomain);
        return respondCachedReport(signedReport, wantStream);
      }
    }
  } else if (kvStore) {
    // Forced refresh (homepage submit or ?refresh=1): allow live re-crawl & overwrite KV,
    // guarded by a 60s cooldown to prevent rapid-fire origin hammering.
    const hit = await readPersistentReport(kvStore, canonicalKey, targetYear);
    if (hit?.report && hit.withinCooldown) {
      const signedReport = await attachSignedPending(hit.report, signingSecret, siteDomain);
      return respondCachedReport(signedReport, wantStream);
    }
  }

  if (!wantStream) {
    try {
      const report = await analyzeBlogCore(normalizedUrl, analyzeOpts);
      const cacheableReport = !hasPhase1BlockedArticles(report);
      if (cacheableReport) {
        await persistReportCaches({
          report,
          canonicalKey,
          targetYear,
          kvStore,
          edgeCache,
          cacheKey,
          waitUntil: context.waitUntil,
        });
      }
      const signedReport = await attachSignedPending(report, signingSecret, siteDomain);
      return jsonResponse(
        200,
        { report: signedReport, cached: false },
        {
          'Cache-Control':
            !cacheableReport || signedReport?.wrappedFeed?.pending || signedReport?.coverage?.pendingConfigError
              ? 'no-store'
              : 'public, max-age=300',
        },
      );
    } catch (error) {
      return jsonResponse(
        422,
        { error: error.message || '暂时无法分析该博客' },
        { 'Cache-Control': 'no-store' },
      );
    }
  }

  // Real-time SSE streaming mode
  const encoder = new TextEncoder();
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();

  const runStream = (async () => {
    try {
      const report = await analyzeBlogCore(normalizedUrl, {
        ...analyzeOpts,
        onProgress: (info) => {
          writer.write(encoder.encode(encodeSse('progress', info))).catch(() => {});
        },
      });
      await persistReportCaches({
        report,
        canonicalKey,
        targetYear,
        kvStore,
        edgeCache,
        cacheKey,
      });
      const signedReport = await attachSignedPending(report, signingSecret, siteDomain);
      await writer.write(encoder.encode(encodeSse('complete', { report: signedReport, cached: false })));
    } catch (error) {
      await writer.write(
        encoder.encode(encodeSse('error', { error: error.message || '暂时无法分析该博客' })),
      );
    } finally {
      await writer.close().catch(() => {});
    }
  })();

  if (context.waitUntil) context.waitUntil(runStream);

  return new Response(readable, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
